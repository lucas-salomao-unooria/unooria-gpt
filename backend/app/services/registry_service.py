"""Serviço de gerenciamento de Agent Skills e Claude Code Plugins."""

from __future__ import annotations

import asyncio
import io
import json
import logging
import os
import re
import shutil
import subprocess
import time
import zipfile
from pathlib import Path
from typing import Any, Literal

import yaml
from fastapi import HTTPException, UploadFile

from app import config, database
from app.schemas import (
    OrgMarketplaceOut,
    OrgPluginOut,
    OrgRegistryActionResponse,
    OrgRegistryOverviewOut,
    OrgSkillOut,
    PluginCreateRequest,
    PluginDetail,
    PluginSummary,
    PluginUpdateRequest,
    RegistryFileInput,
    RegistryFileItem,
    RegistryToggleResponse,
    RegistryUploadResponse,
    SkillCreateRequest,
    SkillDetail,
    SkillSummary,
    SkillUpdateRequest,
    ValidationResult,
)

# Resolvidos por chamada (e não na importação): no modo multiusuário a pasta do
# Claude é a do usuário da requisição (``config.claude_home()``).
def _synced_plugins_dir() -> Path:
    return config.claude_home() / "plugins" / "synced"


def _synced_skills_dir() -> Path:
    return config.claude_home() / "skills" / "synced"


def _user_skills_dir() -> Path:
    return config.claude_home() / "skills"
logger = logging.getLogger(__name__)

_ORG_CLI_CACHE_TTL_SECONDS = 60.0
_ORG_CLI_CACHE = config.PerUserCache({
    "installed": None,
    "available": None,
    "marketplaces_json": None,
    "marketplaces_text": None,
    "expires_at": 0.0,
})

# Atualização automática dos plugins da org: no máximo a cada 30 min por conta,
# ou na hora quando a pessoa clica em Atualizar.
_ORG_RECONCILE_INTERVAL_SECONDS = 30 * 60
_ORG_RECONCILE_STATE = config.PerUserCache({"last_run": 0.0})

_ORG_MARKETPLACE_CLI_RE = re.compile(r"^[a-zA-Z0-9._/-]+$")
_ORG_PLUGIN_SPEC_RE = re.compile(r"^[a-zA-Z0-9._/@-]+$")

KEBAB_NAME_RE = re.compile(r"^[a-z0-9]+(-[a-z0-9]+)*$")
SCRIPT_EXTENSIONS = {".py", ".sh", ".js", ".ps1", ".ts"}
TEXT_EXTENSIONS = {
    ".md",
    ".markdown",
    ".txt",
    ".py",
    ".sh",
    ".js",
    ".ts",
    ".ps1",
    ".json",
    ".yaml",
    ".yml",
    ".toml",
    ".csv",
    ".html",
    ".css",
}
ALLOWED_SKILL_FRONTMATTER_KEYS = {
    "name",
    "description",
    "license",
    "compatibility",
    "allowed-tools",
    "allowed_tools",
    "disable-model-invocation",
    "disable_model_invocation",
    "metadata",
}
FORBIDDEN_IN_CLAUDE_PLUGIN_DIR = {
    "skills",
    "commands",
    "agents",
    "scripts",
    "hooks",
    ".mcp.json",
}


def validate_kebab_name(name: str) -> str:
    """Valida que o identificador segue estritamente kebab-case."""
    cleaned = name.strip()
    if not cleaned or len(cleaned) > 64 or not KEBAB_NAME_RE.match(cleaned):
        raise HTTPException(
            status_code=400,
            detail=(
                f"Nome inválido '{name}'. Use kebab-case (apenas letras minúsculas, "
                "números e hífens simples, ex.: 'document-insights')."
            ),
        )
    return cleaned


def normalize_to_kebab_name(raw: str) -> str:
    """Converte um nome arbitrário (arquivo ou pasta) para kebab-case seguro."""
    stem = Path(raw).stem if "." in raw else raw
    lowered = stem.lower().strip()
    kebab = re.sub(r"[^a-z0-9]+", "-", lowered).strip("-")
    kebab = re.sub(r"-{2,}", "-", kebab)
    if not kebab or not KEBAB_NAME_RE.match(kebab):
        raise HTTPException(
            status_code=400,
            detail=f"Não foi possível derivar um nome kebab-case válido a partir de '{raw}'.",
        )
    return kebab[:64].strip("-")


def safe_rel_path(raw_path: str) -> Path:
    """Valida e normaliza caminho relativo bloqueando path traversal / zip-slip."""
    if not raw_path or "\x00" in raw_path:
        raise HTTPException(status_code=400, detail="Caminho de arquivo inválido.")

    normalized = raw_path.replace("\\", "/").strip()
    if normalized.startswith("/") or re.match(r"^[a-zA-Z]:", normalized):
        raise HTTPException(
            status_code=400,
            detail=f"Caminho absoluto não permitido: '{raw_path}'.",
        )

    parts = [p for p in normalized.split("/") if p not in ("", ".")]
    if not parts or any(p == ".." for p in parts):
        raise HTTPException(
            status_code=400,
            detail=f"Caminho relativo inseguro detectado: '{raw_path}'.",
        )

    return Path(*parts)


def write_safe_file(root_dir: Path, raw_rel_path: str, data: bytes | str) -> Path:
    """Grava arquivo dentro de ``root_dir`` garantindo confinamento ao diretório raiz."""
    rel = safe_rel_path(raw_rel_path)
    root_resolved = root_dir.resolve()
    target = (root_resolved / rel).resolve()
    if not target.is_relative_to(root_resolved):
        raise HTTPException(
            status_code=400,
            detail=f"Tentativa de path traversal bloqueada: '{raw_rel_path}'.",
        )
    target.parent.mkdir(parents=True, exist_ok=True)
    if isinstance(data, bytes):
        target.write_bytes(data)
    else:
        target.write_text(data, encoding="utf-8")
    return target


def _normalize_files_input(
    files: list[RegistryFileInput] | dict[str, str] | None,
) -> dict[str, str]:
    """Converte entrada de arquivos (lista ou dict) para ``{rel_path: content}``."""
    if not files:
        return {}
    if isinstance(files, dict):
        return {str(k): str(v) for k, v in files.items()}
    return {item.path: item.content for item in files}


def _collect_dir_files(base_dir: Path, include_content: bool = False) -> tuple[list[str], list[RegistryFileItem]]:
    """Lista arquivos relativos de um diretório e opcionalmente seus conteúdos textuais."""
    paths: list[str] = []
    items: list[RegistryFileItem] = []
    if not base_dir.is_dir():
        return paths, items

    for file_path in sorted(base_dir.rglob("*")):
        if not file_path.is_file():
            continue
        rel = file_path.relative_to(base_dir).as_posix()
        paths.append(rel)
        if include_content:
            size = file_path.stat().st_size
            is_text = file_path.suffix.lower() in TEXT_EXTENSIONS or file_path.name in {".mcp.json"}
            content: str | None = None
            if is_text:
                try:
                    content = file_path.read_text(encoding="utf-8")
                except UnicodeDecodeError:
                    is_text = False
            items.append(
                RegistryFileItem(
                    path=rel,
                    size_bytes=size,
                    is_text=is_text,
                    content=content,
                )
            )
    return paths, items


def parse_skill_markdown(content: str) -> tuple[dict[str, Any], str]:
    """Separa frontmatter YAML e corpo Markdown de um ``SKILL.md``."""
    match = re.match(r"^---\r?\n(.*?)\r?\n---\r?\n?(.*)$", content, re.DOTALL)
    if not match:
        return {}, content.strip()
    yaml_raw, body = match.group(1), match.group(2)
    try:
        parsed = yaml.safe_load(yaml_raw)
        if not isinstance(parsed, dict):
            return {}, body.strip()
        return parsed, body.strip()
    except yaml.YAMLError:
        return {}, content.strip()


def build_skill_markdown(
    *,
    name: str,
    description: str,
    instructions: str = "",
    license_name: str | None = None,
    compatibility: str | None = None,
    allowed_tools: str | list[str] | None = None,
    disable_model_invocation: bool | None = None,
    metadata: dict[str, Any] | None = None,
) -> str:
    """Constrói um ``SKILL.md`` válido no padrão internacional de Agent Skills."""
    fm: dict[str, Any] = {
        "name": name,
        "description": description.strip(),
    }
    if license_name:
        fm["license"] = license_name
    if compatibility:
        fm["compatibility"] = compatibility
    if allowed_tools:
        if isinstance(allowed_tools, list):
            fm["allowed-tools"] = " ".join(allowed_tools)
        else:
            fm["allowed-tools"] = allowed_tools
    if disable_model_invocation is not None:
        fm["disable-model-invocation"] = bool(disable_model_invocation)
    if metadata:
        fm["metadata"] = metadata

    yaml_text = yaml.safe_dump(
        fm,
        sort_keys=False,
        allow_unicode=True,
        default_flow_style=False,
    ).strip()
    body = instructions.strip() or f"# {name}\n\n{description.strip()}"
    return f"---\n{yaml_text}\n---\n\n{body}\n"


def _ensure_skill_frontmatter(
    raw_md: str,
    *,
    fallback_name: str,
) -> str:
    """Garante que um arquivo Markdown tenha frontmatter YAML válido de Skill."""
    fm, body = parse_skill_markdown(raw_md)
    if fm and isinstance(fm.get("name"), str) and isinstance(fm.get("description"), str) and fm["description"].strip():
        return raw_md if raw_md.endswith("\n") else raw_md + "\n"

    # Extrair nome e descrição razoáveis se ausentes
    final_name = normalize_to_kebab_name(str(fm.get("name") or fallback_name))
    desc = str(fm.get("description") or "").strip()
    if not desc:
        for line in (body or raw_md).splitlines():
            clean_line = line.strip().lstrip("#").strip()
            if clean_line and clean_line != "---":
                desc = clean_line[:1024]
                break
    if not desc:
        desc = f"Skill {final_name} importada via upload."

    return build_skill_markdown(
        name=final_name,
        description=desc[:1024],
        instructions=body or raw_md,
        license_name=fm.get("license"),
        compatibility=fm.get("compatibility"),
        allowed_tools=fm.get("allowed-tools") or fm.get("allowed_tools"),
        disable_model_invocation=fm.get("disable-model-invocation"),
        metadata=fm.get("metadata") if isinstance(fm.get("metadata"), dict) else None,
    )


async def _run_cli_plugin_validate(target_dir: Path) -> tuple[bool | None, list[str], list[str], str | None]:
    """Executa ``claude plugin validate --json <path>`` tratando avisos/erros de forma graciosa."""
    cli_path = config.CLAUDE_CLI_PATH
    if not cli_path or not os.path.isfile(cli_path):
        return None, [], ["Claude CLI não disponível para validação externa."], None

    try:
        def _exec() -> subprocess.CompletedProcess[bytes]:
            return subprocess.run(
                [cli_path, "plugin", "validate", "--json", str(target_dir)],
                capture_output=True,
                timeout=15.0,
                env=config.build_sanitized_subprocess_env(),
            )

        completed = await asyncio.to_thread(_exec)
        stdout_b = completed.stdout
        stderr_b = completed.stderr
        returncode = completed.returncode
    except subprocess.TimeoutExpired:
        return None, [], ["Tempo limite excedido ao executar 'claude plugin validate'."], None
    except Exception as exc:
        return None, [], [f"Não foi possível executar validação via CLI: {exc}"], None

    stdout_s = stdout_b.decode("utf-8", errors="replace").strip()
    stderr_s = stderr_b.decode("utf-8", errors="replace").strip()
    combined = "\n".join(p for p in (stdout_s, stderr_s) if p).strip() or None

    cli_errors: list[str] = []
    cli_warnings: list[str] = []

    if stdout_s:
        try:
            report = json.loads(stdout_s)
            if isinstance(report, dict):
                for err in report.get("errors") or []:
                    msg = err.get("message") if isinstance(err, dict) else str(err)
                    if msg:
                        cli_errors.append(f"[CLI] {msg}")
                for warn in report.get("warnings") or []:
                    msg = warn.get("message") if isinstance(warn, dict) else str(warn)
                    if msg:
                        cli_warnings.append(f"[CLI] {msg}")
                valid_flag = report.get("valid")
                if isinstance(valid_flag, bool):
                    return valid_flag, cli_errors, cli_warnings, combined
        except json.JSONDecodeError:
            pass

    if returncode == 0:
        return True, cli_errors, cli_warnings, combined

    # Se CLI falhou sem JSON estruturado, registra como aviso caso seja incompatibilidade de subcomando/diretório
    if combined:
        cli_warnings.append(f"[CLI exit={returncode}] {combined}")
    return None, cli_errors, cli_warnings, combined


