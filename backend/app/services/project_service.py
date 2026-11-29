"""Serviço de gerenciamento de organização, usuários e projetos compartilhados com RBAC."""

from __future__ import annotations

import re
import secrets
import uuid
from typing import Any, Literal

from fastapi import Depends, HTTPException

from app import config, database
from app.schemas import (
    ConversationOut,
    DocumentMetadata,
    OrganizationDetailOut,
    OrganizationUpdateRequest,
    OrgUserCreateRequest,
    OrgUserOut,
    ProjectCreateRequest,
    ProjectDetailOut,
    ProjectShareCreateRequest,
    ProjectShareOut,
    ProjectShareUpdateRequest,
    ProjectSummaryOut,
    ProjectUpdateRequest,
)
from app.services import artifact_service, jwt_auth_service

ProjectRole = Literal["owner", "editor", "viewer"]

AVATAR_PALETTE = [
    "#1B6EF3",
    "#0F9D58",
    "#E67C00",
    "#8E24AA",
    "#D93025",
    "#00838F",
]


def _pick_avatar_color(seed: str) -> str:
    idx = sum(ord(ch) for ch in seed) % len(AVATAR_PALETTE)
    return AVATAR_PALETTE[idx]


def resolve_user(user_id: str | None) -> dict[str, Any]:
    """Resolve o usuário pelo ID informado ou faz fallback para o usuário padrão (``is_default=1``)."""
    if user_id and user_id.strip():
        found = database.get_org_user(user_id.strip())
        if found:
            return found
    return database.get_default_org_user()


async def get_current_user(
    auth_user: dict[str, Any] = Depends(jwt_auth_service.require_authenticated_user),
) -> dict[str, Any]:
    """Dependência FastAPI que devolve o usuário autenticado pelo JWT.

    Não existe troca de perfil: cada pessoa age sempre como ela mesma, com os
    próprios dados e a própria conta Claude.
    """
    return auth_user


async def require_org_admin(
    current_user: dict[str, Any] = Depends(get_current_user),
) -> dict[str, Any]:
    """Exige que o usuário autenticado seja admin da organização."""
    if current_user.get("role") != "admin":
        raise HTTPException(
            status_code=403,
            detail="Apenas administradores da organização podem fazer isso.",
        )
    return current_user


def _claude_connected(user_id: str) -> bool | None:
    """Indica se o membro já conectou a conta Claude (só no modo multiusuário)."""
    if not config.claude_credentials_per_user():
        return None
    key = re.sub(r"[^A-Za-z0-9_.-]", "_", user_id)
    base = config.CLAUDE_USERS_DIR / key
    return (base / "config" / ".credentials.json").is_file() or (
        base / "subscription_token.json"
    ).is_file()


def _to_org_user_out(user: dict[str, Any]) -> OrgUserOut:
    return OrgUserOut(
        id=user["id"],
        name=user["name"],
        email=user["email"],
        role="admin" if user.get("role") == "admin" else "member",
        avatar_color=user.get("avatar_color") or "#1B6EF3",
        picture_url=user.get("picture_url") or "",
        is_default=bool(user.get("is_default")),
        created_at=user["created_at"],
        status="active" if (user.get("google_sub") or user.get("last_login_at")) else "invited",
        last_login_at=user.get("last_login_at"),
        claude_connected=_claude_connected(user["id"]),
    )


def _visible_org_users() -> list[dict[str, Any]]:
    """Membros listados na organização.

    Com login obrigatório, o usuário-semente "Você (Administrador)" não é uma
    pessoa (ninguém entra com ele), então fica fora da lista.
    """
    users = database.list_org_users()
    if config.is_auth_required():
        users = [u for u in users if not u.get("is_default")]
    return users


def _count_admins(exclude_id: str | None = None) -> int:
    return sum(
        1 for u in _visible_org_users() if u.get("role") == "admin" and u["id"] != exclude_id
    )


def get_organization_detail(current_user: dict[str, Any]) -> OrganizationDetailOut:
    """Retorna os dados da organização, usuário atual e lista de membros."""
    settings = database.get_organization_settings()
    users = [_to_org_user_out(u) for u in _visible_org_users()]
    return OrganizationDetailOut(
        name=settings["name"],
        domain=settings["domain"],
        updated_at=settings["updated_at"],
        current_user=_to_org_user_out(current_user),
        users=users,
    )


