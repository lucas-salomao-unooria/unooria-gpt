"use client";

import React, { useEffect, useRef, useState } from "react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import {
  Check,
  Copy,
  Download,
  ExternalLink,
  Eye,
  FileText,
  Loader2,
  Paperclip,
  Plus,
  Trash2,
  Upload,
  X,
} from "lucide-react";
import {
  deleteDocument,
  getDocumentDetail,
  getDocumentRawUrl,
  uploadDocuments,
} from "@/lib/api";
import { FilePreview } from "@/components/FilePreview";
import {
  ACCEPTED_DOCUMENT_ACCEPT,
  formatBytes,
  formatRelativeDate,
} from "@/lib/templates";
import type { DocumentDetailOut, DocumentOut } from "@/lib/types";

interface DocumentsDrawerProps {
  open: boolean;
  documents: DocumentOut[];
  attachedDocIds: string[];
  conversationId: string | null;
  initialPreviewDocId?: string | null;
  onClose: () => void;
  onDocumentsChanged: () => Promise<void> | void;
  onToggleAttach: (doc: DocumentOut) => void;
}

export function DocumentsDrawer({
  open,
  documents,
  attachedDocIds,
  conversationId,
  initialPreviewDocId,
  onClose,
  onDocumentsChanged,
  onToggleAttach,
}: DocumentsDrawerProps) {
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [uploading, setUploading] = useState(false);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [selectedDoc, setSelectedDoc] = useState<DocumentDetailOut | null>(null);
  const [loadingDetail, setLoadingDetail] = useState(false);
  // "original": o arquivo como foi enviado; "extracted": o Markdown que o Claude lê.
  const [view, setView] = useState<"original" | "extracted" | "raw">("original");
  const [copied, setCopied] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [dragOver, setDragOver] = useState(false);

  const loadDetail = async (docId: string) => {
    setLoadingDetail(true);
    setErrorMsg(null);
    try {
      const detail = await getDocumentDetail(docId);
      setSelectedDoc(detail);
    } catch (err) {
      setErrorMsg(
        err instanceof Error
          ? err.message
          : "Erro ao carregar conteúdo extraído do documento."
      );
    } finally {
      setLoadingDetail(false);
    }
  };

  const handleClose = () => {
    setSelectedDoc(null);
    setErrorMsg(null);
    onClose();
  };

  useEffect(() => {
    if (!open || !initialPreviewDocId) return;
    let active = true;
    getDocumentDetail(initialPreviewDocId)
      .then((detail) => {
        if (active) {
          setSelectedDoc(detail);
          setErrorMsg(null);
        }
      })
      .catch((err) => {
        if (active) {
          setErrorMsg(
            err instanceof Error
              ? err.message
              : "Erro ao carregar conteúdo extraído do documento."
          );
        }
      });
    return () => {
      active = false;
    };
  }, [open, initialPreviewDocId]);

  const handleUploadFiles = async (fileList: FileList | File[]) => {
    const files = Array.from(fileList);
    if (files.length === 0) return;
    setUploading(true);
    setErrorMsg(null);
    try {
      const created = await uploadDocuments(files, conversationId);
      await onDocumentsChanged();
      if (created.length > 0) {
        for (const doc of created) {
          if (!attachedDocIds.includes(doc.id)) {
            onToggleAttach(doc);
          }
        }
        await loadDetail(created[0].id);
      }
    } catch (err) {
      setErrorMsg(
        err instanceof Error ? err.message : "Erro ao enviar documentos."
      );
    } finally {
      setUploading(false);
    }
  };

  const handleDelete = async (docId: string) => {
    setDeletingId(docId);
    setErrorMsg(null);
    try {
      await deleteDocument(docId);
      if (selectedDoc?.id === docId) {
        setSelectedDoc(null);
      }
      await onDocumentsChanged();
    } catch (err) {
      setErrorMsg(
        err instanceof Error ? err.message : "Não foi possível excluir o documento."
      );
    } finally {
      setDeletingId(null);
    }
  };

  const handleCopyText = async () => {
    if (!selectedDoc?.extracted_text) return;
    try {
      await navigator.clipboard.writeText(selectedDoc.extracted_text);
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    } catch {
      // ignore
    }
  };

  if (!open) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex justify-end bg-black/45 backdrop-blur-[2px]"
      onClick={handleClose}
    >
      <div
        className="w-full max-w-6xl h-full bg-[var(--bg-elevated)] border-l border-[var(--border-subtle)] shadow-2xl flex flex-col"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="flex items-center justify-between px-6 py-4 border-b border-[var(--border-subtle)]">
          <div className="flex items-center gap-3">
            <div className="w-9 h-9 rounded-2xl bg-[var(--accent-soft)] text-[var(--accent)] flex items-center justify-center">
              <FileText className="w-5 h-5" />
            </div>
            <div>
              <h2 className="font-[family-name:var(--font-display)] text-base font-semibold text-[var(--text-primary)]">
                Biblioteca de Documentos
              </h2>
              <p className="text-xs text-[var(--text-secondary)]">
                Envie arquivos .docx, .pdf, .html, .md ou .txt e anexe à conversa
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2">
            <input
              ref={fileInputRef}
              type="file"
              multiple
              accept={ACCEPTED_DOCUMENT_ACCEPT}
              className="hidden"
              onChange={(e) => {
                if (e.target.files) handleUploadFiles(e.target.files);
                e.target.value = "";
              }}
            />
            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              disabled={uploading}
              className="inline-flex items-center gap-1.5 rounded-full bg-[var(--accent)] hover:bg-[var(--accent-hover)] text-white dark:text-[var(--brand-navy)] text-xs font-medium px-4 py-2 transition-colors disabled:opacity-60"
            >
              {uploading ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
              ) : (
                <Plus className="w-3.5 h-3.5" />
              )}
              Enviar arquivos
            </button>
            <button
              type="button"
              onClick={handleClose}
              className="p-2 rounded-full text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] transition-colors"
              aria-label="Fechar biblioteca de documentos"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        {errorMsg && (
          <div className="mx-6 mt-4 rounded-2xl bg-[var(--danger-soft)] text-[var(--danger)] px-4 py-2.5 text-xs font-medium">
            {errorMsg}
          </div>
        )}

        {/* Dropzone + Split View */}
        <div className="flex-1 min-h-0 flex flex-col md:flex-row">
          {/* Lista de documentos */}
          <div
            className={`w-full md:w-80 border-b md:border-b-0 md:border-r border-[var(--border-subtle)] flex flex-col min-h-0 ${
              dragOver ? "bg-[var(--accent-soft)]" : ""
            }`}
            onDragOver={(e) => {
              e.preventDefault();
              setDragOver(true);
            }}
            onDragLeave={() => setDragOver(false)}
            onDrop={(e) => {
              e.preventDefault();
              setDragOver(false);
              if (e.dataTransfer.files?.length) {
                handleUploadFiles(e.dataTransfer.files);
              }
            }}
          >
            <div className="p-3 border-b border-[var(--border-subtle)]">
              <button
                type="button"
                onClick={() => fileInputRef.current?.click()}
                className="w-full rounded-2xl border border-dashed border-[var(--border-subtle)] hover:border-[var(--accent)] bg-[var(--bg-surface)] px-3 py-3 text-center transition-colors"
              >
                <Upload className="w-4 h-4 mx-auto text-[var(--accent)] mb-1" />
                <div className="text-xs font-medium text-[var(--text-primary)]">
                  Arraste documentos aqui ou clique
                </div>
                <div className="text-[11px] text-[var(--text-secondary)] mt-0.5">
                  DOCX, PDF, HTML, MD, TXT
                </div>
              </button>
            </div>

            <div className="flex-1 overflow-y-auto p-3 space-y-2">
              {documents.length === 0 ? (
                <div className="text-center py-10 px-4 text-xs text-[var(--text-secondary)]">
                  Nenhum documento enviado ainda.
                </div>
              ) : (
                documents.map((doc) => {
                  const isAttached = attachedDocIds.includes(doc.id);
                  const isSelected = selectedDoc?.id === doc.id;
                  return (
                    <div
                      key={doc.id}
                      className={`rounded-2xl border p-3 transition-colors ${
                        isSelected
                          ? "bg-[var(--accent-soft)] border-[var(--accent)]/50"
                          : "bg-[var(--bg-surface)] border-[var(--border-subtle)] hover:border-[var(--accent)]/30"
                      }`}
                    >
                      <div className="flex items-start justify-between gap-2">
                        <button
                          type="button"
                          onClick={() => loadDetail(doc.id)}
                          className="text-left min-w-0 flex-1"
                        >
                          <div className="text-xs font-semibold text-[var(--text-primary)] truncate">
                            {doc.filename}
                          </div>
                          <div className="mt-1 flex flex-wrap items-center gap-1.5 text-[11px] text-[var(--text-secondary)]">
                            <span className="uppercase px-1.5 py-0.5 rounded bg-[var(--bg-elevated)] border border-[var(--border-subtle)] font-mono text-[10px]">
                              {doc.file_type}
                            </span>
                            <span>{formatBytes(doc.size_bytes)}</span>
                            <span>•</span>
                            <span>{doc.char_count.toLocaleString("pt-BR")} chars</span>
                            {doc.created_at && (
                              <>
                                <span>•</span>
                                <span>{formatRelativeDate(doc.created_at)}</span>
                              </>
                            )}
                          </div>
                        </button>
                      </div>

                      {doc.preview && (
                        <p className="mt-2 text-[11px] text-[var(--text-secondary)] line-clamp-2 leading-relaxed">
                          {doc.preview}
                        </p>
                      )}

                      <div className="mt-2.5 flex items-center justify-between gap-2">
                        <button
                          type="button"
                          onClick={() => onToggleAttach(doc)}
                          className={`inline-flex items-center gap-1 rounded-full px-2.5 py-1 text-[11px] font-medium transition-colors ${
                            isAttached
                              ? "bg-[var(--accent)] text-white dark:text-[var(--brand-navy)]"
                              : "bg-[var(--bg-elevated)] border border-[var(--border-subtle)] text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                          }`}
                        >
                          <Paperclip className="w-3 h-3" />
                          {isAttached ? "Anexado" : "Anexar ao chat"}
                        </button>

                        <div className="flex items-center gap-1">
                          <button
                            type="button"
                            onClick={() => loadDetail(doc.id)}
                            className="p-1.5 rounded-full text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                            title="Visualizar texto extraído"
                          >
                            <Eye className="w-3.5 h-3.5" />
                          </button>
                          <button
                            type="button"
                            onClick={() => handleDelete(doc.id)}
                            disabled={deletingId === doc.id}
                            className="p-1.5 rounded-full text-[var(--text-secondary)] hover:bg-[var(--danger-soft)] hover:text-[var(--danger)] disabled:opacity-50"
                            title="Excluir documento"
                          >
                            {deletingId === doc.id ? (
                              <Loader2 className="w-3.5 h-3.5 animate-spin" />
                            ) : (
                              <Trash2 className="w-3.5 h-3.5" />
                            )}
                          </button>
                        </div>
                      </div>
                    </div>
                  );
                })
              )}
            </div>
          </div>

          {/* Visualizador de conteúdo extraído */}
          <div className="flex-1 flex flex-col min-h-0 bg-[var(--bg-app)]">
            {loadingDetail ? (
              <div className="flex-1 flex items-center justify-center text-sm text-[var(--text-secondary)] gap-2">
                <Loader2 className="w-4 h-4 animate-spin text-[var(--accent)]" />
                Carregando documento...
              </div>
            ) : selectedDoc ? (
              <>
                <div className="flex flex-wrap items-center justify-between gap-2 px-5 py-3 border-b border-[var(--border-subtle)] bg-[var(--bg-surface)]">
                  <div className="min-w-0">
                    <div className="text-sm font-semibold text-[var(--text-primary)] truncate">
                      {selectedDoc.filename}
                    </div>
                    <div className="text-[11px] text-[var(--text-secondary)]">
                      {selectedDoc.char_count.toLocaleString("pt-BR")} caracteres
                      extraídos
                    </div>
                  </div>
                  <div className="flex items-center gap-2 flex-wrap justify-end">
                    <div
                      role="tablist"
                      aria-label="Modo de visualização"
                      className="inline-flex rounded-full border border-[var(--border-subtle)] bg-[var(--bg-elevated)] p-0.5"
                    >
                      {(
                        [
                          ["original", "Original"],
                          ["extracted", "Texto extraído"],
                          ["raw", "Markdown bruto"],
                        ] as const
                      ).map(([key, label]) => (
                        <button
                          key={key}
                          type="button"
                          role="tab"
                          aria-selected={view === key}
                          onClick={() => setView(key)}
                          className={`rounded-full px-3 py-1 text-xs font-medium transition-colors ${
                            view === key
                              ? "bg-[var(--accent)] text-white dark:text-[var(--brand-navy)]"
                              : "text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                          }`}
                        >
                          {label}
                        </button>
                      ))}
                    </div>
                    <a
                      href={getDocumentRawUrl(selectedDoc.id)}
                      target="_blank"
                      rel="noopener noreferrer"
                      title="Abrir em nova guia"
                      className="inline-flex items-center justify-center w-7 h-7 rounded-full border border-[var(--border-subtle)] bg-[var(--bg-elevated)] text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                    >
                      <ExternalLink className="w-3.5 h-3.5" />
                    </a>
                    <a
                      href={getDocumentRawUrl(selectedDoc.id, true)}
                      download={selectedDoc.filename}
                      title="Baixar original"
                      className="inline-flex items-center justify-center w-7 h-7 rounded-full border border-[var(--border-subtle)] bg-[var(--bg-elevated)] text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                    >
                      <Download className="w-3.5 h-3.5" />
                    </a>
                    <button
                      type="button"
                      onClick={handleCopyText}
                      className="inline-flex items-center gap-1 rounded-full border border-[var(--border-subtle)] bg-[var(--bg-elevated)] px-3 py-1 text-xs font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                    >
                      {copied ? (
                        <Check className="w-3.5 h-3.5 text-[var(--success)]" />
                      ) : (
                        <Copy className="w-3.5 h-3.5" />
                      )}
                      {copied ? "Copiado" : "Copiar"}
                    </button>
                  </div>
                </div>

                {view === "original" ? (
                  <div className="flex-1 min-h-0 flex flex-col">
                    <FilePreview
                      src={getDocumentRawUrl(selectedDoc.id)}
                      downloadUrl={getDocumentRawUrl(selectedDoc.id, true)}
                      filename={selectedDoc.filename}
                    />
                  </div>
                ) : (
                  <div className="flex-1 overflow-y-auto p-5">
                    {view === "raw" ? (
                      <pre className="font-mono text-xs whitespace-pre-wrap break-words text-[var(--text-primary)] bg-[var(--bg-surface)] border border-[var(--border-subtle)] rounded-2xl p-4">
                        {selectedDoc.extracted_text}
                      </pre>
                    ) : (
                      <div className="markdown-body">
                        <ReactMarkdown remarkPlugins={[remarkGfm]}>
                          {selectedDoc.extracted_text}
                        </ReactMarkdown>
                      </div>
                    )}
                  </div>
                )}
              </>
            ) : (
              <div className="flex-1 flex flex-col items-center justify-center p-8 text-center text-[var(--text-secondary)]">
                <FileText className="w-10 h-10 mb-3 opacity-40" />
                <p className="text-sm font-medium text-[var(--text-primary)]">
                  Selecione um documento ao lado
                </p>
                <p className="text-xs mt-1 max-w-xs">
                  Veja o arquivo como ele é (PDF, Word, HTML) ou o texto que o
                  Claude lê, antes ou depois de anexá-lo à conversa.
                </p>
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
