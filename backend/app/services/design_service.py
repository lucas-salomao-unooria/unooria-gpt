"""Serviço de domínio do Claude Design Studio integrado aos artefatos e conectores da organização."""

from __future__ import annotations

import asyncio
import io
import json
import os
import re
import subprocess
import time
import uuid
import zipfile
from pathlib import Path
from typing import Any, Literal

from claude_agent_sdk import (
    AssistantMessage,
    ClaudeAgentOptions,
    ClaudeSDKClient,
    ResultMessage,
    TextBlock,
)
from fastapi import HTTPException

from app import config, database
from app.schemas import (
    ArtifactOut,
    ClaudeDesignCatalogItemOut,
    ClaudeDesignConnectionOut,
    DesignCommandResponse,
    DesignConnectorStatusOut,
    DesignImportOrgSystemsResponse,
    DesignOverviewOut,
    DesignSessionCreateRequest,
    DesignSessionDetailOut,
    DesignSessionSummaryOut,
    DesignSessionUpdateRequest,
    DesignSystemCreateRequest,
    DesignSystemOut,
    DesignSystemUpdateRequest,
    MessageOut,
)
from app.services import (
    artifact_service,
    auth_service,
    mcp_service,
    project_service,
    registry_service,
)

CLAUDE_DESIGN_MCP_URL = "https://api.anthropic.com/v1/design/mcp"
CLAUDE_DESIGN_MCP_NAME = "claude-design"
def _synced_plugins_dir() -> Path:
    """Plugins da org sincronizados pelo CLI do usuário atual (ver ``config.claude_home``)."""
    return config.claude_home() / "plugins" / "synced"
_CLAUDE_DESIGN_PROBE_TTL_SECONDS = 60.0
_CLAUDE_DESIGN_PROBE_CACHE: dict[str, Any] = {
    "connection": None,
    "expires_at": 0.0,
}

_GEN_SUFFIX_RE = re.compile(r"^(?P<base>.+?)~g(?P<gen>\d+)$")
_ARTIFACT_URL_RE = re.compile(r"https://claude\.ai/artifact/[A-Za-z0-9_-]+")
_PHOTO_DATE_RE = re.compile(r"Fotografia de (\d{2}/\d{2}/\d{4})")
_COMPONENTS_LINE_RE = re.compile(
    r"^\*\*(?P<name>[^*]+)\*\*\s*\(`(?P<ns>[^`]+)`\s*,\s*(?P<count>\d+)\s+componentes?\)\s*:\s*(?P<comps>.+)$"
)

DESIGN_CONNECTOR_KEYWORDS = (
    "figma",
    "claude docs",
    "nano banana",
    "google drive",
    "google slides",
    "notion",
    "draw.io",
    "mermaid",
    "excalidraw",
    "canva",
    "gerador-missoes",
    "tldraw",
    "gamma",
    "v0",
)

DESIGN_RELEVANT_SKILLS = (
    "frontend-design",
    "dataviz",
    "document-insights",
)

DEFAULT_HANDOFF_TOKENS: dict[str, Any] = {
    "colors": {
        "primary": "#1B6EF3",
        "surface": "#FFFFFF",
        "surfaceMuted": "#F5F7FA",
        "textPrimary": "#111827",
        "textSecondary": "#4B5563",
        "border": "#E5E7EB",
    },
    "typography": {
        "fontFamilySans": "Inter, system-ui, -apple-system, sans-serif",
        "fontFamilyMono": "JetBrains Mono, monospace",
        "baseSize": "16px",
    },
    "spacing": {
        "xs": "4px",
        "sm": "8px",
        "md": "16px",
        "lg": "24px",
        "xl": "32px",
    },
    "radius": {
        "sm": "6px",
        "md": "10px",
        "lg": "16px",
    },
}


def _slugify(text: str, fallback: str = "design-session") -> str:
    slug = re.sub(r"[^a-z0-9]+", "-", (text or "").lower()).strip("-")
    return slug or fallback


def _is_artifact_accessible(art: ArtifactOut, current_user: dict[str, Any]) -> bool:
    if not art.project_id:
        return True
    proj = database.get_project(art.project_id)
    if not proj:
        return True
    return project_service.resolve_project_role(proj, current_user["id"]) is not None


def invalidate_design_probe_cache() -> None:
    """Invalida o cache em memória da sondagem do MCP oficial do Claude Design."""
    _CLAUDE_DESIGN_PROBE_CACHE["connection"] = None
    _CLAUDE_DESIGN_PROBE_CACHE["expires_at"] = 0.0


def _clean_md_token(raw: str) -> str | None:
    cleaned = raw.replace("`", "").strip()
    return cleaned or None


