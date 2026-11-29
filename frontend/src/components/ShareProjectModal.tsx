"use client";

import React, { useMemo, useState } from "react";
import { withBasePath } from "@/lib/basePath";
import {
  Building2,
  Check,
  Copy,
  Globe,
  Link2,
  Loader2,
  Lock,
  RefreshCw,
  Trash2,
  UserPlus,
  Users,
  X,
} from "lucide-react";
import {
  regenerateProjectShareLink,
  removeProjectShare,
  shareProject,
  updateProject,
  updateProjectShare,
} from "@/lib/api";
import type { OrganizationDetailOut, ProjectDetailOut } from "@/lib/types";

interface ShareProjectModalProps {
  open: boolean;
  project: ProjectDetailOut | null;
  organization: OrganizationDetailOut | null;
  onClose: () => void;
  onProjectUpdated: (updated: ProjectDetailOut) => void;
}

export function ShareProjectModal({
  open,
  project,
  organization,
  onClose,
  onProjectUpdated,
}: ShareProjectModalProps) {
  const [addMode, setAddMode] = useState<"existing" | "new">("existing");
  const [selectedUserId, setSelectedUserId] = useState("");
  const [newName, setNewName] = useState("");
  const [newEmail, setNewEmail] = useState("");
  const [newRole, setNewRole] = useState<"editor" | "viewer">("viewer");
  const [busy, setBusy] = useState(false);
  const [busyShareUserId, setBusyShareUserId] = useState<string | null>(null);
  const [copiedLink, setCopiedLink] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const availableOrgUsers = useMemo(() => {
    if (!project || !organization) return [];
    const sharedIds = new Set(project.shares.map((s) => s.user_id));
    return organization.users.filter(
      (u) => u.id !== project.owner_id && !sharedIds.has(u.id)
    );
  }, [project, organization]);

  if (!open || !project) return null;

  const canManageShares =
    project.current_user_role === "owner" ||
    project.current_user_role === "editor";
  const shareUrl =
    typeof window !== "undefined"
      ? `${window.location.origin}${withBasePath("/")}?share=${project.share_token}`
      : `${withBasePath("/")}?share=${project.share_token}`;

  const effectiveSelectedUserId =
    selectedUserId && availableOrgUsers.some((u) => u.id === selectedUserId)
      ? selectedUserId
      : availableOrgUsers[0]?.id || "";

  const handleAddShare = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!canManageShares) return;
    setErrorMsg(null);

    if (addMode === "existing") {
      if (!effectiveSelectedUserId) {
        setErrorMsg("Selecione um membro da organização ou crie um novo.");
        return;
      }
    } else {
      if (!newEmail.trim()) {
        setErrorMsg("Informe o e-mail do membro.");
        return;
      }
    }

    setBusy(true);
    try {
      const updated = await shareProject(
        project.id,
        addMode === "existing"
          ? { user_id: effectiveSelectedUserId, role: newRole }
          : {
              name: newName.trim() || undefined,
              email: newEmail.trim(),
              role: newRole,
            }
      );
      onProjectUpdated(updated);
      setNewName("");
      setNewEmail("");
      setSelectedUserId("");
    } catch (err) {
      setErrorMsg(
        err instanceof Error
          ? err.message
          : "Não foi possível compartilhar o projeto."
      );
    } finally {
      setBusy(false);
    }
  };

  const handleChangeShareRole = async (
    userId: string,
    role: "editor" | "viewer"
  ) => {
    setBusyShareUserId(userId);
    setErrorMsg(null);
    try {
      const updated = await updateProjectShare(project.id, userId, role);
      onProjectUpdated(updated);
    } catch (err) {
      setErrorMsg(
        err instanceof Error
          ? err.message
          : "Não foi possível atualizar a permissão."
      );
    } finally {
      setBusyShareUserId(null);
    }
  };

  const handleRemoveShare = async (userId: string) => {
    setBusyShareUserId(userId);
    setErrorMsg(null);
    try {
      const updated = await removeProjectShare(project.id, userId);
      onProjectUpdated(updated);
    } catch (err) {
      setErrorMsg(
        err instanceof Error
          ? err.message
          : "Não foi possível remover o acesso do usuário."
      );
    } finally {
      setBusyShareUserId(null);
    }
  };

  const handleVisibilityChange = async (
    visibility: "private" | "organization"
  ) => {
    setBusy(true);
    setErrorMsg(null);
    try {
      const updated = await updateProject(project.id, { visibility });
      onProjectUpdated(updated);
    } catch (err) {
      setErrorMsg(
        err instanceof Error
          ? err.message
          : "Erro ao alterar visibilidade na organização."
      );
    } finally {
      setBusy(false);
    }
  };

  const handleOrgDefaultRoleChange = async (
    orgDefaultRole: "viewer" | "editor"
  ) => {
    setBusy(true);
    setErrorMsg(null);
    try {
      const updated = await updateProject(project.id, {
        org_default_role: orgDefaultRole,
      });
      onProjectUpdated(updated);
    } catch (err) {
      setErrorMsg(
        err instanceof Error
          ? err.message
          : "Erro ao alterar permissão padrão da organização."
      );
    } finally {
      setBusy(false);
    }
  };

  const handleRegenerateLink = async () => {
    setBusy(true);
    setErrorMsg(null);
    try {
      const updated = await regenerateProjectShareLink(project.id);
      onProjectUpdated(updated);
    } catch (err) {
      setErrorMsg(
        err instanceof Error
          ? err.message
          : "Erro ao gerar novo link compartilhável."
      );
    } finally {
      setBusy(false);
    }
  };

  const handleCopyLink = async () => {
    try {
      await navigator.clipboard.writeText(shareUrl);
      setCopiedLink(true);
      setTimeout(() => setCopiedLink(false), 1800);
    } catch {
      // ignore
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 backdrop-blur-[2px] p-4"
      onClick={onClose}
    >
      <div
        className="w-full max-w-xl max-h-[90vh] flex flex-col rounded-3xl bg-[var(--bg-elevated)] border border-[var(--border-subtle)] shadow-2xl overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="flex items-center justify-between px-6 py-4 border-b border-[var(--border-subtle)]">
          <div className="flex items-center gap-3 min-w-0">
            <div
              className="w-9 h-9 rounded-2xl flex items-center justify-center text-white shrink-0"
              style={{ backgroundColor: project.color || "var(--accent)" }}
            >
              <Users className="w-4.5 h-4.5" />
            </div>
            <div className="min-w-0">
              <h2 className="font-[family-name:var(--font-display)] text-base font-semibold text-[var(--text-primary)] truncate">
                Compartilhar “{project.name}”
              </h2>
              <p className="text-xs text-[var(--text-secondary)] truncate">
                {organization?.id
                  ? `Organização: ${organization.name}${organization.domain ? ` (${organization.domain})` : ""}`
                  : "Gerencie membros e acesso ao projeto"}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-2 rounded-full text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
            aria-label="Fechar compartilhamento"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="flex-1 overflow-y-auto overflow-x-hidden p-6 space-y-6">
          {errorMsg && (
            <div className="rounded-2xl bg-[var(--danger-soft)] text-[var(--danger)] px-4 py-2.5 text-xs font-medium">
              {errorMsg}
            </div>
          )}

          {!canManageShares && (
            <div className="rounded-2xl bg-[var(--bg-surface)] border border-[var(--border-subtle)] px-4 py-3 text-xs text-[var(--text-secondary)]">
              Você possui permissão de <strong>Visualizador</strong> neste
              projeto. Apenas proprietários e editores podem alterar
              compartilhamentos.
            </div>
          )}

          {/* Adicionar Membro */}
          {canManageShares && (
            <form
              onSubmit={handleAddShare}
              className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-4 space-y-3"
            >
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2 min-w-0 text-xs font-semibold text-[var(--text-primary)]">
                  <UserPlus className="w-4 h-4 text-[var(--accent)]" />
                  <span className="truncate">Adicionar pessoa da organização</span>
                </div>
                <div className="shrink-0 whitespace-nowrap inline-flex rounded-full bg-[var(--bg-elevated)] border border-[var(--border-subtle)] p-0.5 text-[11px]">
                  <button
                    type="button"
                    onClick={() => setAddMode("existing")}
                    className={`px-2.5 py-1 rounded-full font-medium transition-colors ${
                      addMode === "existing"
                        ? "bg-[var(--accent)] text-white dark:text-[var(--brand-navy)]"
                        : "text-[var(--text-secondary)]"
                    }`}
                  >
                    Membro existente
                  </button>
                  <button
                    type="button"
                    onClick={() => setAddMode("new")}
                    className={`px-2.5 py-1 rounded-full font-medium transition-colors ${
                      addMode === "new"
                        ? "bg-[var(--accent)] text-white dark:text-[var(--brand-navy)]"
                        : "text-[var(--text-secondary)]"
                    }`}
                  >
                    Novo e-mail
                  </button>
                </div>
              </div>

              {addMode === "existing" ? (
                <div className="flex flex-col sm:flex-row gap-2">
                  <select
                    value={effectiveSelectedUserId}
                    onChange={(e) => setSelectedUserId(e.target.value)}
                    disabled={availableOrgUsers.length === 0 || busy}
                    className="flex-1 min-w-0 w-full truncate rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-elevated)] px-3 py-2 text-xs text-[var(--text-primary)] focus:outline-none focus:border-[var(--accent)]"
                  >
                    {availableOrgUsers.length === 0 ? (
                      <option value="">
                        Todos os membros já possuem acesso
                      </option>
                    ) : (
                      availableOrgUsers.map((u) => (
                        <option key={u.id} value={u.id}>
                          {u.name} ({u.email})
                        </option>
                      ))
                    )}
                  </select>
                  <select
                    value={newRole}
                    onChange={(e) =>
                      setNewRole(e.target.value as "editor" | "viewer")
                    }
                    className="shrink-0 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-elevated)] px-3 py-2 text-xs text-[var(--text-primary)] focus:outline-none focus:border-[var(--accent)]"
                  >
                    <option value="viewer">Visualizador</option>
                    <option value="editor">Editor</option>
                  </select>
                  <button
                    type="submit"
                    disabled={busy || availableOrgUsers.length === 0}
                    className="shrink-0 whitespace-nowrap inline-flex items-center justify-center gap-1.5 rounded-xl bg-[var(--accent)] hover:bg-[var(--accent-hover)] text-white dark:text-[var(--brand-navy)] px-4 py-2 text-xs font-medium disabled:opacity-50"
                  >
                    {busy && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                    Compartilhar
                  </button>
                </div>
              ) : (
                <div className="space-y-2">
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                    <input
                      type="text"
                      value={newName}
                      onChange={(e) => setNewName(e.target.value)}
                      placeholder="Nome completo (opcional)"
                      className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-elevated)] px-3 py-2 text-xs text-[var(--text-primary)] placeholder:text-[var(--text-secondary)]/60 focus:outline-none focus:border-[var(--accent)]"
                    />
                    <input
                      type="email"
                      required
                      value={newEmail}
                      onChange={(e) => setNewEmail(e.target.value)}
                      placeholder="email@empresa.com"
                      className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-elevated)] px-3 py-2 text-xs text-[var(--text-primary)] placeholder:text-[var(--text-secondary)]/60 focus:outline-none focus:border-[var(--accent)]"
                    />
                  </div>
                  <div className="flex items-center justify-between gap-2">
                    <select
                      value={newRole}
                      onChange={(e) =>
                        setNewRole(e.target.value as "editor" | "viewer")
                      }
                      className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-elevated)] px-3 py-2 text-xs text-[var(--text-primary)] focus:outline-none focus:border-[var(--accent)]"
                    >
                      <option value="viewer">Visualizador</option>
                      <option value="editor">Editor</option>
                    </select>
                    <button
                      type="submit"
                      disabled={busy}
                      className="inline-flex items-center gap-1.5 rounded-xl bg-[var(--accent)] hover:bg-[var(--accent-hover)] text-white dark:text-[var(--brand-navy)] px-4 py-2 text-xs font-medium disabled:opacity-50"
                    >
                      {busy && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                      Criar usuário e compartilhar
                    </button>
                  </div>
                </div>
              )}
            </form>
          )}

          {/* Lista de pessoas com acesso */}
          <div className="space-y-2">
            <div className="text-xs font-semibold text-[var(--text-primary)]">
              Pessoas com acesso
            </div>
            <div className="rounded-2xl border border-[var(--border-subtle)] divide-y divide-[var(--border-subtle)] overflow-hidden bg-[var(--bg-surface)]">
              {/* Proprietário */}
              <div className="flex items-center justify-between gap-3 px-4 py-3">
                <div className="flex items-center gap-3 min-w-0">
                  <div
                    className="w-8 h-8 rounded-full flex items-center justify-center text-xs font-semibold text-white shrink-0"
                    style={{
                      backgroundColor:
                        project.owner.avatar_color || "var(--accent)",
                    }}
                  >
                    {project.owner.name.slice(0, 2).toUpperCase()}
                  </div>
                  <div className="min-w-0">
                    <div className="text-xs font-semibold text-[var(--text-primary)] truncate">
                      {project.owner.name}
                    </div>
                    <div className="text-[11px] text-[var(--text-secondary)] truncate">
                      {project.owner.email}
                    </div>
                  </div>
                </div>
                <span className="shrink-0 px-2.5 py-1 rounded-full bg-[var(--accent-soft)] text-[var(--accent)] text-[11px] font-semibold">
                  Proprietário
                </span>
              </div>

              {/* Compartilhamentos individuais */}
              {project.shares.length === 0 ? (
                <div className="px-4 py-3 text-xs text-[var(--text-secondary)]">
                  Nenhum membro adicionado individualmente.
                </div>
              ) : (
                project.shares.map((share) => {
                  const isBusy = busyShareUserId === share.user_id;
                  return (
                    <div
                      key={share.user_id}
                      className="flex items-center justify-between gap-3 px-4 py-3"
                    >
                      <div className="flex items-center gap-3 min-w-0">
                        <div
                          className="w-8 h-8 rounded-full flex items-center justify-center text-xs font-semibold text-white shrink-0"
                          style={{
                            backgroundColor:
                              share.user.avatar_color || "var(--accent)",
                          }}
                        >
                          {share.user.name.slice(0, 2).toUpperCase()}
                        </div>
                        <div className="min-w-0">
                          <div className="text-xs font-semibold text-[var(--text-primary)] truncate">
                            {share.user.name}
                          </div>
                          <div className="text-[11px] text-[var(--text-secondary)] truncate">
                            {share.user.email}
                          </div>
                        </div>
                      </div>

                      <div className="flex items-center gap-1.5 shrink-0">
                        <select
                          value={share.role}
                          disabled={!canManageShares || isBusy}
                          onChange={(e) =>
                            handleChangeShareRole(
                              share.user_id,
                              e.target.value as "editor" | "viewer"
                            )
                          }
                          className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-elevated)] px-2.5 py-1 text-[11px] font-medium text-[var(--text-primary)] focus:outline-none disabled:opacity-60"
                        >
                          <option value="viewer">Visualizador</option>
                          <option value="editor">Editor</option>
                        </select>
                        {canManageShares && (
                          <button
                            type="button"
                            onClick={() => handleRemoveShare(share.user_id)}
                            disabled={isBusy}
                            className="p-1.5 rounded-full text-[var(--text-secondary)] hover:bg-[var(--danger-soft)] hover:text-[var(--danger)] disabled:opacity-50"
                            title="Remover acesso"
                          >
                            {isBusy ? (
                              <Loader2 className="w-3.5 h-3.5 animate-spin" />
                            ) : (
                              <Trash2 className="w-3.5 h-3.5" />
                            )}
                          </button>
                        )}
                      </div>
                    </div>
                  );
                })
              )}
            </div>
          </div>

          {/* Visibilidade na Organização */}
          <div className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-4 space-y-3">
            <div className="flex items-center gap-2 text-xs font-semibold text-[var(--text-primary)]">
              <Building2 className="w-4 h-4 text-[var(--accent)]" />
              <span>Visibilidade na Organização</span>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
              <button
                type="button"
                disabled={!canManageShares || busy}
                onClick={() => handleVisibilityChange("private")}
                className={`flex items-start gap-2.5 rounded-xl border p-3 text-left transition-colors ${
                  project.visibility === "private"
                    ? "bg-[var(--accent-soft)] border-[var(--accent)]/50"
                    : "bg-[var(--bg-elevated)] border-[var(--border-subtle)] hover:bg-[var(--bg-hover)]"
                } disabled:opacity-60`}
              >
                <Lock className="w-4 h-4 text-[var(--accent)] shrink-0 mt-0.5" />
                <div>
                  <div className="text-xs font-semibold text-[var(--text-primary)]">
                    Privado
                  </div>
                  <div className="text-[11px] text-[var(--text-secondary)]">
                    Apenas pessoas convidadas acima
                  </div>
                </div>
              </button>

              <button
                type="button"
                disabled={!canManageShares || busy}
                onClick={() => handleVisibilityChange("organization")}
                className={`flex items-start gap-2.5 rounded-xl border p-3 text-left transition-colors ${
                  project.visibility === "organization"
                    ? "bg-[var(--accent-soft)] border-[var(--accent)]/50"
                    : "bg-[var(--bg-elevated)] border-[var(--border-subtle)] hover:bg-[var(--bg-hover)]"
                } disabled:opacity-60`}
              >
                <Globe className="w-4 h-4 text-[var(--accent)] shrink-0 mt-0.5" />
                <div>
                  <div className="text-xs font-semibold text-[var(--text-primary)]">
                    Toda a Organização
                  </div>
                  <div className="text-[11px] text-[var(--text-secondary)]">
                    Todos os membros podem acessar
                  </div>
                </div>
              </button>
            </div>

            {project.visibility === "organization" && (
              <div className="flex items-center justify-between gap-2 pt-1">
                <span className="min-w-0 text-xs text-[var(--text-secondary)]">
                  Permissão padrão da organização:
                </span>
                <select
                  value={project.org_default_role}
                  disabled={!canManageShares || busy}
                  onChange={(e) =>
                    handleOrgDefaultRoleChange(
                      e.target.value as "viewer" | "editor"
                    )
                  }
                  className="shrink-0 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-elevated)] px-3 py-1.5 text-xs font-medium text-[var(--text-primary)] focus:outline-none disabled:opacity-60"
                >
                  <option value="viewer">Visualizador</option>
                  <option value="editor">Editor</option>
                </select>
              </div>
            )}
          </div>

          {/* Link Compartilhável */}
          <div className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-4 space-y-2.5">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2 text-xs font-semibold text-[var(--text-primary)]">
                <Link2 className="w-4 h-4 text-[var(--accent)]" />
                <span>Link Compartilhável</span>
              </div>
              {canManageShares && (
                <button
                  type="button"
                  onClick={handleRegenerateLink}
                  disabled={busy}
                  className="shrink-0 whitespace-nowrap inline-flex items-center gap-1 text-[11px] font-medium text-[var(--text-secondary)] hover:text-[var(--accent)] disabled:opacity-50"
                >
                  <RefreshCw className="w-3 h-3" />
                  Gerar novo link
                </button>
              )}
            </div>

            <div className="flex items-center gap-2">
              <input
                type="text"
                readOnly
                value={shareUrl}
                className="flex-1 min-w-0 truncate rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-elevated)] px-3 py-2 text-xs font-mono text-[var(--text-secondary)] focus:outline-none"
              />
              <button
                type="button"
                onClick={handleCopyLink}
                className="shrink-0 whitespace-nowrap inline-flex items-center gap-1.5 rounded-xl bg-[var(--bg-elevated)] hover:bg-[var(--bg-hover)] border border-[var(--border-subtle)] px-3.5 py-2 text-xs font-medium text-[var(--text-primary)] transition-colors"
              >
                {copiedLink ? (
                  <>
                    <Check className="w-3.5 h-3.5 text-[var(--success)]" />
                    <span>Copiado</span>
                  </>
                ) : (
                  <>
                    <Copy className="w-3.5 h-3.5" />
                    <span>Copiar link</span>
                  </>
                )}
              </button>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
