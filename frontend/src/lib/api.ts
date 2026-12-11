import { clearStoredJwt, getStoredJwt } from "./auth";
import type {
  ArtifactDetailOut,
  ArtifactOut,
  AudioTranscribeResponse,
  AuthLoginResponse,
  AuthLogoutResponse,
  GithubCredentialsStatus,
  AuthModelsResponse,
  AuthStatus,
  SlashCommand,
  ChatStreamEvent,
  ConversationDetail,
  ConversationSummary,
  CustomMcpServerOut,
  DesignCategory,
  DesignCommandResponse,
  DesignCommentItem,
  DesignImportOrgSystemsResponse,
  DesignOverviewOut,
  DesignSessionDetailOut,
  DesignSystemOut,
  DesignVersionItem,
  DocumentDetailOut,
  DocumentOut,
  GitHubInspectResponse,
  GitHubInstallResponse,
  GoogleAuthConfigResponse,
  HealthResponse,
  McpActionResponse,
  McpOverviewOut,
  McpScope,
  McpTransport,
  MessageOut,
  OrgRegistryActionResponse,
  OrgRegistryOverviewOut,
  OrgUserOut,
  OrganizationDetailOut,
  PackageUpdatePayload,
  PermissionDecision,
  PermissionMode,
  PermissionRequestItem,
  PluginCreatePayload,
  PluginDetail,
  PluginSummary,
  ProjectDetailOut,
  ProjectSummaryOut,
  RegistryUploadResponse,
  SkillCreatePayload,
  SkillDetail,
  SkillSummary,
  ToolCallItem,
  ValidationResult,
} from "./types";
import { withBasePath } from "./basePath";

export const API_BASE_URL = (
  process.env.NEXT_PUBLIC_API_URL || "http://localhost:8000"
).replace(/\/+$/, "");

export class ApiError extends Error {
  status: number;
  detail: string;

  constructor(status: number, detail: string) {
    super(detail);
    this.status = status;
    this.detail = detail;
  }
}

interface RawRegistryFileItem {
  path: string;
  size_bytes: number;
  is_text: boolean;
  content: string | null;
}

interface RawSkillSummary {
  name: string;
  description: string;
  enabled: boolean;
  license?: string | null;
  allowed_tools?: string | string[] | null;
  files?: string[];
  updated_at: string;
}

interface RawSkillDetail extends RawSkillSummary {
  skill_md?: string;
  file_items?: RawRegistryFileItem[];
}

interface RawPluginSummary {
  name: string;
  version: string;
  description: string;
  author?: { name?: string; email?: string } | string | null;
  enabled: boolean;
  files?: string[];
  updated_at: string;
}

interface RawPluginDetail extends RawPluginSummary {
  plugin_json?: Record<string, unknown>;
  file_items?: RawRegistryFileItem[];
}

interface RawConversationOut {
  id: string;
  title: string;
  model?: string | null;
  permission_mode?: PermissionMode | null;
  claude_session_id?: string | null;
  project_id?: string | null;
  message_count?: number;
  created_at: string;
  updated_at: string;
}

interface RawMessageOut {
  id: string;
  role: string;
  content: string;
  thinking?: string | null;
  tool_calls?: Array<Record<string, unknown>> | null;
  attachments?: Array<Record<string, unknown> | string> | null;
  created_at: string;
}

interface RawConversationDetail extends RawConversationOut {
  documents?: DocumentOut[];
  messages?: RawMessageOut[];
  artifacts?: ArtifactOut[];
}

function normalizeAllowedTools(
  raw: string | string[] | null | undefined
): string[] {
  if (!raw) return [];
  if (Array.isArray(raw)) {
    return raw.map((item) => String(item).trim()).filter(Boolean);
  }
  return String(raw)
    .split(/[\s,]+/)
    .map((item) => item.trim())
    .filter(Boolean);
}

function isScriptFile(path: string): boolean {
  const lower = path.toLowerCase();
  return (
    lower.startsWith("scripts/") ||
    lower.includes("/scripts/") ||
    /\.(py|sh|js|ps1|ts)$/i.test(lower)
  );
}

function toFileContentsMap(
  items?: RawRegistryFileItem[]
): Record<string, string> {
  const map: Record<string, string> = {};
  if (!items) return map;
  for (const item of items) {
    if (typeof item.content === "string") {
      map[item.path] = item.content;
    }
  }
  return map;
}

function normalizeSkillSummary(raw: RawSkillSummary): SkillSummary {
  const files = raw.files || [];
  const scriptsCount = files.filter(isScriptFile).length;
  const hasSkillMd = files.includes("SKILL.md");
  const hasDesc = Boolean(raw.description?.trim());
  const validationErrors: string[] = [];
  if (!hasSkillMd) validationErrors.push("Arquivo 'SKILL.md' ausente.");
  if (!hasDesc) validationErrors.push("Campo 'description' ausente.");

  return {
    name: raw.name,
    description: raw.description || "",
    enabled: Boolean(raw.enabled),
    license: raw.license ?? null,
    allowed_tools: normalizeAllowedTools(raw.allowed_tools),
    has_scripts: scriptsCount > 0,
    scripts_count: scriptsCount,
    files,
    valid: validationErrors.length === 0,
    validation_errors: validationErrors,
    updated_at: raw.updated_at,
  };
}

function normalizeSkillDetail(raw: RawSkillDetail): SkillDetail {
  const summary = normalizeSkillSummary(raw);
  const fileContents = toFileContentsMap(raw.file_items);
  if (!fileContents["SKILL.md"] && typeof raw.skill_md === "string") {
    fileContents["SKILL.md"] = raw.skill_md;
  }
  return {
    ...summary,
    file_contents: fileContents,
  };
}

function formatPluginAuthor(
  author: { name?: string; email?: string } | string | null | undefined
): string | null {
  if (!author) return null;
  if (typeof author === "string") return author;
  const name = author.name?.trim() || "";
  const email = author.email?.trim() || "";
  if (name && email) return `${name} <${email}>`;
  return name || email || null;
}

function normalizePluginSummary(raw: RawPluginSummary): PluginSummary {
  const files = raw.files || [];
  const skillsSet = new Set<string>();
  const commandsList: string[] = [];
  const agentsList: string[] = [];

  for (const path of files) {
    const skillMatch = path.match(/^skills\/([^/]+)\/SKILL\.md$/);
    if (skillMatch) skillsSet.add(skillMatch[1]);
    const cmdMatch = path.match(/^commands\/(.+)\.md$/);
    if (cmdMatch) commandsList.push(cmdMatch[1]);
    const agentMatch = path.match(/^agents\/(.+)\.md$/);
    if (agentMatch) agentsList.push(agentMatch[1]);
  }

  const hasManifest = files.includes(".claude-plugin/plugin.json");
  const validationErrors: string[] = [];
  if (!hasManifest) {
    validationErrors.push("Manifesto '.claude-plugin/plugin.json' ausente.");
  }

  return {
    name: raw.name,
    version: raw.version || "1.0.0",
    description: raw.description || "",
    author: formatPluginAuthor(raw.author),
    enabled: Boolean(raw.enabled),
    skills_included: Array.from(skillsSet),
    commands_included: commandsList,
    agents_included: agentsList,
    has_scripts: files.some(isScriptFile),
    files,
    valid: validationErrors.length === 0,
    validation_errors: validationErrors,
    updated_at: raw.updated_at,
  };
}

