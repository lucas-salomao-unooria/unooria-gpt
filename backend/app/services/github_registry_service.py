"""Serviço de inspeção e instalação de Skills e Plugins a partir de repositórios GitHub."""

from __future__ import annotations

import asyncio
import json
import os
import re
import shutil
import subprocess
import tempfile
from dataclasses import dataclass
from pathlib import Path
from typing import Any
from urllib.parse import urlparse

import httpx
from fastapi import HTTPException

from app import config, database
from app.schemas import (
    GitHubDiscoveredItemOut,
    GitHubInspectResponse,
    GitHubInstalledItemOut,
    GitHubInstallResponse,
)
from app.services import registry_service

MAX_GITHUB_ZIP_BYTES = 50 * 1024 * 1024
_GITHUB_HOSTS = {"github.com", "www.github.com"}
_OWNER_REPO_SEGMENT_RE = re.compile(r"^[A-Za-z0-9_.-]+$")
_IGNORED_REPO_DIRS = {".git", "node_modules", "__pycache__", ".venv", ".github"}


@dataclass(frozen=True)
class ParsedGitHubUrl:
    """Representação estruturada e validada de uma referência a repositório GitHub."""

    owner: str
    repo: str
    branch: str | None
    subpath: str | None
    repo_url: str


def _validate_owner_repo(owner: str, repo: str) -> tuple[str, str]:
    clean_owner = owner.strip()
    clean_repo = repo.strip()
    if clean_repo.endswith(".git"):
        clean_repo = clean_repo[:-4]

    if (
        not clean_owner
        or not clean_repo
        or clean_owner in {".", ".."}
        or clean_repo in {".", ".."}
        or not _OWNER_REPO_SEGMENT_RE.match(clean_owner)
        or not _OWNER_REPO_SEGMENT_RE.match(clean_repo)
    ):
        raise HTTPException(
            status_code=400,
            detail="Identificador de repositório GitHub inválido (owner/repo).",
        )
    return clean_owner, clean_repo


def parse_github_url(raw_url: str) -> ParsedGitHubUrl:
    """Faz parsing seguro de URL ou atalho ``owner/repo`` do GitHub (anti-SSRF)."""
    cleaned = (raw_url or "").strip()
    if not cleaned:
        raise HTTPException(status_code=400, detail="Informe uma URL do GitHub.")

    # Suporte a git@github.com:owner/repo(.git) apenas para github.com
    if cleaned.startswith("git@"):
        if not cleaned.lower().startswith("git@github.com:"):
            raise HTTPException(
                status_code=400,
                detail="Apenas repositórios hospedados em github.com são permitidos.",
            )
        rest = cleaned.split(":", 1)[1].lstrip("/")
        cleaned = f"https://github.com/{rest}"

    # Atalho owner/repo (sem esquema, sem porta e sem cara de domínio)
    if "://" not in cleaned and not cleaned.lower().startswith(("github.com/", "www.github.com/")):
        parts = [p for p in cleaned.strip("/").split("/") if p]
        if len(parts) == 2 and "." not in parts[0] and ":" not in parts[0]:
            owner, repo = _validate_owner_repo(parts[0], parts[1])
            return ParsedGitHubUrl(
                owner=owner,
                repo=repo,
                branch=None,
                subpath=None,
                repo_url=f"https://github.com/{owner}/{repo}",
            )
        raise HTTPException(
            status_code=400,
            detail="URL do GitHub inválida. Use 'https://github.com/owner/repo' ou 'owner/repo'.",
        )

    if cleaned.lower().startswith(("github.com/", "www.github.com/")):
        cleaned = f"https://{cleaned}"

    parsed = urlparse(cleaned)
    if parsed.scheme.lower() not in {"http", "https"}:
        raise HTTPException(
            status_code=400,
            detail="Esquema de URL inválido. Utilize HTTPS para github.com.",
        )

    hostname = (parsed.hostname or "").lower()
    if hostname not in _GITHUB_HOSTS:
        raise HTTPException(
            status_code=400,
            detail=f"Domínio não permitido '{hostname or cleaned}'. Apenas github.com é aceito.",
        )

    path_parts = [p for p in parsed.path.split("/") if p]
    if len(path_parts) < 2:
        raise HTTPException(
            status_code=400,
            detail="URL do GitHub deve conter proprietário e repositório (ex.: https://github.com/owner/repo).",
        )

    owner, repo = _validate_owner_repo(path_parts[0], path_parts[1])
    branch: str | None = None
    subpath: str | None = None

    if len(path_parts) >= 4 and path_parts[2] in {"tree", "blob"}:
        mode = path_parts[2]
        branch = path_parts[3].strip() or None
        extra_parts = path_parts[4:]
        if mode == "tree":
            if extra_parts:
                subpath = "/".join(extra_parts)
        elif mode == "blob" and extra_parts:
            rel_posix = "/".join(extra_parts)
            if rel_posix == "SKILL.md":
                subpath = None
            elif rel_posix.endswith("/SKILL.md"):
                parent = Path(rel_posix).parent.as_posix()
                subpath = None if parent == "." else parent
            elif rel_posix == ".claude-plugin/plugin.json":
                subpath = None
            elif rel_posix.endswith("/.claude-plugin/plugin.json"):
                grandparent = Path(rel_posix).parent.parent.as_posix()
                subpath = None if grandparent == "." else grandparent
            else:
                parent = Path(rel_posix).parent.as_posix()
                subpath = None if parent == "." else parent

    if subpath:
        subpath = registry_service.safe_rel_path(subpath).as_posix()

    return ParsedGitHubUrl(
        owner=owner,
        repo=repo,
        branch=branch,
        subpath=subpath,
        repo_url=f"https://github.com/{owner}/{repo}",
    )