async def validate_skill_dir(skill_dir: Path, expected_name: str | None = None) -> ValidationResult:
    """Executa validação local + CLI para uma Agent Skill."""
    errors: list[str] = []
    warnings: list[str] = []

    skill_md_path = skill_dir / "SKILL.md"
    if not skill_md_path.is_file():
        errors.append("Arquivo obrigatório 'SKILL.md' não encontrado na raiz da skill.")
        return ValidationResult(valid=False, errors=errors, warnings=warnings)

    raw_md = skill_md_path.read_text(encoding="utf-8", errors="replace")
    match = re.match(r"^---\r?\n(.*?)\r?\n---\r?\n?(.*)$", raw_md, re.DOTALL)
    if not match:
        errors.append("'SKILL.md' precisa conter frontmatter YAML delimitado por '---'.")
        return ValidationResult(valid=False, errors=errors, warnings=warnings)

    try:
        fm = yaml.safe_load(match.group(1))
    except yaml.YAMLError as exc:
        errors.append(f"Frontmatter YAML inválido em 'SKILL.md': {exc}")
        return ValidationResult(valid=False, errors=errors, warnings=warnings)

    if not isinstance(fm, dict):
        errors.append("O frontmatter YAML de 'SKILL.md' deve ser um objeto chave-valor.")
        return ValidationResult(valid=False, errors=errors, warnings=warnings)

    fm_name = fm.get("name")
    if not isinstance(fm_name, str) or not fm_name.strip():
        errors.append("Campo obrigatório 'name' ausente no frontmatter de 'SKILL.md'.")
    else:
        if not KEBAB_NAME_RE.match(fm_name.strip()) or len(fm_name.strip()) > 64:
            errors.append(f"Campo 'name' ('{fm_name}') deve seguir kebab-case (<= 64 caracteres).")
        dir_name = expected_name or skill_dir.name
        if fm_name.strip() != dir_name:
            errors.append(
                f"O 'name' do frontmatter ('{fm_name}') deve coincidir com o diretório da skill ('{dir_name}')."
            )

    fm_desc = fm.get("description")
    if not isinstance(fm_desc, str) or not fm_desc.strip():
        errors.append("Campo obrigatório 'description' ausente ou vazio em 'SKILL.md'.")
    elif len(fm_desc.strip()) > 1024:
        errors.append(
            f"Campo 'description' excede o limite de 1024 caracteres ({len(fm_desc.strip())})."
        )

    for key in fm:
        if key not in ALLOWED_SKILL_FRONTMATTER_KEYS:
            warnings.append(f"Campo não padrão no frontmatter: '{key}'.")
        elif key == "allowed_tools":
            warnings.append("Use 'allowed-tools' (com hífen) no frontmatter em vez de 'allowed_tools'.")

    if not match.group(2).strip():
        warnings.append("O corpo de instruções após o frontmatter em 'SKILL.md' está vazio.")

    cli_valid, cli_errors, cli_warnings, cli_output = await _run_cli_plugin_validate(skill_dir)
    errors.extend(cli_errors)
    warnings.extend(cli_warnings)
    if cli_valid is False and not cli_errors:
        warnings.append("Validador CLI retornou estado não válido sem detalhes estruturados.")

    return ValidationResult(
        valid=(len(errors) == 0),
        errors=errors,
        warnings=warnings,
        cli_output=cli_output,
    )


async def validate_plugin_dir(plugin_dir: Path, expected_name: str | None = None) -> ValidationResult:
    """Executa validação local + CLI para um Claude Code Plugin."""
    errors: list[str] = []
    warnings: list[str] = []

    manifest_dir = plugin_dir / ".claude-plugin"
    manifest_path = manifest_dir / "plugin.json"
    if not manifest_path.is_file():
        errors.append("Manifesto obrigatório '.claude-plugin/plugin.json' não encontrado.")
        return ValidationResult(valid=False, errors=errors, warnings=warnings)

    # Regra estrita: componentes nunca ficam dentro de .claude-plugin/
    for item in manifest_dir.iterdir():
        if item.name in FORBIDDEN_IN_CLAUDE_PLUGIN_DIR:
            errors.append(
                f"Estrutura inválida: '{item.name}' deve ficar na raiz do plugin, nunca dentro de '.claude-plugin/'."
            )

    try:
        manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
    except json.JSONDecodeError as exc:
        errors.append(f"'.claude-plugin/plugin.json' contém JSON inválido: {exc}")
        return ValidationResult(valid=False, errors=errors, warnings=warnings)

    if not isinstance(manifest, dict):
        errors.append("'.claude-plugin/plugin.json' deve ser um objeto JSON.")
        return ValidationResult(valid=False, errors=errors, warnings=warnings)

    p_name = manifest.get("name")
    if not isinstance(p_name, str) or not p_name.strip():
        errors.append("Campo obrigatório 'name' ausente em 'plugin.json'.")
    else:
        if not KEBAB_NAME_RE.match(p_name.strip()) or len(p_name.strip()) > 64:
            errors.append(f"Campo 'name' ('{p_name}') em 'plugin.json' deve ser kebab-case.")
        dir_name = expected_name or plugin_dir.name
        if p_name.strip() != dir_name:
            errors.append(
                f"O campo 'name' ('{p_name}') deve coincidir com a pasta do plugin ('{dir_name}')."
            )

    p_version = manifest.get("version")
    if not isinstance(p_version, str) or not p_version.strip():
        errors.append("Campo obrigatório 'version' ausente em 'plugin.json'.")

    p_desc = manifest.get("description")
    if not isinstance(p_desc, str) or not p_desc.strip():
        errors.append("Campo obrigatório 'description' ausente em 'plugin.json'.")

    if not manifest.get("author"):
        errors.append("Campo obrigatório 'author' ausente em 'plugin.json'.")

    # Validar sub-skills dentro de skills/ se houver
    skills_sub = plugin_dir / "skills"
    if skills_sub.is_dir():
        for sub in sorted(skills_sub.iterdir()):
            if sub.is_dir():
                sub_res = await validate_skill_dir(sub, expected_name=sub.name)
                for err in sub_res.errors:
                    errors.append(f"[skills/{sub.name}] {err}")
                for warn in sub_res.warnings:
                    warnings.append(f"[skills/{sub.name}] {warn}")

    cli_valid, cli_errors, cli_warnings, cli_output = await _run_cli_plugin_validate(plugin_dir)
    errors.extend(cli_errors)
    warnings.extend(cli_warnings)
    if cli_valid is False and not cli_errors:
        errors.append("Validação via 'claude plugin validate' reprovou este plugin.")

    return ValidationResult(
        valid=(len(errors) == 0),
        errors=errors,
        warnings=warnings,
        cli_output=cli_output,
    )


# --- Sincronização e estado ---


def _is_enabled(kind: str, name: str, default: bool = True) -> tuple[bool, str]:
    state = database.get_registry_state(kind, name)
    if state is None:
        state = database.set_registry_state(kind, name, default)
    return bool(state["enabled"]), state["updated_at"]


def _workspace_skill_needs_import(workspace_skill_dir: Path, store_skill_dir: Path) -> bool:
    """Retorna True se a skill do workspace for nova ou mais recente que a do store."""
    if not store_skill_dir.is_dir():
        return True
    for src_file in workspace_skill_dir.rglob("*"):
        if not src_file.is_file():
            continue
        rel = src_file.relative_to(workspace_skill_dir)
        dst_file = store_skill_dir / rel
        if not dst_file.is_file():
            return True
        try:
            if src_file.stat().st_mtime_ns > dst_file.stat().st_mtime_ns:
                return True
        except OSError:
            return True
    return False


def import_workspace_skills_to_store() -> list[str]:
    """Importa ou atualiza no ``skills_store`` skills criadas pelo Claude em ``.claude/skills/``."""
    workspace_skills_dir = config.AGENT_WORKSPACE_DIR / ".claude" / "skills"
    if not workspace_skills_dir.is_dir():
        return []

    config.SKILLS_STORE_DIR.mkdir(parents=True, exist_ok=True)
    imported: list[str] = []

    for entry in sorted(workspace_skills_dir.iterdir()):
        if not entry.is_dir():
            continue
        name = entry.name
        if len(name) > 64 or not KEBAB_NAME_RE.match(name):
            continue
        if not (entry / "SKILL.md").is_file():
            continue

        existing_state = database.get_registry_state("skill", name)
        if existing_state is not None and not existing_state["enabled"]:
            continue

        store_dir = config.SKILLS_STORE_DIR / name
        if not _workspace_skill_needs_import(entry, store_dir):
            continue

        if store_dir.exists():
            shutil.rmtree(store_dir)
        shutil.copytree(entry, store_dir)
        database.set_registry_state("skill", name, True)
        imported.append(name)

    return imported


def sync_active_skills() -> list[str]:
    """Espelha apenas as skills habilitadas em ``data/agent_workspace/.claude/skills/``."""
    import_workspace_skills_to_store()
    target_root = config.AGENT_WORKSPACE_DIR / ".claude" / "skills"
    target_root.mkdir(parents=True, exist_ok=True)
    config.SKILLS_STORE_DIR.mkdir(parents=True, exist_ok=True)

    active_names: set[str] = set()
    for skill_dir in sorted(config.SKILLS_STORE_DIR.iterdir()):
        if not skill_dir.is_dir():
            continue
        name = skill_dir.name
        enabled, _ = _is_enabled("skill", name, default=True)
        dest = target_root / name
        if enabled:
            active_names.add(name)
            if dest.exists():
                shutil.rmtree(dest)
            shutil.copytree(skill_dir, dest)
        elif dest.exists():
            shutil.rmtree(dest)

    for existing in list(target_root.iterdir()):
        if existing.name not in active_names:
            if existing.is_dir():
                shutil.rmtree(existing)
            else:
                existing.unlink(missing_ok=True)

    return sorted(active_names)


def get_active_plugin_paths() -> list[Path]:
    """Retorna os caminhos dos plugins locais habilitados."""
    config.PLUGINS_STORE_DIR.mkdir(parents=True, exist_ok=True)
    active: list[Path] = []
    for plugin_dir in sorted(config.PLUGINS_STORE_DIR.iterdir()):
        if not plugin_dir.is_dir():
            continue
        if not (plugin_dir / ".claude-plugin" / "plugin.json").is_file():
            continue
        enabled, _ = _is_enabled("plugin", plugin_dir.name, default=True)
        if enabled:
            active.append(plugin_dir)
    return active


# --- Seeds iniciais ---


