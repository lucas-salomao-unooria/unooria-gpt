"""Serviço de autenticação exclusiva via assinatura do Claude Code CLI."""

from __future__ import annotations

import asyncio
import json
import os
import re
import shutil
import subprocess
import time
from typing import Any

from claude_agent_sdk import ClaudeAgentOptions, ClaudeSDKClient
from fastapi import HTTPException

from app import config
from app.schemas import (
    AuthLoginResponse,
    AuthLogoutResponse,
    AuthModelsResponse,
    AuthStatusResponse,
    SlashCommandOut,
    SubscriptionModelOut,
)

_URL_PATTERN = re.compile(r"https://[^\s\"'<>]+")
# Tudo que é da conta Claude é por usuário (``config.current_credentials_key()``):
# os processos de login pendentes e o cache de modelos. No modo de conta única a
# chave é sempre ``__global__`` e o comportamento é o de antes.
_BACKGROUND_LOGIN_PROCS: dict[str, list[subprocess.Popen[Any] | asyncio.subprocess.Process]] = {}
# Login sem navegador no servidor (Cloud Run): o ``claude auth login`` fica
# esperando, no stdin, o código que a página da Anthropic mostra ao usuário.
_PENDING_CODE_LOGINS: dict[str, asyncio.subprocess.Process] = {}
_MODELS_CACHE_TTL_SECONDS = 300.0
_MODELS_CACHE: dict[str, dict[str, Any]] = {}
# Resposta do `initialize` do CLI (modelos, comandos e skills), por conta Claude.
_SERVER_INFO_CACHE = config.PerUserCache({"info": None, "expires_at": 0.0})


def _models_cache() -> dict[str, Any]:
    return _MODELS_CACHE.setdefault(
        config.current_credentials_key(), {"response": None, "expires_at": 0.0}
    )


def _login_procs() -> list[subprocess.Popen[Any] | asyncio.subprocess.Process]:
    return _BACKGROUND_LOGIN_PROCS.setdefault(config.current_credentials_key(), [])

FALLBACK_SUBSCRIPTION_MODELS: list[SubscriptionModelOut] = [
    SubscriptionModelOut(
        id="opus",
        label="Opus 5.5",
        description="Ideal para tarefas complexas e uso diário",
        resolved_model="claude-opus-5-5",
        is_default=True,
    ),
    SubscriptionModelOut(
        id="claude-fable-5-2",
        label="Fable 5.2",
        description="Para os desafios mais exigentes",
        resolved_model="claude-fable-5-2",
        is_default=False,
    ),
    SubscriptionModelOut(
        id="sonnet",
        label="Sonnet 5.5",
        description="Mais eficiente para tarefas simples e ágeis",
        resolved_model="claude-sonnet-5-5",
        is_default=False,
    ),
    SubscriptionModelOut(
        id="haiku",
        label="Haiku 5.5",
        description="Mais rápido para respostas diretas",
        resolved_model="claude-haiku-5-5",
        is_default=False,
    ),
]


def invalidate_models_cache() -> None:
    """Invalida o cache em memória da lista de modelos da assinatura."""
    cache = _models_cache()
    cache["response"] = None
    cache["expires_at"] = 0.0
    _SERVER_INFO_CACHE["info"] = None
    _SERVER_INFO_CACHE["expires_at"] = 0.0


async def _get_server_info(force_refresh: bool = False) -> dict[str, Any] | None:
    """``initialize`` do CLI com as mesmas fontes das conversas (usuário, projeto e plugins locais).

    Uma consulta só alimenta a lista de modelos e a de comandos ``/``; fica em cache
    por usuário. ``None`` quando o CLI não responde (sem login, por exemplo).
    """
    now_mono = time.monotonic()
    if (
        not force_refresh
        and _SERVER_INFO_CACHE.get("info") is not None
        and now_mono < float(_SERVER_INFO_CACHE.get("expires_at") or 0.0)
    ):
        return _SERVER_INFO_CACHE["info"]

    cli_path = _resolve_cli_path()
    if not cli_path:
        return None

    from app.services import registry_service  # import tardio: registry_service importa este módulo

    plugins = [
        {"type": "local", "path": str(path)} for path in registry_service.get_active_plugin_paths()
    ]

    async def _fetch() -> dict[str, Any] | None:
        opts = ClaudeAgentOptions(
            cwd=str(config.AGENT_WORKSPACE_DIR),
            cli_path=cli_path,
            setting_sources=["user", "project"],
            plugins=plugins,
            env=config.build_sanitized_subprocess_env(),
        )
        async with ClaudeSDKClient(options=opts) as client:
            return await client.get_server_info()

    try:
        info = await asyncio.wait_for(_fetch(), timeout=20.0)
    except Exception:
        return None
    if isinstance(info, dict):
        _SERVER_INFO_CACHE["info"] = info
        _SERVER_INFO_CACHE["expires_at"] = time.monotonic() + _MODELS_CACHE_TTL_SECONDS
        return info
    return None