function normalizePluginDetail(raw: RawPluginDetail): PluginDetail {
  const summary = normalizePluginSummary(raw);
  const fileContents = toFileContentsMap(raw.file_items);
  const manifest = raw.plugin_json || {};
  if (!fileContents[".claude-plugin/plugin.json"] && raw.plugin_json) {
    fileContents[".claude-plugin/plugin.json"] = JSON.stringify(
      raw.plugin_json,
      null,
      2
    );
  }
  return {
    ...summary,
    manifest,
    file_contents: fileContents,
  };
}

function normalizeToolResultContent(content: unknown): string {
  if (content === null || content === undefined) return "";
  if (typeof content === "string") return content;
  if (Array.isArray(content)) {
    const texts = content
      .map((item) => {
        if (typeof item === "string") return item;
        if (item && typeof item === "object" && "text" in item) {
          return String((item as { text?: unknown }).text ?? "");
        }
        return JSON.stringify(item);
      })
      .filter(Boolean);
    return texts.join("\n");
  }
  return JSON.stringify(content, null, 2);
}

function normalizeMessage(raw: RawMessageOut): MessageOut {
  const toolCalls: ToolCallItem[] | null = Array.isArray(raw.tool_calls)
    ? raw.tool_calls.map((tc) => {
        const isErr = Boolean(tc.is_error);
        const rawStatus = String(tc.status || "done");
        const status: "running" | "done" | "error" =
          rawStatus === "running"
            ? "running"
            : isErr || rawStatus === "error"
            ? "error"
            : "done";
        const resultRaw = tc.result !== undefined ? tc.result : tc.output;
        return {
          id: String(tc.id || ""),
          name: String(tc.name || "tool"),
          input:
            tc.input && typeof tc.input === "object"
              ? (tc.input as Record<string, unknown>)
              : {},
          result:
            resultRaw !== undefined && resultRaw !== null
              ? normalizeToolResultContent(resultRaw)
              : null,
          is_error: isErr,
          status,
        };
      })
    : null;

  return {
    id: raw.id,
    role: raw.role,
    content: raw.content || "",
    thinking: raw.thinking || null,
    tool_calls: toolCalls && toolCalls.length > 0 ? toolCalls : null,
    attachments: raw.attachments ?? null,
    created_at: raw.created_at,
  };
}

function normalizeConversationSummary(
  raw: RawConversationOut
): ConversationSummary {
  return {
    id: raw.id,
    title: raw.title,
    model: raw.model || "sonnet",
    permission_mode: raw.permission_mode || "default",
    claude_session_id: raw.claude_session_id ?? null,
    project_id: raw.project_id ?? null,
    message_count: raw.message_count ?? 0,
    created_at: raw.created_at,
    updated_at: raw.updated_at,
  };
}

export function getAuthHeaders(): Record<string, string> {
  const headers: Record<string, string> = {};
  const token = getStoredJwt();
  if (token) {
    headers["Authorization"] = `Bearer ${token}`;
  }
  return headers;
}

function handleUnauthorizedResponse(): void {
  if (typeof window === "undefined") return;
  clearStoredJwt();
  const { pathname, origin } = window.location;
  if (pathname !== withBasePath("/login") && pathname !== withBasePath("/auth/callback")) {
    window.location.replace(`${origin}${withBasePath("/login")}`);
  }
}

export function appendAuthTokenToUrl(url: string): string {
  const token = getStoredJwt();
  if (!token) return url;
  const separator = url.includes("?") ? "&" : "?";
  return `${url}${separator}token=${encodeURIComponent(token)}`;
}

async function requestJson<T>(
  path: string,
  init?: RequestInit
): Promise<T> {
  const url = `${API_BASE_URL}${path}`;
  const isFormData =
    typeof FormData !== "undefined" && init?.body instanceof FormData;

  const headers = new Headers(init?.headers);
  if (!isFormData && !headers.has("Content-Type") && init?.body !== undefined) {
    headers.set("Content-Type", "application/json");
  }
  for (const [key, value] of Object.entries(getAuthHeaders())) {
    if (!headers.has(key)) {
      headers.set(key, value);
    }
  }

  const res = await fetch(url, {
    ...init,
    headers,
    cache: "no-store",
  });

  if (!res.ok) {
    if (res.status === 401) {
      handleUnauthorizedResponse();
    }
    let detail = `Erro HTTP ${res.status}`;
    try {
      const data = await res.json();
      if (typeof data?.detail === "string") {
        detail = data.detail;
      } else if (typeof data?.message === "string") {
        detail = data.message;
      } else if (Array.isArray(data?.detail)) {
        detail = data.detail
          .map((d: { msg?: string }) => d?.msg || JSON.stringify(d))
          .join("; ");
      }
    } catch {
      try {
        const text = await res.text();
        if (text) detail = text;
      } catch {
        // ignore
      }
    }
    throw new ApiError(res.status, detail);
  }

  return (await res.json()) as T;
}

// Health & Auth
export async function getHealth(): Promise<HealthResponse> {
  return requestJson<HealthResponse>("/api/health");
}

export async function getAuthStatus(): Promise<AuthStatus> {
  return requestJson<AuthStatus>("/api/auth/status");
}

export async function getAuthModels(
  refresh = false
): Promise<AuthModelsResponse> {
  return requestJson<AuthModelsResponse>(
    `/api/auth/models${refresh ? "?refresh=true" : ""}`
  );
}

export async function loginAuth(
  email?: string | null
): Promise<AuthLoginResponse> {
  return requestJson<AuthLoginResponse>("/api/auth/login", {
    method: "POST",
    body: JSON.stringify({ email: email ?? null }),
  });
}

export async function getSlashCommands(refresh = false): Promise<SlashCommand[]> {
  return requestJson<SlashCommand[]>(
    `/api/auth/commands${refresh ? "?refresh=true" : ""}`
  );
}

export async function submitLoginCode(code: string): Promise<AuthStatus> {
  return requestJson<AuthStatus>("/api/auth/login/code", {
    method: "POST",
    body: JSON.stringify({ code }),
  });
}

export async function startSetupToken(): Promise<AuthLoginResponse> {
  return requestJson<AuthLoginResponse>("/api/auth/setup-token", {
    method: "POST",
  });
}

export async function saveSubscriptionToken(
  oauthToken: string
): Promise<AuthStatus> {
  return requestJson<AuthStatus>("/api/auth/token", {
    method: "POST",
    body: JSON.stringify({ oauth_token: oauthToken }),
  });
}

