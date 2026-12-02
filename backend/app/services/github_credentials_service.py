"""Token do GitHub de cada usuário para o versionamento das missões (hooks dos plugins de missão).

Os plugins ``produto-``, ``design-`` e ``dev-missao-entre-redes`` versionam os artefatos de cada
missão em ``config.MISSOES_REPO``. Cada pessoa salva aqui o próprio token: as sessões dela recebem
``MISSOES_GITHUB_TOKEN`` (e ``MISSOES_GIT_NAME``/``MISSOES_GIT_EMAIL``, o autor dos commits) por
``config.build_sanitized_subprocess_env``. Sem token pessoal, vale o ``MISSOES_GITHUB_TOKEN`` da org,
se o servidor tiver um.
"""

from __future__ import annotations

import os
from datetime import datetime, timezone
from typing import Any

import httpx
from fastapi import HTTPException

from app import config
from app.schemas import GithubCredentialsStatus

GITHUB_API = "https://api.github.com"
_TIMEOUT = httpx.Timeout(15.0)


def _headers(token: str) -> dict[str, str]:
    return {
        "Authorization": f"Bearer {token}",
        "Accept": "application/vnd.github+json",
        "X-GitHub-Api-Version": "2022-11-28",
        "User-Agent": "unooria-gpt",
    }


async def _validate(token: str) -> dict[str, Any]:
    """Confere o token no GitHub e devolve ``{login, name, email, can_push}``; HTTP 400 se não serve."""
    repo = config.MISSOES_REPO
    async with httpx.AsyncClient(base_url=GITHUB_API, timeout=_TIMEOUT, headers=_headers(token)) as client:
        try:
            r_user = await client.get("/user")
        except httpx.HTTPError as exc:
            raise HTTPException(status_code=502, detail=f"Não deu para falar com o GitHub: {exc}") from exc
        if r_user.status_code == 401:
            raise HTTPException(status_code=400, detail="O GitHub recusou o token (inválido ou expirado).")
        if r_user.status_code != 200:
            raise HTTPException(status_code=502, detail=f"O GitHub respondeu {r_user.status_code} ao conferir o token.")
        user = r_user.json()

        r_repo = await client.get(f"/repos/{repo}")
        if r_repo.status_code in (403, 404):
            sso = r_repo.headers.get("X-GitHub-SSO", "")
            dica = (
                " A organização usa SSO: autorize o token para ela em github.com/settings/tokens."
                if sso
                else " Confira se o token dá acesso ao repositório (no token fine-grained: dono "
                f"«{repo.split('/')[0]}», o repositório e Contents: Read and write)."
            )
            raise HTTPException(status_code=400, detail=f"O token não enxerga {repo}.{dica}")
        if r_repo.status_code != 200:
            raise HTTPException(status_code=502, detail=f"O GitHub respondeu {r_repo.status_code} ao ler {repo}.")
        can_push = bool((r_repo.json().get("permissions") or {}).get("push"))
        if not can_push:
            raise HTTPException(
                status_code=400,
                detail=f"O token lê {repo}, mas não pode gravar (push). Peça acesso de escrita ou use um token com Contents: Read and write.",
            )

        email = user.get("email") or ""
        if not email:
            try:
                r_emails = await client.get("/user/emails")
                if r_emails.status_code == 200:
                    primary = [e for e in r_emails.json() if e.get("primary") and e.get("verified")]
                    email = primary[0]["email"] if primary else ""
            except httpx.HTTPError:
                email = ""
        if not email:
            email = f"{user.get('id')}+{user.get('login')}@users.noreply.github.com"

    return {
        "login": user.get("login") or "",
        "name": user.get("name") or user.get("login") or "",
        "email": email,
        "can_push": can_push,
    }


def get_status() -> GithubCredentialsStatus:
    """Situação do token do GitHub do usuário atual (sem devolver o token)."""
    saved = config.load_github_credentials()
    if saved:
        return GithubCredentialsStatus(
            configured=True,
            source="usuario",
            repo=config.MISSOES_REPO,
            login=saved.get("login"),
            name=saved.get("name"),
            email=saved.get("email"),
            can_push=bool(saved.get("can_push")),
            saved_at=saved.get("saved_at"),
        )
    org = bool(os.environ.get("MISSOES_GITHUB_TOKEN", "").strip())
    return GithubCredentialsStatus(
        configured=org,
        source="organizacao" if org else "nenhum",
        repo=config.MISSOES_REPO,
    )


async def save_token(raw_token: str) -> GithubCredentialsStatus:
    """Valida no GitHub e salva o token do usuário atual."""
    token = (raw_token or "").strip()
    if not token:
        raise HTTPException(status_code=400, detail="Cole o token do GitHub.")
    if any(ch.isspace() for ch in token):
        raise HTTPException(status_code=400, detail="O token não pode ter espaços ou quebras de linha.")
    info = await _validate(token)
    config.save_github_credentials(
        {
            "token": token,
            **info,
            "saved_at": datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
        }
    )
    return get_status()


def delete_token() -> GithubCredentialsStatus:
    """Remove o token do GitHub do usuário atual."""
    config.save_github_credentials(None)
    return get_status()
