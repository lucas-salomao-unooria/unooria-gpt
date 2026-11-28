"use client";

import React, { useMemo, useState } from "react";
import { withBasePath } from "@/lib/basePath";
import {
  BarChart3,
  Download,
  ExternalLink,
  FileCode2,
  FileSpreadsheet,
  FileText,
  Film,
  Globe,
  Image as ImageIcon,
  LayoutGrid,
  List,
  Loader2,
  MessageSquare,
  Palette,
  PenTool,
  Presentation,
  RefreshCw,
  Search,
  Shapes,
  Trash2,
  Volume2,
  X,
} from "lucide-react";
import { getArtifactRawUrl } from "@/lib/api";
import { formatBytes, formatRelativeDate } from "@/lib/templates";
import type {
  ArtifactOut,
  ConversationSummary,
  OrganizationDetailOut,
  ProjectSummaryOut,
} from "@/lib/types";

interface ArtifactsViewProps {
  artifacts: ArtifactOut[];
  loading: boolean;
  conversations: ConversationSummary[];
  projects: ProjectSummaryOut[];
  organization: OrganizationDetailOut | null;
  onRefresh: () => Promise<void>;
  onOpenArtifact: (artifact: ArtifactOut, fullscreen?: boolean) => void;
  onOpenConversation: (convId: string) => void;
  onOpenDesign: () => void;
  onStartWithPrompt: (prompt: string) => void;
  onDeleteArtifact: (artifactId: string) => Promise<void>;
}

type OwnershipTab = "all" | "mine" | "shared";
type TypeFilter =
  | "all"
  | "documents"
  | "presentations"
  | "spreadsheets"
  | "design"
  | "images"
  | "audio"
  | "code";
type ViewMode = "grid" | "list";

interface CreateCardItem {
  id: string;
  label: string;
  subtitle: string;
  beta?: boolean;
  icon: React.ComponentType<{ className?: string }>;
  gradient: string;
  action: "design" | "prompt";
  prompt?: string;
}

const CREATE_CARDS: CreateCardItem[] = [
  {
    id: "documents",
    label: "Documentos",
    subtitle: "Relatórios e contratos .docx",
    icon: FileText,
    gradient: "linear-gradient(135deg, #2563EB 0%, #7fa5e2 100%)",
    action: "prompt",
    prompt: "Crie um documento Word (.docx) sobre ",
  },
  {
    id: "presentations",
    label: "Apresentações",
    subtitle: "Decks executivos .pptx",
    icon: Presentation,
    gradient: "linear-gradient(135deg, #EA580C 0%, #FB923C 100%)",
    action: "prompt",
    prompt: "Crie uma apresentação PowerPoint (.pptx) sobre ",
  },
  {
    id: "spreadsheets",
    label: "Planilha",
    subtitle: "Modelos e análises .xlsx",
    beta: true,
    icon: FileSpreadsheet,
    gradient: "linear-gradient(135deg, #059669 0%, #34D399 100%)",
    action: "prompt",
    prompt: "Crie uma planilha Excel (.xlsx) com ",
  },
  {
    id: "design",
    label: "Design",
    subtitle: "Interfaces, landing e protótipos",
    icon: Palette,
    gradient: "linear-gradient(135deg, #0e1039 0%, #8b85ac 100%)",
    action: "design",
  },
  {
    id: "data",
    label: "Dados",
    subtitle: "Dashboards HTML interativos",
    icon: BarChart3,
    gradient: "linear-gradient(135deg, #DC2626 0%, #F87171 100%)",
    action: "prompt",
    prompt: "Analise estes dados e gere um dashboard HTML com gráficos: ",
  },
  {
    id: "whiteboard",
    label: "Quadro branco",
    subtitle: "Diagramas e fluxos visuais",
    beta: true,
    icon: PenTool,
    gradient: "linear-gradient(135deg, #C026D3 0%, #E879F9 100%)",
    action: "design",
  },
  {
    id: "motion",
    label: "Motion",
    subtitle: "Animações e peças dinâmicas",
    beta: true,
    icon: Film,
    gradient: "linear-gradient(135deg, #0D9488 0%, #2DD4BF 100%)",
    action: "design",
  },
];