async def get_slash_commands(force_refresh: bool = False) -> list[SlashCommandOut]:
    """Comandos ``/`` da conta do usuário: comandos do Claude Code, de plugins e skills."""
    info = await _get_server_info(force_refresh)
    raw = (info or {}).get("commands") or []
    seen: set[str] = set()
    commands: list[SlashCommandOut] = []
    for item in raw:
        if not isinstance(item, dict):
            continue
        name = str(item.get("name") or "").strip().lstrip("/")
        if not name or name in seen:
            continue
        seen.add(name)
        commands.append(
            SlashCommandOut(
                name=name,
                description=str(item.get("description") or "").strip(),
                argument_hint=str(item.get("argumentHint") or "").strip() or None,
            )
        )
    commands.sort(key=lambda c: c.name.lower())
    return commands


def _resolve_cli_path() -> str | None:
    """Resolve o caminho do executável ``claude`` se disponível no sistema."""
    candidate = config.CLAUDE_CLI_PATH
    if candidate and os.path.isfile(candidate):
        return candidate
    return shutil.which("claude")


def _is_proc_running(proc: Any) -> bool:
    if hasattr(proc, "poll") and callable(proc.poll):
        return proc.poll() is None
    return getattr(proc, "returncode", None) is None


def _cleanup_finished_login_procs() -> None:
    """Remove referências a processos de login que já terminaram."""
    key = config.current_credentials_key()
    _BACKGROUND_LOGIN_PROCS[key] = [proc for proc in _login_procs() if _is_proc_running(proc)]


def terminate_pending_login_procs() -> int:
    """Encerra processos ``claude auth login``/``setup-token`` pendentes DO USUÁRIO ATUAL."""
    terminated = 0
    key = config.current_credentials_key()
    _PENDING_CODE_LOGINS.pop(key, None)
    for proc in list(_login_procs()):
        if not _is_proc_running(proc):
            continue
        try:
            proc.terminate()
            if isinstance(proc, subprocess.Popen):
                try:
                    proc.wait(timeout=1.5)
                except subprocess.TimeoutExpired:
                    proc.kill()
            terminated += 1
        except Exception:
            try:
                proc.kill()
                terminated += 1
            except Exception:
                pass
    _BACKGROUND_LOGIN_PROCS[key] = []
    return terminated


async def _run_cli_capture(args: list[str], timeout: float = 10.0) -> tuple[int, str, str]:
    """Executa o CLI do Claude em subprocesso sanitizado e retorna ``(code, stdout, stderr)``."""
    cli_path = _resolve_cli_path()
    if not cli_path:
        raise FileNotFoundError("Executável do Claude CLI não encontrado.")

    def _exec() -> subprocess.CompletedProcess[bytes]:
        return subprocess.run(
            [cli_path, *args],
            capture_output=True,
            timeout=timeout,
            env=config.build_sanitized_subprocess_env(),
        )

    completed = await asyncio.to_thread(_exec)
    return (
        completed.returncode,
        completed.stdout.decode("utf-8", errors="replace").strip(),
        completed.stderr.decode("utf-8", errors="replace").strip(),
    )


def _parse_json_output(raw: str) -> dict[str, Any] | None:
    """Tenta extrair um objeto JSON do stdout mesmo com texto extra ao redor."""
    if not raw:
        return None
    try:
        data = json.loads(raw)
        if isinstance(data, dict):
            return data
    except json.JSONDecodeError:
        pass

    start = raw.find("{")
    end = raw.rfind("}")
    if start != -1 and end > start:
        try:
            data = json.loads(raw[start : end + 1])
            if isinstance(data, dict):
                return data
        except json.JSONDecodeError:
            return None
    return None


