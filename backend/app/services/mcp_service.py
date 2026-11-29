"""Serviço de gerenciamento de MCPs da Organização (claude.ai) e Customizados."""

from __future__ import annotations

import asyncio
import json
import os
import shutil
import subprocess
import time
import uuid
from typing import Any

import httpx
from fastapi import HTTPException

from app import config, database
from app.schemas import (
    CustomMcpCreateRequest,
    CustomMcpServerOut,
    CustomMcpUpdateRequest,
    McpActionResponse,
    McpOverviewOut,
    McpScopeType,
    McpTransportType,
    OrgMcpServerOut,
)

_ORG_MCP_CACHE_TTL_SECONDS = 90.0
_ORG_MCP_CACHE = config.PerUserCache({
    "items": None,
    "cached_at": None,
    "expires_at": 0.0,
})


def _resolve_cli_path() -> str | None:
    """Resolve o caminho do executável ``claude`` se disponível no sistema."""
    candidate = config.CLAUDE_CLI_PATH
    if candidate and os.path.isfile(candidate):
        return candidate
    return shutil.which("claude")


def invalidate_org_mcp_cache() -> None:
    """Invalida o cache em memória da listagem de MCPs da organização."""
    _ORG_MCP_CACHE["items"] = None
    _ORG_MCP_CACHE["cached_at"] = None
    _ORG_MCP_CACHE["expires_at"] = 0.0


def _detect_status(status_detail: str) -> str:
    low = status_detail.lower()
    if "needs authentication" in low or "needs-auth" in low or "!" in status_detail:
        return "needs-auth"
    if "not configured" in low or "not-configured" in low:
        return "not-configured"
    if "failed" in low or "×" in status_detail:
        return "failed"
    if "connected" in low or "√" in status_detail:
        return "connected"
    return "unknown"


def _detect_source_and_display(name: str) -> tuple[str, str]:
    if name.startswith("claude.ai "):
        display = name[len("claude.ai ") :].strip() or name
        return "claude.ai", display
    if name.startswith("plugin:"):
        return "plugin", name
    return "cli", name


def parse_claude_mcp_list(raw_output: str) -> list[dict[str, Any]]:
    """Extrai servidores MCP da saída textual de ``claude mcp list``."""
    results: list[dict[str, Any]] = []
    for raw_line in (raw_output or "").splitlines():
        line = raw_line.strip()
        if not line:
            continue
        if line.lower().startswith("checking mcp server health"):
            continue
        if ": " not in line:
            continue

        name_part, right_part = line.split(": ", 1)
        name = name_part.strip()
        if not name:
            continue

        if " - " in right_part:
            left_info, status_raw = right_part.rsplit(" - ", 1)
        else:
            left_info, status_raw = right_part, ""

        url_val = left_info.strip()
        for suffix in (" (HTTP)", " (SSE)", " (http)", " (sse)"):
            if url_val.endswith(suffix):
                url_val = url_val[: -len(suffix)].strip()
                break
        url: str | None = url_val if url_val else None

        status_detail = status_raw.strip()
        status = _detect_status(status_detail)
        source, display_name = _detect_source_and_display(name)

        results.append(
            {
                "name": name,
                "display_name": display_name,
                "url": url,
                "status": status,
                "status_detail": status_detail,
                "source": source,
            }
        )
    return results


async def list_org_mcp_servers(
    force_refresh: bool = False,
) -> tuple[list[OrgMcpServerOut], str | None]:
    """Lista MCPs da organização usando cache TTL de 90s e preferências salvas no SQLite."""
    now_mono = time.monotonic()
    cached_items = _ORG_MCP_CACHE.get("items")
    cached_at = _ORG_MCP_CACHE.get("cached_at")
    expires_at = float(_ORG_MCP_CACHE.get("expires_at") or 0.0)

    if not force_refresh and cached_items is not None and now_mono < expires_at:
        raw_items = cached_items
    else:
        cli_path = _resolve_cli_path()
        raw_items = []
        if cli_path:
            try:
                completed = await asyncio.to_thread(
                    subprocess.run,
                    [cli_path, "mcp", "list"],
                    capture_output=True,
                    timeout=25.0,
                    env=config.build_sanitized_subprocess_env(),
                )
                stdout_text = completed.stdout.decode("utf-8", errors="replace")
                stderr_text = completed.stderr.decode("utf-8", errors="replace")
                raw_text = stdout_text if stdout_text.strip() else stderr_text
                raw_items = parse_claude_mcp_list(raw_text)
                cached_at = database.utc_now_iso()
                _ORG_MCP_CACHE["items"] = raw_items
                _ORG_MCP_CACHE["cached_at"] = cached_at
                _ORG_MCP_CACHE["expires_at"] = time.monotonic() + _ORG_MCP_CACHE_TTL_SECONDS
            except Exception:
                raw_items = cached_items if cached_items is not None else []
        else:
            cached_at = None

    prefs = database.list_org_mcp_preferences()
    servers = [
        OrgMcpServerOut(
            **item,
            enabled=prefs.get(item["name"], True),
        )
        for item in raw_items
    ]
    return servers, cached_at