def _parse_design_systems_markdown(
    md_path: Path,
    *,
    plugin_name: str,
) -> list[ClaudeDesignCatalogItemOut]:
    """Extrai itens de design system e listas de componentes de um arquivo ``design-systems.md``."""
    text = md_path.read_text(encoding="utf-8", errors="replace")
    photo_match = _PHOTO_DATE_RE.search(text)
    updated_label = f"Fotografia de {photo_match.group(1)}" if photo_match else None

    items: list[ClaudeDesignCatalogItemOut] = []
    by_name: dict[str, ClaudeDesignCatalogItemOut] = {}
    by_ns: dict[str, ClaudeDesignCatalogItemOut] = {}

    for raw_line in text.splitlines():
        line = raw_line.strip()
        if not line.startswith("|"):
            continue
        if re.match(r"^\|[\s\-:|]+\|$", line):
            continue
        cols = [c.strip() for c in line.strip("|").split("|")]
        if len(cols) < 6:
            continue
        if cols[0].lower() in {"ds", "design system", "nome"} and (
            "namespace" in cols[2].lower() or "o que é" in cols[1].lower()
        ):
            continue

        name = cols[0]
        if not name:
            continue
        description = cols[1]
        namespace_raw = cols[2].replace("`", "").strip()
        if namespace_raw.startswith("window."):
            namespace_raw = namespace_raw[len("window.") :].strip()
        namespace = namespace_raw or None
        css_prefix = _clean_md_token(cols[3])
        light_theme_attr = _clean_md_token(cols[4])

        url_match = _ARTIFACT_URL_RE.search(cols[5])
        artifact_url = url_match.group(0) if url_match else None
        item_id = (
            artifact_url.rsplit("/artifact/", 1)[-1]
            if artifact_url
            else _slugify(name, fallback="design-system")
        )

        item = ClaudeDesignCatalogItemOut(
            id=item_id,
            name=name,
            kind="design_system",
            description=description,
            artifact_url=artifact_url,
            namespace=namespace,
            css_prefix=css_prefix,
            light_theme_attr=light_theme_attr,
            author="Unooria",
            updated_label=updated_label,
            source="org_plugin",
            plugin_name=plugin_name,
        )
        items.append(item)
        by_name[name.strip().lower()] = item
        if namespace:
            by_ns[namespace.strip().lower()] = item

    in_components_section = False
    for raw_line in text.splitlines():
        line = raw_line.strip()
        if line.startswith("## "):
            in_components_section = "componentes de cada ds" in line.lower()
            continue
        if not in_components_section or not line:
            continue

        match = _COMPONENTS_LINE_RE.match(line)
        if not match:
            continue

        comp_name = match.group("name").strip().lower()
        comp_ns = match.group("ns").strip()
        if comp_ns.startswith("window."):
            comp_ns = comp_ns[len("window.") :].strip()
        comp_ns_low = comp_ns.lower()
        declared_count = int(match.group("count"))
        raw_comps = match.group("comps")
        components = [
            c.strip().rstrip(".")
            for c in raw_comps.split(",")
            if c.strip().rstrip(".")
        ]

        target = by_name.get(comp_name) or by_ns.get(comp_ns_low)
        if target is not None:
            target.components = components
            target.component_count = len(components) if components else declared_count

    return items


def discover_org_design_systems(
    plugins_root: Path | None = None,
) -> tuple[list[ClaudeDesignCatalogItemOut], list[str]]:
    """Descobre design systems reais da organização nos plugins sincronizados do Claude."""
    root = plugins_root if plugins_root is not None else _synced_plugins_dir()
    if not root.is_dir():
        return ([], [])

    selected_plugins: dict[str, tuple[tuple[int, int, str], Path]] = {}

    for bucket in sorted(root.iterdir(), key=lambda p: p.name):
        if not bucket.is_dir() or bucket.name.startswith("."):
            continue
        for entry in sorted(bucket.iterdir(), key=lambda p: p.name):
            if not entry.is_dir() or entry.name.startswith(".") or entry.name == ".staging":
                continue

            gen_match = _GEN_SUFFIX_RE.match(entry.name)
            if gen_match:
                base_name = gen_match.group("base")
                gen_num = int(gen_match.group("gen"))
            else:
                base_name = entry.name
                gen_num = 0

            has_in_use = 1 if (entry / ".in_use").exists() else 0
            score = (has_in_use, gen_num, entry.name)
            current = selected_plugins.get(base_name)
            if current is None or score > current[0]:
                selected_plugins[base_name] = (score, entry)

    synced_org_plugins = sorted(selected_plugins.keys())
    discovered: list[ClaudeDesignCatalogItemOut] = []
    seen_ids: set[str] = set()

    for base_name in synced_org_plugins:
        _, plugin_dir = selected_plugins[base_name]
        md_candidates = sorted(
            p
            for p in plugin_dir.rglob("design-systems.md")
            if p.is_file() and p.parent.name == "references"
        )
        for md_path in md_candidates:
            for item in _parse_design_systems_markdown(md_path, plugin_name=base_name):
                if item.id not in seen_ids:
                    seen_ids.add(item.id)
                    discovered.append(item)

    if discovered:
        local_rows = database.list_design_systems()
        by_artifact_id: dict[str, str] = {}
        by_local_name: dict[str, str] = {}
        for row in local_rows:
            tokens = row.get("tokens") or {}
            art_id = str(tokens.get("artifact_id") or "").strip()
            if art_id:
                by_artifact_id[art_id] = row["id"]
            row_name = str(row.get("name") or "").strip().lower()
            if row_name:
                by_local_name[row_name] = row["id"]

        for item in discovered:
            item.local_system_id = by_artifact_id.get(item.id) or by_local_name.get(
                item.name.strip().lower()
            )

    return (discovered, synced_org_plugins)