def update_organization(
    payload: OrganizationUpdateRequest,
    current_user: dict[str, Any],
) -> OrganizationDetailOut:
    """Atualiza nome e/ou domínio da organização."""
    name = payload.name.strip() if payload.name is not None else None
    if name is not None and not name:
        raise HTTPException(status_code=400, detail="O nome da organização não pode ficar vazio.")
    domain = payload.domain.strip() if payload.domain is not None else None
    database.update_organization_settings(name=name, domain=domain)
    return get_organization_detail(current_user)


def create_org_user(payload: OrgUserCreateRequest) -> OrgUserOut:
    """Adiciona um novo membro à organização."""
    email = payload.email.strip().lower()
    if database.get_org_user_by_email(email):
        raise HTTPException(
            status_code=409,
            detail=f"Já existe um membro cadastrado com o e-mail '{email}'.",
        )
    user = database.create_org_user(
        user_id=uuid.uuid4().hex,
        name=payload.name.strip(),
        email=email,
        role=payload.role,
        avatar_color=_pick_avatar_color(email),
        is_default=False,
    )
    return _to_org_user_out(user)


def delete_org_user(user_id: str, current_user: dict[str, Any]) -> bool:
    """Remove um membro da organização, protegendo o usuário padrão e o último admin."""
    user = database.get_org_user(user_id)
    if not user:
        raise HTTPException(status_code=404, detail="Membro não encontrado.")
    if user.get("is_default"):
        raise HTTPException(
            status_code=400,
            detail="Não é possível remover o usuário administrador padrão da organização.",
        )
    if user_id == current_user.get("id"):
        raise HTTPException(status_code=400, detail="Você não pode remover a si mesmo.")
    if user.get("role") == "admin" and _count_admins(exclude_id=user_id) == 0:
        raise HTTPException(
            status_code=400,
            detail="A organização precisa de pelo menos um administrador.",
        )
    return database.delete_org_user(user_id)


def update_org_user_role(user_id: str, role: str) -> OrgUserOut:
    """Altera o papel (admin/membro) de um membro, sem deixar a org sem admin."""
    user = database.get_org_user(user_id)
    if not user:
        raise HTTPException(status_code=404, detail="Membro não encontrado.")
    if user.get("is_default"):
        raise HTTPException(status_code=400, detail="O usuário padrão não pode ser alterado.")
    if user.get("role") == "admin" and role != "admin" and _count_admins(exclude_id=user_id) == 0:
        raise HTTPException(
            status_code=400,
            detail="A organização precisa de pelo menos um administrador.",
        )
    updated = database.update_org_user_role(user_id, role)
    assert updated is not None
    return _to_org_user_out(updated)


def resolve_project_role(project: dict[str, Any], user_id: str) -> ProjectRole | None:
    """Calcula o papel efetivo do usuário no projeto (``owner``, ``editor``, ``viewer`` ou ``None``)."""
    if project["owner_id"] == user_id:
        return "owner"

    share = database.get_project_share(project["id"], user_id)
    if share:
        return "editor" if share["role"] == "editor" else "viewer"

    if project.get("visibility") == "organization":
        return "editor" if project.get("org_default_role") == "editor" else "viewer"

    return None


def require_project_access(
    project_id: str,
    user_id: str,
    *,
    allowed_roles: tuple[ProjectRole, ...] = ("owner", "editor", "viewer"),
) -> tuple[dict[str, Any], ProjectRole]:
    """Busca o projeto e valida se o usuário possui uma das permissões exigidas."""
    project = database.get_project(project_id)
    if not project:
        raise HTTPException(status_code=404, detail="Projeto não encontrado.")

    role = resolve_project_role(project, user_id)
    if role is None:
        raise HTTPException(
            status_code=403,
            detail="Você não tem permissão para acessar este projeto.",
        )
    if role not in allowed_roles:
        raise HTTPException(
            status_code=403,
            detail="Sua permissão neste projeto não permite esta operação.",
        )
    return project, role