const TYPE_FILTERS: { id: TypeFilter; label: string }[] = [
  { id: "all", label: "Todos" },
  { id: "documents", label: "Documentos" },
  { id: "presentations", label: "Apresentações" },
  { id: "spreadsheets", label: "Planilhas" },
  { id: "design", label: "Design/HTML" },
  { id: "images", label: "Imagens" },
  { id: "audio", label: "Áudios" },
  { id: "code", label: "Código" },
];

function getFileExtension(filename: string, fallbackType: string): string {
  const idx = filename.lastIndexOf(".");
  if (idx !== -1 && idx < filename.length - 1) {
    return filename.slice(idx + 1).toUpperCase();
  }
  return fallbackType.toUpperCase();
}

function matchesTypeFilter(art: ArtifactOut, filter: TypeFilter): boolean {
  if (filter === "all") return true;
  const type = art.artifact_type;
  const lang = (art.language || "").toLowerCase();
  switch (filter) {
    case "documents":
      return (
        type === "document" ||
        type === "markdown" ||
        type === "pdf" ||
        (type === "code" && lang === "text")
      );
    case "presentations":
      return type === "presentation";
    case "spreadsheets":
      return type === "spreadsheet" || type === "csv";
    case "design":
      return type === "html" || type === "svg";
    case "images":
      return type === "image";
    case "audio":
      return type === "audio";
    case "code":
      return type === "code" && lang !== "text";
    default:
      return true;
  }
}

function getArtifactVisualMeta(art: ArtifactOut): {
  icon: React.ComponentType<{ className?: string }>;
  badgeClass: string;
  iconBgClass: string;
} {
  const ext = getFileExtension(art.filename, art.artifact_type).toLowerCase();
  const type = art.artifact_type;

  if (type === "presentation" || ["pptx", "ppt", "odp"].includes(ext)) {
    return {
      icon: Presentation,
      badgeClass:
        "bg-orange-500/12 text-orange-600 dark:text-orange-300 border-orange-500/25",
      iconBgClass: "bg-orange-500/12 text-orange-600 dark:text-orange-300",
    };
  }
  if (
    type === "spreadsheet" ||
    type === "csv" ||
    ["xlsx", "xls", "ods", "csv"].includes(ext)
  ) {
    return {
      icon: FileSpreadsheet,
      badgeClass:
        "bg-emerald-500/12 text-emerald-600 dark:text-emerald-300 border-emerald-500/25",
      iconBgClass: "bg-emerald-500/12 text-emerald-600 dark:text-emerald-300",
    };
  }
  if (type === "pdf" || ext === "pdf") {
    return {
      icon: FileText,
      badgeClass:
        "bg-rose-500/12 text-rose-600 dark:text-rose-300 border-rose-500/25",
      iconBgClass: "bg-rose-500/12 text-rose-600 dark:text-rose-300",
    };
  }
  if (type === "document" || ["docx", "doc", "odt"].includes(ext)) {
    return {
      icon: FileText,
      badgeClass:
        "bg-[var(--accent-soft)] text-[var(--accent)] border-[var(--accent)]/25",
      iconBgClass: "bg-[var(--accent-soft)] text-[var(--accent)]",
    };
  }
  if (
    type === "markdown" ||
    (type === "code" && (art.language || "").toLowerCase() === "text") ||
    ["md", "txt"].includes(ext)
  ) {
    return {
      icon: FileText,
      badgeClass:
        "bg-[var(--brand-lavender)]/15 text-[var(--text-secondary)] border-[var(--brand-lavender)]/30",
      iconBgClass:
        "bg-[var(--brand-lavender)]/15 text-[var(--brand-lavender)]",
    };
  }
  if (type === "html" || type === "svg") {
    return {
      icon: Globe,
      badgeClass:
        "bg-violet-500/12 text-violet-600 dark:text-violet-300 border-violet-500/25",
      iconBgClass: "bg-violet-500/12 text-violet-600 dark:text-violet-300",
    };
  }
  if (type === "image") {
    return {
      icon: ImageIcon,
      badgeClass:
        "bg-[var(--accent-soft)] text-[var(--accent)] border-[var(--accent)]/25",
      iconBgClass: "bg-[var(--accent-soft)] text-[var(--accent)]",
    };
  }
  if (
    type === "audio" ||
    ["mp3", "wav", "m4a", "webm", "ogg", "flac", "aac"].includes(ext)
  ) {
    return {
      icon: Volume2,
      badgeClass:
        "bg-[var(--accent-soft)] text-[var(--accent)] border-[var(--accent)]/25",
      iconBgClass: "bg-[var(--accent-soft)] text-[var(--accent)]",
    };
  }
  return {
    icon: FileCode2,
    badgeClass:
      "bg-[var(--bg-surface)] text-[var(--text-secondary)] border-[var(--border-subtle)]",
    iconBgClass: "bg-[var(--bg-surface)] text-[var(--accent)]",
  };
}

