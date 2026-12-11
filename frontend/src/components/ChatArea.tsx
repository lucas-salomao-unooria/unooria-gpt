"use client";

import React, { useEffect, useRef, useState } from "react";
import { withBasePath } from "@/lib/basePath";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import {
  AlertCircle,
  Blocks,
  Brain,
  Check,
  ChevronDown,
  ChevronRight,
  Copy,
  ExternalLink,
  Eye,
  FileCode2,
  FileSearch,
  FileText,
  FolderKanban,
  Loader2,
  Lock,
  Maximize2,
  PanelRightOpen,
  Rocket,
  ShieldAlert,
  Sparkles,
  Terminal,
  Upload,
  Volume2,
  Wrench,
} from "lucide-react";
import { PermissionPromptCard } from "@/components/PermissionPromptCard";
import { useTheme } from "@/components/ThemeProvider";
import { getArtifactRawUrl } from "@/lib/api";
import { formatBytes } from "@/lib/templates";
import type {
  ArtifactOut,
  MessageAttachment,
  MessageOut,
  PermissionDecision,
  PermissionRequestItem,
  ProjectSummaryOut,
  ToolCallItem,
} from "@/lib/types";

interface ChatAreaProps {
  messages: MessageOut[];
  isStreaming: boolean;
  artifacts?: ArtifactOut[];
  permissionRequests?: PermissionRequestItem[];
  activeProject?: ProjectSummaryOut | null;
  readOnly?: boolean;
  onSelectSuggestion: (prompt: string, action?: "upload" | "studio") => void;
  onDropFiles: (files: File[]) => void;
  onOpenSubscription: () => void;
  onOpenArtifact?: (artifact: ArtifactOut, fullscreen?: boolean) => void;
  onCreateArtifactFromCode?: (code: string, language: string) => void;
  onResolvePermission?: (
    requestId: string,
    decision: PermissionDecision,
    message?: string,
    answers?: Record<string, string>
  ) => Promise<void>;
}

function getToolIcon(name: string) {
  const lower = name.toLowerCase();
  if (lower.includes("bash") || lower.includes("powershell") || lower.includes("shell")) {
    return <Terminal className="w-3.5 h-3.5 text-[var(--accent)]" />;
  }
  if (lower.includes("skill")) {
    return <Sparkles className="w-3.5 h-3.5 text-[var(--accent)]" />;
  }
  if (lower.includes("read") || lower.includes("grep") || lower.includes("glob")) {
    return <FileSearch className="w-3.5 h-3.5 text-[var(--accent)]" />;
  }
  return <Wrench className="w-3.5 h-3.5 text-[var(--accent)]" />;
}

function ThinkingAccordion({
  thinking,
  streaming,
}: {
  thinking: string;
  streaming: boolean;
}) {
  const [expanded, setExpanded] = useState(false);

  return (
    <div className="mb-3 rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] overflow-hidden">
      <button
        type="button"
        onClick={() => setExpanded((prev) => !prev)}
        className="w-full flex items-center justify-between px-3.5 py-2 text-xs font-medium text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] transition-colors"
      >
        <span className="inline-flex items-center gap-2">
          <Brain
            className={`w-3.5 h-3.5 text-[var(--accent)] ${
              streaming ? "animate-pulse" : ""
            }`}
          />
          <span>Raciocínio do Claude</span>
          {streaming && (
            <span className="text-[11px] text-[var(--accent)]">
              pensando...
            </span>
          )}
        </span>
        {expanded ? (
          <ChevronDown className="w-3.5 h-3.5" />
        ) : (
          <ChevronRight className="w-3.5 h-3.5" />
        )}
      </button>

      {expanded && (
        <div className="px-4 py-3 border-t border-[var(--border-subtle)] text-xs leading-relaxed text-[var(--text-secondary)] whitespace-pre-wrap font-mono max-h-72 overflow-y-auto bg-[var(--bg-app)]/50">
          {thinking}
        </div>
      )}
    </div>
  );
}

