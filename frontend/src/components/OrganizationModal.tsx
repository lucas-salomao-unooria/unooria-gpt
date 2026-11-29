"use client";

import React, { useState } from "react";
import {
  Building2,
  CheckCircle2,
  Clock,
  Loader2,
  LogOut,
  Plus,
  Save,
  Shield,
  Trash2,
  UserPlus,
  X,
} from "lucide-react";
import {
  activateOrganization,
  createOrganization,
  createOrgUser,
  deleteOrgUser,
  leaveOrganization,
  updateOrganization,
  updateOrgUserRole,
} from "@/lib/api";
import type { OrganizationDetailOut, OrgUserOut } from "@/lib/types";

const BADGE =
  "inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded border text-[10px] font-medium";

function MemberStatus({ user }: { user: OrgUserOut }) {
  if (user.status !== "active") {
    return (
      <span
        className={`${BADGE} bg-[var(--bg-elevated)] border-[var(--border-subtle)] text-[var(--text-secondary)]`}
        title="Cadastrado, mas ainda não entrou. Ao fazer login com este e-mail, entra na organização."
      >
        <Clock className="w-2.5 h-2.5" />
        Convidado
      </span>
    );
  }
  return (
    <>
      <span
        className={`${BADGE} bg-[var(--success-soft)] border-transparent text-[var(--success)]`}
        title={user.last_login_at ? `Último acesso: ${new Date(user.last_login_at).toLocaleString("pt-BR")}` : undefined}
      >
        <CheckCircle2 className="w-2.5 h-2.5" />
        Ativo
      </span>
      {user.claude_connected === false && (
        <span
          className={`${BADGE} bg-[var(--bg-elevated)] border-[var(--border-subtle)] text-[var(--text-secondary)]`}
          title="Já entrou, mas ainda não conectou a própria conta Claude."
        >
          Claude não conectado
        </span>
      )}
      {user.claude_connected === true && (
        <span
          className={`${BADGE} bg-[var(--bg-elevated)] border-[var(--border-subtle)] text-[var(--text-secondary)]`}
          title="Conta Claude própria conectada."
        >
          Claude conectado
        </span>
      )}
    </>
  );
}

interface OrganizationModalProps {
  open: boolean;
  organization: OrganizationDetailOut | null;
  onClose: () => void;
  onOrganizationChanged: () => Promise<void> | void;
  /** Trocou a org ativa (criou, alternou ou saiu): recarrega o que depende dela. */
  onActiveOrgChanged: () => Promise<void> | void;
}

