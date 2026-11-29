"""Organizações da aplicação: cada usuário cria as suas e convida pessoas.

Não confundir com a organização da conta Claude (plugins/skills/MCPs sincronizados
do claude.ai), que vem da conta Claude de cada pessoa. Aqui a organização define
quem vê os projetos marcados como "organização" e os MCPs de escopo organização.

Papéis são por organização (``organization_members.role``):
- ``admin``: edita a organização, convida, remove e muda o papel dos membros e
  gerencia os MCPs da organização;
- ``member``: vê e usa o que é compartilhado com a organização.
"""

from __future__ import annotations

import uuid
from typing import Any

from fastapi import Depends, HTTPException

from app import config, database
from app.schemas import (
    OrganizationCreateRequest,
    OrganizationDetailOut,
    OrganizationSummaryOut,
    OrganizationUpdateRequest,
    OrgUserCreateRequest,
    OrgUserOut,
)
from app.services import project_service


async def require_org_admin(
    current_user: dict[str, Any] = Depends(project_service.get_current_user),
) -> dict[str, Any]:
    """Exige que o usuário seja admin da organização ativa."""
    if not current_user.get("active_org_id"):
        raise HTTPException(status_code=400, detail="Você não está em nenhuma organização.")
    if current_user.get("org_role") != "admin":
        raise HTTPException(
            status_code=403,
            detail="Apenas administradores da organização podem fazer isso.",
        )
    return current_user


def is_org_admin(current_user: dict[str, Any]) -> bool:
    return bool(current_user.get("active_org_id")) and current_user.get("org_role") == "admin"


def _members(org_id: str) -> list[dict[str, Any]]:
    """Membros listados; o usuário-semente fica de fora quando o login é obrigatório."""
    members = database.list_org_members(org_id)
    if config.is_auth_required():
        members = [m for m in members if not m.get("is_default")]
    return members


def _count_admins(org_id: str, exclude_id: str | None = None) -> int:
    return sum(
        1 for m in _members(org_id) if m.get("role") == "admin" and m["id"] != exclude_id
    )


def get_detail(current_user: dict[str, Any]) -> OrganizationDetailOut:
    """Org ativa, seus membros e todas as orgs de que o usuário participa."""
    org_id = current_user.get("active_org_id")
    me = project_service._to_org_user_out(current_user)
    organizations = [
        OrganizationSummaryOut(
            id=o["id"],
            name=o["name"],
            domain=o["domain"],
            role="admin" if o.get("role") == "admin" else "member",
            member_count=o.get("member_count", 0),
            is_active=o["id"] == org_id,
        )
        for o in database.list_user_organizations(current_user["id"])
    ]
    org = database.get_organization(org_id) if org_id else None
    if not org:
        return OrganizationDetailOut(current_user=me, organizations=organizations)
    role = current_user.get("org_role")
    return OrganizationDetailOut(
        id=org["id"],
        name=org["name"],
        domain=org["domain"],
        updated_at=org["updated_at"],
        role="admin" if role == "admin" else "member",
        current_user=me.model_copy(update={"role": "admin" if role == "admin" else "member"}),
        users=[project_service._to_org_user_out(m) for m in _members(org["id"])],
        organizations=organizations,
    )


def _reload(user_id: str) -> dict[str, Any]:
    user = database.get_org_user(user_id)
    assert user is not None
    org_id, role = database.resolve_active_org(user)
    config.CURRENT_ORG_ID.set(org_id)
    config.CURRENT_ORG_ROLE.set(role)
    return {**user, "active_org_id": org_id, "org_role": role}


def create_organization(
    payload: OrganizationCreateRequest, current_user: dict[str, Any]
) -> OrganizationDetailOut:
    """Cria uma organização; quem cria vira admin e ela passa a ser a ativa."""
    name = payload.name.strip()
    if not name:
        raise HTTPException(status_code=400, detail="O nome da organização não pode ficar vazio.")
    database.create_organization(
        org_id=uuid.uuid4().hex,
        name=name,
        domain=payload.domain.strip().lower(),
        created_by=current_user["id"],
    )
    return get_detail(_reload(current_user["id"]))