def seed_defaults() -> None:
    """Popula a skill ``document-insights`` e o plugin ``mission-toolkit`` se os stores estiverem vazios."""
    config.ensure_directories()

    existing_skills = [p for p in config.SKILLS_STORE_DIR.iterdir() if p.is_dir()]
    if not existing_skills:
        skill_dir = config.SKILLS_STORE_DIR / "document-insights"
        skill_md = build_skill_markdown(
            name="document-insights",
            description=(
                "Analisa documentos extraídos em Markdown e gera estatísticas objetivas "
                "(contagem de palavras, linhas, tempo de leitura, headings, tabelas e termos mais frequentes)."
            ),
            license_name="MIT",
            allowed_tools="Read Bash",
            instructions=(
                "# Document Insights\n\n"
                "Use esta skill quando o usuário pedir análise quantitativa, diagnóstico de extensão, "
                "densidade de tópicos ou estatísticas de documentos enviados.\n\n"
                "## Como usar o script auxiliar\n\n"
                "Execute o script Python localizado nesta skill passando o caminho do arquivo `.extracted.md`:\n\n"
                "```bash\n"
                "python .claude/skills/document-insights/scripts/doc_stats.py \"<caminho_do_arquivo.md>\"\n"
                "```\n\n"
                "O script retorna um JSON estruturado com:\n"
                "- `word_count`, `line_count`, `char_count`\n"
                "- `reading_time_minutes`\n"
                "- `headings_count` e `tables_count`\n"
                "- `top_words` (principais termos relevantes)\n"
            ),
        )
        doc_stats_py = r'''"""Calcula métricas estatísticas e estruturais de um documento Markdown/texto."""

from __future__ import annotations

import argparse
import json
import re
from collections import Counter
from pathlib import Path

STOPWORDS = {
    "a", "as", "o", "os", "um", "uma", "uns", "umas", "de", "da", "do", "das", "dos",
    "em", "na", "no", "nas", "nos", "por", "para", "com", "sem", "sob", "sobre",
    "e", "ou", "mas", "que", "se", "como", "mais", "menos", "muito", "muita",
    "ao", "aos", "à", "às", "pelo", "pela", "pelos", "pelas", "entre", "até",
    "é", "são", "foi", "ser", "estar", "ter", "há", "não", "sim", "isso", "isto",
    "the", "and", "or", "for", "with", "that", "this", "from", "are", "was", "were",
    "into", "your", "have", "has", "not", "but", "can", "will",
}


def analyze_document(file_path: Path) -> dict:
    """Analisa o arquivo e retorna dicionário com métricas."""
    text = file_path.read_text(encoding="utf-8", errors="replace")
    lines = text.splitlines()
    words = re.findall(r"[A-Za-zÀ-ÖØ-öø-ÿ0-9_-]+", text)
    word_count = len(words)
    reading_time_minutes = round(max(0.1, word_count / 200.0), 2) if word_count else 0.0

    headings_count = sum(1 for line in lines if re.match(r"^\s{0,3}#{1,6}\s+\S+", line))
    tables_count = sum(
        1 for line in lines if re.match(r"^\s*\|(?:\s*:?-{3,}:?\s*\|)+\s*$", line)
    )

    filtered = [
        w.lower()
        for w in words
        if len(w) >= 3 and w.lower() not in STOPWORDS and not w.isdigit()
    ]
    top_words = [
        {"word": word, "count": count}
        for word, count in Counter(filtered).most_common(10)
    ]

    return {
        "file": str(file_path),
        "word_count": word_count,
        "line_count": len(lines),
        "char_count": len(text),
        "reading_time_minutes": reading_time_minutes,
        "headings_count": headings_count,
        "tables_count": tables_count,
        "top_words": top_words,
    }


def main() -> None:
    parser = argparse.ArgumentParser(description="Estatísticas de documento Markdown.")
    parser.add_argument("path", help="Caminho do arquivo a ser analisado.")
    args = parser.parse_args()
    target = Path(args.path)
    if not target.is_file():
        raise SystemExit(json.dumps({"error": f"Arquivo não encontrado: {target}"}, ensure_ascii=False))
    result = analyze_document(target)
    print(json.dumps(result, ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()
'''
        write_safe_file(skill_dir, "SKILL.md", skill_md)
        write_safe_file(skill_dir, "scripts/doc_stats.py", doc_stats_py)
        database.set_registry_state("skill", "document-insights", True)

    existing_plugins = [p for p in config.PLUGINS_STORE_DIR.iterdir() if p.is_dir()]
    if not existing_plugins:
        plugin_dir = config.PLUGINS_STORE_DIR / "mission-toolkit"
        plugin_json = {
            "name": "mission-toolkit",
            "version": "1.0.0",
            "description": (
                "Toolkit completo para estruturação de missões, geração de relatórios "
                "executivos e análise coordenada por agente especialista."
            ),
            "author": {
                "name": "Gerador de Missões",
            },
        }
        structured_report_md = build_skill_markdown(
            name="structured-report",
            description=(
                "Padroniza e formata relatórios de missão executivos em Markdown com "
                "resumo, objetivos, riscos e próximos passos."
            ),
            license_name="MIT",
            allowed_tools="Read Write Bash",
            instructions=(
                "# Structured Report\n\n"
                "Sempre que precisar consolidar achados em um relatório formal de missão, "
                "utilize este formato padrão ou invoque `scripts/format_report.py`.\n\n"
                "```bash\n"
                "python scripts/format_report.py --title \"Título da Missão\" --summary \"Resumo executivo\"\n"
                "```\n"
            ),
        )
        format_report_py = '''"""Formatador de relatório executivo de missão em Markdown."""

from __future__ import annotations

import argparse
import json
from pathlib import Path


def format_markdown_report(title: str, summary: str, items: list[str] | None = None) -> str:
    """Gera estrutura Markdown padronizada de relatório."""
    bullets = "\n".join(f"- {item}" for item in (items or ["Definir entregas iniciais"]))
    return (
        f"# {title}\n\n"
        f"## Resumo Executivo\n\n{summary}\n\n"
        f"## Ações e Marcos\n\n{bullets}\n"
    )


def main() -> None:
    parser = argparse.ArgumentParser(description="Formata relatório de missão em Markdown.")
    parser.add_argument("--title", default="Relatório de Missão")
    parser.add_argument("--summary", default="Consolidado gerado automaticamente.")
    parser.add_argument("--input-json", default=None, help="Arquivo JSON opcional com title/summary/items.")
    args = parser.parse_args()

    title = args.title
    summary = args.summary
    items: list[str] | None = None
    if args.input_json:
        data = json.loads(Path(args.input_json).read_text(encoding="utf-8"))
        title = data.get("title", title)
        summary = data.get("summary", summary)
        items = data.get("items")

    print(format_markdown_report(title, summary, items))


if __name__ == "__main__":
    main()
'''
        relatorio_cmd_md = (
            "---\n"
            "description: Gera um relatório executivo estruturado da missão atual em Português Brasileiro.\n"
            "---\n\n"
            "Compile os documentos anexados e o histórico desta conversa em um relatório executivo contendo:\n"
            "1. Contexto e Objetivo da Missão\n"
            "2. Achados Principais com Evidências\n"
            "3. Riscos e Mitigações\n"
            "4. Plano de Ação Priorizado\n"
        )
        analista_chefe_md = (
            "---\n"
            "name: analista-chefe\n"
            "description: Especialista sênior em síntese estratégica, verificação cruzada de documentos e planos de missão.\n"
            "---\n\n"
            "Você é o Analista-Chefe da missão. Revise criticamente os fatos extraídos, "
            "destaque lacunas de informação e proponha recomendações acionáveis em Português Brasileiro.\n"
        )

        write_safe_file(
            plugin_dir,
            ".claude-plugin/plugin.json",
            json.dumps(plugin_json, ensure_ascii=False, indent=2) + "\n",
        )
        write_safe_file(plugin_dir, "skills/structured-report/SKILL.md", structured_report_md)
        write_safe_file(plugin_dir, "skills/structured-report/scripts/format_report.py", format_report_py)
        write_safe_file(plugin_dir, "commands/relatorio.md", relatorio_cmd_md)
        write_safe_file(plugin_dir, "agents/analista-chefe.md", analista_chefe_md)
        database.set_registry_state("plugin", "mission-toolkit", True)


# --- CRUD Skills ---


def _build_skill_summary(skill_dir: Path, include_detail: bool = False) -> SkillSummary | SkillDetail:
    name = skill_dir.name
    enabled, updated_at = _is_enabled("skill", name, default=True)
    skill_md_path = skill_dir / "SKILL.md"
    raw_md = skill_md_path.read_text(encoding="utf-8", errors="replace") if skill_md_path.is_file() else ""
    fm, body = parse_skill_markdown(raw_md)
    file_paths, file_items = _collect_dir_files(skill_dir, include_content=include_detail)

    common = {
        "name": name,
        "description": str(fm.get("description") or ""),
        "enabled": enabled,
        "license": fm.get("license"),
        "compatibility": fm.get("compatibility"),
        "allowed_tools": fm.get("allowed-tools") or fm.get("allowed_tools"),
        "disable_model_invocation": bool(
            fm.get("disable-model-invocation") or fm.get("disable_model_invocation") or False
        ),
        "metadata": fm.get("metadata") if isinstance(fm.get("metadata"), dict) else None,
        "files": file_paths,
        "updated_at": updated_at,
    }
    if not include_detail:
        return SkillSummary(**common)
    return SkillDetail(
        **common,
        skill_md=raw_md,
        frontmatter=fm,
        body=body,
        file_items=file_items,
    )


def list_skills() -> list[SkillSummary]:
    """Lista todas as skills registradas."""
    config.SKILLS_STORE_DIR.mkdir(parents=True, exist_ok=True)
    results: list[SkillSummary] = []
    for skill_dir in sorted(config.SKILLS_STORE_DIR.iterdir()):
        if skill_dir.is_dir():
            summary = _build_skill_summary(skill_dir, include_detail=False)
            assert isinstance(summary, SkillSummary)
            results.append(summary)
    return results


def get_skill(name: str) -> SkillDetail:
    """Retorna os detalhes e arquivos de uma skill."""
    clean_name = validate_kebab_name(name)
    skill_dir = config.SKILLS_STORE_DIR / clean_name
    if not skill_dir.is_dir():
        raise HTTPException(status_code=404, detail=f"Skill '{clean_name}' não encontrada.")
    detail = _build_skill_summary(skill_dir, include_detail=True)
    assert isinstance(detail, SkillDetail)
    return detail


def create_skill(payload: SkillCreateRequest) -> SkillDetail:
    """Cria uma nova skill no store e sincroniza no workspace do agente."""
    clean_name = validate_kebab_name(payload.name)
    skill_dir = config.SKILLS_STORE_DIR / clean_name
    if skill_dir.exists():
        raise HTTPException(status_code=409, detail=f"Skill '{clean_name}' já existe.")

    files_map = _normalize_files_input(payload.files)
    if payload.skill_md:
        skill_md_content = _ensure_skill_frontmatter(payload.skill_md, fallback_name=clean_name)
    elif "SKILL.md" in files_map:
        skill_md_content = _ensure_skill_frontmatter(files_map["SKILL.md"], fallback_name=clean_name)
    else:
        desc = (payload.description or "").strip()
        if not desc:
            raise HTTPException(
                status_code=400,
                detail="Informe 'description' ou 'skill_md' válido para criar a skill.",
            )
        skill_md_content = build_skill_markdown(
            name=clean_name,
            description=desc,
            instructions=payload.instructions or "",
            license_name=payload.license,
            compatibility=payload.compatibility,
            allowed_tools=payload.allowed_tools,
            disable_model_invocation=payload.disable_model_invocation,
            metadata=payload.metadata,
        )

    skill_dir.mkdir(parents=True, exist_ok=True)
    try:
        write_safe_file(skill_dir, "SKILL.md", skill_md_content)
        for rel_path, content in files_map.items():
            if rel_path == "SKILL.md":
                continue
            write_safe_file(skill_dir, rel_path, content)
    except Exception:
        shutil.rmtree(skill_dir, ignore_errors=True)
        raise

    database.set_registry_state("skill", clean_name, payload.enabled)
    sync_active_skills()
    return get_skill(clean_name)


def update_skill(name: str, payload: SkillUpdateRequest) -> SkillDetail:
    """Atualiza uma skill existente e re-sincroniza o workspace."""
    clean_name = validate_kebab_name(name)
    skill_dir = config.SKILLS_STORE_DIR / clean_name
    if not skill_dir.is_dir():
        raise HTTPException(status_code=404, detail=f"Skill '{clean_name}' não encontrada.")

    current = get_skill(clean_name)
    if payload.skill_md is not None:
        new_skill_md = _ensure_skill_frontmatter(payload.skill_md, fallback_name=clean_name)
        write_safe_file(skill_dir, "SKILL.md", new_skill_md)
    elif any(
        val is not None
        for val in (
            payload.description,
            payload.instructions,
            payload.license,
            payload.compatibility,
            payload.allowed_tools,
            payload.disable_model_invocation,
            payload.metadata,
        )
    ):
        new_skill_md = build_skill_markdown(
            name=clean_name,
            description=payload.description if payload.description is not None else current.description,
            instructions=payload.instructions if payload.instructions is not None else current.body,
            license_name=payload.license if payload.license is not None else current.license,
            compatibility=payload.compatibility if payload.compatibility is not None else current.compatibility,
            allowed_tools=payload.allowed_tools if payload.allowed_tools is not None else current.allowed_tools,
            disable_model_invocation=(
                payload.disable_model_invocation
                if payload.disable_model_invocation is not None
                else current.disable_model_invocation
            ),
            metadata=payload.metadata if payload.metadata is not None else current.metadata,
        )
        write_safe_file(skill_dir, "SKILL.md", new_skill_md)

    if payload.files is not None:
        files_map = _normalize_files_input(payload.files)
        # Se files for enviado explicitamente no PUT, substitui arquivos auxiliares preservando SKILL.md se não reenviado
        for existing in list(skill_dir.rglob("*")):
            if existing.is_file() and existing.relative_to(skill_dir).as_posix() != "SKILL.md":
                existing.unlink()
        for rel_path, content in files_map.items():
            if rel_path == "SKILL.md" and payload.skill_md is None:
                write_safe_file(skill_dir, "SKILL.md", _ensure_skill_frontmatter(content, fallback_name=clean_name))
            elif rel_path != "SKILL.md":
                write_safe_file(skill_dir, rel_path, content)

    if payload.enabled is not None:
        database.set_registry_state("skill", clean_name, payload.enabled)
    else:
        database.set_registry_state("skill", clean_name, current.enabled)

    sync_active_skills()
    return get_skill(clean_name)


def toggle_skill(name: str, enabled: bool | None = None) -> RegistryToggleResponse:
    """Alterna ou define o estado de ativação de uma skill."""
    clean_name = validate_kebab_name(name)
    skill_dir = config.SKILLS_STORE_DIR / clean_name
    if not skill_dir.is_dir():
        raise HTTPException(status_code=404, detail=f"Skill '{clean_name}' não encontrada.")

    current_enabled, _ = _is_enabled("skill", clean_name, default=True)
    new_enabled = (not current_enabled) if enabled is None else enabled
    state = database.set_registry_state("skill", clean_name, new_enabled)
    sync_active_skills()
    return RegistryToggleResponse(
        kind="skill",
        name=clean_name,
        enabled=state["enabled"],
        updated_at=state["updated_at"],
    )


async def validate_skill(name: str) -> ValidationResult:
    """Valida uma skill existente no store."""
    clean_name = validate_kebab_name(name)
    skill_dir = config.SKILLS_STORE_DIR / clean_name
    if not skill_dir.is_dir():
        raise HTTPException(status_code=404, detail=f"Skill '{clean_name}' não encontrada.")
    return await validate_skill_dir(skill_dir, expected_name=clean_name)


