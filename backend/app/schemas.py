"""Modelos Pydantic v2 que definem o contrato REST do backend."""

from __future__ import annotations

from typing import Any, Literal

from pydantic import BaseModel, Field


# --- Saúde e Autenticação ---


class HealthResponse(BaseModel):
    status: str = "ok"
    sdk: str = "claude-agent-sdk"


class AuthStatusResponse(BaseModel):
    logged_in: bool
    auth_method: str | None = None
    api_provider: str | None = None
    email: str | None = None
    subscription_type: str | None = None
    cli_available: bool
    cli_version: str | None = None


class AuthLoginRequest(BaseModel):
    email: str | None = None


class AuthTokenRequest(BaseModel):
    oauth_token: str


class AuthLoginCodeRequest(BaseModel):
    code: str


class GithubCredentialsRequest(BaseModel):
    token: str


class GithubCredentialsStatus(BaseModel):
    """Token do GitHub do versionamento das missões (nunca devolve o token)."""

    configured: bool
    source: str  # "usuario" | "organizacao" | "nenhum"
    repo: str
    login: str | None = None
    name: str | None = None
    email: str | None = None
    can_push: bool | None = None
    saved_at: str | None = None


class SlashCommandOut(BaseModel):
    """Comando ``/`` disponível (comando do Claude Code, de plugin ou skill)."""

    name: str
    description: str = ""
    argument_hint: str | None = None


class AuthLoginResponse(BaseModel):
    started: bool
    auth_url: str | None = None
    # True quando o login precisa do código exibido pela página do Claude (servidor sem navegador).
    needs_code: bool = False
    message: str


class AuthLogoutResponse(BaseModel):
    success: bool
    message: str


class SubscriptionModelOut(BaseModel):
    id: str
    label: str
    description: str = ""
    resolved_model: str | None = None
    is_default: bool = False


class AuthModelsResponse(BaseModel):
    models: list[SubscriptionModelOut] = Field(default_factory=list)
    default_model: str = "opus"
    source: Literal["subscription", "fallback"] = "fallback"


class GoogleAuthConfigResponse(BaseModel):
    auth_required: bool
    google_configured: bool
    allowed_domain: str = ""
    callback_url: str
    login_url: str = "/api/auth/google/login"


class AudioTranscribeResponse(BaseModel):
    text: str
    duration_seconds: float = 0.0
    language: str = "pt-BR"
    engine: str = "none"


# --- Documentos ---


class DocumentMetadata(BaseModel):
    id: str
    filename: str
    file_type: str
    size_bytes: int
    char_count: int
    preview: str
    original_path: str
    extracted_path: str
    conversation_id: str | None = None
    project_id: str | None = None
    created_at: str


class DocumentDetail(DocumentMetadata):
    extracted_text: str


# --- Artefatos ---


class ArtifactOut(BaseModel):
    id: str
    conversation_id: str | None = None
    project_id: str | None = None
    message_id: str | None = None
    title: str
    filename: str
    artifact_type: str
    language: str = ""
    mime_type: str = "text/plain"
    size_bytes: int = 0
    raw_url: str
    created_at: str
    updated_at: str


class ArtifactDetailOut(ArtifactOut):
    content: str | None = None
    is_binary: bool = False


class ArtifactCreateRequest(BaseModel):
    conversation_id: str | None = None
    project_id: str | None = None
    title: str | None = None
    filename: str
    content: str
    language: str | None = None


class ArtifactUpdateRequest(BaseModel):
    content: str
    title: str | None = None


# --- Conversas e Chat ---


PermissionModeType = Literal["default", "acceptEdits", "plan", "bypassPermissions", "dontAsk"]


class ConversationCreate(BaseModel):
    title: str | None = Field(default=None, max_length=200)
    model: str | None = None
    project_id: str | None = None
    permission_mode: PermissionModeType | None = None