def activate_organization(org_id: str, current_user: dict[str, Any]) -> OrganizationDetailOut:
    """Troca a organização ativa (só entre as que a pessoa participa)."""
    if not database.get_org_membership(org_id, current_user["id"]):
        raise HTTPException(status_code=404, detail="Organização não encontrada.")
    database.set_active_org(current_user["id"], org_id)
    return get_detail(_reload(current_user["id"]))


def update_organization(
    payload: OrganizationUpdateRequest, current_user: dict[str, Any]
) -> OrganizationDetailOut:
    """Atualiza nome e/ou domínio da organização ativa."""
    name = payload.name.strip() if payload.name is not None else None
    if name is not None and not name:
        raise HTTPException(status_code=400, detail="O nome da organização não pode ficar vazio.")
    domain = payload.domain.strip().lower() if payload.domain is not None else None
    database.update_organization(current_user["active_org_id"], name=name, domain=domain)
    return get_detail(current_user)


def leave_organization(current_user: dict[str, Any]) -> OrganizationDetailOut:
    """Sai da organização ativa (o último admin não pode sair)."""
    org_id = current_user.get("active_org_id")
    if not org_id:
        raise HTTPException(status_code=400, detail="Você não está em nenhuma organização.")
    if current_user.get("org_role") == "admin" and _count_admins(org_id, exclude_id=current_user["id"]) == 0:
        raise HTTPException(
            status_code=400,
            detail="Você é o único administrador. Promova outra pessoa antes de sair.",
        )
    database.remove_org_member(org_id, current_user["id"])
    return get_detail(_reload(current_user["id"]))


def invite_member(payload: OrgUserCreateRequest, current_user: dict[str, Any]) -> OrgUserOut:
    """Convida pelo e-mail: entra na organização ao fazer login com o mesmo e-mail.

    Se a pessoa já tem conta (já entrou ou foi convidada por outra org), só ganha
    a participação nesta; senão, fica cadastrada como convidada.
    """
    org_id = current_user["active_org_id"]
    email = payload.email.strip().lower()
    if "@" not in email:
        raise HTTPException(status_code=400, detail="Informe um e-mail válido.")
    user = database.get_org_user_by_email(email)
    if user and database.get_org_membership(org_id, user["id"]):
        raise HTTPException(
            status_code=409,
            detail=f"'{email}' já faz parte desta organização.",
        )
    if not user:
        user = database.create_org_user(
            user_id=uuid.uuid4().hex,
            name=payload.name.strip() or email.split("@")[0],
            email=email,
            role="member",
            avatar_color=project_service._pick_avatar_color(email),
            is_default=False,
        )
    database.add_org_member(org_id, user["id"], role=payload.role, invited_by=current_user["id"])
    return project_service._to_org_user_out({**user, "role": payload.role})


def _require_member(org_id: str, user_id: str) -> dict[str, Any]:
    membership = database.get_org_membership(org_id, user_id)
    user = database.get_org_user(user_id)
    if not membership or not user:
        raise HTTPException(status_code=404, detail="Membro não encontrado nesta organização.")
    return {**user, "role": membership["role"]}


def update_member_role(user_id: str, role: str, current_user: dict[str, Any]) -> OrgUserOut:
    """Altera o papel de um membro, sem deixar a organização sem admin."""
    org_id = current_user["active_org_id"]
    member = _require_member(org_id, user_id)
    if member["role"] == "admin" and role != "admin" and _count_admins(org_id, exclude_id=user_id) == 0:
        raise HTTPException(
            status_code=400,
            detail="A organização precisa de pelo menos um administrador.",
        )
    database.update_org_member_role(org_id, user_id, role)
    return project_service._to_org_user_out({**member, "role": role})


def remove_member(user_id: str, current_user: dict[str, Any]) -> bool:
    """Tira um membro da organização ativa (a conta dele continua existindo)."""
    org_id = current_user["active_org_id"]
    if user_id == current_user["id"]:
        raise HTTPException(
            status_code=400,
            detail="Para sair da organização, use a opção Sair.",
        )
    member = _require_member(org_id, user_id)
    if member["role"] == "admin" and _count_admins(org_id, exclude_id=user_id) == 0:
        raise HTTPException(
            status_code=400,
            detail="A organização precisa de pelo menos um administrador.",
        )
    return database.remove_org_member(org_id, user_id)
