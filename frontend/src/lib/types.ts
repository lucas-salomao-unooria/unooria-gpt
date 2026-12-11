export interface HealthResponse {
  status: string;
  sdk: string;
}

export interface AuthStatus {
  logged_in: boolean;
  auth_method: string;
  api_provider: string | null;
  email: string | null;
  subscription_type: string | null;
  cli_available: boolean;
  cli_version: string | null;
}

/** Comando `/` da conta Claude do usuário (Claude Code, plugin ou skill). */
export interface SlashCommand {
  name: string;
  description: string;
  argument_hint: string | null;
}

export interface AuthLoginResponse {
  started: boolean;
  auth_url: string | null;
  /** O login precisa do código exibido pela página do Claude (servidor sem navegador). */
  needs_code?: boolean;
  message: string;
}

export interface AuthLogoutResponse {
  logged_out: boolean;
}

export interface SubscriptionModelOption {
  id: string;
  label: string;
  description: string;
  resolved_model?: string | null;
  is_default?: boolean;
}

export interface AuthModelsResponse {
  models: SubscriptionModelOption[];
  default_model: string;
  source: "subscription" | "fallback";
}

export interface DocumentOut {
  id: string;
  filename: string;
  file_type: string;
  size_bytes: number;
  char_count: number;
  preview: string;
  conversation_id: string | null;
  project_id?: string | null;
  created_at: string;
}

export interface DocumentDetailOut extends DocumentOut {
  extracted_text: string;
}

export interface ToolCallItem {
  id: string;
  name: string;
  input: Record<string, unknown>;
  result?: string | null;
  is_error?: boolean;
  status?: "running" | "done" | "error";
}

export interface MessageAttachment {
  id?: string;
  filename?: string;
  file_type?: string;
  size_bytes?: number;
}

export interface MessageOut {
  id: string;
  role: "user" | "assistant" | string;
  content: string;
  thinking: string | null;
  tool_calls: ToolCallItem[] | null;
  attachments: (MessageAttachment | string)[] | null;
  created_at: string;
  isError?: boolean;
  errorCode?: string | null;
}

export interface ArtifactOut {
  id: string;
  conversation_id: string | null;
  project_id: string | null;
  message_id: string | null;
  title: string;
  filename: string;
  artifact_type:
    | "html"
    | "code"
    | "markdown"
    | "svg"
    | "pdf"
    | "document"
    | "presentation"
    | "spreadsheet"
    | "csv"
    | "image"
    | "audio"
    | "binary"
    | string;
  language: string | null;
  mime_type: string;
  size_bytes: number;
  raw_url: string;
  created_at: string;
  updated_at: string;
}

export interface AudioTranscribeResponse {
  text: string;
  duration_seconds: number;
  language: string;
  engine: string;
}

export interface ArtifactDetailOut extends ArtifactOut {
  content: string | null;
  is_binary: boolean;
}

export interface OrgUserOut {
  id: string;
  name: string;
  email: string;
  role: "admin" | "member" | string;
  avatar_color: string;
  picture_url?: string;
  is_default: boolean;
  created_at: string;
  /** "invited": cadastrado, ainda não entrou; "active": já fez login. */
  status?: "invited" | "active";
  last_login_at?: string | null;
  /** Conta Claude conectada (null quando as credenciais não são por usuário). */
  claude_connected?: boolean | null;
}

export interface GoogleAuthConfigResponse {
  auth_required: boolean;
  google_configured: boolean;
  allowed_domain: string;
  callback_url: string;
  login_url: string;
}

export interface OrganizationSummaryOut {
  id: string;
  name: string;
  domain: string;
  role: "admin" | "member";
  member_count: number;
  is_active: boolean;
}

/** Org ativa de quem pede; `id` nulo quando a pessoa não está em nenhuma. */
export interface OrganizationDetailOut {
  id: string | null;
  name: string;
  domain: string;
  updated_at: string;
  /** Papel do usuário atual na org ativa. */
  role: "admin" | "member" | null;
  current_user: OrgUserOut;
  users: OrgUserOut[];
  organizations: OrganizationSummaryOut[];
}

