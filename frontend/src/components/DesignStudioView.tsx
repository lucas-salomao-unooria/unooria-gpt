"use client";

import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { withBasePath } from "@/lib/basePath";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import {
  AlertCircle,
  ArrowLeft,
  ArrowRight,
  ArrowUp,
  Building2,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Code2,
  Columns2,
  Component,
  Download,
  ExternalLink,
  Eye,
  FileCode2,
  FileText,
  FolderKanban,
  Globe,
  Image as ImageIcon,
  KeyRound,
  Layers,
  LayoutTemplate,
  Loader2,
  Maximize2,
  MessageSquarePlus,
  Mic,
  Minimize2,
  Monitor,
  Palette,
  Pencil,
  PenTool,
  Pin,
  Play,
  Plug,
  Plus,
  Presentation,
  RefreshCw,
  Save,
  Search,
  Send,
  ShieldAlert,
  ShieldCheck,
  Smartphone,
  Sparkles,
  Square,
  Tablet,
  Trash2,
  Wand2,
  Wrench,
  X,
} from "lucide-react";
import { PermissionPromptCard } from "@/components/PermissionPromptCard";
import { useVoiceInput } from "@/components/useVoiceInput";
import {
  connectClaudeDesign,
  createDesignSession,
  createDesignSystem,
  deleteDesignSession,
  deleteDesignSystem,
  getArtifactDetail,
  getArtifactRawUrl,
  getDesignHandoffUrl,
  getDesignSession,
  importOrgDesignSystems,
  resolvePermission,
  runDesignConsent,
  runDesignSync,
  stopChat,
  streamChat,
  updateArtifact,
  updateDesignSession,
  updateDesignSystem,
} from "@/lib/api";
import { MODEL_OPTIONS, formatBytes, formatRelativeDate } from "@/lib/templates";
import type {
  ArtifactDetailOut,
  ArtifactOut,
  AuthStatus,
  ClaudeDesignCatalogItemOut,
  ClaudeDesignConnectionOut,
  DesignCategory,
  DesignCommentItem,
  DesignConnectorStatusOut,
  DesignOverviewOut,
  DesignSessionDetailOut,
  DesignSystemOut,
  DesignVersionItem,
  MessageOut,
  PermissionDecision,
  PermissionMode,
  PermissionRequestItem,
  ProjectSummaryOut,
  SubscriptionModelOption,
  ToolCallItem,
} from "@/lib/types";

interface DesignStudioViewProps {
  overview: DesignOverviewOut | null;
  loading: boolean;
  projects: ProjectSummaryOut[];
  authStatus: AuthStatus | null;
  models?: SubscriptionModelOption[];
  onRefreshOverview: (forceRefresh?: boolean) => Promise<void>;
  onOpenSubscription: () => void;
  onOpenMcp: () => void;
  onBackToChat: () => void;
}

type StudioTab = "gallery" | "canvas" | "systems";
type GalleryFilter = "all" | "design_system" | "sessions";
type ArtifactTypeFilter = "all" | "html" | "code" | "docs" | "images";
type ViewportSize = "desktop" | "tablet" | "mobile";
type CanvasViewMode = "preview" | "code";

interface CreateTileOption {
  category: DesignCategory;
  label: string;
  hint: string;
  beta?: boolean;
  defaultTitle: string;
  accentFrom: string;
  accentTo: string;
  renderIcon: () => React.ReactNode;
}

const CREATE_NEW_TILES: CreateTileOption[] = [
  {
    category: "slides",
    label: "Apresentações",
    hint: "Decks executivos e slides interativos",
    defaultTitle: "Nova Apresentação",
    accentFrom: "#3B82F6",
    accentTo: "#6366F1",
    renderIcon: () => <Presentation className="w-5 h-5" />,
  },
  {
    category: "design",
    label: "Design",
    hint: "Telas, fluxos e protótipos de produto",
    defaultTitle: "Novo Design",
    accentFrom: "#EC4899",
    accentTo: "#8B5CF6",
    renderIcon: () => <LayoutTemplate className="w-5 h-5" />,
  },
  {
    category: "codebase_design",
    label: "Design na base de código",
    hint: "Componentes alinhados ao código real",
    defaultTitle: "Design na Base de Código",
    accentFrom: "#10B981",
    accentTo: "#0EA5E9",
    renderIcon: () => <Code2 className="w-5 h-5" />,
  },
  {
    category: "design_system",
    label: "Sistema de design",
    hint: "Tokens, temas, tipografia e padrões",
    defaultTitle: "Novo Sistema de Design",
    accentFrom: "#F59E0B",
    accentTo: "#EF4444",
    renderIcon: () => <Palette className="w-5 h-5" />,
  },
  {
    category: "whiteboard",
    label: "Quadro branco",
    hint: "Fluxogramas, arquitetura e wireframes",
    beta: true,
    defaultTitle: "Novo Quadro Branco",
    accentFrom: "#06B6D4",
    accentTo: "#3B82F6",
    renderIcon: () => <PenTool className="w-5 h-5" />,
  },
  {
    category: "motion",
    label: "Motion",
    hint: "Microinterações, transições e animações",
    beta: true,
    defaultTitle: "Novo Projeto Motion",
    accentFrom: "#8B5CF6",
    accentTo: "#EC4899",
    renderIcon: () => <Play className="w-5 h-5" />,
  },
];

const CATEGORY_OPTIONS: Array<{
  value: DesignCategory;
  label: string;
  hint: string;
}> = [
  { value: "slides", label: "Apresentações", hint: "Apresentação executiva HTML" },
  { value: "design", label: "Design", hint: "Telas e fluxos interativos" },
  {
    value: "codebase_design",
    label: "Design na base de código",
    hint: "UI alinhada a componentes do código",
  },
  {
    value: "design_system",
    label: "Sistema de design",
    hint: "Biblioteca de tokens e componentes",
  },
  { value: "whiteboard", label: "Quadro branco", hint: "Diagramas e fluxos visuais" },
  { value: "motion", label: "Motion", hint: "Animações e transições interativas" },
  { value: "prototype", label: "Protótipo Web", hint: "App interativo, fluxos e UI" },
  { value: "landing", label: "Landing Page", hint: "Página de produto ou campanha" },
  { value: "dashboard", label: "Dashboard", hint: "Métricas, gráficos e tabelas" },
  { value: "marketing", label: "Marketing", hint: "Materiais visuais e banners" },
  { value: "diagram", label: "Diagrama", hint: "Fluxos, arquitetura e mapas" },
];

const PERMISSION_OPTIONS: Array<{ value: PermissionMode; label: string }> = [
  { value: "acceptEdits", label: "Aceitar edições" },
  { value: "default", label: "Perguntar" },
  { value: "bypassPermissions", label: "Acesso Total" },
];

const PREVIEWABLE_TYPES = new Set([
  "html",
  "svg",
  "markdown",
  "document",
  "pdf",
  "image",
]);

const CODE_EDITABLE_TYPES = new Set([
  "html",
  "svg",
  "markdown",
  "document",
  "code",
  "csv",
]);

interface ParsedDesignTokens {
  primary: string;
  secondary: string;
  background: string;
  surface: string;
  text: string;
  fontFamily: string;
  borderRadius: string;
}

function readTokenColors(tokens: Record<string, unknown> | undefined | null): ParsedDesignTokens {
  const safe = tokens && typeof tokens === "object" ? tokens : {};
  const nestedColors =
    safe.colors && typeof safe.colors === "object"
      ? (safe.colors as Record<string, unknown>)
      : safe;

  const pickColor = (key: string, fallback: string): string => {
    const raw = nestedColors[key] ?? safe[key];
    return typeof raw === "string" && /^#[0-9a-fA-F]{3,8}$/.test(raw.trim())
      ? raw.trim()
      : fallback;
  };

  const fontRaw =
    safe.fontFamily ??
    safe.font_family ??
    (safe.typography && typeof safe.typography === "object"
      ? (safe.typography as Record<string, unknown>).fontFamily
      : undefined);

  const radiusRaw = safe.borderRadius ?? safe.border_radius;

  return {
    primary: pickColor("primary", "#1B6EF3"),
    secondary: pickColor("secondary", "#6366F1"),
    background: pickColor("background", "#F8FAFD"),
    surface: pickColor("surface", "#FFFFFF"),
    text: pickColor("text", "#1F1F1F"),
    fontFamily:
      typeof fontRaw === "string" && fontRaw.trim()
        ? fontRaw.trim()
        : "Inter, system-ui, sans-serif",
    borderRadius:
      typeof radiusRaw === "string" && radiusRaw.trim()
        ? radiusRaw.trim()
        : "12px",
  };
}

function getConsentBadgeInfo(status: string | undefined): {
  label: string;
  className: string;
  authorized: boolean;
} {
  const norm = (status || "").toLowerCase();
  if (
    norm === "authorized" ||
    norm === "granted" ||
    norm === "consented" ||
    norm === "active" ||
    norm === "enabled"
  ) {
    return {
      label: "Autorizado",
      className: "bg-[var(--success-soft)] text-[var(--success)] border-[var(--success)]/30",
      authorized: true,
    };
  }
  if (norm === "revoked" || norm === "denied") {
    return {
      label: "Revogado",
      className: "bg-[var(--danger-soft)] text-[var(--danger)] border-[var(--danger)]/30",
      authorized: false,
    };
  }
  return {
    label: "Pendente",
    className: "bg-[var(--warning-soft)] text-[var(--warning)] border-[var(--warning)]/30",
    authorized: false,
  };
}

function getConnectionBadgeInfo(conn?: ClaudeDesignConnectionOut | null): {
  label: string;
  className: string;
  connected: boolean;
} {
  if (!conn) {
    return {
      label: "Verificando conexão",
      className: "bg-[var(--bg-elevated)] text-[var(--text-secondary)] border-[var(--border-subtle)]",
      connected: false,
    };
  }
  switch (conn.status) {
    case "connected":
      return {
        label: "MCP Conectado",
        className: "bg-[var(--success-soft)] text-[var(--success)] border-[var(--success)]/30",
        connected: true,
      };
    case "auth_required":
      return {
        label: "Requer Login OAuth",
        className: "bg-[var(--warning-soft)] text-[var(--warning)] border-[var(--warning)]/30",
        connected: false,
      };
    case "error":
      return {
        label: "Erro de conexão",
        className: "bg-[var(--danger-soft)] text-[var(--danger)] border-[var(--danger)]/30",
        connected: false,
      };
    case "not_configured":
    default:
      return {
        label: "Não configurado",
        className: "bg-[var(--bg-elevated)] text-[var(--text-secondary)] border-[var(--border-subtle)]",
        connected: false,
      };
  }
}

const CATALOG_PALETTE_PRESETS = [
  { primary: "#2563EB", secondary: "#7C3AED", surface: "#EFF6FF", accent: "#DBEAFE" },
  { primary: "#DB2777", secondary: "#9333EA", surface: "#FDF2F8", accent: "#FCE7F3" },
  { primary: "#059669", secondary: "#0284C7", surface: "#ECFDF5", accent: "#D1FAE5" },
  { primary: "#D97706", secondary: "#DC2626", surface: "#FFFBEB", accent: "#FEF3C7" },
  { primary: "#0891B2", secondary: "#4F46E5", surface: "#ECFEFF", accent: "#CFFAFE" },
  { primary: "#E11D48", secondary: "#F97316", surface: "#FFF1F2", accent: "#FFE4E6" },
];

function getCatalogPalette(
  item: ClaudeDesignCatalogItemOut,
  linkedSystem?: DesignSystemOut | null
) {
  if (linkedSystem?.tokens) {
    const parsed = readTokenColors(linkedSystem.tokens);
    if (parsed.primary !== "#1B6EF3" || parsed.secondary !== "#6366F1") {
      return {
        primary: parsed.primary,
        secondary: parsed.secondary,
        surface: parsed.background,
        accent: parsed.surface,
      };
    }
  }
  const key = `${item.id}-${item.name}-${item.css_prefix || ""}`;
  let hash = 0;
  for (let i = 0; i < key.length; i++) {
    hash = (hash * 31 + key.charCodeAt(i)) >>> 0;
  }
  return CATALOG_PALETTE_PRESETS[hash % CATALOG_PALETTE_PRESETS.length];
}

function getCatalogKindLabel(kind: ClaudeDesignCatalogItemOut["kind"]): string {
  switch (kind) {
    case "design_system":
      return "Design System";
    case "presentation":
      return "Apresentação";
    case "whiteboard":
      return "Quadro branco";
    case "motion":
      return "Motion";
    case "design":
    default:
      return "Design";
  }
}

interface OrgSystemMetadata {
  artifactUrl: string | null;
  namespace: string | null;
  cssPrefix: string | null;
  lightThemeAttr: string | null;
  components: string[];
}

function extractSystemMetadata(ds?: DesignSystemOut | null): OrgSystemMetadata {
  if (!ds || !ds.tokens || typeof ds.tokens !== "object") {
    return {
      artifactUrl: null,
      namespace: null,
      cssPrefix: null,
      lightThemeAttr: null,
      components: [],
    };
  }
  const t = ds.tokens as Record<string, unknown>;
  const artifactUrl =
    typeof t.artifact_url === "string" && t.artifact_url.trim()
      ? t.artifact_url.trim()
      : null;
  const namespace =
    typeof t.namespace === "string" && t.namespace.trim()
      ? t.namespace.trim()
      : null;
  const cssPrefix =
    typeof t.css_prefix === "string" && t.css_prefix.trim()
      ? t.css_prefix.trim()
      : null;
  const lightThemeAttr =
    typeof t.light_theme_attr === "string" && t.light_theme_attr.trim()
      ? t.light_theme_attr.trim()
      : null;
  const components = Array.isArray(t.components)
    ? t.components.map((c) => String(c).trim()).filter(Boolean)
    : [];

  return {
    artifactUrl,
    namespace,
    cssPrefix,
    lightThemeAttr,
    components,
  };
}

interface CatalogComponentsModalProps {
  item: ClaudeDesignCatalogItemOut | null;
  busy: boolean;
  onClose: () => void;
  onCreateWithItem: (item: ClaudeDesignCatalogItemOut) => Promise<void>;
}

function CatalogComponentsModal({
  item,
  busy,
  onClose,
  onCreateWithItem,
}: CatalogComponentsModalProps) {
  const [query, setQuery] = useState("");

  if (!item) return null;

  const q = query.trim().toLowerCase();
  const filteredComponents = q
    ? item.components.filter((c) => c.toLowerCase().includes(q))
    : item.components;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/55 backdrop-blur-[2px] p-4"
      onClick={onClose}
    >
      <div
        className="w-full max-w-2xl max-h-[88vh] flex flex-col rounded-3xl border border-[var(--border-subtle)] bg-[var(--bg-elevated)] shadow-2xl overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="px-5 py-4 border-b border-[var(--border-subtle)] bg-[var(--bg-surface)] flex items-start justify-between gap-3">
          <div className="min-w-0 space-y-1">
            <div className="flex flex-wrap items-center gap-2">
              <div className="w-8 h-8 rounded-xl bg-[var(--accent-soft)] text-[var(--accent)] flex items-center justify-center shrink-0">
                <Component className="w-4 h-4" />
              </div>
              <h3 className="text-sm font-semibold text-[var(--text-primary)] truncate">
                {item.name}
              </h3>
              <span className="rounded-full bg-[var(--accent-soft)] text-[var(--accent)] px-2.5 py-0.5 text-[10px] font-semibold">
                {item.component_count || item.components.length} componentes
              </span>
            </div>
            {item.description && (
              <p className="text-xs text-[var(--text-secondary)]">
                {item.description}
              </p>
            )}
          </div>

          <button
            type="button"
            onClick={onClose}
            className="p-1.5 rounded-full text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] shrink-0"
            aria-label="Fechar inspeção de componentes"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="flex-1 overflow-y-auto p-5 space-y-4">
          {/* Metadados técnicos do DS */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 text-xs">
            {item.namespace && (
              <div className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3 py-2">
                <div className="text-[10px] font-semibold uppercase tracking-wider text-[var(--text-secondary)]">
                  Namespace JS
                </div>
                <div className="font-mono text-[var(--text-primary)] mt-0.5">
                  window.{item.namespace}
                </div>
              </div>
            )}
            {item.css_prefix && (
              <div className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3 py-2">
                <div className="text-[10px] font-semibold uppercase tracking-wider text-[var(--text-secondary)]">
                  Prefixo CSS
                </div>
                <div className="font-mono text-[var(--text-primary)] mt-0.5">
                  {item.css_prefix}
                </div>
              </div>
            )}
            {item.light_theme_attr && (
              <div className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3 py-2">
                <div className="text-[10px] font-semibold uppercase tracking-wider text-[var(--text-secondary)]">
                  Atributo de Tema Claro
                </div>
                <div className="font-mono text-[var(--text-primary)] mt-0.5">
                  {item.light_theme_attr}
                </div>
              </div>
            )}
            {(item.plugin_name || item.author) && (
              <div className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3 py-2">
                <div className="text-[10px] font-semibold uppercase tracking-wider text-[var(--text-secondary)]">
                  Origem / Autor
                </div>
                <div className="text-[var(--text-primary)] mt-0.5 truncate">
                  {[item.plugin_name, item.author].filter(Boolean).join(" • ")}
                </div>
              </div>
            )}
          </div>

          {item.artifact_url && (
            <div className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-app)] px-3.5 py-2.5 flex items-center justify-between gap-3">
              <div className="min-w-0">
                <div className="text-[10px] font-semibold uppercase tracking-wider text-[var(--text-secondary)]">
                  Artefato Oficial Claude Design
                </div>
                <div className="text-xs font-mono text-[var(--accent)] truncate">
                  {item.artifact_url}
                </div>
              </div>
              <a
                href={item.artifact_url}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1 rounded-full border border-[var(--border-subtle)] bg-[var(--bg-surface)] hover:border-[var(--accent)]/50 px-3 py-1.5 text-[11px] font-medium text-[var(--accent)] shrink-0"
              >
                <span>Abrir</span>
                <ExternalLink className="w-3 h-3" />
              </a>
            </div>
          )}

          {/* Busca + Chips de Componentes */}
          <div className="space-y-2.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-xs font-semibold text-[var(--text-primary)]">
                Componentes ({filteredComponents.length}
                {q ? ` de ${item.components.length}` : ""})
              </span>
              <div className="relative w-full sm:w-64">
                <Search className="w-3.5 h-3.5 text-[var(--text-secondary)] absolute left-3 top-1/2 -translate-y-1/2" />
                <input
                  type="text"
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  placeholder="Filtrar componente (ex: PostCard)..."
                  className="w-full rounded-full border border-[var(--border-subtle)] bg-[var(--bg-app)] pl-8 pr-3 py-1.5 text-xs text-[var(--text-primary)] focus:outline-none focus:border-[var(--accent)]"
                />
              </div>
            </div>

            {filteredComponents.length === 0 ? (
              <div className="rounded-2xl border border-dashed border-[var(--border-subtle)] p-6 text-center text-xs text-[var(--text-secondary)]">
                Nenhum componente encontrado para &ldquo;{query}&rdquo;.
              </div>
            ) : (
              <div className="flex flex-wrap gap-1.5 max-h-60 overflow-y-auto p-3 rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-app)]">
                {filteredComponents.map((comp) => (
                  <span
                    key={comp}
                    className="inline-flex items-center gap-1 rounded-full border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2.5 py-1 text-[11px] font-mono text-[var(--text-primary)]"
                  >
                    <span className="w-1.5 h-1.5 rounded-full bg-[var(--accent)]" />
                    <span>{comp}</span>
                  </span>
                ))}
              </div>
            )}
          </div>
        </div>

        <div className="px-5 py-3.5 border-t border-[var(--border-subtle)] bg-[var(--bg-surface)] flex flex-wrap items-center justify-between gap-2">
          <button
            type="button"
            onClick={onClose}
            className="rounded-full border border-[var(--border-subtle)] bg-[var(--bg-elevated)] hover:bg-[var(--bg-hover)] px-4 py-1.5 text-xs font-medium text-[var(--text-primary)]"
          >
            Fechar
          </button>

          <button
            type="button"
            disabled={busy}
            onClick={() => void onCreateWithItem(item)}
            className="inline-flex items-center gap-1.5 rounded-full bg-[var(--accent)] hover:bg-[var(--accent-hover)] text-white dark:text-[var(--brand-navy)] px-4 py-1.5 text-xs font-semibold transition-colors disabled:opacity-50"
          >
            {busy ? (
              <Loader2 className="w-3.5 h-3.5 animate-spin" />
            ) : (
              <Sparkles className="w-3.5 h-3.5" />
            )}
            <span>Criar com este DS</span>
          </button>
        </div>
      </div>
    </div>
  );
}

interface QuickCreateStudioModalProps {
  tile: CreateTileOption | null;
  orgItems: ClaudeDesignCatalogItemOut[];
  localSystems: DesignSystemOut[];
  projects: ProjectSummaryOut[];
  creating: boolean;
  onClose: () => void;
  onConfirm: (params: {
    title: string;
    category: DesignCategory;
    selectedDsValue: string;
    projectId: string | null;
  }) => Promise<void>;
}

