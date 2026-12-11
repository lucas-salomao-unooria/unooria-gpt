"""Serviço de execução do agente conversacional usando exclusivamente ``claude_agent_sdk``."""

from __future__ import annotations

import asyncio
import contextlib
import json
import logging
import os
import shutil
import subprocess
import uuid
from pathlib import Path
from typing import Any, AsyncIterator

from claude_agent_sdk import (
    AssistantMessage,
    ClaudeAgentOptions,
    ClaudeSDKClient,
    ResultMessage,
    StreamEvent,
    SystemMessage,
    TextBlock,
    ThinkingBlock,
    ToolResultBlock,
    ToolUseBlock,
    UserMessage,
)
from claude_agent_sdk.types import (
    PermissionResultAllow,
    PermissionResultDeny,
    PermissionRuleValue,
    PermissionUpdate,
    ToolPermissionContext,
)

from app import config, database
from app.services import (
    artifact_service,
    auth_service,
    mcp_service,
    project_service,
    registry_service,
    transcript_service,
)

logger = logging.getLogger(__name__)

ACTIVE_CLIENTS: dict[str, ClaudeSDKClient] = {}
PENDING_PERMISSIONS: dict[str, dict[str, Any]] = {}
SESSION_APPROVED_TOOLS: dict[str, set[str]] = {}

READ_ONLY_SAFE_TOOLS = ["Read", "Glob", "Grep", "Skill", "ToolSearch"]
ASK_USER_QUESTION_TOOL = "AskUserQuestion"
FILE_WRITE_TOOLS = ("Write", "Edit", "MultiEdit")
# Uma pergunta espera mais que uma permissão: a pessoa pode precisar pensar.
QUESTION_TIMEOUT_SECONDS = 1800.0
ALL_TOOLS = [
    "Read",
    "Write",
    "Edit",
    "Bash",
    "PowerShell",
    "Glob",
    "Grep",
    "Skill",
    "WebSearch",
    "WebFetch",
    "DesignSync",
    "ToolSearch",
]

MAX_CHARS_PER_NEW_DOC = 15_000
MAX_CHARS_TOTAL_DOCS = 30_000
TRUNCATED_PREVIEW_CHARS = 4_000


def _sse_event(event_type: str, payload: dict[str, Any] | None = None) -> str:
    """Formata um evento SSE no formato ``data: {...}\\n\\n``."""
    data = {"type": event_type, **(payload or {})}
    return f"data: {json.dumps(data, ensure_ascii=False)}\n\n"


def _resolve_future_threadsafe(
    fut: asyncio.Future[dict[str, Any]],
    payload: dict[str, Any],
) -> None:
    """Resolve uma ``asyncio.Future`` com segurança, no mesmo loop ou via outro thread."""
    loop = fut.get_loop()
    try:
        running_loop = asyncio.get_running_loop()
    except RuntimeError:
        running_loop = None

    if running_loop is loop:
        if not fut.done():
            fut.set_result(payload)
    else:
        def _set() -> None:
            if not fut.done():
                fut.set_result(payload)

        loop.call_soon_threadsafe(_set)


def resolve_permission(
    request_id: str,
    decision: str,
    message: str | None = None,
    answers: dict[str, str] | None = None,
) -> bool:
    """Resolve uma solicitação pendente de permissão (ou pergunta ``AskUserQuestion``)."""
    payload = {"decision": decision, "message": message, "answers": answers}
    entry = PENDING_PERMISSIONS.get(request_id)
    if not entry:
        # O turno pode estar em outra instância: a decisão vai pelo banco.
        try:
            return database.submit_pending_decision(request_id, payload)
        except Exception:
            logger.exception("Falha ao gravar a decisão do pedido %s no banco", request_id)
            return False
    fut = entry.get("future")
    if fut is None or fut.done():
        return False
    _resolve_future_threadsafe(fut, payload)
    return True


DECISION_POLL_SECONDS = 1.5


async def _register_shared_decision(request_id: str, conversation_id: str) -> None:
    """Registra o pedido no banco para que outra instância possa respondê-lo."""
    try:
        await asyncio.to_thread(database.register_pending_decision, request_id, conversation_id)
    except Exception:
        logger.exception("Falha ao registrar o pedido %s no banco", request_id)


async def _discard_shared_decision(request_id: str) -> None:
    try:
        await asyncio.to_thread(database.delete_pending_decision, request_id)
    except Exception:
        logger.exception("Falha ao remover o pedido %s do banco", request_id)


async def _await_decision(
    request_id: str,
    fut: "asyncio.Future[dict[str, Any]]",
    timeout: float,
) -> dict[str, Any]:
    """Espera a decisão do usuário, venha ela desta instância ou de outra.

    No Cloud Run a resposta pode cair numa instância diferente da que segura o
    turno; essa instância grava a decisão no banco e aqui ela é lida.
    Levanta ``asyncio.TimeoutError`` se ninguém decidir a tempo.
    """
    loop = asyncio.get_running_loop()
    deadline = loop.time() + timeout
    while True:
        remaining = deadline - loop.time()
        if remaining <= 0:
            raise asyncio.TimeoutError
        try:
            return await asyncio.wait_for(
                asyncio.shield(fut), timeout=min(DECISION_POLL_SECONDS, remaining)
            )
        except asyncio.TimeoutError:
            pass
        try:
            shared = await asyncio.to_thread(database.fetch_pending_decision, request_id)
        except Exception:
            logger.exception("Falha ao ler a decisão do pedido %s no banco", request_id)
            shared = None
        if shared is not None:
            return shared


def _normalize_question_answers(
    tool_input: dict[str, Any],
    raw_answers: Any,
) -> dict[str, str]:
    """Mantém só respostas não vazias para perguntas que existem no ``AskUserQuestion``.

    O CLI espera ``answers`` como ``{texto_da_pergunta: resposta}``; em múltipla
    escolha, os rótulos vêm separados por vírgula.
    """
    if not isinstance(raw_answers, dict):
        return {}
    questions = tool_input.get("questions") if isinstance(tool_input, dict) else None
    known = {
        str(q.get("question"))
        for q in (questions or [])
        if isinstance(q, dict) and q.get("question")
    }
    result: dict[str, str] = {}
    for key, value in raw_answers.items():
        text = str(value).strip() if value is not None else ""
        if text and (not known or str(key) in known):
            result[str(key)] = text
    return result