class _GitHubHttpDownloadError(Exception):
    """Erro interno ao tentar baixar ZIP do GitHub via HTTP."""

    def __init__(self, status_code: int | None, message: str) -> None:
        super().__init__(message)
        self.status_code = status_code
        self.message = message


async def _download_github_zip_bytes(
    parsed: ParsedGitHubUrl,
    branch: str | None = None,
    token: str | None = None,
) -> tuple[bytes, str]:
    """Baixa o arquivo ZIP do repositório GitHub respeitando limite de 50 MB."""
    clean_token = (token or "").strip() or None
    explicit_branch = (branch or parsed.branch or "").strip() or None

    base_headers: dict[str, str] = {
        "Accept": "application/vnd.github+json",
        "User-Agent": "unooria-gpt",
    }
    if clean_token:
        base_headers["Authorization"] = f"Bearer {clean_token}"

    candidate_branches: list[str] = []
    if explicit_branch:
        candidate_branches.append(explicit_branch)

    last_status: int | None = None
    last_error = "Não foi possível baixar o repositório do GitHub."

    async with httpx.AsyncClient(timeout=30.0, follow_redirects=True) as client:
        if not candidate_branches:
            # Consulta metadados para descobrir default_branch; se houver rate-limit, tenta main/master
            try:
                meta_url = f"https://api.github.com/repos/{parsed.owner}/{parsed.repo}"
                meta_res = await client.get(meta_url, headers=base_headers)
                if meta_res.status_code == 200:
                    data = meta_res.json()
                    default_branch = str(data.get("default_branch") or "").strip()
                    if default_branch:
                        candidate_branches.append(default_branch)
                else:
                    last_status = meta_res.status_code
            except httpx.HTTPError as exc:
                last_error = f"Falha de rede ao consultar GitHub: {exc}"

            for fallback_ref in ("main", "master"):
                if fallback_ref not in candidate_branches:
                    candidate_branches.append(fallback_ref)

        for ref in candidate_branches:
            codeload_urls = [
                f"https://codeload.github.com/{parsed.owner}/{parsed.repo}/zip/refs/heads/{ref}",
                f"https://codeload.github.com/{parsed.owner}/{parsed.repo}/zip/{ref}",
            ]
            api_zip_url = f"https://api.github.com/repos/{parsed.owner}/{parsed.repo}/zipball/{ref}"

            urls_to_try = (
                [api_zip_url, *codeload_urls] if clean_token else [*codeload_urls, api_zip_url]
            )

            for download_url in urls_to_try:
                req_headers = dict(base_headers) if "api.github.com" in download_url else {"User-Agent": "unooria-gpt"}
                if clean_token and "codeload.github.com" in download_url:
                    req_headers["Authorization"] = f"Bearer {clean_token}"
                try:
                    res = await client.get(download_url, headers=req_headers)
                except httpx.HTTPError as exc:
                    last_error = f"Erro de conexão com GitHub: {exc}"
                    continue

                if res.status_code == 200:
                    content_length_hdr = res.headers.get("Content-Length")
                    if content_length_hdr and content_length_hdr.isdigit():
                        if int(content_length_hdr) > MAX_GITHUB_ZIP_BYTES:
                            raise HTTPException(
                                status_code=400,
                                detail="Repositório excede o limite máximo permitido de 50 MB.",
                            )
                    content = res.content
                    if len(content) > MAX_GITHUB_ZIP_BYTES:
                        raise HTTPException(
                            status_code=400,
                            detail="Repositório excede o limite máximo permitido de 50 MB.",
                        )
                    return content, ref

                last_status = res.status_code
                last_error = f"GitHub retornou HTTP {res.status_code} para '{parsed.owner}/{parsed.repo}' (ref '{ref}')."

    raise _GitHubHttpDownloadError(last_status, last_error)


