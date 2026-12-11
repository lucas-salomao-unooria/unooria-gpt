"""Serviço de registro, classificação, leitura, edição e backfill de artefatos."""

from __future__ import annotations

import re
import uuid
from pathlib import Path
from typing import Any

from fastapi import HTTPException
from fastapi.responses import FileResponse

from app import config, database
from app.schemas import (
    ArtifactCreateRequest,
    ArtifactDetailOut,
    ArtifactOut,
    ArtifactUpdateRequest,
)
from app.services import document_service

IMAGE_MIME_TYPES: dict[str, str] = {
    ".png": "image/png",
    ".jpg": "image/jpeg",
    ".jpeg": "image/jpeg",
    ".gif": "image/gif",
    ".webp": "image/webp",
}

AUDIO_MIME_TYPES: dict[str, str] = {
    ".mp3": "audio/mpeg",
    ".wav": "audio/wav",
    ".m4a": "audio/mp4",
    ".webm": "audio/webm",
    ".ogg": "audio/ogg",
    ".flac": "audio/flac",
    ".aac": "audio/aac",
}

CODE_LANGUAGES: dict[str, str] = {
    ".py": "python",
    ".js": "javascript",
    ".jsx": "jsx",
    ".ts": "typescript",
    ".tsx": "tsx",
    ".css": "css",
    ".scss": "scss",
    ".json": "json",
    ".yaml": "yaml",
    ".yml": "yaml",
    ".sql": "sql",
    ".sh": "bash",
    ".bash": "bash",
    ".ps1": "powershell",
    ".txt": "text",
    ".xml": "xml",
    ".toml": "toml",
    ".ini": "ini",
    ".env": "dotenv",
    ".java": "java",
    ".go": "go",
    ".rs": "rust",
    ".c": "c",
    ".cpp": "cpp",
    ".h": "c",
    ".rb": "ruby",
    ".php": "php",
}