export async function getGithubCredentials(): Promise<GithubCredentialsStatus> {
  return requestJson<GithubCredentialsStatus>("/api/auth/github");
}

export async function saveGithubCredentials(
  token: string
): Promise<GithubCredentialsStatus> {
  return requestJson<GithubCredentialsStatus>("/api/auth/github", {
    method: "PUT",
    body: JSON.stringify({ token }),
  });
}

export async function deleteGithubCredentials(): Promise<GithubCredentialsStatus> {
  return requestJson<GithubCredentialsStatus>("/api/auth/github", {
    method: "DELETE",
  });
}

export async function logoutAuth(): Promise<AuthLogoutResponse> {
  const res = await requestJson<{
    logged_out?: boolean;
    success?: boolean;
  }>("/api/auth/logout", {
    method: "POST",
  });
  return {
    logged_out: Boolean(res.logged_out ?? res.success),
  };
}

// Plataforma Auth (Google OAuth 2.0 + JWT)
export async function getGoogleAuthConfig(): Promise<GoogleAuthConfigResponse> {
  return requestJson<GoogleAuthConfigResponse>("/api/auth/google/config");
}

export async function getCurrentMe(): Promise<OrgUserOut> {
  return requestJson<OrgUserOut>("/api/auth/me");
}

export async function logoutPlatformUser(): Promise<{ ok: boolean }> {
  return requestJson<{ ok: boolean }>("/api/auth/user/logout", {
    method: "POST",
  });
}

export function getGoogleLoginUrl(nextPath = "/"): string {
  return `${API_BASE_URL}/api/auth/google/login?next=${encodeURIComponent(
    nextPath
  )}`;
}

// Documents
export async function listDocuments(
  conversationId?: string | null,
  projectId?: string | null
): Promise<DocumentOut[]> {
  const params = new URLSearchParams();
  if (conversationId) params.set("conversation_id", conversationId);
  if (projectId) params.set("project_id", projectId);
  const qs = params.toString();
  const query = qs ? `?${qs}` : "";
  const data = await requestJson<DocumentOut[] | { documents: DocumentOut[] }>(
    `/api/documents${query}`
  );
  return Array.isArray(data) ? data : data.documents || [];
}

export async function uploadDocuments(
  files: File[],
  conversationId?: string | null,
  projectId?: string | null
): Promise<DocumentOut[]> {
  const uploaded = await Promise.all(
    files.map(async (file) => {
      const form = new FormData();
      form.append("file", file);
      if (conversationId) {
        form.append("conversation_id", conversationId);
      }
      if (projectId) {
        form.append("project_id", projectId);
      }
      const data = await requestJson<
        DocumentOut | { documents: DocumentOut[] }
      >("/api/documents/upload", {
        method: "POST",
        body: form,
      });
      if ("documents" in data && Array.isArray(data.documents)) {
        return data.documents;
      }
      return [data as DocumentOut];
    })
  );
  return uploaded.flat();
}

export async function getDocumentDetail(
  docId: string
): Promise<DocumentDetailOut> {
  return requestJson<DocumentDetailOut>(
    `/api/documents/${encodeURIComponent(docId)}`
  );
}

export async function deleteDocument(
  docId: string
): Promise<{ deleted: boolean }> {
  return requestJson<{ deleted: boolean }>(
    `/api/documents/${encodeURIComponent(docId)}`,
    { method: "DELETE" }
  );
}

export async function transcribeAudio(
  blob: Blob,
  filename = "gravacao.webm",
  language = "pt-BR"
): Promise<AudioTranscribeResponse> {
  const formData = new FormData();
  formData.append("file", blob, filename);
  formData.append("language", language);

  const res = await fetch(`${API_BASE_URL}/api/audio/transcribe`, {
    method: "POST",
    headers: getAuthHeaders(),
    body: formData,
    cache: "no-store",
  });

  if (!res.ok) {
    if (res.status === 401) {
      handleUnauthorizedResponse();
    }
    let detail = `Erro HTTP ${res.status}`;
    try {
      const data = await res.json();
      if (typeof data?.detail === "string") {
        detail = data.detail;
      } else if (typeof data?.message === "string") {
        detail = data.message;
      } else if (Array.isArray(data?.detail)) {
        detail = data.detail
          .map((d: { msg?: string }) => d?.msg || JSON.stringify(d))
          .join("; ");
      }
    } catch {
      try {
        const text = await res.text();
        if (text) detail = text;
      } catch {
        // ignore
      }
    }
    throw new ApiError(res.status, detail);
  }

  return (await res.json()) as AudioTranscribeResponse;
}

// Conversations
export async function listConversations(
  projectId?: string | null
): Promise<ConversationSummary[]> {
  const query = projectId
    ? `?project_id=${encodeURIComponent(projectId)}`
    : "";
  const data = await requestJson<
    RawConversationOut[] | { conversations: RawConversationOut[] }
  >(`/api/conversations${query}`);
  const list = Array.isArray(data) ? data : data.conversations || [];
  return list.map(normalizeConversationSummary);
}

export async function createConversation(
  title: string,
  model: string,
  projectId?: string | null,
  permissionMode?: PermissionMode
): Promise<ConversationDetail> {
  const data = await requestJson<RawConversationDetail>("/api/conversations", {
    method: "POST",
    body: JSON.stringify({
      title,
      model,
      ...(projectId !== undefined ? { project_id: projectId } : {}),
      ...(permissionMode !== undefined
        ? { permission_mode: permissionMode }
        : {}),
    }),
  });
  return {
    ...normalizeConversationSummary(data),
    documents: data.documents || [],
    messages: (data.messages || []).map(normalizeMessage),
    artifacts: data.artifacts || [],
  };
}

export async function getConversation(
  convId: string
): Promise<ConversationDetail> {
  const [data, docs] = await Promise.all([
    requestJson<RawConversationDetail>(
      `/api/conversations/${encodeURIComponent(convId)}`
    ),
    listDocuments(convId).catch(() => [] as DocumentOut[]),
  ]);
  const summary = normalizeConversationSummary(data);
  const messages = (data.messages || []).map(normalizeMessage);
  return {
    id: summary.id,
    title: summary.title,
    model: summary.model,
    permission_mode: summary.permission_mode,
    claude_session_id: summary.claude_session_id,
    project_id: summary.project_id ?? null,
    created_at: summary.created_at,
    updated_at: summary.updated_at,
    documents: data.documents || docs,
    messages,
    artifacts: data.artifacts || [],
  };
}

export async function updateConversation(
  convId: string,
  patch: {
    title?: string;
    model?: string;
    project_id?: string | null;
    permission_mode?: PermissionMode;
  }
): Promise<ConversationSummary> {
  const data = await requestJson<RawConversationOut>(
    `/api/conversations/${encodeURIComponent(convId)}`,
    {
      method: "PATCH",
      body: JSON.stringify(patch),
    }
  );
  return normalizeConversationSummary(data);
}