async def login_org_mcp(server_name: str) -> McpActionResponse:
    """Inicia fluxo ``claude mcp login <server_name>`` para autenticar MCP da organização."""
    clean_name = (server_name or "").strip()
    if not clean_name:
        raise HTTPException(status_code=400, detail="Informe o nome do servidor MCP.")

    cli_path = _resolve_cli_path()
    if not cli_path:
        return McpActionResponse(ok=False, message="Claude CLI não encontrado no sistema.")

    invalidate_org_mcp_cache()
    env = config.build_sanitized_subprocess_env()
    cmd = [cli_path, "mcp", "login", clean_name]

    if os.name == "nt":
        creationflags = getattr(subprocess, "CREATE_NEW_CONSOLE", 0)
        subprocess.Popen(cmd, env=env, creationflags=creationflags)
        return McpActionResponse(
            ok=True,
            message=(
                f"Janela do terminal aberta para autenticar '{clean_name}'. "
                "Conclua o login no navegador e atualize a lista."
            ),
        )

    try:
        subprocess.Popen(cmd, env=env)
        return McpActionResponse(
            ok=True,
            message=(
                f"Login iniciado para '{clean_name}'. "
                f"Se necessário, execute 'claude mcp login \"{clean_name}\"' no terminal."
            ),
        )
    except Exception as exc:
        return McpActionResponse(
            ok=False,
            message=f"Execute 'claude mcp login \"{clean_name}\"' no terminal (erro: {exc}).",
        )


async def logout_org_mcp(server_name: str) -> McpActionResponse:
    """Executa ``claude mcp logout <server_name>`` e invalida o cache."""
    clean_name = (server_name or "").strip()
    if not clean_name:
        raise HTTPException(status_code=400, detail="Informe o nome do servidor MCP.")

    cli_path = _resolve_cli_path()
    if not cli_path:
        return McpActionResponse(ok=False, message="Claude CLI não encontrado no sistema.")

    try:
        completed = await asyncio.to_thread(
            subprocess.run,
            [cli_path, "mcp", "logout", clean_name],
            capture_output=True,
            timeout=20.0,
            env=config.build_sanitized_subprocess_env(),
        )
    except Exception as exc:
        invalidate_org_mcp_cache()
        return McpActionResponse(ok=False, message=f"Erro ao desconectar '{clean_name}': {exc}")

    invalidate_org_mcp_cache()
    stdout_text = completed.stdout.decode("utf-8", errors="replace").strip()
    stderr_text = completed.stderr.decode("utf-8", errors="replace").strip()
    combined = "\n".join(p for p in (stdout_text, stderr_text) if p)
    return McpActionResponse(
        ok=(completed.returncode == 0),
        message=combined
        or (
            f"MCP '{clean_name}' desconectado com sucesso."
            if completed.returncode == 0
            else f"Falha ao desconectar '{clean_name}'."
        ),
    )


def _validate_custom_mcp_fields(
    *,
    name: str,
    transport: McpTransportType,
    url: str | None,
    command: str | None,
    scope: McpScopeType,
    project_id: str | None,
) -> tuple[str, str | None, str | None, str | None]:
    clean_name = (name or "").strip()
    if not clean_name:
        raise HTTPException(status_code=400, detail="Nome do servidor MCP é obrigatório.")

    clean_url = url.strip() if isinstance(url, str) and url.strip() else None
    clean_cmd = command.strip() if isinstance(command, str) and command.strip() else None

    if transport in ("http", "sse"):
        if not clean_url:
            raise HTTPException(
                status_code=400,
                detail=f"URL é obrigatória para transporte '{transport}'.",
            )
    elif transport == "stdio":
        if not clean_cmd:
            raise HTTPException(
                status_code=400,
                detail="Comando (command) é obrigatório para transporte 'stdio'.",
            )
    else:
        raise HTTPException(status_code=400, detail=f"Transporte inválido: {transport}")

    effective_project_id: str | None = None
    if scope == "project":
        if not project_id or not project_id.strip():
            raise HTTPException(
                status_code=400,
                detail="project_id é obrigatório quando scope é 'project'.",
            )
        effective_project_id = project_id.strip()
        if not database.get_project(effective_project_id):
            raise HTTPException(
                status_code=400,
                detail=f"Projeto '{effective_project_id}' não encontrado.",
            )

    return clean_name, clean_url, clean_cmd, effective_project_id