def sync_org_design_systems_to_local(
    items: list[ClaudeDesignCatalogItemOut] | None = None,
) -> DesignImportOrgSystemsResponse:
    """Importa e atualiza os design systems reais da organização no banco local."""
    if items is None:
        items, _ = discover_org_design_systems()

    existing_rows = database.list_design_systems()
    any_default = any(bool(row.get("is_default")) for row in existing_rows)

    by_artifact_id: dict[str, dict[str, Any]] = {}
    by_name: dict[str, dict[str, Any]] = {}
    for row in existing_rows:
        tokens = row.get("tokens") or {}
        art_id = str(tokens.get("artifact_id") or "").strip()
        if art_id:
            by_artifact_id[art_id] = row
        row_name = str(row.get("name") or "").strip().lower()
        if row_name:
            by_name[row_name] = row

    imported = 0
    updated = 0

    for item in items:
        if item.kind != "design_system":
            continue

        tokens: dict[str, Any] = {
            "source": item.source,
            "artifact_id": item.id,
            "artifact_url": item.artifact_url,
            "namespace": item.namespace,
            "css_prefix": item.css_prefix,
            "light_theme_attr": item.light_theme_attr,
            "components": item.components,
            "component_count": item.component_count,
            "plugin_name": item.plugin_name,
        }

        guideline_lines = [
            f"Design System oficial da organização sincronizado via plugin `{item.plugin_name or 'org_plugin'}`.",
            f"- Artefato no Claude Design: {item.artifact_url or 'N/D'}",
            f"- Namespace global: `window.{item.namespace}`" if item.namespace else "- Namespace global: N/D",
            f"- Prefixo de tokens CSS: `{item.css_prefix}`" if item.css_prefix else "- Prefixo de tokens CSS: N/D",
            f"- Tema claro: `{item.light_theme_attr}`" if item.light_theme_attr else "- Tema claro: N/D",
            (
                f"- Componentes disponíveis ({item.component_count}): {', '.join(item.components)}"
                if item.components
                else f"- Total de componentes reais: {item.component_count}"
            ),
            "- Regra obrigatória: utilize exclusivamente os componentes reais deste Design System; não invente componentes, cores ou fontes fora dos tokens oficiais.",
        ]
        guidelines = "\n".join(guideline_lines)

        existing = by_artifact_id.get(item.id) or by_name.get(item.name.strip().lower())
        if existing is not None:
            saved = database.update_design_system(
                existing["id"],
                name=item.name,
                description=item.description,
                tokens=tokens,
                guidelines=guidelines,
                source_artifact_ids=list(existing.get("source_artifact_ids") or []),
                is_default=bool(existing.get("is_default")),
            )
            if saved is not None:
                by_artifact_id[item.id] = saved
                by_name[item.name.strip().lower()] = saved
                item.local_system_id = saved["id"]
            updated += 1
        else:
            should_default = (
                item.name.strip().lower() == "plataforma unooria" and not any_default
            )
            if should_default:
                any_default = True
            created = database.create_design_system(
                system_id=uuid.uuid4().hex,
                name=item.name,
                description=item.description,
                tokens=tokens,
                guidelines=guidelines,
                source_artifact_ids=[],
                is_default=should_default,
            )
            by_artifact_id[item.id] = created
            by_name[item.name.strip().lower()] = created
            item.local_system_id = created["id"]
            imported += 1

    return DesignImportOrgSystemsResponse(
        imported=imported,
        updated=updated,
        systems=list_design_systems(),
    )