def _build_shares_out(project_id: str) -> list[ProjectShareOut]:
    shares = database.list_project_shares(project_id)
    result: list[ProjectShareOut] = []
    for share in shares:
        user = database.get_org_user(share["user_id"])
        if not user:
            continue
        result.append(
            ProjectShareOut(
                user_id=share["user_id"],
                user=_to_org_user_out(user),
                role="editor" if share["role"] == "editor" else "viewer",
                shared_by=share.get("shared_by"),
                created_at=share["created_at"],
            )
        )
    return result


def _build_project_summary(
    project: dict[str, Any],
    current_user_role: ProjectRole,
) -> ProjectSummaryOut:
    owner_row = database.get_org_user(project["owner_id"]) or database.get_default_org_user()
    counts = database.count_project_resources(project["id"])
    shares = _build_shares_out(project["id"])

    return ProjectSummaryOut(
        id=project["id"],
        name=project["name"],
        description=project.get("description") or "",
        color=project.get("color") or "#1B6EF3",
        instructions=project.get("instructions") or "",
        owner_id=project["owner_id"],
        owner=_to_org_user_out(owner_row),
        visibility="organization" if project.get("visibility") == "organization" else "private",
        org_default_role="editor" if project.get("org_default_role") == "editor" else "viewer",
        share_token=project.get("share_token") or "",
        current_user_role=current_user_role,
        shares=shares,
        conversation_count=counts["conversation_count"],
        document_count=counts["document_count"],
        artifact_count=counts["artifact_count"],
        created_at=project["created_at"],
        updated_at=project["updated_at"],
    )


def _build_project_detail(
    project: dict[str, Any],
    current_user_role: ProjectRole,
) -> ProjectDetailOut:
    summary = _build_project_summary(project, current_user_role)
    conversations = [
        ConversationOut(**c)
        for c in database.list_conversations(project_id=project["id"])
    ]
    documents = [
        DocumentMetadata(**d)
        for d in database.list_documents(project_id=project["id"])
    ]
    artifacts = artifact_service.list_artifacts(project_id=project["id"])
    return ProjectDetailOut(
        **summary.model_dump(),
        conversations=conversations,
        documents=documents,
        artifacts=artifacts,
    )


def list_projects(current_user: dict[str, Any]) -> list[ProjectSummaryOut]:
    """Lista todos os projetos visíveis para o usuário atual."""
    items: list[ProjectSummaryOut] = []
    for project in database.list_projects():
        role = resolve_project_role(project, current_user["id"])
        if role is not None:
            items.append(_build_project_summary(project, role))
    return items


def create_project(
    payload: ProjectCreateRequest,
    current_user: dict[str, Any],
) -> ProjectSummaryOut:
    """Cria um novo projeto pertencente ao usuário atual."""
    project = database.create_project(
        project_id=uuid.uuid4().hex,
        name=payload.name.strip(),
        description=payload.description.strip(),
        color=payload.color.strip() or "#1B6EF3",
        instructions=payload.instructions,
        owner_id=current_user["id"],
        visibility=payload.visibility,
        org_default_role=payload.org_default_role,
        share_token=secrets.token_urlsafe(16),
    )
    return _build_project_summary(project, "owner")


def get_project_detail(project_id: str, current_user: dict[str, Any]) -> ProjectDetailOut:
    """Retorna os detalhes completos de um projeto acessível ao usuário atual."""
    project, role = require_project_access(project_id, current_user["id"])
    return _build_project_detail(project, role)


def get_project_by_share_token(
    share_token: str,
    current_user: dict[str, Any],
) -> ProjectDetailOut:
    """Abre um projeto via link compartilhado (``viewer`` caso privado e sem share prévio)."""
    project = database.get_project_by_share_token(share_token)
    if not project:
        raise HTTPException(status_code=404, detail="Link de projeto compartilhado inválido ou expirado.")

    role = resolve_project_role(project, current_user["id"])
    effective_role: ProjectRole = role if role is not None else "viewer"
    return _build_project_detail(project, effective_role)


def update_project(
    project_id: str,
    payload: ProjectUpdateRequest,
    current_user: dict[str, Any],
) -> ProjectSummaryOut:
    """Atualiza dados e instruções de um projeto (requer ``owner`` ou ``editor``)."""
    _, role = require_project_access(
        project_id,
        current_user["id"],
        allowed_roles=("owner", "editor"),
    )
    updated = database.update_project(
        project_id,
        name=payload.name.strip() if payload.name is not None else None,
        description=payload.description.strip() if payload.description is not None else None,
        color=payload.color.strip() if payload.color is not None else None,
        instructions=payload.instructions,
        visibility=payload.visibility,
        org_default_role=payload.org_default_role,
    )
    assert updated is not None
    return _build_project_summary(updated, role)