async def get_overview(
    *,
    force_refresh: bool = False,
    project_id: str | None = None,
) -> McpOverviewOut:
    """Retorna visão consolidada dos MCPs da organização e dos MCPs customizados."""
    use_org_mcps = database.get_use_org_mcps()
    org_servers, cached_at = await list_org_mcp_servers(force_refresh=force_refresh)
    custom_rows = database.list_custom_mcp_servers(
        project_id=project_id, only_enabled=False, org_id=config.CURRENT_ORG_ID.get()
    )
    return McpOverviewOut(
        use_org_mcps=use_org_mcps,
        org_servers=org_servers,
        custom_servers=[CustomMcpServerOut(**row) for row in custom_rows],
        cached_at=cached_at,
    )


async def set_use_org_mcps(
    enabled: bool,
    *,
    project_id: str | None = None,
) -> McpOverviewOut:
    """Ativa/desativa o uso global de MCPs da organização e retorna o overview atualizado."""
    database.set_use_org_mcps(enabled)
    return await get_overview(force_refresh=False, project_id=project_id)


def toggle_org_mcp(name: str, enabled: bool) -> dict[str, Any]:
    """Atualiza preferência individual de um MCP da organização."""
    clean_name = (name or "").strip()
    if not clean_name:
        raise HTTPException(status_code=400, detail="Nome do servidor MCP é obrigatório.")
    res = database.set_org_mcp_preference(clean_name, enabled)
    return {"name": res["server_name"], "enabled": res["enabled"]}


def _require_scope_write(scope: str, project_id: str | None) -> None:
    """MCP da organização: só admin da org ativa. MCP de projeto: dono ou editor."""
    if scope == "organization":
        if not config.CURRENT_ORG_ID.get():
            raise HTTPException(
                status_code=400,
                detail="Você não está em nenhuma organização. Use um MCP de projeto ou crie uma organização.",
            )
        if config.CURRENT_ORG_ROLE.get() != "admin":
            raise HTTPException(
                status_code=403,
                detail="Apenas administradores da organização gerenciam os MCPs dela.",
            )
        return
    if project_id:
        from app.services import project_service

        project_service.require_project_access(
            project_id,
            config.CURRENT_USER_ID.get() or "",
            allowed_roles=("owner", "editor"),
        )


def _visible_custom_mcp(server_id: str) -> dict[str, Any]:
    """MCP customizado que quem pede pode ver (da sua org ativa ou de projeto acessível)."""
    srv = database.get_custom_mcp_server(server_id)
    if srv:
        if srv["scope"] == "organization":
            if srv.get("org_id") and srv["org_id"] == config.CURRENT_ORG_ID.get():
                return srv
        elif srv.get("project_id"):
            from app.services import project_service

            project = database.get_project(srv["project_id"])
            if project and project_service.resolve_project_role(
                project, config.CURRENT_USER_ID.get() or ""
            ):
                return srv
    raise HTTPException(status_code=404, detail="Servidor MCP customizado não encontrado.")


def _bind_org(row: dict[str, Any]) -> dict[str, Any]:
    org_id = config.CURRENT_ORG_ID.get() if row["scope"] == "organization" else None
    if row.get("org_id") == org_id:
        return row
    updated = database.set_mcp_server_org(row["id"], org_id)
    assert updated is not None
    return updated


def create_custom_mcp(payload: CustomMcpCreateRequest) -> CustomMcpServerOut:
    """Cria um novo servidor MCP customizado."""
    clean_name, clean_url, clean_cmd, effective_project_id = _validate_custom_mcp_fields(
        name=payload.name,
        transport=payload.transport,
        url=payload.url,
        command=payload.command,
        scope=payload.scope,
        project_id=payload.project_id,
    )
    _require_scope_write(payload.scope, effective_project_id)
    if database.get_custom_mcp_server_by_name(clean_name):
        raise HTTPException(
            status_code=400,
            detail=f"Já existe um servidor MCP customizado com o nome '{clean_name}'.",
        )

    row = database.create_custom_mcp_server(
        server_id=uuid.uuid4().hex,
        name=clean_name,
        description=payload.description.strip(),
        transport=payload.transport,
        url=clean_url,
        command=clean_cmd,
        args=payload.args,
        headers=payload.headers,
        env=payload.env,
        scope=payload.scope,
        project_id=effective_project_id,
        enabled=payload.enabled,
    )
    return CustomMcpServerOut(**_bind_org(row))


