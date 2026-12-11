"use client";

import React, { useEffect, useMemo, useState } from "react";
import ReactMarkdown from "react-markdown";
import { FilePreview } from "@/components/FilePreview";
import remarkGfm from "remark-gfm";
import {
  Check,
  Code2,
  Copy,
  Download,
  ExternalLink,
  Eye,
  FileCode2,
  FileSpreadsheet,
  FileText,
  Globe,
  Image as ImageIcon,
  Loader2,
  Maximize2,
  Minimize2,
  Presentation,
  RefreshCw,
  Save,
  Trash2,
  Volume2,
  X,
} from "lucide-react";
import {
  getArtifactDetail,
  getArtifactRawUrl,
  updateArtifact,
} from "@/lib/api";
import { formatBytes } from "@/lib/templates";
import type { ArtifactDetailOut, ArtifactOut } from "@/lib/types";

interface ArtifactPanelProps {
  open: boolean;
  artifacts: ArtifactOut[];
  selectedArtifactId: string | null;
  fullscreen: boolean;
  onSelectArtifact: (artifactId: string) => void;
  onToggleFullscreen: () => void;
  onClose: () => void;
  onArtifactUpdated?: (artifact: ArtifactDetailOut) => void;
  onDeleteArtifact?: (artifactId: string) => Promise<void>;
  readOnly?: boolean;
}

type PanelMode = "preview" | "code";

const PREVIEWABLE_TYPES = new Set([
  "html",
  "svg",
  "markdown",
  "document",
  "csv",
  "pdf",
  "image",
  "audio",
]);

const CODE_TOGGLEABLE_TYPES = new Set([
  "html",
  "svg",
  "markdown",
  "document",
  "csv",
]);

function parseCsvRows(text: string): string[][] {
  const firstLine = text.split(/\r?\n/)[0] || "";
  const commaCount = (firstLine.match(/,/g) || []).length;
  const semiCount = (firstLine.match(/;/g) || []).length;
  const delimiter = semiCount > commaCount ? ";" : ",";

  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let inQuotes = false;

  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    const next = text[i + 1];

    if (inQuotes) {
      if (ch === '"' && next === '"') {
        field += '"';
        i += 1;
      } else if (ch === '"') {
        inQuotes = false;
      } else {
        field += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === delimiter) {
      row.push(field);
      field = "";
    } else if (ch === "\r" && next === "\n") {
      row.push(field);
      rows.push(row);
      row = [];
      field = "";
      i += 1;
    } else if (ch === "\n" || ch === "\r") {
      row.push(field);
      rows.push(row);
      row = [];
      field = "";
    } else {
      field += ch;
    }
  }

  if (field.length > 0 || row.length > 0) {
    row.push(field);
    rows.push(row);
  }

  return rows.filter((r) => r.some((cell) => cell.trim().length > 0));
}

function getArtifactTypeIcon(type: string, className = "w-3.5 h-3.5 shrink-0") {
  switch (type) {
    case "html":
      return <Globe className={`${className} text-[var(--accent)]`} />;
    case "presentation":
      return <Presentation className={`${className} text-orange-500`} />;
    case "spreadsheet":
    case "csv":
      return <FileSpreadsheet className={`${className} text-emerald-500`} />;
    case "image":
    case "svg":
      return <ImageIcon className={`${className} text-[var(--accent)]`} />;
    case "audio":
      return <Volume2 className={`${className} text-[var(--accent)]`} />;
    case "markdown":
    case "document":
    case "pdf":
      return <FileText className={`${className} text-[var(--accent)]`} />;
    default:
      return <FileCode2 className={`${className} text-[var(--accent)]`} />;
  }
}

