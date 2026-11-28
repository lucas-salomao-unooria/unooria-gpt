"use client";

import React, { useMemo, useState } from "react";
import {
  AlertCircle,
  ArrowLeft,
  Building2,
  CheckCircle2,
  FileJson2,
  FolderKanban,
  Globe,
  Info,
  KeyRound,
  Loader2,
  LogOut,
  Pencil,
  Plug,
  Plus,
  RefreshCw,
  Search,
  Server,
  Terminal,
  Trash2,
  Wifi,
  X,
} from "lucide-react";
import {
  createCustomMcp,
  deleteCustomMcp,
  importCustomMcpsJson,
  loginOrgMcp,
  logoutOrgMcp,
  testCustomMcp,
  toggleCustomMcp,
  toggleOrgMcp,
  updateCustomMcp,
  updateOrgMcpSettings,
} from "@/lib/api";
import type {
  CustomMcpServerOut,
  McpActionResponse,
  McpOverviewOut,
  McpScope,
  McpTransport,
  OrgMcpServerOut,
  ProjectSummaryOut,
} from "@/lib/types";

interface McpManagerViewProps {
  overview: McpOverviewOut | null;
  loading: boolean;
  projects: ProjectSummaryOut[];
  onRefresh: (forceRefresh?: boolean) => Promise<void>;
  onOverviewChange: (next: McpOverviewOut) => void;
  onBackToChat: () => void;
}

type McpTab = "org" | "custom";
type OrgFilter = "all" | "connected" | "needs-auth" | "plugin";

interface BannerState {
  type: "success" | "info" | "error";
  text: string;
}

function parseKeyValueLines(
  text: string,
  separator: ":" | "="
): Record<string, string> {
  const trimmed = text.trim();
  if (!trimmed) return {};
  if (trimmed.startsWith("{")) {
    const parsed = JSON.parse(trimmed) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      throw new Error("O JSON deve ser um objeto chave-valor.");
    }
    const out: Record<string, string> = {};
    for (const [k, v] of Object.entries(parsed)) {
      if (k.trim()) {
        out[k.trim()] = v === null || v === undefined ? "" : String(v);
      }
    }
    return out;
  }

  const out: Record<string, string> = {};
  const lines = trimmed.split(/\r?\n/);
  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) continue;
    let idx = line.indexOf(separator);
    if (idx === -1 && separator === ":") {
      idx = line.indexOf("=");
    }
    if (idx <= 0) {
      throw new Error(
        `Linha inválida "${line}". Use o formato ${
          separator === ":" ? "Chave: Valor" : "CHAVE=VALOR"
        } ou JSON.`
      );
    }
    const key = line.slice(0, idx).trim();
    const val = line.slice(idx + 1).trim();
    if (key) {
      out[key] = val;
    }
  }
  return out;
}

function formatKeyValueLines(
  obj: Record<string, string> | undefined | null,
  separator: ": " | "="
): string {
  if (!obj) return "";
  return Object.entries(obj)
    .map(([k, v]) => `${k}${separator}${v}`)
    .join("\n");
}

function parseArgsInput(text: string): string[] {
  const trimmed = text.trim();
  if (!trimmed) return [];
  if (trimmed.includes("\n")) {
    return trimmed
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter(Boolean);
  }
  const tokens: string[] = [];
  const regex = /"([^"]*)"|'([^']*)'|(\S+)/g;
  let match: RegExpExecArray | null;
  while ((match = regex.exec(trimmed)) !== null) {
    tokens.push(match[1] ?? match[2] ?? match[3]);
  }
  return tokens;
}

function getOrgStatusBadge(status: OrgMcpServerOut["status"]): {
  label: string;
  className: string;
} {
  switch (status) {
    case "connected":
      return {
        label: "Conectado",
        className: "bg-[var(--success-soft)] text-[var(--success)]",
      };
    case "needs-auth":
      return {
        label: "Requer autenticação",
        className: "bg-[var(--warning-soft)] text-[var(--warning)]",
      };
    case "failed":
      return {
        label: "Falha",
        className: "bg-[var(--danger-soft)] text-[var(--danger)]",
      };
    case "not-configured":
      return {
        label: "Não configurado",
        className:
          "bg-[var(--bg-elevated)] text-[var(--text-secondary)] border border-[var(--border-subtle)]",
      };
    default:
      return {
        label: "Desconhecido",
        className:
          "bg-[var(--bg-elevated)] text-[var(--text-secondary)] border border-[var(--border-subtle)]",
      };
  }
}

function getSourceBadge(source: OrgMcpServerOut["source"]): {
  label: string;
  className: string;
} {
  if (source === "plugin") {
    return {
      label: "Plugin",
      className: "bg-[var(--accent-soft)] text-[var(--accent)]",
    };
  }
  if (source === "cli") {
    return {
      label: "CLI",
      className:
        "bg-[var(--bg-elevated)] text-[var(--text-secondary)] border border-[var(--border-subtle)]",
    };
  }
  return {
    label: "claude.ai",
    className:
      "bg-[var(--bg-elevated)] text-[var(--text-primary)] border border-[var(--border-subtle)]",
  };
}

function getTransportBadge(transport: McpTransport): {
  label: string;
  className: string;
} {
  switch (transport) {
    case "http":
      return {
        label: "HTTP",
        className: "bg-[var(--accent-soft)] text-[var(--accent)]",
      };
    case "sse":
      return {
        label: "SSE",
        className: "bg-[var(--warning-soft)] text-[var(--warning)]",
      };
    case "stdio":
      return {
        label: "Stdio",
        className: "bg-[var(--success-soft)] text-[var(--success)]",
      };
  }
}

function ToggleSwitch({
  checked,
  disabled,
  onChange,
  label,
}: {
  checked: boolean;
  disabled?: boolean;
  onChange: () => void;
  label: string;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      disabled={disabled}
      onClick={onChange}
      className={`relative inline-flex h-6 w-11 shrink-0 items-center rounded-full transition-colors focus:outline-none disabled:opacity-50 ${
        checked
          ? "bg-[var(--accent)]"
          : "bg-[var(--border-subtle)] dark:bg-[#444746]"
      }`}
    >
      <span
        className={`inline-block h-4 w-4 transform rounded-full bg-white shadow-xs transition-transform ${
          checked ? "translate-x-6" : "translate-x-1"
        }`}
      />
    </button>
  );
}

const SAMPLE_IMPORT_JSON = `{
  "mcpServers": {
    "meu-servidor-http": {
      "type": "http",
      "url": "https://api.exemplo.com/mcp",
      "headers": {
        "Authorization": "Bearer SEU_TOKEN"
      }
    },
    "filesystem-local": {
      "command": "npx",
      "args": ["-y", "@modelcontextprotocol/server-filesystem", "/tmp"]
    }
  }
}`;