class ConversationUpdate(BaseModel):
    title: str | None = Field(default=None, max_length=200)
    model: str | None = None
    project_id: str | None = None
    permission_mode: PermissionModeType | None = None


class MessageOut(BaseModel):
    id: str
    conversation_id: str
    role: str
    content: str
    thinking: str = ""
    tool_calls: list[dict[str, Any]] = Field(default_factory=list)
    attachments: list[dict[str, Any]] = Field(default_factory=list)
    created_at: str


class ConversationOut(BaseModel):
    id: str
    title: str
    model: str | None = None
    claude_session_id: str | None = None
    project_id: str | None = None
    owner_id: str | None = None
    permission_mode: str = "default"
    created_at: str
    updated_at: str


class ConversationDetail(ConversationOut):
    messages: list[MessageOut] = Field(default_factory=list)
    artifacts: list[ArtifactOut] = Field(default_factory=list)


class ChatStreamRequest(BaseModel):
    conversation_id: str | None = None
    project_id: str | None = None
    message: str = Field(..., min_length=1)
    document_ids: list[str] = Field(default_factory=list)
    model: str | None = None
    permission_mode: PermissionModeType | None = None


class ChatStopResponse(BaseModel):
    conversation_id: str
    stopped: bool
    message: str


class PermissionDecisionRequest(BaseModel):
    decision: Literal["allow_once", "allow_session", "allow_all_edits", "bypass_all", "deny", "answer"]
    message: str | None = None
    # Respostas do AskUserQuestion (decision="answer"): {texto_da_pergunta: resposta}.
    answers: dict[str, str] | None = None


class PermissionDecisionResponse(BaseModel):
    request_id: str
    resolved: bool
    decision: str


# --- Organização e Projetos Compartilhados ---


class OrgUserOut(BaseModel):
    id: str
    name: str
    email: str
    role: Literal["admin", "member"] = "member"
    avatar_color: str = "#1B6EF3"
    picture_url: str = ""
    is_default: bool = False
    created_at: str
    # "invited": cadastrado por um admin, ainda não entrou; "active": já fez login.
    status: Literal["invited", "active"] = "invited"
    last_login_at: str | None = None
    # Conta Claude conectada (None quando as credenciais não são por usuário).
    claude_connected: bool | None = None


class OrgUserRoleUpdateRequest(BaseModel):
    role: Literal["admin", "member"]


class OrgUserCreateRequest(BaseModel):
    name: str = Field(..., min_length=1, max_length=120)
    email: str = Field(..., min_length=3, max_length=200)
    role: Literal["admin", "member"] = "member"


class OrganizationSummaryOut(BaseModel):
    id: str
    name: str
    domain: str = ""
    role: Literal["admin", "member"] = "member"
    member_count: int = 0
    is_active: bool = False


class OrganizationDetailOut(BaseModel):
    # Org ativa de quem pede; ``id`` vazio quando a pessoa não está em nenhuma.
    id: str | None = None
    name: str = ""
    domain: str = ""
    updated_at: str = ""
    role: Literal["admin", "member"] | None = None
    current_user: OrgUserOut
    users: list[OrgUserOut] = Field(default_factory=list)
    organizations: list[OrganizationSummaryOut] = Field(default_factory=list)


class OrganizationCreateRequest(BaseModel):
    name: str = Field(..., min_length=1, max_length=160)
    domain: str = Field(default="", max_length=160)


class OrganizationUpdateRequest(BaseModel):
    name: str | None = Field(default=None, max_length=160)
    domain: str | None = Field(default=None, max_length=160)


class ProjectShareOut(BaseModel):
    user_id: str
    user: OrgUserOut
    role: Literal["editor", "viewer"]
    shared_by: str | None = None
    created_at: str