function QuickCreateStudioModal({
  tile,
  orgItems,
  localSystems,
  projects,
  creating,
  onClose,
  onConfirm,
}: QuickCreateStudioModalProps) {
  const dsCatalogItems = useMemo(
    () => orgItems.filter((item) => item.kind === "design_system"),
    [orgItems]
  );

  const defaultSelection = useMemo(() => {
    if (dsCatalogItems.length > 0) {
      return `catalog:${dsCatalogItems[0].id}`;
    }
    const defLocal = localSystems.find((s) => s.is_default) || localSystems[0];
    return defLocal ? `local:${defLocal.id}` : "";
  }, [dsCatalogItems, localSystems]);

  const [title, setTitle] = useState(tile?.defaultTitle || "");
  const [category, setCategory] = useState<DesignCategory>(
    tile?.category || "design"
  );
  const [selectedDsValue, setSelectedDsValue] = useState(defaultSelection);
  const [projectId, setProjectId] = useState("");

  if (!tile) return null;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    await onConfirm({
      title: title.trim() || tile.defaultTitle,
      category,
      selectedDsValue,
      projectId: projectId || null,
    });
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/55 backdrop-blur-[2px] p-4"
      onClick={onClose}
    >
      <div
        className="w-full max-w-lg rounded-3xl border border-[var(--border-subtle)] bg-[var(--bg-elevated)] shadow-2xl overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="px-5 py-4 border-b border-[var(--border-subtle)] bg-[var(--bg-surface)] flex items-center justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <div
              className="w-9 h-9 rounded-xl text-white flex items-center justify-center shrink-0"
              style={{
                background: `linear-gradient(135deg, ${tile.accentFrom}, ${tile.accentTo})`,
              }}
            >
              {tile.renderIcon()}
            </div>
            <div>
              <div className="flex items-center gap-2">
                <h3 className="text-sm font-semibold text-[var(--text-primary)]">
                  Nova criação no Studio
                </h3>
                {tile.beta && (
                  <span className="rounded-full bg-[var(--accent-soft)] text-[var(--accent)] px-2 py-0.5 text-[10px] font-semibold">
                    Beta
                  </span>
                )}
              </div>
              <p className="text-[11px] text-[var(--text-secondary)]">
                {tile.label} • {tile.hint}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1.5 rounded-full text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="p-5 space-y-4">
          <div>
            <label className="block text-xs font-medium text-[var(--text-secondary)] mb-1">
              Título da criação
            </label>
            <input
              type="text"
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              placeholder={tile.defaultTitle}
              autoFocus
              className="w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-app)] px-3 py-2 text-xs text-[var(--text-primary)] focus:outline-none focus:border-[var(--accent)]"
            />
          </div>

          <div>
            <label className="block text-xs font-medium text-[var(--text-secondary)] mb-1">
              Tipo de criação
            </label>
            <select
              value={category}
              onChange={(e) => setCategory(e.target.value as DesignCategory)}
              className="w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-app)] px-3 py-2 text-xs text-[var(--text-primary)] focus:outline-none focus:border-[var(--accent)]"
            >
              {CREATE_NEW_TILES.map((opt) => (
                <option key={opt.category} value={opt.category}>
                  {opt.label}
                  {opt.beta ? " (Beta)" : ""}
                </option>
              ))}
            </select>
          </div>

          <div>
            <label className="block text-xs font-medium text-[var(--text-secondary)] mb-1">
              Design System da Organização
            </label>
            <select
              value={selectedDsValue}
              onChange={(e) => setSelectedDsValue(e.target.value)}
              className="w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-app)] px-3 py-2 text-xs text-[var(--text-primary)] focus:outline-none focus:border-[var(--accent)]"
            >
              <option value="">Sem Design System (livre)</option>
              {dsCatalogItems.length > 0 && (
                <optgroup label="Design Systems da Organização">
                  {dsCatalogItems.map((ds) => (
                    <option key={ds.id} value={`catalog:${ds.id}`}>
                      {ds.name} ({ds.component_count || ds.components.length}{" "}
                      componentes)
                    </option>
                  ))}
                </optgroup>
              )}
              {localSystems.filter(
                (ls) =>
                  !dsCatalogItems.some((ci) => ci.local_system_id === ls.id)
              ).length > 0 && (
                <optgroup label="Outros Design Systems Locais">
                  {localSystems
                    .filter(
                      (ls) =>
                        !dsCatalogItems.some(
                          (ci) => ci.local_system_id === ls.id
                        )
                    )
                    .map((ls) => (
                      <option key={ls.id} value={`local:${ls.id}`}>
                        {ls.name}
                        {ls.is_default ? " (Padrão)" : ""}
                      </option>
                    ))}
                </optgroup>
              )}
            </select>
            <p className="text-[11px] text-[var(--text-secondary)] mt-1">
              Os tokens, namespace e componentes reais do Design System selecionado serão injetados automaticamente no prompt.
            </p>
          </div>

          {projects.length > 0 && (
            <div>
              <label className="block text-xs font-medium text-[var(--text-secondary)] mb-1">
                Projeto (opcional)
              </label>
              <select
                value={projectId}
                onChange={(e) => setProjectId(e.target.value)}
                className="w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-app)] px-3 py-2 text-xs text-[var(--text-primary)] focus:outline-none focus:border-[var(--accent)]"
              >
                <option value="">Sem projeto associado</option>
                {projects.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                  </option>
                ))}
              </select>
            </div>
          )}

          <div className="pt-3 border-t border-[var(--border-subtle)] flex items-center justify-end gap-2">
            <button
              type="button"
              onClick={onClose}
              className="rounded-full border border-[var(--border-subtle)] bg-[var(--bg-surface)] hover:bg-[var(--bg-hover)] px-4 py-2 text-xs font-medium text-[var(--text-primary)]"
            >
              Cancelar
            </button>
            <button
              type="submit"
              disabled={creating}
              className="inline-flex items-center gap-1.5 rounded-full bg-[var(--accent)] hover:bg-[var(--accent-hover)] text-white dark:text-[var(--brand-navy)] px-4 py-2 text-xs font-semibold disabled:opacity-50"
            >
              {creating ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
              ) : (
                <ArrowRight className="w-3.5 h-3.5" />
              )}
              <span>Abrir no Studio</span>
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}

function getArtifactIcon(type: string) {
  switch (type) {
    case "html":
      return <Globe className="w-4 h-4 text-[var(--accent)] shrink-0" />;
    case "image":
    case "svg":
      return <ImageIcon className="w-4 h-4 text-[var(--accent)] shrink-0" />;
    case "markdown":
    case "document":
    case "pdf":
      return <FileText className="w-4 h-4 text-[var(--accent)] shrink-0" />;
    default:
      return <FileCode2 className="w-4 h-4 text-[var(--accent)] shrink-0" />;
  }
}

function inferCategoryFromArtifact(art: ArtifactOut): DesignCategory {
  const text = `${art.title} ${art.filename}`.toLowerCase();
  if (text.includes("slide") || text.includes("deck") || text.includes("apresent")) {
    return "slides";
  }
  if (text.includes("dash") || text.includes("metric") || text.includes("chart")) {
    return "dashboard";
  }
  if (text.includes("landing") || text.includes("hero")) {
    return "landing";
  }
  if (text.includes("diagram") || art.artifact_type === "svg") {
    return "diagram";
  }
  if (text.includes("banner") || text.includes("post") || text.includes("mkt")) {
    return "marketing";
  }
  return "prototype";
}

function matchesArtifactFilter(art: ArtifactOut, filter: ArtifactTypeFilter): boolean {
  if (filter === "all") return true;
  if (filter === "html") return art.artifact_type === "html";
  if (filter === "code") {
    return art.artifact_type === "code" || art.artifact_type === "csv";
  }
  if (filter === "docs") {
    return (
      art.artifact_type === "markdown" ||
      art.artifact_type === "document" ||
      art.artifact_type === "pdf"
    );
  }
  if (filter === "images") {
    return art.artifact_type === "svg" || art.artifact_type === "image";
  }
  return true;
}