export function McpManagerView({
  overview,
  loading,
  projects,
  onRefresh,
  onOverviewChange,
  onBackToChat,
}: McpManagerViewProps) {
  const [activeTab, setActiveTab] = useState<McpTab>("org");
  const [banner, setBanner] = useState<BannerState | null>(null);
  const [togglingOrgGlobal, setTogglingOrgGlobal] = useState(false);

  // Aba Organização
  const [orgSearch, setOrgSearch] = useState("");
  const [orgFilter, setOrgFilter] = useState<OrgFilter>("all");
  const [busyOrgName, setBusyOrgName] = useState<string | null>(null);

  // Aba Customizados
  const [busyCustomId, setBusyCustomId] = useState<string | null>(null);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [testResults, setTestResults] = useState<
    Record<string, McpActionResponse>
  >({});

  // Modal Adicionar / Editar MCP Customizado
  const [editorOpen, setEditorOpen] = useState(false);
  const [editingServer, setEditingServer] =
    useState<CustomMcpServerOut | null>(null);
  const [formName, setFormName] = useState("");
  const [formDescription, setFormDescription] = useState("");
  const [formTransport, setFormTransport] = useState<McpTransport>("http");
  const [formScope, setFormScope] = useState<McpScope>("organization");
  const [formProjectId, setFormProjectId] = useState("");
  const [formUrl, setFormUrl] = useState("");
  const [formHeadersText, setFormHeadersText] = useState("");
  const [formCommand, setFormCommand] = useState("");
  const [formArgsText, setFormArgsText] = useState("");
  const [formEnvText, setFormEnvText] = useState("");
  const [formEnabled, setFormEnabled] = useState(true);
  const [formSaving, setFormSaving] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);

  // Modal Importar JSON
  const [importOpen, setImportOpen] = useState(false);
  const [importJsonText, setImportJsonText] = useState("");
  const [importScope, setImportScope] = useState<McpScope>("organization");
  const [importProjectId, setImportProjectId] = useState("");
  const [importSaving, setImportSaving] = useState(false);
  const [importError, setImportError] = useState<string | null>(null);

  const orgServers = useMemo(
    () => overview?.org_servers ?? [],
    [overview?.org_servers]
  );
  const customServers = useMemo(
    () => overview?.custom_servers ?? [],
    [overview?.custom_servers]
  );
  const useOrgMcps = overview?.use_org_mcps ?? true;

  const projectNamesMap = useMemo(() => {
    const map = new Map<string, string>();
    for (const p of projects) {
      map.set(p.id, p.name);
    }
    return map;
  }, [projects]);

  const filteredOrgServers = useMemo(() => {
    const q = orgSearch.trim().toLowerCase();
    return orgServers.filter((srv) => {
      if (orgFilter === "connected" && srv.status !== "connected") {
        return false;
      }
      if (orgFilter === "needs-auth" && srv.status !== "needs-auth") {
        return false;
      }
      if (orgFilter === "plugin" && srv.source !== "plugin") {
        return false;
      }
      if (!q) return true;
      return (
        srv.display_name.toLowerCase().includes(q) ||
        srv.name.toLowerCase().includes(q) ||
        (srv.url || "").toLowerCase().includes(q) ||
        (srv.status_detail || "").toLowerCase().includes(q)
      );
    });
  }, [orgServers, orgSearch, orgFilter]);

  const orgCounts = useMemo(() => {
    let connected = 0;
    let needsAuth = 0;
    let plugins = 0;
    for (const s of orgServers) {
      if (s.status === "connected") connected += 1;
      if (s.status === "needs-auth") needsAuth += 1;
      if (s.source === "plugin") plugins += 1;
    }
    return {
      all: orgServers.length,
      connected,
      needsAuth,
      plugins,
    };
  }, [orgServers]);

  const handleToggleGlobalOrg = async () => {
    if (!overview || togglingOrgGlobal) return;
    const nextValue = !overview.use_org_mcps;
    setTogglingOrgGlobal(true);
    setBanner(null);
    onOverviewChange({ ...overview, use_org_mcps: nextValue });
    try {
      const updated = await updateOrgMcpSettings(nextValue);
      onOverviewChange(updated);
      setBanner({
        type: "success",
        text: nextValue
          ? "MCPs da organização (claude.ai) habilitados para o agente."
          : "MCPs da organização (claude.ai) desabilitados globalmente.",
      });
    } catch (err) {
      onOverviewChange(overview);
      setBanner({
        type: "error",
        text:
          err instanceof Error
            ? err.message
            : "Não foi possível atualizar a configuração global de MCPs.",
      });
    } finally {
      setTogglingOrgGlobal(false);
    }
  };

  const handleToggleOrgServer = async (srv: OrgMcpServerOut) => {
    if (!overview || busyOrgName) return;
    const nextEnabled = !srv.enabled;
    setBusyOrgName(srv.name);
    setBanner(null);

    const optimistic: McpOverviewOut = {
      ...overview,
      org_servers: overview.org_servers.map((item) =>
        item.name === srv.name ? { ...item, enabled: nextEnabled } : item
      ),
    };
    onOverviewChange(optimistic);

    try {
      const res = await toggleOrgMcp(srv.name, nextEnabled);
      onOverviewChange({
        ...optimistic,
        org_servers: optimistic.org_servers.map((item) =>
          item.name === res.name ? { ...item, enabled: res.enabled } : item
        ),
      });
    } catch (err) {
      onOverviewChange(overview);
      setBanner({
        type: "error",
        text:
          err instanceof Error
            ? err.message
            : `Falha ao alterar o estado de ${srv.display_name}.`,
      });
    } finally {
      setBusyOrgName(null);
    }
  };

  const handleLoginOrgServer = async (srv: OrgMcpServerOut) => {
    setBusyOrgName(srv.name);
    setBanner(null);
    try {
      const res = await loginOrgMcp(srv.name);
      setBanner({
        type: res.ok ? "info" : "error",
        text: res.ok
          ? `${res.message ? res.message + " " : ""}Conclua a autenticação OAuth de "${srv.display_name}" no navegador ou terminal e depois clique em "Sincronizar Status".`
          : res.message || `Não foi possível iniciar o login para ${srv.display_name}.`,
      });
    } catch (err) {
      setBanner({
        type: "error",
        text:
          err instanceof Error
            ? err.message
            : `Erro ao iniciar autenticação OAuth para ${srv.display_name}.`,
      });
    } finally {
      setBusyOrgName(null);
    }
  };

  const handleLogoutOrgServer = async (srv: OrgMcpServerOut) => {
    setBusyOrgName(srv.name);
    setBanner(null);
    try {
      const res = await logoutOrgMcp(srv.name);
      setBanner({
        type: res.ok ? "success" : "error",
        text:
          res.message ||
          (res.ok
            ? `Sessão de "${srv.display_name}" desconectada.`
            : `Não foi possível desconectar "${srv.display_name}".`),
      });
      if (res.ok) {
        await onRefresh(true);
      }
    } catch (err) {
      setBanner({
        type: "error",
        text:
          err instanceof Error
            ? err.message
            : `Erro ao desconectar ${srv.display_name}.`,
      });
    } finally {
      setBusyOrgName(null);
    }
  };

  const openCreateModal = () => {
    setEditingServer(null);
    setFormName("");
    setFormDescription("");
    setFormTransport("http");
    setFormScope("organization");
    setFormProjectId(projects[0]?.id || "");
    setFormUrl("");
    setFormHeadersText("");
    setFormCommand("");
    setFormArgsText("");
    setFormEnvText("");
    setFormEnabled(true);
    setFormError(null);
    setEditorOpen(true);
  };

  const openEditModal = (srv: CustomMcpServerOut) => {
    setEditingServer(srv);
    setFormName(srv.name);
    setFormDescription(srv.description || "");
    setFormTransport(srv.transport);
    setFormScope(srv.scope);
    setFormProjectId(srv.project_id || projects[0]?.id || "");
    setFormUrl(srv.url || "");
    setFormHeadersText(formatKeyValueLines(srv.headers, ": "));
    setFormCommand(srv.command || "");
    setFormArgsText((srv.args || []).join("\n"));
    setFormEnvText(formatKeyValueLines(srv.env, "="));
    setFormEnabled(srv.enabled);
    setFormError(null);
    setEditorOpen(true);
  };

  const handleSaveCustomMcp = async (e: React.FormEvent) => {
    e.preventDefault();
    setFormError(null);

    const trimmedName = formName.trim();
    if (!trimmedName) {
      setFormError("Informe um nome para o servidor MCP.");
      return;
    }

    if (formScope === "project" && !formProjectId) {
      setFormError("Selecione o projeto para este servidor MCP.");
      return;
    }

    let headers: Record<string, string> = {};
    let env: Record<string, string> = {};
    let args: string[] = [];

    try {
      if (formTransport === "http" || formTransport === "sse") {
        if (!formUrl.trim()) {
          setFormError("Informe a URL do servidor MCP.");
          return;
        }
        headers = parseKeyValueLines(formHeadersText, ":");
      } else {
        if (!formCommand.trim()) {
          setFormError("Informe o comando para execução (ex.: npx, uvx, python).");
          return;
        }
        args = parseArgsInput(formArgsText);
        env = parseKeyValueLines(formEnvText, "=");
      }
    } catch (err) {
      setFormError(
        err instanceof Error ? err.message : "Erro ao validar campos."
      );
      return;
    }

    setFormSaving(true);
    try {
      const payload = {
        name: trimmedName,
        description: formDescription.trim(),
        transport: formTransport,
        url: formTransport === "stdio" ? null : formUrl.trim(),
        command: formTransport === "stdio" ? formCommand.trim() : null,
        args: formTransport === "stdio" ? args : [],
        headers: formTransport === "stdio" ? {} : headers,
        env: formTransport === "stdio" ? env : {},
        scope: formScope,
        project_id: formScope === "project" ? formProjectId : null,
        enabled: formEnabled,
      };

      if (editingServer) {
        const updated = await updateCustomMcp(editingServer.id, payload);
        if (overview) {
          onOverviewChange({
            ...overview,
            custom_servers: overview.custom_servers.map((item) =>
              item.id === updated.id ? updated : item
            ),
          });
        } else {
          await onRefresh(false);
        }
        setBanner({
          type: "success",
          text: `Servidor MCP "${updated.name}" atualizado com sucesso.`,
        });
      } else {
        const created = await createCustomMcp(payload);
        if (overview) {
          onOverviewChange({
            ...overview,
            custom_servers: [created, ...overview.custom_servers],
          });
        } else {
          await onRefresh(false);
        }
        setBanner({
          type: "success",
          text: `Servidor MCP "${created.name}" adicionado com sucesso.`,
        });
      }

      setEditorOpen(false);
    } catch (err) {
      setFormError(
        err instanceof Error
          ? err.message
          : "Não foi possível salvar o servidor MCP."
      );
    } finally {
      setFormSaving(false);
    }
  };

  const handleToggleCustomServer = async (srv: CustomMcpServerOut) => {
    if (!overview || busyCustomId) return;
    const nextEnabled = !srv.enabled;
    setBusyCustomId(srv.id);
    setBanner(null);

    const optimistic: McpOverviewOut = {
      ...overview,
      custom_servers: overview.custom_servers.map((item) =>
        item.id === srv.id ? { ...item, enabled: nextEnabled } : item
      ),
    };
    onOverviewChange(optimistic);

    try {
      const updated = await toggleCustomMcp(srv.id, nextEnabled);
      onOverviewChange({
        ...optimistic,
        custom_servers: optimistic.custom_servers.map((item) =>
          item.id === updated.id ? updated : item
        ),
      });
    } catch (err) {
      onOverviewChange(overview);
      setBanner({
        type: "error",
        text:
          err instanceof Error
            ? err.message
            : `Não foi possível alterar "${srv.name}".`,
      });
    } finally {
      setBusyCustomId(null);
    }
  };

  const handleTestCustomServer = async (srv: CustomMcpServerOut) => {
    setBusyCustomId(srv.id);
    try {
      const res = await testCustomMcp(srv.id);
      setTestResults((prev) => ({ ...prev, [srv.id]: res }));
    } catch (err) {
      setTestResults((prev) => ({
        ...prev,
        [srv.id]: {
          ok: false,
          message:
            err instanceof Error
              ? err.message
              : "Falha ao testar conexão com o servidor MCP.",
        },
      }));
    } finally {
      setBusyCustomId(null);
    }
  };

  const handleDeleteCustomServer = async (srv: CustomMcpServerOut) => {
    setBusyCustomId(srv.id);
    setBanner(null);
    try {
      await deleteCustomMcp(srv.id);
      setConfirmDeleteId(null);
      if (overview) {
        onOverviewChange({
          ...overview,
          custom_servers: overview.custom_servers.filter(
            (item) => item.id !== srv.id
          ),
        });
      } else {
        await onRefresh(false);
      }
      setBanner({
        type: "success",
        text: `Servidor MCP "${srv.name}" excluído.`,
      });
    } catch (err) {
      setBanner({
        type: "error",
        text:
          err instanceof Error
            ? err.message
            : `Não foi possível excluir "${srv.name}".`,
      });
    } finally {
      setBusyCustomId(null);
    }
  };

  const openImportModal = () => {
    setImportJsonText("");
    setImportScope("organization");
    setImportProjectId(projects[0]?.id || "");
    setImportError(null);
    setImportOpen(true);
  };

  const handleImportJson = async (e: React.FormEvent) => {
    e.preventDefault();
    setImportError(null);

    const raw = importJsonText.trim();
    if (!raw) {
      setImportError("Cole a configuração JSON dos servidores MCP.");
      return;
    }

    try {
      const parsed = JSON.parse(raw) as unknown;
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
        setImportError("O JSON deve ser um objeto válido.");
        return;
      }
    } catch {
      setImportError("JSON inválido. Verifique a sintaxe e tente novamente.");
      return;
    }

    if (importScope === "project" && !importProjectId) {
      setImportError("Selecione um projeto de destino para a importação.");
      return;
    }

    setImportSaving(true);
    try {
      const imported = await importCustomMcpsJson({
        json_text: raw,
        scope: importScope,
        project_id: importScope === "project" ? importProjectId : null,
      });
      await onRefresh(false);
      setImportOpen(false);
      setActiveTab("custom");
      setBanner({
        type: "success",
        text:
          imported.length === 1
            ? `1 servidor MCP importado com sucesso (${imported[0].name}).`
            : `${imported.length} servidores MCP importados com sucesso.`,
      });
    } catch (err) {
      setImportError(
        err instanceof Error
          ? err.message
          : "Não foi possível importar os servidores do JSON."
      );
    } finally {
      setImportSaving(false);
    }
  };

  return (
    <div className="flex-1 min-h-0 overflow-y-auto bg-[var(--bg-app)] text-[var(--text-primary)]">
      <div className="max-w-5xl mx-auto px-4 sm:px-6 py-6 space-y-6">
        {/* Cabeçalho */}
        <div className="rounded-3xl bg-[var(--bg-surface)] border border-[var(--border-subtle)] p-5 sm:p-6">
          <div className="flex flex-col lg:flex-row lg:items-center lg:justify-between gap-4">
            <div className="space-y-1.5 min-w-0">
              <div className="flex items-center gap-2.5">
                <button
                  type="button"
                  onClick={onBackToChat}
                  className="p-1.5 rounded-full text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] transition-colors"
                  title="Voltar para a conversa"
                >
                  <ArrowLeft className="w-4 h-4" />
                </button>
                <div className="w-9 h-9 rounded-2xl bg-[var(--accent-soft)] flex items-center justify-center shrink-0">
                  <Plug className="w-4.5 h-4.5 text-[var(--accent)]" />
                </div>
                <div className="min-w-0">
                  <h1 className="font-[family-name:var(--font-display)] text-lg sm:text-xl font-semibold tracking-tight">
                    Servidores MCP
                  </h1>
                </div>
              </div>
              <p className="text-xs sm:text-sm text-[var(--text-secondary)] leading-relaxed pl-0 sm:pl-9">
                O agente utiliza tanto os conectores autenticados da organização{" "}
                <code className="px-1.5 py-0.5 rounded bg-[var(--bg-elevated)] border border-[var(--border-subtle)] text-[11px] font-mono">
                  claude.ai
                </code>{" "}
                quanto seus servidores MCP customizados (HTTP, SSE ou Stdio).
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-3 shrink-0">
              {/* Switch Global Organização */}
              <div className="flex items-center gap-3 rounded-2xl bg-[var(--bg-elevated)] border border-[var(--border-subtle)] px-3.5 py-2">
                <div className="text-left">
                  <div className="text-xs font-semibold text-[var(--text-primary)]">
                    Usar MCPs da Organização (claude.ai)
                  </div>
                  <div className="text-[11px] text-[var(--text-secondary)]">
                    {useOrgMcps ? "Habilitado nas conversas" : "Desabilitado"}
                  </div>
                </div>
                <ToggleSwitch
                  checked={useOrgMcps}
                  disabled={!overview || togglingOrgGlobal}
                  onChange={handleToggleGlobalOrg}
                  label="Usar MCPs da Organização (claude.ai)"
                />
              </div>

              {/* Botão Sincronizar Status */}
              <button
                type="button"
                onClick={() => void onRefresh(true)}
                disabled={loading}
                className="inline-flex items-center gap-2 rounded-full bg-[var(--bg-elevated)] hover:bg-[var(--bg-hover)] border border-[var(--border-subtle)] px-4 py-2 text-xs font-semibold text-[var(--text-primary)] transition-colors disabled:opacity-60"
              >
                <RefreshCw
                  className={`w-3.5 h-3.5 text-[var(--accent)] ${
                    loading ? "animate-spin" : ""
                  }`}
                />
                <span>Sincronizar Status</span>
              </button>
            </div>
          </div>

          {overview?.cached_at && (
            <div className="mt-3 pt-3 border-t border-[var(--border-subtle)]/70 flex items-center justify-between text-[11px] text-[var(--text-secondary)]">
              <span>
                Última sincronização:{" "}
                {new Date(overview.cached_at).toLocaleString("pt-BR")}
              </span>
              <span>
                {orgServers.length} da organização • {customServers.length}{" "}
                customizados
              </span>
            </div>
          )}
        </div>

        {/* Banner de feedback */}
        {banner && (
          <div
            className={`rounded-2xl px-4 py-3 text-xs font-medium flex items-start justify-between gap-3 border ${
              banner.type === "error"
                ? "bg-[var(--danger-soft)] text-[var(--danger)] border-[var(--danger)]/25"
                : banner.type === "success"
                ? "bg-[var(--success-soft)] text-[var(--success)] border-[var(--success)]/25"
                : "bg-[var(--accent-soft)] text-[var(--accent)] border-[var(--accent)]/25"
            }`}
          >
            <div className="flex items-start gap-2.5 min-w-0">
              {banner.type === "error" ? (
                <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
              ) : banner.type === "success" ? (
                <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5" />
              ) : (
                <Info className="w-4 h-4 shrink-0 mt-0.5" />
              )}
              <span className="leading-relaxed">{banner.text}</span>
            </div>
            <button
              type="button"
              onClick={() => setBanner(null)}
              className="p-0.5 rounded-full hover:bg-black/10 shrink-0"
              aria-label="Fechar aviso"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
        )}

        {/* Abas principais */}
        <div className="flex items-center gap-2 border-b border-[var(--border-subtle)] pb-1">
          <button
            type="button"
            onClick={() => setActiveTab("org")}
            className={`inline-flex items-center gap-2 rounded-full px-4 py-2 text-xs sm:text-sm font-semibold transition-colors ${
              activeTab === "org"
                ? "bg-[var(--bg-active-nav)] text-[var(--text-primary)]"
                : "text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
            }`}
          >
            <Building2 className="w-4 h-4 text-[var(--accent)]" />
            <span>MCPs da Organização (claude.ai)</span>
            <span className="px-2 py-0.5 rounded-full text-[11px] bg-[var(--bg-elevated)] border border-[var(--border-subtle)] text-[var(--text-secondary)]">
              {orgServers.length}
            </span>
          </button>

          <button
            type="button"
            onClick={() => setActiveTab("custom")}
            className={`inline-flex items-center gap-2 rounded-full px-4 py-2 text-xs sm:text-sm font-semibold transition-colors ${
              activeTab === "custom"
                ? "bg-[var(--bg-active-nav)] text-[var(--text-primary)]"
                : "text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
            }`}
          >
            <Server className="w-4 h-4 text-[var(--accent)]" />
            <span>MCPs Customizados</span>
            <span className="px-2 py-0.5 rounded-full text-[11px] bg-[var(--bg-elevated)] border border-[var(--border-subtle)] text-[var(--text-secondary)]">
              {customServers.length}
            </span>
          </button>
        </div>

        {/* Conteúdo da Aba 1: Organização */}
        {activeTab === "org" ? (
          <div className="space-y-4">
            {!useOrgMcps && (
              <div className="rounded-2xl bg-[var(--warning-soft)] border border-[var(--warning)]/30 px-4 py-3 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2 text-xs text-[var(--warning)]">
                <div className="flex items-center gap-2">
                  <AlertCircle className="w-4 h-4 shrink-0" />
                  <span>
                    Os MCPs da organização estão desativados globalmente. Ative
                    a chave no cabeçalho para que o agente utilize estes
                    conectores.
                  </span>
                </div>
                <button
                  type="button"
                  onClick={handleToggleGlobalOrg}
                  disabled={togglingOrgGlobal}
                  className="self-start sm:self-auto px-3 py-1 rounded-full bg-[var(--warning)] text-white font-semibold text-[11px] hover:opacity-90 transition-opacity"
                >
                  Reativar agora
                </button>
              </div>
            )}

            {/* Barra de busca e filtros */}
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div className="relative flex-1 max-w-md">
                <Search className="w-4 h-4 text-[var(--text-secondary)] absolute left-3.5 top-1/2 -translate-y-1/2" />
                <input
                  type="text"
                  value={orgSearch}
                  onChange={(e) => setOrgSearch(e.target.value)}
                  placeholder="Buscar conectores por nome ou URL..."
                  className="w-full rounded-full bg-[var(--bg-surface)] border border-[var(--border-subtle)] pl-10 pr-4 py-2 text-xs sm:text-sm text-[var(--text-primary)] placeholder:text-[var(--text-secondary)]/70 focus:outline-none focus:border-[var(--accent)]"
                />
              </div>

              <div className="flex items-center gap-1.5 flex-wrap">
                {(
                  [
                    { id: "all", label: `Todos (${orgCounts.all})` },
                    {
                      id: "connected",
                      label: `Conectados (${orgCounts.connected})`,
                    },
                    {
                      id: "needs-auth",
                      label: `Requer Login (${orgCounts.needsAuth})`,
                    },
                    { id: "plugin", label: `Plugins (${orgCounts.plugins})` },
                  ] as const
                ).map((item) => (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => setOrgFilter(item.id)}
                    className={`rounded-full px-3 py-1.5 text-xs font-medium border transition-colors ${
                      orgFilter === item.id
                        ? "bg-[var(--accent-soft)] border-[var(--accent)]/40 text-[var(--accent)]"
                        : "bg-[var(--bg-surface)] border-[var(--border-subtle)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                    }`}
                  >
                    {item.label}
                  </button>
                ))}
              </div>
            </div>

            {/* Lista de conectores da organização */}
            {loading && !overview ? (
              <div className="rounded-3xl bg-[var(--bg-surface)] border border-[var(--border-subtle)] p-10 flex flex-col items-center justify-center gap-3 text-sm text-[var(--text-secondary)]">
                <Loader2 className="w-6 h-6 animate-spin text-[var(--accent)]" />
                <span>Carregando conectores da organização...</span>
              </div>
            ) : filteredOrgServers.length === 0 ? (
              <div className="rounded-3xl bg-[var(--bg-surface)] border border-[var(--border-subtle)] p-10 text-center space-y-2">
                <Globe className="w-8 h-8 text-[var(--text-secondary)]/60 mx-auto" />
                <div className="text-sm font-semibold text-[var(--text-primary)]">
                  Nenhum conector encontrado
                </div>
                <p className="text-xs text-[var(--text-secondary)] max-w-md mx-auto">
                  {orgServers.length === 0
                    ? "Nenhum servidor MCP da organização (claude.ai) foi detectado. Verifique sua assinatura Claude ou clique em Sincronizar Status."
                    : "Tente ajustar o termo de busca ou o filtro selecionado."}
                </p>
              </div>
            ) : (
              <div className="space-y-2.5">
                {filteredOrgServers.map((srv) => {
                  const statusBadge = getOrgStatusBadge(srv.status);
                  const sourceBadge = getSourceBadge(srv.source);
                  const isBusy = busyOrgName === srv.name;

                  return (
                    <div
                      key={srv.name}
                      className={`rounded-2xl bg-[var(--bg-surface)] border border-[var(--border-subtle)] p-4 transition-colors ${
                        !useOrgMcps ? "opacity-75" : ""
                      }`}
                    >
                      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                        <div className="min-w-0 flex-1 space-y-1.5">
                          <div className="flex items-center gap-2 flex-wrap">
                            <span className="text-sm font-semibold text-[var(--text-primary)] truncate">
                              {srv.display_name || srv.name}
                            </span>
                            <span
                              className={`px-2 py-0.5 rounded-full text-[11px] font-semibold ${sourceBadge.className}`}
                            >
                              {sourceBadge.label}
                            </span>
                            <span
                              className={`px-2 py-0.5 rounded-full text-[11px] font-semibold ${statusBadge.className}`}
                            >
                              {statusBadge.label}
                            </span>
                          </div>

                          <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-[var(--text-secondary)]">
                            {srv.name !== srv.display_name && (
                              <span className="font-mono text-[11px] opacity-80">
                                {srv.name}
                              </span>
                            )}
                            {srv.url && (
                              <span
                                className="truncate max-w-md font-mono text-[11px]"
                                title={srv.url}
                              >
                                {srv.url}
                              </span>
                            )}
                          </div>

                          {srv.status_detail && (
                            <p className="text-xs text-[var(--text-secondary)]/90">
                              {srv.status_detail}
                            </p>
                          )}
                        </div>

                        <div className="flex items-center gap-2.5 shrink-0">
                          {srv.status === "needs-auth" && (
                            <button
                              type="button"
                              onClick={() => handleLoginOrgServer(srv)}
                              disabled={isBusy}
                              className="inline-flex items-center gap-1.5 rounded-full bg-[var(--accent)] hover:bg-[var(--accent-hover)] text-white dark:text-[var(--brand-navy)] px-3.5 py-1.5 text-xs font-semibold transition-colors disabled:opacity-50"
                            >
                              {isBusy ? (
                                <Loader2 className="w-3.5 h-3.5 animate-spin" />
                              ) : (
                                <KeyRound className="w-3.5 h-3.5" />
                              )}
                              <span>Autenticar (OAuth)</span>
                            </button>
                          )}

                          {srv.status === "connected" && (
                            <button
                              type="button"
                              onClick={() => handleLogoutOrgServer(srv)}
                              disabled={isBusy}
                              className="inline-flex items-center gap-1.5 rounded-full bg-[var(--bg-elevated)] hover:bg-[var(--danger-soft)] hover:text-[var(--danger)] border border-[var(--border-subtle)] px-3 py-1.5 text-xs font-medium text-[var(--text-secondary)] transition-colors disabled:opacity-50"
                            >
                              {isBusy ? (
                                <Loader2 className="w-3.5 h-3.5 animate-spin" />
                              ) : (
                                <LogOut className="w-3.5 h-3.5" />
                              )}
                              <span>Desconectar</span>
                            </button>
                          )}

                          <div className="flex items-center gap-2 pl-1">
                            <span className="text-[11px] text-[var(--text-secondary)]">
                              {srv.enabled ? "Ativo" : "Inativo"}
                            </span>
                            <ToggleSwitch
                              checked={srv.enabled}
                              disabled={isBusy}
                              onChange={() => handleToggleOrgServer(srv)}
                              label={`Alternar ${srv.display_name}`}
                            />
                          </div>
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        ) : (
          /* Conteúdo da Aba 2: MCPs Customizados */
          <div className="space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="text-xs sm:text-sm text-[var(--text-secondary)]">
                Configure servidores MCP próprios por organização ou
                vinculados a um projeto específico.
              </div>

              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={openImportModal}
                  className="inline-flex items-center gap-1.5 rounded-full bg-[var(--bg-surface)] hover:bg-[var(--bg-hover)] border border-[var(--border-subtle)] px-4 py-2 text-xs font-semibold text-[var(--text-primary)] transition-colors"
                >
                  <FileJson2 className="w-3.5 h-3.5 text-[var(--accent)]" />
                  <span>Importar JSON (mcpServers)</span>
                </button>
                <button
                  type="button"
                  onClick={openCreateModal}
                  className="inline-flex items-center gap-1.5 rounded-full bg-[var(--accent)] hover:bg-[var(--accent-hover)] text-white dark:text-[var(--brand-navy)] px-4 py-2 text-xs font-semibold transition-colors shadow-xs"
                >
                  <Plus className="w-3.5 h-3.5" />
                  <span>Adicionar MCP</span>
                </button>
              </div>
            </div>

            {loading && !overview ? (
              <div className="rounded-3xl bg-[var(--bg-surface)] border border-[var(--border-subtle)] p-10 flex flex-col items-center justify-center gap-3 text-sm text-[var(--text-secondary)]">
                <Loader2 className="w-6 h-6 animate-spin text-[var(--accent)]" />
                <span>Carregando servidores MCP customizados...</span>
              </div>
            ) : customServers.length === 0 ? (
              <div className="rounded-3xl bg-[var(--bg-surface)] border border-[var(--border-subtle)] p-10 text-center space-y-3">
                <Server className="w-8 h-8 text-[var(--text-secondary)]/60 mx-auto" />
                <div className="text-sm font-semibold text-[var(--text-primary)]">
                  Nenhum servidor MCP customizado cadastrado
                </div>
                <p className="text-xs text-[var(--text-secondary)] max-w-md mx-auto">
                  Adicione endpoints HTTP/SSE, processos locais via Stdio ou
                  importe diretamente um JSON no formato padrão{" "}
                  <code className="font-mono">mcpServers</code>.
                </p>
                <div className="pt-1 flex items-center justify-center gap-2">
                  <button
                    type="button"
                    onClick={openCreateModal}
                    className="inline-flex items-center gap-1.5 rounded-full bg-[var(--accent)] hover:bg-[var(--accent-hover)] text-white dark:text-[var(--brand-navy)] px-4 py-2 text-xs font-semibold"
                  >
                    <Plus className="w-3.5 h-3.5" />
                    <span>Adicionar primeiro MCP</span>
                  </button>
                </div>
              </div>
            ) : (
              <div className="space-y-3">
                {customServers.map((srv) => {
                  const transportBadge = getTransportBadge(srv.transport);
                  const isBusy = busyCustomId === srv.id;
                  const isConfirmingDelete = confirmDeleteId === srv.id;
                  const testResult = testResults[srv.id];
                  const scopeLabel =
                    srv.scope === "project"
                      ? (srv.project_id &&
                          projectNamesMap.get(srv.project_id)) ||
                        "Projeto"
                      : "Organização";
                  const summaryEndpoint =
                    srv.transport === "stdio"
                      ? [srv.command, ...(srv.args || [])]
                          .filter(Boolean)
                          .join(" ")
                      : srv.url || "";

                  return (
                    <div
                      key={srv.id}
                      className="rounded-2xl bg-[var(--bg-surface)] border border-[var(--border-subtle)] p-4 space-y-3"
                    >
                      <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
                        <div className="min-w-0 flex-1 space-y-1.5">
                          <div className="flex items-center gap-2 flex-wrap">
                            <span className="text-sm font-semibold text-[var(--text-primary)]">
                              {srv.name}
                            </span>
                            <span
                              className={`px-2 py-0.5 rounded-full text-[11px] font-semibold ${transportBadge.className}`}
                            >
                              {transportBadge.label}
                            </span>
                            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-medium bg-[var(--bg-elevated)] border border-[var(--border-subtle)] text-[var(--text-secondary)]">
                              {srv.scope === "project" ? (
                                <FolderKanban className="w-3 h-3 text-[var(--accent)]" />
                              ) : (
                                <Building2 className="w-3 h-3 text-[var(--accent)]" />
                              )}
                              <span>{scopeLabel}</span>
                            </span>
                          </div>

                          {srv.description && (
                            <p className="text-xs text-[var(--text-secondary)]">
                              {srv.description}
                            </p>
                          )}

                          {summaryEndpoint && (
                            <div className="flex items-center gap-1.5 text-xs text-[var(--text-secondary)]">
                              {srv.transport === "stdio" ? (
                                <Terminal className="w-3.5 h-3.5 shrink-0 text-[var(--accent)]" />
                              ) : (
                                <Wifi className="w-3.5 h-3.5 shrink-0 text-[var(--accent)]" />
                              )}
                              <code
                                className="font-mono text-[11px] truncate max-w-xl"
                                title={summaryEndpoint}
                              >
                                {summaryEndpoint}
                              </code>
                            </div>
                          )}
                        </div>

                        <div className="flex flex-wrap items-center gap-2 shrink-0">
                          <button
                            type="button"
                            onClick={() => handleTestCustomServer(srv)}
                            disabled={isBusy}
                            className="inline-flex items-center gap-1.5 rounded-full bg-[var(--bg-elevated)] hover:bg-[var(--bg-hover)] border border-[var(--border-subtle)] px-3 py-1.5 text-xs font-medium text-[var(--text-primary)] transition-colors disabled:opacity-50"
                          >
                            {isBusy ? (
                              <Loader2 className="w-3.5 h-3.5 animate-spin text-[var(--accent)]" />
                            ) : (
                              <Wifi className="w-3.5 h-3.5 text-[var(--accent)]" />
                            )}
                            <span>Testar</span>
                          </button>

                          <button
                            type="button"
                            onClick={() => openEditModal(srv)}
                            disabled={isBusy}
                            className="inline-flex items-center gap-1.5 rounded-full bg-[var(--bg-elevated)] hover:bg-[var(--bg-hover)] border border-[var(--border-subtle)] px-3 py-1.5 text-xs font-medium text-[var(--text-primary)] transition-colors disabled:opacity-50"
                          >
                            <Pencil className="w-3.5 h-3.5" />
                            <span>Editar</span>
                          </button>

                          {isConfirmingDelete ? (
                            <div className="inline-flex items-center gap-1 rounded-full bg-[var(--danger-soft)] px-2.5 py-1">
                              <span className="text-[11px] font-medium text-[var(--danger)] mr-1">
                                Excluir?
                              </span>
                              <button
                                type="button"
                                onClick={() => handleDeleteCustomServer(srv)}
                                disabled={isBusy}
                                className="px-2 py-0.5 rounded-full bg-[var(--danger)] text-white text-[11px] font-semibold"
                              >
                                Sim
                              </button>
                              <button
                                type="button"
                                onClick={() => setConfirmDeleteId(null)}
                                className="px-2 py-0.5 rounded-full bg-[var(--bg-elevated)] text-[var(--text-primary)] text-[11px]"
                              >
                                Não
                              </button>
                            </div>
                          ) : (
                            <button
                              type="button"
                              onClick={() => setConfirmDeleteId(srv.id)}
                              disabled={isBusy}
                              className="inline-flex items-center gap-1.5 rounded-full bg-[var(--bg-elevated)] hover:bg-[var(--danger-soft)] hover:text-[var(--danger)] border border-[var(--border-subtle)] px-3 py-1.5 text-xs font-medium text-[var(--text-secondary)] transition-colors disabled:opacity-50"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                              <span>Excluir</span>
                            </button>
                          )}

                          <div className="flex items-center gap-2 pl-1">
                            <span className="text-[11px] text-[var(--text-secondary)]">
                              {srv.enabled ? "Ativo" : "Inativo"}
                            </span>
                            <ToggleSwitch
                              checked={srv.enabled}
                              disabled={isBusy}
                              onChange={() => handleToggleCustomServer(srv)}
                              label={`Alternar ${srv.name}`}
                            />
                          </div>
                        </div>
                      </div>

                      {testResult && (
                        <div
                          className={`rounded-xl px-3 py-2 text-xs flex items-center justify-between gap-2 ${
                            testResult.ok
                              ? "bg-[var(--success-soft)] text-[var(--success)]"
                              : "bg-[var(--danger-soft)] text-[var(--danger)]"
                          }`}
                        >
                          <div className="flex items-center gap-2 min-w-0">
                            {testResult.ok ? (
                              <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
                            ) : (
                              <AlertCircle className="w-3.5 h-3.5 shrink-0" />
                            )}
                            <span className="break-words">
                              {testResult.message}
                            </span>
                          </div>
                          <button
                            type="button"
                            onClick={() =>
                              setTestResults((prev) => {
                                const next = { ...prev };
                                delete next[srv.id];
                                return next;
                              })
                            }
                            className="p-0.5 rounded-full hover:bg-black/10 shrink-0"
                            aria-label="Fechar resultado do teste"
                          >
                            <X className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        )}
      </div>

      {/* Modal Adicionar / Editar MCP Customizado */}
      {editorOpen && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 backdrop-blur-[2px] p-4"
          onClick={() => !formSaving && setEditorOpen(false)}
        >
          <div
            className="w-full max-w-xl max-h-[90vh] flex flex-col rounded-3xl bg-[var(--bg-elevated)] border border-[var(--border-subtle)] shadow-2xl overflow-hidden"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="px-6 py-4 border-b border-[var(--border-subtle)] flex items-center justify-between">
              <div>
                <h2 className="font-[family-name:var(--font-display)] text-base font-semibold">
                  {editingServer
                    ? `Editar MCP: ${editingServer.name}`
                    : "Adicionar Servidor MCP"}
                </h2>
                <p className="text-xs text-[var(--text-secondary)]">
                  Configure a conexão HTTP, SSE ou Stdio do servidor.
                </p>
              </div>
              <button
                type="button"
                onClick={() => !formSaving && setEditorOpen(false)}
                className="p-1.5 rounded-full text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
                aria-label="Fechar modal"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <form
              onSubmit={handleSaveCustomMcp}
              className="flex-1 overflow-y-auto px-6 py-4 space-y-4"
            >
              {formError && (
                <div className="rounded-2xl bg-[var(--danger-soft)] text-[var(--danger)] px-3.5 py-2.5 text-xs font-medium flex items-center gap-2">
                  <AlertCircle className="w-4 h-4 shrink-0" />
                  <span>{formError}</span>
                </div>
              )}

              {/* Transporte */}
              <div className="space-y-1.5">
                <label className="block text-xs font-semibold text-[var(--text-primary)]">
                  Transporte
                </label>
                <div className="grid grid-cols-3 gap-2">
                  {(
                    [
                      { id: "http", label: "HTTP" },
                      { id: "sse", label: "SSE" },
                      { id: "stdio", label: "Stdio" },
                    ] as const
                  ).map((opt) => (
                    <button
                      key={opt.id}
                      type="button"
                      onClick={() => setFormTransport(opt.id)}
                      className={`rounded-2xl px-3 py-2 text-xs font-semibold border transition-colors ${
                        formTransport === opt.id
                          ? "bg-[var(--accent-soft)] border-[var(--accent)] text-[var(--accent)]"
                          : "bg-[var(--bg-surface)] border-[var(--border-subtle)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
                      }`}
                    >
                      {opt.label}
                    </button>
                  ))}
                </div>
              </div>

              {/* Nome e Descrição */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div className="space-y-1.5">
                  <label className="block text-xs font-semibold text-[var(--text-primary)]">
                    Nome
                  </label>
                  <input
                    type="text"
                    value={formName}
                    onChange={(e) => setFormName(e.target.value)}
                    placeholder="ex: github-corp"
                    className="w-full rounded-xl bg-[var(--bg-surface)] border border-[var(--border-subtle)] px-3 py-2 text-xs sm:text-sm focus:outline-none focus:border-[var(--accent)]"
                    required
                  />
                </div>

                <div className="space-y-1.5">
                  <label className="block text-xs font-semibold text-[var(--text-primary)]">
                    Escopo
                  </label>
                  <select
                    value={formScope}
                    onChange={(e) => {
                      const nextScope = e.target.value as McpScope;
                      setFormScope(nextScope);
                      if (nextScope === "project" && !formProjectId) {
                        setFormProjectId(projects[0]?.id || "");
                      }
                    }}
                    className="w-full rounded-xl bg-[var(--bg-surface)] border border-[var(--border-subtle)] px-3 py-2 text-xs sm:text-sm focus:outline-none focus:border-[var(--accent)]"
                  >
                    <option value="organization">Organização (Global)</option>
                    <option value="project">Projeto específico</option>
                  </select>
                </div>
              </div>

              {formScope === "project" && (
                <div className="space-y-1.5">
                  <label className="block text-xs font-semibold text-[var(--text-primary)]">
                    Projeto
                  </label>
                  {projects.length === 0 ? (
                    <div className="rounded-xl bg-[var(--warning-soft)] text-[var(--warning)] px-3 py-2 text-xs">
                      Nenhum projeto disponível. Crie um projeto primeiro ou
                      use o escopo Organização.
                    </div>
                  ) : (
                    <select
                      value={formProjectId}
                      onChange={(e) => setFormProjectId(e.target.value)}
                      className="w-full rounded-xl bg-[var(--bg-surface)] border border-[var(--border-subtle)] px-3 py-2 text-xs sm:text-sm focus:outline-none focus:border-[var(--accent)]"
                    >
                      {projects.map((p) => (
                        <option key={p.id} value={p.id}>
                          {p.name}
                        </option>
                      ))}
                    </select>
                  )}
                </div>
              )}

              <div className="space-y-1.5">
                <label className="block text-xs font-semibold text-[var(--text-primary)]">
                  Descrição (opcional)
                </label>
                <input
                  type="text"
                  value={formDescription}
                  onChange={(e) => setFormDescription(e.target.value)}
                  placeholder="Breve descrição das ferramentas oferecidas por este MCP"
                  className="w-full rounded-xl bg-[var(--bg-surface)] border border-[var(--border-subtle)] px-3 py-2 text-xs sm:text-sm focus:outline-none focus:border-[var(--accent)]"
                />
              </div>

              {formTransport === "http" || formTransport === "sse" ? (
                <>
                  <div className="space-y-1.5">
                    <label className="block text-xs font-semibold text-[var(--text-primary)]">
                      URL do servidor
                    </label>
                    <input
                      type="url"
                      value={formUrl}
                      onChange={(e) => setFormUrl(e.target.value)}
                      placeholder="https://mcp.suaempresa.com/mcp"
                      className="w-full rounded-xl bg-[var(--bg-surface)] border border-[var(--border-subtle)] px-3 py-2 text-xs sm:text-sm font-mono focus:outline-none focus:border-[var(--accent)]"
                      required
                    />
                  </div>

                  <div className="space-y-1.5">
                    <label className="block text-xs font-semibold text-[var(--text-primary)]">
                      Headers (chave: valor por linha ou JSON)
                    </label>
                    <textarea
                      rows={3}
                      value={formHeadersText}
                      onChange={(e) => setFormHeadersText(e.target.value)}
                      placeholder={"Authorization: Bearer seu_token\nX-Org-Id: 123"}
                      className="w-full rounded-xl bg-[var(--bg-surface)] border border-[var(--border-subtle)] px-3 py-2 text-xs font-mono focus:outline-none focus:border-[var(--accent)]"
                    />
                  </div>
                </>
              ) : (
                <>
                  <div className="space-y-1.5">
                    <label className="block text-xs font-semibold text-[var(--text-primary)]">
                      Comando
                    </label>
                    <input
                      type="text"
                      value={formCommand}
                      onChange={(e) => setFormCommand(e.target.value)}
                      placeholder="ex: npx, uvx, python"
                      className="w-full rounded-xl bg-[var(--bg-surface)] border border-[var(--border-subtle)] px-3 py-2 text-xs sm:text-sm font-mono focus:outline-none focus:border-[var(--accent)]"
                      required
                    />
                  </div>

                  <div className="space-y-1.5">
                    <label className="block text-xs font-semibold text-[var(--text-primary)]">
                      Argumentos (um por linha ou separados por espaço)
                    </label>
                    <textarea
                      rows={3}
                      value={formArgsText}
                      onChange={(e) => setFormArgsText(e.target.value)}
                      placeholder={"-y\n@modelcontextprotocol/server-postgres\npostgres://..."}
                      className="w-full rounded-xl bg-[var(--bg-surface)] border border-[var(--border-subtle)] px-3 py-2 text-xs font-mono focus:outline-none focus:border-[var(--accent)]"
                    />
                  </div>

                  <div className="space-y-1.5">
                    <label className="block text-xs font-semibold text-[var(--text-primary)]">
                      Variáveis de Ambiente (CHAVE=VALOR por linha)
                    </label>
                    <textarea
                      rows={3}
                      value={formEnvText}
                      onChange={(e) => setFormEnvText(e.target.value)}
                      placeholder={"API_KEY=segredo\nLOG_LEVEL=info"}
                      className="w-full rounded-xl bg-[var(--bg-surface)] border border-[var(--border-subtle)] px-3 py-2 text-xs font-mono focus:outline-none focus:border-[var(--accent)]"
                    />
                  </div>
                </>
              )}

              <div className="flex items-center justify-between rounded-2xl bg-[var(--bg-surface)] border border-[var(--border-subtle)] px-3.5 py-2.5">
                <div>
                  <div className="text-xs font-semibold text-[var(--text-primary)]">
                    Ativar servidor imediatamente
                  </div>
                  <div className="text-[11px] text-[var(--text-secondary)]">
                    Disponibiliza as ferramentas deste MCP nas próximas
                    mensagens.
                  </div>
                </div>
                <ToggleSwitch
                  checked={formEnabled}
                  onChange={() => setFormEnabled((v) => !v)}
                  label="Ativar servidor imediatamente"
                />
              </div>

              <div className="pt-2 flex items-center justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setEditorOpen(false)}
                  disabled={formSaving}
                  className="rounded-full px-4 py-2 text-xs font-medium text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
                >
                  Cancelar
                </button>
                <button
                  type="submit"
                  disabled={formSaving}
                  className="inline-flex items-center gap-1.5 rounded-full bg-[var(--accent)] hover:bg-[var(--accent-hover)] text-white dark:text-[var(--brand-navy)] px-5 py-2 text-xs font-semibold transition-colors disabled:opacity-50"
                >
                  {formSaving && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                  <span>
                    {editingServer ? "Salvar alterações" : "Criar servidor MCP"}
                  </span>
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Modal Importar JSON (mcpServers) */}
      {importOpen && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 backdrop-blur-[2px] p-4"
          onClick={() => !importSaving && setImportOpen(false)}
        >
          <div
            className="w-full max-w-xl max-h-[90vh] flex flex-col rounded-3xl bg-[var(--bg-elevated)] border border-[var(--border-subtle)] shadow-2xl overflow-hidden"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="px-6 py-4 border-b border-[var(--border-subtle)] flex items-center justify-between">
              <div>
                <h2 className="font-[family-name:var(--font-display)] text-base font-semibold">
                  Importar JSON (mcpServers)
                </h2>
                <p className="text-xs text-[var(--text-secondary)]">
                  Cole um objeto <code className="font-mono">{"{\"mcpServers\": {...}}"}</code> ou{" "}
                  <code className="font-mono">{"{\"meu-mcp\": {...}}"}</code>.
                </p>
              </div>
              <button
                type="button"
                onClick={() => !importSaving && setImportOpen(false)}
                className="p-1.5 rounded-full text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
                aria-label="Fechar modal"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <form
              onSubmit={handleImportJson}
              className="flex-1 overflow-y-auto px-6 py-4 space-y-4"
            >
              {importError && (
                <div className="rounded-2xl bg-[var(--danger-soft)] text-[var(--danger)] px-3.5 py-2.5 text-xs font-medium flex items-center gap-2">
                  <AlertCircle className="w-4 h-4 shrink-0" />
                  <span>{importError}</span>
                </div>
              )}

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div className="space-y-1.5">
                  <label className="block text-xs font-semibold text-[var(--text-primary)]">
                    Escopo de destino
                  </label>
                  <select
                    value={importScope}
                    onChange={(e) => {
                      const nextScope = e.target.value as McpScope;
                      setImportScope(nextScope);
                      if (nextScope === "project" && !importProjectId) {
                        setImportProjectId(projects[0]?.id || "");
                      }
                    }}
                    className="w-full rounded-xl bg-[var(--bg-surface)] border border-[var(--border-subtle)] px-3 py-2 text-xs sm:text-sm focus:outline-none focus:border-[var(--accent)]"
                  >
                    <option value="organization">Organização (Global)</option>
                    <option value="project">Projeto específico</option>
                  </select>
                </div>

                {importScope === "project" && (
                  <div className="space-y-1.5">
                    <label className="block text-xs font-semibold text-[var(--text-primary)]">
                      Projeto
                    </label>
                    <select
                      value={importProjectId}
                      onChange={(e) => setImportProjectId(e.target.value)}
                      className="w-full rounded-xl bg-[var(--bg-surface)] border border-[var(--border-subtle)] px-3 py-2 text-xs sm:text-sm focus:outline-none focus:border-[var(--accent)]"
                    >
                      {projects.map((p) => (
                        <option key={p.id} value={p.id}>
                          {p.name}
                        </option>
                      ))}
                    </select>
                  </div>
                )}
              </div>

              <div className="space-y-1.5">
                <div className="flex items-center justify-between">
                  <label className="block text-xs font-semibold text-[var(--text-primary)]">
                    Configuração JSON
                  </label>
                  <button
                    type="button"
                    onClick={() => setImportJsonText(SAMPLE_IMPORT_JSON)}
                    className="text-[11px] font-medium text-[var(--accent)] hover:underline"
                  >
                    Preencher exemplo
                  </button>
                </div>
                <textarea
                  rows={10}
                  value={importJsonText}
                  onChange={(e) => setImportJsonText(e.target.value)}
                  placeholder={SAMPLE_IMPORT_JSON}
                  className="w-full rounded-2xl bg-[var(--bg-surface)] border border-[var(--border-subtle)] px-3.5 py-2.5 text-xs font-mono focus:outline-none focus:border-[var(--accent)]"
                  required
                />
              </div>

              <div className="pt-2 flex items-center justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setImportOpen(false)}
                  disabled={importSaving}
                  className="rounded-full px-4 py-2 text-xs font-medium text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
                >
                  Cancelar
                </button>
                <button
                  type="submit"
                  disabled={importSaving}
                  className="inline-flex items-center gap-1.5 rounded-full bg-[var(--accent)] hover:bg-[var(--accent-hover)] text-white dark:text-[var(--brand-navy)] px-5 py-2 text-xs font-semibold transition-colors disabled:opacity-50"
                >
                  {importSaving && (
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  )}
                  <span>Importar servidores</span>
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