def update_custom_mcp(server_id: str, payload: CustomMcpUpdateRequest) -> CustomMcpServerOut:
    """Atualiza um servidor MCP customizado existente."""
    existing = _visible_custom_mcp(server_id)
    _require_scope_write(existing["scope"], existing.get("project_id"))

    target_name = payload.name if payload.name is not None else existing["name"]
    target_transport = payload.transport if payload.transport is not None else existing["transport"]
    target_url = payload.url if payload.url is not None else existing["url"]
    target_command = payload.command if payload.command is not None else existing["command"]
    target_scope = payload.scope if payload.scope is not None else existing["scope"]
    target_project_id = (
        payload.project_id if payload.project_id is not None else existing["project_id"]
    )

    clean_name, clean_url, clean_cmd, effective_project_id = _validate_custom_mcp_fields(
        name=target_name,
        transport=target_transport,
        url=target_url,
        command=target_command,
        scope=target_scope,
        project_id=target_project_id,
    )
    _require_scope_write(target_scope, effective_project_id)

    other = database.get_custom_mcp_server_by_name(clean_name)
    if other and other["id"] != server_id:
        raise HTTPException(
            status_code=400,
            detail=f"Já existe outro servidor MCP customizado com o nome '{clean_name}'.",
        )

    updated = database.update_custom_mcp_server(
        server_id,
        name=clean_name,
        description=(
            payload.description.strip()
            if payload.description is not None
            else existing["description"]
        ),
        transport=target_transport,
        url=clean_url,
        command=clean_cmd,
        args=payload.args if payload.args is not None else existing["args"],
        headers=payload.headers if payload.headers is not None else existing["headers"],
        env=payload.env if payload.env is not None else existing["env"],
        scope=target_scope,
        project_id=effective_project_id,
        enabled=payload.enabled if payload.enabled is not None else existing["enabled"],
    )
    assert updated is not None
    return CustomMcpServerOut(**_bind_org(updated))


def toggle_custom_mcp(server_id: str, enabled: bool) -> CustomMcpServerOut:
    """Ativa ou desativa um servidor MCP customizado."""
    existing = _visible_custom_mcp(server_id)
    _require_scope_write(existing["scope"], existing.get("project_id"))
    updated = database.update_custom_mcp_server(server_id, enabled=enabled)
    if not updated:
        raise HTTPException(status_code=404, detail="Servidor MCP customizado não encontrado.")
    return CustomMcpServerOut(**updated)


def delete_custom_mcp(server_id: str) -> bool:
    """Exclui um servidor MCP customizado."""
    existing = _visible_custom_mcp(server_id)
    _require_scope_write(existing["scope"], existing.get("project_id"))
    deleted = database.delete_custom_mcp_server(server_id)
    if not deleted:
        raise HTTPException(status_code=404, detail="Servidor MCP customizado não encontrado.")
    return True