def _clone_github_repo_fallback_sync(
    parsed: ParsedGitHubUrl,
    branch: str | None,
    dest_dir: Path,
) -> str:
    """Fallback usando ``git clone --depth 1`` para repositórios privados autenticados localmente."""
    git_bin = shutil.which("git")
    if not git_bin:
        raise RuntimeError("Executável 'git' não encontrado no sistema para fallback.")

    env = os.environ.copy()
    env["GIT_TERMINAL_PROMPT"] = "0"

    cmd = [git_bin, "clone", "--depth", "1"]
    target_branch = (branch or parsed.branch or "").strip()
    if target_branch:
        cmd.extend(["--branch", target_branch])
    cmd.extend([f"{parsed.repo_url}.git", str(dest_dir)])

    completed = subprocess.run(
        cmd,
        capture_output=True,
        timeout=45.0,
        env=env,
    )
    if completed.returncode != 0:
        stderr_txt = completed.stderr.decode("utf-8", errors="replace").strip()
        raise RuntimeError(stderr_txt or f"git clone falhou com código {completed.returncode}.")

    if target_branch:
        return target_branch

    head_ref = subprocess.run(
        [git_bin, "-C", str(dest_dir), "rev-parse", "--abbrev-ref", "HEAD"],
        capture_output=True,
        timeout=10.0,
        env=env,
    )
    resolved = head_ref.stdout.decode("utf-8", errors="replace").strip()
    return resolved or "main"


async def _clone_github_repo_fallback(
    parsed: ParsedGitHubUrl,
    branch: str | None,
    dest_dir: Path,
) -> str:
    """Wrapper assíncrono para ``_clone_github_repo_fallback_sync``."""
    return await asyncio.to_thread(_clone_github_repo_fallback_sync, parsed, branch, dest_dir)


def _extract_zip_to_dir(zip_bytes: bytes, dest_dir: Path) -> None:
    """Extrai zipball do GitHub desencapsulando a pasta raiz única de forma segura."""
    raw_entries = registry_service._extract_zip_entries(zip_bytes)
    entries, _ = registry_service._unwrap_single_root_folder(raw_entries)
    dest_dir.mkdir(parents=True, exist_ok=True)
    for rel_str, data in entries.items():
        registry_service.write_safe_file(dest_dir, rel_str, data)


def _is_ignored_rel(rel_path: Path) -> bool:
    return any(part in _IGNORED_REPO_DIRS for part in rel_path.parts)


def _count_files_and_scripts(package_dir: Path) -> tuple[int, bool, int]:
    files_count = 0
    scripts_count = 0
    for file_path in package_dir.rglob("*"):
        if not file_path.is_file():
            continue
        rel = file_path.relative_to(package_dir)
        if _is_ignored_rel(rel):
            continue
        files_count += 1
        if file_path.suffix.lower() in registry_service.SCRIPT_EXTENSIONS:
            scripts_count += 1
    return files_count, (scripts_count > 0), scripts_count


def _safe_kebab_name(raw: str, fallback: str = "custom-item") -> str:
    try:
        return registry_service.normalize_to_kebab_name(raw)
    except HTTPException:
        return registry_service.normalize_to_kebab_name(fallback)