async def stop_conversation(conv_id: str) -> bool:
    """Interrompe a execução ativa do agente e nega permissões pendentes da conversa."""
    resolved_any = False
    for entry in list(PENDING_PERMISSIONS.values()):
        if entry.get("conversation_id") == conv_id:
            fut = entry.get("future")
            if fut is not None and not fut.done():
                _resolve_future_threadsafe(
                    fut,
                    {"decision": "deny", "message": "Execução interrompida pelo usuário."},
                )
                resolved_any = True

    client = ACTIVE_CLIENTS.get(conv_id)
    if not client:
        return resolved_any
    await client.interrupt()
    return True


def _copy_if_changed(src: Path, dst: Path) -> None:
    """Copia ``src`` para ``dst`` somente se o arquivo destino não existir ou diferir em tamanho/mtime."""
    if not src.is_file():
        return
    if dst.is_file():
        src_stat = src.stat()
        dst_stat = dst.stat()
        if src_stat.st_size == dst_stat.st_size and src_stat.st_mtime_ns == dst_stat.st_mtime_ns:
            return
    shutil.copy2(src, dst)


def _stage_conversation_documents(
    conv_id: str,
    docs: list[dict[str, Any]],
) -> list[dict[str, Any]]:
    """Copia documentos da conversa/projeto para ``data/agent_workspace/conversations/{conv_id}/documents/``."""
    conv_docs_dir = config.AGENT_WORKSPACE_DIR / "conversations" / conv_id / "documents"
    conv_docs_dir.mkdir(parents=True, exist_ok=True)

    staged: list[dict[str, Any]] = []
    for doc in docs:
        doc_prefix = doc["id"][:8]
        safe_name = doc["filename"]
        workspace_extracted = conv_docs_dir / f"{doc_prefix}_{safe_name}.extracted.md"
        workspace_original = conv_docs_dir / f"{doc_prefix}_{safe_name}"

        src_extracted = Path(doc["extracted_path"])
        src_original = Path(doc["original_path"])

        _copy_if_changed(src_extracted, workspace_extracted)
        _copy_if_changed(src_original, workspace_original)

        rel_extracted = workspace_extracted.relative_to(config.AGENT_WORKSPACE_DIR).as_posix()
        staged.append(
            {
                **doc,
                "workspace_extracted_rel": rel_extracted,
                "workspace_extracted_abs": str(workspace_extracted),
            }
        )
    return staged


def _build_prompt_with_documents(
    user_message: str,
    new_docs: list[dict[str, Any]],
    all_conv_docs: list[dict[str, Any]],
) -> str:
    """Monta o prompt completo embutindo caminhos e trechos/conteúdo dos documentos."""
    if not new_docs and not all_conv_docs:
        return user_message

    sections: list[str] = []

    if all_conv_docs:
        lines = ["## Documentos disponíveis no workspace desta conversa"]
        for doc in all_conv_docs:
            lines.append(
                f"- **{doc['filename']}** (`{doc['file_type']}`, {doc['char_count']} chars): "
                f"workspace=`{doc['workspace_extracted_rel']}` | path=`{doc['workspace_extracted_abs']}`"
            )
        sections.append("\n".join(lines))

    if new_docs:
        remaining_budget = MAX_CHARS_TOTAL_DOCS
        doc_blocks: list[str] = ["## Conteúdo dos documentos anexados nesta mensagem"]
        for doc in new_docs:
            extracted_path = Path(doc["extracted_path"])
            text = (
                extracted_path.read_text(encoding="utf-8", errors="replace")
                if extracted_path.is_file()
                else ""
            )
            allowed = min(MAX_CHARS_PER_NEW_DOC, remaining_budget)
            if len(text) <= allowed and allowed > 0:
                remaining_budget -= len(text)
                doc_blocks.append(
                    f"### {doc['filename']} (`{doc['workspace_extracted_rel']}`)\n\n{text}"
                )
            else:
                preview_len = min(TRUNCATED_PREVIEW_CHARS, max(0, remaining_budget))
                if preview_len == 0:
                    preview_len = min(TRUNCATED_PREVIEW_CHARS, len(text))
                remaining_budget = max(0, remaining_budget - preview_len)
                excerpt = text[:preview_len]
                doc_blocks.append(
                    f"### {doc['filename']} (`{doc['workspace_extracted_rel']}`) — Conteúdo extenso ({len(text)} caracteres)\n\n"
                    f"Primeiros {len(excerpt)} caracteres:\n\n{excerpt}\n\n"
                    f"> **Instrução:** O arquivo completo está disponível em `{doc['workspace_extracted_rel']}`. "
                    "Use `Read`, `Grep` ou scripts Python/Bash para ler o restante quando necessário."
                )
        sections.append("\n\n".join(doc_blocks))

    # Comando `/` (skill, comando de plugin): o Claude Code só o reconhece no INÍCIO
    # do prompt. O contexto dos documentos vai depois, como parte dos argumentos.
    if user_message.lstrip().startswith("/"):
        return "\n\n---\n\n".join([user_message.strip(), *sections])

    sections.append(f"## Solicitação do usuário\n\n{user_message}")
    return "\n\n---\n\n".join(sections)


# O CLI acha que está num terminal, onde Write/Edit mostram o arquivo à pessoa. Aqui
# não: sem este aviso, skills que mandam "apresentar o artefato" pulam direto para a
# pergunta final, e a pessoa decide sem ter visto o conteúdo.
WEB_INTERFACE_GUIDANCE = """\
# Interface do Unooria GPT
Você está numa interface web de chat, não num terminal. A pessoa vê apenas:
- o texto das suas respostas (Markdown renderizado);
- os cards de pergunta da ferramenta AskUserQuestion;
- os arquivos que você cria ou altera no workspace, que aparecem como artefatos abertos num painel ao lado.
Ela NÃO vê a entrada nem a saída das ferramentas (Write, Edit, Bash, Read, scripts): um arquivo escrito com Write \
não é exibido na conversa.
Quando uma skill ou instrução pedir para apresentar um conteúdo na conversa (por exemplo, o artefato inteiro antes \
de perguntar se deve salvar, modificar ou descartar), escreva esse conteúdo completo no texto da resposta, antes da \
pergunta. Nunca diga "veja acima" ou "conforme apresentado" sem ter escrito o conteúdo no texto."""