def delete_skill(name: str) -> bool:
    """Exclui uma skill do store, do workspace e do banco."""
    clean_name = validate_kebab_name(name)
    skill_dir = config.SKILLS_STORE_DIR / clean_name
    if not skill_dir.is_dir():
        raise HTTPException(status_code=404, detail=f"Skill '{clean_name}' não encontrada.")
    shutil.rmtree(skill_dir, ignore_errors=True)
    workspace_skill_dir = config.AGENT_WORKSPACE_DIR / ".claude" / "skills" / clean_name
    shutil.rmtree(workspace_skill_dir, ignore_errors=True)
    database.delete_registry_state("skill", clean_name)
    sync_active_skills()
    return True


def export_skill_zip(name: str) -> tuple[str, bytes]:
    """Empacota uma skill em arquivo ``.zip`` em memória."""
    clean_name = validate_kebab_name(name)
    skill_dir = config.SKILLS_STORE_DIR / clean_name
    if not skill_dir.is_dir():
        raise HTTPException(status_code=404, detail=f"Skill '{clean_name}' não encontrada.")
    return f"{clean_name}.zip", _zip_directory(skill_dir, clean_name)


# --- CRUD Plugins ---


def _count_plugin_components(plugin_dir: Path) -> dict[str, int]:
    """Conta os componentes principais de um plugin."""
    skills_dir = plugin_dir / "skills"
    commands_dir = plugin_dir / "commands"
    agents_dir = plugin_dir / "agents"
    scripts_dir = plugin_dir / "scripts"
    hooks_dir = plugin_dir / "hooks"
    return {
        "skills": len([p for p in skills_dir.iterdir() if p.is_dir()]) if skills_dir.is_dir() else 0,
        "commands": len(list(commands_dir.glob("*.md"))) if commands_dir.is_dir() else 0,
        "agents": len(list(agents_dir.glob("*.md"))) if agents_dir.is_dir() else 0,
        "scripts": len([p for p in scripts_dir.rglob("*") if p.is_file()]) if scripts_dir.is_dir() else 0,
        "hooks": len([p for p in hooks_dir.rglob("*") if p.is_file()]) if hooks_dir.is_dir() else 0,
        "mcp": 1 if (plugin_dir / ".mcp.json").is_file() else 0,
    }


def _build_plugin_summary(plugin_dir: Path, include_detail: bool = False) -> PluginSummary | PluginDetail:
    name = plugin_dir.name
    enabled, updated_at = _is_enabled("plugin", name, default=True)
    manifest_path = plugin_dir / ".claude-plugin" / "plugin.json"
    manifest: dict[str, Any] = {}
    if manifest_path.is_file():
        try:
            loaded = json.loads(manifest_path.read_text(encoding="utf-8", errors="replace"))
            if isinstance(loaded, dict):
                manifest = loaded
        except json.JSONDecodeError:
            manifest = {}

    file_paths, file_items = _collect_dir_files(plugin_dir, include_content=include_detail)
    common = {
        "name": name,
        "version": str(manifest.get("version") or "0.0.0"),
        "description": str(manifest.get("description") or ""),
        "author": manifest.get("author"),
        "enabled": enabled,
        "components": _count_plugin_components(plugin_dir),
        "files": file_paths,
        "updated_at": updated_at,
    }
    if not include_detail:
        return PluginSummary(**common)
    return PluginDetail(
        **common,
        plugin_json=manifest,
        file_items=file_items,
    )


def list_plugins() -> list[PluginSummary]:
    """Lista todos os plugins registrados."""
    config.PLUGINS_STORE_DIR.mkdir(parents=True, exist_ok=True)
    results: list[PluginSummary] = []
    for plugin_dir in sorted(config.PLUGINS_STORE_DIR.iterdir()):
        if plugin_dir.is_dir():
            summary = _build_plugin_summary(plugin_dir, include_detail=False)
            assert isinstance(summary, PluginSummary)
            results.append(summary)
    return results


def get_plugin(name: str) -> PluginDetail:
    """Retorna os detalhes completos de um plugin."""
    clean_name = validate_kebab_name(name)
    plugin_dir = config.PLUGINS_STORE_DIR / clean_name
    if not plugin_dir.is_dir():
        raise HTTPException(status_code=404, detail=f"Plugin '{clean_name}' não encontrado.")
    detail = _build_plugin_summary(plugin_dir, include_detail=True)
    assert isinstance(detail, PluginDetail)
    return detail


def create_plugin(payload: PluginCreateRequest) -> PluginDetail:
    """Cria um novo plugin no store garantindo `.claude-plugin/plugin.json` na raiz correta."""
    clean_name = validate_kebab_name(payload.name)
    plugin_dir = config.PLUGINS_STORE_DIR / clean_name
    if plugin_dir.exists():
        raise HTTPException(status_code=409, detail=f"Plugin '{clean_name}' já existe.")

    files_map = _normalize_files_input(payload.files)
    manifest = dict(payload.plugin_json or {})
    manifest.setdefault("name", clean_name)
    manifest.setdefault("version", payload.version)
    manifest.setdefault("description", payload.description or f"Plugin {clean_name}")
    if payload.author is not None:
        manifest["author"] = payload.author
    elif "author" not in manifest:
        manifest["author"] = {"name": "Usuário"}

    if "name" in manifest:
        manifest["name"] = clean_name

    # Impede criação indevida de componentes dentro de .claude-plugin/
    for rel_path in files_map:
        rel_obj = safe_rel_path(rel_path)
        if len(rel_obj.parts) >= 2 and rel_obj.parts[0] == ".claude-plugin" and rel_obj.parts[1] in FORBIDDEN_IN_CLAUDE_PLUGIN_DIR:
            raise HTTPException(
                status_code=400,
                detail=f"Arquivo '{rel_path}' inválido: componentes de plugin devem ficar na raiz, não dentro de '.claude-plugin/'.",
            )

    plugin_dir.mkdir(parents=True, exist_ok=True)
    try:
        write_safe_file(
            plugin_dir,
            ".claude-plugin/plugin.json",
            json.dumps(manifest, ensure_ascii=False, indent=2) + "\n",
        )
        for rel_path, content in files_map.items():
            if safe_rel_path(rel_path).as_posix() == ".claude-plugin/plugin.json":
                continue
            write_safe_file(plugin_dir, rel_path, content)
    except Exception:
        shutil.rmtree(plugin_dir, ignore_errors=True)
        raise

    database.set_registry_state("plugin", clean_name, payload.enabled)
    return get_plugin(clean_name)


def update_plugin(name: str, payload: PluginUpdateRequest) -> PluginDetail:
    """Atualiza um plugin existente."""
    clean_name = validate_kebab_name(name)
    plugin_dir = config.PLUGINS_STORE_DIR / clean_name
    if not plugin_dir.is_dir():
        raise HTTPException(status_code=404, detail=f"Plugin '{clean_name}' não encontrado.")

    current = get_plugin(clean_name)
    manifest = dict(payload.plugin_json) if payload.plugin_json is not None else dict(current.plugin_json)
    manifest["name"] = clean_name
    if payload.version is not None:
        manifest["version"] = payload.version
    elif "version" not in manifest:
        manifest["version"] = current.version
    if payload.description is not None:
        manifest["description"] = payload.description
    elif "description" not in manifest:
        manifest["description"] = current.description
    if payload.author is not None:
        manifest["author"] = payload.author

    if payload.files is not None:
        files_map = _normalize_files_input(payload.files)
        for rel_path in files_map:
            rel_obj = safe_rel_path(rel_path)
            if len(rel_obj.parts) >= 2 and rel_obj.parts[0] == ".claude-plugin" and rel_obj.parts[1] in FORBIDDEN_IN_CLAUDE_PLUGIN_DIR:
                raise HTTPException(
                    status_code=400,
                    detail=f"Arquivo '{rel_path}' inválido: componentes não podem ficar dentro de '.claude-plugin/'.",
                )
        for existing in list(plugin_dir.rglob("*")):
            if existing.is_file() and existing.relative_to(plugin_dir).as_posix() != ".claude-plugin/plugin.json":
                existing.unlink()
        for rel_path, content in files_map.items():
            if safe_rel_path(rel_path).as_posix() == ".claude-plugin/plugin.json" and payload.plugin_json is None:
                continue
            write_safe_file(plugin_dir, rel_path, content)

    write_safe_file(
        plugin_dir,
        ".claude-plugin/plugin.json",
        json.dumps(manifest, ensure_ascii=False, indent=2) + "\n",
    )

    if payload.enabled is not None:
        database.set_registry_state("plugin", clean_name, payload.enabled)
    else:
        database.set_registry_state("plugin", clean_name, current.enabled)

    return get_plugin(clean_name)


def toggle_plugin(name: str, enabled: bool | None = None) -> RegistryToggleResponse:
    """Alterna ou define o estado de ativação de um plugin."""
    clean_name = validate_kebab_name(name)
    plugin_dir = config.PLUGINS_STORE_DIR / clean_name
    if not plugin_dir.is_dir():
        raise HTTPException(status_code=404, detail=f"Plugin '{clean_name}' não encontrado.")

    current_enabled, _ = _is_enabled("plugin", clean_name, default=True)
    new_enabled = (not current_enabled) if enabled is None else enabled
    state = database.set_registry_state("plugin", clean_name, new_enabled)
    return RegistryToggleResponse(
        kind="plugin",
        name=clean_name,
        enabled=state["enabled"],
        updated_at=state["updated_at"],
    )


async def validate_plugin(name: str) -> ValidationResult:
    """Valida um plugin existente no store."""
    clean_name = validate_kebab_name(name)
    plugin_dir = config.PLUGINS_STORE_DIR / clean_name
    if not plugin_dir.is_dir():
        raise HTTPException(status_code=404, detail=f"Plugin '{clean_name}' não encontrado.")
    return await validate_plugin_dir(plugin_dir, expected_name=clean_name)


def delete_plugin(name: str) -> bool:
    """Remove um plugin do store e do banco."""
    clean_name = validate_kebab_name(name)
    plugin_dir = config.PLUGINS_STORE_DIR / clean_name
    if not plugin_dir.is_dir():
        raise HTTPException(status_code=404, detail=f"Plugin '{clean_name}' não encontrado.")
    shutil.rmtree(plugin_dir, ignore_errors=True)
    database.delete_registry_state("plugin", clean_name)
    return True


def export_plugin_zip(name: str) -> tuple[str, bytes]:
    """Empacota um plugin em ``.zip`` em memória."""
    clean_name = validate_kebab_name(name)
    plugin_dir = config.PLUGINS_STORE_DIR / clean_name
    if not plugin_dir.is_dir():
        raise HTTPException(status_code=404, detail=f"Plugin '{clean_name}' não encontrado.")
    return f"{clean_name}.zip", _zip_directory(plugin_dir, clean_name)


def _zip_directory(source_dir: Path, root_prefix: str) -> bytes:
    """Compacta ``source_dir`` em memória sob a pasta raiz ``root_prefix``."""
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w", compression=zipfile.ZIP_DEFLATED) as zf:
        for file_path in sorted(source_dir.rglob("*")):
            if not file_path.is_file():
                continue
            rel = file_path.relative_to(source_dir).as_posix()
            zf.write(file_path, arcname=f"{root_prefix}/{rel}")
    return buf.getvalue()


# --- Upload Inteligente (.zip ou múltiplos arquivos soltos) ---


def _unwrap_single_root_folder(entries: dict[str, bytes]) -> tuple[dict[str, bytes], str | None]:
    """Se todos os arquivos estiverem sob uma única pasta raiz, desencapsula essa pasta."""
    if not entries:
        return entries, None
    first_segments = {Path(p).parts[0] for p in entries if len(Path(p).parts) > 1}
    has_root_files = any(len(Path(p).parts) == 1 for p in entries)
    if not has_root_files and len(first_segments) == 1:
        root_name = next(iter(first_segments))
        unwrapped = {
            Path(*Path(p).parts[1:]).as_posix(): content
            for p, content in entries.items()
        }
        return unwrapped, root_name
    return entries, None


def _extract_zip_entries(zip_bytes: bytes) -> dict[str, bytes]:
    """Extrai entradas de um ``.zip`` em memória validando contra zip-slip."""
    entries: dict[str, bytes] = {}
    try:
        with zipfile.ZipFile(io.BytesIO(zip_bytes), "r") as zf:
            for info in zf.infolist():
                if info.is_dir():
                    continue
                raw_name = info.filename.replace("\\", "/")
                if raw_name.startswith("__MACOSX/") or Path(raw_name).name == ".DS_Store":
                    continue
                rel = safe_rel_path(raw_name)
                entries[rel.as_posix()] = zf.read(info.filename)
    except zipfile.BadZipFile as exc:
        raise HTTPException(status_code=400, detail=f"Arquivo ZIP inválido ou corrompido: {exc}") from exc

    if not entries:
        raise HTTPException(status_code=400, detail="O arquivo ZIP enviado está vazio.")
    return entries