export function ArtifactPanel({
  open,
  artifacts,
  selectedArtifactId,
  fullscreen,
  onSelectArtifact,
  onToggleFullscreen,
  onClose,
  onArtifactUpdated,
  onDeleteArtifact,
  readOnly = false,
}: ArtifactPanelProps) {
  const [detail, setDetail] = useState<ArtifactDetailOut | null>(null);
  const [errorState, setErrorState] = useState<{
    id: string;
    message: string;
  } | null>(null);
  const [mode, setMode] = useState<PanelMode>("preview");
  const [editedContent, setEditedContent] = useState<string>("");
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [iframeKey, setIframeKey] = useState(0);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [deletingId, setDeletingId] = useState<string | null>(null);

  const selectedSummary = useMemo(
    () => artifacts.find((a) => a.id === selectedArtifactId) || null,
    [artifacts, selectedArtifactId]
  );

  // Carrega detalhes do artefato selecionado
  useEffect(() => {
    if (!open || !selectedArtifactId) return;
    let active = true;

    getArtifactDetail(selectedArtifactId)
      .then((res) => {
        if (!active) return;
        setDetail(res);
        setEditedContent(res.content ?? "");
        setMode(PREVIEWABLE_TYPES.has(res.artifact_type) ? "preview" : "code");
        setErrorState(null);
        setSaveError(null);
      })
      .catch((err) => {
        if (!active) return;
        setErrorState({
          id: selectedArtifactId,
          message:
            err instanceof Error
              ? err.message
              : "Não foi possível carregar o artefato.",
        });
      });

    return () => {
      active = false;
    };
  }, [open, selectedArtifactId]);

  // Atalho Esc para sair da tela inteira
  useEffect(() => {
    if (!open || !fullscreen) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        onToggleFullscreen();
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [open, fullscreen, onToggleFullscreen]);

  const activeDetail =
    selectedArtifactId && detail?.id === selectedArtifactId ? detail : null;
  const errorMsg =
    saveError ||
    (selectedArtifactId && errorState?.id === selectedArtifactId
      ? errorState.message
      : null);
  const loading = Boolean(
    open &&
      selectedArtifactId &&
      activeDetail === null &&
      errorState?.id !== selectedArtifactId
  );
  const activeType =
    activeDetail?.artifact_type || selectedSummary?.artifact_type || "code";
  const activeTitle =
    activeDetail?.title ||
    selectedSummary?.title ||
    selectedSummary?.filename ||
    "Artefato";
  const activeFilename =
    activeDetail?.filename || selectedSummary?.filename || "";

  const isBinaryFile =
    Boolean(activeDetail?.is_binary) ||
    activeType === "presentation" ||
    activeType === "spreadsheet" ||
    activeType === "binary";
  const hasCodeToggle = !isBinaryFile && CODE_TOGGLEABLE_TYPES.has(activeType);
  const canEditText =
    !readOnly &&
    !isBinaryFile &&
    activeDetail !== null &&
    activeDetail.content !== null;
  const isDirty =
    activeDetail !== null &&
    activeDetail.content !== null &&
    editedContent !== activeDetail.content;

  const csvRows = useMemo(() => {
    if (activeType !== "csv") return [];
    const source = isDirty ? editedContent : activeDetail?.content ?? "";
    if (!source) return [];
    return parseCsvRows(source);
  }, [activeType, isDirty, editedContent, activeDetail]);

  const handleSave = async () => {
    if (!activeDetail || !canEditText || !isDirty) return;
    setSaving(true);
    setSaveError(null);
    try {
      const updated = await updateArtifact(activeDetail.id, {
        content: editedContent,
      });
      setDetail(updated);
      setEditedContent(updated.content ?? editedContent);
      setIframeKey((k) => k + 1);
      onArtifactUpdated?.(updated);
    } catch (err) {
      setSaveError(
        err instanceof Error
          ? err.message
          : "Falha ao salvar alterações no artefato."
      );
    } finally {
      setSaving(false);
    }
  };

  const handleCopy = async () => {
    const content = isDirty ? editedContent : activeDetail?.content;
    if (!content) return;
    try {
      await navigator.clipboard.writeText(content);
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    } catch {
      // ignore
    }
  };

  const selectedArtifact = selectedSummary || activeDetail;
  const isConfirmingDelete = Boolean(
    selectedArtifact && confirmDeleteId === selectedArtifact.id
  );
  const isDeletingArtifact = Boolean(
    selectedArtifact && deletingId === selectedArtifact.id
  );

  const handleConfirmDelete = async () => {
    if (!selectedArtifact || !onDeleteArtifact) return;
    setDeletingId(selectedArtifact.id);
    try {
      await onDeleteArtifact(selectedArtifact.id);
      setConfirmDeleteId(null);
    } catch (err) {
      setSaveError(
        err instanceof Error
          ? err.message
          : "Falha ao excluir o artefato."
      );
    } finally {
      setDeletingId(null);
    }
  };

  if (!open) return null;

  const containerClass = fullscreen
    ? "fixed inset-0 z-50 bg-[var(--bg-app)] flex flex-col"
    : "fixed inset-0 z-40 md:static md:z-auto md:w-[46%] md:min-w-[400px] md:max-w-[740px] md:border-l border-[var(--border-subtle)] bg-[var(--bg-app)] flex flex-col h-full shrink-0";

  const showNonPreviewableBinary =
    isBinaryFile &&
    activeType !== "pdf" &&
    activeType !== "image" &&
    activeType !== "audio";
  const showPreview =
    !showNonPreviewableBinary &&
    mode === "preview" &&
    PREVIEWABLE_TYPES.has(activeType);

  return (
    <aside
      className={containerClass}
      aria-label="Visualizador Integrado de Artefatos"
    >
      {/* Header do Painel */}
      <div className="shrink-0 border-b border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3.5 py-2.5 space-y-2">
        <div className="flex items-center justify-between gap-2">
          {/* Seletor de artefatos */}
          <div className="flex items-center gap-2 min-w-0 flex-1">
            {artifacts.length > 3 ? (
              <div className="flex items-center gap-2 min-w-0 flex-1">
                {getArtifactTypeIcon(activeType)}
                <select
                  value={selectedArtifactId || ""}
                  onChange={(e) => onSelectArtifact(e.target.value)}
                  className="min-w-0 flex-1 max-w-xs rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-elevated)] px-2.5 py-1.5 text-xs font-medium text-[var(--text-primary)] focus:outline-none focus:border-[var(--accent)]"
                  aria-label="Selecionar artefato"
                >
                  {artifacts.map((art) => (
                    <option key={art.id} value={art.id}>
                      {art.title || art.filename}
                    </option>
                  ))}
                </select>
              </div>
            ) : artifacts.length > 1 ? (
              <div className="flex items-center gap-1 overflow-x-auto no-scrollbar min-w-0">
                {artifacts.map((art) => {
                  const active = art.id === selectedArtifactId;
                  return (
                    <button
                      key={art.id}
                      type="button"
                      onClick={() => onSelectArtifact(art.id)}
                      className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-xs font-medium transition-colors shrink-0 max-w-[170px] ${
                        active
                          ? "bg-[var(--accent-soft)] text-[var(--accent)] border border-[var(--accent)]/40"
                          : "bg-[var(--bg-elevated)] text-[var(--text-secondary)] border border-[var(--border-subtle)] hover:text-[var(--text-primary)]"
                      }`}
                      title={art.title || art.filename}
                    >
                      {getArtifactTypeIcon(art.artifact_type)}
                      <span className="truncate">
                        {art.title || art.filename}
                      </span>
                    </button>
                  );
                })}
              </div>
            ) : (
              <div className="flex items-center gap-2 min-w-0">
                {getArtifactTypeIcon(activeType)}
                <div className="min-w-0">
                  <div className="text-xs font-semibold text-[var(--text-primary)] truncate">
                    {activeTitle}
                  </div>
                  {activeFilename && activeFilename !== activeTitle && (
                    <div className="text-[11px] text-[var(--text-secondary)] truncate font-mono">
                      {activeFilename}
                    </div>
                  )}
                </div>
              </div>
            )}
          </div>

          {/* Botões de ação */}
          <div className="flex items-center gap-1 shrink-0">
            {hasCodeToggle && (
              <div className="inline-flex items-center rounded-full bg-[var(--bg-elevated)] border border-[var(--border-subtle)] p-0.5 mr-1">
                <button
                  type="button"
                  onClick={() => setMode("preview")}
                  className={`inline-flex items-center gap-1 rounded-full px-2.5 py-1 text-[11px] font-medium transition-colors ${
                    mode === "preview"
                      ? "bg-[var(--accent)] text-white dark:text-[var(--brand-navy)]"
                      : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                  }`}
                >
                  <Eye className="w-3 h-3" />
                  <span className="hidden sm:inline">Visualizar</span>
                </button>
                <button
                  type="button"
                  onClick={() => setMode("code")}
                  className={`inline-flex items-center gap-1 rounded-full px-2.5 py-1 text-[11px] font-medium transition-colors ${
                    mode === "code"
                      ? "bg-[var(--accent)] text-white dark:text-[var(--brand-navy)]"
                      : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                  }`}
                >
                  <Code2 className="w-3 h-3" />
                  <span className="hidden sm:inline">Código</span>
                </button>
              </div>
            )}

            {(activeType === "html" || activeType === "pdf") && showPreview && (
              <button
                type="button"
                onClick={() => setIframeKey((k) => k + 1)}
                className="p-1.5 rounded-full text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] transition-colors"
                title="Recarregar visualização"
              >
                <RefreshCw className="w-4 h-4" />
              </button>
            )}

            {isDirty && canEditText && (
              <button
                type="button"
                onClick={handleSave}
                disabled={saving}
                className="inline-flex items-center gap-1 rounded-full bg-[var(--accent)] hover:bg-[var(--accent-hover)] text-white dark:text-[var(--brand-navy)] px-2.5 py-1 text-[11px] font-medium transition-colors disabled:opacity-60"
                title="Salvar alterações"
              >
                {saving ? (
                  <Loader2 className="w-3 h-3 animate-spin" />
                ) : (
                  <Save className="w-3 h-3" />
                )}
                <span>Salvar</span>
              </button>
            )}

            {!isBinaryFile && activeDetail?.content !== null && (
              <button
                type="button"
                onClick={handleCopy}
                className="p-1.5 rounded-full text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] transition-colors"
                title="Copiar conteúdo"
              >
                {copied ? (
                  <Check className="w-4 h-4 text-[var(--success)]" />
                ) : (
                  <Copy className="w-4 h-4" />
                )}
              </button>
            )}

            {selectedArtifactId && (
              <>
                <a
                  href={getArtifactRawUrl(selectedArtifactId, false)}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="p-1.5 rounded-full text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] transition-colors"
                  title="Abrir em nova guia"
                >
                  <ExternalLink className="w-4 h-4" />
                </a>
                <a
                  href={getArtifactRawUrl(selectedArtifactId, true)}
                  download={activeFilename || undefined}
                  className="p-1.5 rounded-full text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] transition-colors"
                  title="Baixar arquivo"
                >
                  <Download className="w-4 h-4" />
                </a>
              </>
            )}

            {!readOnly && onDeleteArtifact && selectedArtifact && (
              isConfirmingDelete ? (
                <div className="inline-flex items-center gap-1 rounded-full border border-[var(--danger)]/30 bg-[var(--danger-soft)] px-2 py-0.5 ml-0.5">
                  <span className="text-[11px] font-medium text-[var(--danger)]">
                    Excluir?
                  </span>
                  <button
                    type="button"
                    disabled={isDeletingArtifact}
                    onClick={() => void handleConfirmDelete()}
                    className="px-1.5 py-0.5 rounded-full bg-[var(--danger)] text-white text-[10px] font-semibold hover:opacity-90 disabled:opacity-50"
                  >
                    {isDeletingArtifact ? "..." : "Sim"}
                  </button>
                  <button
                    type="button"
                    disabled={isDeletingArtifact}
                    onClick={() => setConfirmDeleteId(null)}
                    className="px-1.5 py-0.5 rounded-full bg-[var(--bg-elevated)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] text-[10px] font-medium"
                  >
                    Não
                  </button>
                </div>
              ) : (
                <button
                  type="button"
                  onClick={() => setConfirmDeleteId(selectedArtifact.id)}
                  className="p-1.5 rounded-full text-[var(--text-secondary)] hover:bg-[var(--danger-soft)] hover:text-[var(--danger)] transition-colors"
                  title="Excluir artefato"
                  aria-label="Excluir artefato"
                >
                  <Trash2 className="w-4 h-4" />
                </button>
              )
            )}

            <button
              type="button"
              onClick={onToggleFullscreen}
              className="p-1.5 rounded-full text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] transition-colors"
              title={fullscreen ? "Sair da tela inteira (Esc)" : "Tela inteira"}
            >
              {fullscreen ? (
                <Minimize2 className="w-4 h-4" />
              ) : (
                <Maximize2 className="w-4 h-4" />
              )}
            </button>

            <button
              type="button"
              onClick={onClose}
              className="p-1.5 rounded-full text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] transition-colors"
              title="Fechar visualizador"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* Sub-barra de metadados */}
        {selectedSummary && (
          <div className="flex items-center justify-between gap-2 text-[11px] text-[var(--text-secondary)]">
            <div className="flex items-center gap-2 min-w-0 truncate">
              <span className="uppercase px-1.5 py-0.5 rounded bg-[var(--bg-elevated)] border border-[var(--border-subtle)] font-mono text-[10px]">
                {selectedSummary.language || selectedSummary.artifact_type}
              </span>
              <span className="truncate font-mono">
                {selectedSummary.filename}
              </span>
              <span>•</span>
              <span>{formatBytes(selectedSummary.size_bytes)}</span>
            </div>
            {readOnly && (
              <span className="px-2 py-0.5 rounded-full bg-[var(--bg-elevated)] border border-[var(--border-subtle)] text-[10px]">
                Somente leitura
              </span>
            )}
          </div>
        )}
      </div>

      {errorMsg && (
        <div className="mx-3.5 mt-2.5 rounded-xl bg-[var(--danger-soft)] text-[var(--danger)] px-3 py-2 text-xs font-medium flex items-center justify-between">
          <span>{errorMsg}</span>
          <button
            type="button"
            onClick={() => {
              setSaveError(null);
              setErrorState(null);
            }}
            className="underline ml-2"
          >
            Fechar
          </button>
        </div>
      )}

      {/* Corpo do Visualizador */}
      <div className="flex-1 min-h-0 overflow-hidden flex flex-col">
        {loading && !activeDetail ? (
          <div className="flex-1 flex items-center justify-center gap-2 text-xs text-[var(--text-secondary)]">
            <Loader2 className="w-4 h-4 animate-spin text-[var(--accent)]" />
            <span>Carregando artefato...</span>
          </div>
        ) : !selectedArtifactId ? (
          <div className="flex-1 flex flex-col items-center justify-center p-6 text-center text-[var(--text-secondary)]">
            <FileCode2 className="w-9 h-9 opacity-40 mb-2" />
            <p className="text-sm font-medium text-[var(--text-primary)]">
              Nenhum artefato selecionado
            </p>
            <p className="text-xs mt-1">
              Selecione um artefato da conversa para visualizar ou editar.
            </p>
          </div>
        ) : showNonPreviewableBinary ? (
          <div className="flex-1 flex flex-col items-center justify-center p-8 text-center">
            <div className="w-16 h-16 rounded-2xl bg-[var(--bg-surface)] border border-[var(--border-subtle)] flex items-center justify-center mb-4 shadow-xs">
              {getArtifactTypeIcon(activeType, "w-8 h-8 shrink-0")}
            </div>
            <h3 className="text-sm font-semibold text-[var(--text-primary)] max-w-sm break-words">
              {activeFilename || activeTitle}
            </h3>
            {selectedSummary && (
              <p className="text-xs text-[var(--text-secondary)] mt-1">
                {selectedSummary.language || selectedSummary.artifact_type} •{" "}
                {formatBytes(selectedSummary.size_bytes)}
              </p>
            )}
            <p className="text-xs text-[var(--text-secondary)] mt-3 max-w-xs leading-relaxed">
              Este arquivo é um documento binário e deve ser baixado para visualização completa.
            </p>
            {selectedArtifactId && (
              <a
                href={getArtifactRawUrl(selectedArtifactId, true)}
                download={activeFilename || undefined}
                className="mt-5 inline-flex items-center gap-2 rounded-full bg-[var(--accent)] hover:bg-[var(--accent-hover)] text-white dark:text-[var(--brand-navy)] px-5 py-2 text-xs font-semibold transition-colors shadow-xs"
              >
                <Download className="w-4 h-4" />
                <span>Baixar arquivo</span>
              </a>
            )}
          </div>
        ) : showPreview ? (
          activeType === "html" ? (
            <iframe
              key={`${selectedArtifactId}-${iframeKey}`}
              src={getArtifactRawUrl(selectedArtifactId)}
              title={activeTitle}
              className="w-full h-full border-0 bg-white"
            />
          ) : activeType === "pdf" ? (
            <iframe
              key={`${selectedArtifactId}-${iframeKey}`}
              src={getArtifactRawUrl(selectedArtifactId)}
              title={activeTitle}
              className="w-full h-full border-0 bg-white"
            />
          ) : activeType === "audio" ? (
            <div className="flex-1 flex flex-col items-center justify-center p-8 text-center bg-[var(--bg-surface)]/30">
              <div className="w-16 h-16 rounded-2xl bg-[var(--accent-soft)] border border-[var(--accent)]/25 flex items-center justify-center mb-4 shadow-xs">
                <Volume2 className="w-8 h-8 text-[var(--accent)]" />
              </div>
              <h3 className="text-sm font-semibold text-[var(--text-primary)] max-w-md break-words">
                {activeTitle}
              </h3>
              {selectedArtifact && (
                <p className="text-xs text-[var(--text-secondary)] mt-1 font-mono">
                  {selectedArtifact.filename} •{" "}
                  {formatBytes(selectedArtifact.size_bytes)}
                </p>
              )}
              <div className="w-full max-w-md mt-5 rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-elevated)] p-4 shadow-xs">
                <audio
                  key={`${selectedArtifactId}-${iframeKey}`}
                  controls
                  src={getArtifactRawUrl(selectedArtifactId)}
                  className="w-full max-w-md"
                />
              </div>
              <a
                href={getArtifactRawUrl(selectedArtifactId, true)}
                download={activeFilename || undefined}
                className="mt-5 inline-flex items-center gap-2 rounded-full bg-[var(--accent)] hover:bg-[var(--accent-hover)] text-white dark:text-[var(--brand-navy)] px-5 py-2 text-xs font-semibold transition-colors shadow-xs"
              >
                <Download className="w-4 h-4" />
                <span>Baixar áudio</span>
              </a>
            </div>
          ) : activeType === "svg" || activeType === "image" ? (
            <div className="flex-1 overflow-auto flex items-center justify-center p-6 bg-[var(--bg-surface)]/40">
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img
                key={`${selectedArtifactId}-${iframeKey}`}
                src={getArtifactRawUrl(selectedArtifactId)}
                alt={activeTitle}
                className="max-w-full max-h-full object-contain rounded-xl border border-[var(--border-subtle)] bg-white p-2 shadow-sm"
              />
            </div>
          ) : activeType === "document" &&
            (activeFilename || "").toLowerCase().endsWith(".docx") ? (
            // Word como ele é (páginas, fontes, tabelas, imagens), não o texto extraído.
            <FilePreview
              key={`${selectedArtifactId}-${iframeKey}`}
              src={getArtifactRawUrl(selectedArtifactId)}
              downloadUrl={getArtifactRawUrl(selectedArtifactId, true)}
              filename={activeFilename || activeTitle}
              kind="docx"
            />
          ) : activeType === "markdown" || activeType === "document" ? (
            <div className={`flex-1 overflow-y-auto ${fullscreen ? "px-6 py-8 md:px-12" : "p-6"}`}>
              {/* Em tela cheia o texto usa quase toda a largura (tabelas largas cabem sem rolar). */}
              <div className={`markdown-body mx-auto ${fullscreen ? "max-w-[1400px]" : "max-w-3xl"}`}>
                <ReactMarkdown remarkPlugins={[remarkGfm]}>
                  {isDirty ? editedContent : activeDetail?.content ?? ""}
                </ReactMarkdown>
              </div>
            </div>
          ) : activeType === "csv" ? (
            <div className="flex-1 overflow-auto p-4">
              {csvRows.length === 0 ? (
                <div className="text-xs text-[var(--text-secondary)] text-center py-8">
                  Planilha CSV vazia.
                </div>
              ) : (
                <div className="rounded-2xl border border-[var(--border-subtle)] overflow-auto bg-[var(--bg-elevated)]">
                  <table className="w-full border-collapse text-xs">
                    <thead className="bg-[var(--bg-surface)] sticky top-0">
                      <tr>
                        {csvRows[0].map((header, idx) => (
                          <th
                            key={`h-${idx}`}
                            className="border-b border-r last:border-r-0 border-[var(--border-subtle)] px-3 py-2 text-left font-semibold text-[var(--text-primary)] whitespace-nowrap"
                          >
                            {header}
                          </th>
                        ))}
                      </tr>
                    </thead>
                    <tbody>
                      {csvRows.slice(1).map((row, rIdx) => (
                        <tr
                          key={`r-${rIdx}`}
                          className="border-b last:border-b-0 border-[var(--border-subtle)] hover:bg-[var(--bg-hover)]"
                        >
                          {csvRows[0].map((_, cIdx) => (
                            <td
                              key={`c-${rIdx}-${cIdx}`}
                              className="border-r last:border-r-0 border-[var(--border-subtle)] px-3 py-1.5 text-[var(--text-primary)] whitespace-nowrap"
                            >
                              {row[cIdx] ?? ""}
                            </td>
                          ))}
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          ) : null
        ) : (
          /* Modo Código / Editor Inline */
          <div className="flex-1 min-h-0 flex flex-col bg-[var(--bg-code-block)]">
            {isBinaryFile ? (
              <div className="flex-1 flex flex-col items-center justify-center p-6 text-center text-[var(--text-secondary)]">
                <p className="text-sm font-medium text-[var(--text-primary)]">
                  Arquivo binário
                </p>
                <p className="text-xs mt-1">
                  Use os botões acima para abrir em nova guia ou baixar o
                  arquivo.
                </p>
              </div>
            ) : (
              <textarea
                value={editedContent}
                onChange={(e) => setEditedContent(e.target.value)}
                readOnly={!canEditText}
                spellCheck={false}
                className="flex-1 w-full h-full resize-none bg-transparent p-4 font-mono text-xs leading-relaxed text-[var(--text-primary)] focus:outline-none"
                aria-label="Editor de código do artefato"
              />
            )}
          </div>
        )}
      </div>
    </aside>
  );
}