async def probe_claude_design_mcp(
    force_refresh: bool = False,
    org_servers: list[Any] | None = None,
) -> ClaudeDesignConnectionOut:
    """Verifica a disponibilidade e autenticação do servidor MCP oficial do Claude Design."""
    now_mono = time.monotonic()
    cached_conn = _CLAUDE_DESIGN_PROBE_CACHE.get("connection")
    expires_at = float(_CLAUDE_DESIGN_PROBE_CACHE.get("expires_at") or 0.0)
    if (
        not force_refresh
        and org_servers is None
        and cached_conn is not None
        and now_mono < expires_at
    ):
        return cached_conn

    if org_servers is None:
        org_servers, _ = await mcp_service.list_org_mcp_servers(force_refresh=force_refresh)

    matched_server: Any = None
    for srv in org_servers:
        url_low = (getattr(srv, "url", None) or "").lower()
        name_low = f"{getattr(srv, 'name', '')} {getattr(srv, 'display_name', '')}".lower()
        if (
            "api.anthropic.com/v1/design/mcp" in url_low
            or "claude-design" in name_low
            or "claude design" in name_low
        ):
            matched_server = srv
            break

    checked_at = database.utc_now_iso()

    if matched_server is not None:
        srv_status = (getattr(matched_server, "status", "") or "").lower()
        detail = getattr(matched_server, "status_detail", "") or ""
        detail_low = detail.lower()
        endpoint = getattr(matched_server, "url", None) or CLAUDE_DESIGN_MCP_URL

        if srv_status == "connected":
            result = ClaudeDesignConnectionOut(
                endpoint=endpoint,
                status="connected",
                registered_in_cli=True,
                error_code=None,
                message="Conectado ao servidor MCP oficial do Claude Design.",
                available_tools=[],
                checked_at=checked_at,
            )
        elif srv_status == "needs-auth":
            result = ClaudeDesignConnectionOut(
                endpoint=endpoint,
                status="auth_required",
                registered_in_cli=True,
                error_code="NEEDS_AUTH",
                message="O servidor MCP Claude Design requer autenticação OAuth.",
                available_tools=[],
                checked_at=checked_at,
            )
        elif srv_status == "failed":
            if "403" in detail_low or "auth" in detail_low or "login" in detail_low:
                result = ClaudeDesignConnectionOut(
                    endpoint=endpoint,
                    status="auth_required",
                    registered_in_cli=True,
                    error_code="FIRST_PARTY_AUTH_REJECTED",
                    message=(
                        "Autenticação rejeitada pelo servidor MCP do Claude Design. "
                        "Execute o login novamente para renovar o acesso."
                    ),
                    available_tools=[],
                    checked_at=checked_at,
                )
            else:
                result = ClaudeDesignConnectionOut(
                    endpoint=endpoint,
                    status="error",
                    registered_in_cli=True,
                    error_code="MCP_FAILED",
                    message=detail or "Falha ao conectar ao servidor MCP do Claude Design.",
                    available_tools=[],
                    checked_at=checked_at,
                )
        else:
            result = ClaudeDesignConnectionOut(
                endpoint=endpoint,
                status="not_configured" if srv_status == "not-configured" else "error",
                registered_in_cli=True,
                error_code="NOT_CONFIGURED" if srv_status == "not-configured" else "UNKNOWN_STATUS",
                message=detail or f"Status do servidor MCP Claude Design: {srv_status or 'desconhecido'}.",
                available_tools=[],
                checked_at=checked_at,
            )
    else:
        cli_path = mcp_service._resolve_cli_path()
        if cli_path is None:
            result = ClaudeDesignConnectionOut(
                endpoint=CLAUDE_DESIGN_MCP_URL,
                status="not_configured",
                registered_in_cli=False,
                error_code="CLI_NOT_FOUND",
                message=(
                    "Claude CLI não encontrado no sistema. Instale ou configure o Claude CLI "
                    "para registrar o servidor MCP oficial do Claude Design."
                ),
                available_tools=[],
                checked_at=checked_at,
            )
        else:
            result = ClaudeDesignConnectionOut(
                endpoint=CLAUDE_DESIGN_MCP_URL,
                status="not_configured",
                registered_in_cli=False,
                error_code="NOT_REGISTERED",
                message=(
                    "Servidor MCP oficial do Claude Design não está registrado no Claude CLI. "
                    "Clique em 'Conectar Claude Design' ou execute "
                    f"`claude mcp add --scope user --transport http {CLAUDE_DESIGN_MCP_NAME} {CLAUDE_DESIGN_MCP_URL}`."
                ),
                available_tools=[],
                checked_at=checked_at,
            )

    _CLAUDE_DESIGN_PROBE_CACHE["connection"] = result
    _CLAUDE_DESIGN_PROBE_CACHE["expires_at"] = time.monotonic() + _CLAUDE_DESIGN_PROBE_TTL_SECONDS
    return result


async def connect_claude_design() -> DesignCommandResponse:
    """Registra o MCP oficial do Claude Design no CLI (escopo user) e abre o login OAuth."""
    cli_path = mcp_service._resolve_cli_path()
    if not cli_path:
        return DesignCommandResponse(
            ok=False,
            status="not_configured",
            output="Claude CLI não encontrado no sistema.",
        )

    env = config.build_sanitized_subprocess_env()
    try:
        await asyncio.to_thread(
            subprocess.run,
            [
                cli_path,
                "mcp",
                "add",
                "--scope",
                "user",
                "--transport",
                "http",
                CLAUDE_DESIGN_MCP_NAME,
                CLAUDE_DESIGN_MCP_URL,
            ],
            capture_output=True,
            timeout=15.0,
            env=env,
        )
    except Exception:
        pass

    mcp_service.invalidate_org_mcp_cache()
    invalidate_design_probe_cache()

    creationflags = getattr(subprocess, "CREATE_NEW_CONSOLE", 0) if os.name == "nt" else 0
    subprocess.Popen(
        [cli_path, "mcp", "login", CLAUDE_DESIGN_MCP_NAME],
        env=env,
        creationflags=creationflags,
    )
    return DesignCommandResponse(
        ok=True,
        status="auth_in_progress",
        output=(
            f"Servidor '{CLAUDE_DESIGN_MCP_NAME}' registrado no escopo de usuário. "
            "Conclua a autenticação OAuth na janela aberta e atualize o status."
        ),
    )