export interface ProjectShareOut {
  user_id: string;
  user: OrgUserOut;
  role: "editor" | "viewer";
  shared_by: string | null;
  created_at: string;
}

export interface ProjectSummaryOut {
  id: string;
  name: string;
  description: string;
  color: string;
  instructions: string;
  owner_id: string;
  owner: OrgUserOut;
  visibility: "private" | "organization";
  org_default_role: "viewer" | "editor";
  share_token: string;
  current_user_role: "owner" | "editor" | "viewer";
  shares: ProjectShareOut[];
  conversation_count: number;
  document_count: number;
  artifact_count: number;
  created_at: string;
  updated_at: string;
}

export interface ProjectDetailOut extends ProjectSummaryOut {
  conversations: ConversationSummary[];
  documents: DocumentOut[];
  artifacts: ArtifactOut[];
}

export type PermissionMode =
  | "default"
  | "acceptEdits"
  | "plan"
  | "bypassPermissions"
  | "dontAsk";

export type PermissionDecision =
  | "allow_once"
  | "allow_session"
  | "allow_all_edits"
  | "bypass_all"
  | "deny"
  // Resposta às perguntas do AskUserQuestion
  | "answer";

export interface AskUserQuestionOption {
  label: string;
  description?: string;
}

export interface AskUserQuestionItem {
  question: string;
  header?: string;
  multiSelect?: boolean;
  options: AskUserQuestionOption[];
}

export interface PermissionRequestItem {
  id: string;
  conversation_id: string;
  tool_name: string;
  tool_input: Record<string, unknown>;
  title?: string | null;
  display_name?: string | null;
  description?: string | null;
  blocked_path?: string | null;
  decision_reason?: string | null;
  suggestions?: Record<string, unknown>[];
  status?: "pending" | "allowed" | "denied";
  resolvedDecision?: string;
  /** Respostas dadas a um AskUserQuestion: {texto_da_pergunta: resposta}. */
  answers?: Record<string, string>;
}

export interface ConversationSummary {
  id: string;
  title: string;
  model: string;
  permission_mode?: PermissionMode;
  claude_session_id: string | null;
  project_id?: string | null;
  message_count: number;
  created_at: string;
  updated_at: string;
}

export interface ConversationDetail {
  id: string;
  title: string;
  model: string;
  permission_mode?: PermissionMode;
  claude_session_id: string | null;
  project_id?: string | null;
  created_at: string;
  updated_at: string;
  documents: DocumentOut[];
  messages: MessageOut[];
  artifacts?: ArtifactOut[];
}

export type ChatStreamEvent =
  | { type: "conversation"; conversation_id: string; title: string }
  | { type: "thinking_delta"; delta: string }
  | { type: "text_delta"; delta: string }
  | {
      type: "tool_use";
      tool: { id: string; name: string; input: Record<string, unknown> };
    }
  | {
      type: "tool_result";
      tool_use_id: string;
      content: string;
      is_error: boolean;
    }
  | { type: "permission_request"; request: PermissionRequestItem }
  | {
      type: "permission_resolved";
      request_id: string;
      decision: string;
      new_permission_mode?: PermissionMode | null;
      answers?: Record<string, string>;
    }
  | { type: "registry_updated"; skills_imported: string[] }
  | { type: "artifact"; artifact: ArtifactOut }
  | {
      type: "done";
      message_id: string;
      claude_session_id: string;
      duration_ms: number;
    }
  | { type: "error"; code: string; message: string };

export interface PackageFilePayload {
  path: string;
  content: string;
}

export interface SkillSummary {
  name: string;
  description: string;
  enabled: boolean;
  license: string | null;
  allowed_tools: string[];
  has_scripts: boolean;
  scripts_count: number;
  files: string[];
  valid: boolean;
  validation_errors: string[];
  updated_at: string;
}