export async function deleteConversation(
  convId: string
): Promise<{ deleted: boolean }> {
  return requestJson<{ deleted: boolean }>(
    `/api/conversations/${encodeURIComponent(convId)}`,
    { method: "DELETE" }
  );
}

// Chat SSE Stream
export async function streamChat(
  payload: {
    conversation_id: string | null;
    message: string;
    document_ids: string[];
    model: string;
    project_id?: string | null;
    permission_mode?: PermissionMode;
  },
  onEvent: (event: ChatStreamEvent) => void,
  signal?: AbortSignal
): Promise<void> {
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
    ...getAuthHeaders(),
  };

  const res = await fetch(`${API_BASE_URL}/api/chat/stream`, {
    method: "POST",
    headers,
    body: JSON.stringify(payload),
    signal,
  });

  if (!res.ok) {
    if (res.status === 401) {
      handleUnauthorizedResponse();
    }
    let detail = `Falha na conexão de streaming (HTTP ${res.status})`;
    try {
      const errData = await res.json();
      detail = errData?.detail || errData?.message || detail;
    } catch {
      // ignore
    }
    throw new ApiError(res.status, detail);
  }

  if (!res.body) {
    throw new Error("O servidor não retornou um stream de resposta.");
  }

  const reader = res.body.getReader();
  const decoder = new TextDecoder("utf-8");
  let buffer = "";
  let emittedConversationId: string | null = payload.conversation_id;

  const processChunkBlock = (block: string) => {
    const lines = block.split(/\r?\n/);
    const dataLines: string[] = [];
    for (const line of lines) {
      if (line.startsWith("data:")) {
        dataLines.push(line.slice(5).trimStart());
      }
    }
    if (dataLines.length === 0) return;
    const rawText = dataLines.join("\n").trim();
    if (!rawText || rawText === "[DONE]") return;
    try {
      const raw = JSON.parse(rawText) as Record<string, unknown>;
      const convId =
        typeof raw.conversation_id === "string" ? raw.conversation_id : null;
      if (convId && convId !== emittedConversationId) {
        emittedConversationId = convId;
        onEvent({
          type: "conversation",
          conversation_id: convId,
          title: typeof raw.title === "string" ? raw.title : "",
        });
      }

      const eventType = String(raw.type || "");
      if (eventType === "conversation" && convId) {
        onEvent({
          type: "conversation",
          conversation_id: convId,
          title: typeof raw.title === "string" ? raw.title : "",
        });
      } else if (eventType === "thinking_delta") {
        onEvent({
          type: "thinking_delta",
          delta: String(raw.delta ?? ""),
        });
      } else if (eventType === "text_delta") {
        onEvent({
          type: "text_delta",
          delta: String(raw.delta ?? ""),
        });
      } else if (eventType === "tool_use") {
        const toolObj =
          raw.tool && typeof raw.tool === "object"
            ? (raw.tool as {
                id?: unknown;
                name?: unknown;
                input?: Record<string, unknown>;
              })
            : { id: raw.id, name: raw.name, input: raw.input };
        onEvent({
          type: "tool_use",
          tool: {
            id: String(toolObj.id ?? ""),
            name: String(toolObj.name ?? "tool"),
            input:
              toolObj.input && typeof toolObj.input === "object"
                ? (toolObj.input as Record<string, unknown>)
                : {},
          },
        });
      } else if (eventType === "tool_result") {
        onEvent({
          type: "tool_result",
          tool_use_id: String(raw.tool_use_id ?? ""),
          content: normalizeToolResultContent(raw.content),
          is_error: Boolean(raw.is_error),
        });
      } else if (eventType === "permission_request") {
        const reqObj = (
          raw.request && typeof raw.request === "object" ? raw.request : raw
        ) as Record<string, unknown>;
        if (reqObj && reqObj.id) {
          const parsedRequest: PermissionRequestItem = {
            id: String(reqObj.id),
            conversation_id: String(
              reqObj.conversation_id ?? convId ?? payload.conversation_id ?? ""
            ),
            tool_name: String(reqObj.tool_name ?? "tool"),
            tool_input:
              reqObj.tool_input && typeof reqObj.tool_input === "object"
                ? (reqObj.tool_input as Record<string, unknown>)
                : {},
            title: typeof reqObj.title === "string" ? reqObj.title : null,
            display_name:
              typeof reqObj.display_name === "string"
                ? reqObj.display_name
                : null,
            description:
              typeof reqObj.description === "string"
                ? reqObj.description
                : null,
            blocked_path:
              typeof reqObj.blocked_path === "string"
                ? reqObj.blocked_path
                : null,
            decision_reason:
              typeof reqObj.decision_reason === "string"
                ? reqObj.decision_reason
                : null,
            suggestions: Array.isArray(reqObj.suggestions)
              ? (reqObj.suggestions as Record<string, unknown>[])
              : undefined,
            status:
              reqObj.status === "allowed" || reqObj.status === "denied"
                ? reqObj.status
                : "pending",
          };
          onEvent({
            type: "permission_request",
            request: parsedRequest,
          });
        }
      } else if (eventType === "permission_resolved") {
        onEvent({
          type: "permission_resolved",
          request_id: String(raw.request_id ?? ""),
          decision: String(raw.decision ?? ""),
          new_permission_mode:
            typeof raw.new_permission_mode === "string"
              ? (raw.new_permission_mode as PermissionMode)
              : null,
          answers:
            raw.answers && typeof raw.answers === "object"
              ? Object.fromEntries(
                  Object.entries(raw.answers as Record<string, unknown>).map(
                    ([k, v]) => [k, String(v)]
                  )
                )
              : undefined,
        });
      } else if (eventType === "registry_updated") {
        onEvent({
          type: "registry_updated",
          skills_imported: Array.isArray(raw.skills_imported)
            ? raw.skills_imported.map((item) => String(item))
            : [],
        });
      } else if (eventType === "artifact") {
        const artifactObj = (raw.artifact ?? raw) as ArtifactOut;
        if (artifactObj && typeof artifactObj === "object" && artifactObj.id) {
          onEvent({
            type: "artifact",
            artifact: artifactObj,
          });
        }
      } else if (eventType === "done") {
        onEvent({
          type: "done",
          message_id: String(raw.message_id ?? ""),
          claude_session_id: String(
            raw.claude_session_id ?? raw.session_id ?? ""
          ),
          duration_ms: Number(raw.duration_ms ?? 0),
        });
      } else if (eventType === "error") {
        onEvent({
          type: "error",
          code: String(raw.code ?? "AGENT_ERROR"),
          message: String(raw.message ?? "Erro desconhecido."),
        });
      }
    } catch {
      // Ignora eventos malformados parciais
    }
  };

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });

    let sepIndex = buffer.search(/\r?\n\r?\n/);
    while (sepIndex !== -1) {
      const block = buffer.slice(0, sepIndex);
      const match = buffer.slice(sepIndex).match(/^\r?\n\r?\n/);
      const skip = match ? match[0].length : 2;
      buffer = buffer.slice(sepIndex + skip);
      if (block.trim()) {
        processChunkBlock(block);
      }
      sepIndex = buffer.search(/\r?\n\r?\n/);
    }
  }

  if (buffer.trim()) {
    processChunkBlock(buffer);
  }
}

