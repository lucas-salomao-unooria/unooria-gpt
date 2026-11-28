"""Serviço de processamento e transcrição local de áudio com faster-whisper."""

from __future__ import annotations

import asyncio
import shutil
import subprocess
import tempfile
import wave
from pathlib import Path
from typing import Any

from fastapi import HTTPException

from app import config
from app.schemas import AudioTranscribeResponse

AUDIO_EXTENSIONS = {
    ".mp3",
    ".wav",
    ".m4a",
    ".webm",
    ".ogg",
    ".flac",
    ".aac",
    ".mpga",
    ".mpeg",
}

_WHISPER_MODEL: Any = None


def _get_whisper_model() -> Any:
    """Carrega singleton lazy do modelo faster-whisper (base, cpu, int8)."""
    global _WHISPER_MODEL
    if _WHISPER_MODEL is None:
        from faster_whisper import WhisperModel

        _WHISPER_MODEL = WhisperModel("base", device="cpu", compute_type="int8")
    return _WHISPER_MODEL


def _read_wav_duration(wav_path: Path) -> float:
    """Lê a duração real em segundos de um arquivo WAV PCM."""
    with wave.open(str(wav_path), "rb") as wf:
        frames = wf.getnframes()
        rate = wf.getframerate()
        if rate <= 0:
            return 0.0
        return float(frames) / float(rate)


def _convert_to_wav_16k_mono(src_path: Path, dst_wav: Path) -> float:
    """Converte áudio para WAV 16 kHz mono PCM16 usando ffmpeg (ou cópia direta para .wav)."""
    ffmpeg_bin = shutil.which("ffmpeg")
    if ffmpeg_bin:
        cmd = [
            ffmpeg_bin,
            "-y",
            "-i",
            str(src_path),
            "-ac",
            "1",
            "-ar",
            "16000",
            "-sample_fmt",
            "s16",
            str(dst_wav),
        ]
        completed = subprocess.run(
            cmd,
            capture_output=True,
            timeout=60,
            env=config.build_sanitized_subprocess_env(),
        )
        if completed.returncode == 0 and dst_wav.is_file() and dst_wav.stat().st_size > 44:
            return _read_wav_duration(dst_wav)
        if src_path.suffix.lower() != ".wav":
            stderr_msg = completed.stderr.decode("utf-8", errors="replace").strip()
            raise HTTPException(
                status_code=400,
                detail=f"Não foi possível decodificar o arquivo de áudio: {stderr_msg or 'erro no ffmpeg.'}",
            )

    if src_path.suffix.lower() == ".wav":
        shutil.copy2(src_path, dst_wav)
        return _read_wav_duration(dst_wav)

    raise HTTPException(
        status_code=400,
        detail="ffmpeg não disponível para converter este formato de áudio; envie um arquivo .wav.",
    )


def _load_wav_float32(wav_path: Path) -> Any:
    """Carrega WAV PCM16 mono em array float32 [-1, 1] sem depender de PyAV."""
    import numpy as np

    with wave.open(str(wav_path), "rb") as wf:
        raw = wf.readframes(wf.getnframes())
    return np.frombuffer(raw, dtype=np.int16).astype(np.float32) / 32768.0


def _transcribe_with_faster_whisper(wav_path: Path, language: str = "pt-BR") -> str:
    """Transcreve localmente via faster-whisper."""
    model = _get_whisper_model()
    audio_array = _load_wav_float32(wav_path)
    lang_short = (language or "pt-BR").split("-", 1)[0].split("_", 1)[0].lower() or "pt"
    segments, _ = model.transcribe(audio_array, language=lang_short, vad_filter=True)
    parts = [seg.text.strip() for seg in segments if getattr(seg, "text", "").strip()]
    return " ".join(parts).strip()


def transcribe_audio_sync(file_path: Path, language: str = "pt-BR") -> AudioTranscribeResponse:
    """Executa conversão e transcrição síncrona de um arquivo de áudio."""
    if not file_path.is_file() or file_path.stat().st_size == 0:
        raise HTTPException(status_code=400, detail="Arquivo de áudio vazio ou inválido.")

    with tempfile.TemporaryDirectory(prefix="unooria_audio_") as tmp_dir:
        wav_path = Path(tmp_dir) / "normalized.wav"
        duration_seconds = _convert_to_wav_16k_mono(file_path, wav_path)
        if duration_seconds < 0.15:
            return AudioTranscribeResponse(
                text="",
                duration_seconds=round(duration_seconds, 2),
                language=language,
                engine="empty",
            )

        whisper_text = _transcribe_with_faster_whisper(wav_path, language=language)
        return AudioTranscribeResponse(
            text=whisper_text,
            duration_seconds=round(duration_seconds, 2),
            language=language,
            engine="faster_whisper",
        )


async def transcribe_audio_file(file_path: Path, language: str = "pt-BR") -> AudioTranscribeResponse:
    """Transcreve um arquivo de áudio sem bloquear o event loop."""
    return await asyncio.to_thread(transcribe_audio_sync, file_path, language)


def extract_audio_markdown(path: Path, language: str = "pt-BR") -> str:
    """Transcreve arquivo de áudio enviado como documento e retorna Markdown estruturado."""
    res = transcribe_audio_sync(path, language=language)
    body = res.text.strip() if res.text.strip() else "_[Nenhuma fala detectada no áudio]_"
    return "\n".join(
        [
            f"# Transcrição de Áudio — {path.name}",
            "",
            f"- **Duração:** {res.duration_seconds:.1f}s",
            f"- **Idioma:** {res.language}",
            "",
            "## Conteúdo Transcrito",
            "",
            body,
        ]
    )
