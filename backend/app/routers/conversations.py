"""Rotas de conversas e streaming SSE de chat com o agente Claude."""

from __future__ import annotations

import asyncio
import contextlib
import shutil
import uuid
from typing import Any, AsyncIterator

from fastapi import APIRouter, Body, Depends, HTTPException, Query
from fastapi.responses import StreamingResponse

from app import config, database
from app.schemas import (
    ChatStopResponse,
    ChatStreamRequest,
    ConversationCreate,
    ConversationDetail,
    ConversationOut,
    ConversationUpdate,
    PermissionDecisionRequest,
    PermissionDecisionResponse,
)
from app.services import agent_service, artifact_service, project_service

router = APIRouter(tags=["conversations", "chat"])


@router.get("/api/conversations", response_model=list[ConversationOut])
async def list_conversations(
    project_id: str | None = Query(default=None),
    current_user: dict[str, Any] = Depends(project_service.get_current_user),
) -> list[ConversationOut]:
    """Lista conversas acessíveis ao usuário atual, opcionalmente filtradas por projeto."""
    if project_id:
        project_service.require_project_access(project_id, current_user["id"])
        return [ConversationOut(**row) for row in database.list_conversations(project_id=project_id)]

    visible: list[ConversationOut] = []
    for row in database.list_conversations():
        pid = row.get("project_id")
        if pid:
            proj = database.get_project(pid)
            if proj and project_service.resolve_project_role(proj, current_user["id"]) is None:
                continue
        visible.append(ConversationOut(**row))
    return visible


@router.post("/api/conversations", response_model=ConversationOut, status_code=201)
async def create_conversation(
    payload: ConversationCreate | None = Body(default=None),
    current_user: dict[str, Any] = Depends(project_service.get_current_user),
) -> ConversationOut:
    """Cria uma nova conversa, opcionalmente vinculada a um projeto."""
    project_id = payload.project_id if payload else None
    if project_id:
        project_service.require_project_access(
            project_id,
            current_user["id"],
            allowed_roles=("owner", "editor"),
        )

    conv_id = uuid.uuid4().hex
    title = (payload.title.strip() if payload and payload.title else "") or "Nova Conversa"
    model = payload.model if payload else None
    permission_mode = (payload.permission_mode if payload and payload.permission_mode else "default")
    created = database.create_conversation(
        conv_id=conv_id,
        title=title,
        model=model,
        project_id=project_id,
        owner_id=current_user["id"],
        permission_mode=permission_mode,
    )
    return ConversationOut(**created)


@router.get("/api/conversations/{conv_id}", response_model=ConversationDetail)
async def get_conversation(
    conv_id: str,
    current_user: dict[str, Any] = Depends(project_service.get_current_user),
) -> ConversationDetail:
    """Retorna os detalhes, histórico de mensagens e artefatos de uma conversa."""
    conv = database.get_conversation_with_messages(conv_id)
    if not conv:
        raise HTTPException(status_code=404, detail="Conversa não encontrada.")

    if conv.get("project_id"):
        project_service.require_project_access(conv["project_id"], current_user["id"])

    artifacts = artifact_service.list_artifacts(conversation_id=conv_id)
    return ConversationDetail(**conv, artifacts=artifacts)


@router.patch("/api/conversations/{conv_id}", response_model=ConversationOut)
async def update_conversation(
    conv_id: str,
    payload: ConversationUpdate,
    current_user: dict[str, Any] = Depends(project_service.get_current_user),
) -> ConversationOut:
    """Atualiza título, modelo ou vínculo de projeto de uma conversa."""
    existing = database.get_conversation(conv_id)
    if not existing:
        raise HTTPException(status_code=404, detail="Conversa não encontrada.")

    if existing.get("project_id"):
        project_service.require_project_access(
            existing["project_id"],
            current_user["id"],
            allowed_roles=("owner", "editor"),
        )

    has_project_field = "project_id" in payload.model_fields_set
    if has_project_field and payload.project_id is not None:
        project_service.require_project_access(
            payload.project_id,
            current_user["id"],
            allowed_roles=("owner", "editor"),
        )

    if has_project_field:
        updated = database.update_conversation(
            conv_id,
            title=payload.title.strip() if payload.title is not None else None,
            model=payload.model,
            project_id=payload.project_id,
            permission_mode=payload.permission_mode,
        )
    else:
        updated = database.update_conversation(
            conv_id,
            title=payload.title.strip() if payload.title is not None else None,
            model=payload.model,
            permission_mode=payload.permission_mode,
        )

    assert updated is not None
    return ConversationOut(**updated)


