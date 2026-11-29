"""Aplicação principal FastAPI do backend do Gerador de Missões."""

from __future__ import annotations

from contextlib import asynccontextmanager
from typing import AsyncIterator

from fastapi import Depends, FastAPI
from fastapi.middleware.cors import CORSMiddleware

from app import config, database
from app.routers import (
    artifacts,
    audio,
    auth,
    conversations,
    design,
    documents,
    mcp,
    organization,
    projects,
    registry,
    user_auth,
)
from app.schemas import HealthResponse
from app.services import artifact_service, jwt_auth_service, registry_service


@asynccontextmanager
async def lifespan(_: FastAPI) -> AsyncIterator[None]:
    """Inicializa ambiente sanitizado, banco de dados, seeds iniciais, skills e backfill de artefatos."""
    config.sanitize_claude_env()
    config.ensure_directories()
    database.init_db()
    registry_service.seed_defaults()
    registry_service.sync_active_skills()
    artifact_service.backfill_artifacts_from_workspace()
    yield
    database.close_pools()


app = FastAPI(
    title="Gerador de Missões - Backend",
    version="0.1.0",
    lifespan=lifespan,
)

app.add_middleware(
    CORSMiddleware,
    allow_origins=config.get_cors_origins(),
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)


@app.get("/api/health", response_model=HealthResponse, tags=["health"])
async def health() -> HealthResponse:
    """Verifica a saúde do backend e o SDK configurado."""
    return HealthResponse(status="ok", sdk="claude-agent-sdk")


_auth_deps = [Depends(jwt_auth_service.require_authenticated_user)]

app.include_router(user_auth.router)
app.include_router(auth.router, dependencies=_auth_deps)
app.include_router(audio.router, dependencies=_auth_deps)
app.include_router(documents.router, dependencies=_auth_deps)
app.include_router(conversations.router, dependencies=_auth_deps)
app.include_router(registry.router, dependencies=_auth_deps)
app.include_router(artifacts.router, dependencies=_auth_deps)
app.include_router(projects.router, dependencies=_auth_deps)
app.include_router(organization.router, dependencies=_auth_deps)
app.include_router(organization.organizations_router, dependencies=_auth_deps)
app.include_router(mcp.router, dependencies=_auth_deps)
app.include_router(design.router, dependencies=_auth_deps)
