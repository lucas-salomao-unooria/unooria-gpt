"""Serviço de autenticação JWT (HS256) e estado assinado para Google OAuth 2.0."""

from __future__ import annotations

from datetime import datetime, timedelta, timezone
from typing import Any

import jwt
from fastapi import HTTPException, Query, Request

from app import config, database

COOKIE_NAME = "unooria_token"
ALGORITHM = "HS256"


def create_access_token(user: dict[str, Any]) -> str:
    """Gera um token JWT HS256 assinado para o usuário autenticado."""
    now = datetime.now(timezone.utc)
    expire_minutes = config.get_jwt_expire_minutes()
    payload = {
        "sub": user["id"],
        "email": user["email"],
        "name": user["name"],
        "role": user.get("role", "member"),
        "picture": user.get("picture_url", ""),
        "iat": int(now.timestamp()),
        "exp": int((now + timedelta(minutes=expire_minutes)).timestamp()),
    }
    return jwt.encode(payload, config.get_jwt_secret(), algorithm=ALGORITHM)


def decode_access_token(token: str) -> dict[str, Any]:
    """Valida e decodifica um token JWT HS256, levantando HTTP 401 em caso de falha."""
    try:
        payload = jwt.decode(
            token,
            config.get_jwt_secret(),
            algorithms=[ALGORITHM],
            options={"require": ["sub", "exp"]},
        )
        if not isinstance(payload, dict):
            raise HTTPException(status_code=401, detail="Token JWT inválido.")
        return payload
    except jwt.ExpiredSignatureError as exc:
        raise HTTPException(status_code=401, detail="Token JWT expirado.") from exc
    except jwt.InvalidTokenError as exc:
        raise HTTPException(status_code=401, detail="Token JWT inválido.") from exc


def create_oauth_state(next_path: str = "/") -> str:
    """Gera um token JWT curto (10 min) para proteção CSRF do fluxo Google OAuth."""
    clean_next = (next_path or "/").strip()
    if not clean_next.startswith("/") or clean_next.startswith("//"):
        clean_next = "/"
    now = datetime.now(timezone.utc)
    payload = {
        "purpose": "google_oauth_state",
        "next": clean_next,
        "iat": int(now.timestamp()),
        "exp": int((now + timedelta(minutes=10)).timestamp()),
    }
    return jwt.encode(payload, config.get_jwt_secret(), algorithm=ALGORITHM)


def verify_oauth_state(state: str) -> dict[str, Any]:
    """Valida o parâmetro ``state`` retornado pelo Google OAuth 2.0."""
    try:
        payload = jwt.decode(
            state,
            config.get_jwt_secret(),
            algorithms=[ALGORITHM],
            options={"require": ["purpose", "exp"]},
        )
    except jwt.InvalidTokenError as exc:
        raise HTTPException(status_code=401, detail="State OAuth inválido ou expirado.") from exc

    if not isinstance(payload, dict) or payload.get("purpose") != "google_oauth_state":
        raise HTTPException(status_code=401, detail="State OAuth inválido.")
    return payload


def extract_token_from_request(
    request: Request,
    token_query: str | None = None,
) -> str | None:
    """Extrai o JWT do header ``Authorization: Bearer``, do cookie ``unooria_token`` ou de ``?token=``."""
    auth_header = (request.headers.get("Authorization") or "").strip()
    if auth_header.lower().startswith("bearer "):
        bearer = auth_header[7:].strip()
        if bearer:
            return bearer

    cookie_token = request.cookies.get(COOKIE_NAME)
    if cookie_token and cookie_token.strip():
        return cookie_token.strip()

    if token_query and token_query.strip():
        return token_query.strip()

    return None


async def require_authenticated_user(
    request: Request,
    token: str | None = Query(default=None),
) -> dict[str, Any]:
    """Dependência FastAPI que exige JWT válido (ou retorna usuário padrão se ``AUTH_REQUIRED=false``)."""
    raw_token = extract_token_from_request(request, token)
    if not raw_token:
        if not config.is_auth_required():
            default_user = database.get_default_org_user()
            config.CURRENT_USER_ID.set(str(default_user.get("id") or "") or None)
            return _with_active_org(default_user)
        raise HTTPException(status_code=401, detail="Autenticação obrigatória via JWT.")

    payload = decode_access_token(raw_token)
    sub = payload.get("sub")
    if not sub or not isinstance(sub, str):
        raise HTTPException(status_code=401, detail="Token JWT sem identificador de usuário.")

    user = database.get_org_user(sub)
    if not user:
        raise HTTPException(status_code=401, detail="Usuário do token não encontrado.")
    # Credencial do Claude por usuário (config.CURRENT_USER_ID): os subprocessos do
    # CLI desta requisição rodam com a conta Claude de quem a fez.
    config.CURRENT_USER_ID.set(str(user.get("id") or sub))
    return _with_active_org(user)


def _with_active_org(user: dict[str, Any]) -> dict[str, Any]:
    """Anota no usuário a org ativa e o papel nela, e grava ``config.CURRENT_ORG_ID``."""
    org_id, org_role = database.resolve_active_org(user)
    config.CURRENT_ORG_ID.set(org_id)
    config.CURRENT_ORG_ROLE.set(org_role)
    return {**user, "active_org_id": org_id, "org_role": org_role}
