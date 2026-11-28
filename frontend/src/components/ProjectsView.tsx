"use client";

import React, { useMemo, useRef, useState } from "react";
import {
  ArrowLeft,
  ExternalLink,
  FileCode2,
  FileText,
  FolderKanban,
  Globe,
  Link2,
  Loader2,
  Lock,
  Maximize2,
  MessageSquare,
  MessageSquarePlus,
  PanelRightOpen,
  Plus,
  Save,
  Share2,
  Sparkles,
  Trash2,
  Upload,
  Users,
  X,
} from "lucide-react";
import {
  createProject,
  deleteDocument,
  deleteProject,
  getArtifactRawUrl,
  updateConversation,
  updateProject,
  uploadDocuments,
} from "@/lib/api";
import {
  ACCEPTED_DOCUMENT_ACCEPT,
  formatBytes,
  formatRelativeDate,
} from "@/lib/templates";
import type {
  ArtifactOut,
  ConversationSummary,
  OrganizationDetailOut,
  ProjectDetailOut,
  ProjectSummaryOut,
} from "@/lib/types";

interface ProjectsViewProps {
  projects: ProjectSummaryOut[];
  selectedProject: ProjectDetailOut | null;
  loadingProject: boolean;
  organization: OrganizationDetailOut | null;
  allConversations: ConversationSummary[];
  onSelectProject: (projectId: string | null) => void;
  onRefreshProjects: () => Promise<void>;
  onProjectUpdated: (updated: ProjectDetailOut) => void;
  onOpenShareModal: (project: ProjectDetailOut) => void;
  onStartChatInProject: (project: ProjectSummaryOut) => void;
  onOpenConversation: (convId: string) => void;
  onOpenArtifact: (artifact: ArtifactOut, fullscreen?: boolean) => void;
  onPreviewDocument: (docId: string) => void;
  onBackToChat: () => void;
}

const PROJECT_COLORS = [
  "#3D4FA8",
  "#0F9D58",
  "#8b85ac",
  "#E37400",
  "#D93025",
  "#7fa5e2",
];

type FilterTab = "all" | "mine" | "shared";
type DetailTab = "conversations" | "documents" | "artifacts";

function roleLabel(role: "owner" | "editor" | "viewer") {
  if (role === "owner") return "Proprietário";
  if (role === "editor") return "Editor";
  return "Visualizador";
}