def _compose_system_prompt(
    *,
    project: dict[str, Any] | None = None,
) -> dict[str, str]:
    """System prompt padrão do Claude Code, com as instruções do projeto anexadas.

    Uma string em ``system_prompt`` vira ``--system-prompt`` no CLI e SUBSTITUI o prompt
    do Claude Code (e ``None`` vira ``--system-prompt ""``, prompt vazio). O preset mantém
    as orientações de ferramentas/ambiente e soma as instruções via ``--append-system-prompt``.
    """
    system_prompt: dict[str, str] = {"type": "preset", "preset": "claude_code"}
    instructions = (project.get("instructions") or "").strip() if project else ""
    system_prompt["append"] = (
        f"{WEB_INTERFACE_GUIDANCE}\n\n{instructions}" if instructions else WEB_INTERFACE_GUIDANCE
    )
    return system_prompt


def missoes_workdir(conversation_id: str) -> Path:
    """Pasta da missão da conversa: o hook de versionamento baixa e sobe os artefatos daqui."""
    return config.AGENT_WORKSPACE_DIR / "conversations" / conversation_id / "missao"


def fabrica_workdir(conversation_id: str) -> Path:
    """Pasta do plugin fabrica-de-missoes na conversa: clone do repositório e .docx para compartilhar."""
    return config.AGENT_WORKSPACE_DIR / "conversations" / conversation_id / "fabrica-de-missoes"


def _apply_missoes_env(
    env: dict[str, str],
    *,
    conversation_id: str | None,
    author: dict[str, Any] | None,
) -> None:
    """Ambiente do hook de versionamento das missões (plugins de missão).

    Todas as conversas dividem o mesmo ``cwd``; sem uma pasta por conversa, o hook ligaria
    todas à mesma missão. O autor dos commits é quem está no turno: o do token do GitHub
    salvo (``config.build_sanitized_subprocess_env``) ou, sem ele, o usuário da plataforma.
    """
    if conversation_id:
        env["MISSOES_PASTA_TRABALHO"] = str(missoes_workdir(conversation_id))
        # Plugin fabrica-de-missoes: por padrão ele clona e gera o .docx no HOME do
        # contêiner, que some quando a instância reinicia e fica fora do workspace
        # (não vira artefato). Aponta tudo para a pasta da conversa.
        fabrica = fabrica_workdir(conversation_id)
        env["FABRICA_MISSOES_DIR"] = str(fabrica / "repo")
        env["FABRICA_COMPARTILHAR_DIR"] = str(fabrica / "compartilhar")
    if author and not env.get("MISSOES_GIT_NAME"):
        name = str(author.get("name") or "").strip()
        email = str(author.get("email") or "").strip()
        if name and email:
            env["MISSOES_GIT_NAME"] = name
            env["MISSOES_GIT_EMAIL"] = email
    if env.get("MISSOES_GIT_NAME") and env.get("MISSOES_GIT_EMAIL"):
        env.setdefault("FABRICA_GIT_NAME", env["MISSOES_GIT_NAME"])
        env.setdefault("FABRICA_GIT_EMAIL", env["MISSOES_GIT_EMAIL"])


def _build_agent_options(
    *,
    model: str | None,
    resume_session_id: str | None,
    project: dict[str, Any] | None = None,
    project_id: str | None = None,
    permission_mode: str = "default",
    can_use_tool: Any = None,
    conversation_id: str | None = None,
    author: dict[str, Any] | None = None,
) -> ClaudeAgentOptions:
    """Constrói ``ClaudeAgentOptions`` com workspace, plugins ativos, MCPs, permissões e ambiente sanitizado."""
    active_plugin_paths = registry_service.get_active_plugin_paths()
    system_prompt = _compose_system_prompt(project=project)
    effective_mode = permission_mode or "default"
    effective_project_id = project_id or (project.get("id") if project else None)

    use_org_mcps = database.get_use_org_mcps()
    use_org_registry = database.get_use_org_registry()
    custom_mcps = mcp_service.build_sdk_mcp_servers(project_id=effective_project_id)

    env = (
        config.build_org_sync_session_env()
        if use_org_registry
        else config.build_sanitized_subprocess_env()
    )
    env["ENABLE_CLAUDEAI_MCP_SERVERS"] = "true" if use_org_mcps else "false"
    _apply_missoes_env(env, conversation_id=conversation_id, author=author)

    allowed_tools = (
        list(ALL_TOOLS) if effective_mode == "bypassPermissions" else list(READ_ONLY_SAFE_TOOLS)
    )
    if effective_mode == "bypassPermissions" and (custom_mcps or use_org_mcps):
        allowed_tools.append("mcp__*")

    options_kwargs: dict[str, Any] = {
        "cwd": str(config.AGENT_WORKSPACE_DIR),
        "cli_path": config.CLAUDE_CLI_PATH,
        "setting_sources": ["user", "project"] if use_org_registry else ["project"],
        "plugins": [{"type": "local", "path": str(p)} for p in active_plugin_paths],
        "allowed_tools": allowed_tools,
        "permission_mode": effective_mode,
        "include_partial_messages": True,
        "resume": resume_session_id,
        "model": model,
        "env": env,
        "system_prompt": system_prompt,
    }
    if custom_mcps:
        options_kwargs["mcp_servers"] = custom_mcps
    if effective_mode != "dontAsk" and can_use_tool is not None:
        options_kwargs["can_use_tool"] = can_use_tool
    return ClaudeAgentOptions(**options_kwargs)


def _is_resume_failure(exc: Exception) -> bool:
    """Identifica se a exceção indica sessão expirada/inexistente no resume."""
    msg = str(exc).lower()
    keywords = ("session", "resume", "not found", "expired", "invalid", "no conversation", "no session")
    return any(k in msg for k in keywords)