class ProjectSummaryOut(BaseModel):
    id: str
    name: str
    description: str = ""
    color: str = "#1B6EF3"
    instructions: str = ""
    owner_id: str
    owner: OrgUserOut
    visibility: Literal["private", "organization"] = "private"
    org_default_role: Literal["viewer", "editor"] = "viewer"
    share_token: str
    current_user_role: Literal["owner", "editor", "viewer"]
    shares: list[ProjectShareOut] = Field(default_factory=list)
    conversation_count: int = 0
    document_count: int = 0
    artifact_count: int = 0
    created_at: str
    updated_at: str


class ProjectDetailOut(ProjectSummaryOut):
    conversations: list[ConversationOut] = Field(default_factory=list)
    documents: list[DocumentMetadata] = Field(default_factory=list)
    artifacts: list[ArtifactOut] = Field(default_factory=list)


class ProjectCreateRequest(BaseModel):
    name: str = Field(..., min_length=1, max_length=160)
    description: str = ""
    color: str = "#1B6EF3"
    instructions: str = ""
    visibility: Literal["private", "organization"] = "private"
    org_default_role: Literal["viewer", "editor"] = "viewer"


class ProjectUpdateRequest(BaseModel):
    name: str | None = Field(default=None, min_length=1, max_length=160)
    description: str | None = None
    color: str | None = None
    instructions: str | None = None
    visibility: Literal["private", "organization"] | None = None
    org_default_role: Literal["viewer", "editor"] | None = None


class ProjectShareCreateRequest(BaseModel):
    user_id: str | None = None
    email: str | None = None
    name: str | None = None
    role: Literal["editor", "viewer"] = "viewer"


class ProjectShareUpdateRequest(BaseModel):
    role: Literal["editor", "viewer"]


# --- Registro de Skills e Plugins ---


class RegistryFileInput(BaseModel):
    path: str
    content: str


class RegistryFileItem(BaseModel):
    path: str
    size_bytes: int
    is_text: bool
    content: str | None = None


class ValidationResult(BaseModel):
    valid: bool
    errors: list[str] = Field(default_factory=list)
    warnings: list[str] = Field(default_factory=list)
    cli_output: str | None = None


class RegistryToggleRequest(BaseModel):
    enabled: bool | None = None


class RegistryToggleResponse(BaseModel):
    kind: Literal["skill", "plugin"]
    name: str
    enabled: bool
    updated_at: str


class SkillSummary(BaseModel):
    name: str
    description: str
    enabled: bool
    license: str | None = None
    compatibility: str | None = None
    allowed_tools: str | list[str] | None = None
    disable_model_invocation: bool = False
    metadata: dict[str, Any] | None = None
    files: list[str] = Field(default_factory=list)
    updated_at: str


class SkillDetail(SkillSummary):
    skill_md: str
    frontmatter: dict[str, Any] = Field(default_factory=dict)
    body: str
    file_items: list[RegistryFileItem] = Field(default_factory=list)


class SkillCreateRequest(BaseModel):
    name: str
    description: str | None = None
    instructions: str | None = None
    skill_md: str | None = None
    license: str | None = None
    compatibility: str | None = None
    allowed_tools: str | list[str] | None = None
    disable_model_invocation: bool | None = None
    metadata: dict[str, Any] | None = None
    files: list[RegistryFileInput] | dict[str, str] = Field(default_factory=list)
    enabled: bool = True


class SkillUpdateRequest(BaseModel):
    description: str | None = None
    instructions: str | None = None
    skill_md: str | None = None
    license: str | None = None
    compatibility: str | None = None
    allowed_tools: str | list[str] | None = None
    disable_model_invocation: bool | None = None
    metadata: dict[str, Any] | None = None
    files: list[RegistryFileInput] | dict[str, str] | None = None
    enabled: bool | None = None


class PluginSummary(BaseModel):
    name: str
    version: str
    description: str
    author: Any = None
    enabled: bool
    components: dict[str, int] = Field(default_factory=dict)
    files: list[str] = Field(default_factory=list)
    updated_at: str


class PluginDetail(PluginSummary):
    plugin_json: dict[str, Any] = Field(default_factory=dict)
    file_items: list[RegistryFileItem] = Field(default_factory=list)


