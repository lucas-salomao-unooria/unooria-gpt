"""Serviço de upload, validação e extração de documentos para Markdown."""

from __future__ import annotations

import re
import shutil
import uuid
from pathlib import Path
from typing import Iterator

from bs4 import BeautifulSoup
from docx import Document as DocxDocument
from docx.document import Document as DocxDocumentType
from docx.oxml.table import CT_Tbl
from docx.oxml.text.paragraph import CT_P
from docx.table import Table
from docx.text.paragraph import Paragraph
from fastapi import HTTPException, UploadFile
from fastapi.responses import FileResponse
from markdownify import markdownify as html_to_markdown
from pypdf import PdfReader

from app import config, database
from app.schemas import DocumentDetail, DocumentMetadata
from app.services import audio_service

ALLOWED_EXTENSIONS = {
    ".docx",
    ".pdf",
    ".html",
    ".htm",
    ".md",
    ".markdown",
    ".txt",
    *audio_service.AUDIO_EXTENSIONS,
}


def _sanitize_filename(filename: str | None) -> str:
    """Extrai apenas o nome base seguro do arquivo enviado."""
    raw = Path(filename or "documento.txt").name.strip()
    cleaned = re.sub(r"[^\w.\- ()\[\]]+", "_", raw, flags=re.UNICODE)
    cleaned = cleaned.lstrip(".")
    return cleaned or "documento.txt"


def _iter_docx_blocks(doc: DocxDocumentType) -> Iterator[Paragraph | Table]:
    """Itera parágrafos e tabelas do corpo do DOCX na ordem em que aparecem."""
    body = doc.element.body
    for child in body.iterchildren():
        if isinstance(child, CT_P):
            yield Paragraph(child, doc)
        elif isinstance(child, CT_Tbl):
            yield Table(child, doc)


def _table_to_markdown(table: Table) -> str:
    """Converte uma tabela ``python-docx`` em tabela Markdown GFM."""
    rows_data: list[list[str]] = []
    for row in table.rows:
        cells = [
            re.sub(r"\s+", " ", cell.text).strip().replace("|", "\\|")
            for cell in row.cells
        ]
        rows_data.append(cells)

    if not rows_data:
        return ""

    col_count = max(len(r) for r in rows_data)
    if col_count == 0:
        return ""

    normalized = [r + [""] * (col_count - len(r)) for r in rows_data]
    header = "| " + " | ".join(normalized[0]) + " |"
    separator = "| " + " | ".join(["---"] * col_count) + " |"
    lines = [header, separator]
    for row in normalized[1:]:
        lines.append("| " + " | ".join(row) + " |")
    return "\n".join(lines)


def _extract_docx(path: Path) -> str:
    """Extrai texto de DOCX preservando headings (1..4) e tabelas em Markdown."""
    doc = DocxDocument(str(path))
    parts: list[str] = []
    seen_tables = 0

    for block in _iter_docx_blocks(doc):
        if isinstance(block, Paragraph):
            text = block.text.strip()
            if not text:
                continue
            style_name = (block.style.name if block.style and block.style.name else "").strip()
            heading_match = re.match(r"^(?:Heading|Título)\s*([1-4])$", style_name, re.IGNORECASE)
            if heading_match:
                level = int(heading_match.group(1))
                parts.append(f"{'#' * level} {text}")
            elif style_name.lower() == "title":
                parts.append(f"# {text}")
            else:
                parts.append(text)
        elif isinstance(block, Table):
            seen_tables += 1
            md_table = _table_to_markdown(block)
            if md_table:
                parts.append(md_table)

    # Garantia extra caso alguma tabela de doc.tables não estivesse diretamente em body
    if seen_tables < len(doc.tables):
        for extra_table in doc.tables[seen_tables:]:
            md_table = _table_to_markdown(extra_table)
            if md_table:
                parts.append(md_table)

    return "\n\n".join(parts).strip()


def _extract_pdf(path: Path) -> str:
    """Extrai texto de PDF página a página usando ``pypdf.PdfReader``."""
    reader = PdfReader(str(path))
    pages: list[str] = []
    for idx, page in enumerate(reader.pages):
        page_text = (page.extract_text() or "").strip()
        pages.append(f"## Página {idx + 1}\n\n{page_text}".rstrip())
    return "\n\n".join(pages).strip()


def _read_text_with_fallback(path: Path) -> str:
    """Lê texto tentando UTF-8, UTF-8 com BOM e Latin-1."""
    raw = path.read_bytes()
    for encoding in ("utf-8", "utf-8-sig", "latin-1"):
        try:
            return raw.decode(encoding)
        except UnicodeDecodeError:
            continue
    return raw.decode("utf-8", errors="replace")


def _extract_html(path: Path) -> str:
    """Remove scripts/estilos e converte HTML para Markdown ATX."""
    raw_html = _read_text_with_fallback(path)
    soup = BeautifulSoup(raw_html, "html.parser")
    for tag in soup(["script", "style", "noscript"]):
        tag.decompose()
    md = html_to_markdown(str(soup), heading_style="ATX")
    # Limpa excesso de linhas em branco consecutivas
    md = re.sub(r"\n{3,}", "\n\n", md)
    return md.strip()


def extract_text_from_file(path: Path, ext: str) -> str:
    """Extrai o conteúdo textual em Markdown de acordo com a extensão."""
    ext_lower = ext.lower()
    if ext_lower == ".docx":
        return _extract_docx(path)
    if ext_lower == ".pdf":
        return _extract_pdf(path)
    if ext_lower in {".html", ".htm"}:
        return _extract_html(path)
    if ext_lower in {".md", ".markdown", ".txt"}:
        return _read_text_with_fallback(path).strip()
    if ext_lower in audio_service.AUDIO_EXTENSIONS:
        return audio_service.extract_audio_markdown(path)
    raise HTTPException(
        status_code=400,
        detail=f"Formato de arquivo não suportado: '{ext}'. Formatos aceitos: {', '.join(sorted(ALLOWED_EXTENSIONS))}",
    )


