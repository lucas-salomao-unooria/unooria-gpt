"""Rotas de autenticação de usuários via Google OAuth 2.0 e emissão de JWT."""

from __future__ import annotations

from typing import Any
from urllib.parse import urlencode

import httpx
from fastapi import APIRouter, Depends, HTTPException, Query
from fastapi.responses import JSONResponse, RedirectResponse

from app import config, database
from app.schemas import GoogleAuthConfigResponse, OrgUserOut
from app.services import jwt_auth_service, project_service

router = APIRouter(prefix="/api/auth", tags=["user-auth"])

GOOGLE_AUTH_URL = "https://accounts.google.com/o/oauth2/v2/auth"
GOOGLE_TOKEN_URL = "https://oauth2.googleapis.com/token"
GOOGLE_USERINFO_URL = "https://openidconnect.googleapis.com/v1/userinfo"


@router.get("/google/config", response_model=GoogleAuthConfigResponse)
async def google_oauth_config() -> GoogleAuthConfigResponse:
    """Retorna a configuração pública do login Google OAuth 2.0."""
    cfg = config.get_google_oauth_config()
    return GoogleAuthConfigResponse(
        auth_required=config.is_auth_required(),
        google_configured=bool(cfg["client_id"] and cfg["client_secret"]),
        allowed_domain=cfg["allowed_domain"],
        callback_url=cfg["redirect_uri"],
        login_url="/api/auth/google/login",
    )


@router.get("/google/login")
async def google_oauth_login(next: str = Query(default="/")) -> RedirectResponse:
    """Inicia o fluxo OAuth 2.0 redirecionando o navegador para a tela de consentimento do Google."""
    cfg = config.get_google_oauth_config()
    if not (cfg["client_id"] and cfg["client_secret"]):
        return RedirectResponse(
            url=f"{cfg['frontend_url']}/login?error=google_not_configured",
            status_code=302,
        )

    state = jwt_auth_service.create_oauth_state(next)
    params: dict[str, str] = {
        "client_id": cfg["client_id"],
        "redirect_uri": cfg["redirect_uri"],
        "response_type": "code",
        "scope": "openid email profile",
        "access_type": "online",
        "prompt": "select_account",
        "state": state,
    }
    if cfg["allowed_domain"]:
        params["hd"] = cfg["allowed_domain"]

    return RedirectResponse(url=f"{GOOGLE_AUTH_URL}?{urlencode(params)}", status_code=302)


@router.get("/google/callback")
async def google_oauth_callback(
    code: str | None = Query(default=None),
    state: str | None = Query(default=None),
    error: str | None = Query(default=None),
) -> RedirectResponse:
    """Processa o callback do Google OAuth, cria/atualiza o usuário, emite JWT e redireciona para o frontend."""
    cfg = config.get_google_oauth_config()
    frontend_url = cfg["frontend_url"]

    if error or not code or not state:
        return RedirectResponse(url=f"{frontend_url}/login?error=oauth_denied", status_code=302)

    try:
        jwt_auth_service.verify_oauth_state(state)
    except HTTPException:
        return RedirectResponse(url=f"{frontend_url}/login?error=invalid_state", status_code=302)

    if not (cfg["client_id"] and cfg["client_secret"]):
        return RedirectResponse(
            url=f"{frontend_url}/login?error=google_not_configured",
            status_code=302,
        )

    try:
        async with httpx.AsyncClient(timeout=15.0) as client:
            token_resp = await client.post(
                GOOGLE_TOKEN_URL,
                data={
                    "code": code,
                    "client_id": cfg["client_id"],
                    "client_secret": cfg["client_secret"],
                    "redirect_uri": cfg["redirect_uri"],
                    "grant_type": "authorization_code",
                },
            )
            if token_resp.status_code != 200:
                return RedirectResponse(
                    url=f"{frontend_url}/login?error=token_exchange_failed",
                    status_code=302,
                )
            token_data = token_resp.json()
            google_access_token = token_data.get("access_token")
            if not google_access_token:
                return RedirectResponse(
                    url=f"{frontend_url}/login?error=token_exchange_failed",
                    status_code=302,
                )

            userinfo_resp = await client.get(
                GOOGLE_USERINFO_URL,
                headers={"Authorization": f"Bearer {google_access_token}"},
            )
            if userinfo_resp.status_code != 200:
                return RedirectResponse(
                    url=f"{frontend_url}/login?error=userinfo_failed",
                    status_code=302,
                )
            userinfo = userinfo_resp.json()
    except httpx.HTTPError:
        return RedirectResponse(url=f"{frontend_url}/login?error=oauth_network_error", status_code=302)

    google_sub = str(userinfo.get("sub") or "").strip()
    email = str(userinfo.get("email") or "").strip().lower()
    email_verified = bool(userinfo.get("email_verified"))
    if not google_sub or not email or not email_verified:
        return RedirectResponse(
            url=f"{frontend_url}/login?error=email_not_verified",
            status_code=302,
        )

    allowed_domain = cfg["allowed_domain"]
    hd = str(userinfo.get("hd") or "").strip().lower()
    if allowed_domain:
        if not (email.endswith("@" + allowed_domain) or hd == allowed_domain):
            return RedirectResponse(
                url=f"{frontend_url}/login?error=domain_not_allowed",
                status_code=302,
            )

    user = database.upsert_google_user(
        google_sub=google_sub,
        email=email,
        name=str(userinfo.get("name") or email.split("@")[0]),
        picture_url=str(userinfo.get("picture") or ""),
        hd=hd or None,
    )
    access_token = jwt_auth_service.create_access_token(user)

    response = RedirectResponse(
        url=f"{frontend_url}/auth/callback#token={access_token}",
        status_code=302,
    )
    response.set_cookie(
        key=jwt_auth_service.COOKIE_NAME,
        value=access_token,
        httponly=True,
        samesite="lax",
        path="/",
        max_age=config.get_jwt_expire_minutes() * 60,
    )
    return response


@router.get("/me", response_model=OrgUserOut)
async def get_me(
    current_user: dict[str, Any] = Depends(jwt_auth_service.require_authenticated_user),
) -> OrgUserOut:
    """Retorna os dados do usuário autenticado; ``role`` é o papel na org ativa."""
    return project_service._to_org_user_out(
        {**current_user, "role": current_user.get("org_role") or "member"}
    )


@router.post("/user/logout")
async def user_logout() -> JSONResponse:
    """Remove o cookie de sessão JWT do navegador."""
    response = JSONResponse(content={"ok": True})
    response.delete_cookie(key=jwt_auth_service.COOKIE_NAME, path="/")
    return response