async def get_auth_status() -> AuthStatusResponse:
    """Consulta o status da assinatura Claude via ``claude auth status --json`` e versão do CLI."""
    cli_path = _resolve_cli_path()
    if not cli_path:
        return AuthStatusResponse(
            logged_in=False,
            cli_available=False,
            cli_version=None,
        )

    cli_version: str | None = None
    try:
        v_code, v_out, _ = await _run_cli_capture(["--version"], timeout=8.0)
        if v_code == 0 and v_out:
            cli_version = v_out.splitlines()[0].strip()
    except Exception:
        cli_version = None

    try:
        # Nota: `claude auth status --json` retorna exit code 1 mesmo com JSON válido quando loggedIn=false.
        _, status_out, _ = await _run_cli_capture(["auth", "status", "--json"], timeout=10.0)
        parsed = _parse_json_output(status_out)
        if parsed is None:
            return AuthStatusResponse(
                logged_in=False,
                cli_available=True,
                cli_version=cli_version,
            )

        return AuthStatusResponse(
            logged_in=bool(parsed.get("loggedIn", False)),
            auth_method=parsed.get("authMethod"),
            api_provider=parsed.get("apiProvider"),
            email=parsed.get("email"),
            subscription_type=parsed.get("subscriptionType") or parsed.get("subscription_type"),
            cli_available=True,
            cli_version=cli_version,
        )
    except FileNotFoundError:
        return AuthStatusResponse(logged_in=False, cli_available=False, cli_version=None)
    except Exception:
        return AuthStatusResponse(
            logged_in=False,
            cli_available=True,
            cli_version=cli_version,
        )


def _spawn_windows_console_process(cmd: list[str], env: dict[str, str]) -> subprocess.Popen[Any]:
    """Inicia processo interativo no Windows com console real (sem pipes bloqueantes)."""
    creationflags = getattr(subprocess, "CREATE_NEW_CONSOLE", 0)
    return subprocess.Popen(
        cmd,
        env=env,
        creationflags=creationflags,
    )


async def _read_lines_looking_for_url(
    stream: asyncio.StreamReader | None,
    found_urls: list[str],
    collected_lines: list[str],
) -> None:
    """Lê linhas de um stream até encontrar URL ou encerrar."""
    if stream is None:
        return
    while True:
        line_bytes = await stream.readline()
        if not line_bytes:
            break
        line = line_bytes.decode("utf-8", errors="replace").strip()
        if line:
            collected_lines.append(line)
            match = _URL_PATTERN.search(line)
            if match:
                url = match.group(0).rstrip(".,);")
                found_urls.append(url)
                if "claude.ai" in url or "claude.com" in url:
                    return


async def start_subscription_login(email: str | None = None) -> AuthLoginResponse:
    """Inicia ``claude auth login --claudeai`` com console real no Windows ou subprocesso em POSIX."""
    invalidate_models_cache()
    cli_path = _resolve_cli_path()
    if not cli_path:
        return AuthLoginResponse(
            started=False,
            auth_url=None,
            message="Claude CLI não encontrado no sistema.",
        )

    terminate_pending_login_procs()
    cmd = [cli_path, "auth", "login", "--claudeai"]
    if email and email.strip():
        cmd.extend(["--email", email.strip()])

    env = config.build_sanitized_subprocess_env()
    # Ao iniciar um login interativo novo, garantir que nenhum token antigo fique no env do login
    env.pop("CLAUDE_CODE_OAUTH_TOKEN", None)

    if os.name == "nt":
        proc = _spawn_windows_console_process(cmd, env)
        _login_procs().append(proc)
        await asyncio.sleep(0.25)
        if proc.poll() is not None and proc.returncode != 0:
            return AuthLoginResponse(
                started=False,
                auth_url=None,
                message=f"Falha ao iniciar o Claude Code CLI (código {proc.returncode}).",
            )
        return AuthLoginResponse(
            started=True,
            auth_url=None,
            message=(
                "Janela oficial de autenticação do Claude Code aberta! Conclua o login "
                "no navegador padrão que se abriu; esta tela detectará a conexão automaticamente."
            ),
        )

    proc_async = await asyncio.create_subprocess_exec(
        *cmd,
        stdin=asyncio.subprocess.PIPE,
        stdout=asyncio.subprocess.PIPE,
        stderr=asyncio.subprocess.PIPE,
        env=env,
    )
    _login_procs().append(proc_async)

    found_urls: list[str] = []
    collected_lines: list[str] = []
    read_tasks = [
        asyncio.create_task(_read_lines_looking_for_url(proc_async.stdout, found_urls, collected_lines)),
        asyncio.create_task(_read_lines_looking_for_url(proc_async.stderr, found_urls, collected_lines)),
    ]

    async def _wait_for_url() -> None:
        while not found_urls:
            if all(t.done() for t in read_tasks):
                break
            await asyncio.sleep(0.05)

    try:
        await asyncio.wait_for(_wait_for_url(), timeout=2.5)
    except asyncio.TimeoutError:
        pass
    finally:
        for task in read_tasks:
            if not task.done():
                task.cancel()
        await asyncio.gather(*read_tasks, return_exceptions=True)

    auth_url = next(
        (u for u in found_urls if "claude.ai" in u or "claude.com" in u),
        found_urls[0] if found_urls else None,
    )

    if proc_async.returncode is not None and proc_async.returncode != 0 and not auth_url:
        detail = " ".join(collected_lines) or f"Processo encerrado com código {proc_async.returncode}."
        return AuthLoginResponse(
            started=False,
            auth_url=None,
            message=f"Falha ao iniciar login da assinatura Claude: {detail}",
        )

    if auth_url:
        # Sem navegador no servidor, o retorno do OAuth é a página da Anthropic que
        # mostra um código; o CLI o espera no stdin (``submit_subscription_login_code``).
        _PENDING_CODE_LOGINS[config.current_credentials_key()] = proc_async
        return AuthLoginResponse(
            started=True,
            auth_url=auth_url,
            needs_code=True,
            message=(
                "Autorize o acesso na aba do Claude que foi aberta e cole aqui o código "
                "exibido no final."
            ),
        )

    return AuthLoginResponse(
        started=True,
        auth_url=auth_url,
        message=(
            "Fluxo de login iniciado. Conclua a autenticação na janela aberta do Claude."
        ),
    )