async def upload_document(
    file: UploadFile,
    conversation_id: str | None = None,
    project_id: str | None = None,
) -> DocumentMetadata:
    """Valida, salva, extrai texto e persiste metadados de um documento enviado."""
    safe_name = _sanitize_filename(file.filename)
    ext = Path(safe_name).suffix.lower()
    if ext not in ALLOWED_EXTENSIONS:
        raise HTTPException(
            status_code=400,
            detail=f"Formato de arquivo não suportado: '{ext or 'sem extensão'}'. Use apenas .docx, .pdf, .html, .htm, .md, .markdown ou .txt.",
        )

    effective_project_id = project_id
    if conversation_id:
        conv = database.get_conversation(conversation_id)
        if not conv:
            raise HTTPException(status_code=404, detail="Conversa informada não encontrada.")
        if effective_project_id is None:
            effective_project_id = conv.get("project_id")

    if effective_project_id:
        proj = database.get_project(effective_project_id)
        if not proj:
            raise HTTPException(status_code=404, detail="Projeto informado não encontrado.")

    content_bytes = await file.read()
    doc_id = uuid.uuid4().hex
    doc_dir = config.DOCUMENTS_DIR / doc_id
    doc_dir.mkdir(parents=True, exist_ok=True)

    original_path = doc_dir / safe_name
    extracted_path = doc_dir / f"{safe_name}.extracted.md"
    original_path.write_bytes(content_bytes)

    try:
        extracted_text = extract_text_from_file(original_path, ext)
    except HTTPException:
        shutil.rmtree(doc_dir, ignore_errors=True)
        raise
    except Exception as exc:
        shutil.rmtree(doc_dir, ignore_errors=True)
        raise HTTPException(
            status_code=400,
            detail=f"Não foi possível processar o arquivo '{safe_name}': {exc}",
        ) from exc

    extracted_path.write_text(extracted_text, encoding="utf-8")

    preview_source = re.sub(r"\s+", " ", extracted_text).strip()
    preview = preview_source[:300]
    record = database.insert_document(
        {
            "id": doc_id,
            "filename": safe_name,
            "file_type": ext.lstrip("."),
            "size_bytes": len(content_bytes),
            "char_count": len(extracted_text),
            "preview": preview,
            "original_path": str(original_path),
            "extracted_path": str(extracted_path),
            "conversation_id": conversation_id,
            "project_id": effective_project_id,
        }
    )
    return DocumentMetadata(**record)


def list_documents(
    conversation_id: str | None = None,
    project_id: str | None = None,
) -> list[DocumentMetadata]:
    """Lista metadados dos documentos armazenados."""
    rows = database.list_documents(conversation_id=conversation_id, project_id=project_id)
    return [DocumentMetadata(**row) for row in rows]


def get_document_detail(doc_id: str) -> DocumentDetail:
    """Retorna metadados completos e o texto extraído de um documento."""
    row = database.get_document(doc_id)
    if not row:
        raise HTTPException(status_code=404, detail="Documento não encontrado.")

    extracted_path = Path(row["extracted_path"])
    extracted_text = ""
    if extracted_path.is_file():
        extracted_text = extracted_path.read_text(encoding="utf-8", errors="replace")

    return DocumentDetail(**row, extracted_text=extracted_text)


def get_document_raw(doc_id: str, download: int = 0) -> FileResponse:
    """Serve o arquivo ORIGINAL do documento (PDF, Word, HTML, imagem...) para visualização ou download."""
    row = database.get_document(doc_id)
    if not row:
        raise HTTPException(status_code=404, detail="Documento não encontrado.")
    original = Path(row["original_path"]).resolve()
    docs_root = config.DOCUMENTS_DIR.resolve()
    if not original.is_relative_to(docs_root):
        raise HTTPException(status_code=403, detail="Caminho do documento não permitido.")
    if not original.is_file():
        raise HTTPException(status_code=404, detail="Arquivo original do documento não encontrado.")

    from app.services.artifact_service import classify_extension

    _, _, mime_type, _ = classify_extension(row["filename"])
    if Path(row["filename"]).suffix.lower() in {".md", ".markdown", ".txt"}:
        mime_type = "text/plain; charset=utf-8"
    safe_name = str(row["filename"]).replace('"', "")
    headers = {
        "Content-Disposition": f'{"attachment" if download else "inline"}; filename="{safe_name}"',
        "X-Content-Type-Options": "nosniff",
    }
    if mime_type.startswith("text/html") or mime_type.startswith("image/svg"):
        # HTML enviado por alguém roda isolado: sem acesso à sessão do app.
        headers["Content-Security-Policy"] = "sandbox allow-scripts allow-popups allow-forms"
    return FileResponse(path=str(original), media_type=mime_type, headers=headers)


def delete_document(doc_id: str) -> bool:
    """Remove um documento do banco de dados e do armazenamento em disco."""
    row = database.get_document(doc_id)
    if not row:
        raise HTTPException(status_code=404, detail="Documento não encontrado.")

    deleted = database.delete_document(doc_id)
    doc_dir = config.DOCUMENTS_DIR / doc_id
    if doc_dir.exists():
        shutil.rmtree(doc_dir, ignore_errors=True)
    return deleted