# Pastas que nunca viram artefato e que custa caro varrer (o workspace fica no GCSFuse).
_SNAPSHOT_PRUNE_DIRS = {".git", "node_modules", "__pycache__", ".venv", ".claude"}


def _git_output(repo: Path, *args: str) -> str | None:
    try:
        proc = subprocess.run(
            ["git", "-C", str(repo), *args],
            capture_output=True,
            text=True,
            timeout=30,
            check=False,
        )
    except (OSError, subprocess.SubprocessError):
        return None
    return proc.stdout if proc.returncode == 0 else None


def _git_head(repo: Path) -> str | None:
    out = _git_output(repo, "rev-parse", "HEAD")
    return out.strip() if out else None


def _git_changed_files(repo: Path, since_head: str | None) -> list[Path]:
    """Arquivos alterados num repositório: não commitados e commitados desde ``since_head``."""
    changed: list[Path] = []
    status = _git_output(repo, "status", "--porcelain", "-z", "--untracked-files=all") or ""
    entries = status.split("\0")
    idx = 0
    while idx < len(entries):
        entry = entries[idx]
        idx += 1
        if len(entry) < 4:
            continue
        code, rel = entry[:2], entry[3:]
        if code[0] in "RC":
            idx += 1  # o campo seguinte é o caminho antigo
        if "D" in code:
            continue
        changed.append(repo / rel)
    if since_head:
        diff = _git_output(repo, "diff", "--name-only", "-z", f"{since_head}..HEAD") or ""
        changed.extend(repo / rel for rel in diff.split("\0") if rel)
    return changed


def _snapshot_workspace_files(
    repo_heads: dict[str, str | None] | None = None,
) -> dict[str, tuple[int, int]]:
    """Snapshot ``{caminho_resolvido: (mtime_ns, size)}`` dos arquivos do workspace.

    Ignora ``.claude/``, ``*/documents/`` e pastas pesadas. Um repositório git (ex.: o
    clone das missões) não é varrido inteiro: entram só os arquivos alterados, para o
    clone não virar centenas de artefatos. ``repo_heads`` guarda o HEAD de cada
    repositório na primeira vez que ele aparece, para pegar também o que foi
    commitado durante o turno.
    """
    root = config.AGENT_WORKSPACE_DIR
    if not root.is_dir():
        return {}
    snap: dict[str, tuple[int, int]] = {}

    def _add(path: Path) -> None:
        try:
            resolved = path.resolve()
            if not resolved.is_file() or artifact_service._is_ignored_workspace_path(resolved):
                return
            st = resolved.stat()
        except OSError:
            return
        snap[str(resolved)] = (st.st_mtime_ns, st.st_size)

    for dirpath, dirnames, filenames in os.walk(root):
        current = Path(dirpath)
        if current != root and (".git" in dirnames or ".git" in filenames):
            key = str(current)
            heads = repo_heads if repo_heads is not None else {}
            if key not in heads:
                heads[key] = _git_head(current)
            for changed in _git_changed_files(current, heads.get(key)):
                _add(changed)
            dirnames[:] = []
            continue
        dirnames[:] = [d for d in dirnames if d not in _SNAPSHOT_PRUNE_DIRS]
        for name in filenames:
            _add(current / name)
    return snap


CONVERSATION_LOCK_TTL_SECONDS = 120
CONVERSATION_LOCK_RENEW_SECONDS = 30


async def stream_chat(
    *,
    conversation_id: str | None,
    message: str,
    document_ids: list[str] | None = None,
    model: str | None = None,
    project_id: str | None = None,
    user_id: str | None = None,
    permission_mode: str | None = None,
) -> AsyncIterator[str]:
    """Executa o turno do agente, uma pessoa por vez em cada conversa.

    Com a memória central, duas pessoas respondendo ao mesmo tempo na mesma
    conversa fariam uma sobrescrever a memória da outra. A trava fica no banco
    (vale entre instâncias do Cloud Run) e é renovada enquanto o turno roda; se a
    instância morrer, expira sozinha em ``CONVERSATION_LOCK_TTL_SECONDS``.
    """
    turn_kwargs = {
        "conversation_id": conversation_id,
        "message": message,
        "document_ids": document_ids,
        "model": model,
        "project_id": project_id,
        "user_id": user_id,
        "permission_mode": permission_mode,
    }
    if not conversation_id:
        async with contextlib.aclosing(_stream_chat_turn(**turn_kwargs)) as events:
            async for event in events:
                yield event
        return

    token = uuid.uuid4().hex
    holder_id = project_service.resolve_user(user_id).get("id")
    acquired, busy_by = database.try_lock_conversation(
        conversation_id, token, holder_id, CONVERSATION_LOCK_TTL_SECONDS
    )
    if not acquired and busy_by is not None:
        holder = database.get_org_user(busy_by) if busy_by else None
        who = (holder or {}).get("name") or "Outra pessoa"
        yield _sse_event(
            "error",
            {
                "code": "CONVERSATION_BUSY",
                "conversation_id": conversation_id,
                "message": f"{who} está conversando nesta conversa agora. "
                "Aguarde a resposta terminar e envie de novo.",
            },
        )
        return

    async def _renew() -> None:
        while True:
            await asyncio.sleep(CONVERSATION_LOCK_RENEW_SECONDS)
            try:
                await asyncio.to_thread(
                    database.renew_conversation_lock, conversation_id, token, CONVERSATION_LOCK_TTL_SECONDS
                )
            except Exception:
                logger.exception("Falha ao renovar a trava da conversa %s", conversation_id)

    renew_task = asyncio.create_task(_renew()) if acquired else None
    try:
        async with contextlib.aclosing(_stream_chat_turn(**turn_kwargs)) as events:
            async for event in events:
                yield event
    finally:
        if renew_task is not None:
            renew_task.cancel()
        if acquired:
            database.release_conversation_lock(conversation_id, token)