@router.delete("/api/conversations/{conv_id}")
async def delete_conversation(
    conv_id: str,
    current_user: dict[str, Any] = Depends(project_service.get_current_user),
) -> dict[str, bool | str]:
    """Exclui uma conversa, suas mensagens e seus arquivos temporários no workspace."""
    existing = database.get_conversation(conv_id)
    if not existing:
        raise HTTPException(status_code=404, detail="Conversa não encontrada.")

    if existing.get("project_id"):
        project_service.require_project_access(
            existing["project_id"],
            current_user["id"],
            allowed_roles=("owner", "editor"),
        )

    deleted = database.delete_conversation(conv_id)
    if not deleted:
        raise HTTPException(status_code=404, detail="Conversa não encontrada.")

    conv_dir = config.AGENT_WORKSPACE_DIR / "conversations" / conv_id
    if conv_dir.exists():
        shutil.rmtree(conv_dir, ignore_errors=True)
    return {"deleted": True, "id": conv_id}


SSE_KEEPALIVE_SECONDS = 15.0


async def _with_sse_keepalive(
    events: AsyncIterator[str], interval: float = SSE_KEEPALIVE_SECONDS
) -> AsyncIterator[str]:
    """Repassa os eventos do agente e, a cada ``interval`` s sem nenhum, manda um comentário SSE.

    A Cloudflare na frente do LB derruba a resposta que fica ~100 s sem bytes, e o
    navegador mostra "network error" no meio de uma ferramenta demorada (um Bash
    longo não emite nada até terminar). A linha ``: keep-alive`` é comentário no
    protocolo SSE: o frontend só lê linhas ``data:`` e a ignora.

    A leitura pendente do agente NÃO é cancelada no timeout: a mesma task segue
    viva entre um keep-alive e outro.
    """
    iterator = events.__aiter__()
    pending: asyncio.Task[str] | None = None
    try:
        while True:
            if pending is None:
                pending = asyncio.ensure_future(iterator.__anext__())
            done, _ = await asyncio.wait({pending}, timeout=interval)
            if not done:
                yield ": keep-alive\n\n"
                continue
            task, pending = pending, None
            try:
                item = task.result()
            except StopAsyncIteration:
                return
            yield item
    finally:
        if pending is not None and not pending.done():
            pending.cancel()
            with contextlib.suppress(BaseException):
                await pending
        aclose = getattr(iterator, "aclose", None)
        if aclose is not None:
            with contextlib.suppress(BaseException):
                await aclose()


@router.post("/api/chat/stream")
async def chat_stream(
    payload: ChatStreamRequest,
    current_user: dict[str, Any] = Depends(project_service.get_current_user),
) -> StreamingResponse:
    """Executa uma mensagem no agente Claude e transmite os eventos via SSE."""
    return StreamingResponse(
        _with_sse_keepalive(agent_service.stream_chat(
            conversation_id=payload.conversation_id,
            message=payload.message,
            document_ids=payload.document_ids,
            model=payload.model,
            project_id=payload.project_id,
            user_id=current_user["id"],
            permission_mode=payload.permission_mode,
        )),
        media_type="text/event-stream",
        headers={
            "Cache-Control": "no-cache",
            "Connection": "keep-alive",
            "X-Accel-Buffering": "no",
        },
    )


@router.post("/api/chat/permissions/{request_id}", response_model=PermissionDecisionResponse)
async def decide_permission(
    request_id: str,
    payload: PermissionDecisionRequest,
) -> PermissionDecisionResponse:
    """Resolve uma solicitação pendente de permissão de ferramenta do agente."""
    resolved = agent_service.resolve_permission(
        request_id=request_id,
        decision=payload.decision,
        message=payload.message,
        answers=payload.answers,
    )
    if not resolved:
        raise HTTPException(
            status_code=404,
            detail="Solicitação de permissão não encontrada ou já encerrada.",
        )
    return PermissionDecisionResponse(
        request_id=request_id,
        resolved=True,
        decision=payload.decision,
    )


@router.post("/api/chat/{conv_id}/stop", response_model=ChatStopResponse)
async def stop_chat(conv_id: str) -> ChatStopResponse:
    """Interrompe a execução em andamento do agente para a conversa informada."""
    conv = database.get_conversation(conv_id)
    if not conv:
        raise HTTPException(status_code=404, detail="Conversa não encontrada.")
    stopped = await agent_service.stop_conversation(conv_id)
    return ChatStopResponse(
        conversation_id=conv_id,
        stopped=stopped,
        message=(
            "Execução interrompida com sucesso."
            if stopped
            else "Nenhuma execução ativa encontrada para esta conversa."
        ),
    )