def delete_project(project_id: str, current_user: dict[str, Any]) -> bool:
    """Exclui um projeto (requer ``owner``)."""
    require_project_access(
        project_id,
        current_user["id"],
        allowed_roles=("owner",),
    )
    return database.delete_project(project_id)


def share_project(
    project_id: str,
    payload: ProjectShareCreateRequest,
    current_user: dict[str, Any],
) -> ProjectShareOut:
    """Compartilha o projeto com um usuário existente ou cria o membro automaticamente por e-mail."""
    project, _ = require_project_access(
        project_id,
        current_user["id"],
        allowed_roles=("owner", "editor"),
    )

    target_user: dict[str, Any] | None = None
    if payload.user_id:
        target_user = database.get_org_user(payload.user_id)
        if not target_user:
            raise HTTPException(status_code=404, detail="Usuário informado não encontrado.")
    elif payload.email:
        clean_email = payload.email.strip().lower()
        target_user = database.get_org_user_by_email(clean_email)
        if not target_user:
            inferred_name = (payload.name or "").strip() or clean_email.split("@")[0]
            target_user = database.create_org_user(
                user_id=uuid.uuid4().hex,
                name=inferred_name,
                email=clean_email,
                role="member",
                avatar_color=_pick_avatar_color(clean_email),
                is_default=False,
            )
    else:
        raise HTTPException(
            status_code=400,
            detail="Informe 'user_id' ou 'email' para compartilhar o projeto.",
        )

    if target_user["id"] == project["owner_id"]:
        raise HTTPException(
            status_code=400,
            detail="O proprietário do projeto já possui acesso total.",
        )

    share = database.upsert_project_share(
        project_id=project_id,
        user_id=target_user["id"],
        role=payload.role,
        shared_by=current_user["id"],
    )
    return ProjectShareOut(
        user_id=share["user_id"],
        user=_to_org_user_out(target_user),
        role="editor" if share["role"] == "editor" else "viewer",
        shared_by=share.get("shared_by"),
        created_at=share["created_at"],
    )


def update_project_share(
    project_id: str,
    user_id: str,
    payload: ProjectShareUpdateRequest,
    current_user: dict[str, Any],
) -> ProjectShareOut:
    """Atualiza o nível de permissão de um usuário compartilhado."""
    require_project_access(
        project_id,
        current_user["id"],
        allowed_roles=("owner", "editor"),
    )
    existing = database.get_project_share(project_id, user_id)
    if not existing:
        raise HTTPException(status_code=404, detail="Compartilhamento não encontrado.")
    target_user = database.get_org_user(user_id)
    if not target_user:
        raise HTTPException(status_code=404, detail="Usuário não encontrado.")

    share = database.upsert_project_share(
        project_id=project_id,
        user_id=user_id,
        role=payload.role,
        shared_by=current_user["id"],
    )
    return ProjectShareOut(
        user_id=share["user_id"],
        user=_to_org_user_out(target_user),
        role="editor" if share["role"] == "editor" else "viewer",
        shared_by=share.get("shared_by"),
        created_at=share["created_at"],
    )


def revoke_project_share(
    project_id: str,
    user_id: str,
    current_user: dict[str, Any],
) -> bool:
    """Remove o compartilhamento de um usuário no projeto."""
    require_project_access(
        project_id,
        current_user["id"],
        allowed_roles=("owner", "editor"),
    )
    deleted = database.delete_project_share(project_id, user_id)
    if not deleted:
        raise HTTPException(status_code=404, detail="Compartilhamento não encontrado.")
    return True


def regenerate_share_link(
    project_id: str,
    current_user: dict[str, Any],
) -> ProjectSummaryOut:
    """Regenera o ``share_token`` do projeto."""
    _, role = require_project_access(
        project_id,
        current_user["id"],
        allowed_roles=("owner", "editor"),
    )
    updated = database.update_project(
        project_id,
        share_token=secrets.token_urlsafe(16),
    )
    assert updated is not None
    return _build_project_summary(updated, role)
