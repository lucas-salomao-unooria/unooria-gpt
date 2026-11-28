"""Rota REST para transcrição de entrada de áudio."""

from __future__ import annotations

import tempfile
import uuid
from pathlib import Path

from fastapi import APIRouter, File, Form, HTTPException, UploadFile

from app.schemas import AudioTranscribeResponse
from app.services import audio_service

router = APIRouter(prefix="/api/audio", tags=["audio"])


@router.post("/transcribe", response_model=AudioTranscribeResponse)
async def transcribe_audio(
    file: UploadFile = File(...),
    language: str = Form("pt-BR"),
) -> AudioTranscribeResponse:
    """Recebe gravação/arquivo de áudio e retorna o texto transcrito."""
    raw_bytes = await file.read()
    if not raw_bytes:
        raise HTTPException(status_code=400, detail="Arquivo de áudio vazio.")

    ext = Path(file.filename or "").suffix.lower() or ".webm"
    if not ext.startswith("."):
        ext = f".{ext}"

    tmp_path = Path(tempfile.gettempdir()) / f"unooria_audio_{uuid.uuid4().hex}{ext}"
    tmp_path.write_bytes(raw_bytes)
    try:
        return await audio_service.transcribe_audio_file(tmp_path, language=language)
    finally:
        tmp_path.unlink(missing_ok=True)
