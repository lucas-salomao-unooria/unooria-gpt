"""Rotas de gerenciamento e extração de documentos."""

from __future__ import annotations

from typing import Any

from fastapi import APIRouter, Depends, File, Form, Query, UploadFile
from fastapi.responses import FileResponse

from app import database
from app.schemas import DocumentDetail, DocumentMetadata
from app.services import document_service, project_service

router = APIRouter(prefix="/api/documents", tags=["documents"])


@router.get("", response_model=list[DocumentMetadata])
async def list_documents(
    conversation_id: str | None = Query(default=None),
    project_id: str | None = Query(default=None),
    current_user: dict[str, Any] = Depends(project_service.get_current_user),
) -> list[DocumentMetadata]:
    """Lista documentos enviados, opcionalmente filtrados por conversa e/ou projeto."""
    if project_id:
        project_service.require_project_access(project_id, current_user["id"])
    return document_service.list_documents(
        conversation_id=conversation_id,
        project_id=project_id,
    )


@router.post("/upload", response_model=DocumentMetadata, status_code=201)
async def upload_document(
    file: UploadFile = File(...),
    conversation_id: str | None = Form(default=None),
    project_id: str | None = Form(default=None),
    current_user: dict[str, Any] = Depends(project_service.get_current_user),
) -> DocumentMetadata:
    """Faz upload de documento (.docx, .pdf, .html, .htm, .md, .markdown, .txt) e extrai para Markdown."""
    effective_project_id = project_id
    if effective_project_id is None and conversation_id:
        conv = database.get_conversation(conversation_id)
        if conv:
            effective_project_id = conv.get("project_id")

    if effective_project_id:
        project_service.require_project_access(
            effective_project_id,
            current_user["id"],
            allowed_roles=("owner", "editor"),
        )

    return await document_service.upload_document(
        file=file,
        conversation_id=conversation_id,
        project_id=project_id,
    )


@router.get("/{doc_id}", response_model=DocumentDetail)
async def get_document(doc_id: str) -> DocumentDetail:
    """Retorna os metadados e o texto extraído de um documento."""
    return document_service.get_document_detail(doc_id)


@router.get("/{doc_id}/raw")
async def get_document_raw(
    doc_id: str,
    download: int = Query(default=0),
    current_user: dict[str, Any] = Depends(project_service.get_current_user),
) -> FileResponse:
    """Serve o arquivo original do documento, como foi enviado, para visualização inline ou download."""
    row = database.get_document(doc_id)
    if row and row.get("project_id"):
        project_service.require_project_access(row["project_id"], current_user["id"])
    return document_service.get_document_raw(doc_id, download=download)


@router.delete("/{doc_id}")
async def delete_document(doc_id: str) -> dict[str, bool | str]:
    """Exclui um documento do banco e do disco."""
    deleted = document_service.delete_document(doc_id)
    return {"deleted": deleted, "id": doc_id}
