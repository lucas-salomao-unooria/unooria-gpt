"""Rotas REST para criação, compartilhamento e acesso a projetos da organização."""

from __future__ import annotations

from typing import Any

from fastapi import APIRouter, Depends

from app.schemas import (
    ProjectCreateRequest,
    ProjectDetailOut,
    ProjectShareCreateRequest,
    ProjectShareOut,
    ProjectShareUpdateRequest,
    ProjectSummaryOut,
    ProjectUpdateRequest,
)
from app.services import project_service

router = APIRouter(prefix="/api/projects", tags=["projects"])


@router.get("", response_model=list[ProjectSummaryOut])
async def list_projects(
    current_user: dict[str, Any] = Depends(project_service.get_current_user),
) -> list[ProjectSummaryOut]:
    """Lista projetos acessíveis ao usuário atual."""
    return project_service.list_projects(current_user)


@router.post("", response_model=ProjectSummaryOut, status_code=201)
async def create_project(
    payload: ProjectCreateRequest,
    current_user: dict[str, Any] = Depends(project_service.get_current_user),
) -> ProjectSummaryOut:
    """Cria um novo projeto."""
    return project_service.create_project(payload, current_user)


@router.get("/shared/{share_token}", response_model=ProjectDetailOut)
async def get_shared_project(
    share_token: str,
    current_user: dict[str, Any] = Depends(project_service.get_current_user),
) -> ProjectDetailOut:
    """Acessa um projeto por meio do token de link compartilhado."""
    return project_service.get_project_by_share_token(share_token, current_user)


@router.get("/{project_id}", response_model=ProjectDetailOut)
async def get_project(
    project_id: str,
    current_user: dict[str, Any] = Depends(project_service.get_current_user),
) -> ProjectDetailOut:
    """Retorna os detalhes, conversas, documentos e artefatos de um projeto."""
    return project_service.get_project_detail(project_id, current_user)


@router.patch("/{project_id}", response_model=ProjectSummaryOut)
async def update_project(
    project_id: str,
    payload: ProjectUpdateRequest,
    current_user: dict[str, Any] = Depends(project_service.get_current_user),
) -> ProjectSummaryOut:
    """Atualiza metadados, instruções ou visibilidade do projeto."""
    return project_service.update_project(project_id, payload, current_user)


@router.delete("/{project_id}")
async def delete_project(
    project_id: str,
    current_user: dict[str, Any] = Depends(project_service.get_current_user),
) -> dict[str, bool | str]:
    """Exclui um projeto (apenas proprietário)."""
    deleted = project_service.delete_project(project_id, current_user)
    return {"deleted": deleted, "id": project_id}


@router.post("/{project_id}/shares", response_model=ProjectShareOut, status_code=201)
async def share_project(
    project_id: str,
    payload: ProjectShareCreateRequest,
    current_user: dict[str, Any] = Depends(project_service.get_current_user),
) -> ProjectShareOut:
    """Compartilha o projeto com um usuário existente ou por e-mail."""
    return project_service.share_project(project_id, payload, current_user)


@router.patch("/{project_id}/shares/{user_id}", response_model=ProjectShareOut)
async def update_project_share(
    project_id: str,
    user_id: str,
    payload: ProjectShareUpdateRequest,
    current_user: dict[str, Any] = Depends(project_service.get_current_user),
) -> ProjectShareOut:
    """Altera o papel (editor/viewer) de um compartilhamento existente."""
    return project_service.update_project_share(project_id, user_id, payload, current_user)


@router.delete("/{project_id}/shares/{user_id}")
async def revoke_project_share(
    project_id: str,
    user_id: str,
    current_user: dict[str, Any] = Depends(project_service.get_current_user),
) -> dict[str, bool | str]:
    """Revoga o acesso de um usuário ao projeto."""
    deleted = project_service.revoke_project_share(project_id, user_id, current_user)
    return {"deleted": deleted, "user_id": user_id}


@router.post("/{project_id}/share-link/regenerate", response_model=ProjectSummaryOut)
async def regenerate_share_link(
    project_id: str,
    current_user: dict[str, Any] = Depends(project_service.get_current_user),
) -> ProjectSummaryOut:
    """Regenera o token do link compartilhado do projeto."""
    return project_service.regenerate_share_link(project_id, current_user)