async def upload_registry_package(
    files: list[UploadFile],
    *,
    relative_paths_json: str | None = None,
    name_hint: str | None = None,
    kind_hint: str | None = None,
    enabled: bool = True,
) -> RegistryUploadResponse:
    """Importa um pacote (.zip) ou conjunto de arquivos soltos (.md + scripts) como Skill ou Plugin."""
    if not files:
        raise HTTPException(status_code=400, detail="Nenhum arquivo foi enviado.")

    rel_paths_override: list[str] | None = None
    if relative_paths_json:
        try:
            parsed_paths = json.loads(relative_paths_json)
            if not isinstance(parsed_paths, list) or not all(isinstance(p, str) for p in parsed_paths):
                raise ValueError("relative_paths deve ser uma lista JSON de strings.")
            rel_paths_override = parsed_paths
        except Exception as exc:
            raise HTTPException(status_code=400, detail=f"'relative_paths' inválido: {exc}") from exc

    if rel_paths_override is not None and len(rel_paths_override) != len(files):
        raise HTTPException(
            status_code=400,
            detail="O tamanho de 'relative_paths' deve corresponder ao número de arquivos enviados.",
        )

    entries: dict[str, bytes] = {}
    inferred_root_name: str | None = None

    if len(files) == 1 and (files[0].filename or "").lower().endswith(".zip"):
        zip_bytes = await files[0].read()
        raw_entries = _extract_zip_entries(zip_bytes)
        entries, inferred_root_name = _unwrap_single_root_folder(raw_entries)
        if not inferred_root_name and files[0].filename:
            inferred_root_name = Path(files[0].filename).stem
    else:
        for idx, upload in enumerate(files):
            raw_rel = rel_paths_override[idx] if rel_paths_override else (upload.filename or f"arquivo_{idx}.md")
            safe_rel = safe_rel_path(raw_rel)
            entries[safe_rel.as_posix()] = await upload.read()
        entries, unwrapped_root = _unwrap_single_root_folder(entries)
        inferred_root_name = unwrapped_root

    # Detecta Plugin vs Skill
    is_plugin = ".claude-plugin/plugin.json" in entries or (kind_hint == "plugin" and ".claude-plugin/plugin.json" in entries)

    if is_plugin:
        try:
            manifest = json.loads(entries[".claude-plugin/plugin.json"].decode("utf-8"))
        except Exception as exc:
            raise HTTPException(status_code=400, detail=f"Manifesto 'plugin.json' inválido: {exc}") from exc
        if not isinstance(manifest, dict):
            raise HTTPException(status_code=400, detail="Manifesto 'plugin.json' deve ser um objeto JSON.")

        raw_name = name_hint or manifest.get("name") or inferred_root_name or "custom-plugin"
        final_name = normalize_to_kebab_name(str(raw_name))
        manifest["name"] = final_name
        manifest.setdefault("version", "1.0.0")
        manifest.setdefault("description", f"Plugin {final_name}")
        manifest.setdefault("author", {"name": "Upload"})
        entries[".claude-plugin/plugin.json"] = (
            json.dumps(manifest, ensure_ascii=False, indent=2) + "\n"
        ).encode("utf-8")

        target_dir = config.PLUGINS_STORE_DIR / final_name
        if target_dir.exists():
            shutil.rmtree(target_dir)
        target_dir.mkdir(parents=True, exist_ok=True)
        try:
            for rel_str, data in entries.items():
                write_safe_file(target_dir, rel_str, data)
        except Exception:
            shutil.rmtree(target_dir, ignore_errors=True)
            raise

        database.set_registry_state("plugin", final_name, enabled)
        validation = await validate_plugin_dir(target_dir, expected_name=final_name)
        stored_files, _ = _collect_dir_files(target_dir, include_content=False)
        return RegistryUploadResponse(
            kind="plugin",
            name=final_name,
            enabled=enabled,
            files=stored_files,
            validation=validation,
            message=f"Plugin '{final_name}' importado com sucesso.",
        )

    # Fluxo Skill: normaliza arquivos soltos se necessário
    normalized_entries: dict[str, bytes] = {}
    root_md_candidates: list[str] = []

    for rel_str, data in entries.items():
        rel_obj = Path(rel_str)
        if len(rel_obj.parts) == 1 and rel_obj.suffix.lower() in {".md", ".markdown"}:
            if rel_obj.name == "SKILL.md":
                normalized_entries["SKILL.md"] = data
            else:
                root_md_candidates.append(rel_str)
                normalized_entries[rel_str] = data
        elif len(rel_obj.parts) == 1 and rel_obj.suffix.lower() in SCRIPT_EXTENSIONS:
            normalized_entries[f"scripts/{rel_obj.name}"] = data
        else:
            normalized_entries[rel_str] = data

    # Se não veio SKILL.md explícito, promove o .md solto principal para SKILL.md
    promoted_md_name: str | None = None
    if "SKILL.md" not in normalized_entries:
        if root_md_candidates:
            chosen_md = root_md_candidates[0]
            promoted_md_name = Path(chosen_md).stem
            normalized_entries["SKILL.md"] = normalized_entries.pop(chosen_md)
        else:
            raise HTTPException(
                status_code=400,
                detail="Pacote inválido: envie '.claude-plugin/plugin.json' (Plugin) ou 'SKILL.md' / arquivo '.md' (Skill).",
            )

    raw_skill_md = normalized_entries["SKILL.md"].decode("utf-8", errors="replace")
    fm, _ = parse_skill_markdown(raw_skill_md)
    raw_name = (
        name_hint
        or (fm.get("name") if isinstance(fm.get("name"), str) else None)
        or inferred_root_name
        or promoted_md_name
        or "custom-skill"
    )
    final_name = normalize_to_kebab_name(str(raw_name))
    normalized_skill_md = _ensure_skill_frontmatter(raw_skill_md, fallback_name=final_name)
    # Garante que o name no frontmatter coincida com o diretório final
    fm_final, body_final = parse_skill_markdown(normalized_skill_md)
    if fm_final.get("name") != final_name:
        normalized_skill_md = build_skill_markdown(
            name=final_name,
            description=str(fm_final.get("description") or f"Skill {final_name}"),
            instructions=body_final,
            license_name=fm_final.get("license"),
            compatibility=fm_final.get("compatibility"),
            allowed_tools=fm_final.get("allowed-tools") or fm_final.get("allowed_tools"),
            disable_model_invocation=fm_final.get("disable-model-invocation"),
            metadata=fm_final.get("metadata") if isinstance(fm_final.get("metadata"), dict) else None,
        )
    normalized_entries["SKILL.md"] = normalized_skill_md.encode("utf-8")

    target_dir = config.SKILLS_STORE_DIR / final_name
    if target_dir.exists():
        shutil.rmtree(target_dir)
    target_dir.mkdir(parents=True, exist_ok=True)
    try:
        for rel_str, data in normalized_entries.items():
            write_safe_file(target_dir, rel_str, data)
    except Exception:
        shutil.rmtree(target_dir, ignore_errors=True)
        raise

    database.set_registry_state("skill", final_name, enabled)
    sync_active_skills()
    validation = await validate_skill_dir(target_dir, expected_name=final_name)
    stored_files, _ = _collect_dir_files(target_dir, include_content=False)
    return RegistryUploadResponse(
        kind="skill",
        name=final_name,
        enabled=enabled,
        files=stored_files,
        validation=validation,
        message=f"Skill '{final_name}' importada com sucesso.",
    )


# --- Registry da Organização (claude.ai synced & usuário) ---


def _resolve_cli_path() -> str | None:
    """Resolve o caminho do executável ``claude`` se disponível no sistema."""
    candidate = config.CLAUDE_CLI_PATH
    if candidate and os.path.isfile(candidate):
        return candidate
    return shutil.which("claude")


def invalidate_org_registry_cache() -> None:
    """Invalida o cache em memória dos dados consultados via Claude CLI."""
    _ORG_CLI_CACHE["installed"] = None
    _ORG_CLI_CACHE["available"] = None
    _ORG_CLI_CACHE["marketplaces_json"] = None
    _ORG_CLI_CACHE["marketplaces_text"] = None
    _ORG_CLI_CACHE["expires_at"] = 0.0
    # Plugin instalado/removido muda também os comandos `/` e skills da conta.
    from app.services import auth_service as _auth_service

    _auth_service.invalidate_models_cache()


def _marketplace_slug(name: str) -> str:
    slug = re.sub(r"[^a-z0-9]+", "-", (name or "").lower()).strip("-")
    return f"claudeai-{slug}" if slug else ""


def _parse_marketplace_list_text(raw_text: str) -> dict[str, dict[str, Any]]:
    """Extrai ``cli_name``, ``configured`` e ``add_command`` da saída de ``claude plugin marketplace list``."""
    by_key: dict[str, dict[str, Any]] = {}
    last_entry: dict[str, Any] | None = None

    for raw_line in (raw_text or "").splitlines():
        line = raw_line.strip()
        if not line:
            continue

        if line.startswith("> "):
            body = line[2:].strip()
            listed_match = re.match(
                r'^([^\s]+)\s+\(listed as "([^"]+)"\)(.*)$',
                body,
            )
            if listed_match:
                cli_name = listed_match.group(1).strip()
                listed_name = listed_match.group(2).strip()
                tail = listed_match.group(3).lower()
                if cli_name == "(no":
                    last_entry = None
                    continue
                entry = {
                    "cli_name": cli_name,
                    "listed_name": listed_name,
                    "configured": "not added" not in tail,
                    "add_command": None,
                }
                by_key[cli_name] = entry
                by_key[listed_name] = entry
                last_entry = entry
            else:
                token = body.split()[0] if body else ""
                if token and not token.startswith("("):
                    entry = {
                        "cli_name": token,
                        "listed_name": token,
                        "configured": "not added" not in body.lower(),
                        "add_command": None,
                    }
                    by_key[token] = entry
                    last_entry = entry
                else:
                    last_entry = None
        elif line.startswith("Add:") and last_entry is not None:
            add_cmd = line[len("Add:") :].strip()
            last_entry["add_command"] = add_cmd
            if not last_entry.get("cli_name") and "--claudeai" in add_cmd:
                last_entry["cli_name"] = add_cmd.rsplit(" ", 1)[-1].strip()
    return by_key


def _run_cli_sync(args: list[str], timeout: float) -> subprocess.CompletedProcess[bytes]:
    cli_path = _resolve_cli_path()
    if not cli_path:
        raise FileNotFoundError("Claude CLI não disponível")
    return subprocess.run(
        [cli_path, *args],
        capture_output=True,
        timeout=timeout,
        env=config.build_sanitized_subprocess_env(),
    )


async def _fetch_org_cli_metadata(force_refresh: bool = False) -> dict[str, Any]:
    """Consulta metadados de plugins e marketplaces via CLI com cache TTL de 60s."""
    now_mono = time.monotonic()
    expires_at = float(_ORG_CLI_CACHE.get("expires_at") or 0.0)
    if (
        not force_refresh
        and now_mono < expires_at
        and _ORG_CLI_CACHE.get("installed") is not None
    ):
        return {
            "installed": _ORG_CLI_CACHE["installed"] or [],
            "available": _ORG_CLI_CACHE["available"] or [],
            "marketplaces_json": _ORG_CLI_CACHE["marketplaces_json"] or [],
            "marketplaces_text": _ORG_CLI_CACHE["marketplaces_text"] or "",
        }

    cli_path = _resolve_cli_path()
    if not cli_path:
        return {
            "installed": [],
            "available": [],
            "marketplaces_json": [],
            "marketplaces_text": "",
        }

    installed_items: list[dict[str, Any]] = []
    available_items: list[dict[str, Any]] = []
    marketplaces_json: list[dict[str, Any]] = []
    marketplaces_text = ""

    # 1. plugin list --json (rápido)
    try:
        res_inst = await asyncio.to_thread(_run_cli_sync, ["plugin", "list", "--json"], 10.0)
        if res_inst.returncode == 0 and res_inst.stdout:
            parsed = json.loads(res_inst.stdout.decode("utf-8", errors="replace"))
            if isinstance(parsed, list):
                installed_items = [x for x in parsed if isinstance(x, dict)]
    except Exception:
        pass

    # 2. plugin list --available --json (inclui plugins disponíveis nos marketplaces da org)
    try:
        res_avail = await asyncio.to_thread(
            _run_cli_sync,
            ["plugin", "list", "--available", "--json"],
            12.0,
        )
        if res_avail.returncode == 0 and res_avail.stdout:
            parsed = json.loads(res_avail.stdout.decode("utf-8", errors="replace"))
            if isinstance(parsed, dict):
                if not installed_items and isinstance(parsed.get("installed"), list):
                    installed_items = [x for x in parsed["installed"] if isinstance(x, dict)]
                if isinstance(parsed.get("available"), list):
                    available_items = [x for x in parsed["available"] if isinstance(x, dict)]
    except Exception:
        pass

    # 3. plugin marketplace list --json e texto
    try:
        res_mp_json = await asyncio.to_thread(
            _run_cli_sync,
            ["plugin", "marketplace", "list", "--json"],
            10.0,
        )
        if res_mp_json.returncode == 0 and res_mp_json.stdout:
            parsed = json.loads(res_mp_json.stdout.decode("utf-8", errors="replace"))
            if isinstance(parsed, list):
                marketplaces_json = [x for x in parsed if isinstance(x, dict)]
    except Exception:
        pass

    try:
        res_mp_txt = await asyncio.to_thread(
            _run_cli_sync,
            ["plugin", "marketplace", "list"],
            10.0,
        )
        if res_mp_txt.returncode == 0 and res_mp_txt.stdout:
            marketplaces_text = res_mp_txt.stdout.decode("utf-8", errors="replace")
    except Exception:
        pass

    _ORG_CLI_CACHE["installed"] = installed_items
    _ORG_CLI_CACHE["available"] = available_items
    _ORG_CLI_CACHE["marketplaces_json"] = marketplaces_json
    _ORG_CLI_CACHE["marketplaces_text"] = marketplaces_text
    _ORG_CLI_CACHE["expires_at"] = time.monotonic() + _ORG_CLI_CACHE_TTL_SECONDS

    return {
        "installed": installed_items,
        "available": available_items,
        "marketplaces_json": marketplaces_json,
        "marketplaces_text": marketplaces_text,
    }