export interface SkillDetail extends SkillSummary {
  file_contents: Record<string, string>;
}

export interface SkillCreatePayload {
  name: string;
  description: string;
  license?: string | null;
  allowed_tools?: string[];
  instructions_markdown?: string | null;
  raw_skill_md?: string | null;
  files: PackageFilePayload[];
}

export interface PackageUpdatePayload {
  enabled?: boolean;
  files: PackageFilePayload[];
}

export interface ValidationResult {
  valid: boolean;
  errors: string[];
  warnings: string[];
  cli_output: string;
}

export interface PluginSummary {
  name: string;
  version: string;
  description: string;
  author: string | null;
  enabled: boolean;
  skills_included: string[];
  commands_included: string[];
  agents_included: string[];
  has_scripts: boolean;
  files: string[];
  valid: boolean;
  validation_errors: string[];
  updated_at: string;
}

export interface PluginDetail extends PluginSummary {
  manifest: Record<string, unknown>;
  file_contents: Record<string, string>;
}

export interface PluginCreatePayload {
  name: string;
  version: string;
  description: string;
  author_name?: string | null;
  author_email?: string | null;
  raw_plugin_json?: string | null;
  files: PackageFilePayload[];
}

export interface RegistryUploadResponse {
  kind: "skill" | "plugin";
  name: string;
  detail: SkillDetail | PluginDetail;
}

export interface GitHubDiscoveredItemOut {
  path: string;
  kind: "skill" | "plugin";
  name: string;
  description: string;
  version?: string | null;
  files_count: number;
  has_scripts: boolean;
  scripts_count: number;
  skills_included: string[];
  already_installed: boolean;
}

export interface GitHubInspectResponse {
  owner: string;
  repo: string;
  branch: string;
  subpath?: string | null;
  repo_url: string;
  items: GitHubDiscoveredItemOut[];
}

export interface GitHubInstalledItemOut {
  kind: "skill" | "plugin";
  name: string;
  path: string;
  enabled: boolean;
  files_count: number;
  validation: ValidationResult;
}

export interface GitHubInstallResponse {
  owner: string;
  repo: string;
  branch: string;
  installed: GitHubInstalledItemOut[];
  message: string;
}

export interface OrgPluginOut {
  id: string;
  name: string;
  description: string;
  version: string;
  origin: string;
  scope: string;
  status: "installed" | "available" | "shadowed";
  installation_preference?: string | null;
  enabled: boolean;
  skills_included: string[];
  install_path?: string | null;
  marketplace_name?: string | null;
  updated_at?: string | null;
  shadowed_by?: string | null;
  active_version?: string | null;
}

export interface OrgSkillOut {
  id: string;
  name: string;
  description: string;
  source: string;
  install_path?: string | null;
  has_scripts: boolean;
  updated_at?: string | null;
}

export interface OrgMarketplaceOut {
  name: string;
  cli_name?: string | null;
  scope: string;
  configured: boolean;
  add_command?: string | null;
  updated_at?: string | null;
}

export interface OrgRegistryOverviewOut {
  use_org_registry: boolean;
  org_name?: string | null;
  plugins: OrgPluginOut[];
  skills: OrgSkillOut[];
  marketplaces: OrgMarketplaceOut[];
  sync_notes?: string[];
}

export interface OrgRegistryActionResponse {
  ok: boolean;
  message: string;
}

export type McpTransport = "http" | "sse" | "stdio";
export type McpScope = "organization" | "project";

export interface OrgMcpServerOut {
  name: string;
  display_name: string;
  url: string | null;
  status: "connected" | "needs-auth" | "failed" | "not-configured" | "unknown";
  status_detail: string;
  source: "claude.ai" | "plugin" | "cli";
  enabled: boolean;
}