class PluginCreateRequest(BaseModel):
    name: str
    version: str = "1.0.0"
    description: str = ""
    author: Any = None
    plugin_json: dict[str, Any] | None = None
    files: list[RegistryFileInput] | dict[str, str] = Field(default_factory=list)
    enabled: bool = True


class PluginUpdateRequest(BaseModel):
    version: str | None = None
    description: str | None = None
    author: Any = None
    plugin_json: dict[str, Any] | None = None
    files: list[RegistryFileInput] | dict[str, str] | None = None
    enabled: bool | None = None


class RegistryUploadResponse(BaseModel):
    kind: Literal["skill", "plugin"]
    name: str
    enabled: bool
    files: list[str] = Field(default_factory=list)
    validation: ValidationResult
    message: str


class GitHubInspectRequest(BaseModel):
    url: str = Field(..., min_length=3)
    branch: str | None = None
    token: str | None = None


class GitHubDiscoveredItemOut(BaseModel):
    path: str
    kind: Literal["skill", "plugin"]
    name: str
    description: str = ""
    version: str | None = None
    files_count: int = 0
    has_scripts: bool = False
    scripts_count: int = 0
    skills_included: list[str] = Field(default_factory=list)
    already_installed: bool = False


class GitHubInspectResponse(BaseModel):
    owner: str
    repo: str
    branch: str
    subpath: str | None = None
    repo_url: str
    items: list[GitHubDiscoveredItemOut] = Field(default_factory=list)


class GitHubInstallRequest(BaseModel):
    url: str = Field(..., min_length=3)
    branch: str | None = None
    token: str | None = None
    selected_paths: list[str] | None = None
    enabled: bool = True


class GitHubInstalledItemOut(BaseModel):
    kind: Literal["skill", "plugin"]
    name: str
    path: str
    enabled: bool
    files_count: int
    validation: ValidationResult


class GitHubInstallResponse(BaseModel):
    owner: str
    repo: str
    branch: str
    installed: list[GitHubInstalledItemOut] = Field(default_factory=list)
    message: str


class OrgPluginOut(BaseModel):
    id: str
    name: str
    description: str = ""
    version: str = ""
    origin: str = ""
    scope: str = "synced"
    status: Literal["installed", "available", "shadowed"] = "installed"
    installation_preference: str | None = None
    enabled: bool = True
    skills_included: list[str] = Field(default_factory=list)
    install_path: str | None = None
    marketplace_name: str | None = None
    updated_at: str | None = None
    # Quando ``status == "shadowed"``: a cópia que está carregada no lugar desta
    # (id ``nome@marketplace``) e a versão dela.
    shadowed_by: str | None = None
    active_version: str | None = None


class OrgSkillOut(BaseModel):
    id: str
    name: str
    description: str = ""
    source: str = "org"
    install_path: str | None = None
    has_scripts: bool = False
    updated_at: str | None = None


class OrgMarketplaceOut(BaseModel):
    name: str
    cli_name: str | None = None
    scope: str = "org"
    configured: bool = False
    add_command: str | None = None
    updated_at: str | None = None


class OrgRegistryOverviewOut(BaseModel):
    use_org_registry: bool
    org_name: str | None = None
    plugins: list[OrgPluginOut] = Field(default_factory=list)
    skills: list[OrgSkillOut] = Field(default_factory=list)
    marketplaces: list[OrgMarketplaceOut] = Field(default_factory=list)
    # O que a atualização automática dos plugins da org fez nesta chamada.
    sync_notes: list[str] = Field(default_factory=list)


class OrgRegistrySettingsRequest(BaseModel):
    use_org_registry: bool


class OrgMarketplaceAddRequest(BaseModel):
    cli_name: str = Field(..., min_length=1)


class OrgPluginInstallRequest(BaseModel):
    plugin_spec: str = Field(..., min_length=1)


class OrgImportToLocalRequest(BaseModel):
    kind: Literal["skill", "plugin"]
    name: str = Field(..., min_length=1)