def _resolve_synced_plugin_dir(bucket: Path, name: str, generation: Any) -> Path | None:
    if generation is not None:
        candidate = bucket / f"{name}~g{generation}"
        if candidate.is_dir():
            return candidate
    plain = bucket / name
    if plain.is_dir():
        return plain

    def _gen_number(path: Path) -> int:
        suffix = path.name.rsplit("~g", 1)[-1]
        return int(suffix) if suffix.isdigit() else -1

    gen_matches = sorted(
        (p for p in bucket.glob(f"{name}~g*") if p.is_dir()),
        key=_gen_number,
        reverse=True,
    )
    return gen_matches[0] if gen_matches else None


def _plugin_manifest_version(plugin_dir: Path | None) -> str:
    """Versão declarada em ``.claude-plugin/plugin.json`` (ex.: ``0.8.0``)."""
    if plugin_dir is None:
        return ""
    try:
        data = json.loads((plugin_dir / ".claude-plugin" / "plugin.json").read_text(encoding="utf-8"))
    except Exception:
        return ""
    return str(data.get("version") or "").strip() if isinstance(data, dict) else ""


def _dir_has_scripts(base_dir: Path) -> bool:
    scripts_dir = base_dir / "scripts"
    if scripts_dir.is_dir() and any(p.is_file() for p in scripts_dir.rglob("*")):
        return True
    return any(
        p.is_file() and p.suffix.lower() in SCRIPT_EXTENSIONS
        for p in base_dir.rglob("*")
    )


def _list_plugin_skills(plugin_dir: Path | None) -> list[str]:
    if plugin_dir is None or not plugin_dir.is_dir():
        return []
    skills_dir = plugin_dir / "skills"
    if not skills_dir.is_dir():
        return []
    return sorted(
        sub.name
        for sub in skills_dir.iterdir()
        if sub.is_dir() and (sub / "SKILL.md").is_file()
    )


def _synced_plugin_names() -> set[str]:
    """Nomes dos plugins que a org entrega já sincronizados (``plugins/synced``)."""
    names: set[str] = set()
    root = _synced_plugins_dir()
    if not root.is_dir():
        return names
    for bucket in root.iterdir():
        manifest_file = bucket / "manifest.json"
        if not bucket.is_dir() or not manifest_file.is_file():
            continue
        try:
            data = json.loads(manifest_file.read_text(encoding="utf-8"))
        except Exception:
            continue
        for entry in (data.get("plugins") if isinstance(data, dict) else None) or []:
            if isinstance(entry, dict) and str(entry.get("name") or "").strip():
                names.add(str(entry["name"]).strip())
    return names


def _is_org_hosted_marketplace(mp_name: str) -> bool:
    """Marketplaces hospedados pela org no claude.ai (``claudeai-*``)."""
    return mp_name.startswith("claudeai-")


_ORG_SYNC_LOCKS: dict[str, asyncio.Lock] = {}


def _org_sync_lock() -> asyncio.Lock:
    """Lock do sync forçado da org, um por pessoa (chave de credenciais)."""
    key = config.current_credentials_key()
    lock = _ORG_SYNC_LOCKS.get(key)
    if lock is None:
        lock = _ORG_SYNC_LOCKS[key] = asyncio.Lock()
    return lock


_ORG_SYNC_LOG_MARKERS = ("plugins_sync", "skills_sync", "plugin install", "Sync completed", "timed out")


def _log_org_sync_result(res: subprocess.CompletedProcess[bytes], elapsed: float) -> None:
    """Registra como terminou o sync forçado, com os eventos de sync do ``--debug`` do CLI."""
    output = (res.stderr or b"").decode("utf-8", errors="replace") + "\n" + (
        res.stdout or b""
    ).decode("utf-8", errors="replace")
    events = [
        line.strip()[:300]
        for line in output.splitlines()
        if any(marker in line for marker in _ORG_SYNC_LOG_MARKERS)
    ]
    # WARNING: o nível INFO do app não chega aos logs do Cloud Run.
    logger.warning(
        "Sync da org: código %s em %.1fs; eventos (%d): %s",
        res.returncode,
        elapsed,
        len(events),
        " | ".join(events[-40:]) or output.strip()[-800:],
    )


_ORG_SYNC_PROMPT = "Responda apenas: ok"
_ORG_SYNC_TIMEOUT_SECONDS = 270.0


def _run_org_sync_session() -> subprocess.CompletedProcess[bytes]:
    """Abre uma sessão curta do CLI para ele baixar os plugins e skills da org.

    O CLI só sincroniza ``plugins/synced`` e ``skills/synced`` ao iniciar uma
    sessão; ``plugin list`` lê o que já está em disco. Roda numa pasta vazia
    para não carregar as configurações de nenhum projeto.
    """
    import tempfile

    cli_path = _resolve_cli_path()
    if not cli_path:
        raise FileNotFoundError("Claude CLI não disponível")
    with tempfile.TemporaryDirectory(prefix="org-sync-") as cwd:
        return subprocess.run(
            [cli_path, "-p", _ORG_SYNC_PROMPT, "--model", "haiku", "--max-turns", "1", "--debug"],
            capture_output=True,
            timeout=_ORG_SYNC_TIMEOUT_SECONDS,
            cwd=cwd,
            env=config.build_org_sync_session_env(forced=True),
        )


# Sobras do sync com o claude.ai. Gerações antigas só saem depois de a vigente
# estar em disco há um tempo (uma resposta em andamento pode estar lendo a
# anterior); downloads interrompidos em ``.staging`` e cache de plugin da org
# desinstalado saem depois de 1 h sem mudança.
_STALE_GENERATION_GRACE_SECONDS = 10 * 60
_STALE_LEFTOVER_SECONDS = 60 * 60
_GENERATION_SUFFIX_RE = re.compile(r"^~g(\d+)$")


def _synced_generation(dirname: str, name: str) -> int | None:
    """0 para a pasta sem sufixo, N para ``nome~gN``; None se for de outro plugin."""
    if dirname == name:
        return 0
    if not dirname.startswith(name):
        return None
    match = _GENERATION_SUFFIX_RE.match(dirname[len(name):])
    return int(match.group(1)) if match else None


def _newest_mtime(path: Path) -> float:
    """Mtime mais recente dentro de ``path`` (pastas no gcsfuse nem sempre têm mtime)."""
    newest: float | None = None
    try:
        for child in path.rglob("*"):
            if child.is_file():
                mtime = child.stat().st_mtime
                newest = mtime if newest is None else max(newest, mtime)
        if newest is None:
            newest = path.stat().st_mtime
    except OSError:
        pass
    return newest or 0.0


def _remove_tree(path: Path) -> bool:
    try:
        if path.is_dir():
            shutil.rmtree(path)
        else:
            path.unlink()
        return True
    except FileNotFoundError:
        return True
    except OSError as exc:
        logger.warning("Não deu para remover %s: %s", path, exc)
        return False


def prune_stale_synced_items(now: float | None = None) -> list[str]:
    """Apaga o que o sync da org deixou para trás e que nenhuma sessão nova usa.

    - gerações anteriores à que o ``manifest.json`` aponta (``nome``, ``nome~gN``)
      e o ``.meta.json`` de cada uma; gerações mais novas que a do manifest ficam
      (podem ser um sync em andamento);
    - ``.staging`` de plugins e skills sincronizados;
    - cache de plugin de marketplace da org (``claudeai-*``) que não está mais
      instalado.

    Retorna o que foi removido, relativo à pasta do Claude do usuário.
    """
    now = time.time() if now is None else now
    removed: list[Path] = []

    plugins_root = _synced_plugins_dir()
    if plugins_root.is_dir():
        for bucket in plugins_root.iterdir():
            manifest_file = bucket / "manifest.json"
            if not bucket.is_dir() or not manifest_file.is_file():
                continue
            try:
                data = json.loads(manifest_file.read_text(encoding="utf-8"))
            except Exception:
                continue
            entries = data.get("plugins") if isinstance(data, dict) else None
            for entry in entries if isinstance(entries, list) else []:
                if not isinstance(entry, dict):
                    continue
                name = str(entry.get("name") or "").strip()
                if not name:
                    continue
                keep = _resolve_synced_plugin_dir(bucket, name, entry.get("generation"))
                if keep is None:
                    continue
                keep_gen = _synced_generation(keep.name, name)
                if keep_gen is None:
                    continue
                if now - _newest_mtime(keep / ".claude-plugin") < _STALE_GENERATION_GRACE_SECONDS:
                    continue
                for candidate in bucket.iterdir():
                    gen = _synced_generation(candidate.name, name)
                    if gen is None or gen >= keep_gen or not candidate.is_dir():
                        continue
                    if _remove_tree(candidate):
                        removed.append(candidate)
                        _remove_tree(bucket / f"{candidate.name}.meta.json")

    for root in (plugins_root, _synced_skills_dir()):
        if not root.is_dir():
            continue
        for bucket in root.iterdir():
            staging = bucket / ".staging"
            if not bucket.is_dir() or not staging.is_dir():
                continue
            for leftover in staging.iterdir():
                if now - _newest_mtime(leftover) >= _STALE_LEFTOVER_SECONDS and _remove_tree(leftover):
                    removed.append(leftover)

    plugins_home = plugins_root.parent
    cache_root = plugins_home / "cache"
    if cache_root.is_dir():
        installed_paths: list[str] = []
        try:
            installed = json.loads((plugins_home / "installed_plugins.json").read_text(encoding="utf-8"))
            for records in (installed.get("plugins") or {}).values():
                for record in records if isinstance(records, list) else []:
                    if isinstance(record, dict) and record.get("installPath"):
                        installed_paths.append(str(record["installPath"]))
        except FileNotFoundError:
            pass
        except Exception:
            installed_paths = None  # type: ignore[assignment]
        if installed_paths is not None:
            for mp_dir in cache_root.iterdir():
                if not mp_dir.is_dir() or not _is_org_hosted_marketplace(mp_dir.name):
                    continue
                prefix = str(mp_dir) + os.sep
                in_use = any(p == str(mp_dir) or p.startswith(prefix) for p in installed_paths)
                if in_use or now - _newest_mtime(mp_dir) < _STALE_LEFTOVER_SECONDS:
                    continue
                if _remove_tree(mp_dir):
                    removed.append(mp_dir)

    home = config.claude_home()
    names: list[str] = []
    for path in removed:
        try:
            names.append(str(path.relative_to(home)))
        except ValueError:
            names.append(str(path))
    if names:
        logger.info("Limpeza do sync da org: %s", ", ".join(names))
    return names