function ToolCallCard({ tool }: { tool: ToolCallItem }) {
  const [expanded, setExpanded] = useState(false);
  const isError = Boolean(tool.is_error);
  const isRunning = tool.status === "running" && tool.result === undefined;

  return (
    <div className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] overflow-hidden">
      <button
        type="button"
        onClick={() => setExpanded((prev) => !prev)}
        className="w-full flex items-center justify-between gap-2 px-3.5 py-2 text-xs hover:bg-[var(--bg-hover)] transition-colors"
      >
        <div className="flex items-center gap-2 min-w-0">
          {getToolIcon(tool.name)}
          <span className="font-mono font-medium text-[var(--text-primary)] truncate">
            {tool.name}
          </span>
          {isRunning ? (
            <span className="inline-flex items-center gap-1 rounded-full bg-[var(--accent-soft)] text-[var(--accent)] px-2 py-0.5 text-[10px] font-medium">
              <Loader2 className="w-2.5 h-2.5 animate-spin" />
              Executando
            </span>
          ) : isError ? (
            <span className="rounded-full bg-[var(--danger-soft)] text-[var(--danger)] px-2 py-0.5 text-[10px] font-medium">
              Erro
            </span>
          ) : (
            <span className="rounded-full bg-[var(--success-soft)] text-[var(--success)] px-2 py-0.5 text-[10px] font-medium">
              Concluído
            </span>
          )}
        </div>
        {expanded ? (
          <ChevronDown className="w-3.5 h-3.5 text-[var(--text-secondary)] shrink-0" />
        ) : (
          <ChevronRight className="w-3.5 h-3.5 text-[var(--text-secondary)] shrink-0" />
        )}
      </button>

      {expanded && (
        <div className="border-t border-[var(--border-subtle)] p-3 space-y-2.5 bg-[var(--bg-app)]/40 text-xs">
          <div>
            <div className="text-[10px] font-semibold uppercase tracking-wider text-[var(--text-secondary)] mb-1">
              Entrada
            </div>
            <pre className="font-mono text-[11px] bg-[var(--bg-code-block)] border border-[var(--border-subtle)] rounded-xl p-2.5 overflow-x-auto text-[var(--text-primary)]">
              {JSON.stringify(tool.input ?? {}, null, 2)}
            </pre>
          </div>

          {tool.result !== undefined && tool.result !== null && (
            <div>
              <div className="text-[10px] font-semibold uppercase tracking-wider text-[var(--text-secondary)] mb-1">
                Resultado
              </div>
              <pre
                className={`font-mono text-[11px] border rounded-xl p-2.5 overflow-x-auto max-h-60 whitespace-pre-wrap break-words ${
                  isError
                    ? "bg-[var(--danger-soft)] border-[var(--danger)]/30 text-[var(--danger)]"
                    : "bg-[var(--bg-code-block)] border-[var(--border-subtle)] text-[var(--text-primary)]"
                }`}
              >
                {tool.result || "(saída vazia)"}
              </pre>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

function CopyResponseButton({ text }: { text: string }) {
  const [copied, setCopied] = useState(false);

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    } catch {
      // ignore
    }
  };

  return (
    <button
      type="button"
      onClick={handleCopy}
      className="inline-flex items-center gap-1 rounded-full px-2.5 py-1 text-[11px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] transition-colors"
      title="Copiar resposta"
    >
      {copied ? (
        <>
          <Check className="w-3.5 h-3.5 text-[var(--success)]" />
          <span>Copiado</span>
        </>
      ) : (
        <>
          <Copy className="w-3.5 h-3.5" />
          <span>Copiar</span>
        </>
      )}
    </button>
  );
}

function extractTextFromChildren(node: React.ReactNode): string {
  if (typeof node === "string" || typeof node === "number") {
    return String(node);
  }
  if (Array.isArray(node)) {
    return node.map(extractTextFromChildren).join("");
  }
  if (React.isValidElement<{ children?: React.ReactNode }>(node)) {
    return extractTextFromChildren(node.props.children);
  }
  return "";
}

function CodeBlockPre({
  children,
  onCreateArtifactFromCode,
  readOnly,
}: {
  children?: React.ReactNode;
  onCreateArtifactFromCode?: (code: string, language: string) => void;
  readOnly?: boolean;
}) {
  const [copied, setCopied] = useState(false);

  let language = "";
  if (React.isValidElement<{ className?: string }>(children)) {
    const cls = children.props.className || "";
    const match = cls.match(/language-([^\s]+)/);
    if (match) language = match[1];
  }
  const rawCode = extractTextFromChildren(children).replace(/\n$/, "");

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(rawCode);
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    } catch {
      // ignore
    }
  };

  return (
    <div className="my-3.5 rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-code-block)] overflow-hidden">
      <div className="flex items-center justify-between gap-2 px-3.5 py-1.5 border-b border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[11px] text-[var(--text-secondary)]">
        <span className="font-mono font-semibold uppercase tracking-wide">
          {language || "código"}
        </span>
        <div className="flex items-center gap-1">
          <button
            type="button"
            onClick={handleCopy}
            className="inline-flex items-center gap-1 rounded-full px-2 py-0.5 hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] transition-colors"
            title="Copiar código"
          >
            {copied ? (
              <>
                <Check className="w-3 h-3 text-[var(--success)]" />
                <span>Copiado</span>
              </>
            ) : (
              <>
                <Copy className="w-3 h-3" />
                <span>Copiar</span>
              </>
            )}
          </button>

          {onCreateArtifactFromCode && !readOnly && rawCode.trim().length > 0 && (
            <button
              type="button"
              onClick={() => onCreateArtifactFromCode(rawCode, language || "txt")}
              className="inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 bg-[var(--accent-soft)] text-[var(--accent)] hover:opacity-85 font-medium transition-opacity"
              title="Abrir no visualizador integrado de artefatos"
            >
              <Eye className="w-3 h-3" />
              <span>Visualizar</span>
            </button>
          )}
        </div>
      </div>
      <pre className="!my-0 !border-0 !rounded-none !bg-transparent p-3.5 overflow-x-auto text-[13px] leading-relaxed">
        {children}
      </pre>
    </div>
  );
}

function ArtifactCard({
  artifact,
  onOpenArtifact,
}: {
  artifact: ArtifactOut;
  onOpenArtifact?: (artifact: ArtifactOut, fullscreen?: boolean) => void;
}) {
  return (
    <div className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] hover:border-[var(--accent)]/45 p-3 transition-colors flex flex-col sm:flex-row sm:items-center justify-between gap-3">
      <div className="flex items-center gap-2.5 min-w-0">
        <div className="w-8 h-8 rounded-xl bg-[var(--accent-soft)] text-[var(--accent)] flex items-center justify-center shrink-0">
          {artifact.artifact_type === "audio" ? (
            <Volume2 className="w-4 h-4" />
          ) : (
            <FileCode2 className="w-4 h-4" />
          )}
        </div>
        <div className="min-w-0">
          <div className="text-xs font-semibold text-[var(--text-primary)] truncate">
            {artifact.title || artifact.filename}
          </div>
          <div className="text-[11px] text-[var(--text-secondary)] flex items-center gap-1.5 truncate">
            <span className="uppercase font-mono text-[10px] px-1.5 py-0.5 rounded bg-[var(--bg-elevated)] border border-[var(--border-subtle)]">
              {artifact.language || artifact.artifact_type}
            </span>
            <span className="truncate font-mono">{artifact.filename}</span>
            <span>•</span>
            <span>{formatBytes(artifact.size_bytes)}</span>
          </div>
        </div>
      </div>

      <div className="flex items-center gap-1.5 shrink-0 flex-wrap">
        {onOpenArtifact && (
          <>
            <button
              type="button"
              onClick={() => onOpenArtifact(artifact, false)}
              className="inline-flex items-center gap-1 rounded-full bg-[var(--accent)] hover:bg-[var(--accent-hover)] text-white dark:text-[var(--brand-navy)] px-3 py-1 text-[11px] font-medium transition-colors"
            >
              <PanelRightOpen className="w-3 h-3" />
              <span>Visualizar no painel</span>
            </button>
            <button
              type="button"
              onClick={() => onOpenArtifact(artifact, true)}
              className="inline-flex items-center gap-1 rounded-full bg-[var(--bg-elevated)] hover:bg-[var(--bg-hover)] border border-[var(--border-subtle)] px-2.5 py-1 text-[11px] font-medium text-[var(--text-primary)] transition-colors"
            >
              <Maximize2 className="w-3 h-3" />
              <span>Tela inteira</span>
            </button>
          </>
        )}
        <a
          href={getArtifactRawUrl(artifact.id, false)}
          target="_blank"
          rel="noopener noreferrer"
          className="inline-flex items-center gap-1 rounded-full bg-[var(--bg-elevated)] hover:bg-[var(--bg-hover)] border border-[var(--border-subtle)] px-2.5 py-1 text-[11px] font-medium text-[var(--text-primary)] transition-colors"
        >
          <ExternalLink className="w-3 h-3" />
          <span>Nova guia</span>
        </a>
      </div>
    </div>
  );
}