export function OrganizationModal({
  open,
  organization,
  onClose,
  onOrganizationChanged,
  onActiveOrgChanged,
}: OrganizationModalProps) {
  const [orgName, setOrgName] = useState(organization?.name || "");
  const [orgDomain, setOrgDomain] = useState(organization?.domain || "");
  const [editingOrg, setEditingOrg] = useState(false);

  const [newName, setNewName] = useState("");
  const [newEmail, setNewEmail] = useState("");
  const [newRole, setNewRole] = useState<"member" | "admin">("member");

  const [busy, setBusy] = useState(false);
  const [deletingUserId, setDeletingUserId] = useState<string | null>(null);
  const [roleUserId, setRoleUserId] = useState<string | null>(null);
  const [creatingOrg, setCreatingOrg] = useState(false);
  const [newOrgName, setNewOrgName] = useState("");
  const [newOrgDomain, setNewOrgDomain] = useState("");
  const [confirmLeave, setConfirmLeave] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [successMsg, setSuccessMsg] = useState<string | null>(null);

  if (!open) return null;

  const currentUserId = organization?.current_user?.id || null;
  const hasOrg = Boolean(organization?.id);
  const isAdmin = hasOrg && organization?.role === "admin";
  const organizations = organization?.organizations || [];
  const showCreateOrg = creatingOrg || (organization !== null && !hasOrg);

  const runOrgAction = async (
    action: () => Promise<unknown>,
    success: string,
    fallbackError: string
  ) => {
    setBusy(true);
    setErrorMsg(null);
    setSuccessMsg(null);
    try {
      await action();
      await onActiveOrgChanged();
      setSuccessMsg(success);
      return true;
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : fallbackError);
      return false;
    } finally {
      setBusy(false);
    }
  };

  const handleCreateOrg = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newOrgName.trim()) return;
    const ok = await runOrgAction(
      () =>
        createOrganization({
          name: newOrgName.trim(),
          domain: newOrgDomain.trim() || undefined,
        }),
      "Organização criada. Agora adicione as pessoas.",
      "Não foi possível criar a organização."
    );
    if (ok) {
      setCreatingOrg(false);
      setNewOrgName("");
      setNewOrgDomain("");
      setEditingOrg(false);
    }
  };

  const handleSwitchOrg = async (orgId: string) => {
    if (!orgId || orgId === organization?.id) return;
    setEditingOrg(false);
    setConfirmLeave(false);
    await runOrgAction(
      () => activateOrganization(orgId),
      "Organização ativa alterada.",
      "Não foi possível trocar de organização."
    );
  };

  const handleLeave = async () => {
    if (!confirmLeave) {
      setConfirmLeave(true);
      return;
    }
    setConfirmLeave(false);
    await runOrgAction(
      () => leaveOrganization(),
      "Você saiu da organização.",
      "Não foi possível sair da organização."
    );
  };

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

  const handleChangeRole = async (userId: string, role: "admin" | "member") => {
    setRoleUserId(userId);
    setErrorMsg(null);
    setSuccessMsg(null);
    try {
      await updateOrgUserRole(userId, role);
      await onOrganizationChanged();
      setSuccessMsg(role === "admin" ? "Membro promovido a admin." : "Admin passou a membro.");
    } catch (err) {
      setErrorMsg(
        err instanceof Error ? err.message : "Não foi possível alterar o papel."
      );
    } finally {
      setRoleUserId(null);
    }
  };

  const handleDeleteUser = async (userId: string) => {
    setDeletingUserId(userId);
    setErrorMsg(null);
    setSuccessMsg(null);
    try {
      await deleteOrgUser(userId);
      await onOrganizationChanged();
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
                Organização
              </h2>
              <p className="text-xs text-[var(--text-secondary)]">
                Quem faz parte da organização vê os projetos e recursos
                compartilhados com ela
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

          {/* Organização ativa + criar nova */}
          {organizations.length > 0 && (
            <div className="flex items-center gap-2">
              <label
                htmlFor="active-org"
                className="text-xs font-medium text-[var(--text-secondary)] shrink-0"
              >
                Organização ativa
              </label>
              <select
                id="active-org"
                value={organization?.id || ""}
                disabled={busy}
                onChange={(e) => handleSwitchOrg(e.target.value)}
                className="flex-1 min-w-0 rounded-full border border-[var(--border-subtle)] bg-[var(--bg-elevated)] px-3 py-1.5 text-xs text-[var(--text-primary)] focus:outline-none focus:border-[var(--accent)] disabled:opacity-50"
              >
                {organizations.map((org) => (
                  <option key={org.id} value={org.id}>
                    {org.name} · {org.role === "admin" ? "Admin" : "Membro"} ·{" "}
                    {org.member_count} membro(s)
                  </option>
                ))}
              </select>
              {!creatingOrg && (
                <button
                  type="button"
                  onClick={() => {
                    setCreatingOrg(true);
                    setErrorMsg(null);
                    setSuccessMsg(null);
                  }}
                  className="inline-flex items-center gap-1 rounded-full border border-[var(--border-subtle)] bg-[var(--bg-elevated)] hover:bg-[var(--bg-hover)] px-3 py-1.5 text-xs font-medium text-[var(--text-primary)] shrink-0"
                >
                  <Plus className="w-3.5 h-3.5" />
                  Nova organização
                </button>
              )}
            </div>
          )}

          {showCreateOrg && (
            <form
              onSubmit={handleCreateOrg}
              className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-4 space-y-3"
            >
              <div>
                <div className="text-sm font-semibold text-[var(--text-primary)]">
                  {hasOrg ? "Nova organização" : "Você ainda não faz parte de nenhuma organização"}
                </div>
                <p className="text-[11px] text-[var(--text-secondary)]">
                  {hasOrg
                    ? "Você será o administrador e poderá adicionar pessoas."
                    : "Crie a sua e adicione pessoas, ou peça a um administrador que adicione o seu e-mail."}
                </p>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                <input
                  type="text"
                  required
                  value={newOrgName}
                  onChange={(e) => setNewOrgName(e.target.value)}
                  placeholder="Nome da organização"
                  aria-label="Nome da organização"
                  className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-elevated)] px-3 py-2 text-xs text-[var(--text-primary)] placeholder:text-[var(--text-secondary)]/60 focus:outline-none focus:border-[var(--accent)]"
                />
                <input
                  type="text"
                  value={newOrgDomain}
                  onChange={(e) => setNewOrgDomain(e.target.value)}
                  placeholder="Domínio (opcional), ex.: empresa.com"
                  aria-label="Domínio da organização"
                  className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-elevated)] px-3 py-2 text-xs text-[var(--text-primary)] placeholder:text-[var(--text-secondary)]/60 focus:outline-none focus:border-[var(--accent)]"
                />
              </div>
              <div className="flex justify-end gap-2">
                {hasOrg && (
                  <button
                    type="button"
                    onClick={() => setCreatingOrg(false)}
                    className="rounded-full border border-[var(--border-subtle)] px-3.5 py-1.5 text-xs font-medium text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
                  >
                    Cancelar
                  </button>
                )}
                <button
                  type="submit"
                  disabled={busy || !newOrgName.trim()}
                  className="inline-flex items-center gap-1.5 rounded-full bg-[var(--accent)] hover:bg-[var(--accent-hover)] text-white dark:text-[var(--brand-navy)] px-4 py-1.5 text-xs font-medium disabled:opacity-50"
                >
                  {busy ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  ) : (
                    <Plus className="w-3.5 h-3.5" />
                  )}
                  Criar organização
                </button>
              </div>
            </form>
          )}

          {hasOrg && (
          <>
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
                    {organization?.domain ? `Domínio: ${organization.domain} • ` : ""}
                    {organization?.users.length || 0} membro(s) • Seu papel:{" "}
                    {isAdmin ? "Admin" : "Membro"}
                  </div>
                </div>
                <div className="flex items-center gap-2 shrink-0">
                <button
                  type="button"
                  onClick={handleLeave}
                  onBlur={() => setConfirmLeave(false)}
                  disabled={busy}
                  className={`inline-flex items-center gap-1 rounded-full border px-3.5 py-1.5 text-xs font-medium disabled:opacity-50 ${
                    confirmLeave
                      ? "border-[var(--danger)] bg-[var(--danger-soft)] text-[var(--danger)]"
                      : "border-[var(--border-subtle)] bg-[var(--bg-elevated)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
                  }`}
                >
                  <LogOut className="w-3.5 h-3.5" />
                  {confirmLeave ? "Confirmar saída" : "Sair"}
                </button>
                {isAdmin && (
                <button
                  type="button"
                  onClick={startEditOrg}
                  className="rounded-full border border-[var(--border-subtle)] bg-[var(--bg-elevated)] hover:bg-[var(--bg-hover)] px-3.5 py-1.5 text-xs font-medium text-[var(--text-primary)]"
                >
                  Editar
                </button>
                )}
                </div>
              </div>
            )}
          </div>

          {/* Adicionar Novo Membro */}
          {isAdmin && (
          <form
            onSubmit={handleCreateUser}
            className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-4 space-y-3"
          >
            <div className="flex items-center gap-2 text-xs font-semibold text-[var(--text-primary)]">
              <UserPlus className="w-4 h-4 text-[var(--accent)]" />
              <span>Adicionar membro</span>
            </div>
            <p className="text-[11px] text-[var(--text-secondary)] -mt-1">
              A pessoa entra na organização ao fazer login com este e-mail e
              conecta a própria conta Claude.
            </p>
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
          )}

          {/* Diretório de Membros */}
          <div className="space-y-2">
            <div className="text-xs font-semibold text-[var(--text-primary)]">
              Membros{" "}
              <span className="font-normal text-[var(--text-secondary)]">
                · Admin gerencia a organização e seus membros; membro vê e usa
                o que é compartilhado com ela
              </span>
            </div>
            <div className="rounded-2xl border border-[var(--border-subtle)] divide-y divide-[var(--border-subtle)] bg-[var(--bg-surface)] overflow-hidden">
              {!organization || organization.users.length === 0 ? (
                <div className="p-4 text-xs text-[var(--text-secondary)] text-center">
                  Nenhum membro cadastrado ainda.
                </div>
              ) : (
                organization.users.map((user) => {
                  const isMe = user.id === currentUserId;
                  const isDeleting = deletingUserId === user.id;
                  const isChangingRole = roleUserId === user.id;
                  const canManage = isAdmin && !isMe && !user.is_default;
                  return (
                    <div
                      key={user.id}
                      className="flex items-center justify-between gap-3 px-4 py-3"
                    >
                      <div className="flex items-center gap-3 min-w-0">
                        {user.picture_url ? (
                          // eslint-disable-next-line @next/next/no-img-element
                          <img
                            src={user.picture_url}
                            alt=""
                            referrerPolicy="no-referrer"
                            className="w-8 h-8 rounded-full shrink-0 object-cover"
                          />
                        ) : (
                          <div
                            className="w-8 h-8 rounded-full flex items-center justify-center text-xs font-semibold text-white shrink-0"
                            style={{
                              backgroundColor:
                                user.avatar_color || "var(--accent)",
                            }}
                          >
                            {user.name.slice(0, 2).toUpperCase()}
                          </div>
                        )}
                        <div className="min-w-0">
                          <div className="flex items-center gap-1.5 flex-wrap">
                            <span className="text-xs font-semibold text-[var(--text-primary)] truncate">
                              {user.name}
                              {isMe && (
                                <span className="font-normal text-[var(--text-secondary)]">
                                  {" "}
                                  (você)
                                </span>
                              )}
                            </span>
                            {user.role === "admin" && !canManage && (
                              <span
                                className={`${BADGE} bg-[var(--bg-elevated)] border-[var(--border-subtle)] text-[var(--text-secondary)]`}
                              >
                                <Shield className="w-2.5 h-2.5 text-[var(--accent)]" />
                                Admin
                              </span>
                            )}
                            <MemberStatus user={user} />
                          </div>
                          <div className="text-[11px] text-[var(--text-secondary)] truncate">
                            {user.email}
                          </div>
                        </div>
                      </div>

                      {canManage && (
                        <div className="flex items-center gap-2 shrink-0">
                          <select
                            value={user.role === "admin" ? "admin" : "member"}
                            disabled={isChangingRole || busy}
                            onChange={(e) =>
                              handleChangeRole(
                                user.id,
                                e.target.value as "admin" | "member"
                              )
                            }
                            aria-label={`Papel de ${user.name}`}
                            className="rounded-full border border-[var(--border-subtle)] bg-[var(--bg-elevated)] px-2.5 py-1 text-[11px] text-[var(--text-primary)] focus:outline-none focus:border-[var(--accent)] disabled:opacity-50"
                          >
                            <option value="member">Membro</option>
                            <option value="admin">Admin</option>
                          </select>
                          <button
                            type="button"
                            disabled={isDeleting || busy}
                            onClick={() => handleDeleteUser(user.id)}
                            className="p-1.5 rounded-full text-[var(--text-secondary)] hover:bg-[var(--danger-soft)] hover:text-[var(--danger)] disabled:opacity-50"
                            title="Remover da organização"
                            aria-label={`Remover ${user.name} da organização`}
                          >
                            {isDeleting ? (
                              <Loader2 className="w-3.5 h-3.5 animate-spin" />
                            ) : (
                              <Trash2 className="w-3.5 h-3.5" />
                            )}
                          </button>
                        </div>
                      )}
                    </div>
                  );
                })
              )}
            </div>
          </div>
          </>
          )}
        </div>
      </div>
    </div>
  );
}