async def _stream_chat_turn(
    *,
    conversation_id: str | None,
    message: str,
    document_ids: list[str] | None = None,
    model: str | None = None,
    project_id: str | None = None,
    user_id: str | None = None,
    permission_mode: str | None = None,
) -> AsyncIterator[str]:
    """Executa o turno do agente e gera eventos SSE estruturados."""
    config.ensure_directories()
    config.sanitize_claude_env()
    registry_service.sync_active_skills()

    current_user = project_service.resolve_user(user_id)

    # 1. Resolver conversa e projeto + checar permissão RBAC antes de qualquer escrita
    existing_conv: dict[str, Any] | None = None
    if conversation_id:
        existing_conv = database.get_conversation(conversation_id)
        if not existing_conv:
            yield _sse_event(
                "error",
                {"code": "CONVERSATION_NOT_FOUND", "message": "Conversa não encontrada."},
            )
            return
        effective_project_id = existing_conv.get("project_id") or project_id
    else:
        effective_project_id = project_id

    project: dict[str, Any] | None = None
    if effective_project_id:
        project = database.get_project(effective_project_id)
        if not project:
            yield _sse_event(
                "error",
                {"code": "PROJECT_NOT_FOUND", "message": "Projeto não encontrado."},
            )
            return
        role = project_service.resolve_project_role(project, current_user["id"])
        if role is None:
            yield _sse_event(
                "error",
                {"code": "FORBIDDEN", "message": "Você não tem acesso a este projeto."},
            )
            return
        if role == "viewer":
            yield _sse_event(
                "error",
                {
                    "code": "READ_ONLY",
                    "message": "Você tem permissão apenas de visualização neste projeto.",
                },
            )
            return

    if existing_conv is not None:
        conv = existing_conv
        if model and model != conv.get("model"):
            conv = database.update_conversation(conversation_id, model=model) or conv
        if effective_project_id and not conv.get("project_id"):
            conv = database.update_conversation(conversation_id, project_id=effective_project_id) or conv
        saved_permission_mode = conv.get("permission_mode") or "default"
        if permission_mode is not None and permission_mode != saved_permission_mode:
            conv = database.update_conversation(conversation_id, permission_mode=permission_mode) or conv
        effective_permission_mode = conv.get("permission_mode") or "default"
    else:
        new_conv_id = uuid.uuid4().hex
        title = message.strip().splitlines()[0][:60] or "Nova Conversa"
        effective_permission_mode = permission_mode or "default"
        conv = database.create_conversation(
            new_conv_id,
            title=title,
            model=model,
            project_id=effective_project_id,
            owner_id=current_user["id"],
            permission_mode=effective_permission_mode,
        )

    conv_id = conv["id"]
    selected_model = model or conv.get("model")

    # 2. Preparar documentos anexados, vinculados à conversa e vinculados ao projeto
    requested_doc_ids = list(dict.fromkeys(document_ids or []))
    attached_docs = database.get_documents_by_ids(requested_doc_ids)
    if requested_doc_ids:
        database.link_documents_to_conversation(requested_doc_ids, conv_id)

    all_conv_docs_raw = database.list_documents(conversation_id=conv_id)
    known_ids = {d["id"] for d in all_conv_docs_raw}

    if effective_project_id:
        for pdoc in database.list_documents(project_id=effective_project_id):
            if pdoc["id"] not in known_ids:
                all_conv_docs_raw.append(pdoc)
                known_ids.add(pdoc["id"])

    for doc in attached_docs:
        if doc["id"] not in known_ids:
            all_conv_docs_raw.append(doc)
            known_ids.add(doc["id"])

    staged_all = _stage_conversation_documents(conv_id, all_conv_docs_raw)
    staged_by_id = {d["id"]: d for d in staged_all}
    staged_new = [staged_by_id[d["id"]] for d in attached_docs if d["id"] in staged_by_id]

    attachments_meta = [
        {
            "id": d["id"],
            "filename": d["filename"],
            "file_type": d["file_type"],
            "char_count": d["char_count"],
        }
        for d in attached_docs
    ]

    # 3. Salvar mensagem do usuário no histórico
    user_msg_id = uuid.uuid4().hex
    database.add_message(
        msg_id=user_msg_id,
        conversation_id=conv_id,
        role="user",
        content=message,
        attachments=attachments_meta,
    )
    if conv.get("title") in ("Nova Conversa", "") and message.strip():
        auto_title = message.strip().splitlines()[0][:60]
        database.update_conversation(conv_id, title=auto_title)

    # 4. Verificar autenticação via assinatura antes de acionar o SDK
    auth_status = await auth_service.get_auth_status()
    if not auth_status.logged_in:
        yield _sse_event(
            "error",
            {
                "code": "AUTH_REQUIRED",
                "conversation_id": conv_id,
                "message": "Assinatura Claude não conectada. Faça login na sua conta Claude antes de conversar.",
            },
        )
        return

    full_prompt = _build_prompt_with_documents(message, staged_new, staged_all)
    resume_session_id = conv.get("claude_session_id")

    full_text_parts: list[str] = []
    full_thinking_parts: list[str] = []
    tool_calls: list[dict[str, Any]] = []
    tool_calls_by_id: dict[str, dict[str, Any]] = {}
    emitted_tool_ids: set[str] = set()
    pending_write_paths: list[str] = []
    observed_session_id: str | None = resume_session_id

    # Id da resposta já no início: artefatos podem ser emitidos no meio do turno.
    assistant_msg_id = uuid.uuid4().hex
    repo_heads: dict[str, str | None] = {}
    artifact_baseline = await asyncio.to_thread(_snapshot_workspace_files, repo_heads)
    registered_artifact_meta: dict[str, tuple[int, int]] = {}
    event_queue: asyncio.Queue[str | None] = asyncio.Queue()

    def _collect_new_artifacts(full_scan: bool = True) -> list[Any]:
        """Registra os arquivos criados/alterados desde a última coleta e devolve os novos artefatos.

        Roda no meio do turno (antes de cada pergunta ou permissão, e a cada Write/Edit)
        para que a pessoa veja o artefato antes de decidir, e no fim do turno.
        """
        nonlocal artifact_baseline
        candidates: list[Path] = []
        seen: set[str] = set()
        for raw_fp in list(pending_write_paths):
            resolved = artifact_service._resolve_candidate_path(raw_fp)
            if str(resolved) not in seen:
                seen.add(str(resolved))
                candidates.append(resolved)
        if full_scan:
            current = _snapshot_workspace_files(repo_heads)
            for path_str, meta in current.items():
                if artifact_baseline.get(path_str) != meta and path_str not in seen:
                    seen.add(path_str)
                    candidates.append(Path(path_str))
            artifact_baseline = current

        new_artifacts: list[Any] = []
        for candidate in candidates:
            try:
                if not candidate.is_file():
                    continue
                if not artifact_service.is_path_allowed(candidate):
                    continue
                if artifact_service._is_ignored_workspace_path(candidate):
                    continue
                st = candidate.stat()
            except OSError:
                continue
            meta = (st.st_mtime_ns, st.st_size)
            if registered_artifact_meta.get(str(candidate)) == meta:
                continue
            art = artifact_service.register_artifact_from_file(
                candidate,
                conversation_id=conv_id,
                project_id=effective_project_id,
                message_id=assistant_msg_id,
            )
            registered_artifact_meta[str(candidate)] = meta
            new_artifacts.append(art)
        return new_artifacts

    async def _emit_new_artifacts(full_scan: bool = True) -> None:
        """Coleta artefatos novos e os envia à interface no meio do turno."""
        try:
            arts = await asyncio.to_thread(_collect_new_artifacts, full_scan)
        except Exception:
            logger.exception("Falha ao coletar artefatos no meio do turno")
            return
        for art in arts:
            await event_queue.put(
                _sse_event("artifact", {"artifact": art.model_dump(), "conversation_id": conv_id})
            )

    async def _ask_user_question(
        tool_input: dict[str, Any],
    ) -> PermissionResultAllow | PermissionResultDeny:
        """Envia as perguntas do ``AskUserQuestion`` à interface e devolve as respostas ao CLI."""
        request_id = uuid.uuid4().hex
        fut: asyncio.Future[dict[str, Any]] = asyncio.get_running_loop().create_future()
        PENDING_PERMISSIONS[request_id] = {
            "conversation_id": conv_id,
            "tool_name": ASK_USER_QUESTION_TOOL,
            "future": fut,
        }
        await _emit_new_artifacts()
        await _register_shared_decision(request_id, conv_id)
        await event_queue.put(
            _sse_event(
                "permission_request",
                {
                    "request": {
                        "id": request_id,
                        "conversation_id": conv_id,
                        "tool_name": ASK_USER_QUESTION_TOOL,
                        "tool_input": tool_input,
                        "title": "Claude tem uma pergunta",
                        "suggestions": [],
                    }
                },
            )
        )
        try:
            decision_payload = await _await_decision(request_id, fut, QUESTION_TIMEOUT_SECONDS)
        except asyncio.TimeoutError:
            decision_payload = {
                "decision": "deny",
                "message": "O usuário não respondeu à pergunta a tempo.",
            }
        finally:
            PENDING_PERMISSIONS.pop(request_id, None)
            await _discard_shared_decision(request_id)

        answers = _normalize_question_answers(tool_input, decision_payload.get("answers"))
        if decision_payload.get("decision") == "answer" and answers:
            await event_queue.put(
                _sse_event(
                    "permission_resolved",
                    {
                        "request_id": request_id,
                        "conversation_id": conv_id,
                        "tool_name": ASK_USER_QUESTION_TOOL,
                        "decision": "answer",
                        "answers": answers,
                    },
                )
            )
            return PermissionResultAllow(
                behavior="allow",
                updated_input={**tool_input, "answers": answers},
            )

        deny_msg = str(
            decision_payload.get("message")
            or "O usuário preferiu não responder à pergunta. Siga sem essa informação ou pergunte no chat."
        )
        await event_queue.put(
            _sse_event(
                "permission_resolved",
                {
                    "request_id": request_id,
                    "conversation_id": conv_id,
                    "tool_name": ASK_USER_QUESTION_TOOL,
                    "decision": "deny",
                    "message": deny_msg,
                },
            )
        )
        return PermissionResultDeny(behavior="deny", message=deny_msg)

    async def can_use_tool_callback(
        tool_name: str,
        tool_input: dict[str, Any],
        context: ToolPermissionContext,
    ) -> PermissionResultAllow | PermissionResultDeny:
        nonlocal effective_permission_mode

        # Pergunta do Claude ao usuário: não é permissão, é coleta de resposta.
        # Vale em qualquer modo (inclusive Acesso Total), pois o CLI headless
        # não tem terminal para perguntar.
        if tool_name == ASK_USER_QUESTION_TOOL:
            return await _ask_user_question(tool_input)

        if effective_permission_mode == "bypassPermissions":
            return PermissionResultAllow(behavior="allow")

        if tool_name in SESSION_APPROVED_TOOLS.get(conv_id, set()):
            return PermissionResultAllow(behavior="allow")

        request_id = uuid.uuid4().hex
        fut: asyncio.Future[dict[str, Any]] = asyncio.get_running_loop().create_future()

        serialized_suggestions: list[dict[str, Any]] = []
        raw_suggestions = list(getattr(context, "suggestions", None) or [])
        for sugg in raw_suggestions:
            try:
                if hasattr(sugg, "to_dict"):
                    serialized_suggestions.append(sugg.to_dict())
                elif isinstance(sugg, dict):
                    serialized_suggestions.append(sugg)
            except Exception:
                continue

        PENDING_PERMISSIONS[request_id] = {
            "conversation_id": conv_id,
            "tool_name": tool_name,
            "future": fut,
        }
        await _emit_new_artifacts()
        await _register_shared_decision(request_id, conv_id)

        await event_queue.put(
            _sse_event(
                "permission_request",
                {
                    "request": {
                        "id": request_id,
                        "conversation_id": conv_id,
                        "tool_name": tool_name,
                        "tool_input": tool_input,
                        "title": getattr(context, "title", None),
                        "display_name": getattr(context, "display_name", None),
                        "description": getattr(context, "description", None),
                        "blocked_path": getattr(context, "blocked_path", None),
                        "decision_reason": getattr(context, "decision_reason", None),
                        "suggestions": serialized_suggestions,
                    }
                },
            )
        )

        try:
            decision_payload = await _await_decision(request_id, fut, 300.0)
        except asyncio.TimeoutError:
            decision_payload = {
                "decision": "deny",
                "message": "Tempo limite de permissão excedido (300s).",
            }
        finally:
            PENDING_PERMISSIONS.pop(request_id, None)
            await _discard_shared_decision(request_id)

        decision = str(decision_payload.get("decision") or "deny")
        custom_message = decision_payload.get("message")

        if decision == "allow_once":
            await event_queue.put(
                _sse_event(
                    "permission_resolved",
                    {
                        "request_id": request_id,
                        "conversation_id": conv_id,
                        "tool_name": tool_name,
                        "decision": "allow_once",
                    },
                )
            )
            return PermissionResultAllow(behavior="allow")

        if decision == "allow_session":
            SESSION_APPROVED_TOOLS.setdefault(conv_id, set()).add(tool_name)
            updated_permissions = (
                raw_suggestions
                if raw_suggestions
                else [
                    PermissionUpdate(
                        type="addRules",
                        rules=[PermissionRuleValue(tool_name=tool_name)],
                        behavior="allow",
                        destination="session",
                    )
                ]
            )
            await event_queue.put(
                _sse_event(
                    "permission_resolved",
                    {
                        "request_id": request_id,
                        "conversation_id": conv_id,
                        "tool_name": tool_name,
                        "decision": "allow_session",
                    },
                )
            )
            return PermissionResultAllow(
                behavior="allow",
                updated_permissions=updated_permissions,
            )

        if decision == "allow_all_edits":
            effective_permission_mode = "acceptEdits"
            database.update_conversation(conv_id, permission_mode="acceptEdits")
            updated_permissions = [
                PermissionUpdate(
                    type="setMode",
                    mode="acceptEdits",
                    destination="session",
                )
            ]
            await event_queue.put(
                _sse_event(
                    "permission_resolved",
                    {
                        "request_id": request_id,
                        "conversation_id": conv_id,
                        "tool_name": tool_name,
                        "decision": "allow_all_edits",
                        "new_permission_mode": "acceptEdits",
                    },
                )
            )
            return PermissionResultAllow(
                behavior="allow",
                updated_permissions=updated_permissions,
            )

        if decision == "bypass_all":
            effective_permission_mode = "bypassPermissions"
            database.update_conversation(conv_id, permission_mode="bypassPermissions")
            updated_permissions = [
                PermissionUpdate(
                    type="setMode",
                    mode="bypassPermissions",
                    destination="session",
                )
            ]
            await event_queue.put(
                _sse_event(
                    "permission_resolved",
                    {
                        "request_id": request_id,
                        "conversation_id": conv_id,
                        "tool_name": tool_name,
                        "decision": "bypass_all",
                        "new_permission_mode": "bypassPermissions",
                    },
                )
            )
            return PermissionResultAllow(
                behavior="allow",
                updated_permissions=updated_permissions,
            )

        deny_msg = str(custom_message or "Permissão negada pelo usuário.")
        await event_queue.put(
            _sse_event(
                "permission_resolved",
                {
                    "request_id": request_id,
                    "conversation_id": conv_id,
                    "tool_name": tool_name,
                    "decision": "deny",
                    "message": deny_msg,
                },
            )
        )
        return PermissionResultDeny(behavior="deny", message=deny_msg)

    cli_stderr: list[str] = []

    async def _run_sdk_turn(session_to_resume: str | None) -> None:
        nonlocal observed_session_id
        use_org_mcps = database.get_use_org_mcps()
        options = _build_agent_options(
            model=selected_model,
            resume_session_id=session_to_resume,
            project=project,
            project_id=effective_project_id,
            permission_mode=effective_permission_mode,
            can_use_tool=can_use_tool_callback,
            conversation_id=conv_id,
            author=current_user,
        )
        # Guarda o stderr do CLI: sem isso o erro vira só "Check stderr output for details".
        cli_stderr.clear()
        options.stderr = lambda line: cli_stderr.append(line) if len(cli_stderr) < 200 else None
        turn_streamed_text = False
        turn_streamed_thinking = False

        async with ClaudeSDKClient(options=options) as client:
            ACTIVE_CLIENTS[conv_id] = client
            try:
                if use_org_mcps:
                    disabled_org = mcp_service.get_disabled_org_mcp_names()
                    for srv_name in disabled_org:
                        try:
                            await client.toggle_mcp_server(srv_name, False)
                        except Exception:
                            pass
                await client.query(full_prompt)
                async for sdk_msg in client.receive_response():
                    if isinstance(sdk_msg, StreamEvent):
                        ev = sdk_msg.event or {}
                        if sdk_msg.session_id:
                            observed_session_id = sdk_msg.session_id
                        if ev.get("type") == "content_block_delta":
                            delta = ev.get("delta") or {}
                            d_type = delta.get("type")
                            if d_type == "text_delta" and delta.get("text"):
                                chunk = str(delta["text"])
                                turn_streamed_text = True
                                full_text_parts.append(chunk)
                                await event_queue.put(
                                    _sse_event("text_delta", {"delta": chunk, "conversation_id": conv_id})
                                )
                            elif d_type == "thinking_delta" and delta.get("thinking"):
                                chunk = str(delta["thinking"])
                                turn_streamed_thinking = True
                                full_thinking_parts.append(chunk)
                                await event_queue.put(
                                    _sse_event("thinking_delta", {"delta": chunk, "conversation_id": conv_id})
                                )

                    elif isinstance(sdk_msg, AssistantMessage):
                        if sdk_msg.session_id:
                            observed_session_id = sdk_msg.session_id
                        for block in sdk_msg.content:
                            if isinstance(block, ThinkingBlock):
                                if not turn_streamed_thinking and block.thinking:
                                    full_thinking_parts.append(block.thinking)
                                    await event_queue.put(
                                        _sse_event(
                                            "thinking_delta",
                                            {"delta": block.thinking, "conversation_id": conv_id},
                                        )
                                    )
                            elif isinstance(block, TextBlock):
                                if not turn_streamed_text and block.text:
                                    full_text_parts.append(block.text)
                                    await event_queue.put(
                                        _sse_event(
                                            "text_delta",
                                            {"delta": block.text, "conversation_id": conv_id},
                                        )
                                    )
                            elif isinstance(block, ToolUseBlock):
                                if block.name in FILE_WRITE_TOOLS and isinstance(block.input, dict):
                                    fp = block.input.get("file_path")
                                    if isinstance(fp, str) and fp.strip():
                                        pending_write_paths.append(fp.strip())
                                if block.id not in emitted_tool_ids:
                                    emitted_tool_ids.add(block.id)
                                    entry = {
                                        "id": block.id,
                                        "name": block.name,
                                        "input": block.input,
                                        "status": "running",
                                        "output": None,
                                        "is_error": False,
                                    }
                                    tool_calls.append(entry)
                                    tool_calls_by_id[block.id] = entry
                                    await event_queue.put(
                                        _sse_event(
                                            "tool_use",
                                            {
                                                "id": block.id,
                                                "name": block.name,
                                                "input": block.input,
                                                "conversation_id": conv_id,
                                            },
                                        )
                                    )
                        turn_streamed_text = False
                        turn_streamed_thinking = False

                    elif isinstance(sdk_msg, UserMessage):
                        if isinstance(sdk_msg.content, list):
                            for block in sdk_msg.content:
                                if isinstance(block, ToolResultBlock):
                                    entry = tool_calls_by_id.get(block.tool_use_id)
                                    if entry is not None:
                                        entry["output"] = block.content
                                        entry["is_error"] = bool(block.is_error)
                                        entry["status"] = "error" if block.is_error else "completed"
                                    await event_queue.put(
                                        _sse_event(
                                            "tool_result",
                                            {
                                                "tool_use_id": block.tool_use_id,
                                                "content": block.content,
                                                "is_error": bool(block.is_error),
                                                "conversation_id": conv_id,
                                            },
                                        )
                                    )
                                    # Arquivo escrito pelo Claude aparece já, sem esperar o fim do turno.
                                    if (
                                        entry is not None
                                        and entry.get("name") in FILE_WRITE_TOOLS
                                        and not block.is_error
                                    ):
                                        await _emit_new_artifacts(full_scan=False)

                    elif isinstance(sdk_msg, SystemMessage):
                        if sdk_msg.subtype == "init" and isinstance(sdk_msg.data, dict):
                            observed_session_id = sdk_msg.data.get("session_id") or observed_session_id

                    elif isinstance(sdk_msg, ResultMessage):
                        observed_session_id = sdk_msg.session_id or observed_session_id
                        if not full_text_parts and sdk_msg.result and not sdk_msg.is_error:
                            full_text_parts.append(sdk_msg.result)
                            await event_queue.put(
                                _sse_event(
                                    "text_delta",
                                    {"delta": sdk_msg.result, "conversation_id": conv_id},
                                )
                            )
                        if sdk_msg.is_error and sdk_msg.errors and not full_text_parts:
                            await event_queue.put(
                                _sse_event(
                                    "error",
                                    {
                                        "code": "AGENT_ERROR",
                                        "conversation_id": conv_id,
                                        "message": "; ".join(sdk_msg.errors),
                                    },
                                )
                            )
            finally:
                ACTIVE_CLIENTS.pop(conv_id, None)

    turn_failed = False

    async def _sdk_worker() -> None:
        nonlocal observed_session_id, turn_failed, resume_session_id
        try:
            # A memória da sessão vem do banco (memória central) para a pasta de
            # quem está conversando: em projeto compartilhado, pode não ser quem começou.
            if resume_session_id and not await asyncio.to_thread(
                transcript_service.materialize, resume_session_id
            ):
                database.update_conversation(conv_id, clear_session_id=True)
                resume_session_id = None
                observed_session_id = None
            try:
                await _run_sdk_turn(resume_session_id)
            except Exception as exc:
                stderr_text = "\n".join(cli_stderr)
                # Fallback automático se o resume falhar por sessão expirada antes de emitir conteúdo
                if (
                    resume_session_id
                    and not full_text_parts
                    and not tool_calls
                    and (_is_resume_failure(exc) or _is_resume_failure(Exception(stderr_text)))
                ):
                    database.update_conversation(conv_id, clear_session_id=True)
                    observed_session_id = None
                    await _run_sdk_turn(None)
                else:
                    raise
        except Exception as exc:
            turn_failed = True
            await event_queue.put(
                _sse_event(
                    "error",
                    {
                        "code": "AGENT_EXECUTION_ERROR",
                        "conversation_id": conv_id,
                        "message": f"Erro durante execução do agente: {exc}"
                        + (f"\n{chr(10).join(cli_stderr[-10:])}" if cli_stderr else ""),
                    },
                )
            )
        finally:
            # Devolve ao banco o que o CLI escreveu, mesmo se o turno falhou.
            if observed_session_id:
                try:
                    await asyncio.to_thread(transcript_service.persist, conv_id, observed_session_id)
                except Exception:
                    logger.exception("Falha ao salvar a memória da sessão %s", observed_session_id)
            await event_queue.put(None)

    worker_task = asyncio.create_task(_sdk_worker())
    try:
        while True:
            item = await event_queue.get()
            if item is None:
                break
            yield item
        await worker_task
    except BaseException:
        if not worker_task.done():
            worker_task.cancel()
        raise

    if turn_failed:
        return

    if observed_session_id:
        database.update_conversation(conv_id, claude_session_id=observed_session_id)

    assistant_content = "".join(full_text_parts)
    assistant_thinking = "".join(full_thinking_parts)
    database.add_message(
        msg_id=assistant_msg_id,
        conversation_id=conv_id,
        role="assistant",
        content=assistant_content,
        thinking=assistant_thinking,
        tool_calls=tool_calls,
    )

    # 5. Registrar artefatos produzidos via Write/Edit ou diff no workspace (os que
    # ainda não foram enviados no meio do turno)
    for art in _collect_new_artifacts():
        yield _sse_event(
            "artifact",
            {"artifact": art.model_dump(), "conversation_id": conv_id},
        )

    imported_skills = registry_service.import_workspace_skills_to_store()
    if imported_skills:
        registry_service.sync_active_skills()
        yield _sse_event(
            "registry_updated",
            {"skills_imported": imported_skills, "conversation_id": conv_id},
        )

    yield _sse_event(
        "done",
        {
            "conversation_id": conv_id,
            "message_id": assistant_msg_id,
            "session_id": observed_session_id,
        },
    )
