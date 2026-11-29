"""Rotas REST das organizações da aplicação e de seus membros.

``/api/organization`` age sobre a organização ativa de quem chama;
``/api/organizations`` cria organizações e troca a ativa.
"""

from __future__ import annotations

from typing import Any

from fastapi import APIRouter, Depends

from app.schemas import (
    OrganizationCreateRequest,
    OrganizationDetailOut,
    OrganizationUpdateRequest,
    OrgUserCreateRequest,
    OrgUserOut,
    OrgUserRoleUpdateRequest,
)
from app.services import org_service, project_service

router = APIRouter(prefix="/api/organization", tags=["organization"])
organizations_router = APIRouter(prefix="/api/organizations", tags=["organization"])


@router.get("", response_model=OrganizationDetailOut)
async def get_organization(
    current_user: dict[str, Any] = Depends(project_service.get_current_user),
) -> OrganizationDetailOut:
    """Org ativa, seus membros e as orgs de que o usuário participa."""
    return org_service.get_detail(current_user)


@router.patch("", response_model=OrganizationDetailOut)
async def update_organization(
    payload: OrganizationUpdateRequest,
    current_user: dict[str, Any] = Depends(org_service.require_org_admin),
) -> OrganizationDetailOut:
    """Atualiza o nome e/ou domínio da organização ativa (somente admin)."""
    return org_service.update_organization(payload, current_user)


@router.post("/leave", response_model=OrganizationDetailOut)
async def leave_organization(
    current_user: dict[str, Any] = Depends(project_service.get_current_user),
) -> OrganizationDetailOut:
    """Sai da organização ativa."""
    return org_service.leave_organization(current_user)


@router.post("/users", response_model=OrgUserOut, status_code=201)
async def create_org_user(
    payload: OrgUserCreateRequest,
    current_user: dict[str, Any] = Depends(org_service.require_org_admin),
) -> OrgUserOut:
    """Convida um membro: ele entra na organização ao fazer login com o mesmo e-mail."""
    return org_service.invite_member(payload, current_user)


@router.patch("/users/{user_id}", response_model=OrgUserOut)
async def update_org_user(
    user_id: str,
    payload: OrgUserRoleUpdateRequest,
    current_user: dict[str, Any] = Depends(org_service.require_org_admin),
) -> OrgUserOut:
    """Altera o papel (admin/membro) de um membro (somente admin)."""
    return org_service.update_member_role(user_id, payload.role, current_user)


@router.delete("/users/{user_id}")
async def delete_org_user(
    user_id: str,
    current_user: dict[str, Any] = Depends(org_service.require_org_admin),
) -> dict[str, bool | str]:
    """Remove um membro da organização ativa (somente admin)."""
    deleted = org_service.remove_member(user_id, current_user)
    return {"deleted": deleted, "id": user_id}


@organizations_router.post("", response_model=OrganizationDetailOut, status_code=201)
async def create_organization(
    payload: OrganizationCreateRequest,
    current_user: dict[str, Any] = Depends(project_service.get_current_user),
) -> OrganizationDetailOut:
    """Cria uma organização; quem cria vira admin e ela passa a ser a ativa."""
    return org_service.create_organization(payload, current_user)


@organizations_router.post("/{org_id}/activate", response_model=OrganizationDetailOut)
async def activate_organization(
    org_id: str,
    current_user: dict[str, Any] = Depends(project_service.get_current_user),
) -> OrganizationDetailOut:
    """Troca a organização ativa."""
    return org_service.activate_organization(org_id, current_user)