def import_custom_mcps_from_json(
    json_text: str,
    scope: McpScopeType = "organization",
    project_id: str | None = None,
) -> list[CustomMcpServerOut]:
    """Importa/atualiza servidores MCP a partir de JSON no formato ``mcpServers`` ou mapa direto."""
    if scope == "project":
        if not project_id or not project_id.strip():
            raise HTTPException(
                status_code=400,
                detail="project_id é obrigatório quando scope é 'project'.",
            )
        if not database.get_project(project_id.strip()):
            raise HTTPException(
                status_code=400,
                detail=f"Projeto '{project_id}' não encontrado.",
            )
    _require_scope_write(scope, project_id.strip() if scope == "project" and project_id else None)

    try:
        parsed = json.loads(json_text)
    except json.JSONDecodeError as exc:
        raise HTTPException(status_code=400, detail=f"JSON inválido: {exc}") from exc

    if not isinstance(parsed, dict):
        raise HTTPException(status_code=400, detail="O JSON deve ser um objeto.")

    if "mcpServers" in parsed and isinstance(parsed["mcpServers"], dict):
        servers_map = parsed["mcpServers"]
    else:
        servers_map = parsed

    if not servers_map:
        raise HTTPException(status_code=400, detail="Nenhum servidor MCP encontrado no JSON.")

    imported: list[CustomMcpServerOut] = []
    for raw_name, cfg in servers_map.items():
        if not isinstance(cfg, dict):
            raise HTTPException(
                status_code=400,
                detail=f"Configuração inválida para o servidor '{raw_name}'.",
            )
        raw_type = str(cfg.get("type") or cfg.get("transport") or "").strip().lower()
        if raw_type in ("http", "sse", "stdio"):
            transport: McpTransportType = raw_type  # type: ignore[assignment]
        elif "command" in cfg and cfg.get("command"):
            transport = "stdio"
        else:
            transport = "http"

        clean_name, clean_url, clean_cmd, effective_project_id = _validate_custom_mcp_fields(
            name=str(raw_name),
            transport=transport,
            url=cfg.get("url"),
            command=cfg.get("command"),
            scope=scope,
            project_id=project_id,
        )

        raw_args = cfg.get("args")
        args = [str(a) for a in raw_args] if isinstance(raw_args, list) else []

        raw_headers = cfg.get("headers")
        headers = (
            {str(k): str(v) for k, v in raw_headers.items()}
            if isinstance(raw_headers, dict)
            else {}
        )

        raw_env = cfg.get("env")
        env = {str(k): str(v) for k, v in raw_env.items()} if isinstance(raw_env, dict) else {}

        description = str(cfg.get("description") or "").strip()
        if "disabled" in cfg:
            enabled = not bool(cfg["disabled"])
        else:
            enabled = bool(cfg.get("enabled", True))

        same_name = database.get_custom_mcp_server_by_name(clean_name)
        if same_name:
            try:
                _visible_custom_mcp(same_name["id"])
            except HTTPException:
                raise HTTPException(
                    status_code=400,
                    detail=f"O nome '{clean_name}' já é usado por outro servidor MCP.",
                ) from None
        row = database.upsert_custom_mcp_server(
            server_id=uuid.uuid4().hex,
            name=clean_name,
            description=description,
            transport=transport,
            url=clean_url,
            command=clean_cmd,
            args=args,
            headers=headers,
            env=env,
            scope=scope,
            project_id=effective_project_id,
            enabled=enabled,
        )
        imported.append(CustomMcpServerOut(**_bind_org(row)))

    return imported


async def test_custom_mcp(server_id: str) -> McpActionResponse:
    """Testa a acessibilidade de um servidor MCP customizado (stdio ou http/sse)."""
    srv = _visible_custom_mcp(server_id)

    transport = srv["transport"]
    if transport == "stdio":
        cmd = (srv.get("command") or "").strip()
        if not cmd:
            return McpActionResponse(ok=False, message="Comando não configurado.")
        if shutil.which(cmd) or os.path.isfile(cmd):
            return McpActionResponse(
                ok=True,
                message=f"Executável '{cmd}' encontrado e pronto para uso.",
            )
        return McpActionResponse(
            ok=False,
            message=f"Executável '{cmd}' não encontrado no PATH ou caminho informado.",
        )

    url = (srv.get("url") or "").strip()
    if not url:
        return McpActionResponse(ok=False, message="URL não configurada.")

    headers = srv.get("headers") or {}
    try:
        async with httpx.AsyncClient(timeout=6.0, follow_redirects=True) as client:
            resp = await client.get(url, headers=headers)
            if resp.status_code < 500:
                return McpActionResponse(
                    ok=True,
                    message=f"Endpoint acessível (HTTP {resp.status_code}).",
                )
            return McpActionResponse(
                ok=False,
                message=f"Endpoint respondeu com erro de servidor (HTTP {resp.status_code}).",
            )
    except Exception as exc:
        return McpActionResponse(
            ok=False,
            message=f"Falha ao conectar em '{url}': {exc}",
        )


def build_sdk_mcp_servers(project_id: str | None = None) -> dict[str, Any]:
    """Monta o dicionário ``mcp_servers`` esperado pelo ``ClaudeAgentOptions``."""
    servers = database.list_custom_mcp_servers(
        project_id=project_id, only_enabled=True, org_id=config.CURRENT_ORG_ID.get()
    )
    result: dict[str, Any] = {}
    for srv in servers:
        if srv["transport"] == "stdio":
            entry: dict[str, Any] = {
                "type": "stdio",
                "command": srv["command"],
            }
            if srv.get("args"):
                entry["args"] = srv["args"]
            if srv.get("env"):
                entry["env"] = srv["env"]
        else:
            entry = {
                "type": srv["transport"],
                "url": srv["url"],
            }
            if srv.get("headers"):
                entry["headers"] = srv["headers"]
        result[srv["name"]] = entry
    return result


def get_disabled_org_mcp_names() -> list[str]:
    """Retorna nomes dos MCPs da organização explicitamente desabilitados pelo usuário."""
    return [name for name, enabled in database.list_org_mcp_preferences().items() if not enabled]
