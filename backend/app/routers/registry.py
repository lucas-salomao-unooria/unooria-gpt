"""Rotas de gerenciamento de Agent Skills, Claude Code Plugins e upload de pacotes."""

from __future__ import annotations

from fastapi import APIRouter, Body, File, Form, Response, UploadFile

from app.schemas import (
    GitHubInspectRequest,
    GitHubInspectResponse,
    GitHubInstallRequest,
    GitHubInstallResponse,
    OrgImportToLocalRequest,
    OrgMarketplaceAddRequest,
    OrgPluginInstallRequest,
    OrgRegistryActionResponse,
    OrgRegistryOverviewOut,
    OrgRegistrySettingsRequest,
    PluginCreateRequest,
    PluginDetail,
    PluginSummary,
    PluginUpdateRequest,
    RegistryToggleRequest,
    RegistryToggleResponse,
    RegistryUploadResponse,
    SkillCreateRequest,
    SkillDetail,
    SkillSummary,
    SkillUpdateRequest,
    ValidationResult,
)
from app.services import github_registry_service, registry_service

router = APIRouter(tags=["registry"])


# --- Skills ---


@router.get("/api/skills", response_model=list[SkillSummary])
async def list_skills() -> list[SkillSummary]:
    """Lista todas as skills disponíveis."""
    return registry_service.list_skills()


@router.get("/api/skills/{name}", response_model=SkillDetail)
async def get_skill(name: str) -> SkillDetail:
    """Retorna os detalhes e arquivos de uma skill."""
    return registry_service.get_skill(name)


@router.post("/api/skills", response_model=SkillDetail, status_code=201)
async def create_skill(payload: SkillCreateRequest) -> SkillDetail:
    """Cria uma nova skill."""
    return registry_service.create_skill(payload)


@router.put("/api/skills/{name}", response_model=SkillDetail)
async def update_skill(name: str, payload: SkillUpdateRequest) -> SkillDetail:
    """Atualiza uma skill existente."""
    return registry_service.update_skill(name, payload)


@router.patch("/api/skills/{name}/toggle", response_model=RegistryToggleResponse)
async def toggle_skill(
    name: str,
    payload: RegistryToggleRequest | None = Body(default=None),
) -> RegistryToggleResponse:
    """Ativa ou desativa uma skill e sincroniza o workspace do agente."""
    return registry_service.toggle_skill(name, enabled=payload.enabled if payload else None)


@router.post("/api/skills/{name}/validate", response_model=ValidationResult)
async def validate_skill(name: str) -> ValidationResult:
    """Valida a estrutura e o frontmatter YAML de uma skill."""
    return await registry_service.validate_skill(name)


@router.get("/api/skills/{name}/export")
async def export_skill(name: str) -> Response:
    """Exporta uma skill como arquivo ``.zip``."""
    zip_name, zip_bytes = registry_service.export_skill_zip(name)
    return Response(
        content=zip_bytes,
        media_type="application/zip",
        headers={"Content-Disposition": f'attachment; filename="{zip_name}"'},
    )


@router.delete("/api/skills/{name}")
async def delete_skill(name: str) -> dict[str, bool | str]:
    """Remove uma skill."""
    deleted = registry_service.delete_skill(name)
    return {"deleted": deleted, "name": name}


# --- Plugins ---


@router.get("/api/plugins", response_model=list[PluginSummary])
async def list_plugins() -> list[PluginSummary]:
    """Lista todos os plugins disponíveis."""
    return registry_service.list_plugins()


@router.get("/api/plugins/{name}", response_model=PluginDetail)
async def get_plugin(name: str) -> PluginDetail:
    """Retorna os detalhes e arquivos de um plugin."""
    return registry_service.get_plugin(name)


@router.post("/api/plugins", response_model=PluginDetail, status_code=201)
async def create_plugin(payload: PluginCreateRequest) -> PluginDetail:
    """Cria um novo plugin no padrão Claude Code."""
    return registry_service.create_plugin(payload)


@router.put("/api/plugins/{name}", response_model=PluginDetail)
async def update_plugin(name: str, payload: PluginUpdateRequest) -> PluginDetail:
    """Atualiza um plugin existente."""
    return registry_service.update_plugin(name, payload)


@router.patch("/api/plugins/{name}/toggle", response_model=RegistryToggleResponse)
async def toggle_plugin(
    name: str,
    payload: RegistryToggleRequest | None = Body(default=None),
) -> RegistryToggleResponse:
    """Ativa ou desativa um plugin."""
    return registry_service.toggle_plugin(name, enabled=payload.enabled if payload else None)