class OrgRegistryActionResponse(BaseModel):
    ok: bool
    message: str


# --- MCPs (Organização e Customizados) ---


McpTransportType = Literal["http", "sse", "stdio"]
McpScopeType = Literal["organization", "project"]


class OrgMcpServerOut(BaseModel):
    name: str
    display_name: str
    url: str | None = None
    status: Literal["connected", "needs-auth", "failed", "not-configured", "unknown"]
    status_detail: str = ""
    source: Literal["claude.ai", "plugin", "cli"]
    enabled: bool = True


class CustomMcpServerOut(BaseModel):
    id: str
    name: str
    description: str = ""
    transport: McpTransportType
    url: str | None = None
    command: str | None = None
    args: list[str] = Field(default_factory=list)
    headers: dict[str, str] = Field(default_factory=dict)
    env: dict[str, str] = Field(default_factory=dict)
    scope: McpScopeType = "organization"
    project_id: str | None = None
    enabled: bool = True
    created_at: str
    updated_at: str


class CustomMcpCreateRequest(BaseModel):
    name: str = Field(..., min_length=1, max_length=120)
    description: str = ""
    transport: McpTransportType = "http"
    url: str | None = None
    command: str | None = None
    args: list[str] = Field(default_factory=list)
    headers: dict[str, str] = Field(default_factory=dict)
    env: dict[str, str] = Field(default_factory=dict)
    scope: McpScopeType = "organization"
    project_id: str | None = None
    enabled: bool = True


class CustomMcpUpdateRequest(BaseModel):
    name: str | None = Field(default=None, min_length=1, max_length=120)
    description: str | None = None
    transport: McpTransportType | None = None
    url: str | None = None
    command: str | None = None
    args: list[str] | None = None
    headers: dict[str, str] | None = None
    env: dict[str, str] | None = None
    scope: McpScopeType | None = None
    project_id: str | None = None
    enabled: bool | None = None


class McpToggleRequest(BaseModel):
    enabled: bool


class McpOrgToggleRequest(BaseModel):
    name: str = Field(..., min_length=1)
    enabled: bool


class McpOrgNameRequest(BaseModel):
    name: str = Field(..., min_length=1)


class McpOrgSettingsRequest(BaseModel):
    use_org_mcps: bool


class McpImportJsonRequest(BaseModel):
    json_text: str = Field(..., min_length=1)
    scope: McpScopeType = "organization"
    project_id: str | None = None


class McpOverviewOut(BaseModel):
    use_org_mcps: bool
    org_servers: list[OrgMcpServerOut] = Field(default_factory=list)
    custom_servers: list[CustomMcpServerOut] = Field(default_factory=list)
    cached_at: str | None = None


class McpActionResponse(BaseModel):
    ok: bool
    message: str


# --- Claude Design Studio ---


DesignCategoryType = Literal[
    "prototype",
    "landing",
    "dashboard",
    "slides",
    "marketing",
    "diagram",
    "design",
    "codebase_design",
    "design_system",
    "whiteboard",
    "motion",
]


class DesignCommentItem(BaseModel):
    id: str
    x_percent: float
    y_percent: float
    text: str
    resolved: bool = False
    created_at: str


class DesignVersionItem(BaseModel):
    version: int
    artifact_id: str
    label: str
    filename: str
    created_at: str


class DesignSystemOut(BaseModel):
    id: str
    name: str
    description: str
    tokens: dict[str, Any] = Field(default_factory=dict)
    guidelines: str
    source_artifact_ids: list[str] = Field(default_factory=list)
    is_default: bool
    created_at: str
    updated_at: str


class DesignSystemCreateRequest(BaseModel):
    name: str
    description: str = ""
    tokens: dict[str, Any] = Field(default_factory=dict)
    guidelines: str = ""
    source_artifact_ids: list[str] = Field(default_factory=list)
    is_default: bool = False