def discover_packages_in_repo(
    repo_root: Path,
    subpath: str | None = None,
) -> list[GitHubDiscoveredItemOut]:
    """Descobre Plugins (``.claude-plugin/plugin.json``) e Skills (``SKILL.md``) no repositório."""
    repo_resolved = repo_root.resolve()
    if subpath:
        safe_sub = registry_service.safe_rel_path(subpath)
        search_root = (repo_resolved / safe_sub).resolve()
        if not search_root.is_relative_to(repo_resolved):
            raise HTTPException(status_code=400, detail="Subcaminho inválido no repositório.")
        if not search_root.is_dir():
            raise HTTPException(
                status_code=404,
                detail=f"Subcaminho '{subpath}' não encontrado no repositório.",
            )
    else:
        search_root = repo_resolved

    discovered: list[GitHubDiscoveredItemOut] = []
    plugin_dirs: list[Path] = []

    # 1. Descobrir Plugins (.claude-plugin/plugin.json)
    for manifest_path in sorted(search_root.rglob("plugin.json")):
        if not manifest_path.is_file() or manifest_path.parent.name != ".claude-plugin":
            continue
        plugin_dir = manifest_path.parent.parent
        rel_from_search = plugin_dir.relative_to(search_root)
        if _is_ignored_rel(rel_from_search):
            continue

        try:
            manifest = json.loads(manifest_path.read_text(encoding="utf-8", errors="replace"))
        except json.JSONDecodeError:
            manifest = {}
        if not isinstance(manifest, dict):
            manifest = {}

        raw_name = str(manifest.get("name") or plugin_dir.name or "custom-plugin")
        norm_name = _safe_kebab_name(raw_name, fallback="custom-plugin")
        desc = str(manifest.get("description") or "").strip()
        version = str(manifest.get("version") or "").strip() or None

        skills_included: list[str] = []
        skills_dir = plugin_dir / "skills"
        if skills_dir.is_dir():
            for sub in sorted(skills_dir.iterdir()):
                if sub.is_dir() and (sub / "SKILL.md").is_file():
                    skills_included.append(sub.name)

        files_count, has_scripts, scripts_count = _count_files_and_scripts(plugin_dir)
        rel_to_repo = plugin_dir.resolve().relative_to(repo_resolved).as_posix()
        plugin_dirs.append(plugin_dir.resolve())
        discovered.append(
            GitHubDiscoveredItemOut(
                path=rel_to_repo,
                kind="plugin",
                name=norm_name,
                description=desc,
                version=version,
                files_count=files_count,
                has_scripts=has_scripts,
                scripts_count=scripts_count,
                skills_included=skills_included,
                already_installed=(config.PLUGINS_STORE_DIR / norm_name).is_dir(),
            )
        )

    # 2. Descobrir Skills (SKILL.md) que não pertençam a plugins detectados nesta busca
    for skill_md_path in sorted(search_root.rglob("SKILL.md")):
        if not skill_md_path.is_file():
            continue
        skill_dir = skill_md_path.parent.resolve()
        rel_from_search = skill_dir.relative_to(search_root)
        if _is_ignored_rel(rel_from_search):
            continue

        # Se está dentro de <plugin_dir>/skills/... de um plugin detectado, não duplica como avulsa
        belongs_to_detected_plugin = any(
            skill_dir.is_relative_to((p_dir / "skills").resolve())
            for p_dir in plugin_dirs
        )
        if belongs_to_detected_plugin:
            continue

        raw_md = skill_md_path.read_text(encoding="utf-8", errors="replace")
        fm, body = registry_service.parse_skill_markdown(raw_md)
        raw_name = (
            str(fm.get("name")).strip()
            if isinstance(fm.get("name"), str) and fm.get("name").strip()
            else (skill_dir.name if skill_dir != repo_resolved else "custom-skill")
        )
        norm_name = _safe_kebab_name(raw_name, fallback="custom-skill")
        desc = str(fm.get("description") or "").strip()
        if not desc:
            for line in body.splitlines():
                clean_line = line.strip().lstrip("#").strip()
                if clean_line:
                    desc = clean_line[:300]
                    break

        files_count, has_scripts, scripts_count = _count_files_and_scripts(skill_dir)
        rel_to_repo = skill_dir.relative_to(repo_resolved).as_posix()
        discovered.append(
            GitHubDiscoveredItemOut(
                path=rel_to_repo,
                kind="skill",
                name=norm_name,
                description=desc,
                version=None,
                files_count=files_count,
                has_scripts=has_scripts,
                scripts_count=scripts_count,
                skills_included=[],
                already_installed=(config.SKILLS_STORE_DIR / norm_name).is_dir(),
            )
        )

    discovered.sort(key=lambda item: (0 if item.kind == "plugin" else 1, item.path))
    return discovered


