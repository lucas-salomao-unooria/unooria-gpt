"use client";

import React, { useState } from "react";
import {
  Building2,
  Check,
  Loader2,
  Save,
  Shield,
  Trash2,
  UserCheck,
  UserPlus,
  X,
} from "lucide-react";
import {
  createOrgUser,
  deleteOrgUser,
  getActiveUserId,
  setActiveUserId,
  updateOrganization,
} from "@/lib/api";
import type { OrganizationDetailOut } from "@/lib/types";

interface OrganizationModalProps {
  open: boolean;
  organization: OrganizationDetailOut | null;
  onClose: () => void;
  onOrganizationChanged: () => Promise<void> | void;
  onActiveUserChanged: () => Promise<void> | void;
}

export function OrganizationModal({
  open,
  organization,
  onClose,
  onOrganizationChanged,
  onActiveUserChanged,
}: OrganizationModalProps) {
  const [orgName, setOrgName] = useState(organization?.name || "");
  const [orgDomain, setOrgDomain] = useState(organization?.domain || "");
  const [editingOrg, setEditingOrg] = useState(false);

  const [newName, setNewName] = useState("");
  const [newEmail, setNewEmail] = useState("");
  const [newRole, setNewRole] = useState<"member" | "admin">("member");

  const [busy, setBusy] = useState(false);
  const [deletingUserId, setDeletingUserId] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [successMsg, setSuccessMsg] = useState<string | null>(null);

  if (!open) return null;

  const activeUserId =
    getActiveUserId() || organization?.current_user?.id || null;

  const startEditOrg = () => {
    setOrgName(organization?.name || "");
    setOrgDomain(organization?.domain || "");
    setEditingOrg(true);
    setErrorMsg(null);
    setSuccessMsg(null);
  };

  const handleSaveOrg = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!orgName.trim()) return;
    setBusy(true);
    setErrorMsg(null);
    setSuccessMsg(null);
    try {
      await updateOrganization({
        name: orgName.trim(),
        domain: orgDomain.trim() || undefined,
      });
      await onOrganizationChanged();
      setEditingOrg(false);
      setSuccessMsg("Dados da organização atualizados.");
    } catch (err) {
      setErrorMsg(
        err instanceof Error
          ? err.message
          : "Erro ao atualizar dados da organização."
      );
    } finally {
      setBusy(false);
    }
  };

  const handleCreateUser = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newName.trim() || !newEmail.trim()) return;
    setBusy(true);
    setErrorMsg(null);
    setSuccessMsg(null);
    try {
      await createOrgUser({
        name: newName.trim(),
        email: newEmail.trim(),
        role: newRole,
      });
      setNewName("");
      setNewEmail("");
      setNewRole("member");
      await onOrganizationChanged();
      setSuccessMsg("Membro adicionado à organização.");
    } catch (err) {
      setErrorMsg(
        err instanceof Error
          ? err.message
          : "Não foi possível criar o membro na organização."
      );
    } finally {
      setBusy(false);
    }
  };

  const handleSwitchActiveUser = async (userId: string) => {
    setBusy(true);
    setErrorMsg(null);
    setSuccessMsg(null);
    try {
      setActiveUserId(userId);
      await onActiveUserChanged();
      setSuccessMsg("Perfil ativo alternado com sucesso.");
    } catch (err) {
      setErrorMsg(
        err instanceof Error ? err.message : "Erro ao alternar perfil ativo."
      );
    } finally {
      setBusy(false);
    }
  };

  const handleDeleteUser = async (userId: string) => {
    setDeletingUserId(userId);
    setErrorMsg(null);
    setSuccessMsg(null);
    try {
      await deleteOrgUser(userId);
      if (getActiveUserId() === userId) {
        setActiveUserId(null);
        await onActiveUserChanged();
      } else {
        await onOrganizationChanged();
      }
      setSuccessMsg("Membro removido da organização.");
    } catch (err) {
      setErrorMsg(
        err instanceof Error ? err.message : "Não foi possível remover o membro."
      );
    } finally {
      setDeletingUserId(null);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 backdrop-blur-[2px] p-4"
      onClick={onClose}
    >
      <div
        className="w-full max-w-2xl max-h-[90vh] flex flex-col rounded-3xl bg-[var(--bg-elevated)] border border-[var(--border-subtle)] shadow-2xl overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="flex items-center justify-between px-6 py-4 border-b border-[var(--border-subtle)]">
          <div className="flex items-center gap-3">
            <div className="w-9 h-9 rounded-2xl bg-[var(--accent-soft)] text-[var(--accent)] flex items-center justify-center">
              <Building2 className="w-5 h-5" />
            </div>
            <div>
              <h2 className="font-[family-name:var(--font-display)] text-base font-semibold text-[var(--text-primary)]">
                Organização & Perfis
              </h2>
              <p className="text-xs text-[var(--text-secondary)]">
                Gerencie membros da organização e alterne o perfil ativo para
                colaborar
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-2 rounded-full text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
            aria-label="Fechar organização"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="flex-1 overflow-y-auto p-6 space-y-5">
          {errorMsg && (
            <div className="rounded-2xl bg-[var(--danger-soft)] text-[var(--danger)] px-4 py-2.5 text-xs font-medium">
              {errorMsg}
            </div>
          )}
          {successMsg && (
            <div className="rounded-2xl bg-[var(--success-soft)] text-[var(--success)] px-4 py-2.5 text-xs font-medium">
              {successMsg}
            </div>
          )}

          {/* Dados da Organização */}
          <div className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-4">
            {editingOrg ? (
              <form onSubmit={handleSaveOrg} className="space-y-3">
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label className="block text-[11px] font-medium text-[var(--text-secondary)] mb-1">
                      Nome da Organização
                    </label>
                    <input
                      type="text"
                      required
                      value={orgName}
                      onChange={(e) => setOrgName(e.target.value)}
                      className="w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-elevated)] px-3 py-2 text-xs text-[var(--text-primary)] focus:outline-none focus:border-[var(--accent)]"
                    />
                  </div>
                  <div>
                    <label className="block text-[11px] font-medium text-[var(--text-secondary)] mb-1">
                      Domínio
                    </label>
                    <input
                      type="text"
                      value={orgDomain}
                      onChange={(e) => setOrgDomain(e.target.value)}
                      placeholder="empresa.com.br"
                      className="w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-elevated)] px-3 py-2 text-xs text-[var(--text-primary)] focus:outline-none focus:border-[var(--accent)]"
                    />
                  </div>
                </div>
                <div className="flex justify-end gap-2">
                  <button
                    type="button"
                    onClick={() => setEditingOrg(false)}
                    className="rounded-full border border-[var(--border-subtle)] px-3.5 py-1.5 text-xs font-medium text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
                  >
                    Cancelar
                  </button>
                  <button
                    type="submit"
                    disabled={busy}
                    className="inline-flex items-center gap-1.5 rounded-full bg-[var(--accent)] hover:bg-[var(--accent-hover)] text-white dark:text-[var(--brand-navy)] px-4 py-1.5 text-xs font-medium disabled:opacity-50"
                  >
                    <Save className="w-3.5 h-3.5" />
                    Salvar organização
                  </button>
                </div>
              </form>
            ) : (
              <div className="flex items-center justify-between gap-3">
                <div>
                  <div className="text-sm font-semibold text-[var(--text-primary)]">
                    {organization?.name || "Organização Padrão"}
                  </div>
                  <div className="text-xs text-[var(--text-secondary)]">
                    Domínio: {organization?.domain || "local"} •{" "}
                    {organization?.users.length || 0} membro(s)
                  </div>
                </div>
                <button
                  type="button"
                  onClick={startEditOrg}
                  className="rounded-full border border-[var(--border-subtle)] bg-[var(--bg-elevated)] hover:bg-[var(--bg-hover)] px-3.5 py-1.5 text-xs font-medium text-[var(--text-primary)]"
                >
                  Editar
                </button>
              </div>
            )}
          </div>

          {/* Adicionar Novo Membro */}
          <form
            onSubmit={handleCreateUser}
            className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-4 space-y-3"
          >
            <div className="flex items-center gap-2 text-xs font-semibold text-[var(--text-primary)]">
              <UserPlus className="w-4 h-4 text-[var(--accent)]" />
              <span>Cadastrar novo membro</span>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
              <input
                type="text"
                required
                value={newName}
                onChange={(e) => setNewName(e.target.value)}
                placeholder="Nome completo"
                className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-elevated)] px-3 py-2 text-xs text-[var(--text-primary)] placeholder:text-[var(--text-secondary)]/60 focus:outline-none focus:border-[var(--accent)]"
              />
              <input
                type="email"
                required
                value={newEmail}
                onChange={(e) => setNewEmail(e.target.value)}
                placeholder="usuario@empresa.com"
                className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-elevated)] px-3 py-2 text-xs text-[var(--text-primary)] placeholder:text-[var(--text-secondary)]/60 focus:outline-none focus:border-[var(--accent)]"
              />
              <div className="flex gap-2">
                <select
                  value={newRole}
                  onChange={(e) =>
                    setNewRole(e.target.value as "member" | "admin")
                  }
                  className="flex-1 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-elevated)] px-2.5 py-2 text-xs text-[var(--text-primary)] focus:outline-none focus:border-[var(--accent)]"
                >
                  <option value="member">Membro</option>
                  <option value="admin">Admin</option>
                </select>
                <button
                  type="submit"
                  disabled={busy}
                  className="inline-flex items-center justify-center gap-1 rounded-xl bg-[var(--accent)] hover:bg-[var(--accent-hover)] text-white dark:text-[var(--brand-navy)] px-3.5 py-2 text-xs font-medium disabled:opacity-50"
                >
                  {busy ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  ) : (
                    "Adicionar"
                  )}
                </button>
              </div>
            </div>
          </form>

          {/* Diretório de Membros */}
          <div className="space-y-2">
            <div className="text-xs font-semibold text-[var(--text-primary)]">
              Diretório de Membros (clique para alternar perfil ativo)
            </div>
            <div className="rounded-2xl border border-[var(--border-subtle)] divide-y divide-[var(--border-subtle)] bg-[var(--bg-surface)] overflow-hidden">
              {!organization || organization.users.length === 0 ? (
                <div className="p-4 text-xs text-[var(--text-secondary)] text-center">
                  Nenhum membro cadastrado ainda.
                </div>
              ) : (
                organization.users.map((user) => {
                  const isActive = user.id === activeUserId;
                  const isDeleting = deletingUserId === user.id;
                  return (
                    <div
                      key={user.id}
                      className={`flex items-center justify-between gap-3 px-4 py-3 ${
                        isActive ? "bg-[var(--accent-soft)]/50" : ""
                      }`}
                    >
                      <div className="flex items-center gap-3 min-w-0">
                        <div
                          className="w-8 h-8 rounded-full flex items-center justify-center text-xs font-semibold text-white shrink-0"
                          style={{
                            backgroundColor:
                              user.avatar_color || "var(--accent)",
                          }}
                        >
                          {user.name.slice(0, 2).toUpperCase()}
                        </div>
                        <div className="min-w-0">
                          <div className="flex items-center gap-1.5">
                            <span className="text-xs font-semibold text-[var(--text-primary)] truncate">
                              {user.name}
                            </span>
                            {user.role === "admin" && (
                              <span className="inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded bg-[var(--bg-elevated)] border border-[var(--border-subtle)] text-[10px] font-medium text-[var(--text-secondary)]">
                                <Shield className="w-2.5 h-2.5 text-[var(--accent)]" />
                                Admin
                              </span>
                            )}
                            {user.is_default && (
                              <span className="px-1.5 py-0.5 rounded bg-[var(--bg-elevated)] border border-[var(--border-subtle)] text-[10px] text-[var(--text-secondary)]">
                                Padrão
                              </span>
                            )}
                          </div>
                          <div className="text-[11px] text-[var(--text-secondary)] truncate">
                            {user.email}
                          </div>
                        </div>
                      </div>

                      <div className="flex items-center gap-2 shrink-0">
                        {isActive ? (
                          <span className="inline-flex items-center gap-1 rounded-full bg-[var(--success-soft)] text-[var(--success)] px-3 py-1 text-[11px] font-semibold">
                            <Check className="w-3 h-3" />
                            Perfil ativo
                          </span>
                        ) : (
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() => handleSwitchActiveUser(user.id)}
                            className="inline-flex items-center gap-1 rounded-full bg-[var(--bg-elevated)] hover:bg-[var(--bg-hover)] border border-[var(--border-subtle)] px-3 py-1 text-[11px] font-medium text-[var(--text-primary)] transition-colors disabled:opacity-50"
                          >
                            <UserCheck className="w-3 h-3 text-[var(--accent)]" />
                            Usar perfil
                          </button>
                        )}

                        {!user.is_default && (
                          <button
                            type="button"
                            disabled={isDeleting || busy}
                            onClick={() => handleDeleteUser(user.id)}
                            className="p-1.5 rounded-full text-[var(--text-secondary)] hover:bg-[var(--danger-soft)] hover:text-[var(--danger)] disabled:opacity-50"
                            title="Remover membro"
                          >
                            {isDeleting ? (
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
        </div>
      </div>
    </div>
  );
}
