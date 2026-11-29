"use client";

import { withBasePath } from "@/lib/basePath";

import React, { useEffect, useRef, useState } from "react";
import {
  Blocks,
  Building2,
  Check,
  ChevronsUpDown,
  FileText,
  FolderKanban,
  Globe,
  LogOut,
  Menu,
  MessageSquare,
  Palette,
  Pencil,
  Plug,
  Shapes,
  ShieldAlert,
  ShieldCheck,
  Trash2,
  Users,
  X,
} from "lucide-react";
import { formatRelativeDate } from "@/lib/templates";
import { useTheme } from "./ThemeProvider";
import type {
  AuthStatus,
  ConversationSummary,
  OrganizationDetailOut,
  ProjectSummaryOut,
} from "@/lib/types";

export type ActiveView =
  | "chat"
  | "projects"
  | "artifacts"
  | "design"
  | "studio"
  | "mcp";

function getInitials(name?: string | null): string {
  const clean = (name || "").trim();
  if (!clean) return "UN";
  const parts = clean.split(/\s+/).filter(Boolean);
  if (parts.length >= 2) {
    return `${parts[0][0]}${parts[1][0]}`.toUpperCase();
  }
  return clean.slice(0, 2).toUpperCase();
}

function UserAvatar({
  name,
  avatarColor,
  pictureUrl,
  sizeClass = "w-8 h-8",
}: {
  name?: string | null;
  avatarColor?: string | null;
  pictureUrl?: string | null;
  sizeClass?: string;
}) {
  const [imgFailed, setImgFailed] = useState(false);

  if (pictureUrl && !imgFailed) {
    return (
      /* eslint-disable-next-line @next/next/no-img-element */
      <img
        src={pictureUrl}
        alt={name || "Avatar do usuário"}
        onError={() => setImgFailed(true)}
        className={`${sizeClass} rounded-full object-cover shrink-0 border border-[var(--border-subtle)]`}
      />
    );
  }

  return (
    <div
      className={`${sizeClass} rounded-full flex items-center justify-center text-xs font-semibold text-white shrink-0`}
      style={{
        backgroundColor: avatarColor || "var(--accent)",
      }}
    >
      {getInitials(name)}
    </div>
  );
}

interface SidebarProps {
  collapsed: boolean;
  mobileOpen: boolean;
  activeView: ActiveView;
  conversations: ConversationSummary[];
  activeConversationId: string | null;
  projects: ProjectSummaryOut[];
  selectedProjectId: string | null;
  organization: OrganizationDetailOut | null;
  activeSkillsPluginsCount: number;
  activeMcpCount?: number;
  artifactsCount?: number;
  designSessionsCount?: number;
  documentsCount: number;
  authStatus: AuthStatus | null;
  onToggleCollapse: () => void;
  onCloseMobile: () => void;
  onNewConversation: () => void;
  onSelectConversation: (convId: string) => void;
  onRenameConversation: (convId: string, newTitle: string) => Promise<void>;
  onDeleteConversation: (convId: string) => Promise<void>;
  onChangeView: (view: ActiveView) => void;
  onSelectProject: (projectId: string) => void;
  onOpenDocuments: () => void;
  onOpenSubscription: () => void;
  onOpenOrganization: () => void;
  onLogout?: () => void;
}