async def _prepare_repo_workdir(
    parsed: ParsedGitHubUrl,
    branch: str | None,
    token: str | None,
    workdir: Path,
) -> str:
    """Baixa (via HTTP ZIP ou fallback git clone) o repositório para ``workdir``."""
    try:
        zip_bytes, resolved_branch = await _download_github_zip_bytes(
            parsed,
            branch=branch,
            token=token,
        )
        _extract_zip_to_dir(zip_bytes, workdir)
        return resolved_branch
    except _GitHubHttpDownloadError as http_err:
        if http_err.status_code in {401, 403, 404}:
            try:
                return await _clone_github_repo_fallback(parsed, branch, workdir)
            except Exception as clone_exc:
                raise HTTPException(
                    status_code=400,
                    detail=(
                        f"{http_err.message} Fallback via 'git clone' também falhou: {clone_exc}"
                    ),
                ) from clone_exc
        raise HTTPException(status_code=502, detail=http_err.message) from http_err


async def inspect_github_repository(
    url: str,
    branch: str | None = None,
    token: str | None = None,
) -> GitHubInspectResponse:
    """Inspeciona um repositório do GitHub e lista todas as Skills e Plugins encontrados."""
    parsed = parse_github_url(url)
    with tempfile.TemporaryDirectory(prefix="unooria_gh_inspect_") as tmp:
        repo_root = Path(tmp) / "repo"
        resolved_branch = await _prepare_repo_workdir(parsed, branch, token, repo_root)
        items = discover_packages_in_repo(repo_root, subpath=parsed.subpath)
        for item in items:
            if item.path == "." and item.kind == "skill" and item.name == "custom-skill":
                fallback_name = _safe_kebab_name(parsed.repo, fallback="custom-skill")
                item.name = fallback_name
                item.already_installed = (config.SKILLS_STORE_DIR / fallback_name).is_dir()

    return GitHubInspectResponse(
        owner=parsed.owner,
        repo=parsed.repo,
        branch=resolved_branch,
        subpath=parsed.subpath,
        repo_url=parsed.repo_url,
        items=items,
    )


def _copy_package_dir_safely(src_dir: Path, dst_dir: Path) -> None:
    if dst_dir.exists():
        shutil.rmtree(dst_dir)
    dst_dir.mkdir(parents=True, exist_ok=True)
    try:
        for src_file in sorted(src_dir.rglob("*")):
            if not src_file.is_file():
                continue
            rel = src_file.relative_to(src_dir)
            if _is_ignored_rel(rel):
                continue
            registry_service.write_safe_file(dst_dir, rel.as_posix(), src_file.read_bytes())
    except Exception:
        shutil.rmtree(dst_dir, ignore_errors=True)
        raise