async def get_design_overview(
    current_user: dict[str, Any],
    force_refresh: bool = False,
) -> DesignOverviewOut:
    """Consolida consentimento, conectores, catálogo real da org, conexão MCP, sistemas e sessões."""
    all_artifacts = artifact_service.list_artifacts()
    org_artifacts = [
        art for art in all_artifacts if _is_artifact_accessible(art, current_user)
    ]

    catalog_items, synced_org_plugins = discover_org_design_systems()
    if catalog_items and any(item.local_system_id is None for item in catalog_items):
        sync_res = sync_org_design_systems_to_local(catalog_items)
        by_art_id: dict[str, str] = {}
        by_name: dict[str, str] = {}
        for sys_item in sync_res.systems:
            art_id = str((sys_item.tokens or {}).get("artifact_id") or "").strip()
            if art_id:
                by_art_id[art_id] = sys_item.id
            by_name[sys_item.name.strip().lower()] = sys_item.id
        for item in catalog_items:
            item.local_system_id = by_art_id.get(item.id) or by_name.get(
                item.name.strip().lower()
            )

    connectors: list[DesignConnectorStatusOut] = []
    org_servers, _ = await mcp_service.list_org_mcp_servers(force_refresh=force_refresh)
    for srv in org_servers:
        haystack = f"{srv.name} {srv.display_name}".lower()
        if any(keyword in haystack for keyword in DESIGN_CONNECTOR_KEYWORDS):
            connectors.append(
                DesignConnectorStatusOut(
                    name=srv.name,
                    display_name=srv.display_name,
                    kind="mcp",
                    status=srv.status,
                    enabled=srv.enabled,
                )
            )

    claude_design_connection = await probe_claude_design_mcp(
        force_refresh=force_refresh,
        org_servers=org_servers,
    )

    skills_by_name = {skill.name: skill for skill in registry_service.list_skills()}
    for skill_name in DESIGN_RELEVANT_SKILLS:
        skill = skills_by_name.get(skill_name)
        if skill is not None:
            connectors.append(
                DesignConnectorStatusOut(
                    name=skill.name,
                    display_name=skill.name,
                    kind="skill",
                    status="connected" if skill.enabled else "disabled",
                    enabled=skill.enabled,
                )
            )

    org_name: str | None = None
    try:
        auth_status = await auth_service.get_auth_status()
        org_name = getattr(auth_status, "org_name", None)
    except Exception:
        org_name = None
    if not org_name:
        org_name = database.get_organization_settings().get("name")

    design_systems = [DesignSystemOut(**row) for row in database.list_design_systems()]
    sessions = [DesignSessionSummaryOut(**row) for row in database.list_design_sessions()]

    return DesignOverviewOut(
        consent_status=database.get_design_consent_status(),
        connectors=connectors,
        org_artifacts=org_artifacts,
        design_systems=design_systems,
        sessions=sessions,
        claude_design_connection=claude_design_connection,
        claude_design_items=catalog_items,
        synced_org_plugins=synced_org_plugins,
        org_name=org_name,
    )


async def _execute_design_slash_command(command: str) -> tuple[bool, str]:
    """Executa um comando nativo ``/design-*`` via ``ClaudeSDKClient`` e coleta o texto."""
    env = config.build_sanitized_subprocess_env()
    env["ENABLE_CLAUDEAI_MCP_SERVERS"] = "true"
    options = ClaudeAgentOptions(
        cwd=str(config.AGENT_WORKSPACE_DIR),
        cli_path=config.CLAUDE_CLI_PATH,
        setting_sources=["user", "project"],
        system_prompt=None,
        permission_mode="bypassPermissions",
        env=env,
    )

    assistant_chunks: list[str] = []
    result_text: str = ""
    is_error = False

    async with ClaudeSDKClient(options=options) as client:
        await client.query(command)
        async for message in client.receive_response():
            if isinstance(message, AssistantMessage):
                for block in message.content:
                    if isinstance(block, TextBlock) and block.text:
                        assistant_chunks.append(block.text)
            elif isinstance(message, ResultMessage):
                if getattr(message, "is_error", False):
                    is_error = True
                if getattr(message, "result", None):
                    result_text = str(message.result)

    output = "".join(assistant_chunks).strip() or result_text.strip()
    return (not is_error), output