OFFICE_BINARY_TYPES: dict[str, tuple[str, str]] = {
    ".pptx": (
        "presentation",
        "application/vnd.openxmlformats-officedocument.presentationml.presentation",
    ),
    ".ppt": ("presentation", "application/vnd.ms-powerpoint"),
    ".xlsx": (
        "spreadsheet",
        "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    ),
    ".xls": ("spreadsheet", "application/vnd.ms-excel"),
    ".doc": ("document", "application/msword"),
    ".odt": ("document", "application/vnd.oasis.opendocument.text"),
    ".odp": ("presentation", "application/vnd.oasis.opendocument.presentation"),
    ".ods": ("spreadsheet", "application/vnd.oasis.opendocument.spreadsheet"),
}

BINARY_NON_VIEWABLE_EXTS = {".zip", ".exe", ".dll", ".bin", ".tar", ".gz", ".7z"}


def _sanitize_filename(filename: str) -> str:
    raw = Path(filename).name.strip()
    cleaned = re.sub(r"[^\w.\- ()\[\]]+", "_", raw, flags=re.UNICODE)
    cleaned = cleaned.lstrip(".")
    if not cleaned:
        raise HTTPException(status_code=400, detail="Nome de arquivo inválido.")
    return cleaned


def classify_extension(filename: str, override_language: str | None = None) -> tuple[str, str, str, bool]:
    """Classifica um arquivo por extensão em ``(artifact_type, language, mime_type, is_binary)``."""
    ext = Path(filename).suffix.lower()

    if ext in {".html", ".htm"}:
        return "html", override_language or "html", "text/html; charset=utf-8", False
    if ext == ".svg":
        return "svg", override_language or "xml", "image/svg+xml", False
    if ext in {".md", ".markdown"}:
        return "markdown", override_language or "markdown", "text/markdown; charset=utf-8", False
    if ext == ".pdf":
        return "pdf", override_language or "pdf", "application/pdf", True
    if ext == ".docx":
        return (
            "document",
            override_language or "markdown",
            "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
            False,
        )
    if ext in OFFICE_BINARY_TYPES:
        art_type, mime = OFFICE_BINARY_TYPES[ext]
        return art_type, override_language or ext.lstrip("."), mime, True
    if ext == ".csv":
        return "csv", override_language or "csv", "text/csv; charset=utf-8", False
    if ext in IMAGE_MIME_TYPES:
        return "image", override_language or ext.lstrip("."), IMAGE_MIME_TYPES[ext], True
    if ext in AUDIO_MIME_TYPES:
        return "audio", override_language or ext.lstrip("."), AUDIO_MIME_TYPES[ext], True
    if ext in BINARY_NON_VIEWABLE_EXTS:
        return "binary", override_language or "", "application/octet-stream", True

    lang = override_language or CODE_LANGUAGES.get(ext, ext.lstrip(".") or "text")
    return "code", lang, "text/plain; charset=utf-8", False


def _artifacts_storage_dir() -> Path:
    return config.DATA_DIR / "artifacts"


def is_path_allowed(path: Path) -> bool:
    """Garante que o caminho resolvido está dentro do workspace do agente ou de ``data/artifacts``."""
    try:
        resolved = path.resolve()
    except OSError:
        return False

    allowed_roots = (
        config.AGENT_WORKSPACE_DIR.resolve(),
        _artifacts_storage_dir().resolve(),
    )
    return any(resolved.is_relative_to(root) for root in allowed_roots)


def _is_ignored_workspace_path(resolved_path: Path) -> bool:
    """Ignora diretórios internos do workspace (``.claude/`` e ``*/documents/``)."""
    try:
        rel = resolved_path.resolve().relative_to(config.AGENT_WORKSPACE_DIR.resolve())
    except ValueError:
        return False
    parts = rel.parts
    if not parts:
        return True
    if ".claude" in parts or ".git" in parts:
        return True
    # Estado e temporários do hook de versionamento das missões (plugins de missão).
    if parts[-1] == ".missao-entreredes.json" or parts[-1].endswith((".tmp-missao", ".missao-entreredes.json.tmp")):
        return True
    if len(parts) >= 3 and parts[0] == "conversations" and parts[2] == "documents":
        return True
    if len(parts) >= 2 and parts[0] == "documents":
        return True
    return False


def _resolve_candidate_path(file_path: str | Path) -> Path:
    p = Path(file_path)
    if not p.is_absolute():
        p = config.AGENT_WORKSPACE_DIR / p
    return p.resolve()


def _to_artifact_out(row: dict[str, Any]) -> ArtifactOut:
    return ArtifactOut(
        id=row["id"],
        conversation_id=row.get("conversation_id"),
        project_id=row.get("project_id"),
        message_id=row.get("message_id"),
        title=row["title"],
        filename=row["filename"],
        artifact_type=row["artifact_type"],
        language=row.get("language") or "",
        mime_type=row.get("mime_type") or "text/plain",
        size_bytes=row.get("size_bytes") or 0,
        raw_url=f"/api/artifacts/{row['id']}/raw",
        created_at=row["created_at"],
        updated_at=row["updated_at"],
    )


def _read_text_fallback(path: Path) -> str:
    raw = path.read_bytes()
    for encoding in ("utf-8", "utf-8-sig", "latin-1"):
        try:
            return raw.decode(encoding)
        except UnicodeDecodeError:
            continue
    return raw.decode("utf-8", errors="replace")


def register_artifact_from_file(
    file_path: str | Path,
    *,
    conversation_id: str | None = None,
    project_id: str | None = None,
    message_id: str | None = None,
    title: str | None = None,
    language: str | None = None,
) -> ArtifactOut:
    """Registra ou atualiza um artefato a partir de um arquivo existente em disco."""
    resolved = _resolve_candidate_path(file_path)
    if not is_path_allowed(resolved):
        raise HTTPException(
            status_code=403,
            detail="Caminho de artefato fora dos diretórios permitidos.",
        )
    if not resolved.is_file():
        raise HTTPException(
            status_code=404,
            detail="Arquivo do artefato não encontrado no workspace.",
        )

    effective_project_id = project_id
    if conversation_id and effective_project_id is None:
        conv = database.get_conversation(conversation_id)
        if conv:
            effective_project_id = conv.get("project_id")

    filename = resolved.name
    artifact_type, detected_lang, mime_type, _ = classify_extension(filename, override_language=language)
    size_bytes = resolved.stat().st_size
    artifact_title = (title or "").strip() or filename

    record = database.upsert_artifact(
        artifact_id=uuid.uuid4().hex,
        conversation_id=conversation_id,
        project_id=effective_project_id,
        message_id=message_id,
        title=artifact_title,
        filename=filename,
        artifact_type=artifact_type,
        language=detected_lang,
        mime_type=mime_type,
        file_path=str(resolved),
        size_bytes=size_bytes,
    )
    return _to_artifact_out(record)


def list_artifacts(
    conversation_id: str | None = None,
    project_id: str | None = None,
) -> list[ArtifactOut]:
    """Lista artefatos filtrados opcionalmente por conversa e/ou projeto."""
    rows = database.list_artifacts(conversation_id=conversation_id, project_id=project_id)
    return [_to_artifact_out(r) for r in rows]


def get_artifact_out_or_404(artifact_id: str) -> ArtifactOut:
    """Retorna os metadados ``ArtifactOut`` de um artefato ou lança HTTP 404."""
    record = database.get_artifact(artifact_id)
    if not record:
        raise HTTPException(status_code=404, detail="Artefato não encontrado.")
    return _to_artifact_out(record)


def create_artifact(payload: ArtifactCreateRequest) -> ArtifactDetailOut:
    """Cria um novo arquivo de artefato no armazenamento seguro e registra no SQLite."""
    safe_filename = _sanitize_filename(payload.filename)
    conv_id = payload.conversation_id
    project_id = payload.project_id

    if conv_id:
        conv = database.get_conversation(conv_id)
        if not conv:
            raise HTTPException(status_code=404, detail="Conversa informada não encontrada.")
        if project_id is None:
            project_id = conv.get("project_id")

    if project_id:
        proj = database.get_project(project_id)
        if not proj:
            raise HTTPException(status_code=404, detail="Projeto informado não encontrado.")

    artifact_id = uuid.uuid4().hex
    if conv_id:
        target_dir = config.AGENT_WORKSPACE_DIR / "conversations" / conv_id / "artifacts"
        target_dir.mkdir(parents=True, exist_ok=True)
        target_path = target_dir / safe_filename
        if target_path.exists():
            alt_dir = _artifacts_storage_dir() / artifact_id
            alt_dir.mkdir(parents=True, exist_ok=True)
            target_path = alt_dir / safe_filename
    else:
        target_dir = _artifacts_storage_dir() / artifact_id
        target_dir.mkdir(parents=True, exist_ok=True)
        target_path = target_dir / safe_filename

    if not is_path_allowed(target_path):
        raise HTTPException(status_code=403, detail="Destino do artefato não permitido.")

    target_path.write_text(payload.content, encoding="utf-8")
    resolved = target_path.resolve()

    artifact_type, language, mime_type, _ = classify_extension(
        safe_filename, override_language=payload.language
    )
    title = (payload.title or "").strip() or safe_filename
    record = database.upsert_artifact(
        artifact_id=artifact_id,
        conversation_id=conv_id,
        project_id=project_id,
        message_id=None,
        title=title,
        filename=safe_filename,
        artifact_type=artifact_type,
        language=language,
        mime_type=mime_type,
        file_path=str(resolved),
        size_bytes=resolved.stat().st_size,
    )
    return get_artifact_detail(record["id"])


def get_artifact_detail(artifact_id: str) -> ArtifactDetailOut:
    """Retorna os metadados e o conteúdo textual/extraído de um artefato."""
    record = database.get_artifact(artifact_id)
    if not record:
        raise HTTPException(status_code=404, detail="Artefato não encontrado.")

    file_path = Path(record["file_path"])
    if not is_path_allowed(file_path):
        raise HTTPException(status_code=403, detail="Caminho do artefato não permitido.")
    if not file_path.is_file():
        raise HTTPException(status_code=404, detail="Arquivo do artefato não encontrado no disco.")

    ext = file_path.suffix.lower()
    _, _, _, is_binary = classify_extension(record["filename"], override_language=record.get("language"))

    content: str | None = None
    if ext == ".docx":
        try:
            content = document_service.extract_text_from_file(file_path, ".docx")
            is_binary = False
        except Exception as exc:
            content = f"Erro ao extrair conteúdo DOCX: {exc}"
            is_binary = False
    elif not is_binary:
        content = _read_text_fallback(file_path)

    base = _to_artifact_out(record)
    return ArtifactDetailOut(
        **base.model_dump(),
        content=content,
        is_binary=is_binary,
    )


def get_artifact_raw(artifact_id: str, download: int = 0) -> FileResponse:
    """Retorna o arquivo bruto do artefato via ``FileResponse``."""
    record = database.get_artifact(artifact_id)
    if not record:
        raise HTTPException(status_code=404, detail="Artefato não encontrado.")

    file_path = Path(record["file_path"])
    if not is_path_allowed(file_path):
        raise HTTPException(status_code=403, detail="Caminho do artefato não permitido.")
    if not file_path.is_file():
        raise HTTPException(status_code=404, detail="Arquivo do artefato não encontrado no disco.")

    disposition = "attachment" if download else "inline"
    safe_name = record["filename"].replace('"', "")
    return FileResponse(
        path=str(file_path),
        media_type=record.get("mime_type") or "application/octet-stream",
        headers={"Content-Disposition": f'{disposition}; filename="{safe_name}"'},
    )


def update_artifact(artifact_id: str, payload: ArtifactUpdateRequest) -> ArtifactDetailOut:
    """Atualiza o conteúdo textual e/ou título de um artefato editável."""
    record = database.get_artifact(artifact_id)
    if not record:
        raise HTTPException(status_code=404, detail="Artefato não encontrado.")

    file_path = Path(record["file_path"])
    if not is_path_allowed(file_path):
        raise HTTPException(status_code=403, detail="Caminho do artefato não permitido.")

    ext = file_path.suffix.lower()
    _, _, _, is_binary = classify_extension(record["filename"])
    if is_binary or ext == ".docx":
        raise HTTPException(
            status_code=400,
            detail="Artefatos binários ou DOCX não suportam edição textual direta.",
        )

    file_path.parent.mkdir(parents=True, exist_ok=True)
    file_path.write_text(payload.content, encoding="utf-8")
    size_bytes = file_path.stat().st_size
    new_title = payload.title.strip() if payload.title is not None and payload.title.strip() else None

    updated = database.update_artifact_record(
        artifact_id,
        title=new_title,
        size_bytes=size_bytes,
    )
    assert updated is not None
    return get_artifact_detail(updated["id"])


def delete_artifact(artifact_id: str) -> bool:
    """Remove o registro do artefato do SQLite e seu arquivo do disco."""
    record = database.get_artifact(artifact_id)
    if not record:
        raise HTTPException(status_code=404, detail="Artefato não encontrado.")

    file_path = Path(record["file_path"])
    deleted = database.delete_artifact(artifact_id)
    if is_path_allowed(file_path) and file_path.is_file():
        file_path.unlink(missing_ok=True)
        artifacts_root = _artifacts_storage_dir().resolve()
        parent = file_path.parent.resolve()
        if parent != artifacts_root and parent.is_relative_to(artifacts_root):
            try:
                if not any(parent.iterdir()):
                    parent.rmdir()
            except OSError:
                pass
    return deleted


def backfill_artifacts_from_workspace() -> int:
    """Indexa artefatos criados por tool_calls (Write/Edit) e arquivos soltos na raiz do workspace."""
    config.ensure_directories()
    registered_count = 0
    workspace_root = config.AGENT_WORKSPACE_DIR.resolve()

    # 1. Tool calls Write/Edit persistidos nas mensagens do histórico
    for msg in database.list_assistant_messages_with_tools():
        conv_id = msg["conversation_id"]
        project_id = msg.get("project_id")
        msg_id = msg["id"]
        for tc in msg.get("tool_calls") or []:
            if not isinstance(tc, dict) or tc.get("name") not in {"Write", "Edit"}:
                continue
            tc_input = tc.get("input")
            if not isinstance(tc_input, dict):
                continue
            raw_path = tc_input.get("file_path")
            if not isinstance(raw_path, str) or not raw_path.strip():
                continue

            resolved = _resolve_candidate_path(raw_path)
            if not resolved.is_relative_to(workspace_root):
                continue
            if _is_ignored_workspace_path(resolved) or not resolved.is_file():
                continue
            if database.find_artifact_by_path(str(resolved), conversation_id=conv_id):
                continue

            register_artifact_from_file(
                resolved,
                conversation_id=conv_id,
                project_id=project_id,
                message_id=msg_id,
            )
            registered_count += 1

    # 2. Arquivos diretamente na raiz do workspace (ex: cobrinha.html)
    conversations = database.list_conversations()
    latest_conv_id = conversations[0]["id"] if conversations else None
    latest_project_id = conversations[0].get("project_id") if conversations else None

    if workspace_root.is_dir():
        for entry in sorted(workspace_root.iterdir(), key=lambda p: p.name.lower()):
            if not entry.is_file() or entry.name.startswith("."):
                continue
            resolved = entry.resolve()
            if database.find_artifact_by_path(str(resolved)):
                continue
            register_artifact_from_file(
                resolved,
                conversation_id=latest_conv_id,
                project_id=latest_project_id,
            )
            registered_count += 1

    return registered_count
