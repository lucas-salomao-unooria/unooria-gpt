"""Rotas REST para gerenciamento de MCPs da Organização e Customizados."""

from __future__ import annotations

from fastapi import APIRouter

from app.schemas import (
    CustomMcpCreateRequest,
    CustomMcpServerOut,
    CustomMcpUpdateRequest,
    McpActionResponse,
    McpImportJsonRequest,
    McpOrgNameRequest,
    McpOrgSettingsRequest,
    McpOrgToggleRequest,
    McpOverviewOut,
    McpToggleRequest,
)
from app.services import mcp_service

router = APIRouter(prefix="/api/mcp", tags=["mcp"])


@router.get("", response_model=McpOverviewOut)
async def get_mcp_overview(
    refresh: int = 0,
    project_id: str | None = None,
) -> McpOverviewOut:
    """Lista MCPs da organização (com cache TTL ou refresh) e MCPs customizados."""
    return await mcp_service.get_overview(
        force_refresh=bool(refresh),
        project_id=project_id,
    )


@router.patch("/org-settings", response_model=McpOverviewOut)
async def update_org_mcp_settings(
    payload: McpOrgSettingsRequest,
) -> McpOverviewOut:
    """Habilita ou desabilita globalmente os MCPs da organização."""
    return await mcp_service.set_use_org_mcps(payload.use_org_mcps)


@router.post("/org/toggle")
async def toggle_org_mcp(payload: McpOrgToggleRequest) -> dict[str, bool | str]:
    """Habilita ou desabilita individualmente um MCP da organização."""
    return mcp_service.toggle_org_mcp(payload.name, payload.enabled)


@router.post("/org/login", response_model=McpActionResponse)
async def login_org_mcp(payload: McpOrgNameRequest) -> McpActionResponse:
    """Inicia autenticação OAuth para um MCP da organização."""
    return await mcp_service.login_org_mcp(payload.name)


@router.post("/org/logout", response_model=McpActionResponse)
async def logout_org_mcp(payload: McpOrgNameRequest) -> McpActionResponse:
    """Encerra sessão autenticada de um MCP da organização."""
    return await mcp_service.logout_org_mcp(payload.name)


@router.post("/custom", response_model=CustomMcpServerOut, status_code=201)
async def create_custom_mcp(payload: CustomMcpCreateRequest) -> CustomMcpServerOut:
    """Cria um novo servidor MCP customizado."""
    return mcp_service.create_custom_mcp(payload)


@router.post("/custom/import-json", response_model=list[CustomMcpServerOut])
async def import_custom_mcps_json(
    payload: McpImportJsonRequest,
) -> list[CustomMcpServerOut]:
    """Importa/atualiza servidores MCP customizados a partir de JSON."""
    return mcp_service.import_custom_mcps_from_json(
        payload.json_text,
        scope=payload.scope,
        project_id=payload.project_id,
    )


@router.put("/custom/{server_id}", response_model=CustomMcpServerOut)
async def update_custom_mcp(
    server_id: str,
    payload: CustomMcpUpdateRequest,
) -> CustomMcpServerOut:
    """Atualiza um servidor MCP customizado existente."""
    return mcp_service.update_custom_mcp(server_id, payload)


@router.patch("/custom/{server_id}/toggle", response_model=CustomMcpServerOut)
async def toggle_custom_mcp(
    server_id: str,
    payload: McpToggleRequest,
) -> CustomMcpServerOut:
    """Ativa ou desativa um servidor MCP customizado."""
    return mcp_service.toggle_custom_mcp(server_id, payload.enabled)


@router.post("/custom/{server_id}/test", response_model=McpActionResponse)
async def test_custom_mcp(server_id: str) -> McpActionResponse:
    """Testa conectividade/disponibilidade de um servidor MCP customizado."""
    return await mcp_service.test_custom_mcp(server_id)


@router.delete("/custom/{server_id}")
async def delete_custom_mcp(server_id: str) -> dict[str, bool | str]:
    """Exclui um servidor MCP customizado."""
    mcp_service.delete_custom_mcp(server_id)
    return {"deleted": True, "id": server_id}