async def reconcile_org_plugins(force: bool = False) -> tuple[bool, list[str]]:
    """Mantém os plugins da org que a pessoa instalou em dia com a organização.

    - Cópia instalada pela pessoa (``nome@claudeai-*``) de um plugin que a org já
      entrega sincronizado (``nome@synced``): a cópia sobrepõe a da org e congela
      a versão, então é desinstalada e passa a valer a da org.
    - Demais plugins de marketplaces da org: atualiza o marketplace e o plugin.

    Retorna ``(rodou, notas)``; não roda de novo antes de 30 min, salvo ``force``.
    """
    last_run = float(_ORG_RECONCILE_STATE.get("last_run") or 0.0)
    now_mono = time.monotonic()
    if not force and last_run and now_mono - last_run < _ORG_RECONCILE_INTERVAL_SECONDS:
        return False, []
    if not _resolve_cli_path():
        return False, []
    _ORG_RECONCILE_STATE["last_run"] = now_mono

    # Atualizar pedido pela pessoa: força o sync com o claude.ai antes de ler o
    # estado, senão uma versão publicada agora só chega na próxima conversa.
    # Um sync por pessoa de cada vez: dois disputando o mesmo ``.staging`` se
    # atrapalham; quem chega depois espera o que está rodando e usa o resultado.
    if force:
        lock = _org_sync_lock()
        if lock.locked():
            async with lock:
                pass
        else:
            async with lock:
                started = time.monotonic()
                try:
                    res = await asyncio.to_thread(_run_org_sync_session)
                    _log_org_sync_result(res, time.monotonic() - started)
                except Exception as exc:
                    logger.warning("Falha ao forçar o sync da org: %s", exc)

    meta = await _fetch_org_cli_metadata(force_refresh=True)
    synced_names = _synced_plugin_names()
    notes: list[str] = []
    changed = False
    to_update: list[tuple[str, str, str, str]] = []  # (id, nome, marketplace, escopo)

    for item in meta["installed"]:
        item_id = str(item.get("id") or "").strip()
        if "@" not in item_id or item_id.endswith("@synced"):
            continue
        p_name, mp_name = item_id.split("@", 1)
        scope = str(item.get("scope") or "user").strip()
        if not _is_org_hosted_marketplace(mp_name) or scope not in {"user", "project", "local"}:
            continue
        if p_name in synced_names:
            try:
                res = await asyncio.to_thread(
                    _run_cli_sync, ["plugin", "uninstall", item_id, "--scope", scope], 30.0
                )
            except Exception as exc:
                logger.warning("Falha ao remover cópia duplicada %s: %s", item_id, exc)
                continue
            if res.returncode == 0:
                changed = True
                notes.append(
                    f'"{p_name}": cópia duplicada removida; agora vale a versão da organização.'
                )
            else:
                logger.warning(
                    "Falha ao remover cópia duplicada %s: %s",
                    item_id,
                    res.stderr.decode("utf-8", errors="replace").strip(),
                )
        else:
            to_update.append((item_id, p_name, mp_name, scope))

    if to_update:
        versions_before = {
            str(i.get("id")): str(i.get("version") or "") for i in meta["installed"]
        }
        for mp_name in sorted({mp for _, _, mp, _ in to_update}):
            try:
                await asyncio.to_thread(
                    _run_cli_sync, ["plugin", "marketplace", "update", mp_name], 60.0
                )
            except Exception as exc:
                logger.warning("Falha ao atualizar marketplace %s: %s", mp_name, exc)
        for item_id, _, _, scope in to_update:
            try:
                await asyncio.to_thread(
                    _run_cli_sync,
                    ["plugin", "update", item_id, "--scope", scope, "--yes"],
                    90.0,
                )
            except Exception as exc:
                logger.warning("Falha ao atualizar plugin %s: %s", item_id, exc)
        after = await _fetch_org_cli_metadata(force_refresh=True)
        for item in after["installed"]:
            item_id = str(item.get("id") or "")
            new_v = str(item.get("version") or "")
            old_v = versions_before.get(item_id, "")
            if item_id in {i for i, _, _, _ in to_update} and new_v and old_v and new_v != old_v:
                changed = True
                notes.append(f'"{item_id.split("@", 1)[0]}" atualizado: v{old_v} → v{new_v}.')

    try:
        pruned = await asyncio.to_thread(prune_stale_synced_items)
    except Exception as exc:
        logger.warning("Falha na limpeza do sync da org: %s", exc)
        pruned = []
    if pruned:
        changed = True
        notes.append(
            f"Limpeza: {len(pruned)} "
            + ("item antigo removido" if len(pruned) == 1 else "itens antigos removidos")
            + " (versões anteriores e downloads interrompidos)."
        )

    if changed:
        invalidate_org_registry_cache()
    return True, notes


async def get_org_registry_overview(force_refresh: bool = False) -> OrgRegistryOverviewOut:
    """Agrega plugins, skills e marketplaces da organização (claude.ai synced e usuário)."""
    use_org_registry = database.get_use_org_registry()

    org_name: str | None = database.current_org_name().strip() or None
    if not org_name:
        try:
            from app.services import auth_service

            auth_status = await auth_service.get_auth_status()
            if auth_status.email and "@" in auth_status.email:
                org_name = auth_status.email.split("@", 1)[1]
        except Exception:
            pass

    # A reconciliação já consulta o CLI sem cache; não precisa repetir em seguida.
    reconciled, sync_notes = await reconcile_org_plugins(force=force_refresh)
    cli_meta = await _fetch_org_cli_metadata(force_refresh=force_refresh and not reconciled)
    cli_installed_raw: list[dict[str, Any]] = cli_meta["installed"]
    cli_available_raw: list[dict[str, Any]] = cli_meta["available"]
    cli_mp_json: list[dict[str, Any]] = cli_meta["marketplaces_json"]
    cli_mp_parsed = _parse_marketplace_list_text(cli_meta["marketplaces_text"])

    configured_mp_names = {
        str(mp.get("name") or "").strip()
        for mp in cli_mp_json
        if str(mp.get("name") or "").strip()
    }

    # Indexar CLI installed por id e por nome (priorizando @synced quando houver)
    cli_installed_by_id: dict[str, dict[str, Any]] = {}
    cli_synced_by_name: dict[str, dict[str, Any]] = {}
    for item in cli_installed_raw:
        item_id = str(item.get("id") or "").strip()
        if not item_id:
            continue
        cli_installed_by_id[item_id] = item
        base_name = item_id.split("@", 1)[0]
        if item.get("scope") == "synced" or item_id.endswith("@synced"):
            cli_synced_by_name[base_name] = item

    # 1. Marketplaces da organização (.marketplaces.json)
    marketplaces: list[OrgMarketplaceOut] = []
    seen_marketplaces: set[str] = set()
    org_mp_cli_names: set[str] = set()
    org_mp_display_names: set[str] = set()

    if _synced_plugins_dir().is_dir():
        for bucket in sorted(_synced_plugins_dir().iterdir()):
            if not bucket.is_dir():
                continue
            mp_file = bucket / ".marketplaces.json"
            if not mp_file.is_file():
                continue
            try:
                mp_data = json.loads(mp_file.read_text(encoding="utf-8"))
            except Exception:
                continue
            rows = mp_data.get("rows") if isinstance(mp_data, dict) else None
            if not isinstance(rows, list):
                continue

            for row in rows:
                if not isinstance(row, dict):
                    continue
                scope = str(row.get("scope") or "").strip()
                if scope not in {"org", "account"}:
                    continue
                mp_name = str(row.get("name") or "").strip()
                if not mp_name or mp_name in seen_marketplaces:
                    continue
                seen_marketplaces.add(mp_name)
                org_mp_display_names.add(mp_name)

                fallback_slug = _marketplace_slug(mp_name)
                cli_info = cli_mp_parsed.get(mp_name) or cli_mp_parsed.get(fallback_slug) or {}
                cli_name = str(cli_info.get("cli_name") or fallback_slug or "").strip() or None
                if cli_name:
                    org_mp_cli_names.add(cli_name)

                is_configured = (
                    (cli_name in configured_mp_names if cli_name else False)
                    or bool(cli_info.get("configured", False))
                )
                add_cmd = cli_info.get("add_command") or (
                    f"claude plugin marketplace add --claudeai {cli_name}" if cli_name else None
                )
                marketplaces.append(
                    OrgMarketplaceOut(
                        name=mp_name,
                        cli_name=cli_name,
                        scope=scope,
                        configured=is_configured,
                        add_command=add_cmd,
                        updated_at=row.get("updated_at"),
                    )
                )

    # 2. Plugins sincronizados (_synced_plugins_dir()/*/manifest.json)
    plugins: list[OrgPluginOut] = []
    seen_plugin_names: set[str] = set()
    seen_plugin_ids: set[str] = set()

    if _synced_plugins_dir().is_dir():
        for bucket in sorted(_synced_plugins_dir().iterdir()):
            if not bucket.is_dir():
                continue
            manifest_file = bucket / "manifest.json"
            if not manifest_file.is_file():
                continue
            try:
                m_data = json.loads(manifest_file.read_text(encoding="utf-8"))
            except Exception:
                continue
            raw_plugins = m_data.get("plugins") if isinstance(m_data, dict) else None
            if not isinstance(raw_plugins, list):
                continue

            for entry in raw_plugins:
                if not isinstance(entry, dict):
                    continue
                p_name = str(entry.get("name") or "").strip()
                if not p_name:
                    continue
                plugin_id = f"{p_name}@synced"
                cli_item = cli_synced_by_name.get(p_name) or cli_installed_by_id.get(plugin_id)

                local_dir = _resolve_synced_plugin_dir(bucket, p_name, entry.get("generation"))
                cli_install_path = str(cli_item.get("installPath") or "").strip() if cli_item else ""
                # A geração que o manifest aponta é a vigente; o CLI pode ainda
                # informar a pasta de uma geração antiga que não foi limpa.
                resolved_path: Path | None = None
                if local_dir is not None and local_dir.is_dir():
                    resolved_path = local_dir
                elif cli_install_path and Path(cli_install_path).is_dir():
                    resolved_path = Path(cli_install_path)

                notes = cli_item.get("notes") if cli_item and isinstance(cli_item.get("notes"), list) else []
                note_details = (
                    cli_item.get("noteDetails")
                    if cli_item and isinstance(cli_item.get("noteDetails"), list)
                    else []
                )
                is_shadowed = any(
                    "shadowed" in str(nd.get("type") or "").lower()
                    for nd in note_details
                    if isinstance(nd, dict)
                ) or any("not loaded" in str(n).lower() or "precedence" in str(n).lower() for n in notes)

                shadowed_by: str | None = None
                active_version: str | None = None
                if is_shadowed:
                    for nd in note_details:
                        related = str(nd.get("related") or "").strip() if isinstance(nd, dict) else ""
                        if related:
                            shadowed_by = related
                            active_item = cli_installed_by_id.get(related) or {}
                            active_version = str(active_item.get("version") or "").strip() or None
                            break

                pref = str(entry.get("installationPreference") or "").strip() or None
                if is_shadowed:
                    status: Literal["installed", "available", "shadowed"] = "shadowed"
                elif resolved_path is not None:
                    status = "installed"
                elif pref == "available":
                    status = "available"
                else:
                    status = "installed"

                cli_version = str(cli_item.get("version") or "").strip() if cli_item else ""
                version = (
                    _plugin_manifest_version(resolved_path)
                    or (cli_version if cli_version.lower() != "unknown" else "")
                    or str(entry.get("version") or "").strip()
                )
                origin = str(entry.get("marketplaceName") or "").strip()
                enabled = bool(cli_item.get("enabled", True)) if cli_item else (status == "installed")
                scope = str(cli_item.get("scope") or "synced") if cli_item else "synced"

                seen_plugin_names.add(p_name)
                seen_plugin_ids.add(plugin_id)
                plugins.append(
                    OrgPluginOut(
                        id=str(cli_item.get("id") or plugin_id) if cli_item else plugin_id,
                        name=p_name,
                        description=str(entry.get("description") or "").strip(),
                        version=version,
                        origin=origin,
                        scope=scope,
                        status=status,
                        installation_preference=pref,
                        enabled=enabled,
                        skills_included=_list_plugin_skills(resolved_path),
                        install_path=str(resolved_path) if resolved_path else None,
                        marketplace_name=origin or None,
                        updated_at=entry.get("updatedAt"),
                        shadowed_by=shadowed_by,
                        active_version=active_version,
                    )
                )

    # 2b. Plugins instalados pelo usuário a partir de marketplaces da organização
    # ("Instalar da Org"). Depois de instalado o plugin sai do `--available` e não
    # é sincronizado (não está em `plugins/synced`): sem este passo ele sumia da
    # tela, com as skills dele, apesar de habilitado e carregado nas conversas.
    for item in cli_installed_raw:
        item_id = str(item.get("id") or "").strip()
        if not item_id or "@" not in item_id or item_id.endswith("@synced"):
            continue
        p_name, mp_name = item_id.split("@", 1)
        is_org_mp = (
            mp_name.startswith("claudeai-")
            or mp_name in org_mp_cli_names
            or mp_name in org_mp_display_names
        )
        if not is_org_mp or item_id in seen_plugin_ids or p_name in seen_plugin_names:
            continue
        install_path_raw = str(item.get("installPath") or "").strip()
        install_dir = Path(install_path_raw) if install_path_raw else None
        if install_dir is not None and not install_dir.is_dir():
            install_dir = None
        description = ""
        if install_dir is not None:
            manifest_file = install_dir / ".claude-plugin" / "plugin.json"
            try:
                manifest = json.loads(manifest_file.read_text(encoding="utf-8"))
                if isinstance(manifest, dict):
                    description = str(manifest.get("description") or "").strip()
            except Exception:
                description = ""
        seen_plugin_ids.add(item_id)
        seen_plugin_names.add(p_name)
        plugins.append(
            OrgPluginOut(
                id=item_id,
                name=p_name,
                description=description,
                version=str(item.get("version") or "").strip(),
                origin=mp_name,
                scope=str(item.get("scope") or "user"),
                status="installed",
                installation_preference=None,
                enabled=bool(item.get("enabled", True)),
                skills_included=_list_plugin_skills(install_dir),
                install_path=str(install_dir) if install_dir else None,
                marketplace_name=mp_name,
                updated_at=item.get("lastUpdated") or item.get("installedAt"),
            )
        )

    # 3. Plugins disponíveis nos marketplaces da organização (via --available --json)
    for avail in cli_available_raw:
        mp_name = str(avail.get("marketplaceName") or "").strip()
        p_id = str(avail.get("pluginId") or "").strip()
        p_name = str(avail.get("name") or "").strip()
        if not p_name:
            continue
        is_org_mp = (
            mp_name.startswith("claudeai-")
            or mp_name in org_mp_cli_names
            or mp_name in org_mp_display_names
        )
        if not is_org_mp:
            continue
        if p_id in seen_plugin_ids or p_name in seen_plugin_names:
            continue
        seen_plugin_ids.add(p_id or f"{p_name}@{mp_name}")
        seen_plugin_names.add(p_name)
        plugins.append(
            OrgPluginOut(
                id=p_id or f"{p_name}@{mp_name}",
                name=p_name,
                description=str(avail.get("description") or "").strip(),
                version=str(avail.get("version") or "").strip(),
                origin=mp_name,
                scope="org",
                status="available",
                installation_preference="available",
                enabled=False,
                skills_included=[],
                install_path=None,
                marketplace_name=mp_name,
                updated_at=avail.get("updatedAt"),
            )
        )

    # 4. Skills sincronizadas (_synced_skills_dir()/*/manifest.json) + Skills de usuário (_user_skills_dir())
    skills: list[OrgSkillOut] = []
    seen_skill_names: set[str] = set()

    if _synced_skills_dir().is_dir():
        for bucket in sorted(_synced_skills_dir().iterdir()):
            if not bucket.is_dir():
                continue
            manifest_file = bucket / "manifest.json"
            if not manifest_file.is_file():
                continue
            try:
                s_data = json.loads(manifest_file.read_text(encoding="utf-8"))
            except Exception:
                continue
            raw_skills = s_data.get("skills") if isinstance(s_data, dict) else None
            if not isinstance(raw_skills, list):
                continue

            for entry in raw_skills:
                if not isinstance(entry, dict):
                    continue
                s_name = str(entry.get("name") or "").strip()
                if not s_name or s_name in seen_skill_names:
                    continue
                skill_dir = bucket / s_name
                install_path = str(skill_dir) if skill_dir.is_dir() else None
                has_scripts = _dir_has_scripts(skill_dir) if skill_dir.is_dir() else False
                seen_skill_names.add(s_name)
                skills.append(
                    OrgSkillOut(
                        id=str(entry.get("skillId") or s_name),
                        name=s_name,
                        description=str(entry.get("description") or "").strip(),
                        source=str(entry.get("source") or "org"),
                        install_path=install_path,
                        has_scripts=has_scripts,
                        updated_at=entry.get("updatedAt"),
                    )
                )

    if _user_skills_dir().is_dir():
        for entry in sorted(_user_skills_dir().iterdir()):
            if not entry.is_dir() or entry.name in {".trash", "synced"} or entry.name.startswith("."):
                continue
            skill_md_path = entry / "SKILL.md"
            if not skill_md_path.is_file():
                continue
            s_name = entry.name
            if s_name in seen_skill_names:
                continue
            raw_md = skill_md_path.read_text(encoding="utf-8", errors="replace")
            fm, body = parse_skill_markdown(raw_md)
            desc = str(fm.get("description") or "").strip()
            if not desc and body:
                desc = body.splitlines()[0].strip().lstrip("#").strip()[:300]
            seen_skill_names.add(s_name)
            skills.append(
                OrgSkillOut(
                    id=f"user:{s_name}",
                    name=s_name,
                    description=desc,
                    source="user",
                    install_path=str(entry),
                    has_scripts=_dir_has_scripts(entry),
                    updated_at=None,
                )
            )

    def _skill_sort_key(skill: OrgSkillOut) -> tuple[int, str]:
        is_anthropic_builtin = skill.source.startswith("anthropic")
        return (1 if is_anthropic_builtin else 0, skill.name.lower())

    skills.sort(key=_skill_sort_key)

    return OrgRegistryOverviewOut(
        use_org_registry=use_org_registry,
        org_name=org_name,
        plugins=plugins,
        skills=skills,
        marketplaces=marketplaces,
        sync_notes=sync_notes,
    )


