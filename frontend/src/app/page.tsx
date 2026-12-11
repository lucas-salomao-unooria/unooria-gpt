"use client";

import { withBasePath } from "@/lib/basePath";

import React, {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { useRouter } from "next/navigation";
import {
  FileCode2,
  FolderKanban,
  Loader2,
  Lock,
  Menu,
  Moon,
  ShieldAlert,
  Sun,
  Upload,
} from "lucide-react";
import { ArtifactPanel } from "@/components/ArtifactPanel";
import { ArtifactsView } from "@/components/ArtifactsView";
import { ChatArea } from "@/components/ChatArea";
import { Composer } from "@/components/Composer";
import { DesignStudioView } from "@/components/DesignStudioView";
import { DocumentsDrawer } from "@/components/DocumentsDrawer";
import { McpManagerView } from "@/components/McpManagerView";
import { OrganizationModal } from "@/components/OrganizationModal";
import { ProjectsView } from "@/components/ProjectsView";
import { ShareProjectModal } from "@/components/ShareProjectModal";
import { Sidebar, type ActiveView } from "@/components/Sidebar";
import { SkillsPluginsStudio } from "@/components/SkillsPluginsStudio";
import { SubscriptionModal } from "@/components/SubscriptionModal";
import { useTheme } from "@/components/ThemeProvider";
import {
  ApiError,
  createArtifact,
  deleteArtifact,
  deleteConversation,
  getAuthModels,
  getAuthStatus,
  getConversation,
  getCurrentMe,
  getDesignOverview,
  getMcpOverview,
  getOrgRegistryOverview,
  getOrganization,
  getProject,
  getSharedProject,
  listArtifacts,
  listConversations,
  listDocuments,
  listPlugins,
  listProjects,
  listSkills,
  logoutPlatformUser,
  resolvePermission,
  stopChat,
  streamChat,
  updateConversation,
  uploadDocuments,
} from "@/lib/api";
import { clearStoredJwt } from "@/lib/auth";
import { MODEL_OPTIONS } from "@/lib/templates";
import type {
  ArtifactDetailOut,
  ArtifactOut,
  AuthStatus,
  ConversationSummary,
  DesignOverviewOut,
  DocumentOut,
  McpOverviewOut,
  MessageOut,
  OrgRegistryOverviewOut,
  OrganizationDetailOut,
  PermissionDecision,
  PermissionMode,
  PermissionRequestItem,
  PluginSummary,
  ProjectDetailOut,
  ProjectSummaryOut,
  SkillSummary,
  SubscriptionModelOption,
  ToolCallItem,
} from "@/lib/types";

function inferExtensionFromLanguage(language: string): string {
  const lang = language.toLowerCase().trim();
  const map: Record<string, string> = {
    html: "html",
    htm: "html",
    svg: "svg",
    markdown: "md",
    md: "md",
    csv: "csv",
    python: "py",
    py: "py",
    javascript: "js",
    js: "js",
    typescript: "ts",
    ts: "ts",
    tsx: "tsx",
    jsx: "jsx",
    json: "json",
    css: "css",
    sql: "sql",
    bash: "sh",
    sh: "sh",
    yaml: "yaml",
    yml: "yml",
  };
  return map[lang] || "txt";
}

const subscribeNoop = () => () => {};

function getTimeGreeting(): string {
  const hour = new Date().getHours();
  if (hour >= 5 && hour <= 11) return "Bom dia";
  if (hour >= 12 && hour <= 17) return "Boa tarde";
  return "Boa noite";
}

function getFriendlyUserName(
  organization: OrganizationDetailOut | null,
  authStatus: AuthStatus | null
): string | null {
  const rawName = organization?.current_user?.name?.trim() || "";
  if (
    rawName &&
    !rawName.toLowerCase().startsWith("você") &&
    rawName.toLowerCase() !== "perfil padrão"
  ) {
    const cleaned = rawName.replace(/\s*\(.*?\)\s*/g, "").trim();
    if (cleaned) return cleaned;
  }

  const email = authStatus?.email?.trim() || "";
  if (email.includes("@")) {
    const local = email.split("@")[0];
    const parts = local
      .split(/[._-]+/)
      .map((p) => p.trim())
      .filter(Boolean)
      .map((p) => p.charAt(0).toUpperCase() + p.slice(1).toLowerCase());
    if (parts.length > 0) return parts.join(" ");
  }

  return null;
}

export default function HomePage() {
  const { theme, toggleTheme } = useTheme();
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);
  const [mobileSidebarOpen, setMobileSidebarOpen] = useState(false);
  const [activeView, setActiveView] = useState<ActiveView>("chat");

  const [authStatus, setAuthStatus] = useState<AuthStatus | null>(null);
  const [organization, setOrganization] =
    useState<OrganizationDetailOut | null>(null);
  const [projects, setProjects] = useState<ProjectSummaryOut[]>([]);
  const [selectedProjectId, setSelectedProjectId] = useState<string | null>(
    null
  );
  const [selectedProjectDetail, setSelectedProjectDetail] =
    useState<ProjectDetailOut | null>(null);
  const [loadingProjectDetail, setLoadingProjectDetail] = useState(false);
  const [activeChatProjectId, setActiveChatProjectId] = useState<string | null>(
    null
  );

  const [conversations, setConversations] = useState<ConversationSummary[]>([]);
  const [activeConversationId, setActiveConversationId] = useState<
    string | null
  >(null);
  const [messages, setMessages] = useState<MessageOut[]>([]);
  const [model, setModel] = useState<string>("opus");
  const [availableModels, setAvailableModels] = useState<
    SubscriptionModelOption[]
  >([...MODEL_OPTIONS]);
  const [permissionMode, setPermissionMode] =
    useState<PermissionMode>("default");
  const [permissionRequests, setPermissionRequests] = useState<
    PermissionRequestItem[]
  >([]);

  const [documents, setDocuments] = useState<DocumentOut[]>([]);
  const [attachedDocs, setAttachedDocs] = useState<DocumentOut[]>([]);
  const [uploadingDocs, setUploadingDocs] = useState(false);

  const [artifacts, setArtifacts] = useState<ArtifactOut[]>([]);
  const [allArtifacts, setAllArtifacts] = useState<ArtifactOut[]>([]);
  const [loadingAllArtifacts, setLoadingAllArtifacts] = useState(false);
  const [artifactPanelOpen, setArtifactPanelOpen] = useState(false);
  const [selectedArtifactId, setSelectedArtifactId] = useState<string | null>(
    null
  );
  const [artifactFullscreen, setArtifactFullscreen] = useState(false);

  const [skills, setSkills] = useState<SkillSummary[]>([]);
  const [plugins, setPlugins] = useState<PluginSummary[]>([]);
  const [orgRegistry, setOrgRegistry] = useState<OrgRegistryOverviewOut | null>(
    null
  );
  const [orgRegistryLoading, setOrgRegistryLoading] = useState(false);
  const [mcpOverview, setMcpOverview] = useState<McpOverviewOut | null>(null);
  const [mcpLoading, setMcpLoading] = useState(false);
  const [designOverview, setDesignOverview] = useState<DesignOverviewOut | null>(
    null
  );
  const [designLoading, setDesignLoading] = useState(false);

  const [composerText, setComposerText] = useState("");
  const [isStreaming, setIsStreaming] = useState(false);
  const [globalError, setGlobalError] = useState<string | null>(null);
  const [authChecked, setAuthChecked] = useState(false);

  const [subscriptionModalOpen, setSubscriptionModalOpen] = useState(false);
  const [documentsDrawerOpen, setDocumentsDrawerOpen] = useState(false);
  const [previewDocId, setPreviewDocId] = useState<string | null>(null);
  const [shareModalProject, setShareModalProject] =
    useState<ProjectDetailOut | null>(null);
  const [orgModalOpen, setOrgModalOpen] = useState(false);

  const abortControllerRef = useRef<AbortController | null>(null);
  const hiddenFileTriggerRef = useRef<HTMLInputElement | null>(null);
  const activeConversationIdRef = useRef<string | null>(null);
  const emptyDragCounterRef = useRef(0);
  const [emptyDragActive, setEmptyDragActive] = useState(false);

  useEffect(() => {
    activeConversationIdRef.current = activeConversationId;
  }, [activeConversationId]);

  // Carrega modelos dinâmicos da assinatura no boot e quando o status de auth mudar
  useEffect(() => {
    if (!authChecked) return;
    let active = true;
    void (async () => {
      try {
        const res = await getAuthModels();
        if (!active) return;
        if (res.models && res.models.length > 0) {
          setAvailableModels(res.models);
          setModel((prev) =>
            res.models.some((m) => m.id === prev)
              ? prev
              : res.default_model || res.models[0].id
          );
        }
      } catch {
        // Mantém fallback MODEL_OPTIONS
      }
    })();
    return () => {
      active = false;
    };
  }, [authChecked, authStatus?.logged_in, authStatus?.email]);

  const refreshRegistry = useCallback(async () => {
    try {
      const [s, p] = await Promise.all([listSkills(), listPlugins()]);
      setSkills(s);
      setPlugins(p);
    } catch {
      // Backend pode estar iniciando
    }
  }, []);

  const refreshOrgRegistry = useCallback(async (forceRefresh = false) => {
    setOrgRegistryLoading(true);
    try {
      const data = await getOrgRegistryOverview(forceRefresh);
      setOrgRegistry(data);
    } catch (err) {
      if (forceRefresh) {
        setGlobalError(
          err instanceof Error
            ? err.message
            : "Não foi possível atualizar o registro da organização."
        );
      }
    } finally {
      setOrgRegistryLoading(false);
    }
  }, []);

  const refreshDocuments = useCallback(async () => {
    try {
      const docs = await listDocuments();
      setDocuments(docs);
    } catch {
      // ignore
    }
  }, []);

  const refreshConversations = useCallback(async () => {
    try {
      const convs = await listConversations();
      setConversations(convs);
    } catch {
      // ignore
    }
  }, []);

  const refreshOrganization = useCallback(async () => {
    try {
      const org = await getOrganization();
      setOrganization(org);
    } catch {
      // ignore
    }
  }, []);

  const refreshProjects = useCallback(async () => {
    try {
      const projs = await listProjects();
      setProjects(projs);
    } catch {
      // ignore
    }
  }, []);

  const refreshAllArtifacts = useCallback(async () => {
    setLoadingAllArtifacts(true);
    try {
      const list = await listArtifacts();
      setAllArtifacts(list);
    } catch {
      // ignore
    } finally {
      setLoadingAllArtifacts(false);
    }
  }, []);

  const refreshMcp = useCallback(async (forceRefresh = false) => {
    setMcpLoading(true);
    try {
      const data = await getMcpOverview(forceRefresh);
      setMcpOverview(data);
    } catch (err) {
      if (forceRefresh) {
        setGlobalError(
          err instanceof Error
            ? err.message
            : "Não foi possível sincronizar os servidores MCP."
        );
      }
    } finally {
      setMcpLoading(false);
    }
  }, []);

  const refreshDesignOverview = useCallback(async (forceRefresh = false) => {
    setDesignLoading(true);
    try {
      const data = await getDesignOverview(forceRefresh);
      setDesignOverview(data);
    } catch {
      // Backend pode estar iniciando
    } finally {
      setDesignLoading(false);
    }
  }, []);

  const loadProjectDetail = useCallback(async (projectId: string | null) => {
    setSelectedProjectId(projectId);
    if (!projectId) {
      setSelectedProjectDetail(null);
      return;
    }
    setLoadingProjectDetail(true);
    try {
      const detail = await getProject(projectId);
      setSelectedProjectDetail(detail);
    } catch (err) {
      setGlobalError(
        err instanceof Error
          ? err.message
          : "Não foi possível carregar o projeto."
      );
      setSelectedProjectDetail(null);
    } finally {
      setLoadingProjectDetail(false);
    }
  }, []);

  // Carga inicial + verificação de sessão + detecção de link compartilhável ?share=<token>
  useEffect(() => {
    let active = true;

    void (async () => {
      try {
        await getCurrentMe();
      } catch (err) {
        if (err instanceof ApiError && err.status === 401) {
          return;
        }
        // Backend pode estar iniciando ou indisponível
      }
      if (!active) return;
      setAuthChecked(true);

      void (async () => {
        try {
          const data = await getOrgRegistryOverview(false);
          if (active) setOrgRegistry(data);
        } catch {
          // Backend pode estar iniciando
        }
      })();
      void (async () => {
        try {
          const data = await getMcpOverview(false);
          if (active) setMcpOverview(data);
        } catch {
          // Backend pode estar iniciando ou sem CLI conectado
        }
      })();
      void (async () => {
        try {
          const data = await getDesignOverview();
          if (active) setDesignOverview(data);
        } catch {
          // Backend pode estar iniciando
        }
      })();

      const results = await Promise.allSettled([
        getAuthStatus(),
        listConversations(),
        listDocuments(),
        listSkills(),
        listPlugins(),
        getOrganization(),
        listProjects(),
        listArtifacts(),
      ]);
      if (!active) return;

      if (results[0].status === "fulfilled") setAuthStatus(results[0].value);
      if (results[1].status === "fulfilled") setConversations(results[1].value);
      if (results[2].status === "fulfilled") setDocuments(results[2].value);
      if (results[3].status === "fulfilled") setSkills(results[3].value);
      if (results[4].status === "fulfilled") setPlugins(results[4].value);
      if (results[5].status === "fulfilled") setOrganization(results[5].value);
      if (results[6].status === "fulfilled") setProjects(results[6].value);
      if (results[7].status === "fulfilled") setAllArtifacts(results[7].value);

      if (typeof window !== "undefined") {
        const params = new URLSearchParams(window.location.search);
        const shareToken = params.get("share");
        if (shareToken) {
          setLoadingProjectDetail(true);
          try {
            const shared = await getSharedProject(shareToken);
            if (!active) return;
            setSelectedProjectId(shared.id);
            setSelectedProjectDetail(shared);
            setActiveView("projects");
            const refreshedProjects = await listProjects();
            if (active) setProjects(refreshedProjects);
          } catch (err) {
            if (!active) return;
            setGlobalError(
              err instanceof Error
                ? err.message
                : "Link de compartilhamento inválido ou expirado."
            );
          } finally {
            if (active) setLoadingProjectDetail(false);
          }
        }
      }
    })();

    return () => {
      active = false;
    };
  }, []);

  const activeSkillsPluginsCount = useMemo(() => {
    const localActiveSkills = skills.filter((s) => s.enabled);
    const localActivePlugins = plugins.filter((p) => p.enabled);
    let count = localActiveSkills.length + localActivePlugins.length;

    if (orgRegistry && (orgRegistry.use_org_registry || orgRegistryLoading)) {
      const countedLocalNames = new Set([
        ...localActiveSkills.map((s) => s.name),
        ...localActivePlugins.map((p) => p.name),
      ]);
      const orgPluginsCount = orgRegistry.plugins.filter(
        (p) =>
          p.status === "installed" &&
          p.enabled &&
          !countedLocalNames.has(p.name)
      ).length;
      const orgSkillsCount = orgRegistry.skills.filter(
        (s) => !countedLocalNames.has(s.name)
      ).length;
      count += orgPluginsCount + orgSkillsCount;
    }

    return count;
  }, [skills, plugins, orgRegistry, orgRegistryLoading]);

  const activeMcpCount = useMemo(() => {
    if (!mcpOverview) return 0;
    const customCount = mcpOverview.custom_servers.filter(
      (s) => s.enabled
    ).length;
    const orgCount = mcpOverview.use_org_mcps
      ? mcpOverview.org_servers.filter(
          (s) => s.enabled && s.status === "connected"
        ).length
      : 0;
    return customCount + orgCount;
  }, [mcpOverview]);

  const activeChatProject = useMemo(
    () => projects.find((p) => p.id === activeChatProjectId) || null,
    [projects, activeChatProjectId]
  );

  const isChatReadOnly = activeChatProject?.current_user_role === "viewer";

  const handleNewConversation = (projectId: string | null = null) => {
    if (isStreaming) return;
    setActiveConversationId(null);
    setActiveChatProjectId(projectId);
    setMessages([]);
    setPermissionMode("default");
    setPermissionRequests([]);
    setAttachedDocs([]);
    setArtifacts([]);
    setArtifactPanelOpen(false);
    setSelectedArtifactId(null);
    setArtifactFullscreen(false);
    setGlobalError(null);
    setActiveView("chat");
  };

  const handleSelectConversation = async (convId: string) => {
    if (isStreaming) return;
    setGlobalError(null);
    try {
      const detail = await getConversation(convId);
      setActiveConversationId(detail.id);
      setActiveChatProjectId(detail.project_id ?? null);
      setMessages(detail.messages || []);
      if (detail.model) setModel(detail.model);
      setPermissionMode(detail.permission_mode || "default");
      setPermissionRequests([]);
      // Documentos já vinculados à conversa ficam no workspace dela (o backend os
      // disponibiliza a cada turno); o composer começa vazio, só com anexos novos.
      setAttachedDocs([]);

      let convArtifacts = detail.artifacts || [];
      if (convArtifacts.length === 0) {
        try {
          convArtifacts = await listArtifacts({ conversationId: detail.id });
        } catch {
          convArtifacts = [];
        }
      }
      setArtifacts(convArtifacts);
      if (convArtifacts.length === 0) {
        setArtifactPanelOpen(false);
        setSelectedArtifactId(null);
        setArtifactFullscreen(false);
      } else {
        setSelectedArtifactId((prev) =>
          prev && convArtifacts.some((a) => a.id === prev)
            ? prev
            : convArtifacts[0].id
        );
      }

      setActiveView("chat");
    } catch (err) {
      setGlobalError(
        err instanceof Error
          ? err.message
          : "Não foi possível carregar a conversa selecionada."
      );
    }
  };

  const handleRenameConversation = async (convId: string, newTitle: string) => {
    await updateConversation(convId, { title: newTitle });
    await refreshConversations();
  };

  const handleDeleteConversation = async (convId: string) => {
    await deleteConversation(convId);
    if (activeConversationId === convId) {
      setActiveConversationId(null);
      setActiveChatProjectId(null);
      setMessages([]);
      setPermissionMode("default");
      setPermissionRequests([]);
      setAttachedDocs([]);
      setArtifacts([]);
      setArtifactPanelOpen(false);
      setSelectedArtifactId(null);
      setArtifactFullscreen(false);
    }
    await refreshConversations();
  };

  const handleUploadFiles = async (filesToUpload: File[]) => {
    if (filesToUpload.length === 0) return;
    setUploadingDocs(true);
    setGlobalError(null);
    try {
      const uploaded = await uploadDocuments(
        filesToUpload,
        activeConversationId,
        activeChatProjectId
      );
      setAttachedDocs((prev) => {
        const map = new Map(prev.map((d) => [d.id, d]));
        for (const doc of uploaded) {
          map.set(doc.id, doc);
        }
        return Array.from(map.values());
      });
      await refreshDocuments();
    } catch (err) {
      setGlobalError(
        err instanceof Error
          ? err.message
          : "Falha ao enviar documento(s). Verifique o formato."
      );
    } finally {
      setUploadingDocs(false);
    }
  };

  const handleToggleAttachDoc = (doc: DocumentOut) => {
    setAttachedDocs((prev) => {
      const exists = prev.some((d) => d.id === doc.id);
      if (exists) {
        return prev.filter((d) => d.id !== doc.id);
      }
      return [...prev, doc];
    });
  };

  const handleOpenArtifact = (artifact: ArtifactOut, fullscreen = false) => {
    setArtifacts((prev) => {
      if (prev.some((a) => a.id === artifact.id)) return prev;
      return [artifact, ...prev];
    });
    setSelectedArtifactId(artifact.id);
    setArtifactFullscreen(fullscreen);
    setArtifactPanelOpen(true);
  };

  const handleStartWithPrompt = (prompt: string) => {
    handleNewConversation(null);
    setActiveView("chat");
    setComposerText(prompt);
  };

  const handleArtifactUpdated = (updated: ArtifactDetailOut) => {
    setArtifacts((prev) =>
      prev.map((a) => (a.id === updated.id ? { ...a, ...updated } : a))
    );
    setAllArtifacts((prev) =>
      prev.map((a) => (a.id === updated.id ? { ...a, ...updated } : a))
    );
    if (selectedProjectId) {
      loadProjectDetail(selectedProjectId);
    }
  };

  const handleDeleteArtifact = async (artifactId: string) => {
    await deleteArtifact(artifactId);
    const nextArtifacts = artifacts.filter((a) => a.id !== artifactId);
    setArtifacts(nextArtifacts);
    setAllArtifacts((prev) => prev.filter((a) => a.id !== artifactId));
    if (selectedArtifactId === artifactId) {
      const fallbackId = nextArtifacts[0]?.id ?? null;
      setSelectedArtifactId(fallbackId);
      if (!fallbackId) {
        setArtifactPanelOpen(false);
        setArtifactFullscreen(false);
      }
    }
    if (selectedProjectId) {
      void loadProjectDetail(selectedProjectId);
    }
  };

  const handleCreateArtifactFromCode = async (
    code: string,
    language: string
  ) => {
    setGlobalError(null);
    const ext = inferExtensionFromLanguage(language);
    const filename = `snippet-${Date.now()}.${ext}`;
    const title = `Visualização (${(language || "código").toUpperCase()})`;
    try {
      const created = await createArtifact({
        conversation_id: activeConversationId,
        project_id: activeChatProjectId,
        title,
        filename,
        content: code,
        language: language || null,
      });
      handleOpenArtifact(created, false);
      setAllArtifacts((prev) => [created, ...prev.filter((a) => a.id !== created.id)]);
      if (activeChatProjectId) {
        await refreshProjects();
      }
    } catch (err) {
      setGlobalError(
        err instanceof Error
          ? err.message
          : "Não foi possível abrir o código no visualizador de artefatos."
      );
    }
  };

  const handlePermissionModeChange = async (mode: PermissionMode) => {
    setPermissionMode(mode);
    if (activeConversationId) {
      try {
        await updateConversation(activeConversationId, {
          permission_mode: mode,
        });
      } catch (err) {
        setGlobalError(
          err instanceof Error
            ? err.message
            : "Não foi possível atualizar o modo de permissão."
        );
      }
    }
  };

  const handleResolvePermission = async (
    requestId: string,
    decision: PermissionDecision,
    message?: string,
    answers?: Record<string, string>
  ) => {
    try {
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
    } catch (err) {
      setGlobalError(
        err instanceof Error
          ? err.message
          : "Não foi possível enviar a decisão de permissão."
      );
      throw err;
    }
  };

  const handleSendMessage = async (overrideText?: string) => {
    const text = (overrideText !== undefined ? overrideText : composerText).trim();
    if ((!text && attachedDocs.length === 0) || isStreaming) return;

    const messageText =
      text ||
      "Analise os documentos anexados e apresente um resumo detalhado.";
    const docsSnapshot = [...attachedDocs];

    setComposerText("");
    setAttachedDocs([]);
    setGlobalError(null);
    setActiveView("chat");
    setIsStreaming(true);

    const userMsgId = `user-${Date.now()}`;
    const assistantMsgId = `assistant-${Date.now()}`;

    const userMessage: MessageOut = {
      id: userMsgId,
      role: "user",
      content: messageText,
      thinking: null,
      tool_calls: null,
      attachments: docsSnapshot.map((d) => ({
        id: d.id,
        filename: d.filename,
        file_type: d.file_type,
        size_bytes: d.size_bytes,
      })),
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

    setMessages((prev) => [...prev, userMessage, assistantPlaceholder]);

    const controller = new AbortController();
    abortControllerRef.current = controller;

    let streamConvId = activeConversationId;

    const updateAssistant = (updater: (msg: MessageOut) => MessageOut) => {
      setMessages((prev) =>
        prev.map((m) => (m.id === assistantMsgId ? updater(m) : m))
      );
    };

    try {
      await streamChat(
        {
          conversation_id: activeConversationId,
          message: messageText,
          document_ids: docsSnapshot.map((d) => d.id),
          model,
          project_id: activeChatProjectId,
          permission_mode: permissionMode,
        },
        (event) => {
          switch (event.type) {
            case "conversation":
              streamConvId = event.conversation_id;
              setActiveConversationId(event.conversation_id);
              activeConversationIdRef.current = event.conversation_id;
              break;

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
              const newTool: ToolCallItem = {
                id: event.tool.id,
                name: event.tool.name,
                input: event.tool.input,
                status: "running",
              };
              updateAssistant((m) => ({
                ...m,
                tool_calls: [...(m.tool_calls || []), newTool],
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
                        status:
                          event.decision === "deny" ? "denied" : "allowed",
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

            case "registry_updated":
              void refreshRegistry();
              break;

            case "artifact":
              setArtifacts((prev) => {
                const map = new Map(prev.map((a) => [a.id, a]));
                map.set(event.artifact.id, event.artifact);
                return Array.from(map.values());
              });
              setSelectedArtifactId(event.artifact.id);
              setArtifactPanelOpen(true);
              break;

            case "done":
              updateAssistant((m) => ({
                ...m,
                id: event.message_id || m.id,
              }));
              break;

            case "error":
              updateAssistant((m) => ({
                ...m,
                content: event.message || "Ocorreu um erro durante a resposta.",
                isError: true,
                errorCode: event.code,
              }));
              break;
          }
        },
        controller.signal
      );

      await Promise.all([
        refreshConversations(),
        refreshDocuments(),
        refreshProjects(),
        refreshAllArtifacts(),
      ]);
      if (streamConvId) {
        activeConversationIdRef.current = streamConvId;
      }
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
            : "Não foi possível conectar ao servidor do agente.";
        updateAssistant((m) => ({
          ...m,
          content: msg,
          isError: true,
        }));
      }
    } finally {
      setIsStreaming(false);
      abortControllerRef.current = null;
    }
  };

  const handleStop = async () => {
    abortControllerRef.current?.abort();
    const convId = activeConversationIdRef.current;
    if (convId) {
      try {
        await stopChat(convId);
      } catch {
        // ignore
      }
    }
    setIsStreaming(false);
  };

  const handleSelectSuggestion = (
    prompt: string,
    action?: "upload" | "studio"
  ) => {
    if (action === "studio") {
      setActiveView("studio");
      return;
    }
    if (action === "upload") {
      setComposerText(prompt);
      hiddenFileTriggerRef.current?.click();
      return;
    }
    setComposerText(prompt);
  };

  const handleProjectUpdated = (updated: ProjectDetailOut) => {
    setSelectedProjectDetail(updated);
    setShareModalProject((prev) => (prev?.id === updated.id ? updated : prev));
    setProjects((prev) => {
      const exists = prev.some((p) => p.id === updated.id);
      if (!exists) return [updated, ...prev];
      return prev.map((p) => (p.id === updated.id ? { ...p, ...updated } : p));
    });
  };



  const router = useRouter();
  const handlePlatformLogout = useCallback(async () => {
    try {
      await logoutPlatformUser();
    } catch {
      // Ignora erro de rede ao deslogar e limpa sessão local
    } finally {
      clearStoredJwt();
      router.replace("/login");
    }
  }, [router]);

  const activeConversation = useMemo(
    () => conversations.find((c) => c.id === activeConversationId) || null,
    [conversations, activeConversationId]
  );

  const greeting = useSyncExternalStore(
    subscribeNoop,
    getTimeGreeting,
    () => "Olá"
  );
  // Org ativa mudou (criou, alternou ou saiu): projetos e MCPs "da organização"
  // dependem dela, então recarrega tudo que pode ter mudado.
  const handleActiveOrgChanged = async () => {
    await Promise.all([
      refreshOrganization(),
      refreshProjects(),
      refreshConversations(),
      refreshDocuments(),
      refreshAllArtifacts(),
      refreshMcp(false),
      refreshOrgRegistry(false),
      refreshDesignOverview(),
    ]);
    if (selectedProjectId) {
      await loadProjectDetail(selectedProjectId);
    }
  };

  const userDisplayName = useMemo(
    () => getFriendlyUserName(organization, authStatus),
    [organization, authStatus]
  );

  if (!authChecked) {
    return (
      <div className="flex h-full w-full items-center justify-center bg-[var(--bg-app)] text-[var(--text-secondary)]">
        <div className="flex flex-col items-center gap-3">
          <Loader2 className="w-7 h-7 animate-spin text-[var(--accent)]" />
          <span className="text-xs font-medium">Verificando sessão...</span>
        </div>
      </div>
    );
  }

  return (
    <div className="flex h-full w-full overflow-hidden bg-[var(--bg-app)] text-[var(--text-primary)]">
      {/* Input oculto para card de sugestão de upload */}
      <input
        ref={hiddenFileTriggerRef}
        type="file"
        multiple
        accept=".docx,.pdf,.html,.htm,.md,.txt,.mp3,.wav,.m4a,.webm,.ogg,.flac,.aac,audio/*"
        className="hidden"
        onChange={(e) => {
          if (e.target.files?.length) {
            handleUploadFiles(Array.from(e.target.files));
          }
          e.target.value = "";
        }}
      />

      <Sidebar
        collapsed={sidebarCollapsed}
        mobileOpen={mobileSidebarOpen}
        activeView={activeView}
        conversations={conversations}
        activeConversationId={activeConversationId}
        projects={projects}
        selectedProjectId={selectedProjectId}
        organization={organization}
        activeSkillsPluginsCount={activeSkillsPluginsCount}
        activeMcpCount={activeMcpCount}
        artifactsCount={allArtifacts.length}
        designSessionsCount={designOverview?.sessions.length ?? 0}
        documentsCount={documents.length}
        authStatus={authStatus}
        onToggleCollapse={() => setSidebarCollapsed((c) => !c)}
        onCloseMobile={() => setMobileSidebarOpen(false)}
        onNewConversation={() => handleNewConversation(null)}
        onSelectConversation={handleSelectConversation}
        onRenameConversation={handleRenameConversation}
        onDeleteConversation={handleDeleteConversation}
        onChangeView={(view) => {
          setActiveView(view);
          if (view === "projects" && !selectedProjectId) {
            setSelectedProjectDetail(null);
          }
          if (view === "artifacts") {
            void refreshAllArtifacts();
          }
        }}
        onSelectProject={(projectId) => {
          setActiveView("projects");
          loadProjectDetail(projectId);
        }}
        onOpenDocuments={() => {
          setPreviewDocId(null);
          setDocumentsDrawerOpen(true);
        }}
        onOpenSubscription={() => setSubscriptionModalOpen(true)}
        onOpenOrganization={() => setOrgModalOpen(true)}
        onLogout={handlePlatformLogout}
      />

      {/* Área Principal */}
      <main className="flex-1 min-w-0 flex flex-col h-full">
        {/* Header Minimalista */}
        <header className="h-14 shrink-0 px-4 flex items-center justify-between gap-2 border-b border-[var(--border-subtle)]/70 bg-[var(--bg-app)]">
          <div className="flex items-center gap-2.5 min-w-0">
            <button
              type="button"
              onClick={() => setMobileSidebarOpen(true)}
              className="md:hidden p-2 rounded-full text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
              aria-label="Abrir menu"
            >
              <Menu className="w-5 h-5" />
            </button>

            <div className="flex items-center gap-2 min-w-0">
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img
                src={
                  theme === "dark"
                    ? withBasePath("/brand/logo-unooria-dark.png")
                    : withBasePath("/brand/logo-unooria.png")
                }
                alt="Unooria"
                className="h-4 w-auto shrink-0 md:hidden"
              />
              <span className="font-[family-name:var(--font-display)] text-sm font-semibold truncate">
                {activeView === "artifacts"
                  ? "Artefatos"
                  : activeView === "design"
                  ? "Design"
                  : activeView === "studio"
                  ? "Skills & Plugins"
                  : activeView === "mcp"
                  ? "Servidores MCP"
                  : activeView === "projects"
                  ? selectedProjectDetail?.name || "Projetos"
                  : activeConversation?.title || "Nova conversa"}
              </span>
              {activeView === "chat" && activeChatProject && (
                <button
                  type="button"
                  onClick={() => {
                    setActiveView("projects");
                    loadProjectDetail(activeChatProject.id);
                  }}
                  className="hidden sm:inline-flex items-center gap-1.5 rounded-full bg-[var(--bg-surface)] hover:bg-[var(--bg-hover)] border border-[var(--border-subtle)] px-2.5 py-0.5 text-[11px] font-medium text-[var(--text-secondary)]"
                  title="Abrir projeto"
                >
                  <span
                    className="w-2 h-2 rounded-full shrink-0"
                    style={{
                      backgroundColor:
                        activeChatProject.color || "var(--accent)",
                    }}
                  />
                  <FolderKanban className="w-3 h-3 text-[var(--accent)]" />
                  <span className="truncate max-w-[140px]">
                    {activeChatProject.name}
                  </span>
                </button>
              )}
            </div>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            {activeView === "chat" && artifacts.length > 0 && (
              <button
                type="button"
                onClick={() => {
                  if (!selectedArtifactId && artifacts[0]) {
                    setSelectedArtifactId(artifacts[0].id);
                  }
                  setArtifactPanelOpen((open) => !open);
                }}
                className={`inline-flex items-center gap-1.5 rounded-full border px-3 py-1.5 text-xs font-medium transition-colors ${
                  artifactPanelOpen
                    ? "bg-[var(--accent-soft)] border-[var(--accent)]/40 text-[var(--accent)]"
                    : "border-[var(--border-subtle)] bg-[var(--bg-surface)] hover:bg-[var(--bg-hover)] text-[var(--text-primary)]"
                }`}
              >
                <FileCode2 className="w-3.5 h-3.5" />
                <span>Artefatos ({artifacts.length})</span>
              </button>
            )}

            {!authStatus?.logged_in && (
              <button
                type="button"
                onClick={() => setSubscriptionModalOpen(true)}
                className="inline-flex items-center gap-1.5 rounded-full border border-[var(--border-subtle)] bg-[var(--bg-surface)] hover:bg-[var(--bg-hover)] px-3 py-1.5 text-xs font-medium transition-colors"
              >
                <ShieldAlert className="w-3.5 h-3.5 text-[var(--warning)]" />
                <span className="text-[var(--text-primary)]">
                  Conectar Assinatura
                </span>
              </button>
            )}

            <button
              type="button"
              onClick={toggleTheme}
              className="w-8 h-8 rounded-full border border-[var(--border-subtle)] bg-[var(--bg-surface)] hover:bg-[var(--bg-hover)] flex items-center justify-center transition-colors shrink-0"
              title={theme === "dark" ? "Tema claro" : "Tema escuro"}
              aria-label={theme === "dark" ? "Tema claro" : "Tema escuro"}
            >
              {theme === "dark" ? (
                <Sun className="w-4 h-4 text-[var(--warning)]" />
              ) : (
                <Moon className="w-4 h-4 text-[var(--text-secondary)]" />
              )}
            </button>
          </div>
        </header>

        {globalError && (
          <div className="mx-auto mt-3 w-full max-w-[48rem] px-4">
            <div className="rounded-2xl bg-[var(--danger-soft)] text-[var(--danger)] px-4 py-2.5 text-xs font-medium flex items-center justify-between">
              <span>{globalError}</span>
              <button
                type="button"
                onClick={() => setGlobalError(null)}
                className="underline ml-3"
              >
                Fechar
              </button>
            </div>
          </div>
        )}

        {activeView === "chat" ? (
          <div className="flex-1 min-h-0 flex overflow-hidden">
            <div className="flex-1 min-w-0 flex flex-col h-full">
              {messages.length === 0 ? (
                <div
                  className="flex-1 min-h-0 flex flex-col items-center justify-center px-4 pb-10 relative"
                  onDragEnter={(e) => {
                    e.preventDefault();
                    emptyDragCounterRef.current += 1;
                    if (e.dataTransfer.types.includes("Files")) {
                      setEmptyDragActive(true);
                    }
                  }}
                  onDragOver={(e) => e.preventDefault()}
                  onDragLeave={(e) => {
                    e.preventDefault();
                    emptyDragCounterRef.current -= 1;
                    if (emptyDragCounterRef.current <= 0) {
                      emptyDragCounterRef.current = 0;
                      setEmptyDragActive(false);
                    }
                  }}
                  onDrop={(e) => {
                    e.preventDefault();
                    emptyDragCounterRef.current = 0;
                    setEmptyDragActive(false);
                    if (e.dataTransfer.files?.length) {
                      void handleUploadFiles(Array.from(e.dataTransfer.files));
                    }
                  }}
                >
                  {emptyDragActive && (
                    <div className="fixed inset-0 z-30 flex items-center justify-center bg-[var(--bg-app)]/85 backdrop-blur-xs p-6 pointer-events-none">
                      <div className="rounded-3xl border-2 border-dashed border-[var(--accent)] bg-[var(--bg-elevated)] px-10 py-8 text-center shadow-2xl">
                        <Upload className="w-10 h-10 mx-auto text-[var(--accent)] mb-3" />
                        <p className="font-[family-name:var(--font-display)] text-lg font-semibold text-[var(--text-primary)]">
                          Solte seus documentos aqui
                        </p>
                        <p className="text-xs text-[var(--text-secondary)] mt-1">
                          Formatos aceitos: .docx, .pdf, .html, .htm, .md e .txt
                        </p>
                      </div>
                    </div>
                  )}

                  {(activeChatProject || isChatReadOnly) && (
                    <div className="flex flex-wrap items-center justify-center gap-2 mb-5">
                      {activeChatProject && (
                        <div className="inline-flex items-center gap-2 rounded-full bg-[var(--bg-surface)] border border-[var(--border-subtle)] px-3 py-1 text-xs font-medium text-[var(--text-primary)]">
                          <span
                            className="w-2.5 h-2.5 rounded-full shrink-0"
                            style={{
                              backgroundColor:
                                activeChatProject.color || "var(--accent)",
                            }}
                          />
                          <FolderKanban className="w-3.5 h-3.5 text-[var(--accent)]" />
                          <span>Projeto: {activeChatProject.name}</span>
                        </div>
                      )}
                      {isChatReadOnly && (
                        <div className="inline-flex items-center gap-1.5 rounded-full bg-[var(--warning-soft)] text-[var(--warning)] px-3 py-1 text-xs font-medium">
                          <Lock className="w-3.5 h-3.5" />
                          <span>Somente leitura</span>
                        </div>
                      )}
                    </div>
                  )}

                  <div className="w-full max-w-[48rem] mx-auto flex flex-col items-center text-center mb-6">
                    <div className="inline-flex items-center justify-center gap-3.5 flex-wrap">
                      {/* eslint-disable-next-line @next/next/no-img-element */}
                      <img
                        src={withBasePath("/brand/mascote-256.png")}
                        alt="Unooria GPT"
                        className="w-11 h-11 object-contain select-none shrink-0"
                      />
                      <h1
                        suppressHydrationWarning
                        className="font-[family-name:var(--font-display)] text-2xl sm:text-4xl font-medium tracking-tight text-[var(--text-primary)]"
                      >
                        {userDisplayName
                          ? `${greeting}, ${userDisplayName}`
                          : greeting}
                      </h1>
                    </div>
                  </div>

                  <div className="w-full">
                    <Composer
                      value={composerText}
                      onChange={setComposerText}
                      model={model}
                      models={availableModels}
                      onModelChange={setModel}
                      permissionMode={permissionMode}
                      onPermissionModeChange={handlePermissionModeChange}
                      attachedDocs={attachedDocs}
                      activeSkillsPluginsCount={activeSkillsPluginsCount}
                      activeMcpCount={activeMcpCount}
                      isStreaming={isStreaming}
                      uploadingDocs={uploadingDocs}
                      onSend={(override) => handleSendMessage(override)}
                      onStop={handleStop}
                      onUploadFiles={handleUploadFiles}
                      onDetachDoc={(docId) =>
                        setAttachedDocs((prev) =>
                          prev.filter((d) => d.id !== docId)
                        )
                      }
                      onPreviewDoc={(docId) => {
                        setPreviewDocId(docId);
                        setDocumentsDrawerOpen(true);
                      }}
                      onOpenDocumentsLibrary={() => {
                        setPreviewDocId(null);
                        setDocumentsDrawerOpen(true);
                      }}
                      onOpenStudio={() => setActiveView("studio")}
                      onOpenMcp={() => setActiveView("mcp")}
                    />
                  </div>
                </div>
              ) : (
                <>
                  <ChatArea
                    messages={messages}
                    isStreaming={isStreaming}
                    artifacts={artifacts}
                    permissionRequests={permissionRequests}
                    activeProject={activeChatProject}
                    readOnly={isChatReadOnly}
                    onSelectSuggestion={handleSelectSuggestion}
                    onDropFiles={handleUploadFiles}
                    onOpenSubscription={() => setSubscriptionModalOpen(true)}
                    onOpenArtifact={handleOpenArtifact}
                    onCreateArtifactFromCode={handleCreateArtifactFromCode}
                    onResolvePermission={handleResolvePermission}
                  />

                  <Composer
                    value={composerText}
                    onChange={setComposerText}
                    model={model}
                    models={availableModels}
                    onModelChange={setModel}
                    permissionMode={permissionMode}
                    onPermissionModeChange={handlePermissionModeChange}
                    attachedDocs={attachedDocs}
                    activeSkillsPluginsCount={activeSkillsPluginsCount}
                    activeMcpCount={activeMcpCount}
                    isStreaming={isStreaming}
                    uploadingDocs={uploadingDocs}
                    onSend={(override) => handleSendMessage(override)}
                    onStop={handleStop}
                    onUploadFiles={handleUploadFiles}
                    onDetachDoc={(docId) =>
                      setAttachedDocs((prev) =>
                        prev.filter((d) => d.id !== docId)
                      )
                    }
                    onPreviewDoc={(docId) => {
                      setPreviewDocId(docId);
                      setDocumentsDrawerOpen(true);
                    }}
                    onOpenDocumentsLibrary={() => {
                      setPreviewDocId(null);
                      setDocumentsDrawerOpen(true);
                    }}
                    onOpenStudio={() => setActiveView("studio")}
                    onOpenMcp={() => setActiveView("mcp")}
                  />
                </>
              )}
            </div>

            <ArtifactPanel
              open={artifactPanelOpen}
              artifacts={artifacts}
              selectedArtifactId={selectedArtifactId}
              fullscreen={artifactFullscreen}
              onSelectArtifact={(id) => setSelectedArtifactId(id)}
              onToggleFullscreen={() => setArtifactFullscreen((f) => !f)}
              onClose={() => {
                setArtifactPanelOpen(false);
                setArtifactFullscreen(false);
              }}
              onArtifactUpdated={handleArtifactUpdated}
              onDeleteArtifact={handleDeleteArtifact}
              readOnly={isChatReadOnly}
            />
          </div>
        ) : activeView === "projects" ? (
          <ProjectsView
            projects={projects}
            selectedProject={selectedProjectDetail}
            loadingProject={loadingProjectDetail}
            organization={organization}
            allConversations={conversations}
            onSelectProject={loadProjectDetail}
            onRefreshProjects={refreshProjects}
            onProjectUpdated={handleProjectUpdated}
            onOpenShareModal={(proj) => setShareModalProject(proj)}
            onStartChatInProject={(proj) => handleNewConversation(proj.id)}
            onOpenConversation={handleSelectConversation}
            onOpenArtifact={(art, fullscreen) => {
              setActiveChatProjectId(selectedProjectDetail?.id ?? null);
              setActiveView("chat");
              handleOpenArtifact(art, fullscreen);
            }}
            onPreviewDocument={(docId) => {
              setPreviewDocId(docId);
              setDocumentsDrawerOpen(true);
            }}
            onBackToChat={() => setActiveView("chat")}
          />
        ) : activeView === "artifacts" ? (
          <ArtifactsView
            artifacts={allArtifacts}
            loading={loadingAllArtifacts}
            conversations={conversations}
            projects={projects}
            organization={organization}
            onRefresh={refreshAllArtifacts}
            onOpenArtifact={handleOpenArtifact}
            onOpenConversation={handleSelectConversation}
            onOpenDesign={() => setActiveView("design")}
            onStartWithPrompt={handleStartWithPrompt}
            onDeleteArtifact={handleDeleteArtifact}
          />
        ) : activeView === "design" ? (
          <DesignStudioView
            overview={designOverview}
            loading={designLoading}
            projects={projects}
            authStatus={authStatus}
            models={availableModels}
            onRefreshOverview={refreshDesignOverview}
            onOpenSubscription={() => setSubscriptionModalOpen(true)}
            onOpenMcp={() => setActiveView("mcp")}
            onBackToChat={() => setActiveView("chat")}
          />
        ) : activeView === "mcp" ? (
          <McpManagerView
            overview={mcpOverview}
            loading={mcpLoading}
            projects={projects}
            onRefresh={refreshMcp}
            onOverviewChange={setMcpOverview}
            onBackToChat={() => setActiveView("chat")}
          />
        ) : (
          <SkillsPluginsStudio
            skills={skills}
            plugins={plugins}
            orgRegistry={orgRegistry}
            orgRegistryLoading={orgRegistryLoading}
            onRefreshRegistry={refreshRegistry}
            onRefreshOrgRegistry={refreshOrgRegistry}
            onOrgRegistryChange={setOrgRegistry}
            onBackToChat={() => setActiveView("chat")}
          />
        )}
      </main>

      {/* Painel de Artefato quando aberto fora da aba chat (ex: via aba Artefatos do Projeto) */}
      {activeView !== "chat" && artifactPanelOpen && (
        <ArtifactPanel
          open={artifactPanelOpen}
          artifacts={artifacts}
          selectedArtifactId={selectedArtifactId}
          fullscreen={artifactFullscreen}
          onSelectArtifact={(id) => setSelectedArtifactId(id)}
          onToggleFullscreen={() => setArtifactFullscreen((f) => !f)}
          onClose={() => {
            setArtifactPanelOpen(false);
            setArtifactFullscreen(false);
          }}
          onArtifactUpdated={handleArtifactUpdated}
          onDeleteArtifact={handleDeleteArtifact}
          readOnly={
            activeView === "projects"
              ? selectedProjectDetail?.current_user_role === "viewer"
              : false
          }
        />
      )}

      <SubscriptionModal
        open={subscriptionModalOpen}
        authStatus={authStatus}
        onClose={() => setSubscriptionModalOpen(false)}
        onAuthChanged={(status) => setAuthStatus(status)}
      />

      <DocumentsDrawer
        open={documentsDrawerOpen}
        documents={documents}
        attachedDocIds={attachedDocs.map((d) => d.id)}
        conversationId={activeConversationId}
        initialPreviewDocId={previewDocId}
        onClose={() => setDocumentsDrawerOpen(false)}
        onDocumentsChanged={refreshDocuments}
        onToggleAttach={handleToggleAttachDoc}
      />

      <ShareProjectModal
        open={Boolean(shareModalProject)}
        project={shareModalProject}
        organization={organization}
        onClose={() => setShareModalProject(null)}
        onProjectUpdated={handleProjectUpdated}
      />

      <OrganizationModal
        open={orgModalOpen}
        organization={organization}
        onClose={() => setOrgModalOpen(false)}
        onOrganizationChanged={refreshOrganization}
        onActiveOrgChanged={handleActiveOrgChanged}
      />
    </div>
  );
}