export async function stopChat(convId: string): Promise<{ stopped: boolean }> {
  return requestJson<{ stopped: boolean }>(
    `/api/chat/${encodeURIComponent(convId)}/stop`,
    { method: "POST" }
  );
}

export async function resolvePermission(
  requestId: string,
  payload: {
    decision: PermissionDecision;
    message?: string | null;
    answers?: Record<string, string> | null;
  }
): Promise<{ request_id: string; resolved: boolean; decision: string }> {
  return requestJson<{
    request_id: string;
    resolved: boolean;
    decision: string;
  }>(`/api/chat/permissions/${encodeURIComponent(requestId)}`, {
    method: "POST",
    body: JSON.stringify(payload),
  });
}

// Skills
export async function listSkills(): Promise<SkillSummary[]> {
  const data = await requestJson<
    RawSkillSummary[] | { skills: RawSkillSummary[] }
  >("/api/skills");
  const list = Array.isArray(data) ? data : data.skills || [];
  return list.map(normalizeSkillSummary);
}

export async function getSkill(name: string): Promise<SkillDetail> {
  const data = await requestJson<RawSkillDetail>(
    `/api/skills/${encodeURIComponent(name)}`
  );
  return normalizeSkillDetail(data);
}

export async function createSkill(
  payload: SkillCreatePayload
): Promise<SkillDetail> {
  const body = {
    name: payload.name,
    description: payload.description,
    license: payload.license || null,
    allowed_tools: payload.allowed_tools ?? null,
    instructions: payload.instructions_markdown ?? null,
    skill_md: payload.raw_skill_md ?? null,
    files: payload.files,
  };
  const data = await requestJson<RawSkillDetail>("/api/skills", {
    method: "POST",
    body: JSON.stringify(body),
  });
  return normalizeSkillDetail(data);
}

export async function updateSkill(
  name: string,
  payload: PackageUpdatePayload
): Promise<SkillDetail> {
  const skillMdFile = payload.files.find((f) => f.path === "SKILL.md");
  const body = {
    enabled: payload.enabled,
    skill_md: skillMdFile ? skillMdFile.content : null,
    files: payload.files,
  };
  const data = await requestJson<RawSkillDetail>(
    `/api/skills/${encodeURIComponent(name)}`,
    {
      method: "PUT",
      body: JSON.stringify(body),
    }
  );
  return normalizeSkillDetail(data);
}

export async function toggleSkill(
  name: string,
  enabled: boolean
): Promise<SkillSummary> {
  await requestJson(`/api/skills/${encodeURIComponent(name)}/toggle`, {
    method: "PATCH",
    body: JSON.stringify({ enabled }),
  });
  return getSkill(name);
}

export async function validateSkill(name: string): Promise<ValidationResult> {
  const res = await requestJson<{
    valid: boolean;
    errors?: string[];
    warnings?: string[];
    cli_output?: string | null;
  }>(`/api/skills/${encodeURIComponent(name)}/validate`, { method: "POST" });
  return {
    valid: Boolean(res.valid),
    errors: res.errors || [],
    warnings: res.warnings || [],
    cli_output: res.cli_output || "",
  };
}

export function getSkillExportUrl(name: string): string {
  return appendAuthTokenToUrl(
    `${API_BASE_URL}/api/skills/${encodeURIComponent(name)}/export`
  );
}

export async function deleteSkill(name: string): Promise<{ deleted: boolean }> {
  return requestJson<{ deleted: boolean }>(
    `/api/skills/${encodeURIComponent(name)}`,
    { method: "DELETE" }
  );
}

// Plugins
export async function listPlugins(): Promise<PluginSummary[]> {
  const data = await requestJson<
    RawPluginSummary[] | { plugins: RawPluginSummary[] }
  >("/api/plugins");
  const list = Array.isArray(data) ? data : data.plugins || [];
  return list.map(normalizePluginSummary);
}

export async function getPlugin(name: string): Promise<PluginDetail> {
  const data = await requestJson<RawPluginDetail>(
    `/api/plugins/${encodeURIComponent(name)}`
  );
  return normalizePluginDetail(data);
}

export async function createPlugin(
  payload: PluginCreatePayload
): Promise<PluginDetail> {
  let parsedPluginJson: Record<string, unknown> | null = null;
  const manifestContent =
    payload.raw_plugin_json ||
    payload.files.find((f) => f.path === ".claude-plugin/plugin.json")?.content;
  if (manifestContent) {
    try {
      parsedPluginJson = JSON.parse(manifestContent) as Record<string, unknown>;
    } catch {
      parsedPluginJson = null;
    }
  }

  const author =
    payload.author_name?.trim()
      ? {
          name: payload.author_name.trim(),
          ...(payload.author_email?.trim()
            ? { email: payload.author_email.trim() }
            : {}),
        }
      : undefined;

  const body = {
    name: payload.name,
    version: payload.version,
    description: payload.description,
    author,
    plugin_json: parsedPluginJson,
    files: payload.files,
  };
  const data = await requestJson<RawPluginDetail>("/api/plugins", {
    method: "POST",
    body: JSON.stringify(body),
  });
  return normalizePluginDetail(data);
}

export async function updatePlugin(
  name: string,
  payload: PackageUpdatePayload
): Promise<PluginDetail> {
  let parsedPluginJson: Record<string, unknown> | null = null;
  const manifestFile = payload.files.find(
    (f) => f.path === ".claude-plugin/plugin.json"
  );
  if (manifestFile) {
    try {
      parsedPluginJson = JSON.parse(manifestFile.content) as Record<
        string,
        unknown
      >;
    } catch {
      throw new ApiError(
        400,
        "O arquivo '.claude-plugin/plugin.json' contém JSON inválido."
      );
    }
  }

  const body = {
    enabled: payload.enabled,
    plugin_json: parsedPluginJson,
    files: payload.files,
  };
  const data = await requestJson<RawPluginDetail>(
    `/api/plugins/${encodeURIComponent(name)}`,
    {
      method: "PUT",
      body: JSON.stringify(body),
    }
  );
  return normalizePluginDetail(data);
}

export async function togglePlugin(
  name: string,
  enabled: boolean
): Promise<PluginSummary> {
  await requestJson(`/api/plugins/${encodeURIComponent(name)}/toggle`, {
    method: "PATCH",
    body: JSON.stringify({ enabled }),
  });
  return getPlugin(name);
}

export async function validatePlugin(name: string): Promise<ValidationResult> {
  const res = await requestJson<{
    valid: boolean;
    errors?: string[];
    warnings?: string[];
    cli_output?: string | null;
  }>(`/api/plugins/${encodeURIComponent(name)}/validate`, { method: "POST" });
  return {
    valid: Boolean(res.valid),
    errors: res.errors || [],
    warnings: res.warnings || [],
    cli_output: res.cli_output || "",
  };
}

