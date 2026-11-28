"""Rotas REST para o Claude Design Studio integrado aos artefatos e conectores da organização."""

from __future__ import annotations

from typing import Any

from fastapi import APIRouter, Depends
from fastapi.responses import Response

from app.schemas import (
    DesignCommandResponse,
    DesignConsentRequest,
    DesignImportOrgSystemsResponse,
    DesignOverviewOut,
    DesignSessionCreateRequest,
    DesignSessionDetailOut,
    DesignSessionSummaryOut,
    DesignSessionUpdateRequest,
    DesignSyncRequest,
    DesignSystemCreateRequest,
    DesignSystemOut,
    DesignSystemUpdateRequest,
)
from app.services import design_service, project_service

router = APIRouter(prefix="/api/design", tags=["design"])


@router.get("/overview", response_model=DesignOverviewOut)
async def get_design_overview(
    refresh: bool = False,
    current_user: dict[str, Any] = Depends(project_service.get_current_user),
) -> DesignOverviewOut:
    """Retorna visão geral do Design Studio: consentimento, conectores, artefatos da org, sistemas e sessões."""
    return await design_service.get_design_overview(current_user, force_refresh=refresh)


@router.post("/connect", response_model=DesignCommandResponse)
async def post_design_connect() -> DesignCommandResponse:
    """Registra o MCP oficial do Claude Design no escopo de usuário e inicia o fluxo de login."""
    return await design_service.connect_claude_design()


@router.post("/import-org-systems", response_model=DesignImportOrgSystemsResponse)
async def post_design_import_org_systems() -> DesignImportOrgSystemsResponse:
    """Importa e sincroniza os design systems descobertos nos plugins sincronizados da organização."""
    return design_service.sync_org_design_systems_to_local()


@router.post("/consent", response_model=DesignCommandResponse)
async def post_design_consent(
    payload: DesignConsentRequest,
) -> DesignCommandResponse:
    """Executa ``/design-consent`` ou ``/design-revoke`` e persiste o status de consentimento."""
    return await design_service.run_design_consent(payload.action)


@router.post("/sync", response_model=DesignCommandResponse)
async def post_design_sync(
    payload: DesignSyncRequest,
) -> DesignCommandResponse:
    """Executa ``/design-sync`` com dica de projeto opcional."""
    return await design_service.run_design_sync(payload.project_hint)


@router.get("/systems", response_model=list[DesignSystemOut])
async def list_design_systems() -> list[DesignSystemOut]:
    """Lista os design systems cadastrados."""
    return design_service.list_design_systems()


@router.post("/systems", response_model=DesignSystemOut, status_code=201)
async def create_design_system(
    payload: DesignSystemCreateRequest,
) -> DesignSystemOut:
    """Cria um novo design system."""
    return design_service.create_design_system(payload)


@router.put("/systems/{system_id}", response_model=DesignSystemOut)
async def update_design_system(
    system_id: str,
    payload: DesignSystemUpdateRequest,
) -> DesignSystemOut:
    """Atualiza um design system existente."""
    return design_service.update_design_system(system_id, payload)


@router.delete("/systems/{system_id}")
async def delete_design_system(system_id: str) -> dict[str, bool | str]:
    """Exclui um design system."""
    design_service.delete_design_system(system_id)
    return {"deleted": True, "id": system_id}


@router.get("/sessions", response_model=list[DesignSessionSummaryOut])
async def list_design_sessions() -> list[DesignSessionSummaryOut]:
    """Lista as sessões do Claude Design Studio."""
    return design_service.list_design_sessions()


@router.post("/sessions", response_model=DesignSessionDetailOut, status_code=201)
async def create_design_session(
    payload: DesignSessionCreateRequest,
    current_user: dict[str, Any] = Depends(project_service.get_current_user),
) -> DesignSessionDetailOut:
    """Cria uma nova sessão de design vinculada a uma conversa e opcionalmente a um artefato inicial."""
    return design_service.create_design_session(payload, current_user)


@router.get("/sessions/{session_id}", response_model=DesignSessionDetailOut)
async def get_design_session(session_id: str) -> DesignSessionDetailOut:
    """Retorna os detalhes completos de uma sessão de design."""
    return design_service.get_design_session_detail(session_id)


@router.patch("/sessions/{session_id}", response_model=DesignSessionDetailOut)
async def update_design_session(
    session_id: str,
    payload: DesignSessionUpdateRequest,
) -> DesignSessionDetailOut:
    """Atualiza título, categoria, design system, referências, versões e comentários inline."""
    return design_service.update_design_session(session_id, payload)


@router.delete("/sessions/{session_id}")
async def delete_design_session(session_id: str) -> dict[str, bool | str]:
    """Exclui uma sessão de design."""
    design_service.delete_design_session(session_id)
    return {"deleted": True, "id": session_id}


@router.get("/sessions/{session_id}/handoff")
async def export_design_handoff(session_id: str) -> Response:
    """Exporta o pacote ZIP de handoff para engenharia."""
    zip_name, zip_bytes = design_service.export_handoff_bundle(session_id)
    return Response(
        content=zip_bytes,
        media_type="application/zip",
        headers={"Content-Disposition": f'attachment; filename="{zip_name}"'},
    )
