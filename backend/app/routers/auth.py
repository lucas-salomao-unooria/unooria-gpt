"""Rotas de autenticação por assinatura do Claude Code."""

from __future__ import annotations

from fastapi import APIRouter, Body

from app.schemas import (
    AuthLoginCodeRequest,
    AuthLoginRequest,
    AuthLoginResponse,
    AuthLogoutResponse,
    AuthModelsResponse,
    AuthStatusResponse,
    AuthTokenRequest,
    GithubCredentialsRequest,
    GithubCredentialsStatus,
    SlashCommandOut,
)
from app.services import auth_service, github_credentials_service

router = APIRouter(prefix="/api/auth", tags=["auth"])


@router.get("/status", response_model=AuthStatusResponse)
async def auth_status() -> AuthStatusResponse:
    """Retorna o status atual da assinatura Claude e disponibilidade do CLI."""
    return await auth_service.get_auth_status()


@router.get("/models", response_model=AuthModelsResponse)
async def auth_models(refresh: bool = False) -> AuthModelsResponse:
    """Lista os modelos disponíveis na assinatura Claude do usuário."""
    return await auth_service.get_available_models(force_refresh=refresh)


@router.get("/commands", response_model=list[SlashCommandOut])
async def auth_commands(refresh: bool = False) -> list[SlashCommandOut]:
    """Lista os comandos ``/`` (Claude Code, plugins e skills) da conta Claude do usuário."""
    return await auth_service.get_slash_commands(force_refresh=refresh)


@router.post("/login", response_model=AuthLoginResponse)
async def auth_login(payload: AuthLoginRequest | None = Body(default=None)) -> AuthLoginResponse:
    """Inicia o fluxo de login por assinatura via ``claude auth login --claudeai``."""
    email = payload.email if payload else None
    return await auth_service.start_subscription_login(email=email)


@router.post("/login/code", response_model=AuthStatusResponse)
async def auth_login_code(payload: AuthLoginCodeRequest) -> AuthStatusResponse:
    """Conclui o login por assinatura entregando ao CLI o código de autorização do Claude."""
    return await auth_service.submit_subscription_login_code(payload.code)


@router.post("/setup-token", response_model=AuthLoginResponse)
async def auth_setup_token() -> AuthLoginResponse:
    """Abre um console interativo para gerar token OAuth de longa duração via ``claude setup-token``."""
    return await auth_service.start_setup_token()


@router.post("/token", response_model=AuthStatusResponse)
async def auth_save_token(payload: AuthTokenRequest) -> AuthStatusResponse:
    """Salva o token OAuth de assinatura gerado via ``claude setup-token``."""
    return await auth_service.save_subscription_oauth_token(payload.oauth_token)


@router.post("/logout", response_model=AuthLogoutResponse)
async def auth_logout() -> AuthLogoutResponse:
    """Encerra a sessão de assinatura no Claude CLI e limpa token salvo."""
    return await auth_service.logout_subscription()


@router.get("/github", response_model=GithubCredentialsStatus)
async def github_status() -> GithubCredentialsStatus:
    """Situação do token do GitHub (versionamento das missões) do usuário atual."""
    return github_credentials_service.get_status()


@router.put("/github", response_model=GithubCredentialsStatus)
async def github_save(payload: GithubCredentialsRequest) -> GithubCredentialsStatus:
    """Valida no GitHub e salva o token do usuário atual para versionar as missões."""
    return await github_credentials_service.save_token(payload.token)


@router.delete("/github", response_model=GithubCredentialsStatus)
async def github_delete() -> GithubCredentialsStatus:
    """Remove o token do GitHub do usuário atual."""
    return github_credentials_service.delete_token()