export function ProjectsView({
  projects,
  selectedProject,
  loadingProject,
  organization,
  allConversations,
  onSelectProject,
  onRefreshProjects,
  onProjectUpdated,
  onOpenShareModal,
  onStartChatInProject,
  onOpenConversation,
  onOpenArtifact,
  onPreviewDocument,
  onBackToChat,
}: ProjectsViewProps) {
  const [filter, setFilter] = useState<FilterTab>("all");
  const [detailTab, setDetailTab] = useState<DetailTab>("conversations");
  const [createOpen, setCreateOpen] = useState(false);

  const [newName, setNewName] = useState("");
  const [newDesc, setNewDesc] = useState("");
  const [newColor, setNewColor] = useState(PROJECT_COLORS[0]);
  const [newInstructions, setNewInstructions] = useState("");
  const [newVisibility, setNewVisibility] = useState<"private" | "organization">(
    "private"
  );
  const [creating, setCreating] = useState(false);

  const [editingInstructions, setEditingInstructions] = useState(false);
  const [instructionsDraft, setInstructionsDraft] = useState("");
  const [savingInstructions, setSavingInstructions] = useState(false);

  const [uploadingDocs, setUploadingDocs] = useState(false);
  const [deletingDocId, setDeletingDocId] = useState<string | null>(null);
  const [linkingConvId, setLinkingConvId] = useState("");
  const [linkingBusy, setLinkingBusy] = useState(false);
  const [confirmDeleteProject, setConfirmDeleteProject] = useState(false);
  const [deletingProject, setDeletingProject] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const currentUserId = organization?.current_user?.id;

  const filteredProjects = useMemo(() => {
    if (filter === "mine") {
      return projects.filter(
        (p) =>
          p.current_user_role === "owner" ||
          (currentUserId ? p.owner_id === currentUserId : false)
      );
    }
    if (filter === "shared") {
      return projects.filter(
        (p) =>
          p.current_user_role !== "owner" ||
          p.shares.length > 0 ||
          p.visibility === "organization"
      );
    }
    return projects;
  }, [projects, filter, currentUserId]);

  const unlinkedConversations = useMemo(() => {
    if (!selectedProject) return [];
    const linkedIds = new Set(selectedProject.conversations.map((c) => c.id));
    return allConversations.filter(
      (c) => !linkedIds.has(c.id) && c.project_id !== selectedProject.id
    );
  }, [allConversations, selectedProject]);

  const handleCreateProject = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newName.trim()) return;
    setCreating(true);
    setErrorMsg(null);
    try {
      const created = await createProject({
        name: newName.trim(),
        description: newDesc.trim(),
        color: newColor,
        instructions: newInstructions.trim(),
        visibility: newVisibility,
      });
      setCreateOpen(false);
      setNewName("");
      setNewDesc("");
      setNewInstructions("");
      setNewVisibility("private");
      await onRefreshProjects();
      onSelectProject(created.id);
    } catch (err) {
      setErrorMsg(
        err instanceof Error ? err.message : "Erro ao criar projeto."
      );
    } finally {
      setCreating(false);
    }
  };

  const handleSaveInstructions = async () => {
    if (!selectedProject) return;
    setSavingInstructions(true);
    setErrorMsg(null);
    try {
      const updated = await updateProject(selectedProject.id, {
        instructions: instructionsDraft,
      });
      onProjectUpdated(updated);
      setEditingInstructions(false);
    } catch (err) {
      setErrorMsg(
        err instanceof Error
          ? err.message
          : "Erro ao salvar instruções do projeto."
      );
    } finally {
      setSavingInstructions(false);
    }
  };

  const handleUploadProjectDocs = async (files: FileList | File[]) => {
    if (!selectedProject) return;
    const list = Array.from(files);
    if (list.length === 0) return;
    setUploadingDocs(true);
    setErrorMsg(null);
    try {
      await uploadDocuments(list, null, selectedProject.id);
      onSelectProject(selectedProject.id);
      await onRefreshProjects();
    } catch (err) {
      setErrorMsg(
        err instanceof Error
          ? err.message
          : "Erro ao enviar documentos para o projeto."
      );
    } finally {
      setUploadingDocs(false);
    }
  };

  const handleDeleteProjectDoc = async (docId: string) => {
    if (!selectedProject) return;
    setDeletingDocId(docId);
    setErrorMsg(null);
    try {
      await deleteDocument(docId);
      onSelectProject(selectedProject.id);
      await onRefreshProjects();
    } catch (err) {
      setErrorMsg(
        err instanceof Error
          ? err.message
          : "Não foi possível excluir o documento."
      );
    } finally {
      setDeletingDocId(null);
    }
  };

  const handleLinkConversation = async () => {
    if (!selectedProject || !linkingConvId) return;
    setLinkingBusy(true);
    setErrorMsg(null);
    try {
      await updateConversation(linkingConvId, {
        project_id: selectedProject.id,
      });
      setLinkingConvId("");
      onSelectProject(selectedProject.id);
      await onRefreshProjects();
    } catch (err) {
      setErrorMsg(
        err instanceof Error
          ? err.message
          : "Não foi possível vincular a conversa."
      );
    } finally {
      setLinkingBusy(false);
    }
  };

  const handleDeleteProject = async () => {
    if (!selectedProject) return;
    setDeletingProject(true);
    setErrorMsg(null);
    try {
      await deleteProject(selectedProject.id);
      setConfirmDeleteProject(false);
      onSelectProject(null);
      await onRefreshProjects();
    } catch (err) {
      setErrorMsg(
        err instanceof Error ? err.message : "Erro ao excluir projeto."
      );
    } finally {
      setDeletingProject(false);
    }
  };

  // Visão de detalhe do projeto selecionado
  if (selectedProject || loadingProject) {
    if (loadingProject && !selectedProject) {
      return (
        <div className="flex-1 flex items-center justify-center gap-2 text-sm text-[var(--text-secondary)]">
          <Loader2 className="w-5 h-5 animate-spin text-[var(--accent)]" />
          <span>Carregando projeto...</span>
        </div>
      );
    }

    if (selectedProject) {
      const canEdit =
        selectedProject.current_user_role === "owner" ||
        selectedProject.current_user_role === "editor";
      const isOwner = selectedProject.current_user_role === "owner";

      return (
        <div className="flex-1 min-h-0 overflow-y-auto px-4 sm:px-8 py-6">
          <div className="max-w-5xl mx-auto space-y-6">
            {/* Barra superior */}
            <div className="flex flex-wrap items-center justify-between gap-3">
              <button
                type="button"
                onClick={() => {
                  setConfirmDeleteProject(false);
                  setEditingInstructions(false);
                  onSelectProject(null);
                }}
                className="inline-flex items-center gap-1.5 rounded-full border border-[var(--border-subtle)] bg-[var(--bg-surface)] hover:bg-[var(--bg-hover)] px-3.5 py-1.5 text-xs font-medium text-[var(--text-primary)]"
              >
                <ArrowLeft className="w-3.5 h-3.5" />
                <span>Todos os Projetos</span>
              </button>

              <div className="flex items-center gap-2 flex-wrap">
                <button
                  type="button"
                  onClick={() => onOpenShareModal(selectedProject)}
                  className="inline-flex items-center gap-1.5 rounded-full border border-[var(--border-subtle)] bg-[var(--bg-surface)] hover:bg-[var(--bg-hover)] px-3.5 py-1.5 text-xs font-medium text-[var(--text-primary)]"
                >
                  <Share2 className="w-3.5 h-3.5 text-[var(--accent)]" />
                  <span>Compartilhar</span>
                </button>

                {canEdit && (
                  <button
                    type="button"
                    onClick={() => onStartChatInProject(selectedProject)}
                    className="inline-flex items-center gap-1.5 rounded-full bg-[var(--accent)] hover:bg-[var(--accent-hover)] text-white dark:text-[var(--brand-navy)] px-4 py-1.5 text-xs font-medium transition-colors"
                  >
                    <MessageSquarePlus className="w-3.5 h-3.5" />
                    <span>Nova conversa no projeto</span>
                  </button>
                )}

                {isOwner &&
                  (confirmDeleteProject ? (
                    <div className="inline-flex items-center gap-1.5 rounded-full bg-[var(--danger-soft)] px-3 py-1">
                      <span className="text-[11px] font-medium text-[var(--danger)]">
                        Confirmar exclusão?
                      </span>
                      <button
                        type="button"
                        onClick={handleDeleteProject}
                        disabled={deletingProject}
                        className="px-2 py-0.5 rounded-full bg-[var(--danger)] text-white text-[11px] font-medium"
                      >
                        {deletingProject ? "..." : "Excluir"}
                      </button>
                      <button
                        type="button"
                        onClick={() => setConfirmDeleteProject(false)}
                        className="px-2 py-0.5 rounded-full bg-[var(--bg-elevated)] text-[11px]"
                      >
                        Cancelar
                      </button>
                    </div>
                  ) : (
                    <button
                      type="button"
                      onClick={() => setConfirmDeleteProject(true)}
                      className="p-2 rounded-full text-[var(--text-secondary)] hover:bg-[var(--danger-soft)] hover:text-[var(--danger)] transition-colors"
                      title="Excluir projeto"
                    >
                      <Trash2 className="w-4 h-4" />
                    </button>
                  ))}
              </div>
            </div>

            {errorMsg && (
              <div className="rounded-2xl bg-[var(--danger-soft)] text-[var(--danger)] px-4 py-2.5 text-xs font-medium flex items-center justify-between">
                <span>{errorMsg}</span>
                <button
                  type="button"
                  onClick={() => setErrorMsg(null)}
                  className="underline"
                >
                  Fechar
                </button>
              </div>
            )}

            {/* Cabeçalho do Projeto */}
            <div className="rounded-3xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-6 space-y-4">
              <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-4">
                <div className="flex items-start gap-4 min-w-0">
                  <div
                    className="w-12 h-12 rounded-2xl flex items-center justify-center text-white shrink-0 shadow-sm"
                    style={{
                      backgroundColor: selectedProject.color || "var(--accent)",
                    }}
                  >
                    <FolderKanban className="w-6 h-6" />
                  </div>
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <h1 className="font-[family-name:var(--font-display)] text-xl font-semibold text-[var(--text-primary)]">
                        {selectedProject.name}
                      </h1>
                      <span className="inline-flex items-center gap-1 rounded-full bg-[var(--bg-elevated)] border border-[var(--border-subtle)] px-2.5 py-0.5 text-[11px] font-medium text-[var(--text-secondary)]">
                        {selectedProject.visibility === "organization" ? (
                          <>
                            <Globe className="w-3 h-3 text-[var(--accent)]" />
                            <span>Organização</span>
                          </>
                        ) : (
                          <>
                            <Lock className="w-3 h-3" />
                            <span>Privado</span>
                          </>
                        )}
                      </span>
                      <span className="rounded-full bg-[var(--accent-soft)] text-[var(--accent)] px-2.5 py-0.5 text-[11px] font-semibold">
                        {roleLabel(selectedProject.current_user_role)}
                      </span>
                    </div>
                    {selectedProject.description && (
                      <p className="mt-1.5 text-sm text-[var(--text-secondary)]">
                        {selectedProject.description}
                      </p>
                    )}
                  </div>
                </div>

                {/* Avatares dos membros */}
                <div className="flex items-center gap-2 shrink-0">
                  <div className="flex -space-x-2">
                    <div
                      className="w-7 h-7 rounded-full border-2 border-[var(--bg-surface)] flex items-center justify-center text-[10px] font-semibold text-white"
                      style={{
                        backgroundColor:
                          selectedProject.owner.avatar_color || "var(--accent)",
                      }}
                      title={`${selectedProject.owner.name} (Proprietário)`}
                    >
                      {selectedProject.owner.name.slice(0, 2).toUpperCase()}
                    </div>
                    {selectedProject.shares.slice(0, 4).map((s) => (
                      <div
                        key={s.user_id}
                        className="w-7 h-7 rounded-full border-2 border-[var(--bg-surface)] flex items-center justify-center text-[10px] font-semibold text-white"
                        style={{
                          backgroundColor:
                            s.user.avatar_color || "var(--accent)",
                        }}
                        title={`${s.user.name} (${
                          s.role === "editor" ? "Editor" : "Visualizador"
                        })`}
                      >
                        {s.user.name.slice(0, 2).toUpperCase()}
                      </div>
                    ))}
                  </div>
                  {selectedProject.shares.length > 4 && (
                    <span className="text-[11px] text-[var(--text-secondary)]">
                      +{selectedProject.shares.length - 4}
                    </span>
                  )}
                </div>
              </div>

              {/* Instruções Personalizadas */}
              <div className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-elevated)] p-4 space-y-2">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2 text-xs font-semibold text-[var(--text-primary)]">
                    <Sparkles className="w-3.5 h-3.5 text-[var(--accent)]" />
                    <span>Instruções Personalizadas do Projeto</span>
                  </div>
                  {canEdit && !editingInstructions && (
                    <button
                      type="button"
                      onClick={() => {
                        setInstructionsDraft(
                          selectedProject.instructions || ""
                        );
                        setEditingInstructions(true);
                      }}
                      className="text-xs font-medium text-[var(--accent)] hover:underline"
                    >
                      Editar instruções
                    </button>
                  )}
                </div>

                {editingInstructions ? (
                  <div className="space-y-2.5">
                    <textarea
                      rows={4}
                      value={instructionsDraft}
                      onChange={(e) => setInstructionsDraft(e.target.value)}
                      placeholder="Defina diretrizes, tom de voz, formato de resposta ou contexto permanente para todas as conversas deste projeto..."
                      className="w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-3 text-xs text-[var(--text-primary)] focus:outline-none focus:border-[var(--accent)]"
                    />
                    <div className="flex justify-end gap-2">
                      <button
                        type="button"
                        onClick={() => setEditingInstructions(false)}
                        className="rounded-full border border-[var(--border-subtle)] px-3 py-1 text-xs text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
                      >
                        Cancelar
                      </button>
                      <button
                        type="button"
                        onClick={handleSaveInstructions}
                        disabled={savingInstructions}
                        className="inline-flex items-center gap-1.5 rounded-full bg-[var(--accent)] hover:bg-[var(--accent-hover)] text-white dark:text-[var(--brand-navy)] px-3.5 py-1 text-xs font-medium disabled:opacity-50"
                      >
                        {savingInstructions ? (
                          <Loader2 className="w-3 h-3 animate-spin" />
                        ) : (
                          <Save className="w-3 h-3" />
                        )}
                        <span>Salvar</span>
                      </button>
                    </div>
                  </div>
                ) : selectedProject.instructions ? (
                  <p className="text-xs text-[var(--text-secondary)] whitespace-pre-wrap leading-relaxed">
                    {selectedProject.instructions}
                  </p>
                ) : (
                  <p className="text-xs text-[var(--text-secondary)]/75 italic">
                    Nenhuma instrução personalizada definida ainda.
                  </p>
                )}
              </div>
            </div>

            {/* Abas internas */}
            <div className="flex items-center gap-2 border-b border-[var(--border-subtle)] pb-2">
              <button
                type="button"
                onClick={() => setDetailTab("conversations")}
                className={`inline-flex items-center gap-1.5 rounded-full px-4 py-1.5 text-xs font-medium transition-colors ${
                  detailTab === "conversations"
                    ? "bg-[var(--bg-active-nav)] text-[var(--text-primary)]"
                    : "text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
                }`}
              >
                <MessageSquare className="w-3.5 h-3.5" />
                <span>Conversas ({selectedProject.conversations.length})</span>
              </button>
              <button
                type="button"
                onClick={() => setDetailTab("documents")}
                className={`inline-flex items-center gap-1.5 rounded-full px-4 py-1.5 text-xs font-medium transition-colors ${
                  detailTab === "documents"
                    ? "bg-[var(--bg-active-nav)] text-[var(--text-primary)]"
                    : "text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
                }`}
              >
                <FileText className="w-3.5 h-3.5" />
                <span>Documentos ({selectedProject.documents.length})</span>
              </button>
              <button
                type="button"
                onClick={() => setDetailTab("artifacts")}
                className={`inline-flex items-center gap-1.5 rounded-full px-4 py-1.5 text-xs font-medium transition-colors ${
                  detailTab === "artifacts"
                    ? "bg-[var(--bg-active-nav)] text-[var(--text-primary)]"
                    : "text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
                }`}
              >
                <FileCode2 className="w-3.5 h-3.5" />
                <span>Artefatos ({selectedProject.artifacts.length})</span>
              </button>
            </div>

            {/* Conteúdo da Aba */}
            {detailTab === "conversations" && (
              <div className="space-y-4">
                {canEdit && unlinkedConversations.length > 0 && (
                  <div className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-3.5 flex flex-col sm:flex-row items-stretch sm:items-center gap-2">
                    <div className="flex items-center gap-2 text-xs font-medium text-[var(--text-secondary)] shrink-0">
                      <Link2 className="w-3.5 h-3.5 text-[var(--accent)]" />
                      <span>Vincular conversa existente:</span>
                    </div>
                    <select
                      value={linkingConvId}
                      onChange={(e) => setLinkingConvId(e.target.value)}
                      className="flex-1 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-elevated)] px-3 py-1.5 text-xs text-[var(--text-primary)] focus:outline-none"
                    >
                      <option value="">Selecione uma conversa...</option>
                      {unlinkedConversations.map((c) => (
                        <option key={c.id} value={c.id}>
                          {c.title || "Conversa sem título"}
                        </option>
                      ))}
                    </select>
                    <button
                      type="button"
                      disabled={!linkingConvId || linkingBusy}
                      onClick={handleLinkConversation}
                      className="rounded-full bg-[var(--bg-elevated)] hover:bg-[var(--bg-hover)] border border-[var(--border-subtle)] px-3.5 py-1.5 text-xs font-medium text-[var(--text-primary)] disabled:opacity-50"
                    >
                      {linkingBusy ? "Vinculando..." : "Vincular"}
                    </button>
                  </div>
                )}

                {selectedProject.conversations.length === 0 ? (
                  <div className="rounded-2xl border border-dashed border-[var(--border-subtle)] p-8 text-center text-xs text-[var(--text-secondary)]">
                    Nenhuma conversa vinculada a este projeto ainda.
                  </div>
                ) : (
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    {selectedProject.conversations.map((conv) => (
                      <button
                        key={conv.id}
                        type="button"
                        onClick={() => onOpenConversation(conv.id)}
                        className="text-left rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] hover:border-[var(--accent)]/50 hover:bg-[var(--bg-elevated)] p-4 transition-all"
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-sm font-semibold text-[var(--text-primary)] truncate">
                            {conv.title || "Conversa sem título"}
                          </span>
                          <span className="text-[11px] text-[var(--text-secondary)] shrink-0">
                            {formatRelativeDate(conv.updated_at)}
                          </span>
                        </div>
                        <div className="mt-1.5 text-xs text-[var(--text-secondary)] flex items-center gap-2">
                          <span>{conv.message_count} mensagens</span>
                          <span>•</span>
                          <span className="uppercase text-[10px] font-mono">
                            {conv.model}
                          </span>
                        </div>
                      </button>
                    ))}
                  </div>
                )}
              </div>
            )}

            {detailTab === "documents" && (
              <div className="space-y-4">
                {canEdit && (
                  <div className="flex items-center justify-between gap-3 rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-4">
                    <div>
                      <div className="text-xs font-semibold text-[var(--text-primary)]">
                        Base de Documentos do Projeto
                      </div>
                      <div className="text-[11px] text-[var(--text-secondary)]">
                        Documentos aqui ficam disponíveis em todas as conversas
                        deste projeto.
                      </div>
                    </div>
                    <input
                      ref={fileInputRef}
                      type="file"
                      multiple
                      accept={ACCEPTED_DOCUMENT_ACCEPT}
                      className="hidden"
                      onChange={(e) => {
                        if (e.target.files) {
                          handleUploadProjectDocs(e.target.files);
                        }
                        e.target.value = "";
                      }}
                    />
                    <button
                      type="button"
                      disabled={uploadingDocs}
                      onClick={() => fileInputRef.current?.click()}
                      className="inline-flex items-center gap-1.5 rounded-full bg-[var(--accent)] hover:bg-[var(--accent-hover)] text-white dark:text-[var(--brand-navy)] px-4 py-2 text-xs font-medium disabled:opacity-50"
                    >
                      {uploadingDocs ? (
                        <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      ) : (
                        <Upload className="w-3.5 h-3.5" />
                      )}
                      <span>Enviar documento</span>
                    </button>
                  </div>
                )}

                {selectedProject.documents.length === 0 ? (
                  <div className="rounded-2xl border border-dashed border-[var(--border-subtle)] p-8 text-center text-xs text-[var(--text-secondary)]">
                    Nenhum documento adicionado à base deste projeto.
                  </div>
                ) : (
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    {selectedProject.documents.map((doc) => (
                      <div
                        key={doc.id}
                        className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-4 flex flex-col justify-between gap-3"
                      >
                        <div>
                          <div className="flex items-start justify-between gap-2">
                            <button
                              type="button"
                              onClick={() => onPreviewDocument(doc.id)}
                              className="text-left text-xs font-semibold text-[var(--text-primary)] hover:text-[var(--accent)] truncate"
                            >
                              {doc.filename}
                            </button>
                            <span className="uppercase px-1.5 py-0.5 rounded bg-[var(--bg-elevated)] border border-[var(--border-subtle)] font-mono text-[10px] shrink-0">
                              {doc.file_type}
                            </span>
                          </div>
                          <div className="mt-1 text-[11px] text-[var(--text-secondary)]">
                            {formatBytes(doc.size_bytes)} •{" "}
                            {doc.char_count.toLocaleString("pt-BR")} chars
                          </div>
                          {doc.preview && (
                            <p className="mt-2 text-[11px] text-[var(--text-secondary)] line-clamp-2">
                              {doc.preview}
                            </p>
                          )}
                        </div>
                        <div className="flex items-center justify-between pt-2 border-t border-[var(--border-subtle)]">
                          <button
                            type="button"
                            onClick={() => onPreviewDocument(doc.id)}
                            className="text-[11px] font-medium text-[var(--accent)] hover:underline"
                          >
                            Visualizar conteúdo
                          </button>
                          {canEdit && (
                            <button
                              type="button"
                              onClick={() => handleDeleteProjectDoc(doc.id)}
                              disabled={deletingDocId === doc.id}
                              className="p-1 rounded-full text-[var(--text-secondary)] hover:bg-[var(--danger-soft)] hover:text-[var(--danger)]"
                              title="Excluir documento"
                            >
                              {deletingDocId === doc.id ? (
                                <Loader2 className="w-3.5 h-3.5 animate-spin" />
                              ) : (
                                <Trash2 className="w-3.5 h-3.5" />
                              )}
                            </button>
                          )}
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}

            {detailTab === "artifacts" && (
              <div>
                {selectedProject.artifacts.length === 0 ? (
                  <div className="rounded-2xl border border-dashed border-[var(--border-subtle)] p-8 text-center text-xs text-[var(--text-secondary)]">
                    Nenhum artefato gerado nas conversas deste projeto ainda.
                  </div>
                ) : (
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    {selectedProject.artifacts.map((art) => (
                      <div
                        key={art.id}
                        className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-4 space-y-3"
                      >
                        <div className="flex items-start justify-between gap-2">
                          <div className="min-w-0">
                            <div className="text-xs font-semibold text-[var(--text-primary)] truncate">
                              {art.title || art.filename}
                            </div>
                            <div className="text-[11px] text-[var(--text-secondary)] font-mono truncate">
                              {art.filename} • {formatBytes(art.size_bytes)}
                            </div>
                          </div>
                          <span className="uppercase px-1.5 py-0.5 rounded bg-[var(--bg-elevated)] border border-[var(--border-subtle)] font-mono text-[10px]">
                            {art.language || art.artifact_type}
                          </span>
                        </div>

                        <div className="flex items-center gap-1.5 flex-wrap">
                          <button
                            type="button"
                            onClick={() => onOpenArtifact(art, false)}
                            className="inline-flex items-center gap-1 rounded-full bg-[var(--accent)] hover:bg-[var(--accent-hover)] text-white dark:text-[var(--brand-navy)] px-3 py-1 text-[11px] font-medium"
                          >
                            <PanelRightOpen className="w-3 h-3" />
                            <span>Abrir no painel</span>
                          </button>
                          <button
                            type="button"
                            onClick={() => onOpenArtifact(art, true)}
                            className="inline-flex items-center gap-1 rounded-full bg-[var(--bg-elevated)] hover:bg-[var(--bg-hover)] border border-[var(--border-subtle)] px-2.5 py-1 text-[11px] font-medium"
                          >
                            <Maximize2 className="w-3 h-3" />
                            <span>Tela inteira</span>
                          </button>
                          <a
                            href={getArtifactRawUrl(art.id, false)}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="inline-flex items-center gap-1 rounded-full bg-[var(--bg-elevated)] hover:bg-[var(--bg-hover)] border border-[var(--border-subtle)] px-2.5 py-1 text-[11px] font-medium"
                          >
                            <ExternalLink className="w-3 h-3" />
                            <span>Nova guia</span>
                          </a>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}
          </div>
        </div>
      );
    }
  }

  // Grade principal de projetos
  return (
    <div className="flex-1 min-h-0 overflow-y-auto px-4 sm:px-8 py-6">
      <div className="max-w-5xl mx-auto space-y-6">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div>
            <h1 className="font-[family-name:var(--font-display)] text-2xl font-semibold text-[var(--text-primary)]">
              Projetos da Organização
            </h1>
            <p className="text-xs sm:text-sm text-[var(--text-secondary)] mt-1">
              Organize instruções personalizadas, base de documentos, conversas
              e artefatos com sua equipe.
            </p>
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={onBackToChat}
              className="rounded-full border border-[var(--border-subtle)] bg-[var(--bg-surface)] hover:bg-[var(--bg-hover)] px-3.5 py-2 text-xs font-medium text-[var(--text-primary)]"
            >
              Voltar ao Chat
            </button>
            <button
              type="button"
              onClick={() => setCreateOpen(true)}
              className="inline-flex items-center gap-1.5 rounded-full bg-[var(--accent)] hover:bg-[var(--accent-hover)] text-white dark:text-[var(--brand-navy)] px-4 py-2 text-xs font-medium transition-colors"
            >
              <Plus className="w-4 h-4" />
              <span>Novo Projeto</span>
            </button>
          </div>
        </div>

        {/* Filtros */}
        <div className="flex items-center gap-2">
          {(
            [
              { id: "all", label: "Todos" },
              { id: "mine", label: "Meus" },
              { id: "shared", label: "Compartilhados" },
            ] as const
          ).map((tab) => (
            <button
              key={tab.id}
              type="button"
              onClick={() => setFilter(tab.id)}
              className={`rounded-full px-3.5 py-1.5 text-xs font-medium transition-colors ${
                filter === tab.id
                  ? "bg-[var(--bg-active-nav)] text-[var(--text-primary)]"
                  : "bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
              }`}
            >
              {tab.label}
            </button>
          ))}
        </div>

        {errorMsg && (
          <div className="rounded-2xl bg-[var(--danger-soft)] text-[var(--danger)] px-4 py-2.5 text-xs font-medium">
            {errorMsg}
          </div>
        )}

        {filteredProjects.length === 0 ? (
          <div className="rounded-3xl border border-dashed border-[var(--border-subtle)] bg-[var(--bg-surface)]/50 p-12 text-center">
            <FolderKanban className="w-10 h-10 mx-auto text-[var(--text-secondary)]/50 mb-3" />
            <h3 className="text-sm font-semibold text-[var(--text-primary)]">
              Nenhum projeto encontrado
            </h3>
            <p className="text-xs text-[var(--text-secondary)] mt-1 max-w-md mx-auto">
              Crie um projeto para agrupar documentos, instruções do sistema,
              conversas e artefatos compartilhados com sua organização.
            </p>
            <button
              type="button"
              onClick={() => setCreateOpen(true)}
              className="mt-4 inline-flex items-center gap-1.5 rounded-full bg-[var(--accent)] hover:bg-[var(--accent-hover)] text-white dark:text-[var(--brand-navy)] px-4 py-2 text-xs font-medium"
            >
              <Plus className="w-4 h-4" />
              <span>Criar primeiro projeto</span>
            </button>
          </div>
        ) : (
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
            {filteredProjects.map((proj) => (
              <button
                key={proj.id}
                type="button"
                onClick={() => onSelectProject(proj.id)}
                className="group text-left rounded-3xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] hover:bg-[var(--bg-elevated)] hover:border-[var(--accent)]/50 p-5 transition-all flex flex-col justify-between gap-4 shadow-2xs hover:shadow-sm"
              >
                <div className="space-y-2.5">
                  <div className="flex items-start justify-between gap-2">
                    <div
                      className="w-10 h-10 rounded-2xl flex items-center justify-center text-white shrink-0"
                      style={{ backgroundColor: proj.color || "var(--accent)" }}
                    >
                      <FolderKanban className="w-5 h-5" />
                    </div>
                    <div className="flex items-center gap-1.5">
                      {proj.visibility === "organization" ? (
                        <span
                          className="p-1.5 rounded-full bg-[var(--bg-elevated)] border border-[var(--border-subtle)] text-[var(--accent)]"
                          title="Visível para toda a organização"
                        >
                          <Globe className="w-3.5 h-3.5" />
                        </span>
                      ) : proj.shares.length > 0 ? (
                        <span
                          className="p-1.5 rounded-full bg-[var(--bg-elevated)] border border-[var(--border-subtle)] text-[var(--accent)]"
                          title="Compartilhado com membros"
                        >
                          <Users className="w-3.5 h-3.5" />
                        </span>
                      ) : null}
                      <span className="px-2 py-0.5 rounded-full bg-[var(--accent-soft)] text-[var(--accent)] text-[10px] font-semibold">
                        {roleLabel(proj.current_user_role)}
                      </span>
                    </div>
                  </div>

                  <div>
                    <h3 className="font-[family-name:var(--font-display)] text-base font-semibold text-[var(--text-primary)] truncate">
                      {proj.name}
                    </h3>
                    <p className="mt-1 text-xs text-[var(--text-secondary)] line-clamp-2 min-h-[2rem]">
                      {proj.description ||
                        "Projeto sem descrição informada."}
                    </p>
                  </div>
                </div>

                <div className="pt-3 border-t border-[var(--border-subtle)] flex items-center justify-between text-[11px] text-[var(--text-secondary)]">
                  <span>
                    {proj.conversation_count} conv • {proj.document_count} docs
                    • {proj.artifact_count} art
                  </span>
                  <span>{formatRelativeDate(proj.updated_at)}</span>
                </div>
              </button>
            ))}
          </div>
        )}
      </div>

      {/* Modal Criar Novo Projeto */}
      {createOpen && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 backdrop-blur-[2px] p-4"
          onClick={() => setCreateOpen(false)}
        >
          <form
            onSubmit={handleCreateProject}
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-lg rounded-3xl bg-[var(--bg-elevated)] border border-[var(--border-subtle)] shadow-2xl overflow-hidden"
          >
            <div className="flex items-center justify-between px-6 py-4 border-b border-[var(--border-subtle)]">
              <h2 className="font-[family-name:var(--font-display)] text-base font-semibold text-[var(--text-primary)]">
                Novo Projeto
              </h2>
              <button
                type="button"
                onClick={() => setCreateOpen(false)}
                className="p-1.5 rounded-full text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="p-6 space-y-4">
              <div>
                <label className="block text-xs font-medium text-[var(--text-primary)] mb-1">
                  Nome do Projeto
                </label>
                <input
                  type="text"
                  required
                  value={newName}
                  onChange={(e) => setNewName(e.target.value)}
                  placeholder="Ex: Missão Estratégica Q4"
                  className="w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3.5 py-2 text-xs text-[var(--text-primary)] focus:outline-none focus:border-[var(--accent)]"
                />
              </div>

              <div>
                <label className="block text-xs font-medium text-[var(--text-primary)] mb-1">
                  Descrição
                </label>
                <input
                  type="text"
                  value={newDesc}
                  onChange={(e) => setNewDesc(e.target.value)}
                  placeholder="Objetivo resumido do projeto..."
                  className="w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3.5 py-2 text-xs text-[var(--text-primary)] focus:outline-none focus:border-[var(--accent)]"
                />
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div>
                  <label className="block text-xs font-medium text-[var(--text-primary)] mb-1.5">
                    Cor de identificação
                  </label>
                  <div className="flex items-center gap-2">
                    {PROJECT_COLORS.map((color) => (
                      <button
                        key={color}
                        type="button"
                        onClick={() => setNewColor(color)}
                        className={`w-6 h-6 rounded-full transition-transform ${
                          newColor === color
                            ? "scale-110 ring-2 ring-offset-2 ring-[var(--accent)] ring-offset-[var(--bg-elevated)]"
                            : "opacity-80 hover:opacity-100"
                        }`}
                        style={{ backgroundColor: color }}
                        aria-label={`Cor ${color}`}
                      />
                    ))}
                  </div>
                </div>

                <div>
                  <label className="block text-xs font-medium text-[var(--text-primary)] mb-1.5">
                    Visibilidade
                  </label>
                  <select
                    value={newVisibility}
                    onChange={(e) =>
                      setNewVisibility(
                        e.target.value as "private" | "organization"
                      )
                    }
                    className="w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3 py-2 text-xs text-[var(--text-primary)] focus:outline-none focus:border-[var(--accent)]"
                  >
                    <option value="private">Privado (somente convidados)</option>
                    <option value="organization">Toda a Organização</option>
                  </select>
                </div>
              </div>

              <div>
                <label className="block text-xs font-medium text-[var(--text-primary)] mb-1">
                  Instruções Personalizadas (opcional)
                </label>
                <textarea
                  rows={3}
                  value={newInstructions}
                  onChange={(e) => setNewInstructions(e.target.value)}
                  placeholder="Diretrizes permanentes aplicadas a todas as conversas deste projeto..."
                  className="w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-3 text-xs text-[var(--text-primary)] focus:outline-none focus:border-[var(--accent)]"
                />
              </div>
            </div>

            <div className="px-6 py-4 border-t border-[var(--border-subtle)] flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setCreateOpen(false)}
                className="rounded-full border border-[var(--border-subtle)] px-4 py-2 text-xs font-medium text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
              >
                Cancelar
              </button>
              <button
                type="submit"
                disabled={creating}
                className="inline-flex items-center gap-1.5 rounded-full bg-[var(--accent)] hover:bg-[var(--accent-hover)] text-white dark:text-[var(--brand-navy)] px-5 py-2 text-xs font-medium disabled:opacity-50"
              >
                {creating && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                <span>Criar Projeto</span>
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}
