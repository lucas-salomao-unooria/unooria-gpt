"""Rotas REST para gerenciamento da organização e seus membros."""

from __future__ import annotations

from typing import Any

from fastapi import APIRouter, Depends

from app.schemas import (
    OrganizationDetailOut,
    OrganizationUpdateRequest,
    OrgUserCreateRequest,
    OrgUserOut,
)
from app.services import project_service

router = APIRouter(prefix="/api/organization", tags=["organization"])


@router.get("", response_model=OrganizationDetailOut)
async def get_organization(
    current_user: dict[str, Any] = Depends(project_service.get_current_user),
) -> OrganizationDetailOut:
    """Retorna os detalhes da organização, o usuário atual e todos os membros."""
    return project_service.get_organization_detail(current_user)


@router.patch("", response_model=OrganizationDetailOut)
async def update_organization(
    payload: OrganizationUpdateRequest,
    current_user: dict[str, Any] = Depends(project_service.get_current_user),
) -> OrganizationDetailOut:
    """Atualiza o nome e/ou domínio da organização."""
    return project_service.update_organization(payload, current_user)


@router.post("/users", response_model=OrgUserOut, status_code=201)
async def create_org_user(payload: OrgUserCreateRequest) -> OrgUserOut:
    """Adiciona um novo membro à organização."""
    return project_service.create_org_user(payload)


@router.delete("/users/{user_id}")
async def delete_org_user(user_id: str) -> dict[str, bool | str]:
    """Remove um membro da organização."""
    deleted = project_service.delete_org_user(user_id)
    return {"deleted": deleted, "id": user_id}