class DesignSystemUpdateRequest(BaseModel):
    name: str | None = None
    description: str | None = None
    tokens: dict[str, Any] | None = None
    guidelines: str | None = None
    source_artifact_ids: list[str] | None = None
    is_default: bool | None = None


class DesignSessionSummaryOut(BaseModel):
    id: str
    title: str
    category: DesignCategoryType
    conversation_id: str
    project_id: str | None = None
    design_system_id: str | None = None
    reference_artifact_ids: list[str] = Field(default_factory=list)
    current_artifact_id: str | None = None
    versions: list[DesignVersionItem] = Field(default_factory=list)
    comments: list[DesignCommentItem] = Field(default_factory=list)
    created_at: str
    updated_at: str


class DesignSessionDetailOut(DesignSessionSummaryOut):
    current_artifact: ArtifactOut | None = None
    reference_artifacts: list[ArtifactOut] = Field(default_factory=list)
    design_system: DesignSystemOut | None = None
    messages: list[MessageOut] = Field(default_factory=list)
    artifacts: list[ArtifactOut] = Field(default_factory=list)


class DesignSessionCreateRequest(BaseModel):
    title: str | None = None
    category: DesignCategoryType = "prototype"
    project_id: str | None = None
    design_system_id: str | None = None
    reference_artifact_ids: list[str] = Field(default_factory=list)
    initial_artifact_id: str | None = None
    model: str | None = None
    permission_mode: PermissionModeType | None = None


class DesignSessionUpdateRequest(BaseModel):
    title: str | None = None
    category: DesignCategoryType | None = None
    design_system_id: str | None = None
    reference_artifact_ids: list[str] | None = None
    current_artifact_id: str | None = None
    versions: list[DesignVersionItem] | None = None
    comments: list[DesignCommentItem] | None = None


class DesignConnectorStatusOut(BaseModel):
    name: str
    display_name: str
    kind: Literal["mcp", "skill", "builtin"]
    status: str
    enabled: bool


class ClaudeDesignCatalogItemOut(BaseModel):
    id: str
    name: str
    kind: Literal["design_system", "design", "presentation", "whiteboard", "motion"] = "design_system"
    description: str = ""
    artifact_url: str | None = None
    namespace: str | None = None
    css_prefix: str | None = None
    light_theme_attr: str | None = None
    components: list[str] = Field(default_factory=list)
    component_count: int = 0
    author: str | None = None
    updated_label: str | None = None
    source: Literal["org_plugin", "claude_design_mcp"] = "org_plugin"
    plugin_name: str | None = None
    local_system_id: str | None = None


class ClaudeDesignConnectionOut(BaseModel):
    endpoint: str = "https://api.anthropic.com/v1/design/mcp"
    status: Literal["connected", "auth_required", "not_configured", "error"]
    registered_in_cli: bool = False
    error_code: str | None = None
    message: str = ""
    available_tools: list[str] = Field(default_factory=list)
    checked_at: str | None = None


class DesignImportOrgSystemsResponse(BaseModel):
    imported: int
    updated: int
    systems: list[DesignSystemOut]


class DesignOverviewOut(BaseModel):
    consent_status: str
    connectors: list[DesignConnectorStatusOut] = Field(default_factory=list)
    org_artifacts: list[ArtifactOut] = Field(default_factory=list)
    design_systems: list[DesignSystemOut] = Field(default_factory=list)
    sessions: list[DesignSessionSummaryOut] = Field(default_factory=list)
    claude_design_connection: ClaudeDesignConnectionOut | None = None
    claude_design_items: list[ClaudeDesignCatalogItemOut] = Field(default_factory=list)
    synced_org_plugins: list[str] = Field(default_factory=list)
    org_name: str | None = None


class DesignConsentRequest(BaseModel):
    action: Literal["consent", "revoke"]


class DesignSyncRequest(BaseModel):
    project_hint: str | None = None


class DesignCommandResponse(BaseModel):
    ok: bool
    status: str
    output: str