export function getPluginExportUrl(name: string): string {
  return appendAuthTokenToUrl(
    `${API_BASE_URL}/api/plugins/${encodeURIComponent(name)}/export`
  );
}

export async function deletePlugin(
  name: string
): Promise<{ deleted: boolean }> {
  return requestJson<{ deleted: boolean }>(
    `/api/plugins/${encodeURIComponent(name)}`,
    { method: "DELETE" }
  );
}

// Registry Upload
export async function uploadRegistryPackage(params: {
  files: File[];
  target_kind: "auto" | "skill" | "plugin";
  package_name?: string | null;
  relative_paths?: string[] | null;
}): Promise<RegistryUploadResponse> {
  const form = new FormData();
  for (const file of params.files) {
    form.append("files", file);
  }
  if (params.target_kind !== "auto") {
    form.append("kind", params.target_kind);
  }
  if (params.package_name?.trim()) {
    form.append("name", params.package_name.trim());
  }
  if (params.relative_paths && params.relative_paths.length > 0) {
    form.append("relative_paths", JSON.stringify(params.relative_paths));
  }

  const res = await requestJson<{
    kind: "skill" | "plugin";
    name: string;
  }>("/api/registry/upload", {
    method: "POST",
    body: form,
  });

  const detail =
    res.kind === "skill" ? await getSkill(res.name) : await getPlugin(res.name);

  return {
    kind: res.kind,
    name: res.name,
    detail,
  };
}

// GitHub Registry & Organization Registry
export async function inspectGitHubRegistry(payload: {
  url: string;
  branch?: string | null;
  token?: string | null;
}): Promise<GitHubInspectResponse> {
  return requestJson<GitHubInspectResponse>("/api/registry/github/inspect", {
    method: "POST",
    body: JSON.stringify({
      url: payload.url,
      branch: payload.branch ?? null,
      token: payload.token ?? null,
    }),
  });
}

export async function installFromGitHubRegistry(payload: {
  url: string;
  branch?: string | null;
  token?: string | null;
  selected_paths?: string[] | null;
  enabled?: boolean;
}): Promise<GitHubInstallResponse> {
  return requestJson<GitHubInstallResponse>("/api/registry/github/install", {
    method: "POST",
    body: JSON.stringify({
      url: payload.url,
      branch: payload.branch ?? null,
      token: payload.token ?? null,
      selected_paths: payload.selected_paths ?? null,
      enabled: payload.enabled ?? true,
    }),
  });
}

export async function getOrgRegistryOverview(
  refresh = false
): Promise<OrgRegistryOverviewOut> {
  return requestJson<OrgRegistryOverviewOut>(
    `/api/registry/org?refresh=${refresh ? "true" : "false"}`
  );
}

export async function updateOrgRegistrySettings(
  useOrgRegistry: boolean
): Promise<OrgRegistryOverviewOut> {
  return requestJson<OrgRegistryOverviewOut>("/api/registry/org/settings", {
    method: "PATCH",
    body: JSON.stringify({ use_org_registry: useOrgRegistry }),
  });
}

export async function addOrgMarketplace(
  cliName: string
): Promise<OrgRegistryActionResponse> {
  return requestJson<OrgRegistryActionResponse>(
    "/api/registry/org/marketplaces/add",
    {
      method: "POST",
      body: JSON.stringify({ cli_name: cliName }),
    }
  );
}

export async function installOrgPlugin(
  pluginSpec: string
): Promise<OrgRegistryActionResponse> {
  return requestJson<OrgRegistryActionResponse>(
    "/api/registry/org/plugins/install",
    {
      method: "POST",
      body: JSON.stringify({ plugin_spec: pluginSpec }),
    }
  );
}

export async function importOrgRegistryItem(
  kind: "skill" | "plugin",
  name: string
): Promise<RegistryUploadResponse> {
  const res = await requestJson<RegistryUploadResponse>(
    "/api/registry/org/import",
    {
      method: "POST",
      body: JSON.stringify({ kind, name }),
    }
  );
  if (!res.detail || !("file_contents" in res.detail)) {
    const detail =
      res.kind === "skill" ? await getSkill(res.name) : await getPlugin(res.name);
    return {
      kind: res.kind,
      name: res.name,
      detail,
    };
  }
  return res;
}

// Artifacts
export async function listArtifacts(params?: {
  conversationId?: string | null;
  projectId?: string | null;
}): Promise<ArtifactOut[]> {
  const qs = new URLSearchParams();
  if (params?.conversationId) qs.set("conversation_id", params.conversationId);
  if (params?.projectId) qs.set("project_id", params.projectId);
  const query = qs.toString() ? `?${qs.toString()}` : "";
  const data = await requestJson<ArtifactOut[] | { artifacts: ArtifactOut[] }>(
    `/api/artifacts${query}`
  );
  return Array.isArray(data) ? data : data.artifacts || [];
}

export async function createArtifact(payload: {
  conversation_id?: string | null;
  project_id?: string | null;
  title?: string | null;
  filename: string;
  content: string;
  language?: string | null;
}): Promise<ArtifactDetailOut> {
  return requestJson<ArtifactDetailOut>("/api/artifacts", {
    method: "POST",
    body: JSON.stringify(payload),
  });
}

export async function getArtifactDetail(
  artifactId: string
): Promise<ArtifactDetailOut> {
  return requestJson<ArtifactDetailOut>(
    `/api/artifacts/${encodeURIComponent(artifactId)}`
  );
}

export async function updateArtifact(
  artifactId: string,
  payload: { content: string; title?: string }
): Promise<ArtifactDetailOut> {
  return requestJson<ArtifactDetailOut>(
    `/api/artifacts/${encodeURIComponent(artifactId)}`,
    {
      method: "PUT",
      body: JSON.stringify(payload),
    }
  );
}

export async function deleteArtifact(
  artifactId: string
): Promise<{ deleted: boolean }> {
  return requestJson<{ deleted: boolean }>(
    `/api/artifacts/${encodeURIComponent(artifactId)}`,
    { method: "DELETE" }
  );
}

export function getArtifactRawUrl(
  artifactId: string,
  download = false
): string {
  return appendAuthTokenToUrl(
    `${API_BASE_URL}/api/artifacts/${encodeURIComponent(artifactId)}/raw${
      download ? "?download=1" : ""
    }`
  );
}

/** URL do arquivo ORIGINAL de um documento enviado (PDF, Word, HTML...), com o token. */
export function getDocumentRawUrl(docId: string, download = false): string {
  return appendAuthTokenToUrl(
    `${API_BASE_URL}/api/documents/${encodeURIComponent(docId)}/raw${
      download ? "?download=1" : ""
    }`
  );
}