@router.post("/api/plugins/{name}/validate", response_model=ValidationResult)
async def validate_plugin(name: str) -> ValidationResult:
    """Valida um plugin usando regras locais e ``claude plugin validate``."""
    return await registry_service.validate_plugin(name)


@router.get("/api/plugins/{name}/export")
async def export_plugin(name: str) -> Response:
    """Exporta um plugin como arquivo ``.zip``."""
    zip_name, zip_bytes = registry_service.export_plugin_zip(name)
    return Response(
        content=zip_bytes,
        media_type="application/zip",
        headers={"Content-Disposition": f'attachment; filename="{zip_name}"'},
    )


@router.delete("/api/plugins/{name}")
async def delete_plugin(name: str) -> dict[str, bool | str]:
    """Remove um plugin."""
    deleted = registry_service.delete_plugin(name)
    return {"deleted": deleted, "name": name}


# --- Upload unificado (.zip ou múltiplos arquivos soltos) ---


@router.post("/api/registry/upload", response_model=RegistryUploadResponse, status_code=201)
async def upload_registry(
    files: list[UploadFile] = File(...),
    relative_paths: str | None = Form(default=None),
    name: str | None = Form(default=None),
    kind: str | None = Form(default=None),
    enabled: bool = Form(default=True),
) -> RegistryUploadResponse:
    """Importa um arquivo ``.zip`` ou múltiplos arquivos soltos (.md + scripts) como Skill ou Plugin."""
    return await registry_service.upload_registry_package(
        files=files,
        relative_paths_json=relative_paths,
        name_hint=name,
        kind_hint=kind,
        enabled=enabled,
    )


# --- GitHub Inspect & Install ---


@router.post("/api/registry/github/inspect", response_model=GitHubInspectResponse)
async def inspect_github_registry(payload: GitHubInspectRequest) -> GitHubInspectResponse:
    """Inspeciona um repositório do GitHub e lista as Skills e Plugins disponíveis."""
    return await github_registry_service.inspect_github_repository(
        url=payload.url,
        branch=payload.branch,
        token=payload.token,
    )


@router.post("/api/registry/github/install", response_model=GitHubInstallResponse, status_code=201)
async def install_github_registry(payload: GitHubInstallRequest) -> GitHubInstallResponse:
    """Instala Skills e/ou Plugins selecionados a partir de um repositório do GitHub."""
    return await github_registry_service.install_from_github(
        url=payload.url,
        selected_paths=payload.selected_paths,
        branch=payload.branch,
        token=payload.token,
        enabled=payload.enabled,
    )


# --- Organização (claude.ai synced & usuário) ---


@router.get("/api/registry/org", response_model=OrgRegistryOverviewOut)
async def get_org_registry(refresh: bool = False) -> OrgRegistryOverviewOut:
    """Lista plugins, skills e marketplaces sincronizados da organização e do usuário."""
    return await registry_service.get_org_registry_overview(force_refresh=refresh)


@router.patch("/api/registry/org/settings", response_model=OrgRegistryOverviewOut)
async def update_org_registry_settings(
    payload: OrgRegistrySettingsRequest,
) -> OrgRegistryOverviewOut:
    """Ativa ou desativa o uso de skills e plugins da organização/usuário no agente."""
    return await registry_service.set_use_org_registry(payload.use_org_registry)


@router.post("/api/registry/org/marketplaces/add", response_model=OrgRegistryActionResponse)
async def add_org_marketplace(
    payload: OrgMarketplaceAddRequest,
) -> OrgRegistryActionResponse:
    """Conecta um marketplace da organização ao Claude CLI."""
    return await registry_service.add_org_marketplace(payload.cli_name)


@router.post("/api/registry/org/plugins/install", response_model=OrgRegistryActionResponse)
async def install_org_plugin(
    payload: OrgPluginInstallRequest,
) -> OrgRegistryActionResponse:
    """Instala um plugin disponível da organização via Claude CLI."""
    return await registry_service.install_org_plugin(payload.plugin_spec)


@router.post("/api/registry/org/import", response_model=RegistryUploadResponse, status_code=201)
async def import_org_item(payload: OrgImportToLocalRequest) -> RegistryUploadResponse:
    """Importa uma Skill ou Plugin da organização/usuário para o store local editável."""
    return await registry_service.import_org_item_to_local(payload.kind, payload.name)