async def submit_subscription_login_code(raw_code: str) -> AuthStatusResponse:
    """Entrega ao ``claude auth login`` pendente o código de autorização colado pelo usuário."""
    code = (raw_code or "").strip()
    if not code:
        raise HTTPException(status_code=400, detail="Cole o código exibido pela página do Claude.")

    key = config.current_credentials_key()
    proc = _PENDING_CODE_LOGINS.get(key)
    if proc is None or proc.returncode is not None:
        _PENDING_CODE_LOGINS.pop(key, None)
        raise HTTPException(
            status_code=409,
            detail="O login expirou ou não foi iniciado. Clique em Conectar e tente de novo.",
        )

    try:
        out_b, err_b = await asyncio.wait_for(
            proc.communicate((code + "\n").encode("utf-8")), timeout=60.0
        )
    except asyncio.TimeoutError:
        proc.kill()
        raise HTTPException(status_code=504, detail="O Claude CLI não respondeu ao código a tempo.")
    finally:
        _PENDING_CODE_LOGINS.pop(key, None)

    if proc.returncode != 0:
        output = " ".join(
            part.decode("utf-8", errors="replace").strip() for part in (out_b, err_b) if part
        )
        detail = output.split("Login failed:")[-1].strip() if "Login failed:" in output else output
        raise HTTPException(
            status_code=400,
            detail=f"O Claude recusou o código. {detail[-300:]}".strip(),
        )

    # Login completo (escopos de perfil, org, MCP e plugins): o token de
    # ``setup-token`` salvo antes, se houver, teria precedência e o anularia.
    config.save_oauth_token(None)
    invalidate_models_cache()
    return await get_auth_status()


async def start_setup_token() -> AuthLoginResponse:
    """Abre um terminal interativo executando ``claude setup-token`` para gerar token OAuth da assinatura."""
    cli_path = _resolve_cli_path()
    if not cli_path:
        return AuthLoginResponse(
            started=False,
            auth_url=None,
            message="Claude CLI não encontrado no sistema.",
        )

    terminate_pending_login_procs()
    env = config.build_sanitized_subprocess_env()
    env.pop("CLAUDE_CODE_OAUTH_TOKEN", None)

    if os.name == "nt":
        cmd = ["cmd.exe", "/k", f'"{cli_path}" setup-token']
        proc = _spawn_windows_console_process(cmd, env)
        _login_procs().append(proc)
        return AuthLoginResponse(
            started=True,
            auth_url=None,
            message=(
                "Terminal aberto com 'claude setup-token'. Autorize no navegador, "
                "copie o token gerado (sk-ant-oat01-...) e cole no campo abaixo."
            ),
        )

    return AuthLoginResponse(
        started=False,
        auth_url=None,
        message="Execute 'claude setup-token' no seu terminal e cole o token gerado no campo abaixo.",
    )