export interface CustomMcpServerOut {
  id: string;
  name: string;
  description: string;
  transport: McpTransport;
  url: string | null;
  command: string | null;
  args: string[];
  headers: Record<string, string>;
  env: Record<string, string>;
  scope: McpScope;
  project_id: string | null;
  enabled: boolean;
  created_at: string;
  updated_at: string;
}

export interface McpOverviewOut {
  use_org_mcps: boolean;
  org_servers: OrgMcpServerOut[];
  custom_servers: CustomMcpServerOut[];
  cached_at: string | null;
}

export interface McpActionResponse {
  ok: boolean;
  message: string;
}

export type DesignCategory =
  | "prototype"
  | "landing"
  | "dashboard"
  | "slides"
  | "marketing"
  | "diagram"
  | "design"
  | "codebase_design"
  | "design_system"
  | "whiteboard"
  | "motion";

export interface DesignCommentItem {
  id: string;
  x_percent: number;
  y_percent: number;
  text: string;
  resolved: boolean;
  created_at: string;
}

export interface DesignVersionItem {
  version: number;
  artifact_id: string;
  label: string;
  filename: string;
  created_at: string;
}

export interface DesignSystemOut {
  id: string;
  name: string;
  description: string;
  tokens: Record<string, unknown>;
  guidelines: string;
  source_artifact_ids: string[];
  is_default: boolean;
  created_at: string;
  updated_at: string;
}

export interface DesignSessionSummaryOut {
  id: string;
  title: string;
  category: DesignCategory;
  conversation_id: string;
  project_id: string | null;
  design_system_id: string | null;
  reference_artifact_ids: string[];
  current_artifact_id: string | null;
  versions: DesignVersionItem[];
  comments: DesignCommentItem[];
  created_at: string;
  updated_at: string;
}

export interface DesignSessionDetailOut extends DesignSessionSummaryOut {
  current_artifact: ArtifactOut | null;
  reference_artifacts: ArtifactOut[];
  design_system: DesignSystemOut | null;
  messages: MessageOut[];
  artifacts: ArtifactOut[];
}

export interface DesignConnectorStatusOut {
  name: string;
  display_name: string;
  kind: "mcp" | "skill" | "builtin";
  status: string;
  enabled: boolean;
}

export interface ClaudeDesignConnectionOut {
  endpoint: string;
  status: "connected" | "auth_required" | "not_configured" | "error";
  registered_in_cli: boolean;
  error_code?: string | null;
  message: string;
  available_tools: string[];
  checked_at?: string | null;
}

export interface ClaudeDesignCatalogItemOut {
  id: string;
  name: string;
  kind: "design_system" | "design" | "presentation" | "whiteboard" | "motion";
  description: string;
  artifact_url?: string | null;
  namespace?: string | null;
  css_prefix?: string | null;
  light_theme_attr?: string | null;
  components: string[];
  component_count: number;
  author?: string | null;
  updated_label?: string | null;
  source: "org_plugin" | "claude_design_mcp";
  plugin_name?: string | null;
  local_system_id?: string | null;
}

export interface DesignImportOrgSystemsResponse {
  imported: number;
  updated: number;
  systems: DesignSystemOut[];
}

export interface DesignOverviewOut {
  consent_status: string;
  connectors: DesignConnectorStatusOut[];
  org_artifacts: ArtifactOut[];
  design_systems: DesignSystemOut[];
  sessions: DesignSessionSummaryOut[];
  org_name?: string | null;
  synced_org_plugins?: string[];
  claude_design_connection?: ClaudeDesignConnectionOut | null;
  claude_design_items?: ClaudeDesignCatalogItemOut[];
}

export interface DesignCommandResponse {
  ok: boolean;
  status: string;
  output: string;
}

/** Token do GitHub do versionamento das missões (nunca traz o token). */
export interface GithubCredentialsStatus {
  configured: boolean;
  source: "usuario" | "organizacao" | "nenhum";
  repo: string;
  login?: string | null;
  name?: string | null;
  email?: string | null;
  can_push?: boolean | null;
  saved_at?: string | null;
}