function CompactToolTrace({ tools }: { tools: ToolCallItem[] }) {
  const [expanded, setExpanded] = useState(false);
  if (tools.length === 0) return null;

  const runningCount = tools.filter(
    (t) => t.status === "running" && t.result === undefined
  ).length;
  const errorCount = tools.filter((t) => t.is_error || t.status === "error").length;

  return (
    <div className="mb-2 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-app)]/70 overflow-hidden">
      <button
        type="button"
        onClick={() => setExpanded((prev) => !prev)}
        className="w-full flex items-center justify-between gap-2 px-2.5 py-1.5 text-[11px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] transition-colors"
      >
        <span className="inline-flex items-center gap-1.5 min-w-0 truncate">
          {runningCount > 0 ? (
            <Loader2 className="w-3 h-3 animate-spin text-[var(--accent)] shrink-0" />
          ) : (
            <Wrench className="w-3 h-3 text-[var(--accent)] shrink-0" />
          )}
          <span className="truncate font-medium">
            {tools.length} {tools.length === 1 ? "ferramenta usada" : "ferramentas usadas"}
            {runningCount > 0 ? ` (${runningCount} em execução)` : ""}
            {errorCount > 0 ? ` • ${errorCount} erro` : ""}
          </span>
        </span>
        {expanded ? (
          <ChevronDown className="w-3 h-3 shrink-0" />
        ) : (
          <ChevronRight className="w-3 h-3 shrink-0" />
        )}
      </button>

      {expanded && (
        <div className="border-t border-[var(--border-subtle)] px-2.5 py-2 space-y-1.5 max-h-44 overflow-y-auto">
          {tools.map((tool, idx) => (
            <div
              key={tool.id || `${tool.name}-${idx}`}
              className="flex items-center justify-between gap-2 text-[11px]"
            >
              <span className="font-mono text-[var(--text-primary)] truncate">
                {tool.name}
              </span>
              {tool.status === "running" && tool.result === undefined ? (
                <span className="text-[10px] text-[var(--accent)] shrink-0">
                  Executando
                </span>
              ) : tool.is_error || tool.status === "error" ? (
                <span className="text-[10px] text-[var(--danger)] shrink-0">
                  Erro
                </span>
              ) : (
                <span className="text-[10px] text-[var(--success)] shrink-0">
                  OK
                </span>
              )}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

interface DesignSystemModalProps {
  open: boolean;
  editingSystem: DesignSystemOut | null;
  orgArtifacts: ArtifactOut[];
  onClose: () => void;
  onSaved: (saved: DesignSystemOut) => Promise<void>;
  onExtractWithClaude: (artifactIds: string[], systemName: string) => Promise<void>;
}

function DesignSystemModal({
  open,
  editingSystem,
  orgArtifacts,
  onClose,
  onSaved,
  onExtractWithClaude,
}: DesignSystemModalProps) {
  const initialTokens = useMemo(
    () => readTokenColors(editingSystem?.tokens),
    [editingSystem]
  );

  const [name, setName] = useState(editingSystem?.name || "");
  const [description, setDescription] = useState(editingSystem?.description || "");
  const [primary, setPrimary] = useState(initialTokens.primary);
  const [secondary, setSecondary] = useState(initialTokens.secondary);
  const [background, setBackground] = useState(initialTokens.background);
  const [surface, setSurface] = useState(initialTokens.surface);
  const [textColor, setTextColor] = useState(initialTokens.text);
  const [fontFamily, setFontFamily] = useState(initialTokens.fontFamily);
  const [borderRadius, setBorderRadius] = useState(initialTokens.borderRadius);
  const [guidelines, setGuidelines] = useState(editingSystem?.guidelines || "");
  const [isDefault, setIsDefault] = useState(Boolean(editingSystem?.is_default));
  const [sourceArtifactIds, setSourceArtifactIds] = useState<string[]>(
    editingSystem?.source_artifact_ids || []
  );
  const [saving, setSaving] = useState(false);
  const [extracting, setExtracting] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  if (!open) return null;

  const toggleSourceArtifact = (id: string) => {
    setSourceArtifactIds((prev) =>
      prev.includes(id) ? prev.filter((item) => item !== id) : [...prev, id]
    );
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!name.trim()) {
      setErrorMsg("Informe um nome para o Design System.");
      return;
    }
    setSaving(true);
    setErrorMsg(null);
    try {
      const tokens: Record<string, unknown> = {
        colors: {
          primary,
          secondary,
          background,
          surface,
          text: textColor,
        },
        primary,
        secondary,
        background,
        surface,
        text: textColor,
        fontFamily,
        borderRadius,
      };
      const payload = {
        name: name.trim(),
        description: description.trim(),
        tokens,
        guidelines: guidelines.trim(),
        source_artifact_ids: sourceArtifactIds,
        is_default: isDefault,
      };
      const saved = editingSystem
        ? await updateDesignSystem(editingSystem.id, payload)
        : await createDesignSystem(payload);
      await onSaved(saved);
      onClose();
    } catch (err) {
      setErrorMsg(
        err instanceof Error ? err.message : "Não foi possível salvar o Design System."
      );
    } finally {
      setSaving(false);
    }
  };

  const handleExtract = async () => {
    const ids =
      sourceArtifactIds.length > 0
        ? sourceArtifactIds
        : orgArtifacts.slice(0, 3).map((a) => a.id);
    if (ids.length === 0) {
      setErrorMsg("Selecione ao menos um artefato da organização para extrair tokens.");
      return;
    }
    setExtracting(true);
    setErrorMsg(null);
    try {
      await onExtractWithClaude(ids, name.trim() || "Design System da Organização");
      onClose();
    } catch (err) {
      setErrorMsg(
        err instanceof Error
          ? err.message
          : "Não foi possível iniciar a extração com o Claude."
      );
    } finally {
      setExtracting(false);
    }
  };

  const colorFields: Array<{
    label: string;
    value: string;
    onChange: (val: string) => void;
  }> = [
    { label: "Primária", value: primary, onChange: setPrimary },
    { label: "Secundária", value: secondary, onChange: setSecondary },
    { label: "Fundo", value: background, onChange: setBackground },
    { label: "Superfície", value: surface, onChange: setSurface },
    { label: "Texto", value: textColor, onChange: setTextColor },
  ];

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 backdrop-blur-[2px] p-4"
      onClick={onClose}
    >
      <div
        className="w-full max-w-2xl max-h-[90vh] flex flex-col rounded-3xl border border-[var(--border-subtle)] bg-[var(--bg-elevated)] shadow-2xl overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="px-5 py-4 border-b border-[var(--border-subtle)] bg-[var(--bg-surface)] flex items-center justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <div className="w-8 h-8 rounded-xl bg-[var(--accent-soft)] text-[var(--accent)] flex items-center justify-center">
              <Palette className="w-4 h-4" />
            </div>
            <div>
              <h3 className="text-sm font-semibold text-[var(--text-primary)]">
                {editingSystem ? "Editar Design System" : "Novo Design System"}
              </h3>
              <p className="text-[11px] text-[var(--text-secondary)]">
                Defina tokens visuais, diretrizes e artefatos de origem da organização
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1.5 rounded-full text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="flex-1 overflow-y-auto p-5 space-y-4">
          {errorMsg && (
            <div className="rounded-xl bg-[var(--danger-soft)] text-[var(--danger)] px-3 py-2 text-xs">
              {errorMsg}
            </div>
          )}

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className="block text-xs font-medium text-[var(--text-secondary)] mb-1">
                Nome *
              </label>
              <input
                type="text"
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="Ex: Sistema Corporativo Azul"
                className="w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-app)] px-3 py-2 text-xs text-[var(--text-primary)] focus:outline-none focus:border-[var(--accent)]"
                required
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-[var(--text-secondary)] mb-1">
                Descrição
              </label>
              <input
                type="text"
                value={description}
                onChange={(e) => setDescription(e.target.value)}
                placeholder="Identidade visual para produtos web e slides"
                className="w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-app)] px-3 py-2 text-xs text-[var(--text-primary)] focus:outline-none focus:border-[var(--accent)]"
              />
            </div>
          </div>

          <div>
            <label className="block text-xs font-medium text-[var(--text-secondary)] mb-2">
              Paleta de Cores (Tokens)
            </label>
            <div className="grid grid-cols-2 sm:grid-cols-5 gap-2.5">
              {colorFields.map((field) => (
                <label
                  key={field.label}
                  className="flex flex-col gap-1.5 rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-2.5 cursor-pointer"
                >
                  <span className="text-[11px] font-medium text-[var(--text-secondary)]">
                    {field.label}
                  </span>
                  <div className="flex items-center gap-2">
                    <input
                      type="color"
                      value={field.value}
                      onChange={(e) => field.onChange(e.target.value)}
                      className="w-7 h-7 rounded-lg border border-[var(--border-subtle)] bg-transparent cursor-pointer shrink-0"
                    />
                    <span className="font-mono text-[11px] text-[var(--text-primary)] uppercase">
                      {field.value}
                    </span>
                  </div>
                </label>
              ))}
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className="block text-xs font-medium text-[var(--text-secondary)] mb-1">
                Fonte Principal
              </label>
              <input
                type="text"
                value={fontFamily}
                onChange={(e) => setFontFamily(e.target.value)}
                placeholder="Inter, Plus Jakarta Sans, sans-serif"
                className="w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-app)] px-3 py-2 text-xs font-mono text-[var(--text-primary)] focus:outline-none focus:border-[var(--accent)]"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-[var(--text-secondary)] mb-1">
                Raio de Borda (Border Radius)
              </label>
              <input
                type="text"
                value={borderRadius}
                onChange={(e) => setBorderRadius(e.target.value)}
                placeholder="12px"
                className="w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-app)] px-3 py-2 text-xs font-mono text-[var(--text-primary)] focus:outline-none focus:border-[var(--accent)]"
              />
            </div>
          </div>

          <div>
            <label className="block text-xs font-medium text-[var(--text-secondary)] mb-1">
              Diretrizes em Markdown
            </label>
            <textarea
              rows={4}
              value={guidelines}
              onChange={(e) => setGuidelines(e.target.value)}
              placeholder="Ex: Use contraste WCAG AA, espaçamento de 24px entre cards, botões em formato pill e ícones lineares..."
              className="w-full rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-app)] px-3 py-2.5 text-xs text-[var(--text-primary)] focus:outline-none focus:border-[var(--accent)] resize-y"
            />
          </div>

          <div>
            <div className="flex items-center justify-between gap-2 mb-1.5">
              <label className="text-xs font-medium text-[var(--text-secondary)]">
                Artefatos da Organização de Origem ({sourceArtifactIds.length} selecionados)
              </label>
              {orgArtifacts.length > 0 && (
                <button
                  type="button"
                  onClick={handleExtract}
                  disabled={extracting || saving}
                  className="inline-flex items-center gap-1.5 rounded-full bg-[var(--accent-soft)] hover:opacity-85 border border-[var(--accent)]/30 px-3 py-1 text-[11px] font-semibold text-[var(--accent)] transition-opacity disabled:opacity-50"
                >
                  {extracting ? (
                    <Loader2 className="w-3 h-3 animate-spin" />
                  ) : (
                    <Wand2 className="w-3 h-3" />
                  )}
                  <span>Extrair Tokens dos Artefatos da Org com Claude</span>
                </button>
              )}
            </div>

            {orgArtifacts.length === 0 ? (
              <div className="rounded-2xl border border-dashed border-[var(--border-subtle)] p-3 text-xs text-[var(--text-secondary)]">
                Nenhum artefato disponível na organização ainda.
              </div>
            ) : (
              <div className="max-h-36 overflow-y-auto rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-app)] p-2 grid grid-cols-1 sm:grid-cols-2 gap-1.5">
                {orgArtifacts.map((art) => {
                  const selected = sourceArtifactIds.includes(art.id);
                  return (
                    <button
                      key={art.id}
                      type="button"
                      onClick={() => toggleSourceArtifact(art.id)}
                      className={`flex items-center gap-2 rounded-xl px-2.5 py-1.5 text-left text-xs border transition-colors ${
                        selected
                          ? "bg-[var(--accent-soft)] border-[var(--accent)]/40 text-[var(--text-primary)]"
                          : "bg-[var(--bg-surface)] border-transparent hover:border-[var(--border-subtle)] text-[var(--text-secondary)]"
                      }`}
                    >
                      <span
                        className={`w-4 h-4 rounded flex items-center justify-center border shrink-0 ${
                          selected
                            ? "bg-[var(--accent)] border-[var(--accent)] text-white dark:text-[var(--brand-navy)]"
                            : "border-[var(--border-subtle)] bg-[var(--bg-elevated)]"
                        }`}
                      >
                        {selected && <Check className="w-3 h-3" />}
                      </span>
                      <span className="truncate flex-1">{art.title || art.filename}</span>
                      <span className="text-[10px] font-mono uppercase opacity-70">
                        {art.artifact_type}
                      </span>
                    </button>
                  );
                })}
              </div>
            )}
          </div>

          <label className="inline-flex items-center gap-2 text-xs text-[var(--text-primary)] cursor-pointer pt-1">
            <input
              type="checkbox"
              checked={isDefault}
              onChange={(e) => setIsDefault(e.target.checked)}
              className="rounded border-[var(--border-subtle)] accent-[var(--accent)]"
            />
            <span>Definir como padrão da organização</span>
          </label>

          <div className="pt-3 border-t border-[var(--border-subtle)] flex items-center justify-end gap-2">
            <button
              type="button"
              onClick={onClose}
              className="rounded-full border border-[var(--border-subtle)] bg-[var(--bg-surface)] hover:bg-[var(--bg-hover)] px-4 py-2 text-xs font-medium text-[var(--text-primary)]"
            >
              Cancelar
            </button>
            <button
              type="submit"
              disabled={saving || extracting}
              className="inline-flex items-center gap-1.5 rounded-full bg-[var(--accent)] hover:bg-[var(--accent-hover)] text-white dark:text-[var(--brand-navy)] px-4 py-2 text-xs font-semibold disabled:opacity-50"
            >
              {saving ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
              ) : (
                <Save className="w-3.5 h-3.5" />
              )}
              <span>{editingSystem ? "Salvar alterações" : "Criar Design System"}</span>
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}

export function DesignStudioView({
  overview,
  loading,
  projects,
  authStatus,
  models,
  onRefreshOverview,
  onOpenSubscription,
  onOpenMcp,
  onBackToChat,
}: DesignStudioViewProps) {
  const [activeTab, setActiveTab] = useState<StudioTab>("gallery");

  // Sessão ativa no Estúdio
  const [activeSession, setActiveSession] = useState<DesignSessionDetailOut | null>(null);
  const [loadingSession, setLoadingSession] = useState(false);
  const [creatingSession, setCreatingSession] = useState(false);

  // Galeria Claude Design da Organização
  const [galleryFilter, setGalleryFilter] = useState<GalleryFilter>("all");
  const [gallerySearch, setGallerySearch] = useState("");
  const [inspectingCatalogItem, setInspectingCatalogItem] =
    useState<ClaudeDesignCatalogItemOut | null>(null);
  const [quickCreateTile, setQuickCreateTile] = useState<CreateTileOption | null>(
    null
  );
  const [creatingFromCatalogId, setCreatingFromCatalogId] = useState<string | null>(
    null
  );

  // Comandos /design-consent, /design-sync, /design connect e importação DS
  const [commandBusy, setCommandBusy] = useState<
    "consent" | "sync" | "connect" | "import" | null
  >(null);
  const [commandBanner, setCommandBanner] = useState<{
    ok: boolean;
    title: string;
    output: string;
  } | null>(null);

  // Aba Artefatos da Organização
  const [artifactSearch, setArtifactSearch] = useState("");
  const [artifactFilter, setArtifactFilter] = useState<ArtifactTypeFilter>("all");
  const [pendingRefArtifactIds, setPendingRefArtifactIds] = useState<string[]>([]);

  // Aba Design Systems
  const [dsModalOpen, setDsModalOpen] = useState(false);
  const [editingDs, setEditingDs] = useState<DesignSystemOut | null>(null);
  const [confirmDeleteDsId, setConfirmDeleteDsId] = useState<string | null>(null);
  const [deletingDsId, setDeletingDsId] = useState<string | null>(null);

  // Controles do Painel Esquerdo do Estúdio
  const [editingTitle, setEditingTitle] = useState("");
  const [refPickerOpen, setRefPickerOpen] = useState(false);
  const [refPickerQuery, setRefPickerQuery] = useState("");
  const [connectorOverrides, setConnectorOverrides] = useState<Record<string, boolean>>({});

  // Chat & Streaming dentro do Estúdio
  const modelList: SubscriptionModelOption[] = useMemo(
    () => (models && models.length > 0 ? models : [...MODEL_OPTIONS]),
    [models]
  );
  const [promptText, setPromptText] = useState("");
  const promptTextRef = useRef(promptText);
  useEffect(() => {
    promptTextRef.current = promptText;
  }, [promptText]);
  const [model, setModel] = useState<string>(() =>
    models && models.length > 0 ? models[0].id : "opus"
  );
  const activeModel = modelList.some((m) => m.id === model)
    ? model
    : modelList[0]?.id || "opus";
  const [permissionMode, setPermissionMode] = useState<PermissionMode>("acceptEdits");
  const [isStreaming, setIsStreaming] = useState(false);
  const [permissionRequests, setPermissionRequests] = useState<PermissionRequestItem[]>([]);
  const [studioError, setStudioError] = useState<string | null>(null);
  const [authRequiredHit, setAuthRequiredHit] = useState(false);

  // Canvas Direito
  const [selectedVersionArtifactId, setSelectedVersionArtifactId] = useState<string | null>(
    null
  );
  const [compareVersionArtifactId, setCompareVersionArtifactId] = useState<string | null>(
    null
  );
  const [compareMode, setCompareMode] = useState(false);
  const [viewport, setViewport] = useState<ViewportSize>("desktop");
  const [canvasMode, setCanvasMode] = useState<CanvasViewMode>("preview");
  const [canvasReloadKey, setCanvasReloadKey] = useState(0);
  const [fullscreen, setFullscreen] = useState(false);

  // Editor de código no Canvas
  const [artifactDetail, setArtifactDetail] = useState<ArtifactDetailOut | null>(null);
  const [editedCode, setEditedCode] = useState("");
  const [savingCode, setSavingCode] = useState(false);

  // Comentários posicionais no Canvas
  const [commentMode, setCommentMode] = useState(false);
  const [draftPin, setDraftPin] = useState<{ x: number; y: number } | null>(null);
  const [draftCommentText, setDraftCommentText] = useState("");
  const [savingComment, setSavingComment] = useState(false);

  const abortRef = useRef<AbortController | null>(null);
  const messagesEndRef = useRef<HTMLDivElement | null>(null);
  const activeSessionRef = useRef<DesignSessionDetailOut | null>(null);
  const pendingCommentIdsForBatchRef = useRef<string[]>([]);

  useEffect(() => {
    activeSessionRef.current = activeSession;
  }, [activeSession]);

  // Atalho Esc para sair de tela inteira ou fechar popover de pin
  useEffect(() => {
    if (!fullscreen && !draftPin) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        if (draftPin) {
          setDraftPin(null);
          setDraftCommentText("");
        } else if (fullscreen) {
          setFullscreen(false);
        }
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [fullscreen, draftPin]);

  const orgArtifacts = useMemo(() => overview?.org_artifacts || [], [overview]);
  const designSystems = useMemo(() => overview?.design_systems || [], [overview]);
  const connectors = useMemo(() => overview?.connectors || [], [overview]);
  const sessions = useMemo(() => overview?.sessions || [], [overview]);
  const orgName = overview?.org_name || "Organização";
  const syncedOrgPlugins = useMemo(
    () => overview?.synced_org_plugins || [],
    [overview]
  );
  const claudeDesignConnection = overview?.claude_design_connection ?? null;
  const claudeDesignItems = useMemo(
    () => overview?.claude_design_items || [],
    [overview]
  );
  const orgDesignSystemItems = useMemo(
    () => claudeDesignItems.filter((item) => item.kind === "design_system"),
    [claudeDesignItems]
  );

  const selectedConnectorNames = useMemo(
    () =>
      connectors
        .filter((c) => connectorOverrides[c.name] ?? c.enabled)
        .map((c) => c.name),
    [connectors, connectorOverrides]
  );

  const defaultDesignSystem = useMemo(
    () => designSystems.find((ds) => ds.is_default) || designSystems[0] || null,
    [designSystems]
  );

  // Artefato exibido no Canvas
  const activePreviewArtifactId = useMemo(() => {
    if (!activeSession) return null;
    if (selectedVersionArtifactId) return selectedVersionArtifactId;
    return activeSession.current_artifact_id || activeSession.current_artifact?.id || null;
  }, [activeSession, selectedVersionArtifactId]);

  const activePreviewArtifactMeta = useMemo<ArtifactOut | null>(() => {
    if (!activeSession || !activePreviewArtifactId) return null;
    if (activeSession.current_artifact?.id === activePreviewArtifactId) {
      return activeSession.current_artifact;
    }
    return (
      activeSession.artifacts.find((a) => a.id === activePreviewArtifactId) ||
      orgArtifacts.find((a) => a.id === activePreviewArtifactId) ||
      null
    );
  }, [activeSession, activePreviewArtifactId, orgArtifacts]);

  // Carrega detalhes do artefato exibido para modo Código e Markdown
  useEffect(() => {
    if (!activePreviewArtifactId) {
      return;
    }
    let active = true;
    getArtifactDetail(activePreviewArtifactId)
      .then((res) => {
        if (!active) return;
        setArtifactDetail(res);
        setEditedCode(res.content ?? "");
      })
      .catch(() => {
        if (!active) return;
        setArtifactDetail(null);
      });
    return () => {
      active = false;
    };
  }, [activePreviewArtifactId, canvasReloadKey]);

  // Rola mensagens ao receber deltas
  useEffect(() => {
    messagesEndRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [activeSession?.messages.length, isStreaming]);

  const loadSessionDetail = useCallback(async (sessionId: string) => {
    setLoadingSession(true);
    setStudioError(null);
    try {
      const detail = await getDesignSession(sessionId);
      setActiveSession(detail);
      setEditingTitle(detail.title);
      setSelectedVersionArtifactId(detail.current_artifact_id);
      setCompareMode(false);
      setCompareVersionArtifactId(null);
      setPermissionRequests([]);
      setCommentMode(false);
      setDraftPin(null);
      setCanvasMode(
        detail.current_artifact &&
          !PREVIEWABLE_TYPES.has(detail.current_artifact.artifact_type)
          ? "code"
          : "preview"
      );
      setCanvasReloadKey((k) => k + 1);
    } catch (err) {
      setStudioError(
        err instanceof Error ? err.message : "Não foi possível carregar a sessão de design."
      );
    } finally {
      setLoadingSession(false);
    }
  }, []);

  const handleCreateSession = useCallback(
    async (opts?: {
      title?: string;
      category?: DesignCategory;
      initialArtifactId?: string | null;
      referenceArtifactIds?: string[];
      designSystemId?: string | null;
      projectId?: string | null;
    }): Promise<DesignSessionDetailOut | null> => {
      setCreatingSession(true);
      setStudioError(null);
      try {
        const refs =
          opts?.referenceArtifactIds ??
          (opts?.initialArtifactId ? [] : pendingRefArtifactIds);
        const created = await createDesignSession({
          title: opts?.title ?? null,
          category: opts?.category ?? "prototype",
          project_id: opts?.projectId ?? null,
          design_system_id:
            opts?.designSystemId !== undefined
              ? opts.designSystemId
              : defaultDesignSystem?.id ?? null,
          reference_artifact_ids: refs,
          initial_artifact_id: opts?.initialArtifactId ?? null,
          model: activeModel,
          permission_mode: permissionMode,
        });
        setActiveSession(created);
        setEditingTitle(created.title);
        setSelectedVersionArtifactId(created.current_artifact_id);
        setCompareMode(false);
        setCompareVersionArtifactId(null);
        setPermissionRequests([]);
        setCommentMode(false);
        setDraftPin(null);
        setActiveTab("canvas");
        setCanvasReloadKey((k) => k + 1);
        await onRefreshOverview();
        return created;
      } catch (err) {
        setStudioError(
          err instanceof Error ? err.message : "Não foi possível criar o novo design."
        );
        return null;
      } finally {
        setCreatingSession(false);
      }
    },
    [
      activeModel,
      defaultDesignSystem,
      onRefreshOverview,
      pendingRefArtifactIds,
      permissionMode,
    ]
  );

  const handleDeleteCurrentSession = async () => {
    if (!activeSession || isStreaming) return;
    try {
      await deleteDesignSession(activeSession.id);
      setActiveSession(null);
      setSelectedVersionArtifactId(null);
      await onRefreshOverview();
    } catch (err) {
      setStudioError(
        err instanceof Error ? err.message : "Não foi possível excluir a sessão."
      );
    }
  };

  const handleRunConsent = async () => {
    const info = getConsentBadgeInfo(overview?.consent_status);
    const action = info.authorized ? "revoke" : "consent";
    setCommandBusy("consent");
    try {
      const res = await runDesignConsent(action);
      setCommandBanner({
        ok: res.ok,
        title:
          action === "consent"
            ? "Comando /design-consent executado"
            : "Consentimento revogado",
        output: res.output || `Status: ${res.status}`,
      });
      await onRefreshOverview(true);
    } catch (err) {
      setCommandBanner({
        ok: false,
        title: "Falha ao executar /design-consent",
        output: err instanceof Error ? err.message : "Erro desconhecido.",
      });
    } finally {
      setCommandBusy(null);
    }
  };

  const handleRunSync = async () => {
    setCommandBusy("sync");
    try {
      const projName = activeSession?.project_id
        ? projects.find((p) => p.id === activeSession.project_id)?.name ?? null
        : null;
      const res = await runDesignSync(projName);
      setCommandBanner({
        ok: res.ok,
        title: "Sincronização /design-sync",
        output: res.output || `Status: ${res.status}`,
      });
      await onRefreshOverview(true);
    } catch (err) {
      setCommandBanner({
        ok: false,
        title: "Falha ao executar /design-sync",
        output: err instanceof Error ? err.message : "Erro desconhecido.",
      });
    } finally {
      setCommandBusy(null);
    }
  };

  const handleConnectClaudeDesign = async () => {
    setCommandBusy("connect");
    try {
      const res = await connectClaudeDesign();
      const needsOAuthNote =
        res.status === "auth_required" || !res.ok
          ? "\n\nConclua o fluxo OAuth do Claude Design no navegador/CLI e clique em \"Atualizar\" para verificar a conexão."
          : "";
      setCommandBanner({
        ok: res.ok,
        title: res.ok
          ? "Conexão Claude Design MCP iniciada"
          : "Autenticação OAuth do Claude Design pendente",
        output: `${res.output || `Status: ${res.status}`}${needsOAuthNote}`,
      });
      await onRefreshOverview(true);
    } catch (err) {
      setCommandBanner({
        ok: false,
        title: "Falha ao conectar Claude Design",
        output:
          (err instanceof Error ? err.message : "Erro desconhecido.") +
          "\nVerifique a autenticação OAuth e clique em \"Atualizar\".",
      });
    } finally {
      setCommandBusy(null);
    }
  };

  const handleImportOrgSystems = async () => {
    setCommandBusy("import");
    try {
      const res = await importOrgDesignSystems();
      setCommandBanner({
        ok: true,
        title: "Design Systems da Organização sincronizados",
        output: `${res.imported} importado(s) • ${res.updated} atualizado(s) • ${res.systems.length} sistema(s) disponível(is) no Studio.`,
      });
      await onRefreshOverview(true);
    } catch (err) {
      setCommandBanner({
        ok: false,
        title: "Falha ao sincronizar Design Systems da Org",
        output: err instanceof Error ? err.message : "Erro desconhecido.",
      });
    } finally {
      setCommandBusy(null);
    }
  };

  const resolveCatalogLocalSystemId = useCallback(
    async (item: ClaudeDesignCatalogItemOut): Promise<string | null> => {
      if (item.local_system_id) {
        return item.local_system_id;
      }
      const matchInMemory = designSystems.find(
        (ds) =>
          ds.name.toLowerCase() === item.name.toLowerCase() ||
          (item.namespace &&
            extractSystemMetadata(ds).namespace === item.namespace)
      );
      if (matchInMemory) return matchInMemory.id;

      const importedRes = await importOrgDesignSystems();
      const matched = importedRes.systems.find(
        (ds) =>
          ds.name.toLowerCase() === item.name.toLowerCase() ||
          (item.namespace &&
            extractSystemMetadata(ds).namespace === item.namespace) ||
          (item.artifact_url &&
            extractSystemMetadata(ds).artifactUrl === item.artifact_url)
      );
      await onRefreshOverview(true);
      return matched?.id ?? null;
    },
    [designSystems, onRefreshOverview]
  );

  const handleCreateWithCatalogSystem = useCallback(
    async (
      item: ClaudeDesignCatalogItemOut,
      category: DesignCategory = "design",
      customTitle?: string
    ) => {
      setCreatingFromCatalogId(item.id);
      setStudioError(null);
      try {
        const localId = await resolveCatalogLocalSystemId(item);
        const created = await handleCreateSession({
          title: customTitle || `${item.name} • Novo Design`,
          category,
          designSystemId: localId,
        });
        if (created) {
          setInspectingCatalogItem(null);
        }
      } catch (err) {
        setStudioError(
          err instanceof Error
            ? err.message
            : "Não foi possível vincular o Design System da organização."
        );
      } finally {
        setCreatingFromCatalogId(null);
      }
    },
    [handleCreateSession, resolveCatalogLocalSystemId]
  );

  const handleQuickCreateConfirm = useCallback(
    async (params: {
      title: string;
      category: DesignCategory;
      selectedDsValue: string;
      projectId: string | null;
    }) => {
      let resolvedSystemId: string | null = null;
      if (params.selectedDsValue.startsWith("local:")) {
        resolvedSystemId = params.selectedDsValue.slice(6) || null;
      } else if (params.selectedDsValue.startsWith("catalog:")) {
        const catId = params.selectedDsValue.slice(8);
        const catalogItem = claudeDesignItems.find((i) => i.id === catId);
        if (catalogItem) {
          try {
            resolvedSystemId = await resolveCatalogLocalSystemId(catalogItem);
          } catch (err) {
            setStudioError(
              err instanceof Error
                ? err.message
                : "Não foi possível importar o Design System selecionado."
            );
            return;
          }
        }
      }

      const created = await handleCreateSession({
        title: params.title,
        category: params.category,
        designSystemId: resolvedSystemId,
        projectId: params.projectId,
      });
      if (created) {
        setQuickCreateTile(null);
      }
    },
    [claudeDesignItems, handleCreateSession, resolveCatalogLocalSystemId]
  );

  const handleToggleReferenceArtifact = async (artId: string) => {
    if (!activeSession) {
      setPendingRefArtifactIds((prev) =>
        prev.includes(artId) ? prev.filter((id) => id !== artId) : [...prev, artId]
      );
      return;
    }
    const exists = activeSession.reference_artifact_ids.includes(artId);
    const nextIds = exists
      ? activeSession.reference_artifact_ids.filter((id) => id !== artId)
      : [...activeSession.reference_artifact_ids, artId];
    try {
      const updated = await updateDesignSession(activeSession.id, {
        reference_artifact_ids: nextIds,
      });
      setActiveSession(updated);
      await onRefreshOverview();
    } catch (err) {
      setStudioError(
        err instanceof Error ? err.message : "Falha ao atualizar referências."
      );
    }
  };

  const handlePatchSessionField = async (patch: {
    title?: string;
    category?: DesignCategory;
    design_system_id?: string | null;
    project_id?: string | null;
  }) => {
    if (!activeSession) return;
    try {
      const updated = await updateDesignSession(activeSession.id, patch);
      setActiveSession(updated);
      setEditingTitle(updated.title);
      await onRefreshOverview();
    } catch (err) {
      setStudioError(
        err instanceof Error ? err.message : "Não foi possível atualizar a sessão."
      );
    }
  };

  const buildRichPrompt = useCallback(
    (
      userRequest: string,
      session: DesignSessionDetailOut,
      activeConnectors: DesignConnectorStatusOut[]
    ): string => {
      const blocks: string[] = [];
      const catLabel =
        CATEGORY_OPTIONS.find((c) => c.value === session.category)?.label ||
        session.category;
      blocks.push(`[Claude Design Studio • Categoria: ${catLabel}]`);

      const ds =
        designSystems.find((d) => d.id === session.design_system_id) ||
        session.design_system;
      if (ds) {
        const meta = extractSystemMetadata(ds);
        if (
          meta.artifactUrl ||
          meta.namespace ||
          meta.cssPrefix ||
          meta.lightThemeAttr ||
          meta.components.length > 0
        ) {
          const sample = meta.components.slice(0, 28);
          const dsHeaderLines = [
            `Design System Real da Organização: "${ds.name}"`,
            ...(ds.description ? [`Descrição: ${ds.description}`] : []),
            ...(meta.artifactUrl
              ? [`Artefato Oficial: ${meta.artifactUrl}`]
              : []),
            ...(meta.namespace
              ? [`Namespace JS: window.${meta.namespace}`]
              : []),
            ...(meta.cssPrefix ? [`Prefixo CSS: ${meta.cssPrefix}`] : []),
            ...(meta.lightThemeAttr
              ? [`Atributo de Tema Claro: ${meta.lightThemeAttr}`]
              : []),
            ...(sample.length > 0
              ? [
                  `Componentes Reais (${meta.components.length} no catálogo): ${sample.join(
                    ", "
                  )}${meta.components.length > sample.length ? ", ..." : ""}`,
                ]
              : []),
            `Regra de fidelidade: Utilize exatamente a arquitetura, tokens, prefixo CSS, atributo de tema e componentes oficiais deste Design System da organização em vez de inventar componentes genéricos.`,
            ...(ds.guidelines ? [`Diretrizes:\n${ds.guidelines}`] : []),
          ];
          blocks.push(dsHeaderLines.join("\n"));
        } else {
          blocks.push(
            `Design System selecionado: "${ds.name}"\nTokens: ${JSON.stringify(
              ds.tokens
            )}${ds.guidelines ? `\nDiretrizes: ${ds.guidelines}` : ""}`
          );
        }
      }

      const refArts = orgArtifacts.filter((a) =>
        session.reference_artifact_ids.includes(a.id)
      );
      if (refArts.length > 0) {
        const refLines = refArts
          .map(
            (a) =>
              `- ${a.title || a.filename} (arquivo: ${a.filename}, tipo: ${
                a.artifact_type
              }, id: ${a.id}, raw: ${a.raw_url})`
          )
          .join("\n");
        blocks.push(`Artefatos da Organização como Referência:\n${refLines}`);
      }

      if (session.current_artifact) {
        blocks.push(
          `Artefato atual em edição no Canvas: "${
            session.current_artifact.title || session.current_artifact.filename
          }" (arquivo: ${session.current_artifact.filename}, id: ${
            session.current_artifact.id
          }). Preserve a continuidade visual e evolua este artefato conforme solicitado.`
        );
      }

      if (activeConnectors.length > 0) {
        const connList = activeConnectors
          .map((c) => `${c.display_name} (${c.kind}: ${c.name})`)
          .join(", ");
        blocks.push(
          `Conectores da Organização preferenciais habilitados para esta criação: ${connList}.`
        );
      }

      blocks.push(
        `Instrução de saída: Gere um artefato visual completo, responsivo e auto-contido (preferencialmente HTML/CSS/JS único em bloco \`\`\`html quando aplicável à categoria, ou SVG/Markdown conforme adequado) para exibição imediata no Canvas do Claude Design.\n\nSolicitação do usuário:\n${userRequest}`
      );

      return blocks.join("\n\n");
    },
    [designSystems, orgArtifacts]
  );

  const sendPromptToSession = useCallback(
    async (
      rawUserPrompt: string,
      targetSession?: DesignSessionDetailOut,
      batchCommentIds: string[] = []
    ) => {
      const session = targetSession || activeSessionRef.current;
      const trimmed = rawUserPrompt.trim();
      if (!session || !trimmed || isStreaming) return;

      setStudioError(null);
      setAuthRequiredHit(false);
      setIsStreaming(true);
      pendingCommentIdsForBatchRef.current = batchCommentIds;

      const selectedConns = connectors.filter((c) =>
        selectedConnectorNames.includes(c.name)
      );
      const richPrompt = buildRichPrompt(trimmed, session, selectedConns);

      const userMsgId = `design-user-${Date.now()}`;
      const assistantMsgId = `design-assistant-${Date.now()}`;

      const userMessage: MessageOut = {
        id: userMsgId,
        role: "user",
        content: trimmed,
        thinking: null,
        tool_calls: null,
        attachments: null,
        created_at: new Date().toISOString(),
      };

      const assistantPlaceholder: MessageOut = {
        id: assistantMsgId,
        role: "assistant",
        content: "",
        thinking: null,
        tool_calls: null,
        attachments: null,
        created_at: new Date().toISOString(),
      };

      setActiveSession((prev) =>
        prev && prev.id === session.id
          ? {
              ...prev,
              messages: [...prev.messages, userMessage, assistantPlaceholder],
            }
          : prev
      );

      const controller = new AbortController();
      abortRef.current = controller;

      const updateAssistant = (updater: (m: MessageOut) => MessageOut) => {
        setActiveSession((prev) => {
          if (!prev || prev.id !== session.id) return prev;
          return {
            ...prev,
            messages: prev.messages.map((m) =>
              m.id === assistantMsgId ? updater(m) : m
            ),
          };
        });
      };

      try {
        await streamChat(
          {
            conversation_id: session.conversation_id,
            message: richPrompt,
            document_ids: [],
            model: activeModel,
            project_id: session.project_id,
            permission_mode: permissionMode,
          },
          (event) => {
            switch (event.type) {
              case "thinking_delta":
                updateAssistant((m) => ({
                  ...m,
                  thinking: (m.thinking || "") + event.delta,
                }));
                break;

              case "text_delta":
                updateAssistant((m) => ({
                  ...m,
                  content: m.content + event.delta,
                }));
                break;

              case "tool_use": {
                const toolItem: ToolCallItem = {
                  id: event.tool.id,
                  name: event.tool.name,
                  input: event.tool.input,
                  status: "running",
                };
                updateAssistant((m) => ({
                  ...m,
                  tool_calls: [...(m.tool_calls || []), toolItem],
                }));
                break;
              }

              case "tool_result":
                updateAssistant((m) => ({
                  ...m,
                  tool_calls: (m.tool_calls || []).map((t) =>
                    t.id === event.tool_use_id
                      ? {
                          ...t,
                          result: event.content,
                          is_error: event.is_error,
                          status: event.is_error ? "error" : "done",
                        }
                      : t
                  ),
                }));
                break;

              case "permission_request":
                setPermissionRequests((prev) => {
                  const item: PermissionRequestItem = {
                    ...event.request,
                    status: event.request.status ?? "pending",
                  };
                  if (prev.some((r) => r.id === item.id)) {
                    return prev.map((r) => (r.id === item.id ? item : r));
                  }
                  return [...prev, item];
                });
                break;

              case "permission_resolved":
                setPermissionRequests((prev) =>
                  prev.map((r) =>
                    r.id === event.request_id
                      ? {
                          ...r,
                          status: event.decision === "deny" ? "denied" : "allowed",
                          resolvedDecision: event.decision,
                          answers: event.answers ?? r.answers,
                        }
                      : r
                  )
                );
                if (event.new_permission_mode) {
                  setPermissionMode(event.new_permission_mode);
                }
                break;

              case "artifact": {
                const newArt = event.artifact;
                const latestSession = activeSessionRef.current;
                if (latestSession && latestSession.id === session.id) {
                  const currentVersions = latestSession.versions || [];
                  const alreadyHas = currentVersions.some(
                    (v) => v.artifact_id === newArt.id
                  );
                  const nextVersionNumber =
                    currentVersions.reduce((max, v) => Math.max(max, v.version), 0) + 1;
                  const nextVersions: DesignVersionItem[] = alreadyHas
                    ? currentVersions
                    : [
                        ...currentVersions,
                        {
                          version: nextVersionNumber,
                          artifact_id: newArt.id,
                          label: `v${nextVersionNumber}`,
                          filename: newArt.filename,
                          created_at: new Date().toISOString(),
                        },
                      ];

                  const batchIds = pendingCommentIdsForBatchRef.current;
                  const nextComments =
                    batchIds.length > 0
                      ? latestSession.comments.map((c) =>
                          batchIds.includes(c.id) ? { ...c, resolved: true } : c
                        )
                      : latestSession.comments;
                  if (batchIds.length > 0) {
                    pendingCommentIdsForBatchRef.current = [];
                  }

                  setActiveSession((prev) => {
                    if (!prev || prev.id !== session.id) return prev;
                    const mergedArtifacts = prev.artifacts.some(
                      (a) => a.id === newArt.id
                    )
                      ? prev.artifacts.map((a) => (a.id === newArt.id ? newArt : a))
                      : [...prev.artifacts, newArt];
                    return {
                      ...prev,
                      current_artifact_id: newArt.id,
                      current_artifact: newArt,
                      artifacts: mergedArtifacts,
                      versions: nextVersions,
                      comments: nextComments,
                    };
                  });
                  setSelectedVersionArtifactId(newArt.id);
                  setCanvasReloadKey((k) => k + 1);
                  if (PREVIEWABLE_TYPES.has(newArt.artifact_type)) {
                    setCanvasMode("preview");
                  }

                  void updateDesignSession(session.id, {
                    current_artifact_id: newArt.id,
                    versions: nextVersions,
                    comments: nextComments,
                  })
                    .then(() => onRefreshOverview())
                    .catch(() => {
                      // fallback silencioso
                    });
                }
                break;
              }

              case "done":
                updateAssistant((m) => ({
                  ...m,
                  id: event.message_id || m.id,
                }));
                break;

              case "error":
                if (event.code === "AUTH_REQUIRED") {
                  setAuthRequiredHit(true);
                }
                updateAssistant((m) => ({
                  ...m,
                  content: event.message || "Ocorreu um erro durante a geração.",
                  isError: true,
                  errorCode: event.code,
                }));
                break;
            }
          },
          controller.signal
        );

        await onRefreshOverview();
      } catch (err) {
        if ((err as Error)?.name === "AbortError") {
          updateAssistant((m) => ({
            ...m,
            content: m.content || "_Geração interrompida pelo usuário._",
          }));
        } else {
          const msg =
            err instanceof Error
              ? err.message
              : "Não foi possível conectar ao Claude Design.";
          if (msg.includes("AUTH_REQUIRED")) {
            setAuthRequiredHit(true);
          }
          updateAssistant((m) => ({
            ...m,
            content: msg,
            isError: true,
          }));
        }
      } finally {
        setIsStreaming(false);
        abortRef.current = null;
      }
    },
    [
      activeModel,
      buildRichPrompt,
      connectors,
      isStreaming,
      onRefreshOverview,
      permissionMode,
      selectedConnectorNames,
    ]
  );

  const handleSendComposer = useCallback(
    async (overrideText?: string) => {
      const text = (
        overrideText !== undefined ? overrideText : promptTextRef.current
      ).trim();
      if (!text || isStreaming || !activeSession) return;
      setPromptText("");
      await sendPromptToSession(text, activeSession);
    },
    [activeSession, isStreaming, sendPromptToSession]
  );

  const studioVoice = useVoiceInput({
    onTranscribed: (spoken, autoSend) => {
      const current = promptTextRef.current;
      const nextText = current.trim()
        ? `${current.trimEnd()} ${spoken}`
        : spoken;
      setPromptText(nextText);
      if (autoSend && nextText.trim()) {
        void handleSendComposer(nextText);
      }
    },
  });

  const handleStopStream = async () => {
    abortRef.current?.abort();
    if (activeSession?.conversation_id) {
      try {
        await stopChat(activeSession.conversation_id);
      } catch {
        // ignore
      }
    }
    setIsStreaming(false);
  };

  const handleResolveStudioPermission = async (
    requestId: string,
    decision: PermissionDecision,
    message?: string,
    answers?: Record<string, string>
  ) => {
    const res = await resolvePermission(requestId, {
      decision,
      message: message?.trim() ? message.trim() : null,
      answers: answers ?? null,
    });
    setPermissionRequests((prev) =>
      prev.map((req) =>
        req.id === requestId
          ? {
              ...req,
              status: res.decision === "deny" ? "denied" : "allowed",
              resolvedDecision: res.decision,
              answers: answers ?? req.answers,
            }
          : req
      )
    );
    if (decision === "allow_all_edits") {
      setPermissionMode("acceptEdits");
    } else if (decision === "bypass_all") {
      setPermissionMode("bypassPermissions");
    }
  };

  const handleSaveCanvasCode = async () => {
    if (!activePreviewArtifactId || !artifactDetail || savingCode) return;
    setSavingCode(true);
    setStudioError(null);
    try {
      const updated = await updateArtifact(activePreviewArtifactId, {
        content: editedCode,
      });
      setArtifactDetail(updated);
      setEditedCode(updated.content ?? editedCode);
      setCanvasReloadKey((k) => k + 1);
      await onRefreshOverview();
    } catch (err) {
      setStudioError(
        err instanceof Error ? err.message : "Não foi possível salvar o código."
      );
    } finally {
      setSavingCode(false);
    }
  };

  const handleCanvasOverlayClick = (e: React.MouseEvent<HTMLDivElement>) => {
    if (!commentMode) return;
    const rect = e.currentTarget.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;
    const x = Math.min(98, Math.max(2, ((e.clientX - rect.left) / rect.width) * 100));
    const y = Math.min(98, Math.max(2, ((e.clientY - rect.top) / rect.height) * 100));
    setDraftPin({ x: Math.round(x * 10) / 10, y: Math.round(y * 10) / 10 });
    setDraftCommentText("");
  };

  const handleCreateComment = async () => {
    if (!activeSession || !draftPin || !draftCommentText.trim() || savingComment) {
      return;
    }
    setSavingComment(true);
    try {
      const newComment: DesignCommentItem = {
        id: `comment-${Date.now()}`,
        x_percent: draftPin.x,
        y_percent: draftPin.y,
        text: draftCommentText.trim(),
        resolved: false,
        created_at: new Date().toISOString(),
      };
      const nextComments = [...activeSession.comments, newComment];
      const updated = await updateDesignSession(activeSession.id, {
        comments: nextComments,
      });
      setActiveSession(updated);
      setDraftPin(null);
      setDraftCommentText("");
      setCommentMode(false);
      await onRefreshOverview();
    } catch (err) {
      setStudioError(
        err instanceof Error ? err.message : "Não foi possível adicionar o comentário."
      );
    } finally {
      setSavingComment(false);
    }
  };

  const handleToggleResolveComment = async (commentId: string) => {
    if (!activeSession) return;
    const nextComments = activeSession.comments.map((c) =>
      c.id === commentId ? { ...c, resolved: !c.resolved } : c
    );
    try {
      const updated = await updateDesignSession(activeSession.id, {
        comments: nextComments,
      });
      setActiveSession(updated);
    } catch (err) {
      setStudioError(
        err instanceof Error ? err.message : "Erro ao atualizar comentário."
      );
    }
  };

  const handleDeleteComment = async (commentId: string) => {
    if (!activeSession) return;
    const nextComments = activeSession.comments.filter((c) => c.id !== commentId);
    try {
      const updated = await updateDesignSession(activeSession.id, {
        comments: nextComments,
      });
      setActiveSession(updated);
    } catch (err) {
      setStudioError(
        err instanceof Error ? err.message : "Erro ao remover comentário."
      );
    }
  };

  const handleApplyCommentsWithClaude = async () => {
    if (!activeSession || isStreaming) return;
    const pending = activeSession.comments.filter((c) => !c.resolved);
    if (pending.length === 0) return;

    const formattedList = pending
      .map(
        (c, idx) =>
          `${idx + 1}. [Posição x=${c.x_percent.toFixed(1)}%, y=${c.y_percent.toFixed(
            1
          )}%] ${c.text}`
      )
      .join("\n");

    const prompt = `Aplique os seguintes ajustes posicionais marcados no Canvas do design atual e gere a nova versão atualizada:\n\n${formattedList}`;
    await sendPromptToSession(
      prompt,
      activeSession,
      pending.map((c) => c.id)
    );
  };

  const handleExtractTokensWithClaude = async (
    artifactIds: string[],
    systemName: string
  ) => {
    const targetIds =
      artifactIds.length > 0
        ? artifactIds
        : orgArtifacts.slice(0, 3).map((a) => a.id);

    const created = await handleCreateSession({
      title: `Tokens: ${systemName}`,
      category: "diagram",
      referenceArtifactIds: targetIds,
      designSystemId: null,
    });
    if (!created) return;

    const prompt = `Analise cuidadosamente os artefatos da organização anexados como referência e extraia um Design System completo chamado "${systemName}".\n\nEntregue:\n1. Um guia visual interativo em HTML demonstrando paleta (primary, secondary, background, surface, text), tipografia, escala de espaçamento, border-radius e componentes.\n2. Um bloco JSON estruturado com os tokens extraídos e diretrizes claras em Markdown para reutilização na organização.`;
    await sendPromptToSession(prompt, created);
  };

  const handleDeleteDs = async (systemId: string) => {
    setDeletingDsId(systemId);
    try {
      await deleteDesignSystem(systemId);
      setConfirmDeleteDsId(null);
      await onRefreshOverview();
    } catch (err) {
      setStudioError(
        err instanceof Error ? err.message : "Falha ao excluir Design System."
      );
    } finally {
      setDeletingDsId(null);
    }
  };

  const filteredCatalogItems = useMemo(() => {
    const q = gallerySearch.trim().toLowerCase();
    return claudeDesignItems.filter((item) => {
      if (galleryFilter === "sessions") return false;
      if (galleryFilter === "design_system" && item.kind !== "design_system") {
        return false;
      }
      if (!q) return true;
      return (
        item.name.toLowerCase().includes(q) ||
        item.description.toLowerCase().includes(q) ||
        (item.namespace || "").toLowerCase().includes(q) ||
        (item.css_prefix || "").toLowerCase().includes(q) ||
        (item.plugin_name || "").toLowerCase().includes(q) ||
        item.components.some((c) => c.toLowerCase().includes(q))
      );
    });
  }, [claudeDesignItems, galleryFilter, gallerySearch]);

  const filteredGallerySessions = useMemo(() => {
    if (galleryFilter === "design_system") return [];
    const q = gallerySearch.trim().toLowerCase();
    if (!q) return sessions;
    return sessions.filter((s) => {
      const dsName =
        designSystems.find((d) => d.id === s.design_system_id)?.name || "";
      const catLabel =
        CATEGORY_OPTIONS.find((c) => c.value === s.category)?.label ||
        s.category;
      return (
        s.title.toLowerCase().includes(q) ||
        catLabel.toLowerCase().includes(q) ||
        dsName.toLowerCase().includes(q)
      );
    });
  }, [designSystems, galleryFilter, gallerySearch, sessions]);

  const filteredOrgArtifacts = useMemo(() => {
    const q = artifactSearch.trim().toLowerCase();
    return orgArtifacts.filter((art) => {
      if (!matchesArtifactFilter(art, artifactFilter)) return false;
      if (!q) return true;
      return (
        (art.title || "").toLowerCase().includes(q) ||
        art.filename.toLowerCase().includes(q) ||
        (art.language || "").toLowerCase().includes(q)
      );
    });
  }, [orgArtifacts, artifactFilter, artifactSearch]);

  const pickerFilteredArtifacts = useMemo(() => {
    const q = refPickerQuery.trim().toLowerCase();
    if (!q) return orgArtifacts;
    return orgArtifacts.filter(
      (a) =>
        (a.title || "").toLowerCase().includes(q) ||
        a.filename.toLowerCase().includes(q)
    );
  }, [orgArtifacts, refPickerQuery]);

  const consentInfo = getConsentBadgeInfo(overview?.consent_status);
  const connectionInfo = getConnectionBadgeInfo(claudeDesignConnection);
  const unresolvedComments = useMemo(
    () => (activeSession?.comments || []).filter((c) => !c.resolved),
    [activeSession]
  );
  const isCodeDirty = Boolean(
    artifactDetail &&
      artifactDetail.content !== null &&
      editedCode !== artifactDetail.content
  );
  const previewType =
    artifactDetail?.artifact_type ||
    activePreviewArtifactMeta?.artifact_type ||
    "html";
  const isPreviewable = PREVIEWABLE_TYPES.has(previewType);
  const isCodeEditable =
    !artifactDetail?.is_binary && CODE_EDITABLE_TYPES.has(previewType);

  const viewportClass =
    viewport === "mobile"
      ? "w-[390px] max-w-full"
      : viewport === "tablet"
      ? "w-[768px] max-w-full"
      : "w-full";

  const renderArtifactContent = (
    artId: string,
    artType: string,
    keySuffix: string
  ) => {
    if (artType === "html" || artType === "pdf") {
      return (
        <iframe
          key={`${artId}-${keySuffix}-${canvasReloadKey}`}
          src={getArtifactRawUrl(artId)}
          title={activePreviewArtifactMeta?.title || "Prévia Claude Design"}
          className="w-full h-full border-0 bg-white"
        />
      );
    }
    if (artType === "svg" || artType === "image") {
      return (
        <div className="w-full h-full overflow-auto flex items-center justify-center p-6 bg-[var(--bg-surface)]/40">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img
            key={`${artId}-${keySuffix}-${canvasReloadKey}`}
            src={getArtifactRawUrl(artId)}
            alt={activePreviewArtifactMeta?.title || "Imagem de design"}
            className="max-w-full max-h-full object-contain rounded-xl border border-[var(--border-subtle)] bg-white p-2 shadow-sm"
          />
        </div>
      );
    }
    if (artType === "markdown" || artType === "document") {
      return (
        <div className="w-full h-full overflow-y-auto p-6 bg-[var(--bg-app)]">
          <div className="markdown-body max-w-3xl mx-auto">
            <ReactMarkdown remarkPlugins={[remarkGfm]}>
              {artifactDetail?.id === artId
                ? editedCode
                : "Carregando documento..."}
            </ReactMarkdown>
          </div>
        </div>
      );
    }
    return (
      <div className="w-full h-full overflow-auto p-4 bg-[var(--bg-code-block)]">
        <pre className="font-mono text-xs text-[var(--text-primary)] whitespace-pre-wrap">
          {artifactDetail?.id === artId
            ? editedCode
            : "Abra o modo Código para visualizar ou editar."}
        </pre>
      </div>
    );
  };

  return (
    <div className="flex-1 min-h-0 flex flex-col bg-[var(--bg-app)] text-[var(--text-primary)] overflow-hidden">
      {/* Cabeçalho Superior do Claude Design */}
      <div className="shrink-0 border-b border-[var(--border-subtle)] bg-[var(--bg-surface)] px-4 py-3 space-y-2.5">
        <div className="flex flex-wrap items-center justify-between gap-2.5">
          {/* Lado Esquerdo: Título + Seletor de Sessões + Novo Design */}
          <div className="flex flex-wrap items-center gap-2 min-w-0">
            <button
              type="button"
              onClick={onBackToChat}
              className="p-1.5 rounded-full text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] transition-colors"
              title="Voltar para Conversas"
            >
              <ArrowLeft className="w-4 h-4" />
            </button>

            <div className="flex items-center gap-2">
              <div className="w-7 h-7 rounded-xl bg-[var(--accent-soft)] text-[var(--accent)] flex items-center justify-center">
                <Palette className="w-4 h-4" />
              </div>
              <h1 className="font-[family-name:var(--font-display)] text-base font-semibold tracking-tight">
                Design
              </h1>
            </div>

            <select
              value={activeSession?.id || ""}
              onChange={(e) => {
                const val = e.target.value;
                if (val) {
                  setActiveTab("canvas");
                  void loadSessionDetail(val);
                } else {
                  setActiveSession(null);
                }
              }}
              className="max-w-[220px] rounded-full border border-[var(--border-subtle)] bg-[var(--bg-elevated)] px-3 py-1.5 text-xs font-medium text-[var(--text-primary)] focus:outline-none focus:border-[var(--accent)]"
              aria-label="Selecionar sessão de design"
            >
              <option value="">
                {sessions.length > 0
                  ? `Sessões salvas (${sessions.length})`
                  : "Nenhuma sessão salva"}
              </option>
              {sessions.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.title}
                </option>
              ))}
            </select>

            <button
              type="button"
              onClick={() => {
                const defaultTile =
                  CREATE_NEW_TILES.find((t) => t.category === "design") ||
                  CREATE_NEW_TILES[0];
                setQuickCreateTile(defaultTile);
              }}
              disabled={creatingSession || isStreaming}
              className="inline-flex items-center gap-1.5 rounded-full bg-[var(--accent)] hover:bg-[var(--accent-hover)] text-white dark:text-[var(--brand-navy)] px-3 py-1.5 text-xs font-semibold transition-colors disabled:opacity-50"
            >
              {creatingSession ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
              ) : (
                <Plus className="w-3.5 h-3.5" />
              )}
              <span>Novo Design</span>
            </button>

            {activeSession && (
              <button
                type="button"
                onClick={handleDeleteCurrentSession}
                disabled={isStreaming}
                className="p-1.5 rounded-full text-[var(--text-secondary)] hover:bg-[var(--danger-soft)] hover:text-[var(--danger)] transition-colors disabled:opacity-40"
                title="Excluir sessão atual"
              >
                <Trash2 className="w-3.5 h-3.5" />
              </button>
            )}
          </div>

          {/* Lado Direito: Barra de Status Claude Design */}
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="inline-flex items-center gap-1 rounded-full border border-[var(--border-subtle)] bg-[var(--bg-elevated)] px-2.5 py-1 text-[11px] font-medium text-[var(--text-primary)]">
              <Building2 className="w-3 h-3 text-[var(--accent)]" />
              <span>{orgName}</span>
            </span>

            <span
              className={`inline-flex items-center gap-1 rounded-full border px-2.5 py-1 text-[11px] font-semibold ${connectionInfo.className}`}
              title={claudeDesignConnection?.message || "Status MCP Claude Design"}
            >
              <Plug className="w-3 h-3" />
              <span>{connectionInfo.label}</span>
            </span>

            <span
              className={`inline-flex items-center gap-1 rounded-full border px-2.5 py-1 text-[11px] font-semibold ${consentInfo.className}`}
            >
              {consentInfo.authorized ? (
                <CheckCircle2 className="w-3 h-3" />
              ) : (
                <AlertCircle className="w-3 h-3" />
              )}
              <span>/design consent: {consentInfo.label}</span>
            </span>

            <button
              type="button"
              onClick={() => void onRefreshOverview(true)}
              disabled={loading}
              className="inline-flex items-center gap-1 rounded-full border border-[var(--border-subtle)] bg-[var(--bg-elevated)] hover:bg-[var(--bg-hover)] px-2.5 py-1 text-[11px] font-medium text-[var(--text-primary)] transition-colors disabled:opacity-50"
              title="Atualizar catálogo e status do Claude Design"
            >
              <RefreshCw
                className={`w-3 h-3 ${loading ? "animate-spin" : ""}`}
              />
              <span>Atualizar</span>
            </button>

            <a
              href="https://claude.ai/design"
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1 rounded-full border border-[var(--border-subtle)] bg-[var(--bg-elevated)] hover:border-[var(--accent)]/50 px-2.5 py-1 text-[11px] font-medium text-[var(--accent)] transition-colors"
            >
              <span>claude.ai/design</span>
              <ExternalLink className="w-3 h-3" />
            </a>
          </div>
        </div>

        {/* Abas Internas */}
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="inline-flex flex-wrap items-center rounded-full bg-[var(--bg-elevated)] border border-[var(--border-subtle)] p-0.5">
            <button
              type="button"
              onClick={() => setActiveTab("gallery")}
              className={`inline-flex items-center gap-1.5 rounded-full px-3.5 py-1 text-xs font-medium transition-colors ${
                activeTab === "gallery"
                  ? "bg-[var(--accent)] text-white dark:text-[var(--brand-navy)]"
                  : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
              }`}
            >
              <Sparkles className="w-3.5 h-3.5" />
              <span>Design ({claudeDesignItems.length})</span>
            </button>
            <button
              type="button"
              onClick={() => setActiveTab("canvas")}
              className={`inline-flex items-center gap-1.5 rounded-full px-3.5 py-1 text-xs font-medium transition-colors ${
                activeTab === "canvas"
                  ? "bg-[var(--accent)] text-white dark:text-[var(--brand-navy)]"
                  : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
              }`}
            >
              <Wand2 className="w-3.5 h-3.5" />
              <span>Studio / Canvas</span>
            </button>
            <button
              type="button"
              onClick={() => setActiveTab("systems")}
              className={`inline-flex items-center gap-1.5 rounded-full px-3.5 py-1 text-xs font-medium transition-colors ${
                activeTab === "systems"
                  ? "bg-[var(--accent)] text-white dark:text-[var(--brand-navy)]"
                  : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
              }`}
            >
              <Layers className="w-3.5 h-3.5" />
              <span>
                Sistemas &amp; Artefatos Locais ({designSystems.length + orgArtifacts.length})
              </span>
            </button>
          </div>

            {loading && (
            <span className="inline-flex items-center gap-1.5 text-[11px] text-[var(--text-secondary)]">
              <Loader2 className="w-3 h-3 animate-spin text-[var(--accent)]" />
              Sincronizando Design...
            </span>
          )}
        </div>

        {/* Banner discreto de saída de comando (/design-consent / /design-sync) */}
        {commandBanner && (
          <div
            className={`rounded-2xl border px-3.5 py-2 text-xs flex items-start justify-between gap-3 ${
              commandBanner.ok
                ? "bg-[var(--bg-elevated)] border-[var(--border-subtle)] text-[var(--text-primary)]"
                : "bg-[var(--danger-soft)] border-[var(--danger)]/30 text-[var(--danger)]"
            }`}
          >
            <div className="min-w-0">
              <div className="font-semibold">{commandBanner.title}</div>
              <pre className="mt-0.5 font-mono text-[11px] text-[var(--text-secondary)] whitespace-pre-wrap break-words max-h-24 overflow-y-auto">
                {commandBanner.output}
              </pre>
            </div>
            <button
              type="button"
              onClick={() => setCommandBanner(null)}
              className="p-1 rounded-full hover:bg-[var(--bg-hover)] shrink-0"
              aria-label="Fechar aviso"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
        )}

        {studioError && (
          <div className="rounded-2xl bg-[var(--danger-soft)] text-[var(--danger)] px-3.5 py-2 text-xs font-medium flex items-center justify-between gap-2">
            <span>{studioError}</span>
            <button
              type="button"
              onClick={() => setStudioError(null)}
              className="underline shrink-0"
            >
              Fechar
            </button>
          </div>
        )}
      </div>

      {/* CONTEÚDO DAS ABAS */}
      {activeTab === "gallery" ? (
        /* ABA 1 — CLAUDE DESIGN (GALERIA DA ORGANIZAÇÃO) */
        <div className="flex-1 overflow-y-auto p-5">
          <div className="max-w-6xl mx-auto space-y-7">
            {/* Header do Claude Design da Organização */}
            <section className="rounded-3xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-5 space-y-4">
              <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
                <div className="space-y-1.5">
                  <div className="flex flex-wrap items-center gap-2">
                    <h2 className="font-[family-name:var(--font-display)] text-lg font-semibold text-[var(--text-primary)]">
                      Design
                    </h2>
                    <span className="inline-flex items-center gap-1 rounded-full bg-[var(--accent-soft)] text-[var(--accent)] px-2.5 py-0.5 text-[11px] font-semibold">
                      <Building2 className="w-3 h-3" />
                      <span>{orgName}</span>
                    </span>
                    <span
                      className={`inline-flex items-center gap-1 rounded-full border px-2.5 py-0.5 text-[11px] font-semibold ${connectionInfo.className}`}
                    >
                      <Plug className="w-3 h-3" />
                      <span>{connectionInfo.label}</span>
                    </span>
                    <span
                      className={`inline-flex items-center gap-1 rounded-full border px-2.5 py-0.5 text-[11px] font-semibold ${consentInfo.className}`}
                    >
                      {consentInfo.authorized ? (
                        <CheckCircle2 className="w-3 h-3" />
                      ) : (
                        <AlertCircle className="w-3 h-3" />
                      )}
                      <span>/design consent: {consentInfo.label}</span>
                    </span>
                  </div>
                  <p className="text-xs text-[var(--text-secondary)]">
                    Explore os Design Systems oficiais da organização, inspecione componentes reais e inicie novas criações conectadas ao Claude Design.
                  </p>
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    onClick={() => void handleConnectClaudeDesign()}
                    disabled={commandBusy !== null}
                    className="inline-flex items-center gap-1.5 rounded-full bg-[var(--accent)] hover:bg-[var(--accent-hover)] text-white dark:text-[var(--brand-navy)] px-3.5 py-1.5 text-xs font-semibold transition-colors disabled:opacity-50"
                  >
                    {commandBusy === "connect" ? (
                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    ) : (
                      <KeyRound className="w-3.5 h-3.5" />
                    )}
                    <span>Conectar Claude Design</span>
                  </button>

                  <button
                    type="button"
                    onClick={() => void handleRunConsent()}
                    disabled={commandBusy !== null}
                    className="inline-flex items-center gap-1.5 rounded-full border border-[var(--border-subtle)] bg-[var(--bg-elevated)] hover:bg-[var(--bg-hover)] px-3 py-1.5 text-xs font-medium text-[var(--text-primary)] transition-colors disabled:opacity-50"
                  >
                    {commandBusy === "consent" && (
                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    )}
                    <span>
                      {consentInfo.authorized
                        ? "Revogar"
                        : "Autorizar /design consent"}
                    </span>
                  </button>

                  <button
                    type="button"
                    onClick={() => void onRefreshOverview(true)}
                    disabled={loading}
                    className="inline-flex items-center gap-1.5 rounded-full border border-[var(--border-subtle)] bg-[var(--bg-elevated)] hover:bg-[var(--bg-hover)] px-3 py-1.5 text-xs font-medium text-[var(--text-primary)] transition-colors disabled:opacity-50"
                  >
                    <RefreshCw
                      className={`w-3.5 h-3.5 ${loading ? "animate-spin" : ""}`}
                    />
                    <span>Atualizar</span>
                  </button>

                  <a
                    href="https://claude.ai/design"
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center gap-1 rounded-full border border-[var(--border-subtle)] bg-[var(--bg-elevated)] hover:border-[var(--accent)]/50 px-3 py-1.5 text-xs font-medium text-[var(--accent)] transition-colors"
                  >
                    <span>claude.ai/design</span>
                    <ExternalLink className="w-3.5 h-3.5" />
                  </a>
                </div>
              </div>

              {claudeDesignConnection?.status !== "connected" && (
                <div className="rounded-2xl border border-[var(--warning)]/35 bg-[var(--warning-soft)]/50 px-4 py-3 text-xs flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                  <div className="space-y-1 min-w-0">
                    <div className="font-semibold text-[var(--text-primary)] flex items-center gap-1.5">
                      <AlertCircle className="w-4 h-4 text-[var(--warning)] shrink-0" />
                      <span>
                        {orgDesignSystemItems.length} Design System(s) reais carregados dos plugins sincronizados
                        {syncedOrgPlugins.length > 0
                          ? ` (${syncedOrgPlugins.join(", ")})`
                          : ""}
                      </span>
                    </div>
                    <p className="text-[11px] text-[var(--text-secondary)]">
                      {claudeDesignConnection?.message ||
                        "A leitura direta de projetos remotos no claude.ai/design requer conexão OAuth."}
                      {" "}Clique em <strong>Conectar Claude Design</strong>, conclua o login OAuth e clique em <strong>Atualizar</strong> para sincronizar outros designs e apresentações do claude.ai/design.
                    </p>
                  </div>

                  {claudeDesignConnection?.endpoint && (
                    <span className="shrink-0 font-mono text-[10px] px-2.5 py-1 rounded-full border border-[var(--border-subtle)] bg-[var(--bg-elevated)] text-[var(--text-secondary)]">
                      {claudeDesignConnection.endpoint}
                    </span>
                  )}
                </div>
              )}
            </section>

            {/* Seção "Crie algo novo" — 6 tiles */}
            <section className="space-y-3">
              <div className="flex items-center justify-between gap-2">
                <div>
                  <h3 className="text-sm font-semibold text-[var(--text-primary)]">
                    Crie algo novo
                  </h3>
                  <p className="text-xs text-[var(--text-secondary)]">
                    Escolha o formato e vincule um Design System oficial da {orgName}
                  </p>
                </div>
              </div>

              <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3">
                {CREATE_NEW_TILES.map((tile) => (
                  <button
                    key={tile.category}
                    type="button"
                    disabled={creatingSession}
                    onClick={() => setQuickCreateTile(tile)}
                    className="group relative rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-elevated)] hover:border-[var(--accent)]/60 hover:bg-[var(--bg-surface)] p-4 text-left transition-all flex flex-col justify-between gap-3 disabled:opacity-50"
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div
                        className="w-10 h-10 rounded-xl text-white flex items-center justify-center shadow-sm group-hover:scale-105 transition-transform"
                        style={{
                          background: `linear-gradient(135deg, ${tile.accentFrom}, ${tile.accentTo})`,
                        }}
                      >
                        {tile.renderIcon()}
                      </div>
                      {tile.beta && (
                        <span className="rounded-full bg-[var(--accent-soft)] text-[var(--accent)] px-2 py-0.5 text-[10px] font-semibold">
                          Beta
                        </span>
                      )}
                    </div>
                    <div>
                      <div className="text-xs font-semibold text-[var(--text-primary)] group-hover:text-[var(--accent)] transition-colors">
                        {tile.label}
                      </div>
                      <p className="text-[11px] text-[var(--text-secondary)] mt-0.5 line-clamp-2">
                        {tile.hint}
                      </p>
                    </div>
                  </button>
                ))}
              </div>
            </section>

            {/* Galeria de Design Systems & Sessões da Organização */}
            <section className="space-y-4">
              <div className="flex flex-col md:flex-row md:items-center justify-between gap-3">
                <div>
                  <h3 className="text-sm font-semibold text-[var(--text-primary)]">
                    Design Systems &amp; Projetos da Organização
                  </h3>
                  <p className="text-xs text-[var(--text-secondary)]">
                    Busque por nome, namespace ou componente (ex: ShortsPlayer, PostCard)
                  </p>
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  <div className="relative">
                    <Search className="w-3.5 h-3.5 text-[var(--text-secondary)] absolute left-3 top-1/2 -translate-y-1/2" />
                    <input
                      type="text"
                      value={gallerySearch}
                      onChange={(e) => setGallerySearch(e.target.value)}
                      placeholder="Buscar DS, namespace ou componente..."
                      className="w-64 max-w-full rounded-full border border-[var(--border-subtle)] bg-[var(--bg-elevated)] pl-8 pr-3 py-1.5 text-xs text-[var(--text-primary)] focus:outline-none focus:border-[var(--accent)]"
                    />
                  </div>

                  <div className="inline-flex items-center rounded-full bg-[var(--bg-surface)] border border-[var(--border-subtle)] p-0.5">
                    {(
                      [
                        { id: "all", label: "Todos" },
                        { id: "design_system", label: "Design Systems" },
                        { id: "sessions", label: "Sessões do Studio" },
                      ] as Array<{ id: GalleryFilter; label: string }>
                    ).map((f) => (
                      <button
                        key={f.id}
                        type="button"
                        onClick={() => setGalleryFilter(f.id)}
                        className={`rounded-full px-3 py-1 text-[11px] font-medium transition-colors ${
                          galleryFilter === f.id
                            ? "bg-[var(--accent)] text-white dark:text-[var(--brand-navy)]"
                            : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                        }`}
                      >
                        {f.label}
                      </button>
                    ))}
                  </div>
                </div>
              </div>

              {filteredCatalogItems.length === 0 &&
              filteredGallerySessions.length === 0 ? (
                <div className="rounded-3xl border border-dashed border-[var(--border-subtle)] bg-[var(--bg-surface)]/50 p-10 text-center space-y-2">
                  <Palette className="w-9 h-9 mx-auto text-[var(--text-secondary)]/50" />
                  <p className="text-sm font-medium text-[var(--text-primary)]">
                    Nenhum item encontrado na galeria
                  </p>
                  <p className="text-xs text-[var(--text-secondary)]">
                    Ajuste a busca ou sincronize os plugins/conexão do Claude Design.
                  </p>
                </div>
              ) : (
                <div className="space-y-6">
                  {filteredCatalogItems.length > 0 && (
                    <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
                      {filteredCatalogItems.map((item) => {
                        const linkedLocal = item.local_system_id
                          ? designSystems.find(
                              (ds) => ds.id === item.local_system_id
                            )
                          : null;
                        const palette = getCatalogPalette(item, linkedLocal);
                        const compTotal =
                          item.component_count || item.components.length;
                        const previewComps = item.components.slice(0, 4);
                        const busyCard = creatingFromCatalogId === item.id;

                        return (
                          <div
                            key={item.id}
                            className="rounded-3xl border border-[var(--border-subtle)] bg-[var(--bg-elevated)] hover:border-[var(--accent)]/50 transition-all overflow-hidden flex flex-col justify-between"
                          >
                            {/* Miniatura estilizada estilo claude.ai/design */}
                            <div
                              className="h-36 p-3.5 relative overflow-hidden border-b border-[var(--border-subtle)] flex flex-col justify-between"
                              style={{
                                background: `linear-gradient(135deg, ${palette.primary}18, ${palette.secondary}20)`,
                              }}
                            >
                              <div className="flex items-center justify-between gap-2 z-10">
                                <span className="inline-flex items-center gap-1 rounded-full bg-[var(--bg-elevated)]/90 backdrop-blur-sm border border-[var(--border-subtle)] px-2.5 py-0.5 text-[10px] font-semibold text-[var(--text-primary)]">
                                  <span
                                    className="w-2 h-2 rounded-full"
                                    style={{ backgroundColor: palette.primary }}
                                  />
                                  <span>{getCatalogKindLabel(item.kind)}</span>
                                </span>

                                <span className="rounded-full bg-[var(--bg-elevated)]/90 backdrop-blur-sm border border-[var(--border-subtle)] px-2 py-0.5 text-[10px] font-medium text-[var(--text-secondary)]">
                                  {item.source === "claude_design_mcp"
                                    ? "Claude Design MCP"
                                    : item.plugin_name || "Plugin da Org"}
                                </span>
                              </div>

                              {/* Mini-skeleton visual único por DS */}
                              <div className="rounded-2xl border border-black/10 dark:border-white/10 bg-[var(--bg-surface)]/95 p-2.5 shadow-sm space-y-2">
                                <div className="flex items-center justify-between gap-2">
                                  <div className="flex items-center gap-1.5">
                                    <span
                                      className="w-2.5 h-2.5 rounded-full"
                                      style={{ backgroundColor: palette.primary }}
                                    />
                                    <span className="h-2 w-16 rounded-full bg-[var(--text-primary)]/15" />
                                  </div>
                                  <div className="flex items-center gap-1">
                                    <span
                                      className="h-2 w-6 rounded-full"
                                      style={{
                                        backgroundColor: `${palette.secondary}55`,
                                      }}
                                    />
                                    <span
                                      className="h-2 w-8 rounded-full"
                                      style={{ backgroundColor: palette.primary }}
                                    />
                                  </div>
                                </div>
                                <div className="grid grid-cols-3 gap-1.5">
                                  <div
                                    className="h-7 rounded-lg border border-black/5 dark:border-white/5 p-1.5 flex flex-col justify-between"
                                    style={{
                                      backgroundColor: `${palette.primary}14`,
                                    }}
                                  >
                                    <span
                                      className="h-1.5 w-6 rounded-full"
                                      style={{ backgroundColor: palette.primary }}
                                    />
                                    <span className="h-1 w-9 rounded-full bg-[var(--text-primary)]/15" />
                                  </div>
                                  <div className="h-7 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-app)]/70 p-1.5 flex flex-col justify-between">
                                    <span
                                      className="h-1.5 w-5 rounded-full"
                                      style={{
                                        backgroundColor: palette.secondary,
                                      }}
                                    />
                                    <span className="h-1 w-8 rounded-full bg-[var(--text-primary)]/15" />
                                  </div>
                                  <div className="h-7 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-app)]/70 p-1.5 flex flex-col justify-between">
                                    <span className="h-1.5 w-7 rounded-full bg-[var(--text-primary)]/20" />
                                    <span className="h-1 w-5 rounded-full bg-[var(--text-primary)]/10" />
                                  </div>
                                </div>
                              </div>
                            </div>

                            {/* Corpo do card */}
                            <div className="p-4 flex-1 flex flex-col justify-between gap-3.5">
                              <div className="space-y-2.5">
                                <div>
                                  <div className="flex items-start justify-between gap-2">
                                    <h4 className="text-sm font-semibold text-[var(--text-primary)] leading-snug">
                                      {item.name}
                                    </h4>
                                    {compTotal > 0 && (
                                      <span className="shrink-0 rounded-full bg-[var(--accent-soft)] text-[var(--accent)] px-2 py-0.5 text-[10px] font-semibold">
                                        {compTotal} comp.
                                      </span>
                                    )}
                                  </div>
                                  {item.description && (
                                    <p className="text-xs text-[var(--text-secondary)] mt-1 line-clamp-2">
                                      {item.description}
                                    </p>
                                  )}
                                </div>

                                {(item.namespace ||
                                  item.css_prefix ||
                                  item.updated_label) && (
                                  <div className="flex flex-wrap items-center gap-1.5 text-[10px] font-mono">
                                    {item.namespace && (
                                      <span className="rounded-md bg-[var(--bg-surface)] border border-[var(--border-subtle)] px-1.5 py-0.5 text-[var(--text-primary)]">
                                        window.{item.namespace}
                                      </span>
                                    )}
                                    {item.css_prefix && (
                                      <span className="rounded-md bg-[var(--bg-surface)] border border-[var(--border-subtle)] px-1.5 py-0.5 text-[var(--text-secondary)]">
                                        {item.css_prefix}
                                      </span>
                                    )}
                                    {item.updated_label && (
                                      <span className="font-sans text-[var(--text-secondary)] ml-auto">
                                        {item.updated_label}
                                      </span>
                                    )}
                                  </div>
                                )}

                                {previewComps.length > 0 && (
                                  <div className="flex flex-wrap gap-1">
                                    {previewComps.map((comp) => (
                                      <span
                                        key={comp}
                                        className="rounded-full bg-[var(--bg-surface)] border border-[var(--border-subtle)] px-2 py-0.5 text-[10px] font-mono text-[var(--text-secondary)]"
                                      >
                                        {comp}
                                      </span>
                                    ))}
                                    {compTotal > previewComps.length && (
                                      <span className="rounded-full bg-[var(--bg-surface)] px-2 py-0.5 text-[10px] text-[var(--text-secondary)]">
                                        +{compTotal - previewComps.length}
                                      </span>
                                    )}
                                  </div>
                                )}
                              </div>

                              {/* Ações do card */}
                              <div className="pt-3 border-t border-[var(--border-subtle)]/70 flex flex-wrap items-center gap-1.5">
                                <button
                                  type="button"
                                  onClick={() => setInspectingCatalogItem(item)}
                                  className="inline-flex items-center gap-1 rounded-full border border-[var(--border-subtle)] bg-[var(--bg-surface)] hover:bg-[var(--bg-hover)] px-2.5 py-1 text-[11px] font-medium text-[var(--text-primary)]"
                                >
                                  <Component className="w-3 h-3 text-[var(--accent)]" />
                                  <span>Componentes</span>
                                </button>

                                <button
                                  type="button"
                                  disabled={busyCard || creatingSession}
                                  onClick={() =>
                                    void handleCreateWithCatalogSystem(item)
                                  }
                                  className="inline-flex items-center gap-1 rounded-full bg-[var(--accent)] hover:bg-[var(--accent-hover)] text-white dark:text-[var(--brand-navy)] px-3 py-1 text-[11px] font-semibold transition-colors disabled:opacity-50"
                                >
                                  {busyCard ? (
                                    <Loader2 className="w-3 h-3 animate-spin" />
                                  ) : (
                                    <Sparkles className="w-3 h-3" />
                                  )}
                                  <span>Criar com este DS</span>
                                </button>

                                {item.artifact_url && (
                                  <a
                                    href={item.artifact_url}
                                    target="_blank"
                                    rel="noopener noreferrer"
                                    className="inline-flex items-center gap-1 rounded-full border border-[var(--border-subtle)] bg-[var(--bg-surface)] hover:border-[var(--accent)]/50 px-2.5 py-1 text-[11px] font-medium text-[var(--accent)] ml-auto"
                                  >
                                    <span>Abrir no claude.ai</span>
                                    <ExternalLink className="w-3 h-3" />
                                  </a>
                                )}
                              </div>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  )}

                  {filteredGallerySessions.length > 0 && (
                    <div className="space-y-3">
                      <div className="flex items-center justify-between">
                        <h4 className="text-xs font-semibold uppercase tracking-wider text-[var(--text-secondary)]">
                          Sessões do Studio ({filteredGallerySessions.length})
                        </h4>
                      </div>
                      <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3">
                        {filteredGallerySessions.map((s) => {
                          const catLabel =
                            CATEGORY_OPTIONS.find((c) => c.value === s.category)
                              ?.label || s.category;
                          const linkedDs = designSystems.find(
                            (ds) => ds.id === s.design_system_id
                          );
                          return (
                            <button
                              key={s.id}
                              type="button"
                              onClick={() => {
                                setActiveTab("canvas");
                                void loadSessionDetail(s.id);
                              }}
                              className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-elevated)] hover:border-[var(--accent)]/60 p-4 text-left flex flex-col justify-between gap-2.5 transition-all"
                            >
                              <div className="flex items-start justify-between gap-2">
                                <div className="min-w-0">
                                  <div className="text-xs font-semibold text-[var(--text-primary)] truncate">
                                    {s.title}
                                  </div>
                                  <div className="text-[11px] text-[var(--text-secondary)] mt-0.5">
                                    {catLabel} • {s.versions.length} versão(ões)
                                  </div>
                                </div>
                                <span className="text-[10px] text-[var(--text-secondary)] shrink-0">
                                  {formatRelativeDate(s.updated_at)}
                                </span>
                              </div>
                              <div className="flex items-center justify-between gap-2 pt-2 border-t border-[var(--border-subtle)]/60 text-[11px]">
                                <span className="truncate text-[var(--text-secondary)]">
                                  {linkedDs
                                    ? `DS: ${linkedDs.name}`
                                    : "Sem Design System"}
                                </span>
                                <span className="inline-flex items-center gap-1 text-[var(--accent)] font-semibold shrink-0">
                                  <span>Abrir no Canvas</span>
                                  <ArrowRight className="w-3 h-3" />
                                </span>
                              </div>
                            </button>
                          );
                        })}
                      </div>
                    </div>
                  )}
                </div>
              )}
            </section>
          </div>
        </div>
      ) : activeTab === "systems" ? (
        /* ABA 3 — SISTEMAS & ARTEFATOS LOCAIS */
        <div className="flex-1 overflow-y-auto p-5">
          <div className="max-w-6xl mx-auto space-y-8">
            {/* Seção 1: Design Systems Locais & Sincronizados */}
            <section className="space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div>
                  <h2 className="text-sm font-semibold text-[var(--text-primary)]">
                    Design Systems Locais e Sincronizados
                  </h2>
                  <p className="text-xs text-[var(--text-secondary)]">
                    Gerencie tokens locais ou sincronize os Design Systems oficiais extraídos dos plugins da organização.
                  </p>
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    onClick={() => void handleRunSync()}
                    disabled={commandBusy !== null}
                    className="inline-flex items-center gap-1.5 rounded-full border border-[var(--border-subtle)] bg-[var(--bg-elevated)] hover:bg-[var(--bg-hover)] px-3.5 py-2 text-xs font-medium text-[var(--text-primary)] transition-colors disabled:opacity-50"
                  >
                    <RefreshCw
                      className={`w-3.5 h-3.5 ${
                        commandBusy === "sync" ? "animate-spin" : ""
                      }`}
                    />
                    <span>Sync (/design-sync)</span>
                  </button>

                  <button
                    type="button"
                    onClick={() => void handleImportOrgSystems()}
                    disabled={commandBusy !== null}
                    className="inline-flex items-center gap-1.5 rounded-full border border-[var(--accent)]/40 bg-[var(--accent-soft)] hover:opacity-85 px-3.5 py-2 text-xs font-semibold text-[var(--accent)] transition-opacity disabled:opacity-50"
                  >
                    <RefreshCw
                      className={`w-3.5 h-3.5 ${
                        commandBusy === "import" ? "animate-spin" : ""
                      }`}
                    />
                    <span>Sincronizar DS da Org</span>
                  </button>

                  {orgArtifacts.length > 0 && (
                    <button
                      type="button"
                      onClick={() =>
                        void handleExtractTokensWithClaude(
                          pendingRefArtifactIds.length > 0
                            ? pendingRefArtifactIds
                            : orgArtifacts.slice(0, 3).map((a) => a.id),
                          "Design System Extraído da Org"
                        )
                      }
                      disabled={creatingSession || isStreaming}
                      className="inline-flex items-center gap-1.5 rounded-full border border-[var(--border-subtle)] bg-[var(--bg-elevated)] hover:bg-[var(--bg-hover)] px-3.5 py-2 text-xs font-medium text-[var(--text-primary)] transition-colors disabled:opacity-50"
                    >
                      <Wand2 className="w-3.5 h-3.5 text-[var(--accent)]" />
                      <span>Extrair Tokens com Claude</span>
                    </button>
                  )}

                  <button
                    type="button"
                    onClick={() => {
                      setEditingDs(null);
                      setDsModalOpen(true);
                    }}
                    className="inline-flex items-center gap-1.5 rounded-full bg-[var(--accent)] hover:bg-[var(--accent-hover)] text-white dark:text-[var(--brand-navy)] px-4 py-2 text-xs font-semibold transition-colors"
                  >
                    <Plus className="w-3.5 h-3.5" />
                    <span>Novo Design System</span>
                  </button>
                </div>
              </div>

              {designSystems.length === 0 ? (
                <div className="rounded-3xl border border-dashed border-[var(--border-subtle)] bg-[var(--bg-surface)]/50 p-10 text-center space-y-3">
                  <Palette className="w-9 h-9 mx-auto text-[var(--text-secondary)]/50" />
                  <div>
                    <p className="text-sm font-medium text-[var(--text-primary)]">
                      Nenhum Design System local cadastrado
                    </p>
                    <p className="text-xs text-[var(--text-secondary)] mt-1">
                      Clique em &ldquo;Sincronizar DS da Org&rdquo; para importar os sistemas reais da organização ou crie um manualmente.
                    </p>
                  </div>
                </div>
              ) : (
                <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                  {designSystems.map((ds) => {
                    const parsed = readTokenColors(ds.tokens);
                    const meta = extractSystemMetadata(ds);
                    const swatches = [
                      { label: "Primary", color: parsed.primary },
                      { label: "Secondary", color: parsed.secondary },
                      { label: "Background", color: parsed.background },
                      { label: "Surface", color: parsed.surface },
                      { label: "Text", color: parsed.text },
                    ];

                    return (
                      <div
                        key={ds.id}
                        className="rounded-3xl border border-[var(--border-subtle)] bg-[var(--bg-elevated)] p-5 space-y-3.5 flex flex-col justify-between"
                      >
                        <div className="space-y-3">
                          <div className="flex items-start justify-between gap-2">
                            <div className="min-w-0">
                              <div className="flex items-center gap-2 flex-wrap">
                                <h3 className="text-sm font-semibold text-[var(--text-primary)]">
                                  {ds.name}
                                </h3>
                                {ds.is_default && (
                                  <span className="rounded-full bg-[var(--success-soft)] text-[var(--success)] px-2.5 py-0.5 text-[10px] font-semibold">
                                    Padrão da Org
                                  </span>
                                )}
                                {meta.namespace && (
                                  <span className="rounded-full bg-[var(--accent-soft)] text-[var(--accent)] px-2.5 py-0.5 text-[10px] font-mono font-semibold">
                                    window.{meta.namespace}
                                  </span>
                                )}
                              </div>
                              {ds.description && (
                                <p className="text-xs text-[var(--text-secondary)] mt-1">
                                  {ds.description}
                                </p>
                              )}
                            </div>
                          </div>

                          {/* Swatches */}
                          <div className="flex flex-wrap items-center gap-2">
                            {swatches.map((sw) => (
                              <div
                                key={sw.label}
                                className="inline-flex items-center gap-1.5 rounded-full border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2.5 py-1 text-[11px]"
                                title={`${sw.label}: ${sw.color}`}
                              >
                                <span
                                  className="w-3.5 h-3.5 rounded-full border border-black/15 shrink-0"
                                  style={{ backgroundColor: sw.color }}
                                />
                                <span className="text-[var(--text-secondary)]">
                                  {sw.label}
                                </span>
                              </div>
                            ))}
                          </div>

                          {/* Tipografia & Raio / Metadados */}
                          <div className="flex flex-wrap items-center gap-3 text-[11px] text-[var(--text-secondary)]">
                            <span>
                              Fonte:{" "}
                              <strong className="font-mono text-[var(--text-primary)]">
                                {parsed.fontFamily}
                              </strong>
                            </span>
                            <span>•</span>
                            <span>
                              Raio:{" "}
                              <strong className="font-mono text-[var(--text-primary)]">
                                {parsed.borderRadius}
                              </strong>
                            </span>
                            {meta.components.length > 0 && (
                              <>
                                <span>•</span>
                                <span>
                                  {meta.components.length} componentes reais
                                </span>
                              </>
                            )}
                            {ds.source_artifact_ids.length > 0 && (
                              <>
                                <span>•</span>
                                <span>
                                  {ds.source_artifact_ids.length}{" "}
                                  {ds.source_artifact_ids.length === 1
                                    ? "artefato de origem"
                                    : "artefatos de origem"}
                                </span>
                              </>
                            )}
                          </div>

                          {ds.guidelines && (
                            <p className="text-xs text-[var(--text-secondary)] bg-[var(--bg-surface)] rounded-2xl p-3 line-clamp-3">
                              {ds.guidelines}
                            </p>
                          )}
                        </div>

                        <div className="pt-3 border-t border-[var(--border-subtle)]/70 flex flex-wrap items-center justify-between gap-2">
                          <div className="flex items-center gap-1.5">
                            <button
                              type="button"
                              onClick={() => {
                                setEditingDs(ds);
                                setDsModalOpen(true);
                              }}
                              className="inline-flex items-center gap-1 rounded-full border border-[var(--border-subtle)] bg-[var(--bg-surface)] hover:bg-[var(--bg-hover)] px-3 py-1 text-xs font-medium text-[var(--text-primary)]"
                            >
                              <Pencil className="w-3 h-3" />
                              <span>Editar</span>
                            </button>

                            {confirmDeleteDsId === ds.id ? (
                              <div className="inline-flex items-center gap-1">
                                <button
                                  type="button"
                                  disabled={deletingDsId === ds.id}
                                  onClick={() => void handleDeleteDs(ds.id)}
                                  className="rounded-full bg-[var(--danger)] text-white px-2.5 py-1 text-[11px] font-semibold"
                                >
                                  {deletingDsId === ds.id
                                    ? "Excluindo..."
                                    : "Confirmar"}
                                </button>
                                <button
                                  type="button"
                                  onClick={() => setConfirmDeleteDsId(null)}
                                  className="rounded-full border border-[var(--border-subtle)] px-2.5 py-1 text-[11px]"
                                >
                                  Cancelar
                                </button>
                              </div>
                            ) : (
                              <button
                                type="button"
                                onClick={() => setConfirmDeleteDsId(ds.id)}
                                className="inline-flex items-center gap-1 rounded-full border border-[var(--border-subtle)] bg-[var(--bg-surface)] hover:bg-[var(--danger-soft)] hover:text-[var(--danger)] px-3 py-1 text-xs font-medium text-[var(--text-secondary)]"
                              >
                                <Trash2 className="w-3 h-3" />
                                <span>Excluir</span>
                              </button>
                            )}
                          </div>

                          <button
                            type="button"
                            onClick={() => {
                              if (activeSession) {
                                void handlePatchSessionField({
                                  design_system_id: ds.id,
                                });
                                setActiveTab("canvas");
                              } else {
                                void handleCreateSession({
                                  title: `${ds.name} • Novo Design`,
                                  category: "design",
                                  designSystemId: ds.id,
                                });
                              }
                            }}
                            className="inline-flex items-center gap-1 rounded-full bg-[var(--accent-soft)] text-[var(--accent)] hover:opacity-85 px-3 py-1 text-xs font-semibold"
                          >
                            <Sparkles className="w-3 h-3" />
                            <span>Usar no Studio</span>
                          </button>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </section>

            {/* Seção 2: Artefatos Locais do Workspace */}
            <section className="pt-6 border-t border-[var(--border-subtle)] space-y-4">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                <div>
                  <div className="flex items-center gap-2">
                    <h2 className="text-sm font-semibold text-[var(--text-primary)]">
                      Artefatos Locais do Workspace ({orgArtifacts.length})
                    </h2>
                    <span className="rounded-full border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 py-0.5 text-[10px] font-medium text-[var(--text-secondary)]">
                      Gerados na plataforma
                    </span>
                  </div>
                  <p className="text-xs text-[var(--text-secondary)] mt-0.5">
                    Arquivos locais criados em conversas e no Studio (como protótipos HTML, jogos ou scripts). Eles são independentes dos Design Systems oficiais da organização.
                  </p>
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  <div className="relative">
                    <Search className="w-3.5 h-3.5 text-[var(--text-secondary)] absolute left-3 top-1/2 -translate-y-1/2" />
                    <input
                      type="text"
                      value={artifactSearch}
                      onChange={(e) => setArtifactSearch(e.target.value)}
                      placeholder="Buscar artefato local..."
                      className="rounded-full border border-[var(--border-subtle)] bg-[var(--bg-elevated)] pl-8 pr-3 py-1.5 text-xs text-[var(--text-primary)] focus:outline-none focus:border-[var(--accent)]"
                    />
                  </div>

                  <div className="inline-flex items-center rounded-full bg-[var(--bg-surface)] border border-[var(--border-subtle)] p-0.5">
                    {(
                      [
                        { id: "all", label: "Todos" },
                        { id: "html", label: "HTML" },
                        { id: "code", label: "Código" },
                        { id: "docs", label: "Markdown/Docs" },
                        { id: "images", label: "SVG/Imagens" },
                      ] as Array<{ id: ArtifactTypeFilter; label: string }>
                    ).map((f) => (
                      <button
                        key={f.id}
                        type="button"
                        onClick={() => setArtifactFilter(f.id)}
                        className={`rounded-full px-2.5 py-1 text-[11px] font-medium transition-colors ${
                          artifactFilter === f.id
                            ? "bg-[var(--accent)] text-white dark:text-[var(--brand-navy)]"
                            : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                        }`}
                      >
                        {f.label}
                      </button>
                    ))}
                  </div>
                </div>
              </div>

              {filteredOrgArtifacts.length === 0 ? (
                <div className="rounded-3xl border border-dashed border-[var(--border-subtle)] bg-[var(--bg-surface)]/50 p-10 text-center">
                  <Layers className="w-9 h-9 mx-auto text-[var(--text-secondary)]/50 mb-2" />
                  <p className="text-sm font-medium text-[var(--text-primary)]">
                    Nenhum artefato local encontrado
                  </p>
                  <p className="text-xs text-[var(--text-secondary)] mt-1">
                    Crie artefatos no chat ou ajuste os filtros de busca acima.
                  </p>
                </div>
              ) : (
                <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3.5">
                  {filteredOrgArtifacts.map((art) => {
                    const isRef = activeSession
                      ? activeSession.reference_artifact_ids.includes(art.id)
                      : pendingRefArtifactIds.includes(art.id);

                    return (
                      <div
                        key={art.id}
                        className={`rounded-2xl border bg-[var(--bg-elevated)] p-4 flex flex-col justify-between gap-3 transition-colors ${
                          isRef
                            ? "border-[var(--accent)]/60 ring-1 ring-[var(--accent)]/20"
                            : "border-[var(--border-subtle)] hover:border-[var(--accent)]/40"
                        }`}
                      >
                        <div className="space-y-2">
                          <div className="flex items-start justify-between gap-2">
                            <div className="flex items-center gap-2 min-w-0">
                              <div className="w-8 h-8 rounded-xl bg-[var(--bg-surface)] border border-[var(--border-subtle)] flex items-center justify-center shrink-0">
                                {getArtifactIcon(art.artifact_type)}
                              </div>
                              <div className="min-w-0">
                                <h3 className="text-xs font-semibold text-[var(--text-primary)] truncate">
                                  {art.title || art.filename}
                                </h3>
                                <div className="text-[11px] font-mono text-[var(--text-secondary)] truncate">
                                  {art.filename}
                                </div>
                              </div>
                            </div>

                            <span className="uppercase font-mono text-[10px] px-2 py-0.5 rounded-full bg-[var(--bg-surface)] border border-[var(--border-subtle)] text-[var(--text-secondary)] shrink-0">
                              {art.language || art.artifact_type}
                            </span>
                          </div>

                          <div className="flex items-center gap-2 text-[11px] text-[var(--text-secondary)]">
                            <span>{formatBytes(art.size_bytes)}</span>
                            <span>•</span>
                            <span>{formatRelativeDate(art.updated_at)}</span>
                            {isRef && (
                              <>
                                <span>•</span>
                                <span className="text-[var(--accent)] font-semibold">
                                  Referência ativa
                                </span>
                              </>
                            )}
                          </div>
                        </div>

                        <div className="flex flex-wrap items-center gap-1.5 pt-2 border-t border-[var(--border-subtle)]/70">
                          <button
                            type="button"
                            onClick={() =>
                              void handleCreateSession({
                                title: `Design: ${art.title || art.filename}`,
                                category: inferCategoryFromArtifact(art),
                                initialArtifactId: art.id,
                              })
                            }
                            disabled={creatingSession}
                            className="inline-flex items-center gap-1 rounded-full bg-[var(--accent)] hover:bg-[var(--accent-hover)] text-white dark:text-[var(--brand-navy)] px-3 py-1 text-[11px] font-semibold transition-colors disabled:opacity-50"
                          >
                            <Wand2 className="w-3 h-3" />
                            <span>Abrir no Studio</span>
                          </button>

                          <button
                            type="button"
                            onClick={() =>
                              void handleToggleReferenceArtifact(art.id)
                            }
                            className={`inline-flex items-center gap-1 rounded-full border px-2.5 py-1 text-[11px] font-medium transition-colors ${
                              isRef
                                ? "bg-[var(--accent-soft)] border-[var(--accent)]/40 text-[var(--accent)]"
                                : "bg-[var(--bg-surface)] border-[var(--border-subtle)] text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                            }`}
                          >
                            {isRef ? (
                              <Check className="w-3 h-3" />
                            ) : (
                              <Plus className="w-3 h-3" />
                            )}
                            <span>Referência</span>
                          </button>

                          <a
                            href={getArtifactRawUrl(art.id)}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="inline-flex items-center gap-1 rounded-full border border-[var(--border-subtle)] bg-[var(--bg-surface)] hover:bg-[var(--bg-hover)] px-2.5 py-1 text-[11px] font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                          >
                            <ExternalLink className="w-3 h-3" />
                            <span>Nova Guia</span>
                          </a>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </section>
          </div>
        </div>
      ) : (
        /* ABA 2 — STUDIO / CANVAS */
        <div className="flex-1 min-h-0 flex flex-col lg:flex-row overflow-hidden">
          {!activeSession ? (
            /* Estado inicial sem sessão selecionada */
            <div className="flex-1 overflow-y-auto p-6">
              <div className="max-w-4xl mx-auto space-y-6 py-4">
                <div className="text-center space-y-2">
                  <div className="w-12 h-12 rounded-2xl bg-[var(--accent-soft)] text-[var(--accent)] flex items-center justify-center mx-auto">
                    <Wand2 className="w-6 h-6" />
                  </div>
                  <h2 className="font-[family-name:var(--font-display)] text-xl font-semibold">
                    Studio / Canvas
                  </h2>
                  <p className="text-xs text-[var(--text-secondary)] max-w-xl mx-auto">
                    Crie apresentações, designs, interfaces alinhadas à base de código, sistemas de design, quadros brancos e motion usando os Design Systems da {orgName}.
                  </p>
                </div>

                {pendingRefArtifactIds.length > 0 && (
                  <div className="rounded-2xl border border-[var(--accent)]/30 bg-[var(--accent-soft)]/50 px-4 py-2.5 text-xs flex items-center justify-between gap-2">
                    <span>
                      <strong>{pendingRefArtifactIds.length}</strong> artefato(s) local(is) pré-selecionados como referência para o próximo design.
                    </span>
                    <button
                      type="button"
                      onClick={() => setPendingRefArtifactIds([])}
                      className="text-[var(--accent)] underline"
                    >
                      Limpar
                    </button>
                  </div>
                )}

                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
                  {CREATE_NEW_TILES.map((tile) => (
                    <button
                      key={tile.category}
                      type="button"
                      disabled={creatingSession || loadingSession}
                      onClick={() => setQuickCreateTile(tile)}
                      className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-elevated)] hover:border-[var(--accent)]/60 hover:bg-[var(--bg-surface)] p-4 text-left transition-all space-y-2 disabled:opacity-50"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <div className="flex items-center gap-2">
                          <span
                            className="w-7 h-7 rounded-lg text-white flex items-center justify-center shrink-0"
                            style={{
                              background: `linear-gradient(135deg, ${tile.accentFrom}, ${tile.accentTo})`,
                            }}
                          >
                            {tile.renderIcon()}
                          </span>
                          <span className="text-xs font-semibold text-[var(--text-primary)]">
                            {tile.label}
                          </span>
                        </div>
                        {tile.beta ? (
                          <span className="rounded-full bg-[var(--accent-soft)] text-[var(--accent)] px-2 py-0.5 text-[10px] font-semibold">
                            Beta
                          </span>
                        ) : (
                          <Plus className="w-3.5 h-3.5 text-[var(--accent)]" />
                        )}
                      </div>
                      <p className="text-[11px] text-[var(--text-secondary)]">
                        {tile.hint}
                      </p>
                    </button>
                  ))}
                </div>

                {sessions.length > 0 && (
                  <div className="space-y-2.5">
                    <h3 className="text-xs font-semibold uppercase tracking-wider text-[var(--text-secondary)]">
                      Sessões Recentes
                    </h3>
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                      {sessions.slice(0, 6).map((s) => (
                        <button
                          key={s.id}
                          type="button"
                          onClick={() => void loadSessionDetail(s.id)}
                          className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-elevated)] hover:border-[var(--accent)]/50 px-4 py-3 text-left flex items-center justify-between gap-3 transition-colors"
                        >
                          <div className="min-w-0">
                            <div className="text-xs font-semibold text-[var(--text-primary)] truncate">
                              {s.title}
                            </div>
                            <div className="text-[11px] text-[var(--text-secondary)] mt-0.5">
                              {CATEGORY_OPTIONS.find((c) => c.value === s.category)?.label ||
                                s.category}{" "}
                              • {s.versions.length} versão(ões)
                            </div>
                          </div>
                          <span className="text-[11px] text-[var(--text-secondary)] shrink-0">
                            {formatRelativeDate(s.updated_at)}
                          </span>
                        </button>
                      ))}
                    </div>
                  </div>
                )}
              </div>
            </div>
          ) : (
            <>
              {/* PAINEL ESQUERDO (~390px) */}
              <div className="w-full lg:w-[390px] xl:w-[410px] shrink-0 border-b lg:border-b-0 lg:border-r border-[var(--border-subtle)] bg-[var(--bg-surface)] flex flex-col min-h-0 max-h-[52vh] lg:max-h-none">
                {/* Controles da Sessão */}
                <div className="shrink-0 border-b border-[var(--border-subtle)] p-3 space-y-2.5 bg-[var(--bg-elevated)]/60">
                  {/* Título editável */}
                  <div className="flex items-center gap-1.5">
                    <input
                      type="text"
                      value={editingTitle}
                      onChange={(e) => setEditingTitle(e.target.value)}
                      onBlur={() => {
                        const trimmed = editingTitle.trim();
                        if (trimmed && trimmed !== activeSession.title) {
                          void handlePatchSessionField({ title: trimmed });
                        }
                      }}
                      onKeyDown={(e) => {
                        if (e.key === "Enter") {
                          e.currentTarget.blur();
                        }
                      }}
                      className="flex-1 min-w-0 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-app)] px-2.5 py-1.5 text-xs font-semibold text-[var(--text-primary)] focus:outline-none focus:border-[var(--accent)]"
                      aria-label="Título da sessão de design"
                    />
                    {loadingSession && (
                      <Loader2 className="w-3.5 h-3.5 animate-spin text-[var(--accent)] shrink-0" />
                    )}
                  </div>

                  {/* Categoria, Projeto & Design System */}
                  <div className="grid grid-cols-2 gap-2">
                    <select
                      value={activeSession.category}
                      onChange={(e) =>
                        void handlePatchSessionField({
                          category: e.target.value as DesignCategory,
                        })
                      }
                      className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-app)] px-2.5 py-1.5 text-[11px] font-medium text-[var(--text-primary)] focus:outline-none focus:border-[var(--accent)]"
                      aria-label="Categoria do design"
                    >
                      {CATEGORY_OPTIONS.map((c) => (
                        <option key={c.value} value={c.value}>
                          {c.label}
                        </option>
                      ))}
                    </select>

                    <select
                      value={activeSession.design_system_id || ""}
                      onChange={(e) =>
                        void handlePatchSessionField({
                          design_system_id: e.target.value || null,
                        })
                      }
                      className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-app)] px-2.5 py-1.5 text-[11px] font-medium text-[var(--text-primary)] focus:outline-none focus:border-[var(--accent)]"
                      aria-label="Design System"
                    >
                      <option value="">Sem Design System</option>
                      {designSystems.map((ds) => (
                        <option key={ds.id} value={ds.id}>
                          {ds.name}
                          {ds.is_default ? " (Padrão)" : ""}
                        </option>
                      ))}
                    </select>
                  </div>

                  {(() => {
                    const activeDs =
                      designSystems.find(
                        (d) => d.id === activeSession.design_system_id
                      ) || activeSession.design_system;
                    if (!activeDs) return null;
                    const meta = extractSystemMetadata(activeDs);
                    if (
                      !meta.namespace &&
                      !meta.artifactUrl &&
                      !meta.cssPrefix &&
                      meta.components.length === 0
                    ) {
                      return null;
                    }
                    const matchingCatalogItem = claudeDesignItems.find(
                      (ci) =>
                        ci.local_system_id === activeDs.id ||
                        ci.name.toLowerCase() === activeDs.name.toLowerCase()
                    );
                    return (
                      <div className="rounded-xl border border-[var(--accent)]/30 bg-[var(--accent-soft)]/50 px-2.5 py-2 text-[11px] space-y-1">
                        <div className="flex items-center justify-between gap-2">
                          <span className="font-semibold text-[var(--text-primary)] truncate">
                            DS Ativo: {activeDs.name}
                          </span>
                          {matchingCatalogItem && (
                            <button
                              type="button"
                              onClick={() =>
                                setInspectingCatalogItem(matchingCatalogItem)
                              }
                              className="text-[10px] font-semibold text-[var(--accent)] hover:underline shrink-0"
                            >
                              Ver componentes
                            </button>
                          )}
                        </div>
                        <div className="flex flex-wrap items-center gap-1.5 font-mono text-[10px] text-[var(--text-secondary)]">
                          {meta.namespace && <span>window.{meta.namespace}</span>}
                          {meta.cssPrefix && <span>• {meta.cssPrefix}</span>}
                          {meta.components.length > 0 && (
                            <span>• {meta.components.length} comp.</span>
                          )}
                        </div>
                      </div>
                    );
                  })()}

                  {projects.length > 0 && (
                    <div className="flex items-center gap-1.5">
                      <FolderKanban className="w-3.5 h-3.5 text-[var(--text-secondary)] shrink-0" />
                      <select
                        value={activeSession.project_id || ""}
                        onChange={(e) =>
                          void handlePatchSessionField({
                            project_id: e.target.value || null,
                          })
                        }
                        className="flex-1 min-w-0 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-app)] px-2 py-1 text-[11px] text-[var(--text-secondary)] focus:outline-none focus:border-[var(--accent)]"
                        aria-label="Projeto associado"
                      >
                        <option value="">Sem projeto associado</option>
                        {projects.map((p) => (
                          <option key={p.id} value={p.id}>
                            Projeto: {p.name}
                          </option>
                        ))}
                      </select>
                    </div>
                  )}

                  {/* Artefatos da Org de Referência */}
                  <div className="space-y-1.5">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-[10px] font-semibold uppercase tracking-wider text-[var(--text-secondary)]">
                        Artefatos de Referência
                      </span>
                      <div className="relative">
                        <button
                          type="button"
                          onClick={() => setRefPickerOpen((open) => !open)}
                          className="inline-flex items-center gap-1 rounded-full bg-[var(--accent-soft)] text-[var(--accent)] px-2 py-0.5 text-[10px] font-semibold hover:opacity-85"
                        >
                          <Plus className="w-2.5 h-2.5" />
                          <span>Selecionar Artefato da Org</span>
                        </button>

                        {refPickerOpen && (
                          <div className="absolute right-0 top-full mt-1 z-30 w-72 rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-elevated)] shadow-xl p-2 space-y-2">
                            <div className="flex items-center gap-1.5 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-app)] px-2 py-1">
                              <Search className="w-3 h-3 text-[var(--text-secondary)]" />
                              <input
                                type="text"
                                value={refPickerQuery}
                                onChange={(e) => setRefPickerQuery(e.target.value)}
                                placeholder="Filtrar artefatos da org..."
                                className="flex-1 bg-transparent text-[11px] text-[var(--text-primary)] focus:outline-none"
                              />
                              <button
                                type="button"
                                onClick={() => setRefPickerOpen(false)}
                                className="text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                              >
                                <X className="w-3 h-3" />
                              </button>
                            </div>
                            <div className="max-h-48 overflow-y-auto space-y-1">
                              {pickerFilteredArtifacts.length === 0 ? (
                                <div className="text-[11px] text-[var(--text-secondary)] text-center py-3">
                                  Nenhum artefato encontrado.
                                </div>
                              ) : (
                                pickerFilteredArtifacts.map((art) => {
                                  const checked =
                                    activeSession.reference_artifact_ids.includes(
                                      art.id
                                    );
                                  return (
                                    <button
                                      key={art.id}
                                      type="button"
                                      onClick={() =>
                                        void handleToggleReferenceArtifact(art.id)
                                      }
                                      className={`w-full flex items-center gap-2 rounded-xl px-2 py-1.5 text-left text-[11px] transition-colors ${
                                        checked
                                          ? "bg-[var(--accent-soft)] text-[var(--text-primary)]"
                                          : "hover:bg-[var(--bg-hover)] text-[var(--text-secondary)]"
                                      }`}
                                    >
                                      <span
                                        className={`w-3.5 h-3.5 rounded flex items-center justify-center border shrink-0 ${
                                          checked
                                            ? "bg-[var(--accent)] border-[var(--accent)] text-white dark:text-[var(--brand-navy)]"
                                            : "border-[var(--border-subtle)]"
                                        }`}
                                      >
                                        {checked && <Check className="w-2.5 h-2.5" />}
                                      </span>
                                      <span className="truncate flex-1">
                                        {art.title || art.filename}
                                      </span>
                                      <span className="text-[9px] font-mono uppercase opacity-70">
                                        {art.artifact_type}
                                      </span>
                                    </button>
                                  );
                                })
                              )}
                            </div>
                          </div>
                        )}
                      </div>
                    </div>

                    {activeSession.reference_artifact_ids.length > 0 && (
                      <div className="flex flex-wrap gap-1">
                        {activeSession.reference_artifact_ids.map((refId) => {
                          const art =
                            orgArtifacts.find((a) => a.id === refId) ||
                            activeSession.reference_artifacts.find(
                              (a) => a.id === refId
                            );
                          return (
                            <span
                              key={refId}
                              className="inline-flex items-center gap-1 rounded-full bg-[var(--bg-app)] border border-[var(--border-subtle)] px-2 py-0.5 text-[10px] text-[var(--text-primary)] max-w-[175px]"
                            >
                              <span className="truncate">
                                {art?.title || art?.filename || refId}
                              </span>
                              <button
                                type="button"
                                onClick={() =>
                                  void handleToggleReferenceArtifact(refId)
                                }
                                className="text-[var(--text-secondary)] hover:text-[var(--danger)]"
                                title="Remover referência"
                              >
                                <X className="w-2.5 h-2.5" />
                              </button>
                            </span>
                          );
                        })}
                      </div>
                    )}
                  </div>

                  {/* Conectores da Organização */}
                  {connectors.length > 0 && (
                    <div className="space-y-1">
                      <div className="flex items-center justify-between">
                        <span className="text-[10px] font-semibold uppercase tracking-wider text-[var(--text-secondary)]">
                          Conectores da Org
                        </span>
                        <button
                          type="button"
                          onClick={onOpenMcp}
                          className="inline-flex items-center gap-1 text-[10px] text-[var(--accent)] hover:underline"
                        >
                          <Plug className="w-2.5 h-2.5" />
                          <span>Configurar MCPs</span>
                        </button>
                      </div>
                      <div className="flex flex-wrap gap-1">
                        {connectors.map((conn) => {
                          const active = selectedConnectorNames.includes(conn.name);
                          return (
                            <button
                              key={conn.name}
                              type="button"
                              onClick={() =>
                                setConnectorOverrides((prev) => ({
                                  ...prev,
                                  [conn.name]: !(prev[conn.name] ?? conn.enabled),
                                }))
                              }
                              title={`${conn.display_name} • ${conn.kind} • ${conn.status}`}
                              className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[10px] font-medium transition-colors ${
                                active
                                  ? "bg-[var(--accent-soft)] border-[var(--accent)]/40 text-[var(--accent)]"
                                  : "bg-[var(--bg-app)] border-[var(--border-subtle)] text-[var(--text-secondary)] opacity-75 hover:opacity-100"
                              }`}
                            >
                              <span
                                className={`w-1.5 h-1.5 rounded-full ${
                                  conn.enabled
                                    ? "bg-[var(--success)]"
                                    : "bg-[var(--warning)]"
                                }`}
                              />
                              <span>{conn.display_name}</span>
                            </button>
                          );
                        })}
                      </div>
                    </div>
                  )}
                </div>

                {/* Histórico de Mensagens da Sessão */}
                <div className="flex-1 min-h-0 overflow-y-auto p-3 space-y-3">
                  {(!authStatus?.logged_in || authRequiredHit) && (
                    <div className="rounded-2xl border border-[var(--warning)]/40 bg-[var(--warning-soft)]/60 p-3 text-xs space-y-2">
                      <div className="flex items-center gap-2 font-semibold text-[var(--warning)]">
                        <ShieldAlert className="w-4 h-4 shrink-0" />
                        <span>Autenticação Claude necessária (AUTH_REQUIRED)</span>
                      </div>
                      <p className="text-[11px] text-[var(--text-primary)]">
                        Conecte sua assinatura Claude para gerar e iterar designs em tempo real.
                      </p>
                      <button
                        type="button"
                        onClick={onOpenSubscription}
                        className="inline-flex items-center gap-1.5 rounded-full bg-[var(--accent)] text-white dark:text-[var(--brand-navy)] px-3 py-1 text-[11px] font-semibold"
                      >
                        <ShieldCheck className="w-3.5 h-3.5" />
                        <span>Conectar Assinatura</span>
                      </button>
                    </div>
                  )}

                  {activeSession.messages.length === 0 ? (
                    <div className="rounded-2xl border border-dashed border-[var(--border-subtle)] bg-[var(--bg-app)]/60 p-4 text-center space-y-2">
                      <Sparkles className="w-5 h-5 mx-auto text-[var(--accent)]" />
                      <p className="text-xs font-medium text-[var(--text-primary)]">
                        Descreva o que deseja criar
                      </p>
                      <p className="text-[11px] text-[var(--text-secondary)]">
                        O Design System, artefatos de referência e conectores selecionados acima serão enviados automaticamente com o seu pedido.
                      </p>
                    </div>
                  ) : (
                    activeSession.messages.map((msg, idx) => {
                      const isUser = msg.role === "user";
                      const isLastAssistant =
                        !isUser &&
                        isStreaming &&
                        idx === activeSession.messages.length - 1;

                      return (
                        <div
                          key={msg.id || `msg-${idx}`}
                          className={`rounded-2xl px-3 py-2.5 text-xs ${
                            isUser
                              ? "bg-[var(--bg-user-bubble)] text-[var(--text-primary)] ml-5"
                              : msg.isError
                              ? "bg-[var(--danger-soft)] text-[var(--danger)] border border-[var(--danger)]/30"
                              : "bg-[var(--bg-elevated)] border border-[var(--border-subtle)] text-[var(--text-primary)]"
                          }`}
                        >
                          {!isUser && (
                            <div className="flex items-center gap-1.5 mb-1.5 text-[10px] font-semibold uppercase tracking-wider text-[var(--text-secondary)]">
                              {/* eslint-disable-next-line @next/next/no-img-element */}
                              <img
                                src={withBasePath("/brand/mascote-256.png")}
                                alt="Unooria GPT"
                                className="w-8 h-8 object-contain shrink-0 mt-0.5 select-none"
                              />
                              <span>Design</span>
                              {isLastAssistant && (
                                <Loader2 className="w-3 h-3 animate-spin text-[var(--accent)] ml-1" />
                              )}
                            </div>
                          )}

                          {!isUser && msg.tool_calls && msg.tool_calls.length > 0 && (
                            <CompactToolTrace tools={msg.tool_calls} />
                          )}

                          {msg.content ? (
                            <div className="markdown-body !text-xs !leading-relaxed">
                              <ReactMarkdown remarkPlugins={[remarkGfm]}>
                                {msg.content}
                              </ReactMarkdown>
                            </div>
                          ) : isLastAssistant ? (
                            <span className="text-[11px] text-[var(--text-secondary)] italic">
                              Criando layout e código...
                            </span>
                          ) : null}

                          {msg.errorCode === "AUTH_REQUIRED" && (
                            <button
                              type="button"
                              onClick={onOpenSubscription}
                              className="mt-2 inline-flex items-center gap-1 rounded-full bg-[var(--accent)] text-white dark:text-[var(--brand-navy)] px-2.5 py-1 text-[11px] font-semibold"
                            >
                              Conectar Claude
                            </button>
                          )}
                        </div>
                      );
                    })
                  )}

                  {permissionRequests.map((req) => (
                    <PermissionPromptCard
                      key={req.id}
                      request={req}
                      onResolve={handleResolveStudioPermission}
                    />
                  ))}

                  <div ref={messagesEndRef} />
                </div>

                {/* Faixa de Comentários no Canvas */}
                {unresolvedComments.length > 0 && (
                  <div className="shrink-0 border-t border-[var(--border-subtle)] bg-[var(--bg-elevated)] p-2.5 space-y-2">
                    <div className="flex items-center justify-between gap-2">
                      <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-[var(--text-primary)]">
                        <Pin className="w-3 h-3 text-[var(--accent)]" />
                        <span>
                          Comentários no Canvas ({unresolvedComments.length})
                        </span>
                      </span>
                      <button
                        type="button"
                        onClick={() => void handleApplyCommentsWithClaude()}
                        disabled={isStreaming}
                        className="inline-flex items-center gap-1 rounded-full bg-[var(--accent)] hover:bg-[var(--accent-hover)] text-white dark:text-[var(--brand-navy)] px-2.5 py-1 text-[11px] font-semibold disabled:opacity-50"
                      >
                        <Wand2 className="w-3 h-3" />
                        <span>
                          Aplicar {unresolvedComments.length} comentário
                          {unresolvedComments.length > 1 ? "s" : ""} com Claude
                        </span>
                      </button>
                    </div>

                    <div className="max-h-28 overflow-y-auto space-y-1">
                      {unresolvedComments.map((c, idx) => (
                        <div
                          key={c.id}
                          className="flex items-start justify-between gap-2 rounded-xl bg-[var(--bg-surface)] px-2.5 py-1.5 text-[11px]"
                        >
                          <div className="flex items-start gap-1.5 min-w-0">
                            <span className="w-4 h-4 rounded-full bg-[var(--accent)] text-white dark:text-[var(--brand-navy)] text-[10px] font-bold flex items-center justify-center shrink-0 mt-0.5">
                              {idx + 1}
                            </span>
                            <div className="min-w-0">
                              <div className="text-[var(--text-primary)] break-words">
                                {c.text}
                              </div>
                              <div className="text-[10px] font-mono text-[var(--text-secondary)]">
                                ({c.x_percent.toFixed(0)}%, {c.y_percent.toFixed(0)}%)
                              </div>
                            </div>
                          </div>

                          <div className="flex items-center gap-0.5 shrink-0">
                            <button
                              type="button"
                              onClick={() => void handleToggleResolveComment(c.id)}
                              className="p-1 rounded-full text-[var(--text-secondary)] hover:text-[var(--success)]"
                              title="Marcar como resolvido"
                            >
                              <Check className="w-3 h-3" />
                            </button>
                            <button
                              type="button"
                              onClick={() => void handleDeleteComment(c.id)}
                              className="p-1 rounded-full text-[var(--text-secondary)] hover:text-[var(--danger)]"
                              title="Excluir comentário"
                            >
                              <Trash2 className="w-3 h-3" />
                            </button>
                          </div>
                        </div>
                      ))}
                    </div>
                  </div>
                )}

                {/* Composer de Design */}
                <div className="shrink-0 border-t border-[var(--border-subtle)] bg-[var(--bg-elevated)] p-3 space-y-2">
                  {studioVoice.error && (
                    <div className="flex items-center justify-between gap-2 rounded-xl border border-[var(--danger)]/35 bg-[var(--danger-soft)] px-2.5 py-1.5 text-[11px] text-[var(--danger)]">
                      <span className="truncate">{studioVoice.error}</span>
                      <button
                        type="button"
                        onClick={studioVoice.clearError}
                        className="p-0.5 rounded-full hover:bg-black/10 dark:hover:bg-white/10 shrink-0"
                        aria-label="Fechar alerta de áudio"
                      >
                        <X className="w-3 h-3" />
                      </button>
                    </div>
                  )}

                  <textarea
                    rows={3}
                    value={promptText}
                    onChange={(e) => setPromptText(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter" && !e.shiftKey) {
                        e.preventDefault();
                        void handleSendComposer();
                      }
                    }}
                    placeholder="Descreva o layout, fluxo, paleta ou ajuste desejado... (Enter envia)"
                    className="w-full rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-app)] px-3 py-2 text-xs text-[var(--text-primary)] placeholder:text-[var(--text-secondary)]/70 focus:outline-none focus:border-[var(--accent)] resize-none"
                  />

                  {studioVoice.status === "recording" && (
                    <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-red-500/30 bg-red-500/8 px-2.5 py-1.5">
                      <div className="flex items-center gap-2 min-w-0 flex-1">
                        <span className="relative flex h-2 w-2 shrink-0">
                          <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-red-500 opacity-75" />
                          <span className="relative inline-flex rounded-full h-2 w-2 bg-red-500" />
                        </span>
                        <span className="font-mono text-[11px] font-semibold tabular-nums text-[var(--text-primary)] shrink-0">
                          {`${String(Math.floor(studioVoice.elapsedSeconds / 60)).padStart(2, "0")}:${String(studioVoice.elapsedSeconds % 60).padStart(2, "0")}`}
                        </span>
                        <div
                          className="flex items-center gap-0.5 h-4 shrink-0"
                          aria-hidden="true"
                        >
                          {studioVoice.levels.map((lvl, idx) => (
                            <span
                              key={idx}
                              className="w-0.5 rounded-full bg-[var(--accent)] transition-[height] duration-75"
                              style={{ height: `${Math.max(3, Math.round(lvl * 14))}px` }}
                            />
                          ))}
                        </div>
                        {studioVoice.liveTranscript && (
                          <span className="text-[11px] text-[var(--text-secondary)] truncate italic">
                            &ldquo;{studioVoice.liveTranscript}&rdquo;
                          </span>
                        )}
                      </div>
                      <div className="flex items-center gap-1 shrink-0">
                        <button
                          type="button"
                          onClick={studioVoice.cancelRecording}
                          className="p-1 rounded-full border border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                          title="Cancelar gravação"
                          aria-label="Cancelar gravação"
                        >
                          <X className="w-3 h-3" />
                        </button>
                        <button
                          type="button"
                          onClick={() => void studioVoice.stopRecording({ autoSend: false })}
                          className="p-1 rounded-full border border-[var(--accent)]/40 bg-[var(--accent-soft)] text-[var(--accent)]"
                          title="Transcrever para texto"
                          aria-label="Transcrever para texto"
                        >
                          <Check className="w-3 h-3" />
                        </button>
                        <button
                          type="button"
                          onClick={() => void studioVoice.stopRecording({ autoSend: true })}
                          className="p-1 rounded-full bg-[var(--accent)] text-white dark:text-[var(--brand-navy)]"
                          title="Enviar áudio"
                          aria-label="Enviar áudio"
                        >
                          <ArrowUp className="w-3 h-3" />
                        </button>
                      </div>
                    </div>
                  )}

                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-1.5">
                      <select
                        value={activeModel}
                        onChange={(e) => setModel(e.target.value)}
                        className="rounded-full border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2.5 py-1 text-[11px] font-medium text-[var(--text-primary)] focus:outline-none"
                        aria-label="Modelo Claude"
                      >
                        {modelList.map((opt) => (
                          <option key={opt.id} value={opt.id}>
                            {opt.label.replace("Claude ", "")}
                          </option>
                        ))}
                      </select>

                      <select
                        value={permissionMode}
                        onChange={(e) =>
                          setPermissionMode(e.target.value as PermissionMode)
                        }
                        className="rounded-full border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2.5 py-1 text-[11px] font-medium text-[var(--text-primary)] focus:outline-none"
                        aria-label="Modo de permissão"
                      >
                        {PERMISSION_OPTIONS.map((opt) => (
                          <option key={opt.value} value={opt.value}>
                            {opt.label}
                          </option>
                        ))}
                      </select>
                    </div>

                    <div className="flex items-center gap-1.5">
                      {studioVoice.status === "idle" ? (
                        <button
                          type="button"
                          onClick={() => void studioVoice.startRecording()}
                          disabled={isStreaming}
                          className="w-7 h-7 rounded-full border border-[var(--border-subtle)] bg-[var(--bg-surface)] flex items-center justify-center text-[var(--text-secondary)] hover:text-[var(--accent)] hover:border-[var(--accent)]/40 transition-colors disabled:opacity-45 disabled:cursor-not-allowed"
                          title="Falar instrução por voz"
                          aria-label="Falar instrução por voz"
                        >
                          <Mic className="w-3.5 h-3.5" />
                        </button>
                      ) : studioVoice.status === "transcribing" ? (
                        <span className="inline-flex items-center gap-1 rounded-full border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2.5 py-1 text-[11px] text-[var(--text-secondary)]">
                          <Loader2 className="w-3 h-3 animate-spin text-[var(--accent)]" />
                          <span>Transcrevendo...</span>
                        </span>
                      ) : null}

                      {isStreaming ? (
                        <button
                          type="button"
                          onClick={() => void handleStopStream()}
                          className="inline-flex items-center gap-1.5 rounded-full bg-[var(--danger)] text-white px-3.5 py-1.5 text-xs font-semibold"
                        >
                          <Square className="w-3 h-3 fill-current" />
                          <span>Parar</span>
                        </button>
                      ) : (
                        <button
                          type="button"
                          onClick={() => void handleSendComposer()}
                          disabled={!promptText.trim()}
                          className="inline-flex items-center gap-1.5 rounded-full bg-[var(--accent)] hover:bg-[var(--accent-hover)] text-white dark:text-[var(--brand-navy)] px-3.5 py-1.5 text-xs font-semibold transition-colors disabled:opacity-40"
                        >
                          <Send className="w-3 h-3" />
                          <span>Gerar</span>
                        </button>
                      )}
                    </div>
                  </div>
                </div>
              </div>

              {/* CANVAS DIREITO */}
              <div
                className={
                  fullscreen
                    ? "fixed inset-0 z-50 bg-[var(--bg-app)] flex flex-col"
                    : "flex-1 min-w-0 min-h-0 flex flex-col bg-[var(--bg-app)]"
                }
              >
                {/* Toolbar Superior do Canvas */}
                <div className="shrink-0 border-b border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3 py-2 flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-1.5">
                    {/* Seletor de Versão */}
                    {activeSession.versions.length > 0 && (
                      <select
                        value={activePreviewArtifactId || ""}
                        onChange={(e) => {
                          setSelectedVersionArtifactId(e.target.value);
                          setCanvasReloadKey((k) => k + 1);
                        }}
                        className="rounded-full border border-[var(--border-subtle)] bg-[var(--bg-elevated)] px-2.5 py-1 text-[11px] font-medium text-[var(--text-primary)] focus:outline-none"
                        aria-label="Selecionar versão do design"
                      >
                        {activeSession.versions.map((v) => (
                          <option key={`${v.version}-${v.artifact_id}`} value={v.artifact_id}>
                            {v.label} • {v.filename}
                          </option>
                        ))}
                      </select>
                    )}

                    {/* Botão Comparar versões */}
                    {activeSession.versions.length >= 2 && (
                      <button
                        type="button"
                        onClick={() => {
                          setCompareMode((prev) => {
                            const next = !prev;
                            if (next && !compareVersionArtifactId) {
                              const prevVer =
                                activeSession.versions[
                                  Math.max(0, activeSession.versions.length - 2)
                                ];
                              setCompareVersionArtifactId(prevVer?.artifact_id ?? null);
                            }
                            return next;
                          });
                        }}
                        className={`inline-flex items-center gap-1 rounded-full border px-2.5 py-1 text-[11px] font-medium transition-colors ${
                          compareMode
                            ? "bg-[var(--accent-soft)] border-[var(--accent)]/40 text-[var(--accent)]"
                            : "bg-[var(--bg-elevated)] border-[var(--border-subtle)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                        }`}
                        title="Comparar com versão anterior"
                      >
                        <Columns2 className="w-3 h-3" />
                        <span>Comparar</span>
                      </button>
                    )}

                    {compareMode && activeSession.versions.length >= 2 && (
                      <select
                        value={compareVersionArtifactId || ""}
                        onChange={(e) => setCompareVersionArtifactId(e.target.value)}
                        className="rounded-full border border-[var(--border-subtle)] bg-[var(--bg-elevated)] px-2 py-1 text-[11px] text-[var(--text-secondary)] focus:outline-none"
                        aria-label="Versão para comparação"
                      >
                        {activeSession.versions.map((v) => (
                          <option
                            key={`cmp-${v.version}-${v.artifact_id}`}
                            value={v.artifact_id}
                          >
                            Comparar: {v.label}
                          </option>
                        ))}
                      </select>
                    )}

                    {/* Viewport */}
                    <div className="inline-flex items-center rounded-full bg-[var(--bg-elevated)] border border-[var(--border-subtle)] p-0.5">
                      <button
                        type="button"
                        onClick={() => setViewport("desktop")}
                        className={`p-1 rounded-full transition-colors ${
                          viewport === "desktop"
                            ? "bg-[var(--accent)] text-white dark:text-[var(--brand-navy)]"
                            : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                        }`}
                        title="Desktop (100%)"
                      >
                        <Monitor className="w-3.5 h-3.5" />
                      </button>
                      <button
                        type="button"
                        onClick={() => setViewport("tablet")}
                        className={`p-1 rounded-full transition-colors ${
                          viewport === "tablet"
                            ? "bg-[var(--accent)] text-white dark:text-[var(--brand-navy)]"
                            : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                        }`}
                        title="Tablet (768px)"
                      >
                        <Tablet className="w-3.5 h-3.5" />
                      </button>
                      <button
                        type="button"
                        onClick={() => setViewport("mobile")}
                        className={`p-1 rounded-full transition-colors ${
                          viewport === "mobile"
                            ? "bg-[var(--accent)] text-white dark:text-[var(--brand-navy)]"
                            : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                        }`}
                        title="Mobile (390px)"
                      >
                        <Smartphone className="w-3.5 h-3.5" />
                      </button>
                    </div>

                    {/* Visualizar / Código */}
                    <div className="inline-flex items-center rounded-full bg-[var(--bg-elevated)] border border-[var(--border-subtle)] p-0.5">
                      <button
                        type="button"
                        disabled={!isPreviewable}
                        onClick={() => setCanvasMode("preview")}
                        className={`inline-flex items-center gap-1 rounded-full px-2.5 py-1 text-[11px] font-medium transition-colors disabled:opacity-40 ${
                          canvasMode === "preview"
                            ? "bg-[var(--accent)] text-white dark:text-[var(--brand-navy)]"
                            : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                        }`}
                      >
                        <Eye className="w-3 h-3" />
                        <span>Visualizar</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setCommentMode(false);
                          setCanvasMode("code");
                        }}
                        className={`inline-flex items-center gap-1 rounded-full px-2.5 py-1 text-[11px] font-medium transition-colors ${
                          canvasMode === "code"
                            ? "bg-[var(--accent)] text-white dark:text-[var(--brand-navy)]"
                            : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                        }`}
                      >
                        <Code2 className="w-3 h-3" />
                        <span>Código</span>
                      </button>
                    </div>

                    {canvasMode === "code" && isCodeEditable && isCodeDirty && (
                      <button
                        type="button"
                        onClick={() => void handleSaveCanvasCode()}
                        disabled={savingCode}
                        className="inline-flex items-center gap-1 rounded-full bg-[var(--accent)] hover:bg-[var(--accent-hover)] text-white dark:text-[var(--brand-navy)] px-2.5 py-1 text-[11px] font-semibold"
                      >
                        {savingCode ? (
                          <Loader2 className="w-3 h-3 animate-spin" />
                        ) : (
                          <Save className="w-3 h-3" />
                        )}
                        <span>Salvar</span>
                      </button>
                    )}
                  </div>

                  {/* Ações Direitas do Canvas */}
                  <div className="flex flex-wrap items-center gap-1.5">
                    {activePreviewArtifactId && canvasMode === "preview" && (
                      <button
                        type="button"
                        onClick={() => {
                          setCommentMode((prev) => !prev);
                          setDraftPin(null);
                        }}
                        className={`inline-flex items-center gap-1 rounded-full border px-2.5 py-1 text-[11px] font-medium transition-colors ${
                          commentMode
                            ? "bg-[var(--accent)] border-[var(--accent)] text-white dark:text-[var(--brand-navy)]"
                            : "bg-[var(--bg-elevated)] border-[var(--border-subtle)] text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                        }`}
                      >
                        <MessageSquarePlus className="w-3 h-3" />
                        <span>
                          {commentMode ? "Clique no Design..." : "Comentar no Design"}
                        </span>
                      </button>
                    )}

                    <a
                      href={getDesignHandoffUrl(activeSession.id)}
                      download
                      className="inline-flex items-center gap-1 rounded-full border border-[var(--border-subtle)] bg-[var(--bg-elevated)] hover:bg-[var(--bg-hover)] px-2.5 py-1 text-[11px] font-medium text-[var(--text-primary)]"
                      title="Exportar pacote Handoff (.zip)"
                    >
                      <Download className="w-3 h-3 text-[var(--accent)]" />
                      <span>Exportar Handoff (.zip)</span>
                    </a>

                    {activePreviewArtifactId && (
                      <a
                        href={getArtifactRawUrl(activePreviewArtifactId)}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="p-1.5 rounded-full text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                        title="Abrir em Nova Guia"
                      >
                        <ExternalLink className="w-3.5 h-3.5" />
                      </a>
                    )}

                    <button
                      type="button"
                      onClick={() => setCanvasReloadKey((k) => k + 1)}
                      className="p-1.5 rounded-full text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                      title="Recarregar Canvas"
                    >
                      <RefreshCw className="w-3.5 h-3.5" />
                    </button>

                    <button
                      type="button"
                      onClick={() => setFullscreen((f) => !f)}
                      className="p-1.5 rounded-full text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                      title={fullscreen ? "Sair da tela inteira (Esc)" : "Tela Inteira"}
                    >
                      {fullscreen ? (
                        <Minimize2 className="w-3.5 h-3.5" />
                      ) : (
                        <Maximize2 className="w-3.5 h-3.5" />
                      )}
                    </button>
                  </div>
                </div>

                {/* Área de Renderização do Canvas */}
                <div className="flex-1 min-h-0 overflow-auto p-4 bg-[var(--bg-surface)]/40 flex flex-col items-center">
                  {!activePreviewArtifactId ? (
                    <div className="flex-1 flex flex-col items-center justify-center text-center max-w-md space-y-3">
                      <div className="w-12 h-12 rounded-2xl bg-[var(--bg-elevated)] border border-[var(--border-subtle)] flex items-center justify-center text-[var(--accent)]">
                        <Palette className="w-6 h-6" />
                      </div>
                      <h3 className="text-sm font-semibold text-[var(--text-primary)]">
                        Canvas pronto para renderizar
                      </h3>
                      <p className="text-xs text-[var(--text-secondary)]">
                        Envie um prompt no painel ao lado ou selecione um artefato da organização para começar a iterar visualmente.
                      </p>
                    </div>
                  ) : canvasMode === "code" ? (
                    <div className="w-full flex-1 min-h-0 rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-code-block)] overflow-hidden flex flex-col">
                      {artifactDetail?.is_binary ? (
                        <div className="flex-1 flex items-center justify-center text-xs text-[var(--text-secondary)]">
                          Arquivo binário. Use Nova Guia ou Exportar Handoff.
                        </div>
                      ) : (
                        <textarea
                          value={editedCode}
                          onChange={(e) => setEditedCode(e.target.value)}
                          readOnly={!isCodeEditable}
                          spellCheck={false}
                          className="flex-1 w-full h-full resize-none bg-transparent p-4 font-mono text-xs leading-relaxed text-[var(--text-primary)] focus:outline-none"
                          aria-label="Editor de código do Canvas"
                        />
                      )}
                    </div>
                  ) : compareMode && compareVersionArtifactId ? (
                    <div className="w-full flex-1 min-h-0 grid grid-cols-1 md:grid-cols-2 gap-3">
                      <div className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-elevated)] overflow-hidden flex flex-col min-h-[360px]">
                        <div className="px-3 py-1.5 border-b border-[var(--border-subtle)] text-[11px] font-medium text-[var(--text-secondary)]">
                          Versão Comparada
                        </div>
                        <div className="flex-1 min-h-0">
                          {(() => {
                            const cmpType =
                              activeSession.artifacts.find(
                                (a) => a.id === compareVersionArtifactId
                              )?.artifact_type ||
                              orgArtifacts.find(
                                (a) => a.id === compareVersionArtifactId
                              )?.artifact_type ||
                              "html";
                            return renderArtifactContent(
                              compareVersionArtifactId,
                              cmpType,
                              "compare"
                            );
                          })()}
                        </div>
                      </div>
                      <div className="rounded-2xl border border-[var(--accent)]/40 bg-[var(--bg-elevated)] overflow-hidden flex flex-col min-h-[360px]">
                        <div className="px-3 py-1.5 border-b border-[var(--border-subtle)] text-[11px] font-semibold text-[var(--accent)]">
                          Versão Selecionada
                        </div>
                        <div className="flex-1 min-h-0">
                          {renderArtifactContent(
                            activePreviewArtifactId,
                            previewType,
                            "main"
                          )}
                        </div>
                      </div>
                    </div>
                  ) : (
                    <div
                      className={`relative flex-1 min-h-[420px] ${viewportClass} mx-auto rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-elevated)] shadow-md overflow-hidden transition-[width] duration-200`}
                    >
                      {renderArtifactContent(
                        activePreviewArtifactId,
                        previewType,
                        "main"
                      )}

                      {/* Pins Numerados Existentes */}
                      {unresolvedComments.map((comment, idx) => (
                        <div
                          key={comment.id}
                          style={{
                            left: `${comment.x_percent}%`,
                            top: `${comment.y_percent}%`,
                          }}
                          title={comment.text}
                          className="absolute -translate-x-1/2 -translate-y-1/2 z-20 w-6 h-6 rounded-full bg-[var(--accent)] text-white dark:text-[var(--brand-navy)] border-2 border-white shadow-md flex items-center justify-center text-[11px] font-bold pointer-events-none"
                        >
                          {idx + 1}
                        </div>
                      ))}

                      {/* Overlay Transparente para Comentar no Design */}
                      {commentMode && (
                        <div
                          onClick={handleCanvasOverlayClick}
                          className="absolute inset-0 z-20 cursor-crosshair bg-[var(--accent)]/5"
                          title="Clique no ponto exato do design para adicionar um comentário"
                        />
                      )}

                      {/* Mini-popover para digitar comentário */}
                      {draftPin && (
                        <div
                          style={{
                            left: `${Math.min(72, Math.max(8, draftPin.x))}%`,
                            top: `${Math.min(78, Math.max(8, draftPin.y))}%`,
                          }}
                          className="absolute z-30 w-64 rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-elevated)] shadow-2xl p-3 space-y-2"
                          onClick={(e) => e.stopPropagation()}
                        >
                          <div className="flex items-center justify-between text-[11px] font-semibold text-[var(--text-primary)]">
                            <span>
                              Novo Pin ({draftPin.x.toFixed(0)}%, {draftPin.y.toFixed(0)}%)
                            </span>
                            <button
                              type="button"
                              onClick={() => {
                                setDraftPin(null);
                                setDraftCommentText("");
                              }}
                              className="text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                            >
                              <X className="w-3.5 h-3.5" />
                            </button>
                          </div>
                          <textarea
                            rows={2}
                            autoFocus
                            value={draftCommentText}
                            onChange={(e) => setDraftCommentText(e.target.value)}
                            onKeyDown={(e) => {
                              if (e.key === "Enter" && !e.shiftKey) {
                                e.preventDefault();
                                void handleCreateComment();
                              }
                            }}
                            placeholder="Descreva o ajuste neste ponto..."
                            className="w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-app)] px-2.5 py-1.5 text-xs text-[var(--text-primary)] focus:outline-none focus:border-[var(--accent)] resize-none"
                          />
                          <div className="flex justify-end gap-1.5">
                            <button
                              type="button"
                              onClick={() => setDraftPin(null)}
                              className="rounded-full border border-[var(--border-subtle)] px-2.5 py-1 text-[11px]"
                            >
                              Cancelar
                            </button>
                            <button
                              type="button"
                              disabled={!draftCommentText.trim() || savingComment}
                              onClick={() => void handleCreateComment()}
                              className="rounded-full bg-[var(--accent)] text-white dark:text-[var(--brand-navy)] px-3 py-1 text-[11px] font-semibold disabled:opacity-50"
                            >
                              {savingComment ? "Salvando..." : "Adicionar Pin"}
                            </button>
                          </div>
                        </div>
                      )}
                    </div>
                  )}
                </div>
              </div>
            </>
          )}
        </div>
      )}

      {/* Modal de Criação / Edição de Design System */}
      <DesignSystemModal
        key={editingDs?.id || (dsModalOpen ? "new-open" : "closed")}
        open={dsModalOpen}
        editingSystem={editingDs}
        orgArtifacts={orgArtifacts}
        onClose={() => {
          setDsModalOpen(false);
          setEditingDs(null);
        }}
        onSaved={async (saved) => {
          await onRefreshOverview();
          if (activeSession && !editingDs) {
            await handlePatchSessionField({ design_system_id: saved.id });
          }
        }}
        onExtractWithClaude={handleExtractTokensWithClaude}
      />

      {/* Modal de Inspeção de Componentes de DS da Organização */}
      <CatalogComponentsModal
        key={inspectingCatalogItem?.id || "catalog-closed"}
        item={inspectingCatalogItem}
        busy={Boolean(creatingFromCatalogId)}
        onClose={() => setInspectingCatalogItem(null)}
        onCreateWithItem={(item) => handleCreateWithCatalogSystem(item)}
      />

      {/* Modal Rápido "Nova criação no Studio" */}
      <QuickCreateStudioModal
        key={quickCreateTile?.category || "quick-create-closed"}
        tile={quickCreateTile}
        orgItems={claudeDesignItems}
        localSystems={designSystems}
        projects={projects}
        creating={creatingSession || Boolean(creatingFromCatalogId)}
        onClose={() => setQuickCreateTile(null)}
        onConfirm={handleQuickCreateConfirm}
      />
    </div>
  );
}