export function ArtifactsView({
  artifacts,
  loading,
  conversations,
  projects,
  organization,
  onRefresh,
  onOpenArtifact,
  onOpenConversation,
  onOpenDesign,
  onStartWithPrompt,
  onDeleteArtifact,
}: ArtifactsViewProps) {
  const [ownershipTab, setOwnershipTab] = useState<OwnershipTab>("all");
  const [typeFilter, setTypeFilter] = useState<TypeFilter>("all");
  const [searchQuery, setSearchQuery] = useState("");
  const [searchOpen, setSearchOpen] = useState(false);
  const [viewMode, setViewMode] = useState<ViewMode>("grid");
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [deletingId, setDeletingId] = useState<string | null>(null);

  const handleConfirmDelete = async (
    e: React.MouseEvent,
    artifactId: string
  ) => {
    e.stopPropagation();
    setDeletingId(artifactId);
    try {
      await onDeleteArtifact(artifactId);
      setConfirmDeleteId((prev) => (prev === artifactId ? null : prev));
    } finally {
      setDeletingId(null);
    }
  };

  const projectMap = useMemo(() => {
    const map = new Map<string, ProjectSummaryOut>();
    for (const proj of projects) {
      map.set(proj.id, proj);
    }
    return map;
  }, [projects]);

  const conversationMap = useMemo(() => {
    const map = new Map<string, ConversationSummary>();
    for (const conv of conversations) {
      map.set(conv.id, conv);
    }
    return map;
  }, [conversations]);

  const currentUserId = organization?.current_user?.id || null;

  const ownershipFiltered = useMemo(() => {
    if (ownershipTab === "all") return artifacts;

    if (ownershipTab === "shared") {
      return artifacts.filter((art) => {
        if (!art.project_id) return false;
        const proj = projectMap.get(art.project_id);
        if (!proj) return false;
        return proj.visibility === "organization" || proj.shares.length > 0;
      });
    }

    // "mine": usa owner do projeto quando houver info; se conversa não tem projeto ou sem userId, mantém
    if (!currentUserId) return artifacts;
    const hasAnyOwnershipInfo = artifacts.some(
      (art) => art.project_id && projectMap.has(art.project_id)
    );
    if (!hasAnyOwnershipInfo) return artifacts;

    return artifacts.filter((art) => {
      if (!art.project_id) return true;
      const proj = projectMap.get(art.project_id);
      if (!proj) return true;
      return proj.owner_id === currentUserId;
    });
  }, [artifacts, ownershipTab, projectMap, currentUserId]);

  const filteredArtifacts = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return ownershipFiltered.filter((art) => {
      if (!matchesTypeFilter(art, typeFilter)) return false;
      if (!q) return true;
      const convTitle = art.conversation_id
        ? conversationMap.get(art.conversation_id)?.title || ""
        : "";
      return (
        (art.title || "").toLowerCase().includes(q) ||
        art.filename.toLowerCase().includes(q) ||
        art.artifact_type.toLowerCase().includes(q) ||
        (art.language || "").toLowerCase().includes(q) ||
        convTitle.toLowerCase().includes(q)
      );
    });
  }, [ownershipFiltered, typeFilter, searchQuery, conversationMap]);

  const groupedByThread = useMemo(() => {
    const groups = new Map<
      string,
      {
        key: string;
        conversationId: string | null;
        title: string;
        hasConversation: boolean;
        latestTimestamp: number;
        latestIso: string;
        items: ArtifactOut[];
      }
    >();

    for (const art of filteredArtifacts) {
      const key = art.conversation_id || "__no_conversation__";
      const conv = art.conversation_id
        ? conversationMap.get(art.conversation_id)
        : undefined;

      const artTime = Date.parse(art.updated_at || art.created_at) || 0;
      const convTime = conv
        ? Date.parse(conv.updated_at || conv.created_at) || 0
        : 0;
      const itemTs = Math.max(artTime, convTime);
      const itemIso =
        conv && convTime >= artTime
          ? conv.updated_at || conv.created_at
          : art.updated_at || art.created_at;

      const existing = groups.get(key);
      if (existing) {
        existing.items.push(art);
        if (itemTs > existing.latestTimestamp) {
          existing.latestTimestamp = itemTs;
          existing.latestIso = itemIso;
        }
      } else {
        groups.set(key, {
          key,
          conversationId: art.conversation_id,
          title: art.conversation_id
            ? conv?.title || "Conversa removida"
            : "Sem conversa",
          hasConversation: Boolean(art.conversation_id && conv),
          latestTimestamp: itemTs,
          latestIso: itemIso,
          items: [art],
        });
      }
    }

    const sortedGroups = Array.from(groups.values()).sort(
      (a, b) => b.latestTimestamp - a.latestTimestamp
    );

    for (const group of sortedGroups) {
      group.items.sort((a, b) => {
        const ta = Date.parse(a.updated_at || a.created_at) || 0;
        const tb = Date.parse(b.updated_at || b.created_at) || 0;
        return tb - ta;
      });
    }

    return sortedGroups;
  }, [filteredArtifacts, conversationMap]);

  return (
    <div className="flex-1 min-h-0 overflow-y-auto bg-[var(--bg-app)] text-[var(--text-primary)]">
      <div className="max-w-6xl mx-auto px-4 sm:px-6 py-6 space-y-7">
        {/* Cabeçalho */}
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 rounded-2xl bg-[var(--accent-soft)] text-[var(--accent)] flex items-center justify-center shrink-0">
              <Shapes className="w-5 h-5" />
            </div>
            <div>
              <h1 className="font-[family-name:var(--font-display)] text-2xl sm:text-3xl font-semibold tracking-tight text-[var(--text-primary)]">
                Artefatos
              </h1>
              <p className="text-xs text-[var(--text-secondary)]">
                Documentos, apresentações, planilhas, designs e códigos gerados nas conversas.
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={() => void onRefresh()}
            disabled={loading}
            className="inline-flex items-center gap-1.5 rounded-full border border-[var(--border-subtle)] bg-[var(--bg-surface)] hover:bg-[var(--bg-hover)] px-3.5 py-1.5 text-xs font-medium text-[var(--text-primary)] transition-colors disabled:opacity-50"
          >
            {loading ? (
              <Loader2 className="w-3.5 h-3.5 animate-spin text-[var(--accent)]" />
            ) : (
              <RefreshCw className="w-3.5 h-3.5" />
            )}
            <span>Atualizar</span>
          </button>
        </div>

        {/* Faixa "Crie algo novo" */}
        <section className="space-y-3">
          <h2 className="font-[family-name:var(--font-display)] text-sm font-semibold text-[var(--text-primary)]">
            Crie algo novo
          </h2>
          <div className="flex gap-3 overflow-x-auto pb-2">
            {CREATE_CARDS.map((card) => {
              const Icon = card.icon;
              return (
                <button
                  key={card.id}
                  type="button"
                  onClick={() => {
                    if (card.action === "design") {
                      onOpenDesign();
                    } else if (card.prompt) {
                      onStartWithPrompt(card.prompt);
                    }
                  }}
                  style={{ background: card.gradient }}
                  className="group relative w-[168px] shrink-0 rounded-2xl p-4 text-left text-white shadow-sm hover:shadow-md hover:-translate-y-0.5 transition-all overflow-hidden"
                >
                  <div className="flex items-start justify-between gap-2 mb-5">
                    <div className="w-9 h-9 rounded-xl bg-white/20 backdrop-blur-xs flex items-center justify-center">
                      <Icon className="w-4.5 h-4.5 text-white" />
                    </div>
                    {card.beta && (
                      <span className="rounded-full bg-white/25 px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-white">
                        Beta
                      </span>
                    )}
                  </div>
                  <div className="text-sm font-semibold leading-tight">
                    {card.label}
                  </div>
                  <div className="mt-1 text-[11px] text-white/85 line-clamp-1">
                    {card.subtitle}
                  </div>
                </button>
              );
            })}
          </div>
        </section>

        {/* Barra de Abas + Busca + Alternância Grade/Lista */}
        <section className="space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-3">
            {/* Abas */}
            <div className="inline-flex items-center rounded-full bg-[var(--bg-surface)] border border-[var(--border-subtle)] p-1">
              {(
                [
                  { id: "all", label: "Todos" },
                  { id: "mine", label: "Meus" },
                  { id: "shared", label: "Compartilhados" },
                ] as const
              ).map((tab) => {
                const active = ownershipTab === tab.id;
                return (
                  <button
                    key={tab.id}
                    type="button"
                    onClick={() => setOwnershipTab(tab.id)}
                    className={`rounded-full px-3.5 py-1 text-xs font-medium transition-colors ${
                      active
                        ? "bg-[var(--accent)] text-white dark:text-[var(--brand-navy)]"
                        : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                    }`}
                  >
                    {tab.label}
                  </button>
                );
              })}
            </div>

            {/* Controles à direita: Busca + Grade/Lista */}
            <div className="flex items-center gap-2">
              {searchOpen || searchQuery ? (
                <div className="flex items-center gap-1.5 rounded-full border border-[var(--border-subtle)] bg-[var(--bg-elevated)] px-3 py-1.5 focus-within:border-[var(--accent)]">
                  <Search className="w-3.5 h-3.5 text-[var(--text-secondary)] shrink-0" />
                  <input
                    type="text"
                    value={searchQuery}
                    onChange={(e) => setSearchQuery(e.target.value)}
                    placeholder="Buscar artefato..."
                    autoFocus
                    className="w-40 sm:w-52 bg-transparent text-xs text-[var(--text-primary)] placeholder:text-[var(--text-secondary)] focus:outline-none"
                  />
                  <button
                    type="button"
                    onClick={() => {
                      setSearchQuery("");
                      setSearchOpen(false);
                    }}
                    className="text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                    aria-label="Limpar busca"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                </div>
              ) : (
                <button
                  type="button"
                  onClick={() => setSearchOpen(true)}
                  className="p-2 rounded-full border border-[var(--border-subtle)] bg-[var(--bg-surface)] hover:bg-[var(--bg-hover)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] transition-colors"
                  title="Buscar artefatos"
                  aria-label="Buscar artefatos"
                >
                  <Search className="w-4 h-4" />
                </button>
              )}

              <div className="inline-flex items-center rounded-full border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-0.5">
                <button
                  type="button"
                  onClick={() => setViewMode("grid")}
                  className={`p-1.5 rounded-full transition-colors ${
                    viewMode === "grid"
                      ? "bg-[var(--bg-elevated)] text-[var(--accent)] shadow-2xs"
                      : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                  }`}
                  title="Visualização em grade"
                  aria-label="Visualização em grade"
                >
                  <LayoutGrid className="w-3.5 h-3.5" />
                </button>
                <button
                  type="button"
                  onClick={() => setViewMode("list")}
                  className={`p-1.5 rounded-full transition-colors ${
                    viewMode === "list"
                      ? "bg-[var(--bg-elevated)] text-[var(--accent)] shadow-2xs"
                      : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                  }`}
                  title="Visualização em lista"
                  aria-label="Visualização em lista"
                >
                  <List className="w-3.5 h-3.5" />
                </button>
              </div>
            </div>
          </div>

          {/* Chips de Filtro por Tipo */}
          <div className="flex flex-wrap items-center gap-1.5">
            {TYPE_FILTERS.map((chip) => {
              const active = typeFilter === chip.id;
              return (
                <button
                  key={chip.id}
                  type="button"
                  onClick={() => setTypeFilter(chip.id)}
                  className={`rounded-full px-3 py-1 text-xs font-medium border transition-colors ${
                    active
                      ? "bg-[var(--accent-soft)] border-[var(--accent)]/40 text-[var(--accent)]"
                      : "bg-[var(--bg-surface)] border-[var(--border-subtle)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                  }`}
                >
                  {chip.label}
                </button>
              );
            })}
          </div>
        </section>

        {/* Listagem Agrupada por Conversa */}
        {loading && artifacts.length === 0 ? (
          <div className="py-16 flex flex-col items-center justify-center gap-2 text-xs text-[var(--text-secondary)]">
            <Loader2 className="w-6 h-6 animate-spin text-[var(--accent)]" />
            <span>Carregando artefatos...</span>
          </div>
        ) : groupedByThread.length === 0 ? (
          <div className="rounded-3xl border border-dashed border-[var(--border-subtle)] bg-[var(--bg-surface)]/50 px-6 py-14 text-center flex flex-col items-center">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img
              src={withBasePath("/brand/mascote-256.png")}
              alt="Unooria GPT"
              className="w-16 h-16 object-contain mb-4 select-none"
            />
            <p className="font-[family-name:var(--font-display)] text-base font-semibold text-[var(--text-primary)]">
              Os artefatos gerados nas conversas aparecerão aqui
            </p>
            <p className="mt-1 text-xs text-[var(--text-secondary)] max-w-md">
              {searchQuery || typeFilter !== "all" || ownershipTab !== "all"
                ? "Nenhum artefato corresponde aos filtros atuais. Tente limpar a busca ou mudar de aba."
                : "Use os atalhos acima ou peça ao Unooria GPT para gerar documentos, planilhas, apresentações, designs ou códigos."}
            </p>
          </div>
        ) : (
          <div className="space-y-6 pb-8">
            {groupedByThread.map((group) => (
              <section
                key={group.key}
                className="rounded-3xl border border-[var(--border-subtle)] bg-[var(--bg-surface)]/60 p-4 sm:p-5 space-y-4"
              >
                {/* Cabeçalho da Conversa */}
                <div className="flex flex-wrap items-center justify-between gap-2 pb-3 border-b border-[var(--border-subtle)]">
                  <div className="flex items-center gap-2.5 min-w-0">
                    <div className="w-7 h-7 rounded-xl bg-[var(--bg-elevated)] border border-[var(--border-subtle)] flex items-center justify-center text-[var(--accent)] shrink-0">
                      <MessageSquare className="w-3.5 h-3.5" />
                    </div>
                    <div className="min-w-0">
                      <h3 className="text-sm font-semibold text-[var(--text-primary)] truncate">
                        {group.title}
                      </h3>
                      <div className="flex items-center gap-2 text-[11px] text-[var(--text-secondary)]">
                        <span>
                          {group.items.length}{" "}
                          {group.items.length === 1 ? "artefato" : "artefatos"}
                        </span>
                        {group.latestIso && (
                          <>
                            <span>•</span>
                            <span>{formatRelativeDate(group.latestIso)}</span>
                          </>
                        )}
                      </div>
                    </div>
                  </div>

                  {group.hasConversation && group.conversationId && (
                    <button
                      type="button"
                      onClick={() => onOpenConversation(group.conversationId!)}
                      className="inline-flex items-center gap-1.5 rounded-full border border-[var(--border-subtle)] bg-[var(--bg-elevated)] hover:border-[var(--accent)]/50 hover:text-[var(--accent)] px-3 py-1 text-xs font-medium text-[var(--text-primary)] transition-colors shrink-0"
                    >
                      <span>Abrir conversa</span>
                      <ExternalLink className="w-3 h-3" />
                    </button>
                  )}
                </div>

                {/* Grade ou Lista de Artefatos */}
                {viewMode === "grid" ? (
                  <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-3">
                    {group.items.map((art) => {
                      const meta = getArtifactVisualMeta(art);
                      const Icon = meta.icon;
                      const ext = getFileExtension(
                        art.filename,
                        art.artifact_type
                      );
                      const isImage = art.artifact_type === "image";

                      return (
                        <div
                          key={art.id}
                          role="button"
                          tabIndex={0}
                          onClick={() => onOpenArtifact(art, false)}
                          onKeyDown={(e) => {
                            if (e.key === "Enter" || e.key === " ") {
                              e.preventDefault();
                              onOpenArtifact(art, false);
                            }
                          }}
                          className="group cursor-pointer rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-elevated)] hover:border-[var(--accent)]/55 p-3.5 transition-all hover:shadow-sm flex flex-col justify-between gap-3"
                        >
                          <div className="space-y-2.5">
                            {isImage ? (
                              <div className="h-28 w-full rounded-xl overflow-hidden border border-[var(--border-subtle)] bg-[var(--bg-surface)] flex items-center justify-center">
                                {/* eslint-disable-next-line @next/next/no-img-element */}
                                <img
                                  src={getArtifactRawUrl(art.id)}
                                  alt={art.title || art.filename}
                                  className="w-full h-full object-cover group-hover:scale-105 transition-transform duration-200"
                                />
                              </div>
                            ) : (
                              <div className="flex items-start justify-between gap-2">
                                <div
                                  className={`w-10 h-10 rounded-xl flex items-center justify-center shrink-0 ${meta.iconBgClass}`}
                                >
                                  <Icon className="w-5 h-5" />
                                </div>
                                <span
                                  className={`px-2 py-0.5 rounded-full border text-[10px] font-mono font-semibold uppercase ${meta.badgeClass}`}
                                >
                                  {ext}
                                </span>
                              </div>
                            )}

                            <div className="min-w-0">
                              <div className="text-xs font-semibold text-[var(--text-primary)] truncate">
                                {art.title || art.filename}
                              </div>
                              <div className="text-[11px] text-[var(--text-secondary)] truncate font-mono mt-0.5">
                                {art.filename}
                              </div>
                            </div>
                          </div>

                          <div className="flex items-center justify-between gap-2 pt-2 border-t border-[var(--border-subtle)]/70 text-[11px] text-[var(--text-secondary)]">
                            <span className="truncate">
                              {formatBytes(art.size_bytes)} •{" "}
                              {formatRelativeDate(
                                art.updated_at || art.created_at
                              )}
                            </span>
                            {confirmDeleteId === art.id ? (
                              <div
                                className="flex items-center gap-1 shrink-0"
                                onClick={(e) => e.stopPropagation()}
                              >
                                <span className="text-[11px] font-medium text-[var(--danger)]">
                                  Excluir?
                                </span>
                                <button
                                  type="button"
                                  disabled={deletingId === art.id}
                                  onClick={(e) => void handleConfirmDelete(e, art.id)}
                                  className="px-2 py-0.5 rounded-full bg-[var(--danger)] text-white text-[10px] font-semibold hover:opacity-90 disabled:opacity-50"
                                >
                                  {deletingId === art.id ? "..." : "Sim"}
                                </button>
                                <button
                                  type="button"
                                  disabled={deletingId === art.id}
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    setConfirmDeleteId(null);
                                  }}
                                  className="px-2 py-0.5 rounded-full border border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] text-[10px] font-medium"
                                >
                                  Não
                                </button>
                              </div>
                            ) : (
                              <div className="flex items-center gap-0.5 shrink-0">
                                <a
                                  href={getArtifactRawUrl(art.id, true)}
                                  download={art.filename}
                                  onClick={(e) => e.stopPropagation()}
                                  className="p-1.5 rounded-full hover:bg-[var(--bg-hover)] hover:text-[var(--accent)] transition-colors shrink-0"
                                  title="Baixar arquivo"
                                  aria-label={`Baixar ${art.filename}`}
                                >
                                  <Download className="w-3.5 h-3.5" />
                                </a>
                                <button
                                  type="button"
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    setConfirmDeleteId(art.id);
                                  }}
                                  className="p-1.5 rounded-full hover:bg-[var(--danger-soft)] hover:text-[var(--danger)] transition-colors shrink-0"
                                  title="Excluir artefato"
                                  aria-label={`Excluir ${art.filename}`}
                                >
                                  <Trash2 className="w-3.5 h-3.5" />
                                </button>
                              </div>
                            )}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                ) : (
                  <div className="divide-y divide-[var(--border-subtle)] rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-elevated)] overflow-hidden">
                    {group.items.map((art) => {
                      const meta = getArtifactVisualMeta(art);
                      const Icon = meta.icon;
                      const ext = getFileExtension(
                        art.filename,
                        art.artifact_type
                      );
                      const isImage = art.artifact_type === "image";

                      return (
                        <div
                          key={art.id}
                          role="button"
                          tabIndex={0}
                          onClick={() => onOpenArtifact(art, false)}
                          onKeyDown={(e) => {
                            if (e.key === "Enter" || e.key === " ") {
                              e.preventDefault();
                              onOpenArtifact(art, false);
                            }
                          }}
                          className="cursor-pointer px-3.5 py-2.5 hover:bg-[var(--bg-hover)] transition-colors flex items-center justify-between gap-3"
                        >
                          <div className="flex items-center gap-3 min-w-0 flex-1">
                            {isImage ? (
                              /* eslint-disable-next-line @next/next/no-img-element */
                              <img
                                src={getArtifactRawUrl(art.id)}
                                alt={art.title || art.filename}
                                className="w-9 h-9 rounded-xl object-cover border border-[var(--border-subtle)] shrink-0"
                              />
                            ) : (
                              <div
                                className={`w-9 h-9 rounded-xl flex items-center justify-center shrink-0 ${meta.iconBgClass}`}
                              >
                                <Icon className="w-4 h-4" />
                              </div>
                            )}

                            <div className="min-w-0 flex-1">
                              <div className="text-xs font-semibold text-[var(--text-primary)] truncate">
                                {art.title || art.filename}
                              </div>
                              <div className="text-[11px] text-[var(--text-secondary)] truncate font-mono">
                                {art.filename}
                              </div>
                            </div>
                          </div>

                          <div className="flex items-center gap-3 shrink-0">
                            <span
                              className={`hidden sm:inline-flex px-2 py-0.5 rounded-full border text-[10px] font-mono font-semibold uppercase ${meta.badgeClass}`}
                            >
                              {ext}
                            </span>
                            <span className="hidden md:inline text-[11px] text-[var(--text-secondary)] w-16 text-right">
                              {formatBytes(art.size_bytes)}
                            </span>
                            <span className="hidden sm:inline text-[11px] text-[var(--text-secondary)] w-16 text-right">
                              {formatRelativeDate(
                                art.updated_at || art.created_at
                              )}
                            </span>
                            {confirmDeleteId === art.id ? (
                              <div
                                className="flex items-center gap-1 shrink-0"
                                onClick={(e) => e.stopPropagation()}
                              >
                                <span className="text-[11px] font-medium text-[var(--danger)]">
                                  Excluir?
                                </span>
                                <button
                                  type="button"
                                  disabled={deletingId === art.id}
                                  onClick={(e) => void handleConfirmDelete(e, art.id)}
                                  className="px-2 py-0.5 rounded-full bg-[var(--danger)] text-white text-[10px] font-semibold hover:opacity-90 disabled:opacity-50"
                                >
                                  {deletingId === art.id ? "..." : "Sim"}
                                </button>
                                <button
                                  type="button"
                                  disabled={deletingId === art.id}
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    setConfirmDeleteId(null);
                                  }}
                                  className="px-2 py-0.5 rounded-full border border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] text-[10px] font-medium"
                                >
                                  Não
                                </button>
                              </div>
                            ) : (
                              <div className="flex items-center gap-0.5 shrink-0">
                                <a
                                  href={getArtifactRawUrl(art.id, true)}
                                  download={art.filename}
                                  onClick={(e) => e.stopPropagation()}
                                  className="p-1.5 rounded-full hover:bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:text-[var(--accent)] transition-colors"
                                  title="Baixar arquivo"
                                  aria-label={`Baixar ${art.filename}`}
                                >
                                  <Download className="w-3.5 h-3.5" />
                                </a>
                                <button
                                  type="button"
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    setConfirmDeleteId(art.id);
                                  }}
                                  className="p-1.5 rounded-full hover:bg-[var(--danger-soft)] text-[var(--text-secondary)] hover:text-[var(--danger)] transition-colors"
                                  title="Excluir artefato"
                                  aria-label={`Excluir ${art.filename}`}
                                >
                                  <Trash2 className="w-3.5 h-3.5" />
                                </button>
                              </div>
                            )}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </section>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