async def save_subscription_oauth_token(raw_token: str) -> AuthStatusResponse:
    """Valida e persiste um token OAuth da assinatura (``claude setup-token``), bloqueando API keys pagas."""
    token = (raw_token or "").strip()
    if not token:
        raise HTTPException(
            status_code=400,
            detail="Informe o token OAuth gerado por 'claude setup-token'.",
        )
    if token.startswith("sk-ant-api"):
        raise HTTPException(
            status_code=400,
            detail=(
                "Chaves de API Console pagas por uso (sk-ant-api...) não são permitidas. "
                "Use apenas um token OAuth da sua assinatura gerado via 'claude setup-token'."
            ),
        )

    config.save_oauth_token(token)
    config.sanitize_claude_env()
    invalidate_models_cache()
    status = await get_auth_status()
    if not status.logged_in:
        config.save_oauth_token(None)
        config.sanitize_claude_env()
        raise HTTPException(
            status_code=400,
            detail="O token informado não foi reconhecido como uma sessão válida pelo Claude CLI.",
        )
    return status


async def logout_subscription() -> AuthLogoutResponse:
    """Encerra processos pendentes, remove token salvo e executa ``claude auth logout``."""
    terminate_pending_login_procs()
    config.save_oauth_token(None)
    config.sanitize_claude_env()
    invalidate_models_cache()

    cli_path = _resolve_cli_path()
    if not cli_path:
        return AuthLogoutResponse(
            success=False,
            message="Claude CLI não encontrado no sistema.",
        )

    try:
        code, out, err = await _run_cli_capture(["auth", "logout"], timeout=15.0)
        combined = "\n".join(part for part in (out, err) if part).strip()
        return AuthLogoutResponse(
            success=(code == 0),
            message=combined or ("Logout concluído com sucesso." if code == 0 else "Falha ao desconectar."),
        )
    except Exception as exc:
        return AuthLogoutResponse(
            success=False,
            message=f"Erro ao executar logout: {exc}",
        )


def _build_fallback_models_response() -> AuthModelsResponse:
    return AuthModelsResponse(
        models=[m.model_copy() for m in FALLBACK_SUBSCRIPTION_MODELS],
        default_model="opus",
        source="fallback",
    )


async def get_available_models(force_refresh: bool = False) -> AuthModelsResponse:
    """Consulta os modelos reais disponíveis na assinatura Claude via ``ClaudeSDKClient.get_server_info()``."""
    now_mono = time.monotonic()
    cache = _models_cache()
    cached = cache.get("response")
    expires_at = float(cache.get("expires_at") or 0.0)
    if not force_refresh and isinstance(cached, AuthModelsResponse) and now_mono < expires_at:
        return cached

    info = await _get_server_info(force_refresh)
    if info is None:
        return _build_fallback_models_response()

    raw_models = (info or {}).get("models") or []
    if not isinstance(raw_models, list) or not raw_models:
        return _build_fallback_models_response()

    resolved_explicit = {
        str(m.get("resolvedModel") or "").strip()
        for m in raw_models
        if isinstance(m, dict) and str(m.get("value") or "").strip() != "default"
    }

    parsed: list[SubscriptionModelOut] = []
    seen_ids: set[str] = set()
    for item in raw_models:
        if not isinstance(item, dict):
            continue
        val = str(item.get("value") or "").strip()
        if not val or val in seen_ids:
            continue
        resolved = str(item.get("resolvedModel") or "").strip() or None
        if val == "default" and resolved and resolved in resolved_explicit:
            continue
        seen_ids.add(val)
        display = str(item.get("displayName") or val).strip()
        if val == "default":
            display = f"Padrão ({resolved})" if resolved else "Padrão (recomendado)"
        desc = str(item.get("description") or "").strip()
        parsed.append(
            SubscriptionModelOut(
                id=val,
                label=display,
                description=desc,
                resolved_model=resolved,
                is_default=False,
            )
        )

    if not parsed:
        return _build_fallback_models_response()

    default_id = "opus" if any(m.id == "opus" for m in parsed) else parsed[0].id
    for m in parsed:
        m.is_default = m.id == default_id

    response = AuthModelsResponse(
        models=parsed,
        default_model=default_id,
        source="subscription",
    )
    cache["response"] = response
    cache["expires_at"] = time.monotonic() + _MODELS_CACHE_TTL_SECONDS
    return response