async def install_from_github(
    url: str,
    selected_paths: list[str] | None = None,
    branch: str | None = None,
    token: str | None = None,
    enabled: bool = True,
) -> GitHubInstallResponse:
    """Instala Skills e/ou Plugins selecionados de um repositório do GitHub para o store local."""
    parsed = parse_github_url(url)

    with tempfile.TemporaryDirectory(prefix="unooria_gh_install_") as tmp:
        repo_root = Path(tmp) / "repo"
        resolved_branch = await _prepare_repo_workdir(parsed, branch, token, repo_root)
        discovered = discover_packages_in_repo(repo_root, subpath=parsed.subpath)

        if not discovered:
            raise HTTPException(
                status_code=400,
                detail="Nenhuma Skill (SKILL.md) ou Plugin (.claude-plugin/plugin.json) foi encontrado neste repositório.",
            )

        if selected_paths is not None:
            normalized_selected = {
                "." if p.strip() in {"", "."} else registry_service.safe_rel_path(p.strip()).as_posix()
                for p in selected_paths
            }
            targets = [item for item in discovered if item.path in normalized_selected]
            if not targets:
                raise HTTPException(
                    status_code=400,
                    detail="Nenhum dos caminhos selecionados corresponde a uma Skill ou Plugin válido no repositório.",
                )
        else:
            targets = discovered

        installed_items: list[GitHubInstalledItemOut] = []
        installed_skill = False

        for item in targets:
            src_dir = repo_root if item.path == "." else (repo_root / item.path)
            if not src_dir.is_dir():
                continue

            if item.kind == "plugin":
                manifest_file = src_dir / ".claude-plugin" / "plugin.json"
                try:
                    manifest = json.loads(manifest_file.read_text(encoding="utf-8"))
                except Exception as exc:
                    raise HTTPException(
                        status_code=400,
                        detail=f"Manifesto inválido em '{item.path}/.claude-plugin/plugin.json': {exc}",
                    ) from exc
                if not isinstance(manifest, dict):
                    manifest = {}

                raw_name = str(manifest.get("name") or (parsed.repo if item.path == "." else src_dir.name))
                final_name = _safe_kebab_name(raw_name, fallback="custom-plugin")
                manifest["name"] = final_name
                manifest.setdefault("version", "1.0.0")
                manifest.setdefault("description", f"Plugin {final_name} importado do GitHub")
                manifest.setdefault("author", {"name": parsed.owner})

                target_dir = config.PLUGINS_STORE_DIR / final_name
                _copy_package_dir_safely(src_dir, target_dir)
                registry_service.write_safe_file(
                    target_dir,
                    ".claude-plugin/plugin.json",
                    json.dumps(manifest, ensure_ascii=False, indent=2) + "\n",
                )
                database.set_registry_state("plugin", final_name, enabled)
                validation = await registry_service.validate_plugin_dir(target_dir, expected_name=final_name)
                stored_files, _ = registry_service._collect_dir_files(target_dir, include_content=False)
                installed_items.append(
                    GitHubInstalledItemOut(
                        kind="plugin",
                        name=final_name,
                        path=item.path,
                        enabled=enabled,
                        files_count=len(stored_files),
                        validation=validation,
                    )
                )
            else:
                raw_skill_md = (src_dir / "SKILL.md").read_text(encoding="utf-8", errors="replace")
                fm, _ = registry_service.parse_skill_markdown(raw_skill_md)
                raw_name = (
                    str(fm.get("name")).strip()
                    if isinstance(fm.get("name"), str) and fm.get("name").strip()
                    else (parsed.repo if item.path == "." else src_dir.name)
                )
                final_name = _safe_kebab_name(raw_name, fallback=parsed.repo)
                normalized_md = registry_service._ensure_skill_frontmatter(
                    raw_skill_md,
                    fallback_name=final_name,
                )
                fm_final, body_final = registry_service.parse_skill_markdown(normalized_md)
                if fm_final.get("name") != final_name:
                    normalized_md = registry_service.build_skill_markdown(
                        name=final_name,
                        description=str(fm_final.get("description") or f"Skill {final_name}"),
                        instructions=body_final,
                        license_name=fm_final.get("license"),
                        compatibility=fm_final.get("compatibility"),
                        allowed_tools=fm_final.get("allowed-tools") or fm_final.get("allowed_tools"),
                        disable_model_invocation=fm_final.get("disable-model-invocation"),
                        metadata=fm_final.get("metadata") if isinstance(fm_final.get("metadata"), dict) else None,
                    )

                target_dir = config.SKILLS_STORE_DIR / final_name
                _copy_package_dir_safely(src_dir, target_dir)
                registry_service.write_safe_file(target_dir, "SKILL.md", normalized_md)
                database.set_registry_state("skill", final_name, enabled)
                installed_skill = True
                validation = await registry_service.validate_skill_dir(target_dir, expected_name=final_name)
                stored_files, _ = registry_service._collect_dir_files(target_dir, include_content=False)
                installed_items.append(
                    GitHubInstalledItemOut(
                        kind="skill",
                        name=final_name,
                        path=item.path,
                        enabled=enabled,
                        files_count=len(stored_files),
                        validation=validation,
                    )
                )

        if installed_skill:
            registry_service.sync_active_skills()

    count = len(installed_items)
    return GitHubInstallResponse(
        owner=parsed.owner,
        repo=parsed.repo,
        branch=resolved_branch,
        installed=installed_items,
        message=f"{count} pacote(s) instalado(s) a partir de {parsed.owner}/{parsed.repo}.",
    )