async def run_design_consent(
    action: Literal["consent", "revoke"],
) -> DesignCommandResponse:
    """Executa ``/design-consent`` ou ``/design-revoke`` e atualiza o status persistido."""
    command = "/design-consent" if action == "consent" else "/design-revoke"
    try:
        ok, output = await _execute_design_slash_command(command)
    except Exception as exc:
        return DesignCommandResponse(
            ok=False,
            status=database.get_design_consent_status(),
            output=str(exc),
        )

    if not ok:
        return DesignCommandResponse(
            ok=False,
            status=database.get_design_consent_status(),
            output=output or f"Falha ao executar {command}.",
        )

    new_status = "granted" if action == "consent" else "revoked"
    saved_status = database.set_design_consent_status(new_status)
    return DesignCommandResponse(
        ok=True,
        status=saved_status,
        output=output or f"Consentimento atualizado para '{saved_status}'.",
    )


async def run_design_sync(project_hint: str | None = None) -> DesignCommandResponse:
    """Executa ``/design-sync`` opcionalmente com dica de projeto."""
    clean_hint = (project_hint or "").strip()
    command = f"/design-sync {clean_hint}" if clean_hint else "/design-sync"
    try:
        ok, output = await _execute_design_slash_command(command)
    except Exception as exc:
        return DesignCommandResponse(
            ok=False,
            status=database.get_design_consent_status(),
            output=str(exc),
        )

    return DesignCommandResponse(
        ok=ok,
        status=database.get_design_consent_status(),
        output=output or ("Sincronização concluída." if ok else "Falha ao executar /design-sync."),
    )


# --- CRUD Design Systems ---


def list_design_systems() -> list[DesignSystemOut]:
    """Lista todos os design systems cadastrados."""
    return [DesignSystemOut(**row) for row in database.list_design_systems()]


def create_design_system(payload: DesignSystemCreateRequest) -> DesignSystemOut:
    """Cria um novo design system validando nome."""
    clean_name = payload.name.strip()
    if not clean_name:
        raise HTTPException(status_code=400, detail="Nome do design system é obrigatório.")

    row = database.create_design_system(
        system_id=uuid.uuid4().hex,
        name=clean_name,
        description=payload.description.strip(),
        tokens=payload.tokens,
        guidelines=payload.guidelines,
        source_artifact_ids=payload.source_artifact_ids,
        is_default=payload.is_default,
    )
    return DesignSystemOut(**row)


def update_design_system(
    system_id: str,
    payload: DesignSystemUpdateRequest,
) -> DesignSystemOut:
    """Atualiza um design system existente."""
    existing = database.get_design_system(system_id)
    if not existing:
        raise HTTPException(status_code=404, detail="Design system não encontrado.")

    clean_name: str | None = None
    if payload.name is not None:
        clean_name = payload.name.strip()
        if not clean_name:
            raise HTTPException(status_code=400, detail="Nome do design system não pode ser vazio.")

    updated = database.update_design_system(
        system_id,
        name=clean_name,
        description=payload.description.strip() if payload.description is not None else None,
        tokens=payload.tokens,
        guidelines=payload.guidelines,
        source_artifact_ids=payload.source_artifact_ids,
        is_default=payload.is_default,
    )
    assert updated is not None
    return DesignSystemOut(**updated)


def delete_design_system(system_id: str) -> bool:
    """Exclui um design system existente."""
    deleted = database.delete_design_system(system_id)
    if not deleted:
        raise HTTPException(status_code=404, detail="Design system não encontrado.")
    return True


# --- CRUD Design Sessions ---


def list_design_sessions() -> list[DesignSessionSummaryOut]:
    """Lista todas as sessões de design."""
    return [DesignSessionSummaryOut(**row) for row in database.list_design_sessions()]


def get_design_session_detail(session_id: str) -> DesignSessionDetailOut:
    """Retorna detalhes completos de uma sessão de design com artefatos, sistema e mensagens."""
    session = database.get_design_session(session_id)
    if not session:
        raise HTTPException(status_code=404, detail="Sessão de design não encontrada.")

    current_artifact: ArtifactOut | None = None
    if session.get("current_artifact_id"):
        art_row = database.get_artifact(session["current_artifact_id"])
        if art_row:
            current_artifact = artifact_service._to_artifact_out(art_row)

    reference_artifacts: list[ArtifactOut] = []
    for ref_id in session.get("reference_artifact_ids") or []:
        ref_row = database.get_artifact(ref_id)
        if ref_row:
            reference_artifacts.append(artifact_service._to_artifact_out(ref_row))

    design_system: DesignSystemOut | None = None
    if session.get("design_system_id"):
        ds_row = database.get_design_system(session["design_system_id"])
        if ds_row:
            design_system = DesignSystemOut(**ds_row)

    messages: list[MessageOut] = []
    conv = database.get_conversation_with_messages(session["conversation_id"])
    if conv:
        messages = [MessageOut(**m) for m in conv.get("messages") or []]

    artifacts = artifact_service.list_artifacts(conversation_id=session["conversation_id"])

    return DesignSessionDetailOut(
        **session,
        current_artifact=current_artifact,
        reference_artifacts=reference_artifacts,
        design_system=design_system,
        messages=messages,
        artifacts=artifacts,
    )


