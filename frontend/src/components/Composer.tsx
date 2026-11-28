"use client";

import React, { useEffect, useRef, useState } from "react";
import {
  AlertCircle,
  ArrowUp,
  Blocks,
  Check,
  ChevronDown,
  FilePenLine,
  FileText,
  FolderOpen,
  ListChecks,
  Loader2,
  Lock,
  Mic,
  Plug,
  Plus,
  Shield,
  ShieldAlert,
  Square,
  Upload,
  Volume2,
  X,
} from "lucide-react";
import { useVoiceInput } from "@/components/useVoiceInput";
import { ACCEPTED_DOCUMENT_ACCEPT, MODEL_OPTIONS } from "@/lib/templates";
import type {
  DocumentOut,
  PermissionMode,
  SubscriptionModelOption,
} from "@/lib/types";

interface PermissionModeOption {
  id: PermissionMode;
  label: string;
  description: string;
  icon: React.ComponentType<{ className?: string }>;
}

const PERMISSION_MODE_OPTIONS: PermissionModeOption[] = [
  {
    id: "default",
    label: "Perguntar",
    description: "Pede aprovação para edições e comandos",
    icon: Shield,
  },
  {
    id: "acceptEdits",
    label: "Aceitar edições",
    description: "Aprova edições automaticamente; pergunta comandos",
    icon: FilePenLine,
  },
  {
    id: "plan",
    label: "Modo Plano",
    description: "Somente leitura e planejamento",
    icon: ListChecks,
  },
  {
    id: "bypassPermissions",
    label: "Acesso Total",
    description: "Libera todas as ferramentas sem perguntar",
    icon: ShieldAlert,
  },
  {
    id: "dontAsk",
    label: "Restrito",
    description: "Nega automaticamente ações fora da lista segura",
    icon: Lock,
  },
];

interface ComposerProps {
  value: string;
  onChange: (value: string) => void;
  model: string;
  models?: SubscriptionModelOption[];
  onModelChange: (model: string) => void;
  permissionMode: PermissionMode;
  onPermissionModeChange: (mode: PermissionMode) => void;
  attachedDocs: DocumentOut[];
  activeSkillsPluginsCount: number;
  activeMcpCount?: number;
  isStreaming: boolean;
  uploadingDocs: boolean;
  onSend: (overrideText?: string) => void;
  onStop: () => void;
  onUploadFiles: (files: File[]) => void;
  onDetachDoc: (docId: string) => void;
  onPreviewDoc: (docId: string) => void;
  onOpenDocumentsLibrary: () => void;
  onOpenStudio: () => void;
  onOpenMcp?: () => void;
}