const SUGGESTION_CARDS = [
  {
    icon: FileText,
    title: "Analisar PDF ou DOCX",
    description: "Envie um documento e peça resumo executivo, riscos e ações.",
    prompt:
      "Analise o documento anexado e entregue um resumo executivo com pontos críticos, lacunas e recomendações.",
    action: "upload" as const,
  },
  {
    icon: Sparkles,
    title: "Rodar skill document-insights",
    description: "Extraia achados estratégicos com fluxo analítico guiado.",
    prompt:
      "Use a skill document-insights para extrair os principais achados, evidências e recomendações práticas.",
  },
  {
    icon: Rocket,
    title: "Criar relatório com mission-toolkit",
    description: "Estruture uma missão completa com etapas e entregas.",
    prompt:
      "Utilize o mission-toolkit para elaborar um relatório completo de missão com objetivos, marcos e checklist de execução.",
  },
  {
    icon: Blocks,
    title: "Abrir Studio de Skills",
    description: "Crie, edite, valide ou importe skills e plugins com scripts.",
    prompt: "",
    action: "studio" as const,
  },
];

export function ChatArea({
  messages,
  isStreaming,
  artifacts = [],
  permissionRequests = [],
  activeProject,
  readOnly = false,
  onSelectSuggestion,
  onDropFiles,
  onOpenSubscription,
  onOpenArtifact,
  onCreateArtifactFromCode,
  onResolvePermission,
}: ChatAreaProps) {
  const { theme } = useTheme();
  const scrollContainerRef = useRef<HTMLDivElement | null>(null);
  const bottomRef = useRef<HTMLDivElement | null>(null);
  const [dragActive, setDragActive] = useState(false);
  const dragCounterRef = useRef(0);

  const lastMessage = messages[messages.length - 1];
  const lastContent = lastMessage?.content;
  const lastThinking = lastMessage?.thinking;
  const lastPermissionStatus =
    permissionRequests[permissionRequests.length - 1]?.status;

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: "smooth", block: "end" });
  }, [
    messages.length,
    lastContent,
    lastThinking,
    artifacts.length,
    permissionRequests.length,
    lastPermissionStatus,
  ]);

  const handleDragEnter = (e: React.DragEvent) => {
    e.preventDefault();
    dragCounterRef.current += 1;
    if (e.dataTransfer.types.includes("Files")) {
      setDragActive(true);
    }
  };

  const handleDragLeave = (e: React.DragEvent) => {
    e.preventDefault();
    dragCounterRef.current -= 1;
    if (dragCounterRef.current <= 0) {
      dragCounterRef.current = 0;
      setDragActive(false);
    }
  };

  const handleDrop = (e: React.DragEvent) => {
    e.preventDefault();
    dragCounterRef.current = 0;
    setDragActive(false);
    if (e.dataTransfer.files?.length) {
      onDropFiles(Array.from(e.dataTransfer.files));
    }
  };

  const renderAttachmentLabel = (att: MessageAttachment | string, idx: number) => {
    const label =
      typeof att === "string" ? att : att.filename || att.id || `Anexo ${idx + 1}`;
    return (
      <span
        key={`${label}-${idx}`}
        className="inline-flex items-center gap-1 rounded-full bg-[var(--bg-elevated)]/80 border border-[var(--border-subtle)] px-2.5 py-0.5 text-[11px] text-[var(--text-primary)]"
      >
        <FileText className="w-3 h-3 text-[var(--accent)]" />
        <span className="truncate max-w-[180px]">{label}</span>
      </span>
    );
  };

  return (
    <div
      ref={scrollContainerRef}
      className="relative flex-1 min-h-0 overflow-y-auto"
      onDragEnter={handleDragEnter}
      onDragOver={(e) => e.preventDefault()}
      onDragLeave={handleDragLeave}
      onDrop={handleDrop}
    >
      {/* Overlay de Drag & Drop */}
      {dragActive && (
        <div className="fixed inset-0 z-30 flex items-center justify-center bg-[var(--bg-app)]/85 backdrop-blur-xs p-6 pointer-events-none">
          <div className="rounded-3xl border-2 border-dashed border-[var(--accent)] bg-[var(--bg-elevated)] px-10 py-8 text-center shadow-2xl">
            <Upload className="w-10 h-10 mx-auto text-[var(--accent)] mb-3" />
            <p className="font-[family-name:var(--font-display)] text-lg font-semibold text-[var(--text-primary)]">
              Solte seus documentos aqui
            </p>
            <p className="text-xs text-[var(--text-secondary)] mt-1">
              Formatos aceitos: .docx, .pdf, .html, .htm, .md, .txt e áudio (.mp3, .wav, .m4a, .webm, .ogg)
            </p>
          </div>
        </div>
      )}

      {messages.length === 0 ? (
        /* Estado Vazio estilo Gemini */
        <div className="min-h-full flex flex-col items-center justify-center px-4 py-10">
          <div className="w-full max-w-[48rem] mx-auto">
            <div className="mb-8">
              <div className="flex flex-wrap items-center gap-4 mb-5">
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img
                  src={withBasePath("/brand/mascote-256.png")}
                  alt="Unooria GPT"
                  className="w-[72px] h-[72px] object-contain shrink-0 select-none"
                />
                <div className="space-y-2">
                  <div className="flex flex-wrap items-center gap-2">
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    <img
                      src={theme === "dark" ? withBasePath("/brand/logo-unooria-dark.png") : withBasePath("/brand/logo-unooria.png")}
                      alt="Unooria"
                      className="h-7 w-auto"
                    />
                    <span className="font-[family-name:var(--font-display)] text-xl font-bold tracking-tight text-[var(--accent)]">
                      GPT
                    </span>
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    {activeProject && (
                      <div className="inline-flex items-center gap-2 rounded-full bg-[var(--bg-surface)] border border-[var(--border-subtle)] px-3 py-1 text-xs font-medium text-[var(--text-primary)]">
                        <span
                          className="w-2.5 h-2.5 rounded-full shrink-0"
                          style={{
                            backgroundColor:
                              activeProject.color || "var(--accent)",
                          }}
                        />
                        <FolderKanban className="w-3.5 h-3.5 text-[var(--accent)]" />
                        <span>Projeto: {activeProject.name}</span>
                      </div>
                    )}
                    {readOnly && (
                      <div className="inline-flex items-center gap-1.5 rounded-full bg-[var(--warning-soft)] text-[var(--warning)] px-3 py-1 text-xs font-medium">
                        <Lock className="w-3.5 h-3.5" />
                        <span>Somente leitura</span>
                      </div>
                    )}
                  </div>
                </div>
              </div>
              <h1 className="font-[family-name:var(--font-display)] text-3xl sm:text-4xl font-semibold tracking-tight text-[var(--text-primary)]">
                Olá! Como o Unooria GPT pode ajudar hoje?
              </h1>
              <p className="mt-2 text-sm sm:text-base text-[var(--text-secondary)]">
                {activeProject
                  ? activeProject.description ||
                    "Esta conversa utiliza as instruções personalizadas e a base de documentos deste projeto."
                  : "Arraste documentos PDF, DOCX, HTML ou Markdown para analisar, gere artefatos ou ative Skills & Plugins no Studio."}
              </p>
            </div>

            {artifacts.length > 0 && (
              <div className="mb-6 space-y-2">
                <div className="text-xs font-semibold text-[var(--text-secondary)]">
                  Artefatos disponíveis
                </div>
                {artifacts.map((art) => (
                  <ArtifactCard
                    key={art.id}
                    artifact={art}
                    onOpenArtifact={onOpenArtifact}
                  />
                ))}
              </div>
            )}

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              {SUGGESTION_CARDS.map((card) => {
                const Icon = card.icon;
                return (
                  <button
                    key={card.title}
                    type="button"
                    onClick={() => onSelectSuggestion(card.prompt, card.action)}
                    className="group text-left rounded-2xl bg-[var(--bg-surface)] hover:bg-[var(--bg-elevated)] border border-[var(--border-subtle)] hover:border-[var(--accent)]/45 p-4 transition-all shadow-2xs hover:shadow-sm"
                  >
                    <div className="flex items-start gap-3">
                      <div className="w-9 h-9 rounded-xl bg-[var(--bg-elevated)] border border-[var(--border-subtle)] flex items-center justify-center text-[var(--accent)] shrink-0 group-hover:scale-105 transition-transform">
                        <Icon className="w-4.5 h-4.5" />
                      </div>
                      <div className="min-w-0">
                        <div className="text-sm font-semibold text-[var(--text-primary)]">
                          {card.title}
                        </div>
                        <p className="mt-1 text-xs text-[var(--text-secondary)] leading-relaxed">
                          {card.description}
                        </p>
                      </div>
                    </div>
                  </button>
                );
              })}
            </div>
          </div>
        </div>
      ) : (
        /* Feed de Mensagens */
        <div className="w-full max-w-[48rem] mx-auto px-4 py-6 space-y-6">
          {(activeProject || readOnly) && (
            <div className="flex flex-wrap items-center gap-2">
              {activeProject && (
                <div className="inline-flex items-center gap-2 rounded-full bg-[var(--bg-surface)] border border-[var(--border-subtle)] px-3 py-1 text-xs font-medium text-[var(--text-primary)]">
                  <span
                    className="w-2.5 h-2.5 rounded-full shrink-0"
                    style={{
                      backgroundColor: activeProject.color || "var(--accent)",
                    }}
                  />
                  <FolderKanban className="w-3.5 h-3.5 text-[var(--accent)]" />
                  <span>Projeto: {activeProject.name}</span>
                </div>
              )}
              {readOnly && (
                <div className="inline-flex items-center gap-1.5 rounded-full bg-[var(--warning-soft)] text-[var(--warning)] px-3 py-1 text-xs font-medium">
                  <Lock className="w-3.5 h-3.5" />
                  <span>Acesso somente leitura neste projeto</span>
                </div>
              )}
            </div>
          )}

          {messages.map((msg, idx) => {
            const isLast = idx === messages.length - 1;
            const isUser = msg.role === "user";

            if (isUser) {
              return (
                <div key={msg.id} className="flex justify-end">
                  <div className="max-w-[85%] sm:max-w-[78%] rounded-3xl rounded-tr-lg bg-[var(--bg-user-bubble)] px-4 py-3 text-[15px] leading-relaxed text-[var(--text-primary)] shadow-2xs">
                    {msg.attachments && msg.attachments.length > 0 && (
                      <div className="flex flex-wrap gap-1.5 mb-2">
                        {msg.attachments.map(renderAttachmentLabel)}
                      </div>
                    )}
                    <div className="whitespace-pre-wrap break-words">
                      {msg.content}
                    </div>
                  </div>
                </div>
              );
            }

            const isAuthError = msg.errorCode === "AUTH_REQUIRED";
            const showStreamingIndicator = isLast && isStreaming;
            const messageArtifacts = artifacts.filter(
              (art) => art.message_id === msg.id
            );

            return (
              <div key={msg.id} className="flex items-start gap-3.5">
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img
                  src={withBasePath("/brand/mascote-256.png")}
                  alt="Unooria GPT"
                  className="w-8 h-8 object-contain shrink-0 mt-0.5 select-none"
                />

                <div className="flex-1 min-w-0">
                  {msg.thinking && (
                    <ThinkingAccordion
                      thinking={msg.thinking}
                      streaming={Boolean(showStreamingIndicator && !msg.content)}
                    />
                  )}

                  {msg.tool_calls && msg.tool_calls.length > 0 && (
                    <div className="mb-3 space-y-2">
                      {msg.tool_calls.map((tool) => (
                        <ToolCallCard key={tool.id} tool={tool} />
                      ))}
                    </div>
                  )}

                  {isAuthError ? (
                    <div className="rounded-2xl border border-[var(--warning)]/40 bg-[var(--warning-soft)] p-4 space-y-3">
                      <div className="flex items-start gap-2.5">
                        <ShieldAlert className="w-5 h-5 text-[var(--warning)] shrink-0 mt-0.5" />
                        <div>
                          <h4 className="text-sm font-semibold text-[var(--text-primary)]">
                            Autenticação da Assinatura Necessária
                          </h4>
                          <p className="mt-1 text-xs text-[var(--text-secondary)] leading-relaxed">
                            {msg.content ||
                              "Sua assinatura Claude não está conectada no momento. Conecte sua conta para continuar."}
                          </p>
                        </div>
                      </div>
                      <button
                        type="button"
                        onClick={onOpenSubscription}
                        className="inline-flex items-center gap-2 rounded-full bg-[var(--accent)] hover:bg-[var(--accent-hover)] text-white dark:text-[var(--brand-navy)] text-xs font-medium px-4 py-2 transition-colors"
                      >
                        Conectar Assinatura Claude
                      </button>
                    </div>
                  ) : msg.isError ? (
                    <div className="rounded-2xl border border-[var(--danger)]/35 bg-[var(--danger-soft)] p-4 flex items-start gap-2.5 text-xs text-[var(--danger)]">
                      <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
                      <div className="leading-relaxed">{msg.content}</div>
                    </div>
                  ) : msg.content ? (
                    <>
                      <div className="markdown-body">
                        <ReactMarkdown
                          remarkPlugins={[remarkGfm]}
                          components={{
                            pre: ({ children }) => (
                              <CodeBlockPre
                                onCreateArtifactFromCode={
                                  onCreateArtifactFromCode
                                }
                                readOnly={readOnly}
                              >
                                {children}
                              </CodeBlockPre>
                            ),
                          }}
                        >
                          {msg.content}
                        </ReactMarkdown>
                      </div>
                      {!showStreamingIndicator && (
                        <div className="mt-2 flex items-center gap-2">
                          <CopyResponseButton text={msg.content} />
                        </div>
                      )}
                    </>
                  ) : showStreamingIndicator ? (
                    <div className="inline-flex items-center gap-2 py-2 text-xs text-[var(--text-secondary)]">
                      <Loader2 className="w-4 h-4 animate-spin text-[var(--accent)]" />
                      <span>Claude está processando...</span>
                    </div>
                  ) : null}

                  {messageArtifacts.length > 0 && (
                    <div className="mt-3 space-y-2">
                      {messageArtifacts.map((art) => (
                        <ArtifactCard
                          key={art.id}
                          artifact={art}
                          onOpenArtifact={onOpenArtifact}
                        />
                      ))}
                    </div>
                  )}
                </div>
              </div>
            );
          })}

          {/* Artefatos do workspace sem message_id específico ou não vinculados às mensagens renderizadas */}
          {(() => {
            const msgIds = new Set(messages.map((m) => m.id));
            const unlinkedArtifacts = artifacts.filter(
              (art) => !art.message_id || !msgIds.has(art.message_id)
            );
            if (unlinkedArtifacts.length === 0) return null;
            return (
              <div className="pt-2 border-t border-[var(--border-subtle)] space-y-2">
                <div className="text-xs font-semibold text-[var(--text-secondary)]">
                  Artefatos da conversa
                </div>
                {unlinkedArtifacts.map((art) => (
                  <ArtifactCard
                    key={art.id}
                    artifact={art}
                    onOpenArtifact={onOpenArtifact}
                  />
                ))}
              </div>
            );
          })()}

          {permissionRequests.length > 0 && (
            <div className="space-y-3">
              {permissionRequests.map((req) => (
                <PermissionPromptCard
                  key={req.id}
                  request={req}
                  onResolve={
                    onResolvePermission ??
                    (async () => {
                      // noop fallback
                    })
                  }
                />
              ))}
            </div>
          )}

          <div ref={bottomRef} className="h-2" />
        </div>
      )}
    </div>
  );
}