// Organization
export async function getOrganization(): Promise<OrganizationDetailOut> {
  return requestJson<OrganizationDetailOut>("/api/organization");
}

export async function updateOrganization(patch: {
  name?: string;
  domain?: string;
}): Promise<OrganizationDetailOut> {
  return requestJson<OrganizationDetailOut>("/api/organization", {
    method: "PATCH",
    body: JSON.stringify(patch),
  });
}

export async function createOrganization(payload: {
  name: string;
  domain?: string;
}): Promise<OrganizationDetailOut> {
  return requestJson<OrganizationDetailOut>("/api/organizations", {
    method: "POST",
    body: JSON.stringify(payload),
  });
}

export async function activateOrganization(
  orgId: string
): Promise<OrganizationDetailOut> {
  return requestJson<OrganizationDetailOut>(
    `/api/organizations/${encodeURIComponent(orgId)}/activate`,
    { method: "POST" }
  );
}

export async function leaveOrganization(): Promise<OrganizationDetailOut> {
  return requestJson<OrganizationDetailOut>("/api/organization/leave", {
    method: "POST",
  });
}

export async function createOrgUser(payload: {
  name: string;
  email: string;
  role: "admin" | "member" | string;
}): Promise<OrgUserOut> {
  return requestJson<OrgUserOut>("/api/organization/users", {
    method: "POST",
    body: JSON.stringify(payload),
  });
}

export async function updateOrgUserRole(
  userId: string,
  role: "admin" | "member"
): Promise<OrgUserOut> {
  return requestJson<OrgUserOut>(
    `/api/organization/users/${encodeURIComponent(userId)}`,
    { method: "PATCH", body: JSON.stringify({ role }) }
  );
}

export async function deleteOrgUser(
  userId: string
): Promise<{ deleted: boolean }> {
  return requestJson<{ deleted: boolean }>(
    `/api/organization/users/${encodeURIComponent(userId)}`,
    { method: "DELETE" }
  );
}

// Projects
export async function listProjects(): Promise<ProjectSummaryOut[]> {
  const data = await requestJson<
    ProjectSummaryOut[] | { projects: ProjectSummaryOut[] }
  >("/api/projects");
  return Array.isArray(data) ? data : data.projects || [];
}

export async function createProject(payload: {
  name: string;
  description?: string;
  color?: string;
  instructions?: string;
  visibility?: "private" | "organization";
  org_default_role?: "viewer" | "editor";
}): Promise<ProjectDetailOut> {
  const created = await requestJson<ProjectSummaryOut>("/api/projects", {
    method: "POST",
    body: JSON.stringify(payload),
  });
  return getProject(created.id);
}

export async function getProject(
  projectId: string
): Promise<ProjectDetailOut> {
  return requestJson<ProjectDetailOut>(
    `/api/projects/${encodeURIComponent(projectId)}`
  );
}

export async function getSharedProject(
  shareToken: string
): Promise<ProjectDetailOut> {
  return requestJson<ProjectDetailOut>(
    `/api/projects/shared/${encodeURIComponent(shareToken)}`
  );
}

export async function updateProject(
  projectId: string,
  patch: {
    name?: string;
    description?: string;
    color?: string;
    instructions?: string;
    visibility?: "private" | "organization";
    org_default_role?: "viewer" | "editor";
  }
): Promise<ProjectDetailOut> {
  await requestJson<ProjectSummaryOut>(
    `/api/projects/${encodeURIComponent(projectId)}`,
    {
      method: "PATCH",
      body: JSON.stringify(patch),
    }
  );
  return getProject(projectId);
}

export async function deleteProject(
  projectId: string
): Promise<{ deleted: boolean }> {
  return requestJson<{ deleted: boolean }>(
    `/api/projects/${encodeURIComponent(projectId)}`,
    { method: "DELETE" }
  );
}

export async function shareProject(
  projectId: string,
  payload: {
    user_id?: string;
    email?: string;
    name?: string;
    role: "editor" | "viewer";
  }
): Promise<ProjectDetailOut> {
  await requestJson(
    `/api/projects/${encodeURIComponent(projectId)}/shares`,
    {
      method: "POST",
      body: JSON.stringify(payload),
    }
  );
  return getProject(projectId);
}

export async function updateProjectShare(
  projectId: string,
  userId: string,
  role: "editor" | "viewer"
): Promise<ProjectDetailOut> {
  await requestJson(
    `/api/projects/${encodeURIComponent(projectId)}/shares/${encodeURIComponent(
      userId
    )}`,
    {
      method: "PATCH",
      body: JSON.stringify({ role }),
    }
  );
  return getProject(projectId);
}

export async function removeProjectShare(
  projectId: string,
  userId: string
): Promise<ProjectDetailOut> {
  await requestJson(
    `/api/projects/${encodeURIComponent(projectId)}/shares/${encodeURIComponent(
      userId
    )}`,
    {
      method: "DELETE",
    }
  );
  return getProject(projectId);
}

export async function regenerateProjectShareLink(
  projectId: string
): Promise<ProjectDetailOut> {
  await requestJson<ProjectSummaryOut>(
    `/api/projects/${encodeURIComponent(projectId)}/share-link/regenerate`,
    {
      method: "POST",
    }
  );
  return getProject(projectId);
}

// MCP Servers (Organização claude.ai & Customizados)
export async function getMcpOverview(
  refresh = false,
  projectId?: string | null
): Promise<McpOverviewOut> {
  const qs = `refresh=${refresh ? 1 : 0}${
    projectId ? "&project_id=" + encodeURIComponent(projectId) : ""
  }`;
  return requestJson<McpOverviewOut>(`/api/mcp?${qs}`);
}

export async function updateOrgMcpSettings(
  useOrgMcps: boolean
): Promise<McpOverviewOut> {
  return requestJson<McpOverviewOut>("/api/mcp/org-settings", {
    method: "PATCH",
    body: JSON.stringify({ use_org_mcps: useOrgMcps }),
  });
}

export async function toggleOrgMcp(
  name: string,
  enabled: boolean
): Promise<{ name: string; enabled: boolean }> {
  return requestJson<{ name: string; enabled: boolean }>(
    "/api/mcp/org/toggle",
    {
      method: "POST",
      body: JSON.stringify({ name, enabled }),
    }
  );
}

export async function loginOrgMcp(name: string): Promise<McpActionResponse> {
  return requestJson<McpActionResponse>("/api/mcp/org/login", {
    method: "POST",
    body: JSON.stringify({ name }),
  });
}

export async function logoutOrgMcp(name: string): Promise<McpActionResponse> {
  return requestJson<McpActionResponse>("/api/mcp/org/logout", {
    method: "POST",
    body: JSON.stringify({ name }),
  });
}

export interface CustomMcpPayload {
  name: string;
  description?: string;
  transport: McpTransport;
  url?: string | null;
  command?: string | null;
  args?: string[];
  headers?: Record<string, string>;
  env?: Record<string, string>;
  scope?: McpScope;
  project_id?: string | null;
  enabled?: boolean;
}

