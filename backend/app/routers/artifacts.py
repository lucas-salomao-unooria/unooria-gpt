"""Rotas REST para visualização, download, criação, edição e exclusão de artefatos."""

from __future__ import annotations

from fastapi import APIRouter, Query
from fastapi.responses import FileResponse

from app.schemas import (
    ArtifactCreateRequest,
    ArtifactDetailOut,
    ArtifactOut,
    ArtifactUpdateRequest,
)
from app.services import artifact_service

router = APIRouter(prefix="/api/artifacts", tags=["artifacts"])


@router.get("", response_model=list[ArtifactOut])
async def list_artifacts(
    conversation_id: str | None = Query(default=None),
    project_id: str | None = Query(default=None),
) -> list[ArtifactOut]:
    """Lista artefatos, opcionalmente filtrados por conversa e/ou projeto."""
    return artifact_service.list_artifacts(
        conversation_id=conversation_id,
        project_id=project_id,
    )


@router.post("", response_model=ArtifactDetailOut, status_code=201)
async def create_artifact(payload: ArtifactCreateRequest) -> ArtifactDetailOut:
    """Cria um artefato textual manualmente."""
    return artifact_service.create_artifact(payload)


@router.get("/{artifact_id}", response_model=ArtifactDetailOut)
async def get_artifact(artifact_id: str) -> ArtifactDetailOut:
    """Retorna metadados e conteúdo textual/extraído de um artefato."""
    return artifact_service.get_artifact_detail(artifact_id)


@router.get("/{artifact_id}/raw")
async def get_artifact_raw(
    artifact_id: str,
    download: int = Query(default=0),
) -> FileResponse:
    """Serve o conteúdo bruto do artefato para pré-visualização inline ou download."""
    return artifact_service.get_artifact_raw(artifact_id, download=download)


@router.put("/{artifact_id}", response_model=ArtifactDetailOut)
async def update_artifact(
    artifact_id: str,
    payload: ArtifactUpdateRequest,
) -> ArtifactDetailOut:
    """Atualiza o conteúdo e/ou título de um artefato."""
    return artifact_service.update_artifact(artifact_id, payload)


@router.delete("/{artifact_id}")
async def delete_artifact(artifact_id: str) -> dict[str, bool | str]:
    """Exclui um artefato do banco e do disco."""
    deleted = artifact_service.delete_artifact(artifact_id)
    return {"deleted": deleted, "id": artifact_id}