export function Sidebar({
  collapsed,
  mobileOpen,
  activeView,
  conversations,
  activeConversationId,
  projects,
  selectedProjectId,
  organization,
  activeSkillsPluginsCount,
  activeMcpCount = 0,
  artifactsCount = 0,
  designSessionsCount = 0,
  documentsCount,
  authStatus,
  onToggleCollapse,
  onCloseMobile,
  onNewConversation,
  onSelectConversation,
  onRenameConversation,
  onDeleteConversation,
  onChangeView,
  onSelectProject,
  onOpenDocuments,
  onOpenSubscription,
  onOpenOrganization,
  onLogout,
}: SidebarProps) {
  const { theme } = useTheme();
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editingTitle, setEditingTitle] = useState("");
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [profileMenuOpen, setProfileMenuOpen] = useState(false);
  const profileMenuRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!profileMenuOpen) return;
    const handlePointerDown = (e: MouseEvent) => {
      if (
        profileMenuRef.current &&
        !profileMenuRef.current.contains(e.target as Node)
      ) {
        setProfileMenuOpen(false);
      }
    };
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setProfileMenuOpen(false);
      }
    };
    document.addEventListener("mousedown", handlePointerDown);
    document.addEventListener("keydown", handleKeyDown);
    return () => {
      document.removeEventListener("mousedown", handlePointerDown);
      document.removeEventListener("keydown", handleKeyDown);
    };
  }, [profileMenuOpen]);

  const startRename = (conv: ConversationSummary) => {
    setEditingId(conv.id);
    setEditingTitle(conv.title);
    setConfirmDeleteId(null);
  };

  const commitRename = async () => {
    if (!editingId) return;
    const trimmed = editingTitle.trim();
    const targetId = editingId;
    setEditingId(null);
    if (!trimmed) return;
    setBusyId(targetId);
    try {
      await onRenameConversation(targetId, trimmed);
    } finally {
      setBusyId(null);
    }
  };

  const handleDelete = async (convId: string) => {
    setBusyId(convId);
    try {
      await onDeleteConversation(convId);
      setConfirmDeleteId(null);
    } finally {
      setBusyId(null);
    }
  };

  const isLoggedIn = Boolean(authStatus?.logged_in);

  const sidebarContent = (isMobile: boolean) => (
    <div className="flex flex-col h-full bg-[var(--bg-surface)] text-[var(--text-primary)] select-none">
      {/* Top Bar */}
      <div className="flex items-center justify-between px-3 pt-3.5 pb-2">
        <button
          type="button"
          onClick={isMobile ? onCloseMobile : onToggleCollapse}
          className="p-2.5 rounded-full text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] transition-colors"
          title={collapsed ? "Expandir barra lateral" : "Recolher barra lateral"}
          aria-label="Alternar barra lateral"
        >
          <Menu className="w-5 h-5" />
        </button>

        {(!collapsed || isMobile) && (
          <div className="flex items-center gap-1.5 pr-2">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img
              src={theme === "dark" ? withBasePath("/brand/logo-unooria-dark.png") : withBasePath("/brand/logo-unooria.png")}
              className="h-[18px] w-auto shrink-0"
              alt="Unooria"
            />
            <span className="font-[family-name:var(--font-display)] text-sm font-bold tracking-tight text-[var(--accent)]">
              GPT
            </span>
          </div>
        )}
      </div>

      {/* Navegação Principal */}
      <div className="px-2.5 pt-2 pb-1 space-y-1">
        <button
          type="button"
          onClick={() => {
            onNewConversation();
            onChangeView("chat");
            if (isMobile) onCloseMobile();
          }}
          className={`w-full flex items-center gap-3 rounded-full px-3 py-2 text-sm font-medium transition-colors ${
            activeView === "chat" && !activeConversationId
              ? "bg-[var(--bg-active-nav)] text-[var(--text-primary)]"
              : "text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
          } ${collapsed && !isMobile ? "justify-center px-0" : ""}`}
          title="Nova conversa"
        >
          <MessageSquare className="w-4 h-4 shrink-0" />
          {(!collapsed || isMobile) && <span className="flex-1 text-left">Conversa</span>}
        </button>

        <button
          type="button"
          onClick={() => {
            onChangeView("projects");
            if (isMobile) onCloseMobile();
          }}
          className={`w-full flex items-center gap-3 rounded-full px-3 py-2 text-sm font-medium transition-colors ${
            activeView === "projects"
              ? "bg-[var(--bg-active-nav)] text-[var(--text-primary)]"
              : "text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
          } ${collapsed && !isMobile ? "justify-center px-0" : ""}`}
          title="Projetos"
        >
          <FolderKanban className="w-4 h-4 shrink-0" />
          {(!collapsed || isMobile) && (
            <>
              <span className="flex-1 text-left">Projetos</span>
              {projects.length > 0 && (
                <span className="px-2 py-0.5 rounded-full text-[11px] font-semibold bg-[var(--accent-soft)] text-[var(--accent)]">
                  {projects.length}
                </span>
              )}
            </>
          )}
        </button>

        <button
          type="button"
          onClick={() => {
            onChangeView("artifacts");
            if (isMobile) onCloseMobile();
          }}
          className={`w-full flex items-center gap-3 rounded-full px-3 py-2 text-sm font-medium transition-colors ${
            activeView === "artifacts"
              ? "bg-[var(--bg-active-nav)] text-[var(--text-primary)]"
              : "text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
          } ${collapsed && !isMobile ? "justify-center px-0" : ""}`}
          title="Artefatos"
        >
          <Shapes className="w-4 h-4 shrink-0" />
          {(!collapsed || isMobile) && (
            <>
              <span className="flex-1 text-left">Artefatos</span>
              {artifactsCount > 0 && (
                <span className="px-2 py-0.5 rounded-full text-[11px] font-semibold bg-[var(--accent-soft)] text-[var(--accent)]">
                  {artifactsCount}
                </span>
              )}
            </>
          )}
        </button>

        <button
          type="button"
          onClick={() => {
            onChangeView("design");
            if (isMobile) onCloseMobile();
          }}
          className={`w-full flex items-center gap-3 rounded-full px-3 py-2 text-sm font-medium transition-colors ${
            activeView === "design"
              ? "bg-[var(--bg-active-nav)] text-[var(--text-primary)]"
              : "text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
          } ${collapsed && !isMobile ? "justify-center px-0" : ""}`}
          title="Design"
        >
          <Palette className="w-4 h-4 shrink-0" />
          {(!collapsed || isMobile) && (
            <>
              <span className="flex-1 text-left">Design</span>
              {designSessionsCount > 0 && (
                <span className="px-2 py-0.5 rounded-full text-[11px] font-semibold bg-[var(--accent-soft)] text-[var(--accent)]">
                  {designSessionsCount}
                </span>
              )}
            </>
          )}
        </button>

        <button
          type="button"
          onClick={() => {
            onChangeView("studio");
            if (isMobile) onCloseMobile();
          }}
          className={`w-full flex items-center gap-3 rounded-full px-3 py-2 text-sm font-medium transition-colors ${
            activeView === "studio"
              ? "bg-[var(--bg-active-nav)] text-[var(--text-primary)]"
              : "text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
          } ${collapsed && !isMobile ? "justify-center px-0" : ""}`}
          title="Skills & Plugins"
        >
          <Blocks className="w-4 h-4 shrink-0" />
          {(!collapsed || isMobile) && (
            <>
              <span className="flex-1 text-left">Skills & Plugins</span>
              <span className="px-2 py-0.5 rounded-full text-[11px] font-semibold bg-[var(--accent-soft)] text-[var(--accent)]">
                {activeSkillsPluginsCount}
              </span>
            </>
          )}
        </button>

        <button
          type="button"
          onClick={() => {
            onChangeView("mcp");
            if (isMobile) onCloseMobile();
          }}
          className={`w-full flex items-center gap-3 rounded-full px-3 py-2 text-sm font-medium transition-colors ${
            activeView === "mcp"
              ? "bg-[var(--bg-active-nav)] text-[var(--text-primary)]"
              : "text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
          } ${collapsed && !isMobile ? "justify-center px-0" : ""}`}
          title="Servidores MCP"
        >
          <Plug className="w-4 h-4 shrink-0" />
          {(!collapsed || isMobile) && (
            <>
              <span className="flex-1 text-left">Servidores MCP</span>
              <span className="px-2 py-0.5 rounded-full text-[11px] font-semibold bg-[var(--accent-soft)] text-[var(--accent)]">
                {activeMcpCount}
              </span>
            </>
          )}
        </button>

        <button
          type="button"
          onClick={() => {
            onOpenDocuments();
            if (isMobile) onCloseMobile();
          }}
          className={`w-full flex items-center gap-3 rounded-full px-3 py-2 text-sm font-medium text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] transition-colors ${
            collapsed && !isMobile ? "justify-center px-0" : ""
          }`}
          title="Documentos"
        >
          <FileText className="w-4 h-4 shrink-0" />
          {(!collapsed || isMobile) && (
            <>
              <span className="flex-1 text-left">Documentos</span>
              {documentsCount > 0 && (
                <span className="px-2 py-0.5 rounded-full text-[11px] font-medium bg-[var(--bg-elevated)] border border-[var(--border-subtle)] text-[var(--text-secondary)]">
                  {documentsCount}
                </span>
              )}
            </>
          )}
        </button>
      </div>

      {/* Mini lista de Projetos + Conversas Recentes */}
      {(!collapsed || isMobile) && (
        <div className="flex-1 min-h-0 flex flex-col mt-3 overflow-hidden">
          {projects.length > 0 && (
            <div className="mb-2 shrink-0">
              <div className="px-4 py-1 text-[11px] font-semibold uppercase tracking-wider text-[var(--text-secondary)]">
                Projetos
              </div>
              <div className="px-2 space-y-0.5 max-h-36 overflow-y-auto">
                {projects.slice(0, 6).map((proj) => {
                  const isProjActive =
                    activeView === "projects" && selectedProjectId === proj.id;
                  const isShared =
                    proj.shares.length > 0 ||
                    proj.visibility === "organization";
                  return (
                    <button
                      key={proj.id}
                      type="button"
                      onClick={() => {
                        onSelectProject(proj.id);
                        if (isMobile) onCloseMobile();
                      }}
                      className={`w-full flex items-center gap-2 rounded-full px-3 py-1.5 text-xs transition-colors ${
                        isProjActive
                          ? "bg-[var(--bg-active-nav)] text-[var(--text-primary)] font-medium"
                          : "text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                      }`}
                    >
                      <span
                        className="w-2 h-2 rounded-full shrink-0"
                        style={{
                          backgroundColor: proj.color || "var(--accent)",
                        }}
                      />
                      <span className="flex-1 truncate text-left">
                        {proj.name}
                      </span>
                      {proj.visibility === "organization" ? (
                        <Globe
                          className="w-3 h-3 text-[var(--accent)] shrink-0"
                          aria-label="Visível na organização"
                        />
                      ) : isShared ? (
                        <Users
                          className="w-3 h-3 text-[var(--accent)] shrink-0"
                          aria-label="Projeto compartilhado"
                        />
                      ) : null}
                    </button>
                  );
                })}
              </div>
            </div>
          )}

          <div className="px-4 py-1.5 text-[11px] font-semibold uppercase tracking-wider text-[var(--text-secondary)]">
            Recentes
          </div>
          <div className="flex-1 overflow-y-auto px-2 pb-2 space-y-0.5">
            {conversations.length === 0 ? (
              <div className="px-3 py-4 text-xs text-[var(--text-secondary)]/80">
                Suas conversas aparecerão aqui.
              </div>
            ) : (
              conversations.map((conv) => {
                const isActive =
                  activeView === "chat" && activeConversationId === conv.id;
                const isEditing = editingId === conv.id;
                const isConfirmingDelete = confirmDeleteId === conv.id;

                return (
                  <div
                    key={conv.id}
                    className={`group relative flex items-center gap-1.5 rounded-full px-3 py-2 text-sm transition-colors ${
                      isActive
                        ? "bg-[var(--bg-active-nav)] text-[var(--text-primary)] font-medium"
                        : "text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                    } ${busyId === conv.id ? "opacity-50 pointer-events-none" : ""}`}
                  >
                    {isEditing ? (
                      <div className="flex items-center gap-1 w-full">
                        <input
                          type="text"
                          value={editingTitle}
                          autoFocus
                          onChange={(e) => setEditingTitle(e.target.value)}
                          onKeyDown={(e) => {
                            if (e.key === "Enter") commitRename();
                            if (e.key === "Escape") setEditingId(null);
                          }}
                          className="flex-1 min-w-0 bg-[var(--bg-elevated)] border border-[var(--accent)] rounded-lg px-2 py-0.5 text-xs text-[var(--text-primary)] focus:outline-none"
                        />
                        <button
                          type="button"
                          onClick={commitRename}
                          className="p-1 rounded-full hover:bg-[var(--bg-elevated)] text-[var(--success)]"
                          title="Salvar título"
                        >
                          <Check className="w-3.5 h-3.5" />
                        </button>
                        <button
                          type="button"
                          onClick={() => setEditingId(null)}
                          className="p-1 rounded-full hover:bg-[var(--bg-elevated)] text-[var(--text-secondary)]"
                          title="Cancelar"
                        >
                          <X className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    ) : isConfirmingDelete ? (
                      <div className="flex items-center justify-between gap-2 w-full text-xs">
                        <span className="truncate text-[var(--danger)] font-medium">
                          Excluir conversa?
                        </span>
                        <div className="flex items-center gap-1 shrink-0">
                          <button
                            type="button"
                            onClick={() => handleDelete(conv.id)}
                            className="px-2 py-0.5 rounded-full bg-[var(--danger)] text-white text-[11px] font-medium"
                          >
                            Sim
                          </button>
                          <button
                            type="button"
                            onClick={() => setConfirmDeleteId(null)}
                            className="px-2 py-0.5 rounded-full bg-[var(--bg-elevated)] border border-[var(--border-subtle)] text-[11px]"
                          >
                            Não
                          </button>
                        </div>
                      </div>
                    ) : (
                      <>
                        <button
                          type="button"
                          onClick={() => {
                            onSelectConversation(conv.id);
                            if (isMobile) onCloseMobile();
                          }}
                          className="flex-1 min-w-0 text-left flex items-center justify-between gap-2"
                        >
                          <span className="truncate text-[13px]">
                            {conv.title || "Conversa sem título"}
                          </span>
                          <span className="text-[10px] opacity-60 shrink-0 group-hover:hidden">
                            {formatRelativeDate(conv.updated_at)}
                          </span>
                        </button>

                        <div className="hidden group-hover:flex items-center gap-0.5 shrink-0">
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              startRename(conv);
                            }}
                            className="p-1 rounded-full hover:bg-[var(--bg-elevated)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                            title="Renomear conversa"
                          >
                            <Pencil className="w-3 h-3" />
                          </button>
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              setConfirmDeleteId(conv.id);
                            }}
                            className="p-1 rounded-full hover:bg-[var(--danger-soft)] text-[var(--text-secondary)] hover:text-[var(--danger)]"
                            title="Excluir conversa"
                          >
                            <Trash2 className="w-3 h-3" />
                          </button>
                        </div>
                      </>
                    )}
                  </div>
                );
              })
            )}
          </div>
        </div>
      )}

      {collapsed && !isMobile && <div className="flex-1" />}

      {/* Rodapé: Menu único do usuário (Organização + Assinatura Claude) */}
      <div
        ref={profileMenuRef}
        className="relative p-2.5 border-t border-[var(--border-subtle)]"
      >
        {profileMenuOpen && (
          <div
            role="menu"
            aria-label="Menu do usuário"
            className={`absolute bottom-full mb-2 z-50 rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-elevated)] shadow-xl overflow-hidden ${
              collapsed && !isMobile ? "left-2.5 w-64" : "left-2.5 right-2.5"
            }`}
          >
            {/* Cabeçalho do Menu */}
            <div className="px-3.5 py-3 border-b border-[var(--border-subtle)] bg-[var(--bg-surface)]/70 space-y-2">
              <div className="flex items-center gap-2.5 min-w-0">
                <UserAvatar
                  key={organization?.current_user?.picture_url || "popover-initials"}
                  name={organization?.current_user?.name}
                  avatarColor={organization?.current_user?.avatar_color}
                  pictureUrl={organization?.current_user?.picture_url}
                  sizeClass="w-8 h-8"
                />
                <div className="min-w-0 flex-1">
                  <div className="text-xs font-semibold text-[var(--text-primary)] truncate">
                    {organization?.current_user?.name || "Perfil padrão"}
                  </div>
                  <div className="text-[11px] text-[var(--text-secondary)] truncate">
                    {authStatus?.email ||
                      organization?.current_user?.email ||
                      "Sem email conectado"}
                  </div>
                </div>
              </div>
              <div className="flex items-center gap-1.5 pt-0.5 text-[11px] font-medium text-[var(--text-secondary)]">
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img
                  src={theme === "dark" ? withBasePath("/brand/symbol-unooria-dark.png") : withBasePath("/brand/symbol-unooria.png")}
                  className="h-3 w-auto shrink-0"
                  alt=""
                />
                <span className="truncate">
                  {organization?.id ? organization.name : "Sem organização"}
                </span>
              </div>
            </div>

            {/* Ações */}
            <div className="p-1.5 space-y-0.5">
              <button
                type="button"
                role="menuitem"
                onClick={() => {
                  setProfileMenuOpen(false);
                  onOpenOrganization();
                  if (isMobile) onCloseMobile();
                }}
                className="w-full flex items-center gap-2.5 rounded-xl px-2.5 py-2 text-left text-xs font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)] transition-colors"
              >
                <Building2 className="w-4 h-4 text-[var(--accent)] shrink-0" />
                <span className="flex-1 truncate">Organização e membros</span>
              </button>

              <button
                type="button"
                role="menuitem"
                onClick={() => {
                  setProfileMenuOpen(false);
                  onOpenSubscription();
                  if (isMobile) onCloseMobile();
                }}
                className="w-full flex items-center gap-2.5 rounded-xl px-2.5 py-2 text-left hover:bg-[var(--bg-hover)] transition-colors"
              >
                {isLoggedIn ? (
                  <ShieldCheck className="w-4 h-4 text-[var(--success)] shrink-0" />
                ) : (
                  <ShieldAlert className="w-4 h-4 text-[var(--warning)] shrink-0" />
                )}
                <div className="min-w-0 flex-1">
                  <div className="text-xs font-medium text-[var(--text-primary)] truncate">
                    Assinatura Claude
                  </div>
                  <div className="text-[11px] text-[var(--text-secondary)] truncate">
                    {isLoggedIn ? "Conectada" : "Conectar"}
                  </div>
                </div>
              </button>

              {onLogout && (
                <>
                  <div className="my-1 border-t border-[var(--border-subtle)]" />
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      setProfileMenuOpen(false);
                      if (isMobile) onCloseMobile();
                      onLogout();
                    }}
                    className="w-full flex items-center gap-2.5 rounded-xl px-2.5 py-2 text-left text-xs font-medium text-[var(--danger)] hover:bg-[var(--danger-soft)] transition-colors"
                  >
                    <LogOut className="w-4 h-4 shrink-0" />
                    <span className="flex-1 truncate">Sair da conta</span>
                  </button>
                </>
              )}
            </div>
          </div>
        )}

        <button
          type="button"
          onClick={() => setProfileMenuOpen((prev) => !prev)}
          aria-expanded={profileMenuOpen}
          aria-haspopup="menu"
          className={`w-full flex items-center gap-2.5 rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-elevated)] hover:border-[var(--accent)]/50 transition-colors ${
            collapsed && !isMobile ? "justify-center p-2" : "px-3 py-2"
          }`}
          title={
            organization?.current_user?.name || "Perfil e configurações"
          }
        >
          <UserAvatar
            key={organization?.current_user?.picture_url || "footer-initials"}
            name={organization?.current_user?.name}
            avatarColor={organization?.current_user?.avatar_color}
            pictureUrl={organization?.current_user?.picture_url}
            sizeClass="w-8 h-8"
          />
          {(!collapsed || isMobile) && (
            <>
              <div className="min-w-0 flex-1 text-left">
                <div className="text-xs font-semibold text-[var(--text-primary)] truncate">
                  {organization?.current_user?.name || "Perfil padrão"}
                </div>
                <div className="text-[11px] text-[var(--text-secondary)] truncate">
                  {authStatus?.email ||
                    organization?.current_user?.email ||
                    "Conectar conta"}
                </div>
              </div>
              <ChevronsUpDown className="w-3.5 h-3.5 text-[var(--text-secondary)] shrink-0" />
            </>
          )}
        </button>
      </div>
    </div>
  );

  return (
    <>
      {/* Desktop Sidebar */}
      <aside
        className={`hidden md:block h-full shrink-0 border-r border-[var(--border-subtle)] transition-[width] duration-200 ease-out ${
          collapsed ? "w-[68px]" : "w-[272px]"
        }`}
      >
        {sidebarContent(false)}
      </aside>

      {/* Mobile Drawer */}
      {mobileOpen && (
        <div
          className="fixed inset-0 z-40 md:hidden flex bg-black/45 backdrop-blur-[1px]"
          onClick={onCloseMobile}
        >
          <aside
            className="w-[280px] max-w-[85vw] h-full border-r border-[var(--border-subtle)] shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            {sidebarContent(true)}
          </aside>
        </div>
      )}
    </>
  );
}