export async function createCustomMcp(
  payload: CustomMcpPayload
): Promise<CustomMcpServerOut> {
  return requestJson<CustomMcpServerOut>("/api/mcp/custom", {
    method: "POST",
    body: JSON.stringify(payload),
  });
}

export async function importCustomMcpsJson(payload: {
  json_text: string;
  scope?: McpScope;
  project_id?: string | null;
}): Promise<CustomMcpServerOut[]> {
  return requestJson<CustomMcpServerOut[]>("/api/mcp/custom/import-json", {
    method: "POST",
    body: JSON.stringify(payload),
  });
}

export async function updateCustomMcp(
  serverId: string,
  payload: Partial<CustomMcpPayload>
): Promise<CustomMcpServerOut> {
  return requestJson<CustomMcpServerOut>(
    `/api/mcp/custom/${encodeURIComponent(serverId)}`,
    {
      method: "PUT",
      body: JSON.stringify(payload),
    }
  );
}

export async function toggleCustomMcp(
  serverId: string,
  enabled: boolean
): Promise<CustomMcpServerOut> {
  return requestJson<CustomMcpServerOut>(
    `/api/mcp/custom/${encodeURIComponent(serverId)}/toggle`,
    {
      method: "PATCH",
      body: JSON.stringify({ enabled }),
    }
  );
}

export async function testCustomMcp(
  serverId: string
): Promise<McpActionResponse> {
  return requestJson<McpActionResponse>(
    `/api/mcp/custom/${encodeURIComponent(serverId)}/test`,
    {
      method: "POST",
    }
  );
}

export async function deleteCustomMcp(
  serverId: string
): Promise<{ deleted: boolean }> {
  return requestJson<{ deleted: boolean }>(
    `/api/mcp/custom/${encodeURIComponent(serverId)}`,
    {
      method: "DELETE",
    }
  );
}

// Claude Design Studio
export async function getDesignOverview(
  refresh = false
): Promise<DesignOverviewOut> {
  return requestJson<DesignOverviewOut>(
    `/api/design/overview${refresh ? "?refresh=true" : ""}`
  );
}

export async function connectClaudeDesign(): Promise<DesignCommandResponse> {
  return requestJson<DesignCommandResponse>("/api/design/connect", {
    method: "POST",
  });
}

export async function importOrgDesignSystems(): Promise<DesignImportOrgSystemsResponse> {
  return requestJson<DesignImportOrgSystemsResponse>(
    "/api/design/import-org-systems",
    {
      method: "POST",
    }
  );
}

export async function runDesignConsent(
  action: "consent" | "revoke"
): Promise<DesignCommandResponse> {
  return requestJson<DesignCommandResponse>("/api/design/consent", {
    method: "POST",
    body: JSON.stringify({ action }),
  });
}

export async function runDesignSync(
  projectHint?: string | null
): Promise<DesignCommandResponse> {
  return requestJson<DesignCommandResponse>("/api/design/sync", {
    method: "POST",
    body: JSON.stringify({ project_hint: projectHint ?? null }),
  });
}

export interface DesignSystemPayload {
  name: string;
  description?: string;
  tokens?: Record<string, unknown>;
  guidelines?: string;
  source_artifact_ids?: string[];
  is_default?: boolean;
}

export async function createDesignSystem(
  payload: DesignSystemPayload
): Promise<DesignSystemOut> {
  return requestJson<DesignSystemOut>("/api/design/systems", {
    method: "POST",
    body: JSON.stringify(payload),
  });
}

export async function updateDesignSystem(
  systemId: string,
  payload: Partial<DesignSystemPayload>
): Promise<DesignSystemOut> {
  return requestJson<DesignSystemOut>(
    `/api/design/systems/${encodeURIComponent(systemId)}`,
    {
      method: "PUT",
      body: JSON.stringify(payload),
    }
  );
}

export async function deleteDesignSystem(
  systemId: string
): Promise<{ deleted: boolean }> {
  return requestJson<{ deleted: boolean }>(
    `/api/design/systems/${encodeURIComponent(systemId)}`,
    { method: "DELETE" }
  );
}

export interface DesignSessionCreatePayload {
  title?: string | null;
  category?: DesignCategory;
  project_id?: string | null;
  design_system_id?: string | null;
  reference_artifact_ids?: string[];
  initial_artifact_id?: string | null;
  model?: string | null;
  permission_mode?: PermissionMode | null;
}

export interface DesignSessionUpdatePayload {
  title?: string;
  category?: DesignCategory;
  project_id?: string | null;
  design_system_id?: string | null;
  reference_artifact_ids?: string[];
  current_artifact_id?: string | null;
  versions?: DesignVersionItem[];
  comments?: DesignCommentItem[];
}

function normalizeDesignSessionDetail(
  raw: Omit<DesignSessionDetailOut, "messages"> & {
    messages?: RawMessageOut[];
  }
): DesignSessionDetailOut {
  return {
    ...raw,
    messages: (raw.messages || []).map(normalizeMessage),
    versions: raw.versions || [],
    comments: raw.comments || [],
    reference_artifact_ids: raw.reference_artifact_ids || [],
    reference_artifacts: raw.reference_artifacts || [],
    artifacts: raw.artifacts || [],
  };
}

export async function createDesignSession(
  payload: DesignSessionCreatePayload
): Promise<DesignSessionDetailOut> {
  const data = await requestJson<
    Omit<DesignSessionDetailOut, "messages"> & { messages?: RawMessageOut[] }
  >("/api/design/sessions", {
    method: "POST",
    body: JSON.stringify(payload),
  });
  return normalizeDesignSessionDetail(data);
}

export async function getDesignSession(
  sessionId: string
): Promise<DesignSessionDetailOut> {
  const data = await requestJson<
    Omit<DesignSessionDetailOut, "messages"> & { messages?: RawMessageOut[] }
  >(`/api/design/sessions/${encodeURIComponent(sessionId)}`);
  return normalizeDesignSessionDetail(data);
}

export async function updateDesignSession(
  sessionId: string,
  payload: DesignSessionUpdatePayload
): Promise<DesignSessionDetailOut> {
  const data = await requestJson<
    Omit<DesignSessionDetailOut, "messages"> & { messages?: RawMessageOut[] }
  >(`/api/design/sessions/${encodeURIComponent(sessionId)}`, {
    method: "PATCH",
    body: JSON.stringify(payload),
  });
  return normalizeDesignSessionDetail(data);
}

export async function deleteDesignSession(
  sessionId: string
): Promise<{ deleted: boolean }> {
  return requestJson<{ deleted: boolean }>(
    `/api/design/sessions/${encodeURIComponent(sessionId)}`,
    { method: "DELETE" }
  );
}

export function getDesignHandoffUrl(sessionId: string): string {
  return appendAuthTokenToUrl(
    `${API_BASE_URL}/api/design/sessions/${encodeURIComponent(
      sessionId
    )}/handoff`
  );
}