export function Composer({
  value,
  onChange,
  model,
  models,
  onModelChange,
  permissionMode,
  onPermissionModeChange,
  attachedDocs,
  activeSkillsPluginsCount,
  activeMcpCount = 0,
  isStreaming,
  uploadingDocs,
  onSend,
  onStop,
  onUploadFiles,
  onDetachDoc,
  onPreviewDoc,
  onOpenDocumentsLibrary,
  onOpenStudio,
  onOpenMcp,
}: ComposerProps) {
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const audioInputRef = useRef<HTMLInputElement | null>(null);
  const menuRef = useRef<HTMLDivElement | null>(null);
  const modelMenuRef = useRef<HTMLDivElement | null>(null);
  const permissionMenuRef = useRef<HTMLDivElement | null>(null);
  const valueRef = useRef(value);

  const [plusMenuOpen, setPlusMenuOpen] = useState(false);
  const [modelMenuOpen, setModelMenuOpen] = useState(false);
  const [permissionMenuOpen, setPermissionMenuOpen] = useState(false);

  useEffect(() => {
    valueRef.current = value;
  }, [value]);

  const voice = useVoiceInput({
    onTranscribed: (spoken, autoSend) => {
      const nextText = valueRef.current.trim()
        ? `${valueRef.current.trimEnd()} ${spoken}`
        : spoken;
      onChange(nextText);
      if (autoSend && nextText.trim()) {
        onSend(nextText);
      }
    },
  });

  const formatTimer = (seconds: number) => {
    const mins = Math.floor(seconds / 60);
    const secs = seconds % 60;
    return `${String(mins).padStart(2, "0")}:${String(secs).padStart(2, "0")}`;
  };

  // Auto-expansão da textarea
  useEffect(() => {
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.min(el.scrollHeight, 210)}px`;
  }, [value]);

  // Fechar popovers ao clicar fora
  useEffect(() => {
    const handleOutside = (e: MouseEvent) => {
      const target = e.target as Node;
      if (menuRef.current && !menuRef.current.contains(target)) {
        setPlusMenuOpen(false);
      }
      if (modelMenuRef.current && !modelMenuRef.current.contains(target)) {
        setModelMenuOpen(false);
      }
      if (
        permissionMenuRef.current &&
        !permissionMenuRef.current.contains(target)
      ) {
        setPermissionMenuOpen(false);
      }
    };
    document.addEventListener("mousedown", handleOutside);
    return () => document.removeEventListener("mousedown", handleOutside);
  }, []);

  const modelList: SubscriptionModelOption[] =
    models && models.length > 0 ? models : [...MODEL_OPTIONS];
  const currentModel =
    modelList.find((m) => m.id === model) || modelList[0];
  const currentPermission =
    PERMISSION_MODE_OPTIONS.find((p) => p.id === permissionMode) ||
    PERMISSION_MODE_OPTIONS[0];
  const CurrentPermissionIcon = currentPermission.icon;
  const isBypassMode = currentPermission.id === "bypassPermissions";
  const canSend = (value.trim().length > 0 || attachedDocs.length > 0) && !isStreaming;

  return (
    <div className="w-full max-w-[48rem] mx-auto px-3 sm:px-4 pb-4 pt-2">
      <div className="rounded-[28px] bg-[var(--bg-surface)] border border-[var(--border-subtle)] focus-within:border-[var(--accent)]/60 shadow-sm transition-colors px-4 pt-3 pb-2.5">
        {/* Chips de documentos anexados */}
        {attachedDocs.length > 0 && (
          <div className="flex flex-wrap gap-1.5 mb-2.5">
            {attachedDocs.map((doc) => (
              <div
                key={doc.id}
                className="inline-flex items-center gap-1.5 rounded-full bg-[var(--bg-elevated)] border border-[var(--border-subtle)] pl-2.5 pr-1.5 py-1 text-xs text-[var(--text-primary)] max-w-[240px]"
              >
                <button
                  type="button"
                  onClick={() => onPreviewDoc(doc.id)}
                  className="inline-flex items-center gap-1.5 min-w-0 hover:text-[var(--accent)] transition-colors"
                  title="Pré-visualizar conteúdo extraído"
                >
                  <FileText className="w-3.5 h-3.5 text-[var(--accent)] shrink-0" />
                  <span className="truncate font-medium">{doc.filename}</span>
                </button>
                <button
                  type="button"
                  onClick={() => onDetachDoc(doc.id)}
                  className="p-0.5 rounded-full text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                  title="Remover anexo"
                  aria-label={`Remover ${doc.filename}`}
                >
                  <X className="w-3 h-3" />
                </button>
              </div>
            ))}
          </div>
        )}

        {/* Alerta de erro de microfone/transcrição */}
        {voice.error && (
          <div className="mb-2 flex items-center justify-between gap-2 rounded-2xl border border-[var(--danger)]/35 bg-[var(--danger-soft)] px-3 py-1.5 text-xs text-[var(--danger)]">
            <span className="inline-flex items-center gap-1.5 min-w-0">
              <AlertCircle className="w-3.5 h-3.5 shrink-0" />
              <span className="truncate">{voice.error}</span>
            </span>
            <button
              type="button"
              onClick={voice.clearError}
              className="p-0.5 rounded-full hover:bg-black/10 dark:hover:bg-white/10 shrink-0"
              aria-label="Fechar alerta de áudio"
              title="Fechar"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
        )}

        {/* Textarea auto-expansível */}
        <textarea
          ref={textareaRef}
          rows={1}
          value={value}
          onChange={(e) => onChange(e.target.value)}
          onKeyDown={(e) => {
            if (
              e.key === "Enter" &&
              !e.shiftKey &&
              !e.nativeEvent.isComposing
            ) {
              e.preventDefault();
              if (canSend) onSend();
            }
          }}
          placeholder="Peça por texto, clique no microfone para falar ou anexe documentos/áudios..."
          className="w-full resize-none bg-transparent text-[15px] leading-relaxed text-[var(--text-primary)] placeholder:text-[var(--text-secondary)]/70 focus:outline-none max-h-[210px] overflow-y-auto"
        />

        {/* Pílula/barra de gravação de voz ao vivo */}
        {voice.status === "recording" && (
          <div className="mt-2 flex flex-wrap items-center justify-between gap-2 rounded-2xl border border-red-500/30 bg-red-500/8 px-3 py-2">
            <div className="flex items-center gap-2.5 min-w-0 flex-1">
              <span className="relative flex h-2.5 w-2.5 shrink-0">
                <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-red-500 opacity-75" />
                <span className="relative inline-flex rounded-full h-2.5 w-2.5 bg-red-500" />
              </span>
              <span className="font-mono text-xs font-semibold tabular-nums text-[var(--text-primary)] shrink-0">
                {formatTimer(voice.elapsedSeconds)}
              </span>
              <div
                className="flex items-center gap-0.5 h-5 shrink-0"
                aria-hidden="true"
              >
                {voice.levels.map((lvl, idx) => (
                  <span
                    key={idx}
                    className="w-1 rounded-full bg-[var(--accent)] transition-[height] duration-75"
                    style={{ height: `${Math.max(3, Math.round(lvl * 18))}px` }}
                  />
                ))}
              </div>
              {voice.liveTranscript && (
                <span className="text-xs text-[var(--text-secondary)] truncate italic">
                  &ldquo;{voice.liveTranscript}&rdquo;
                </span>
              )}
            </div>

            <div className="flex items-center gap-1.5 shrink-0">
              <button
                type="button"
                onClick={voice.cancelRecording}
                className="inline-flex items-center gap-1 rounded-full border border-[var(--border-subtle)] bg-[var(--bg-elevated)] hover:bg-[var(--bg-hover)] px-2.5 py-1 text-[11px] font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)] transition-colors"
                title="Cancelar gravação"
                aria-label="Cancelar gravação"
              >
                <X className="w-3.5 h-3.5" />
                <span className="hidden sm:inline">Cancelar</span>
              </button>
              <button
                type="button"
                onClick={() => void voice.stopRecording({ autoSend: false })}
                className="inline-flex items-center gap-1 rounded-full border border-[var(--accent)]/40 bg-[var(--accent-soft)] hover:opacity-90 px-2.5 py-1 text-[11px] font-medium text-[var(--accent)] transition-opacity"
                title="Transcrever para texto"
                aria-label="Transcrever para texto"
              >
                <Check className="w-3.5 h-3.5" />
                <span className="hidden sm:inline">Transcrever</span>
              </button>
              <button
                type="button"
                onClick={() => void voice.stopRecording({ autoSend: true })}
                className="inline-flex items-center gap-1 rounded-full bg-[var(--accent)] hover:bg-[var(--accent-hover)] text-white dark:text-[var(--brand-navy)] px-2.5 py-1 text-[11px] font-semibold transition-colors shadow-xs"
                title="Enviar áudio"
                aria-label="Enviar áudio"
              >
                <ArrowUp className="w-3.5 h-3.5" />
                <span className="hidden sm:inline">Enviar</span>
              </button>
            </div>
          </div>
        )}

        {/* Barra inferior de ações */}
        <div className="mt-2 flex items-center justify-between gap-2">
          <div className="flex items-center gap-1.5 flex-wrap">
            {/* Botão + Upload / Biblioteca */}
            <div className="relative" ref={menuRef}>
              <input
                ref={fileInputRef}
                type="file"
                multiple
                accept={ACCEPTED_DOCUMENT_ACCEPT}
                className="hidden"
                onChange={(e) => {
                  if (e.target.files?.length) {
                    onUploadFiles(Array.from(e.target.files));
                  }
                  e.target.value = "";
                }}
              />
              <input
                ref={audioInputRef}
                type="file"
                multiple
                accept="audio/*,.mp3,.wav,.m4a,.webm,.ogg,.flac,.aac"
                className="hidden"
                onChange={(e) => {
                  if (e.target.files?.length) {
                    onUploadFiles(Array.from(e.target.files));
                  }
                  e.target.value = "";
                }}
              />
              <button
                type="button"
                onClick={() => setPlusMenuOpen((prev) => !prev)}
                disabled={uploadingDocs}
                className="w-9 h-9 rounded-full flex items-center justify-center text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] transition-colors disabled:opacity-50"
                title="Anexar documentos ou áudios"
                aria-label="Anexar documentos ou áudios"
              >
                {uploadingDocs ? (
                  <Loader2 className="w-4 h-4 animate-spin text-[var(--accent)]" />
                ) : (
                  <Plus className="w-4.5 h-4.5" />
                )}
              </button>

              {plusMenuOpen && (
                <div className="absolute bottom-11 left-0 z-30 w-68 rounded-2xl bg-[var(--bg-elevated)] border border-[var(--border-subtle)] shadow-xl p-1.5">
                  <button
                    type="button"
                    onClick={() => {
                      setPlusMenuOpen(false);
                      fileInputRef.current?.click();
                    }}
                    className="w-full flex items-center gap-2.5 rounded-xl px-3 py-2 text-left text-xs font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                  >
                    <Upload className="w-4 h-4 text-[var(--accent)] shrink-0" />
                    <div>
                      <div>Enviar do computador</div>
                      <div className="text-[11px] font-normal text-[var(--text-secondary)]">
                        DOCX, PDF, HTML, MD, TXT ou Áudio
                      </div>
                    </div>
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setPlusMenuOpen(false);
                      audioInputRef.current?.click();
                    }}
                    className="w-full flex items-center gap-2.5 rounded-xl px-3 py-2 text-left text-xs font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                  >
                    <Volume2 className="w-4 h-4 text-[var(--accent)] shrink-0" />
                    <div>
                      <div>Enviar arquivo de áudio</div>
                      <div className="text-[11px] font-normal text-[var(--text-secondary)]">
                        MP3, WAV, M4A, WEBM, OGG
                      </div>
                    </div>
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setPlusMenuOpen(false);
                      onOpenDocumentsLibrary();
                    }}
                    className="w-full flex items-center gap-2.5 rounded-xl px-3 py-2 text-left text-xs font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                  >
                    <FolderOpen className="w-4 h-4 text-[var(--text-secondary)] shrink-0" />
                    <div>
                      <div>Biblioteca de Documentos</div>
                      <div className="text-[11px] font-normal text-[var(--text-secondary)]">
                        Reutilizar arquivos já enviados
                      </div>
                    </div>
                  </button>
                </div>
              )}
            </div>

            {/* Badge Skills / Plugins ativos */}
            <button
              type="button"
              onClick={onOpenStudio}
              className="inline-flex items-center gap-1.5 rounded-full bg-[var(--bg-elevated)] hover:bg-[var(--bg-hover)] border border-[var(--border-subtle)] px-3 py-1.5 text-xs font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)] transition-colors"
              title="Abrir Studio de Skills & Plugins"
            >
              <Blocks className="w-3.5 h-3.5 text-[var(--accent)]" />
              <span>
                {activeSkillsPluginsCount}{" "}
                {activeSkillsPluginsCount === 1 ? "ativo" : "ativos"}
              </span>
            </button>

            {/* Badge Servidores MCP ativos */}
            <button
              type="button"
              onClick={onOpenMcp}
              className="inline-flex items-center gap-1.5 rounded-full bg-[var(--bg-elevated)] hover:bg-[var(--bg-hover)] border border-[var(--border-subtle)] px-3 py-1.5 text-xs font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)] transition-colors"
              title="Gerenciar Servidores MCP"
            >
              <Plug className="w-3.5 h-3.5 text-[var(--accent)]" />
              <span>
                {activeMcpCount} {activeMcpCount === 1 ? "MCP" : "MCPs"}
              </span>
            </button>

            {/* Seletor de Modo de Permissão */}
            <div className="relative" ref={permissionMenuRef}>
              <button
                type="button"
                onClick={() => setPermissionMenuOpen((prev) => !prev)}
                title={currentPermission.description}
                className={`inline-flex items-center gap-1.5 rounded-full border px-3 py-1.5 text-xs font-medium transition-colors ${
                  isBypassMode
                    ? "bg-[var(--warning-soft)] border-[var(--warning)]/45 text-[var(--warning)] hover:opacity-90"
                    : "bg-[var(--bg-elevated)] hover:bg-[var(--bg-hover)] border-[var(--border-subtle)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                }`}
              >
                <CurrentPermissionIcon
                  className={`w-3.5 h-3.5 ${
                    isBypassMode
                      ? "text-[var(--warning)]"
                      : "text-[var(--accent)]"
                  }`}
                />
                <span>{currentPermission.label}</span>
                <ChevronDown className="w-3 h-3" />
              </button>

              {permissionMenuOpen && (
                <div className="absolute bottom-11 left-0 z-30 w-72 rounded-2xl bg-[var(--bg-elevated)] border border-[var(--border-subtle)] shadow-xl p-1.5">
                  <div className="px-3 py-1.5 text-[10px] font-semibold uppercase tracking-wider text-[var(--text-secondary)]">
                    Modo de Permissão
                  </div>
                  {PERMISSION_MODE_OPTIONS.map((opt) => {
                    const Icon = opt.icon;
                    const selected = opt.id === currentPermission.id;
                    const isOptBypass = opt.id === "bypassPermissions";
                    return (
                      <button
                        key={opt.id}
                        type="button"
                        onClick={() => {
                          onPermissionModeChange(opt.id);
                          setPermissionMenuOpen(false);
                        }}
                        className={`w-full rounded-xl px-3 py-2 text-left transition-colors flex items-start gap-2.5 ${
                          selected
                            ? isOptBypass
                              ? "bg-[var(--warning-soft)] text-[var(--text-primary)]"
                              : "bg-[var(--accent-soft)] text-[var(--text-primary)]"
                            : "hover:bg-[var(--bg-hover)] text-[var(--text-primary)]"
                        }`}
                      >
                        <Icon
                          className={`w-4 h-4 shrink-0 mt-0.5 ${
                            isOptBypass
                              ? "text-[var(--warning)]"
                              : "text-[var(--accent)]"
                          }`}
                        />
                        <div className="flex-1 min-w-0">
                          <div className="flex items-center justify-between gap-2">
                            <span
                              className={`text-xs font-semibold ${
                                isOptBypass && selected
                                  ? "text-[var(--warning)]"
                                  : ""
                              }`}
                            >
                              {opt.label}
                            </span>
                            {selected && (
                              <Check
                                className={`w-3.5 h-3.5 shrink-0 ${
                                  isOptBypass
                                    ? "text-[var(--warning)]"
                                    : "text-[var(--accent)]"
                                }`}
                              />
                            )}
                          </div>
                          <div className="text-[11px] text-[var(--text-secondary)] leading-snug">
                            {opt.description}
                          </div>
                        </div>
                      </button>
                    );
                  })}
                </div>
              )}
            </div>
          </div>

          <div className="flex items-center gap-2">
            {/* Seletor de Modelo */}
            <div className="relative" ref={modelMenuRef}>
              <button
                type="button"
                onClick={() => setModelMenuOpen((prev) => !prev)}
                className="inline-flex items-center gap-1 rounded-full px-3 py-1.5 text-xs font-medium text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] transition-colors"
              >
                <span>{currentModel.label}</span>
                <ChevronDown className="w-3.5 h-3.5" />
              </button>

              {modelMenuOpen && (
                <div className="absolute bottom-10 right-0 z-30 w-64 max-h-80 overflow-y-auto rounded-2xl bg-[var(--bg-elevated)] border border-[var(--border-subtle)] shadow-xl p-1.5">
                  {modelList.map((opt) => {
                    const selected = opt.id === currentModel.id;
                    return (
                      <button
                        key={opt.id}
                        type="button"
                        onClick={() => {
                          onModelChange(opt.id);
                          setModelMenuOpen(false);
                        }}
                        className={`w-full flex items-center justify-between gap-2 rounded-xl px-3 py-2 text-left transition-colors ${
                          selected
                            ? "bg-[var(--accent-soft)] text-[var(--text-primary)]"
                            : "hover:bg-[var(--bg-hover)] text-[var(--text-primary)]"
                        }`}
                      >
                        <div className="min-w-0">
                          <div className="text-xs font-semibold truncate">
                            {opt.label}
                          </div>
                          <div className="text-[11px] text-[var(--text-secondary)]">
                            {opt.description}
                          </div>
                        </div>
                        {selected && (
                          <Check className="w-3.5 h-3.5 text-[var(--accent)] shrink-0" />
                        )}
                      </button>
                    );
                  })}
                </div>
              )}
            </div>

            {/* Controle de Voz / Microfone */}
            {voice.status === "idle" ? (
              <button
                type="button"
                onClick={() => void voice.startRecording()}
                disabled={isStreaming}
                className="w-9 h-9 rounded-full flex items-center justify-center text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--accent)] transition-colors disabled:opacity-45 disabled:cursor-not-allowed"
                title="Gravar mensagem de voz"
                aria-label="Gravar mensagem de voz"
              >
                <Mic className="w-4 h-4" />
              </button>
            ) : voice.status === "transcribing" ? (
              <span className="inline-flex items-center gap-1.5 rounded-full border border-[var(--border-subtle)] bg-[var(--bg-elevated)] px-3 py-1.5 text-xs font-medium text-[var(--text-secondary)]">
                <Loader2 className="w-3.5 h-3.5 animate-spin text-[var(--accent)]" />
                <span>Transcrevendo...</span>
              </span>
            ) : null}

            {/* Botão Enviar / Parar */}
            {isStreaming ? (
              <button
                type="button"
                onClick={onStop}
                className="w-9 h-9 rounded-full bg-[var(--text-primary)] text-[var(--bg-app)] flex items-center justify-center hover:opacity-90 transition-opacity"
                title="Parar geração"
                aria-label="Parar geração"
              >
                <Square className="w-3.5 h-3.5 fill-current" />
              </button>
            ) : (
              <button
                type="button"
                onClick={() => onSend()}
                disabled={!canSend}
                className={`w-9 h-9 rounded-full flex items-center justify-center transition-all ${
                  canSend
                    ? "bg-[var(--accent)] hover:bg-[var(--accent-hover)] text-white dark:text-[var(--brand-navy)] shadow-xs"
                    : "bg-[var(--bg-elevated)] text-[var(--text-secondary)]/45 border border-[var(--border-subtle)] cursor-not-allowed"
                }`}
                title="Enviar mensagem (Enter)"
                aria-label="Enviar mensagem"
              >
                <ArrowUp className="w-4 h-4" />
              </button>
            )}
          </div>
        </div>
      </div>

      <p className="mt-2 text-center text-[11px] text-[var(--text-secondary)]/80">
        Claude pode cometer erros. Verifique informações críticas e resultados de scripts.
      </p>
    </div>
  );
}