async def set_use_org_registry(enabled: bool) -> OrgRegistryOverviewOut:
    """Atualiza ``use_org_registry`` e retorna o overview atualizado da organização."""
    database.set_use_org_registry(enabled)
    return await get_org_registry_overview()


async def add_org_marketplace(cli_name: str) -> OrgRegistryActionResponse:
    """Adiciona um marketplace da organização no Claude CLI."""
    clean_name = (cli_name or "").strip()
    if not clean_name or not _ORG_MARKETPLACE_CLI_RE.match(clean_name):
        raise HTTPException(
            status_code=400,
            detail=f"Nome de marketplace inválido: '{cli_name}'.",
        )

    cli_path = _resolve_cli_path()
    if not cli_path:
        return OrgRegistryActionResponse(
            ok=False,
            message="Claude CLI não encontrado no sistema.",
        )

    try:
        completed = await asyncio.to_thread(
            _run_cli_sync,
            ["plugin", "marketplace", "add", "--claudeai", clean_name],
            30.0,
        )
    except Exception as exc:
        invalidate_org_registry_cache()
        return OrgRegistryActionResponse(
            ok=False,
            message=f"Erro ao conectar marketplace '{clean_name}': {exc}",
        )

    invalidate_org_registry_cache()
    stdout_s = completed.stdout.decode("utf-8", errors="replace").strip()
    stderr_s = completed.stderr.decode("utf-8", errors="replace").strip()
    combined = "\n".join(p for p in (stdout_s, stderr_s) if p)
    return OrgRegistryActionResponse(
        ok=(completed.returncode == 0),
        message=combined
        or (
            f"Marketplace '{clean_name}' conectado com sucesso."
            if completed.returncode == 0
            else f"Falha ao conectar marketplace '{clean_name}'."
        ),
    )


async def install_org_plugin(plugin_spec: str) -> OrgRegistryActionResponse:
    """Instala um plugin disponível de um marketplace da organização via Claude CLI."""
    clean_spec = (plugin_spec or "").strip()
    if not clean_spec or not _ORG_PLUGIN_SPEC_RE.match(clean_spec):
        raise HTTPException(
            status_code=400,
            detail=f"Especificação de plugin inválida: '{plugin_spec}'.",
        )

    plugin_name = clean_spec.split("@", 1)[0]
    if plugin_name in _synced_plugin_names():
        return OrgRegistryActionResponse(
            ok=False,
            message=(
                f'"{plugin_name}" já vem instalado pela organização e se atualiza sozinho. '
                "Uma segunda cópia ficaria na frente da versão da org."
            ),
        )

    cli_path = _resolve_cli_path()
    if not cli_path:
        return OrgRegistryActionResponse(
            ok=False,
            message="Claude CLI não encontrado no sistema.",
        )

    try:
        completed = await asyncio.to_thread(
            _run_cli_sync,
            ["plugin", "install", clean_spec, "--yes"],
            45.0,
        )
    except Exception as exc:
        invalidate_org_registry_cache()
        return OrgRegistryActionResponse(
            ok=False,
            message=f"Erro ao instalar plugin '{clean_spec}': {exc}",
        )

    invalidate_org_registry_cache()
    stdout_s = completed.stdout.decode("utf-8", errors="replace").strip()
    stderr_s = completed.stderr.decode("utf-8", errors="replace").strip()
    combined = "\n".join(p for p in (stdout_s, stderr_s) if p)
    return OrgRegistryActionResponse(
        ok=(completed.returncode == 0),
        message=combined
        or (
            f"Plugin '{clean_spec}' instalado com sucesso."
            if completed.returncode == 0
            else f"Falha ao instalar plugin '{clean_spec}'."
        ),
    )


async def import_org_item_to_local(
    kind: Literal["skill", "plugin"],
    name: str,
) -> RegistryUploadResponse:
    """Clona uma Skill ou Plugin da organização/usuário para o store local editável."""
    clean_query = (name or "").strip()
    if not clean_query:
        raise HTTPException(status_code=400, detail="Informe o nome do item a importar.")

    overview = await get_org_registry_overview()
    install_path_str: str | None = None
    matched_name: str = clean_query

    if kind == "plugin":
        for p in overview.plugins:
            if p.name == clean_query or p.id == clean_query:
                install_path_str = p.install_path
                matched_name = p.name
                break
    else:
        for s in overview.skills:
            if s.name == clean_query or s.id == clean_query:
                install_path_str = s.install_path
                matched_name = s.name
                break

    if not install_path_str:
        raise HTTPException(
            status_code=404,
            detail=f"{'Plugin' if kind == 'plugin' else 'Skill'} '{clean_query}' não possui pasta local sincronizada para importação.",
        )

    src_dir = Path(install_path_str)
    if not src_dir.is_dir():
        raise HTTPException(
            status_code=404,
            detail=f"Diretório de origem não encontrado: '{install_path_str}'.",
        )

    final_name = normalize_to_kebab_name(matched_name)

    if kind == "plugin":
        manifest_path = src_dir / ".claude-plugin" / "plugin.json"
        if not manifest_path.is_file():
            raise HTTPException(
                status_code=400,
                detail=f"O diretório '{src_dir}' não contém '.claude-plugin/plugin.json'.",
            )
        try:
            manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
        except Exception as exc:
            raise HTTPException(status_code=400, detail=f"Manifesto inválido: {exc}") from exc
        if not isinstance(manifest, dict):
            manifest = {}

        manifest["name"] = final_name
        manifest.setdefault("version", "1.0.0")
        manifest.setdefault("description", f"Plugin {final_name} importado da organização")
        manifest.setdefault("author", {"name": overview.org_name or "Organização"})

        target_dir = config.PLUGINS_STORE_DIR / final_name
        if target_dir.exists():
            shutil.rmtree(target_dir)
        target_dir.mkdir(parents=True, exist_ok=True)
        try:
            for src_file in sorted(src_dir.rglob("*")):
                if not src_file.is_file():
                    continue
                rel = src_file.relative_to(src_dir).as_posix()
                write_safe_file(target_dir, rel, src_file.read_bytes())
            write_safe_file(
                target_dir,
                ".claude-plugin/plugin.json",
                json.dumps(manifest, ensure_ascii=False, indent=2) + "\n",
            )
        except Exception:
            shutil.rmtree(target_dir, ignore_errors=True)
            raise

        database.set_registry_state("plugin", final_name, True)
        validation = await validate_plugin_dir(target_dir, expected_name=final_name)
        stored_files, _ = _collect_dir_files(target_dir, include_content=False)
        return RegistryUploadResponse(
            kind="plugin",
            name=final_name,
            enabled=True,
            files=stored_files,
            validation=validation,
            message=f"Plugin '{final_name}' importado para o store local com sucesso.",
        )

    skill_md_path = src_dir / "SKILL.md"
    if not skill_md_path.is_file():
        raise HTTPException(
            status_code=400,
            detail=f"O diretório '{src_dir}' não contém 'SKILL.md'.",
        )

    raw_skill_md = skill_md_path.read_text(encoding="utf-8", errors="replace")
    normalized_md = _ensure_skill_frontmatter(raw_skill_md, fallback_name=final_name)
    fm_final, body_final = parse_skill_markdown(normalized_md)
    if fm_final.get("name") != final_name:
        normalized_md = build_skill_markdown(
            name=final_name,
            description=str(fm_final.get("description") or f"Skill {final_name}"),
            instructions=body_final,
            license_name=fm_final.get("license"),
            compatibility=fm_final.get("compatibility"),
            allowed_tools=fm_final.get("allowed-tools") or fm_final.get("allowed_tools"),
            disable_model_invocation=fm_final.get("disable-model-invocation"),
            metadata=fm_final.get("metadata") if isinstance(fm_final.get("metadata"), dict) else None,
        )

    target_dir = config.SKILLS_STORE_DIR / final_name
    if target_dir.exists():
        shutil.rmtree(target_dir)
    target_dir.mkdir(parents=True, exist_ok=True)
    try:
        for src_file in sorted(src_dir.rglob("*")):
            if not src_file.is_file():
                continue
            rel = src_file.relative_to(src_dir).as_posix()
            write_safe_file(target_dir, rel, src_file.read_bytes())
        write_safe_file(target_dir, "SKILL.md", normalized_md)
    except Exception:
        shutil.rmtree(target_dir, ignore_errors=True)
        raise

    database.set_registry_state("skill", final_name, True)
    sync_active_skills()
    validation = await validate_skill_dir(target_dir, expected_name=final_name)
    stored_files, _ = _collect_dir_files(target_dir, include_content=False)
    return RegistryUploadResponse(
        kind="skill",
        name=final_name,
        enabled=True,
        files=stored_files,
        validation=validation,
        message=f"Skill '{final_name}' importada para o store local com sucesso.",
    )