def create_design_session(
    payload: DesignSessionCreateRequest,
    current_user: dict[str, Any],
) -> DesignSessionDetailOut:
    """Cria uma sessão de design vinculada a uma conversa e opcionalmente a um artefato inicial."""
    if payload.project_id:
        project_service.require_project_access(
            payload.project_id,
            current_user["id"],
            allowed_roles=("owner", "editor"),
        )

    if payload.design_system_id:
        if not database.get_design_system(payload.design_system_id):
            raise HTTPException(status_code=404, detail="Design system informado não encontrado.")

    reference_ids = list(dict.fromkeys(payload.reference_artifact_ids or []))
    current_artifact_id: str | None = None
    versions: list[dict[str, Any]] = []
    initial_art: ArtifactOut | None = None

    if payload.initial_artifact_id:
        initial_art = artifact_service.get_artifact_out_or_404(payload.initial_artifact_id)
        current_artifact_id = initial_art.id
        if initial_art.id not in reference_ids:
            reference_ids.append(initial_art.id)
        versions.append(
            {
                "version": 1,
                "artifact_id": initial_art.id,
                "label": "v1 (Artefato da Org)",
                "filename": initial_art.filename,
                "created_at": database.utc_now_iso(),
            }
        )

    clean_title = (payload.title or "").strip()
    if not clean_title:
        clean_title = (
            f"Design: {initial_art.title}" if initial_art else "Nova Sessão de Design"
        )

    conv_id = uuid.uuid4().hex
    database.create_conversation(
        conv_id=conv_id,
        title=clean_title,
        model=payload.model,
        project_id=payload.project_id,
        owner_id=current_user["id"],
        permission_mode=payload.permission_mode or "acceptEdits",
    )

    session_id = uuid.uuid4().hex
    database.create_design_session(
        session_id=session_id,
        title=clean_title,
        category=payload.category,
        conversation_id=conv_id,
        project_id=payload.project_id,
        design_system_id=payload.design_system_id,
        reference_artifact_ids=reference_ids,
        current_artifact_id=current_artifact_id,
        versions=versions,
        comments=[],
    )
    return get_design_session_detail(session_id)


def update_design_session(
    session_id: str,
    payload: DesignSessionUpdateRequest,
) -> DesignSessionDetailOut:
    """Atualiza metadados, design system, versões e comentários inline da sessão."""
    existing = database.get_design_session(session_id)
    if not existing:
        raise HTTPException(status_code=404, detail="Sessão de design não encontrada.")

    update_kwargs: dict[str, Any] = {}

    if payload.title is not None:
        clean_title = payload.title.strip()
        if not clean_title:
            raise HTTPException(status_code=400, detail="Título da sessão não pode ser vazio.")
        update_kwargs["title"] = clean_title
        database.update_conversation(existing["conversation_id"], title=clean_title)

    if payload.category is not None:
        update_kwargs["category"] = payload.category

    if "design_system_id" in payload.model_fields_set:
        if payload.design_system_id is not None and not database.get_design_system(
            payload.design_system_id
        ):
            raise HTTPException(status_code=404, detail="Design system informado não encontrado.")
        update_kwargs["design_system_id"] = payload.design_system_id

    if payload.reference_artifact_ids is not None:
        update_kwargs["reference_artifact_ids"] = list(
            dict.fromkeys(payload.reference_artifact_ids)
        )

    if "current_artifact_id" in payload.model_fields_set:
        if payload.current_artifact_id is not None and not database.get_artifact(
            payload.current_artifact_id
        ):
            raise HTTPException(status_code=404, detail="Artefato informado não encontrado.")
        update_kwargs["current_artifact_id"] = payload.current_artifact_id

    if payload.versions is not None:
        update_kwargs["versions"] = [v.model_dump() for v in payload.versions]

    if payload.comments is not None:
        update_kwargs["comments"] = [c.model_dump() for c in payload.comments]

    database.update_design_session(session_id, **update_kwargs)
    return get_design_session_detail(session_id)


def delete_design_session(session_id: str) -> bool:
    """Remove uma sessão de design."""
    deleted = database.delete_design_session(session_id)
    if not deleted:
        raise HTTPException(status_code=404, detail="Sessão de design não encontrada.")
    return True


def export_handoff_bundle(session_id: str) -> tuple[str, bytes]:
    """Empacota artefato atual, tokens, transcrição/comentários e README em um ZIP de handoff."""
    detail = get_design_session_detail(session_id)
    slug = _slugify(detail.title, fallback=f"design-{session_id[:8]}")
    zip_name = f"{slug}-handoff.zip"

    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w", compression=zipfile.ZIP_DEFLATED) as zf:
        # 1. Arquivo do artefato atual
        if detail.current_artifact is not None:
            art_record = database.get_artifact(detail.current_artifact.id)
            if art_record:
                art_path = Path(art_record["file_path"])
                if artifact_service.is_path_allowed(art_path) and art_path.is_file():
                    zf.writestr(detail.current_artifact.filename, art_path.read_bytes())

        # 2. DESIGN_TOKENS.json
        if detail.design_system is not None:
            tokens_payload: dict[str, Any] = {
                "design_system": {
                    "id": detail.design_system.id,
                    "name": detail.design_system.name,
                    "description": detail.design_system.description,
                    "source_artifact_ids": detail.design_system.source_artifact_ids,
                },
                "tokens": detail.design_system.tokens or DEFAULT_HANDOFF_TOKENS,
                "guidelines": detail.design_system.guidelines,
            }
        else:
            tokens_payload = {
                "design_system": None,
                "tokens": DEFAULT_HANDOFF_TOKENS,
                "guidelines": "Seguir tokens padrão de tipografia, espaçamento e contraste acessível (WCAG AA).",
            }
        zf.writestr(
            "DESIGN_TOKENS.json",
            json.dumps(tokens_payload, ensure_ascii=False, indent=2) + "\n",
        )

        # 3. HANDOFF_TRANSCRIPT.md
        transcript_lines: list[str] = [
            f"# Handoff Transcript — {detail.title}",
            "",
            f"- **Sessão:** `{detail.id}`",
            f"- **Categoria:** `{detail.category}`",
            f"- **Conversa:** `{detail.conversation_id}`",
            "",
            "## Histórico de Mensagens",
            "",
        ]
        if detail.messages:
            for msg in detail.messages:
                role_label = "Usuário" if msg.role == "user" else "Claude Design"
                transcript_lines.append(f"### {role_label} ({msg.created_at})")
                transcript_lines.append("")
                transcript_lines.append(msg.content or "_Sem conteúdo textual_")
                transcript_lines.append("")
        else:
            transcript_lines.append("_Nenhuma mensagem registrada nesta sessão._")
            transcript_lines.append("")

        transcript_lines.extend(["## Comentários Inline de Revisão", ""])
        if detail.comments:
            transcript_lines.append("| ID | Coordenadas | Status | Comentário | Criado em |")
            transcript_lines.append("| --- | --- | --- | --- | --- |")
            for comment in detail.comments:
                status_label = "Resolvido" if comment.resolved else "Aberto"
                clean_text = comment.text.replace("|", "\\|").replace("\n", " ")
                transcript_lines.append(
                    f"| `{comment.id}` | ({comment.x_percent:.1f}%, {comment.y_percent:.1f}%) | "
                    f"{status_label} | {clean_text} | {comment.created_at} |"
                )
        else:
            transcript_lines.append("_Nenhum comentário inline registrado._")
        transcript_lines.append("")
        zf.writestr("HANDOFF_TRANSCRIPT.md", "\n".join(transcript_lines))

        # 4. README_HANDOFF.md
        readme_lines: list[str] = [
            f"# Pacote de Handoff de Engenharia — {detail.title}",
            "",
            "Este pacote contém os entregáveis de design prontos para implementação pela engenharia.",
            "",
            "## Resumo da Sessão",
            "",
            f"- **Título:** {detail.title}",
            f"- **Categoria:** `{detail.category}`",
            f"- **Artefato Atual:** `{detail.current_artifact.filename}`"
            if detail.current_artifact
            else "- **Artefato Atual:** _Nenhum selecionado_",
            f"- **Design System:** {detail.design_system.name}"
            if detail.design_system
            else "- **Design System:** Tokens padrão",
            f"- **Total de Versões:** {len(detail.versions)}",
            f"- **Comentários Abertos:** {sum(1 for c in detail.comments if not c.resolved)}",
            "",
            "## Artefatos da Organização Referenciados",
            "",
        ]
        if detail.reference_artifacts:
            for ref in detail.reference_artifacts:
                readme_lines.append(
                    f"- **{ref.title}** (`{ref.filename}`, tipo `{ref.artifact_type}`, id `{ref.id}`)"
                )
        else:
            readme_lines.append("- _Nenhum artefato da organização referenciado._")

        readme_lines.extend(
            [
                "",
                "## Arquivos Incluídos neste Bundle",
                "",
                "- `DESIGN_TOKENS.json`: Tokens de design e diretrizes visuais.",
                "- `HANDOFF_TRANSCRIPT.md`: Histórico cronológico da conversa e comentários inline por coordenada.",
                "- `README_HANDOFF.md`: Este guia de entrega para engenharia.",
            ]
        )
        if detail.current_artifact:
            readme_lines.append(
                f"- `{detail.current_artifact.filename}`: Artefato visual/código da versão atual."
            )

        readme_lines.extend(
            [
                "",
                "## Checklist de Implementação",
                "",
                "- [ ] Revisar tokens em `DESIGN_TOKENS.json` e aplicar variáveis CSS/tema.",
                "- [ ] Validar estados interativos e responsividade do artefato principal.",
                "- [ ] Conferir comentários pendentes em `HANDOFF_TRANSCRIPT.md`.",
                "",
            ]
        )
        zf.writestr("README_HANDOFF.md", "\n".join(readme_lines))

    return zip_name, buf.getvalue()
