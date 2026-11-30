"use client";

import React, { useMemo, useRef, useState } from "react";
import {
  AlertTriangle,
  Blocks,
  Building2,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Code2,
  Copy,
  Download,
  FileCode2,
  FilePlus2,
  FolderGit2,
  FolderUp,
  GitBranch,
  Library,
  Loader2,
  Lock,
  Pencil,
  Play,
  Plus,
  RefreshCw,
  Search,
  ShieldCheck,
  Sparkles,
  Terminal,
  Trash2,
  Upload,
  Wand2,
  X,
} from "lucide-react";
import {
  addOrgMarketplace,
  createPlugin,
  createSkill,
  deletePlugin,
  deleteSkill,
  getPlugin,
  getPluginExportUrl,
  getSkill,
  getSkillExportUrl,
  importOrgRegistryItem,
  inspectGitHubRegistry,
  installFromGitHubRegistry,
  installOrgPlugin,
  togglePlugin,
  toggleSkill,
  updateOrgRegistrySettings,
  updatePlugin,
  updateSkill,
  uploadRegistryPackage,
  validatePlugin,
  validateSkill,
} from "@/lib/api";
import {
  buildPluginManifestJson,
  buildSkillMarkdown,
  isValidKebabCase,
  PACKAGE_TEMPLATES,
  parseSkillMdFrontmatter,
  sanitizeKebabCase,
  syncSkillMdFrontmatter,
  type PackageTemplate,
} from "@/lib/templates";
import type {
  GitHubDiscoveredItemOut,
  GitHubInspectResponse,
  GitHubInstallResponse,
  OrgPluginOut,
  OrgRegistryOverviewOut,
  PackageFilePayload,
  PluginDetail,
  PluginSummary,
  SkillDetail,
  SkillSummary,
  ValidationResult,
} from "@/lib/types";

type StudioTab = "catalog" | "organization" | "github" | "editor" | "upload";
type PackageKind = "skill" | "plugin";

interface SkillsPluginsStudioProps {
  skills: SkillSummary[];
  plugins: PluginSummary[];
  orgRegistry: OrgRegistryOverviewOut | null;
  orgRegistryLoading: boolean;
  onRefreshRegistry: () => Promise<void>;
  onRefreshOrgRegistry: (forceRefresh?: boolean) => Promise<void>;
  onOrgRegistryChange: (next: OrgRegistryOverviewOut) => void;
  onBackToChat: () => void;
}

interface ValidationModalState {
  kind: PackageKind;
  name: string;
  result: ValidationResult;
}

export function SkillsPluginsStudio({
  skills,
  plugins,
  orgRegistry,
  orgRegistryLoading,
  onRefreshRegistry,
  onRefreshOrgRegistry,
  onOrgRegistryChange,
}: SkillsPluginsStudioProps) {
  const [activeTab, setActiveTab] = useState<StudioTab>("catalog");
  const [refreshingAll, setRefreshingAll] = useState(false);

  // "Recarregar" do topo: relê catálogo local + registro da org, sem forçar o
  // sync com o claude.ai (isso é o "Atualizar da Organização"). O ícone gira enquanto
  // os dois rodam, por no mínimo 400 ms, para o clique sempre ter retorno visível
  // (do cache, a resposta chega antes de dar para ver a animação).
  const handleRefreshAll = async () => {
    if (refreshingAll) return;
    setRefreshingAll(true);
    const minSpin = new Promise((resolve) => setTimeout(resolve, 400));
    try {
      await Promise.allSettled([onRefreshRegistry(), onRefreshOrgRegistry(false), minSpin]);
    } finally {
      setRefreshingAll(false);
    }
  };
  const [searchQuery, setSearchQuery] = useState("");
  const [kindFilter, setKindFilter] = useState<"all" | PackageKind>("all");
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [catalogError, setCatalogError] = useState<string | null>(null);
  const [validationModal, setValidationModal] =
    useState<ValidationModalState | null>(null);

  // Estado do Editor
  const [editorMode, setEditorMode] = useState<"create" | "edit">("create");
  const [editingOriginalName, setEditingOriginalName] = useState<string | null>(
    null
  );
  const [pkgKind, setPkgKind] = useState<PackageKind>("skill");
  const [pkgName, setPkgName] = useState("minha-skill");
  const [pkgDescription, setPkgDescription] = useState(
    "Descreve o que a skill faz e quando deve ser utilizada."
  );
  const [pkgLicense, setPkgLicense] = useState("MIT");
  const [pkgAllowedTools, setPkgAllowedTools] = useState("Read, Bash, Grep");
  const [pkgVersion, setPkgVersion] = useState("1.0.0");
  const [pkgAuthorName, setPkgAuthorName] = useState("");
  const [pkgAuthorEmail, setPkgAuthorEmail] = useState("");
  const [files, setFiles] = useState<PackageFilePayload[]>(() => [
    ...PACKAGE_TEMPLATES[0].files.map((f) => ({ ...f })),
  ]);
  const [selectedFilePath, setSelectedFilePath] = useState<string>("SKILL.md");
  const [newFilePrompt, setNewFilePrompt] = useState<{
    open: boolean;
    path: string;
    templateContent: string;
  }>({ open: false, path: "", templateContent: "" });
  const [savingEditor, setSavingEditor] = useState(false);
  const [editorMessage, setEditorMessage] = useState<{
    type: "success" | "error";
    text: string;
  } | null>(null);

  // Estado do Upload
  const zipOrFilesInputRef = useRef<HTMLInputElement | null>(null);
  const folderInputRef = useRef<HTMLInputElement | null>(null);
  const [uploadTargetKind, setUploadTargetKind] = useState<
    "auto" | "skill" | "plugin"
  >("auto");
  const [uploadPackageName, setUploadPackageName] = useState("");
  const [stagedUploadFiles, setStagedUploadFiles] = useState<
    { file: File; relativePath: string }[]
  >([]);
  const [uploadingPkg, setUploadingPkg] = useState(false);
  const [uploadError, setUploadError] = useState<string | null>(null);
  const [dragUploadOver, setDragUploadOver] = useState(false);

  // Estado da Aba Organização
  const [orgToggling, setOrgToggling] = useState(false);
  const [orgBusyKey, setOrgBusyKey] = useState<string | null>(null);
  const [orgSkillSearch, setOrgSkillSearch] = useState("");
  const [orgBanner, setOrgBanner] = useState<{
    type: "success" | "error";
    text: string;
    importedItem?: { kind: PackageKind; detail: SkillDetail | PluginDetail };
  } | null>(null);

  // Estado da Aba GitHub
  const [githubUrl, setGithubUrl] = useState("");
  const [githubBranch, setGithubBranch] = useState("");
  const [githubToken, setGithubToken] = useState("");
  const [githubShowAdvanced, setGithubShowAdvanced] = useState(false);
  const [githubInspecting, setGithubInspecting] = useState(false);
  const [githubInstalling, setGithubInstalling] = useState(false);
  const [githubError, setGithubError] = useState<string | null>(null);
  const [githubInspectResult, setGithubInspectResult] =
    useState<GitHubInspectResponse | null>(null);
  const [githubSelectedPaths, setGithubSelectedPaths] = useState<string[]>([]);
  const [githubSearch, setGithubSearch] = useState("");
  const [githubKindFilter, setGithubKindFilter] = useState<
    "all" | PackageKind
  >("all");
  const [githubInstallResult, setGithubInstallResult] =
    useState<GitHubInstallResponse | null>(null);

  const selectedFile = useMemo(
    () => files.find((f) => f.path === selectedFilePath) || files[0] || null,
    [files, selectedFilePath]
  );

  const filteredSkills = useMemo(() => {
    if (kindFilter === "plugin") return [];
    const q = searchQuery.trim().toLowerCase();
    return skills.filter(
      (s) =>
        !q ||
        s.name.toLowerCase().includes(q) ||
        s.description.toLowerCase().includes(q)
    );
  }, [skills, kindFilter, searchQuery]);

  const filteredPlugins = useMemo(() => {
    if (kindFilter === "skill") return [];
    const q = searchQuery.trim().toLowerCase();
    return plugins.filter(
      (p) =>
        !q ||
        p.name.toLowerCase().includes(q) ||
        p.description.toLowerCase().includes(q)
    );
  }, [plugins, kindFilter, searchQuery]);

  const loadSkillIntoEditor = (detail: SkillDetail) => {
    setEditorMode("edit");
    setEditingOriginalName(detail.name);
    setPkgKind("skill");
    setPkgName(detail.name);
    setPkgDescription(detail.description);
    setPkgLicense(detail.license || "");
    setPkgAllowedTools((detail.allowed_tools || []).join(", "));
    const mappedFiles: PackageFilePayload[] = Object.entries(
      detail.file_contents || {}
    ).map(([path, content]) => ({ path, content }));
    if (mappedFiles.length === 0) {
      mappedFiles.push({
        path: "SKILL.md",
        content: buildSkillMarkdown({
          name: detail.name,
          description: detail.description,
          license: detail.license || "",
          allowedTools: detail.allowed_tools || [],
        }),
      });
    }
    setFiles(mappedFiles);
    setSelectedFilePath(
      mappedFiles.find((f) => f.path === "SKILL.md")?.path ||
        mappedFiles[0].path
    );
    setEditorMessage(null);
    setActiveTab("editor");
  };

  const loadPluginIntoEditor = (detail: PluginDetail) => {
    setEditorMode("edit");
    setEditingOriginalName(detail.name);
    setPkgKind("plugin");
    setPkgName(detail.name);
    setPkgDescription(detail.description);
    setPkgVersion(detail.version || "1.0.0");

    const authorObj = detail.manifest?.author as
      | { name?: string; email?: string }
      | string
      | undefined;
    if (typeof authorObj === "string") {
      setPkgAuthorName(authorObj);
      setPkgAuthorEmail("");
    } else if (authorObj && typeof authorObj === "object") {
      setPkgAuthorName(authorObj.name || "");
      setPkgAuthorEmail(authorObj.email || "");
    } else {
      setPkgAuthorName(detail.author || "");
      setPkgAuthorEmail("");
    }

    const mappedFiles: PackageFilePayload[] = Object.entries(
      detail.file_contents || {}
    ).map(([path, content]) => ({ path, content }));
    if (mappedFiles.length === 0) {
      mappedFiles.push({
        path: ".claude-plugin/plugin.json",
        content: buildPluginManifestJson({
          name: detail.name,
          version: detail.version || "1.0.0",
          description: detail.description,
        }),
      });
    }
    setFiles(mappedFiles);
    setSelectedFilePath(
      mappedFiles.find((f) => f.path.endsWith("plugin.json"))?.path ||
        mappedFiles[0].path
    );
    setEditorMessage(null);
    setActiveTab("editor");
  };

  const applyTemplate = (tpl: PackageTemplate) => {
    setEditorMode("create");
    setEditingOriginalName(null);
    setPkgKind(tpl.kind);
    setPkgName(tpl.name);
    setPkgDescription(tpl.description);
    setPkgLicense(tpl.license);
    setPkgVersion(tpl.version);
    setPkgAuthorName(tpl.authorName);
    setPkgAuthorEmail(tpl.authorEmail);
    setPkgAllowedTools(tpl.allowedTools.join(", "));
    const cloned = tpl.files.map((f) => ({ ...f }));
    setFiles(cloned);
    setSelectedFilePath(cloned[0]?.path || "SKILL.md");
    setEditorMessage(null);
  };

  const resetNewPackage = (kind: PackageKind) => {
    setEditorMode("create");
    setEditingOriginalName(null);
    setPkgKind(kind);
    if (kind === "skill") {
      const name = "nova-skill";
      const desc = "Descreve claramente o propósito e quando acionar esta skill.";
      setPkgName(name);
      setPkgDescription(desc);
      setPkgLicense("MIT");
      setPkgAllowedTools("Read, Bash");
      const initialFiles: PackageFilePayload[] = [
        {
          path: "SKILL.md",
          content: buildSkillMarkdown({
            name,
            description: desc,
            license: "MIT",
            allowedTools: ["Read", "Bash"],
          }),
        },
      ];
      setFiles(initialFiles);
      setSelectedFilePath("SKILL.md");
    } else {
      const name = "novo-plugin";
      const desc = "Plugin modular com skills, scripts e comandos.";
      setPkgName(name);
      setPkgDescription(desc);
      setPkgVersion("1.0.0");
      setPkgAuthorName("");
      setPkgAuthorEmail("");
      const initialFiles: PackageFilePayload[] = [
        {
          path: ".claude-plugin/plugin.json",
          content: buildPluginManifestJson({
            name,
            version: "1.0.0",
            description: desc,
          }),
        },
        {
          path: "skills/principal/SKILL.md",
          content: buildSkillMarkdown({
            name: "principal",
            description: "Skill principal incluída neste plugin.",
          }),
        },
      ];
      setFiles(initialFiles);
      setSelectedFilePath(".claude-plugin/plugin.json");
    }
    setEditorMessage(null);
  };

  const handleSyncMetadataToManifest = () => {
    const cleanName = sanitizeKebabCase(pkgName) || pkgName;
    setPkgName(cleanName);
    const tools = pkgAllowedTools
      .split(",")
      .map((t) => t.trim())
      .filter(Boolean);

    if (pkgKind === "skill") {
      const idx = files.findIndex((f) => f.path === "SKILL.md");
      const currentContent = idx >= 0 ? files[idx].content : "";
      const updatedContent = syncSkillMdFrontmatter(currentContent, {
        name: cleanName,
        description: pkgDescription,
        license: pkgLicense,
        allowedTools: tools,
      });

      if (idx >= 0) {
        setFiles((prev) =>
          prev.map((f, i) => (i === idx ? { ...f, content: updatedContent } : f))
        );
      } else {
        setFiles((prev) => [{ path: "SKILL.md", content: updatedContent }, ...prev]);
      }
      setSelectedFilePath("SKILL.md");
    } else {
      const manifestPath = ".claude-plugin/plugin.json";
      const idx = files.findIndex((f) => f.path === manifestPath);
      const currentContent = idx >= 0 ? files[idx].content : "";
      const updatedContent = buildPluginManifestJson({
        name: cleanName,
        version: pkgVersion || "1.0.0",
        description: pkgDescription,
        authorName: pkgAuthorName,
        authorEmail: pkgAuthorEmail,
        existingJson: currentContent,
      });
      if (idx >= 0) {
        setFiles((prev) =>
          prev.map((f, i) => (i === idx ? { ...f, content: updatedContent } : f))
        );
      } else {
        setFiles((prev) => [{ path: manifestPath, content: updatedContent }, ...prev]);
      }
      setSelectedFilePath(manifestPath);
    }

    setEditorMessage({
      type: "success",
      text:
        pkgKind === "skill"
          ? "Metadados sincronizados no frontmatter YAML do SKILL.md."
          : "Metadados sincronizados em .claude-plugin/plugin.json.",
    });
  };

  const openQuickAddFile = (
    suggestedPath: string,
    templateContent: string
  ) => {
    let uniquePath = suggestedPath;
    let counter = 1;
    while (files.some((f) => f.path === uniquePath)) {
      const dot = suggestedPath.lastIndexOf(".");
      if (dot > 0) {
        uniquePath = `${suggestedPath.slice(0, dot)}-${counter}${suggestedPath.slice(dot)}`;
      } else {
        uniquePath = `${suggestedPath}-${counter}`;
      }
      counter += 1;
    }
    setNewFilePrompt({
      open: true,
      path: uniquePath,
      templateContent,
    });
  };

  const confirmAddFile = () => {
    const cleanPath = newFilePrompt.path
      .trim()
      .replace(/^\/+/, "")
      .replace(/\\/g, "/");
    if (!cleanPath) return;
    if (files.some((f) => f.path === cleanPath)) {
      setSelectedFilePath(cleanPath);
      setNewFilePrompt({ open: false, path: "", templateContent: "" });
      return;
    }
    setFiles((prev) => [
      ...prev,
      { path: cleanPath, content: newFilePrompt.templateContent },
    ]);
    setSelectedFilePath(cleanPath);
    setNewFilePrompt({ open: false, path: "", templateContent: "" });
  };

  const handleRemoveFile = (pathToRemove: string) => {
    if (files.length <= 1) return;
    const remaining = files.filter((f) => f.path !== pathToRemove);
    setFiles(remaining);
    if (selectedFilePath === pathToRemove) {
      setSelectedFilePath(remaining[0]?.path || "");
    }
  };

  const handleSaveAndActivate = async () => {
    setSavingEditor(true);
    setEditorMessage(null);
    try {
      const cleanName = sanitizeKebabCase(pkgName);
      if (!cleanName || !isValidKebabCase(cleanName)) {
        throw new Error(
          "O nome do pacote deve estar em kebab-case (ex: minha-skill-01)."
        );
      }

      if (pkgKind === "skill") {
        const skillMd = files.find((f) => f.path === "SKILL.md");
        const parsed = skillMd ? parseSkillMdFrontmatter(skillMd.content) : {};
        const tools = pkgAllowedTools
          .split(",")
          .map((t) => t.trim())
          .filter(Boolean);

        let saved: SkillDetail;
        if (editorMode === "edit" && editingOriginalName) {
          saved = await updateSkill(editingOriginalName, {
            enabled: true,
            files,
          });
        } else {
          saved = await createSkill({
            name: cleanName,
            description:
              pkgDescription.trim() ||
              parsed.description ||
              "Skill personalizada",
            license: pkgLicense.trim() || parsed.license || null,
            allowed_tools: tools.length > 0 ? tools : parsed.allowedTools || [],
            raw_skill_md: skillMd?.content ?? null,
            files,
          });
          if (!saved.enabled) {
            await toggleSkill(saved.name, true);
          }
        }
        await onRefreshRegistry();
        loadSkillIntoEditor(saved);
        setEditorMessage({
          type: "success",
          text: `Skill "${saved.name}" salva e ativada com sucesso!`,
        });
      } else {
        const manifestFile = files.find(
          (f) => f.path === ".claude-plugin/plugin.json"
        );
        let saved: PluginDetail;
        if (editorMode === "edit" && editingOriginalName) {
          saved = await updatePlugin(editingOriginalName, {
            enabled: true,
            files,
          });
        } else {
          saved = await createPlugin({
            name: cleanName,
            version: pkgVersion.trim() || "1.0.0",
            description: pkgDescription.trim() || "Plugin personalizado",
            author_name: pkgAuthorName.trim() || null,
            author_email: pkgAuthorEmail.trim() || null,
            raw_plugin_json: manifestFile?.content ?? null,
            files,
          });
          if (!saved.enabled) {
            await togglePlugin(saved.name, true);
          }
        }
        await onRefreshRegistry();
        loadPluginIntoEditor(saved);
        setEditorMessage({
          type: "success",
          text: `Plugin "${saved.name}" salvo e ativado com sucesso!`,
        });
      }
    } catch (err) {
      setEditorMessage({
        type: "error",
        text:
          err instanceof Error
            ? err.message
            : "Erro ao salvar e ativar o pacote.",
      });
    } finally {
      setSavingEditor(false);
    }
  };

  // Ações do Catálogo
  const handleToggle = async (
    kind: PackageKind,
    name: string,
    nextEnabled: boolean
  ) => {
    const key = `${kind}:${name}:toggle`;
    setBusyKey(key);
    setCatalogError(null);
    try {
      if (kind === "skill") {
        await toggleSkill(name, nextEnabled);
      } else {
        await togglePlugin(name, nextEnabled);
      }
      await onRefreshRegistry();
    } catch (err) {
      setCatalogError(
        err instanceof Error ? err.message : "Falha ao alterar status."
      );
    } finally {
      setBusyKey(null);
    }
  };

  const handleEdit = async (kind: PackageKind, name: string) => {
    const key = `${kind}:${name}:edit`;
    setBusyKey(key);
    setCatalogError(null);
    try {
      if (kind === "skill") {
        const detail = await getSkill(name);
        loadSkillIntoEditor(detail);
      } else {
        const detail = await getPlugin(name);
        loadPluginIntoEditor(detail);
      }
    } catch (err) {
      setCatalogError(
        err instanceof Error ? err.message : "Erro ao carregar pacote."
      );
    } finally {
      setBusyKey(null);
    }
  };

  const handleValidate = async (kind: PackageKind, name: string) => {
    const key = `${kind}:${name}:validate`;
    setBusyKey(key);
    setCatalogError(null);
    try {
      const result =
        kind === "skill"
          ? await validateSkill(name)
          : await validatePlugin(name);
      setValidationModal({ kind, name, result });
      await onRefreshRegistry();
    } catch (err) {
      setCatalogError(
        err instanceof Error ? err.message : "Falha ao validar pacote."
      );
    } finally {
      setBusyKey(null);
    }
  };

  const handleDelete = async (kind: PackageKind, name: string) => {
    const key = `${kind}:${name}:delete`;
    setBusyKey(key);
    setCatalogError(null);
    try {
      if (kind === "skill") {
        await deleteSkill(name);
      } else {
        await deletePlugin(name);
      }
      await onRefreshRegistry();
    } catch (err) {
      setCatalogError(
        err instanceof Error ? err.message : "Falha ao excluir pacote."
      );
    } finally {
      setBusyKey(null);
    }
  };

  // Upload handlers
  const stageSelectedFiles = (fileList: FileList | File[]) => {
    const arr = Array.from(fileList).map((file) => {
      const rel =
        (file as File & { webkitRelativePath?: string }).webkitRelativePath ||
        file.name;
      return { file, relativePath: rel };
    });
    setStagedUploadFiles(arr);
    setUploadError(null);
  };

  const handleExecuteUpload = async () => {
    if (stagedUploadFiles.length === 0) return;
    setUploadingPkg(true);
    setUploadError(null);
    try {
      const hasRelativePaths = stagedUploadFiles.some((item) =>
        item.relativePath.includes("/")
      );
      const res = await uploadRegistryPackage({
        files: stagedUploadFiles.map((s) => s.file),
        target_kind: uploadTargetKind,
        package_name: uploadPackageName.trim() || null,
        relative_paths: hasRelativePaths
          ? stagedUploadFiles.map((s) => s.relativePath)
          : null,
      });
      await onRefreshRegistry();
      setStagedUploadFiles([]);
      setUploadPackageName("");

      if (res.kind === "skill") {
        loadSkillIntoEditor(res.detail as SkillDetail);
      } else {
        loadPluginIntoEditor(res.detail as PluginDetail);
      }
      setEditorMessage({
        type: "success",
        text: `Pacote "${res.name}" importado como ${
          res.kind === "skill" ? "Skill" : "Plugin"
        } e aberto no editor.`,
      });
    } catch (err) {
      setUploadError(
        err instanceof Error
          ? err.message
          : "Erro ao importar pacote. Verifique a estrutura do ZIP ou arquivos."
      );
    } finally {
      setUploadingPkg(false);
    }
  };

  const totalActiveCount = useMemo(() => {
    const localActiveSkills = skills.filter((s) => s.enabled);
    const localActivePlugins = plugins.filter((p) => p.enabled);
    let count = localActiveSkills.length + localActivePlugins.length;
    if (orgRegistry && (orgRegistry.use_org_registry || orgRegistryLoading)) {
      const countedLocalNames = new Set([
        ...localActiveSkills.map((s) => s.name),
        ...localActivePlugins.map((p) => p.name),
      ]);
      count += orgRegistry.plugins.filter(
        (p) =>
          p.status === "installed" &&
          p.enabled &&
          !countedLocalNames.has(p.name)
      ).length;
      count += orgRegistry.skills.filter(
        (s) => !countedLocalNames.has(s.name)
      ).length;
    }
    return count;
  }, [skills, plugins, orgRegistry, orgRegistryLoading]);

  const orgItemsCount = useMemo(() => {
    if (!orgRegistry) return 0;
    return orgRegistry.plugins.length + orgRegistry.skills.length;
  }, [orgRegistry]);

  const filteredOrgSkills = useMemo(() => {
    const list = orgRegistry?.skills || [];
    const q = orgSkillSearch.trim().toLowerCase();
    if (!q) return list;
    return list.filter(
      (s) =>
        s.name.toLowerCase().includes(q) ||
        s.description.toLowerCase().includes(q) ||
        s.source.toLowerCase().includes(q)
    );
  }, [orgRegistry?.skills, orgSkillSearch]);

  const filteredGitHubItems = useMemo(() => {
    const items = githubInspectResult?.items || [];
    const q = githubSearch.trim().toLowerCase();
    return items.filter((item) => {
      if (githubKindFilter !== "all" && item.kind !== githubKindFilter) {
        return false;
      }
      if (!q) return true;
      return (
        item.name.toLowerCase().includes(q) ||
        item.description.toLowerCase().includes(q) ||
        item.path.toLowerCase().includes(q)
      );
    });
  }, [githubInspectResult, githubSearch, githubKindFilter]);

  const getOrgPluginStatusBadge = (plugin: OrgPluginOut) => {
    if (plugin.status === "installed") {
      const pref = (plugin.installation_preference || "").toLowerCase();
      const isDefault =
        pref.includes("default") ||
        pref.includes("padr") ||
        pref === "mandatory" ||
        pref === "required" ||
        pref === "auto" ||
        plugin.scope.toLowerCase() === "managed";
      if (!plugin.enabled) {
        return {
          label: "Instalado (desativado)",
          className:
            "bg-[var(--bg-elevated)] text-[var(--text-secondary)] border border-[var(--border-subtle)]",
        };
      }
      return {
        label: isDefault ? "Instalado por padrão" : "Instalado",
        className: "bg-[var(--success-soft)] text-[var(--success)]",
      };
    }
    if (plugin.status === "available") {
      return {
        label: "Disponível para instalar",
        className: "bg-[var(--accent-soft)] text-[var(--accent)]",
      };
    }
    return {
      label: "Sobreposto",
      className: "bg-[var(--warning-soft)] text-[var(--warning)]",
    };
  };

  const formatOrgSkillSource = (source: string) => {
    const s = source.trim().toLowerCase();
    if (!s) return "Organização";
    if (s.includes("plugin") || s.includes("org")) return "Org / Plugin";
    if (s.includes("anthropic") || s.includes("builtin")) return "Anthropic";
    if (s.includes("user") || s.includes("personal") || s.includes("local"))
      return "Usuário";
    return source;
  };

  // Handlers Organização
  const handleToggleUseOrgRegistry = async () => {
    const current = orgRegistry?.use_org_registry ?? false;
    setOrgToggling(true);
    setOrgBanner(null);
    try {
      const updated = await updateOrgRegistrySettings(!current);
      onOrgRegistryChange(updated);
      setOrgBanner({
        type: "success",
        text: updated.use_org_registry
          ? "Skills e plugins sincronizados da organização ativados nas conversas."
          : "Skills e plugins da organização desativados nas conversas.",
      });
    } catch (err) {
      setOrgBanner({
        type: "error",
        text:
          err instanceof Error
            ? err.message
            : "Não foi possível alterar a configuração da organização.",
      });
    } finally {
      setOrgToggling(false);
    }
  };

  const handleAddOrgMarketplace = async (cliName: string, label: string) => {
    const key = `mp:${cliName}`;
    setOrgBusyKey(key);
    setOrgBanner(null);
    try {
      const res = await addOrgMarketplace(cliName);
      await onRefreshOrgRegistry(true);
      setOrgBanner({
        type: res.ok ? "success" : "error",
        text:
          res.message ||
          (res.ok
            ? `Biblioteca "${label}" conectada com sucesso.`
            : `Não foi possível conectar "${label}".`),
      });
    } catch (err) {
      setOrgBanner({
        type: "error",
        text:
          err instanceof Error
            ? err.message
            : `Erro ao conectar biblioteca "${label}".`,
      });
    } finally {
      setOrgBusyKey(null);
    }
  };

  const handleInstallOrgPlugin = async (plugin: OrgPluginOut) => {
    const pluginSpec = plugin.id.includes("@")
      ? plugin.id
      : plugin.marketplace_name
      ? `${plugin.name}@${plugin.marketplace_name}`
      : plugin.id || plugin.name;
    const key = `install:${plugin.id}`;
    setOrgBusyKey(key);
    setOrgBanner(null);
    try {
      const res = await installOrgPlugin(pluginSpec);
      await onRefreshOrgRegistry(true);
      setOrgBanner({
        type: res.ok ? "success" : "error",
        text:
          res.message ||
          (res.ok
            ? `Plugin "${plugin.name}" instalado da organização.`
            : `Falha ao instalar "${plugin.name}".`),
      });
    } catch (err) {
      setOrgBanner({
        type: "error",
        text:
          err instanceof Error
            ? err.message
            : `Erro ao instalar plugin "${plugin.name}".`,
      });
    } finally {
      setOrgBusyKey(null);
    }
  };

  const handleCloneOrgItem = async (kind: PackageKind, name: string) => {
    const key = `clone:${kind}:${name}`;
    setOrgBusyKey(key);
    setOrgBanner(null);
    try {
      const res = await importOrgRegistryItem(kind, name);
      await onRefreshRegistry();
      setOrgBanner({
        type: "success",
        text: `${
          res.kind === "skill" ? "Skill" : "Plugin"
        } "${res.name}" clonado para o Studio local com sucesso.`,
        importedItem: { kind: res.kind, detail: res.detail },
      });
    } catch (err) {
      setOrgBanner({
        type: "error",
        text:
          err instanceof Error
            ? err.message
            : `Erro ao clonar "${name}" para o Studio.`,
      });
    } finally {
      setOrgBusyKey(null);
    }
  };

  // Handlers GitHub
  const handleInspectGitHub = async (overrideUrl?: string) => {
    const targetUrl = (overrideUrl ?? githubUrl).trim();
    if (!targetUrl) {
      setGithubError("Informe a URL de um repositório, subpasta ou SKILL.md do GitHub.");
      return;
    }
    setGithubInspecting(true);
    setGithubError(null);
    setGithubInstallResult(null);
    try {
      const res = await inspectGitHubRegistry({
        url: targetUrl,
        branch: githubBranch.trim() || null,
        token: githubToken.trim() || null,
      });
      setGithubInspectResult(res);
      setGithubSelectedPaths(res.items.map((item) => item.path));
      setGithubSearch("");
      setGithubKindFilter("all");
    } catch (err) {
      setGithubInspectResult(null);
      setGithubSelectedPaths([]);
      setGithubError(
        err instanceof Error
          ? err.message
          : "Não foi possível explorar o repositório do GitHub."
      );
    } finally {
      setGithubInspecting(false);
    }
  };

  const toggleGitHubItemSelection = (path: string) => {
    setGithubSelectedPaths((prev) =>
      prev.includes(path) ? prev.filter((p) => p !== path) : [...prev, path]
    );
  };

  const handleInstallGitHubSelected = async () => {
    if (!githubInspectResult || githubSelectedPaths.length === 0) return;
    setGithubInstalling(true);
    setGithubError(null);
    setGithubInstallResult(null);
    try {
      const res = await installFromGitHubRegistry({
        url: githubUrl.trim() || githubInspectResult.repo_url,
        branch: githubBranch.trim() || githubInspectResult.branch || null,
        token: githubToken.trim() || null,
        selected_paths: githubSelectedPaths,
        enabled: true,
      });
      setGithubInstallResult(res);
      await onRefreshRegistry();
    } catch (err) {
      setGithubError(
        err instanceof Error
          ? err.message
          : "Erro ao instalar os itens selecionados do GitHub."
      );
    } finally {
      setGithubInstalling(false);
    }
  };

  return (
    <div className="flex-1 min-h-0 flex flex-col bg-[var(--bg-app)]">
      {/* Studio Topbar */}
      <div className="border-b border-[var(--border-subtle)] bg-[var(--bg-app)] px-5 py-4">
        <div className="max-w-6xl mx-auto flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
          <div>
            <div className="flex items-center gap-2">
              <Blocks className="w-5 h-5 text-[var(--accent)]" />
              <h1 className="font-[family-name:var(--font-display)] text-lg font-semibold text-[var(--text-primary)]">
                Studio de Skills & Plugins
              </h1>
              <span className="rounded-full bg-[var(--accent-soft)] text-[var(--accent)] px-2.5 py-0.5 text-xs font-semibold">
                {totalActiveCount} ativos
              </span>
            </div>
            <p className="text-xs text-[var(--text-secondary)] mt-0.5">
              Crie, valide no padrão internacional, sincronize da organização ou
              instale pacotes direto do GitHub.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => setActiveTab("github")}
              className="inline-flex items-center gap-1.5 rounded-full border border-[var(--accent)]/40 bg-[var(--accent-soft)] hover:bg-[var(--accent)]/20 px-3.5 py-1.5 text-xs font-semibold text-[var(--accent)] transition-colors"
            >
              <FolderGit2 className="w-3.5 h-3.5" />
              + Instalar do GitHub
            </button>
            <button
              type="button"
              onClick={() => {
                resetNewPackage("skill");
                setActiveTab("editor");
              }}
              className="inline-flex items-center gap-1.5 rounded-full border border-[var(--border-subtle)] bg-[var(--bg-surface)] hover:bg-[var(--bg-hover)] px-3.5 py-1.5 text-xs font-medium text-[var(--text-primary)] transition-colors"
            >
              <Plus className="w-3.5 h-3.5" />
              Criar
            </button>
            <button
              type="button"
              onClick={() => setActiveTab("upload")}
              className="inline-flex items-center gap-1.5 rounded-full border border-[var(--border-subtle)] bg-[var(--bg-surface)] hover:bg-[var(--bg-hover)] px-3.5 py-1.5 text-xs font-medium text-[var(--text-primary)] transition-colors"
            >
              <Upload className="w-3.5 h-3.5" />
              Upload
            </button>
            <button
              type="button"
              onClick={() => void handleRefreshAll()}
              disabled={refreshingAll}
              aria-busy={refreshingAll}
              className="inline-flex items-center gap-1.5 rounded-full border border-[var(--border-subtle)] bg-[var(--bg-surface)] hover:bg-[var(--bg-hover)] px-3.5 py-1.5 text-xs font-medium text-[var(--text-primary)] transition-colors disabled:opacity-60"
            >
              <RefreshCw
                className={`w-3.5 h-3.5 ${refreshingAll ? "animate-spin" : ""}`}
              />
              Recarregar
            </button>
          </div>
        </div>

        {/* 5 Abas Integradas */}
        <div className="max-w-6xl mx-auto mt-4 flex items-center gap-2 overflow-x-auto">
          <button
            type="button"
            onClick={() => setActiveTab("catalog")}
            className={`rounded-full px-4 py-1.5 text-xs font-medium transition-colors whitespace-nowrap ${
              activeTab === "catalog"
                ? "bg-[var(--bg-active-nav)] text-[var(--text-primary)]"
                : "text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
            }`}
          >
            Locais / Studio ({skills.length + plugins.length})
          </button>
          <button
            type="button"
            onClick={() => setActiveTab("organization")}
            className={`inline-flex items-center gap-1.5 rounded-full px-4 py-1.5 text-xs font-medium transition-colors whitespace-nowrap ${
              activeTab === "organization"
                ? "bg-[var(--bg-active-nav)] text-[var(--text-primary)]"
                : "text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
            }`}
          >
            <Building2 className="w-3.5 h-3.5" />
            Organização
            <span className="rounded-full bg-[var(--bg-surface)] border border-[var(--border-subtle)] px-1.5 py-0.2 text-[10px] font-semibold text-[var(--text-secondary)]">
              {orgItemsCount}
            </span>
          </button>
          <button
            type="button"
            onClick={() => setActiveTab("github")}
            className={`inline-flex items-center gap-1.5 rounded-full px-4 py-1.5 text-xs font-medium transition-colors whitespace-nowrap ${
              activeTab === "github"
                ? "bg-[var(--bg-active-nav)] text-[var(--text-primary)]"
                : "text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
            }`}
          >
            <FolderGit2 className="w-3.5 h-3.5" />
            Instalar do GitHub
          </button>
          <button
            type="button"
            onClick={() => setActiveTab("editor")}
            className={`rounded-full px-4 py-1.5 text-xs font-medium transition-colors whitespace-nowrap ${
              activeTab === "editor"
                ? "bg-[var(--bg-active-nav)] text-[var(--text-primary)]"
                : "text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
            }`}
          >
            Criar / Editar
          </button>
          <button
            type="button"
            onClick={() => setActiveTab("upload")}
            className={`rounded-full px-4 py-1.5 text-xs font-medium transition-colors whitespace-nowrap ${
              activeTab === "upload"
                ? "bg-[var(--bg-active-nav)] text-[var(--text-primary)]"
                : "text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
            }`}
          >
            Upload ZIP / Arquivos
          </button>
        </div>
      </div>

      {/* Conteúdo das Abas */}
      <div className="flex-1 min-h-0 overflow-y-auto px-5 py-5">
        <div className="max-w-6xl mx-auto h-full">
          {/* ABA 1: CATÁLOGO INSTALADO */}
          {activeTab === "catalog" && (
            <div className="space-y-5">
              {/* Filtros */}
              <div className="flex flex-col sm:flex-row gap-3 items-stretch sm:items-center justify-between">
                <div className="relative flex-1 max-w-md">
                  <Search className="w-4 h-4 text-[var(--text-secondary)] absolute left-3.5 top-1/2 -translate-y-1/2" />
                  <input
                    type="text"
                    value={searchQuery}
                    onChange={(e) => setSearchQuery(e.target.value)}
                    placeholder="Buscar skills ou plugins por nome ou descrição..."
                    className="w-full rounded-full bg-[var(--bg-surface)] border border-[var(--border-subtle)] pl-10 pr-4 py-2 text-xs text-[var(--text-primary)] placeholder:text-[var(--text-secondary)]/70 focus:outline-none focus:border-[var(--accent)]"
                  />
                </div>

                <div className="flex items-center gap-1.5">
                  {(
                    [
                      { id: "all", label: "Todos" },
                      { id: "skill", label: `Skills (${skills.length})` },
                      { id: "plugin", label: `Plugins (${plugins.length})` },
                    ] as const
                  ).map((item) => (
                    <button
                      key={item.id}
                      type="button"
                      onClick={() => setKindFilter(item.id)}
                      className={`rounded-full px-3.5 py-1.5 text-xs font-medium border transition-colors ${
                        kindFilter === item.id
                          ? "bg-[var(--accent-soft)] border-[var(--accent)]/40 text-[var(--accent)]"
                          : "bg-[var(--bg-surface)] border-[var(--border-subtle)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                      }`}
                    >
                      {item.label}
                    </button>
                  ))}
                </div>
              </div>

              {catalogError && (
                <div className="rounded-2xl bg-[var(--danger-soft)] text-[var(--danger)] px-4 py-3 text-xs font-medium">
                  {catalogError}
                </div>
              )}

              {filteredSkills.length === 0 && filteredPlugins.length === 0 ? (
                <div className="rounded-3xl border border-dashed border-[var(--border-subtle)] bg-[var(--bg-surface)] p-10 text-center">
                  <Blocks className="w-10 h-10 mx-auto text-[var(--text-secondary)]/50 mb-3" />
                  <p className="text-sm font-semibold text-[var(--text-primary)]">
                    Nenhum item encontrado no catálogo
                  </p>
                  <p className="text-xs text-[var(--text-secondary)] mt-1">
                    Crie uma nova Skill/Plugin na aba Montar / Editor ou faça
                    upload de um pacote pronto.
                  </p>
                  <div className="mt-4 flex items-center justify-center gap-2">
                    <button
                      type="button"
                      onClick={() => {
                        resetNewPackage("skill");
                        setActiveTab("editor");
                      }}
                      className="rounded-full bg-[var(--accent)] text-white dark:text-[var(--brand-navy)] px-4 py-2 text-xs font-medium"
                    >
                      Criar Skill
                    </button>
                    <button
                      type="button"
                      onClick={() => setActiveTab("upload")}
                      className="rounded-full border border-[var(--border-subtle)] bg-[var(--bg-elevated)] px-4 py-2 text-xs font-medium text-[var(--text-primary)]"
                    >
                      Subir Pacote
                    </button>
                  </div>
                </div>
              ) : (
                <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
                  {/* Cards de Skills */}
                  {filteredSkills.map((skill) => {
                    const isBusy = busyKey?.startsWith(`skill:${skill.name}:`);
                    return (
                      <div
                        key={`skill-${skill.name}`}
                        className="rounded-2xl bg-[var(--bg-surface)] border border-[var(--border-subtle)] p-4 flex flex-col justify-between gap-4"
                      >
                        <div className="space-y-2.5">
                          <div className="flex items-start justify-between gap-3">
                            <div className="min-w-0">
                              <div className="flex items-center gap-2 flex-wrap">
                                <span className="inline-flex items-center gap-1 rounded-full bg-[var(--accent-soft)] text-[var(--accent)] px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wide">
                                  <Sparkles className="w-3 h-3" />
                                  Skill
                                </span>
                                <h3 className="font-mono text-sm font-semibold text-[var(--text-primary)] truncate">
                                  {skill.name}
                                </h3>
                              </div>
                            </div>

                            {/* Switch Ativo/Inativo */}
                            <button
                              type="button"
                              role="switch"
                              aria-checked={skill.enabled}
                              disabled={Boolean(isBusy)}
                              onClick={() =>
                                handleToggle("skill", skill.name, !skill.enabled)
                              }
                              className={`relative inline-flex h-6 w-11 shrink-0 items-center rounded-full transition-colors ${
                                skill.enabled
                                  ? "bg-[var(--accent)]"
                                  : "bg-[var(--border-subtle)]"
                              }`}
                              title={
                                skill.enabled ? "Desativar skill" : "Ativar skill"
                              }
                            >
                              <span
                                className={`inline-block h-4 w-4 transform rounded-full bg-white transition-transform ${
                                  skill.enabled
                                    ? "translate-x-6"
                                    : "translate-x-1"
                                }`}
                              />
                            </button>
                          </div>

                          <p className="text-xs text-[var(--text-secondary)] leading-relaxed line-clamp-2">
                            {skill.description}
                          </p>

                          <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
                            {skill.valid ? (
                              <span className="inline-flex items-center gap-1 rounded-full bg-[var(--success-soft)] text-[var(--success)] px-2.5 py-0.5 font-medium">
                                <CheckCircle2 className="w-3 h-3" />
                                Padrão internacional válido
                              </span>
                            ) : (
                              <span
                                className="inline-flex items-center gap-1 rounded-full bg-[var(--warning-soft)] text-[var(--warning)] px-2.5 py-0.5 font-medium"
                                title={skill.validation_errors?.join("; ")}
                              >
                                <AlertTriangle className="w-3 h-3" />
                                Atenção ({skill.validation_errors?.length || 1})
                              </span>
                            )}

                            <span className="inline-flex items-center gap-1 rounded-full bg-[var(--bg-elevated)] border border-[var(--border-subtle)] px-2.5 py-0.5 text-[var(--text-secondary)]">
                              <Terminal className="w-3 h-3" />
                              {skill.scripts_count}{" "}
                              {skill.scripts_count === 1 ? "script" : "scripts"}
                            </span>

                            <span className="rounded-full bg-[var(--bg-elevated)] border border-[var(--border-subtle)] px-2.5 py-0.5 text-[var(--text-secondary)]">
                              {skill.files.length} arquivos
                            </span>
                          </div>
                        </div>

                        <div className="flex flex-wrap items-center justify-between gap-2 pt-3 border-t border-[var(--border-subtle)]">
                          <div className="flex items-center gap-1.5">
                            <button
                              type="button"
                              disabled={Boolean(isBusy)}
                              onClick={() => handleEdit("skill", skill.name)}
                              className="inline-flex items-center gap-1 rounded-full bg-[var(--bg-elevated)] hover:bg-[var(--bg-hover)] border border-[var(--border-subtle)] px-3 py-1 text-xs font-medium text-[var(--text-primary)]"
                            >
                              <Pencil className="w-3 h-3" />
                              Editar
                            </button>
                            <button
                              type="button"
                              disabled={Boolean(isBusy)}
                              onClick={() => handleValidate("skill", skill.name)}
                              className="inline-flex items-center gap-1 rounded-full bg-[var(--bg-elevated)] hover:bg-[var(--bg-hover)] border border-[var(--border-subtle)] px-3 py-1 text-xs font-medium text-[var(--text-primary)]"
                            >
                              {busyKey === `skill:${skill.name}:validate` ? (
                                <Loader2 className="w-3 h-3 animate-spin" />
                              ) : (
                                <ShieldCheck className="w-3 h-3 text-[var(--accent)]" />
                              )}
                              Validar
                            </button>
                          </div>

                          <div className="flex items-center gap-1">
                            <a
                              href={getSkillExportUrl(skill.name)}
                              download={`${skill.name}.zip`}
                              className="inline-flex items-center gap-1 rounded-full bg-[var(--bg-elevated)] hover:bg-[var(--bg-hover)] border border-[var(--border-subtle)] px-3 py-1 text-xs font-medium text-[var(--text-primary)]"
                            >
                              <Download className="w-3 h-3" />
                              .zip
                            </a>
                            <button
                              type="button"
                              disabled={Boolean(isBusy)}
                              onClick={() => handleDelete("skill", skill.name)}
                              className="p-1.5 rounded-full text-[var(--text-secondary)] hover:bg-[var(--danger-soft)] hover:text-[var(--danger)]"
                              title="Excluir skill"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </button>
                          </div>
                        </div>
                      </div>
                    );
                  })}

                  {/* Cards de Plugins */}
                  {filteredPlugins.map((plugin) => {
                    const isBusy = busyKey?.startsWith(
                      `plugin:${plugin.name}:`
                    );
                    return (
                      <div
                        key={`plugin-${plugin.name}`}
                        className="rounded-2xl bg-[var(--bg-surface)] border border-[var(--border-subtle)] p-4 flex flex-col justify-between gap-4"
                      >
                        <div className="space-y-2.5">
                          <div className="flex items-start justify-between gap-3">
                            <div className="min-w-0">
                              <div className="flex items-center gap-2 flex-wrap">
                                <span className="inline-flex items-center gap-1 rounded-full bg-[var(--accent-soft)] text-[var(--accent)] px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wide">
                                  <Blocks className="w-3 h-3" />
                                  Plugin
                                </span>
                                <h3 className="font-mono text-sm font-semibold text-[var(--text-primary)] truncate">
                                  {plugin.name}
                                </h3>
                                <span className="text-[11px] font-mono text-[var(--text-secondary)]">
                                  v{plugin.version}
                                </span>
                              </div>
                            </div>

                            <button
                              type="button"
                              role="switch"
                              aria-checked={plugin.enabled}
                              disabled={Boolean(isBusy)}
                              onClick={() =>
                                handleToggle(
                                  "plugin",
                                  plugin.name,
                                  !plugin.enabled
                                )
                              }
                              className={`relative inline-flex h-6 w-11 shrink-0 items-center rounded-full transition-colors ${
                                plugin.enabled
                                  ? "bg-[var(--accent)]"
                                  : "bg-[var(--border-subtle)]"
                              }`}
                              title={
                                plugin.enabled
                                  ? "Desativar plugin"
                                  : "Ativar plugin"
                              }
                            >
                              <span
                                className={`inline-block h-4 w-4 transform rounded-full bg-white transition-transform ${
                                  plugin.enabled
                                    ? "translate-x-6"
                                    : "translate-x-1"
                                }`}
                              />
                            </button>
                          </div>

                          <p className="text-xs text-[var(--text-secondary)] leading-relaxed line-clamp-2">
                            {plugin.description}
                          </p>

                          <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
                            {plugin.valid ? (
                              <span className="inline-flex items-center gap-1 rounded-full bg-[var(--success-soft)] text-[var(--success)] px-2.5 py-0.5 font-medium">
                                <CheckCircle2 className="w-3 h-3" />
                                Padrão internacional válido
                              </span>
                            ) : (
                              <span
                                className="inline-flex items-center gap-1 rounded-full bg-[var(--warning-soft)] text-[var(--warning)] px-2.5 py-0.5 font-medium"
                                title={plugin.validation_errors?.join("; ")}
                              >
                                <AlertTriangle className="w-3 h-3" />
                                Atenção ({plugin.validation_errors?.length || 1})
                              </span>
                            )}

                            <span className="rounded-full bg-[var(--bg-elevated)] border border-[var(--border-subtle)] px-2.5 py-0.5 text-[var(--text-secondary)]">
                              {plugin.skills_included.length} skills •{" "}
                              {plugin.commands_included.length} comandos
                            </span>

                            {plugin.has_scripts && (
                              <span className="inline-flex items-center gap-1 rounded-full bg-[var(--bg-elevated)] border border-[var(--border-subtle)] px-2.5 py-0.5 text-[var(--text-secondary)]">
                                <Terminal className="w-3 h-3" />
                                Com scripts
                              </span>
                            )}
                          </div>
                        </div>

                        <div className="flex flex-wrap items-center justify-between gap-2 pt-3 border-t border-[var(--border-subtle)]">
                          <div className="flex items-center gap-1.5">
                            <button
                              type="button"
                              disabled={Boolean(isBusy)}
                              onClick={() => handleEdit("plugin", plugin.name)}
                              className="inline-flex items-center gap-1 rounded-full bg-[var(--bg-elevated)] hover:bg-[var(--bg-hover)] border border-[var(--border-subtle)] px-3 py-1 text-xs font-medium text-[var(--text-primary)]"
                            >
                              <Pencil className="w-3 h-3" />
                              Editar
                            </button>
                            <button
                              type="button"
                              disabled={Boolean(isBusy)}
                              onClick={() =>
                                handleValidate("plugin", plugin.name)
                              }
                              className="inline-flex items-center gap-1 rounded-full bg-[var(--bg-elevated)] hover:bg-[var(--bg-hover)] border border-[var(--border-subtle)] px-3 py-1 text-xs font-medium text-[var(--text-primary)]"
                            >
                              {busyKey === `plugin:${plugin.name}:validate` ? (
                                <Loader2 className="w-3 h-3 animate-spin" />
                              ) : (
                                <ShieldCheck className="w-3 h-3 text-[var(--accent)]" />
                              )}
                              Validar
                            </button>
                          </div>

                          <div className="flex items-center gap-1">
                            <a
                              href={getPluginExportUrl(plugin.name)}
                              download={`${plugin.name}.zip`}
                              className="inline-flex items-center gap-1 rounded-full bg-[var(--bg-elevated)] hover:bg-[var(--bg-hover)] border border-[var(--border-subtle)] px-3 py-1 text-xs font-medium text-[var(--text-primary)]"
                            >
                              <Download className="w-3 h-3" />
                              .zip
                            </a>
                            <button
                              type="button"
                              disabled={Boolean(isBusy)}
                              onClick={() =>
                                handleDelete("plugin", plugin.name)
                              }
                              className="p-1.5 rounded-full text-[var(--text-secondary)] hover:bg-[var(--danger-soft)] hover:text-[var(--danger)]"
                              title="Excluir plugin"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </button>
                          </div>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          )}

          {/* ABA: ORGANIZAÇÃO */}
          {activeTab === "organization" && (
            <div className="space-y-6">
              {/* Card de Controle no Topo */}
              <div className="rounded-2xl bg-[var(--bg-surface)] border border-[var(--border-subtle)] p-5 flex flex-col lg:flex-row lg:items-center lg:justify-between gap-4">
                <div className="space-y-1.5 max-w-2xl">
                  <div className="flex flex-wrap items-center gap-2">
                    <Building2 className="w-4 h-4 text-[var(--accent)]" />
                    <h2 className="font-[family-name:var(--font-display)] text-base font-semibold text-[var(--text-primary)]">
                      Skills e Plugins da Organização
                    </h2>
                    <span className="rounded-full bg-[var(--bg-elevated)] border border-[var(--border-subtle)] px-2.5 py-0.5 text-[11px] font-medium text-[var(--text-secondary)]">
                      {orgRegistry?.org_name || "Sua organização"}
                    </span>
                  </div>
                  <p className="text-xs text-[var(--text-secondary)] leading-relaxed">
                    Quando ativado, o agente enxerga e usa automaticamente todos
                    os plugins e skills sincronizados da organização nas
                    conversas, sem precisar importar manualmente um por um.
                  </p>
                </div>

                <div className="flex flex-wrap items-center gap-3 shrink-0">
                  <div className="flex items-center gap-2.5 rounded-full bg-[var(--bg-elevated)] border border-[var(--border-subtle)] px-3.5 py-1.5">
                    <span className="text-xs font-medium text-[var(--text-primary)]">
                      Usar nas conversas
                    </span>
                    <button
                      type="button"
                      role="switch"
                      aria-checked={Boolean(orgRegistry?.use_org_registry)}
                      disabled={orgToggling || orgRegistryLoading || !orgRegistry}
                      onClick={handleToggleUseOrgRegistry}
                      className={`relative inline-flex h-6 w-11 shrink-0 items-center rounded-full transition-colors disabled:opacity-60 ${
                        orgRegistry?.use_org_registry
                          ? "bg-[var(--accent)]"
                          : "bg-[var(--border-subtle)]"
                      }`}
                      title={
                        orgRegistry?.use_org_registry
                          ? "Desativar skills e plugins da organização nas conversas"
                          : "Ativar skills e plugins da organização nas conversas"
                      }
                    >
                      <span
                        className={`inline-block h-4 w-4 transform rounded-full bg-white transition-transform ${
                          orgRegistry?.use_org_registry
                            ? "translate-x-6"
                            : "translate-x-1"
                        }`}
                      />
                    </button>
                  </div>

                  <button
                    type="button"
                    disabled={orgRegistryLoading}
                    onClick={() => void onRefreshOrgRegistry(true)}
                    className="inline-flex items-center gap-1.5 rounded-full border border-[var(--border-subtle)] bg-[var(--bg-elevated)] hover:bg-[var(--bg-hover)] px-4 py-2 text-xs font-medium text-[var(--text-primary)] transition-colors disabled:opacity-60"
                  >
                    <RefreshCw
                      className={`w-3.5 h-3.5 ${
                        orgRegistryLoading ? "animate-spin" : ""
                      }`}
                    />
                    Atualizar da Organização
                  </button>
                </div>
              </div>

              {/* O que a atualização automática dos plugins da org fez */}
              {orgRegistry?.sync_notes && orgRegistry.sync_notes.length > 0 && (
                <div className="rounded-2xl px-4 py-3 text-xs font-medium bg-[var(--success-soft)] text-[var(--success)] space-y-0.5">
                  {orgRegistry.sync_notes.map((note) => (
                    <p key={note}>{note}</p>
                  ))}
                </div>
              )}

              {/* Banner de Feedback */}
              {orgBanner && (
                <div
                  className={`rounded-2xl px-4 py-3 text-xs font-medium flex flex-wrap items-center justify-between gap-3 ${
                    orgBanner.type === "success"
                      ? "bg-[var(--success-soft)] text-[var(--success)]"
                      : "bg-[var(--danger-soft)] text-[var(--danger)]"
                  }`}
                >
                  <span>{orgBanner.text}</span>
                  <div className="flex items-center gap-2">
                    {orgBanner.importedItem && (
                      <button
                        type="button"
                        onClick={() => {
                          const item = orgBanner.importedItem;
                          if (!item) return;
                          if (item.kind === "skill") {
                            loadSkillIntoEditor(item.detail as SkillDetail);
                          } else {
                            loadPluginIntoEditor(item.detail as PluginDetail);
                          }
                        }}
                        className="rounded-full bg-[var(--bg-surface)] border border-[var(--border-subtle)] px-3 py-1 text-[11px] font-semibold text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                      >
                        Abrir no Editor
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => setOrgBanner(null)}
                      className="p-1 rounded-full hover:bg-black/10 dark:hover:bg-white/10"
                      aria-label="Fechar aviso"
                    >
                      <X className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>
              )}

              {orgRegistryLoading && !orgRegistry ? (
                <div className="rounded-2xl bg-[var(--bg-surface)] border border-[var(--border-subtle)] p-10 text-center">
                  <Loader2 className="w-7 h-7 mx-auto text-[var(--accent)] animate-spin mb-2" />
                  <p className="text-xs text-[var(--text-secondary)]">
                    Sincronizando plugins, bibliotecas e skills da organização...
                  </p>
                </div>
              ) : (
                <>
                  {/* Seção 1: Plugins da Organização */}
                  <section className="space-y-3">
                    <div className="flex items-center justify-between gap-2">
                      <div>
                        <h3 className="text-sm font-semibold text-[var(--text-primary)]">
                          Plugins da Organização (
                          {orgRegistry?.plugins.length ?? 0})
                        </h3>
                        <p className="text-[11px] text-[var(--text-secondary)]">
                          Plugins provisionados para a equipe, instalados por
                          padrão ou disponíveis nas bibliotecas conectadas.
                        </p>
                      </div>
                    </div>

                    {!orgRegistry || orgRegistry.plugins.length === 0 ? (
                      <div className="rounded-2xl border border-dashed border-[var(--border-subtle)] bg-[var(--bg-surface)] p-6 text-center text-xs text-[var(--text-secondary)]">
                        Nenhum plugin da organização encontrado. Clique em{" "}
                        <strong>Atualizar da Organização</strong> ou conecte uma
                        biblioteca abaixo.
                      </div>
                    ) : (
                      <div className="rounded-2xl bg-[var(--bg-surface)] border border-[var(--border-subtle)] overflow-hidden">
                        {/* Cabeçalho tipo tabela no desktop */}
                        <div className="hidden lg:grid lg:grid-cols-12 gap-3 px-4 py-2.5 border-b border-[var(--border-subtle)] bg-[var(--bg-elevated)] text-[11px] font-semibold uppercase tracking-wider text-[var(--text-secondary)]">
                          <div className="col-span-4">Nome</div>
                          <div className="col-span-2">Origem</div>
                          <div className="col-span-1">Versão</div>
                          <div className="col-span-2">Skills incluídas</div>
                          <div className="col-span-1">Status</div>
                          <div className="col-span-2 text-right">Ação</div>
                        </div>

                        <div className="divide-y divide-[var(--border-subtle)]">
                          {orgRegistry.plugins.map((plugin) => {
                            const statusBadge = getOrgPluginStatusBadge(plugin);
                            const isInstalling =
                              orgBusyKey === `install:${plugin.id}`;
                            const isCloning =
                              orgBusyKey === `clone:plugin:${plugin.name}`;
                            return (
                              <div
                                key={plugin.id}
                                className="grid grid-cols-1 lg:grid-cols-12 gap-3 px-4 py-3.5 items-start lg:items-center"
                              >
                                <div className="lg:col-span-4 min-w-0 space-y-1">
                                  <div className="flex items-center gap-2 flex-wrap">
                                    <Blocks className="w-3.5 h-3.5 text-[var(--accent)] shrink-0" />
                                    <span className="font-mono text-xs font-semibold text-[var(--text-primary)] truncate">
                                      {plugin.name}
                                    </span>
                                  </div>
                                  {plugin.description && (
                                    <p className="text-[11px] text-[var(--text-secondary)] line-clamp-2">
                                      {plugin.description}
                                    </p>
                                  )}
                                </div>

                                <div className="lg:col-span-2 text-xs text-[var(--text-secondary)]">
                                  <span className="lg:hidden font-semibold text-[var(--text-primary)] mr-1">
                                    Origem:
                                  </span>
                                  <span>
                                    {plugin.origin ||
                                      plugin.marketplace_name ||
                                      plugin.scope}
                                  </span>
                                </div>

                                <div className="lg:col-span-1 font-mono text-[11px] text-[var(--text-secondary)]">
                                  <span className="lg:hidden font-sans font-semibold text-[var(--text-primary)] mr-1">
                                    Versão:
                                  </span>
                                  {plugin.status === "shadowed" &&
                                  plugin.active_version ? (
                                    <span className="inline-flex flex-col leading-tight">
                                      <span title="Versão que está carregada nas conversas">
                                        ativa v{plugin.active_version}
                                      </span>
                                      <span
                                        className="text-[10px] opacity-70"
                                        title="Versão publicada pela organização"
                                      >
                                        org v{plugin.version || "—"}
                                      </span>
                                    </span>
                                  ) : (
                                    <>v{plugin.version || "1.0.0"}</>
                                  )}
                                </div>

                                <div className="lg:col-span-2 flex flex-wrap gap-1">
                                  {plugin.skills_included.length > 0 ? (
                                    plugin.skills_included.map((sk) => (
                                      <span
                                        key={sk}
                                        className="rounded-full bg-[var(--bg-elevated)] border border-[var(--border-subtle)] px-2 py-0.5 font-mono text-[10px] text-[var(--text-secondary)]"
                                      >
                                        {sk}
                                      </span>
                                    ))
                                  ) : (
                                    <span className="text-[11px] text-[var(--text-secondary)]">
                                      —
                                    </span>
                                  )}
                                </div>

                                <div className="lg:col-span-1">
                                  <span
                                    className={`inline-flex items-center rounded-full px-2.5 py-0.5 text-[10px] font-semibold whitespace-nowrap ${statusBadge.className}`}
                                    title={
                                      plugin.status === "shadowed"
                                        ? `A versão da organização não está carregada: ${
                                            plugin.shadowed_by
                                              ? `"${plugin.shadowed_by}"${
                                                  plugin.active_version
                                                    ? ` (v${plugin.active_version})`
                                                    : ""
                                                }`
                                              : "outra cópia com o mesmo nome"
                                          } está na frente.`
                                        : undefined
                                    }
                                  >
                                    {statusBadge.label}
                                  </span>
                                </div>

                                <div className="lg:col-span-2 flex items-center lg:justify-end gap-2">
                                  {plugin.status === "available" && (
                                    <button
                                      type="button"
                                      disabled={Boolean(orgBusyKey)}
                                      onClick={() =>
                                        void handleInstallOrgPlugin(plugin)
                                      }
                                      className="inline-flex items-center gap-1.5 rounded-full bg-[var(--accent)] hover:bg-[var(--accent-hover)] text-white dark:text-[var(--brand-navy)] px-3 py-1.5 text-[11px] font-semibold transition-colors disabled:opacity-60"
                                    >
                                      {isInstalling ? (
                                        <Loader2 className="w-3 h-3 animate-spin" />
                                      ) : (
                                        <Download className="w-3 h-3" />
                                      )}
                                      Instalar da Org
                                    </button>
                                  )}

                                  {plugin.status === "installed" &&
                                    plugin.install_path && (
                                      <button
                                        type="button"
                                        disabled={Boolean(orgBusyKey)}
                                        onClick={() =>
                                          void handleCloneOrgItem(
                                            "plugin",
                                            plugin.name
                                          )
                                        }
                                        className="inline-flex items-center gap-1.5 rounded-full bg-[var(--bg-elevated)] hover:bg-[var(--bg-hover)] border border-[var(--border-subtle)] px-3 py-1.5 text-[11px] font-medium text-[var(--text-primary)] transition-colors disabled:opacity-60"
                                      >
                                        {isCloning ? (
                                          <Loader2 className="w-3 h-3 animate-spin" />
                                        ) : (
                                          <Copy className="w-3 h-3 text-[var(--accent)]" />
                                        )}
                                        Clonar p/ Studio
                                      </button>
                                    )}
                                </div>
                              </div>
                            );
                          })}
                        </div>
                      </div>
                    )}
                  </section>

                  {/* Seção 2: Marketplaces / Bibliotecas da Organização */}
                  <section className="space-y-3">
                    <div>
                      <h3 className="text-sm font-semibold text-[var(--text-primary)]">
                        Marketplaces / Bibliotecas da Organização
                      </h3>
                      <p className="text-[11px] text-[var(--text-secondary)]">
                        Conectar a <code>Organization library</code> libera
                        plugins opcionais e pacotes compartilhados da equipe.
                      </p>
                    </div>

                    {!orgRegistry || orgRegistry.marketplaces.length === 0 ? (
                      <div className="rounded-2xl border border-dashed border-[var(--border-subtle)] bg-[var(--bg-surface)] p-5 text-xs text-[var(--text-secondary)]">
                        Nenhuma biblioteca corporativa listada no momento.
                      </div>
                    ) : (
                      <div className="grid grid-cols-1 md:grid-cols-2 gap-3.5">
                        {orgRegistry.marketplaces.map((mp) => {
                          const mpKey = mp.cli_name || mp.name;
                          const isConnecting = orgBusyKey === `mp:${mpKey}`;
                          return (
                            <div
                              key={`${mp.name}-${mp.scope}`}
                              className="rounded-2xl bg-[var(--bg-surface)] border border-[var(--border-subtle)] p-4 flex items-center justify-between gap-3"
                            >
                              <div className="min-w-0 space-y-1">
                                <div className="flex items-center gap-2 flex-wrap">
                                  <Library className="w-4 h-4 text-[var(--accent)] shrink-0" />
                                  <span className="text-xs font-semibold text-[var(--text-primary)] truncate">
                                    {mp.name}
                                  </span>
                                  <span className="rounded-full bg-[var(--bg-elevated)] border border-[var(--border-subtle)] px-2 py-0.5 text-[10px] text-[var(--text-secondary)]">
                                    {mp.scope}
                                  </span>
                                </div>
                                {mp.add_command && !mp.configured && (
                                  <p className="font-mono text-[10px] text-[var(--text-secondary)] truncate">
                                    {mp.add_command}
                                  </p>
                                )}
                              </div>

                              {mp.configured ? (
                                <span className="inline-flex items-center gap-1 rounded-full bg-[var(--success-soft)] text-[var(--success)] px-3 py-1 text-[11px] font-semibold shrink-0">
                                  <CheckCircle2 className="w-3.5 h-3.5" />
                                  Conectada
                                </span>
                              ) : mp.cli_name ? (
                                <button
                                  type="button"
                                  disabled={Boolean(orgBusyKey)}
                                  onClick={() =>
                                    void handleAddOrgMarketplace(
                                      mp.cli_name as string,
                                      mp.name
                                    )
                                  }
                                  className="inline-flex items-center gap-1.5 rounded-full bg-[var(--accent)] hover:bg-[var(--accent-hover)] text-white dark:text-[var(--brand-navy)] px-3.5 py-1.5 text-[11px] font-semibold transition-colors shrink-0 disabled:opacity-60"
                                >
                                  {isConnecting ? (
                                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                                  ) : (
                                    <Plus className="w-3.5 h-3.5" />
                                  )}
                                  Conectar Biblioteca
                                </button>
                              ) : (
                                <span className="rounded-full bg-[var(--bg-elevated)] border border-[var(--border-subtle)] px-2.5 py-1 text-[11px] text-[var(--text-secondary)] shrink-0">
                                  Não configurada
                                </span>
                              )}
                            </div>
                          );
                        })}
                      </div>
                    )}
                  </section>

                  {/* Seção 3: Skills Sincronizadas */}
                  <section className="space-y-3">
                    <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2.5">
                      <div>
                        <h3 className="text-sm font-semibold text-[var(--text-primary)]">
                          Skills Sincronizadas ({orgRegistry?.skills.length ?? 0}
                          )
                        </h3>
                        <p className="text-[11px] text-[var(--text-secondary)]">
                          Skills vindas da organização, plugins ativos ou conta
                          conectada.
                        </p>
                      </div>

                      <div className="relative w-full sm:w-72">
                        <Search className="w-3.5 h-3.5 text-[var(--text-secondary)] absolute left-3 top-1/2 -translate-y-1/2" />
                        <input
                          type="text"
                          value={orgSkillSearch}
                          onChange={(e) => setOrgSkillSearch(e.target.value)}
                          placeholder="Filtrar skills da organização..."
                          className="w-full rounded-full bg-[var(--bg-surface)] border border-[var(--border-subtle)] pl-9 pr-3.5 py-1.5 text-xs text-[var(--text-primary)] placeholder:text-[var(--text-secondary)]/70 focus:outline-none focus:border-[var(--accent)]"
                        />
                      </div>
                    </div>

                    {filteredOrgSkills.length === 0 ? (
                      <div className="rounded-2xl border border-dashed border-[var(--border-subtle)] bg-[var(--bg-surface)] p-6 text-center text-xs text-[var(--text-secondary)]">
                        Nenhuma skill sincronizada corresponde à busca.
                      </div>
                    ) : (
                      <div className="grid grid-cols-1 lg:grid-cols-2 gap-3.5">
                        {filteredOrgSkills.map((skill) => {
                          const isCloning =
                            orgBusyKey === `clone:skill:${skill.name}`;
                          return (
                            <div
                              key={skill.id}
                              className="rounded-2xl bg-[var(--bg-surface)] border border-[var(--border-subtle)] p-4 flex flex-col justify-between gap-3"
                            >
                              <div className="space-y-2">
                                <div className="flex items-start justify-between gap-2">
                                  <div className="flex items-center gap-2 flex-wrap min-w-0">
                                    <span className="inline-flex items-center gap-1 rounded-full bg-[var(--accent-soft)] text-[var(--accent)] px-2 py-0.5 text-[10px] font-semibold">
                                      <Sparkles className="w-3 h-3" />
                                      {formatOrgSkillSource(skill.source)}
                                    </span>
                                    <h4 className="font-mono text-xs font-semibold text-[var(--text-primary)] truncate">
                                      {skill.name}
                                    </h4>
                                  </div>

                                  {skill.has_scripts && (
                                    <span className="inline-flex items-center gap-1 rounded-full bg-[var(--bg-elevated)] border border-[var(--border-subtle)] px-2 py-0.5 text-[10px] text-[var(--text-secondary)] shrink-0">
                                      <Terminal className="w-3 h-3" />
                                      Scripts
                                    </span>
                                  )}
                                </div>

                                <p className="text-xs text-[var(--text-secondary)] line-clamp-2">
                                  {skill.description || "Sem descrição."}
                                </p>
                              </div>

                              <div className="flex items-center justify-between gap-2 pt-2.5 border-t border-[var(--border-subtle)]">
                                <span className="text-[11px] text-[var(--text-secondary)] truncate">
                                  Origem: {skill.source}
                                </span>

                                {skill.install_path && (
                                  <button
                                    type="button"
                                    disabled={Boolean(orgBusyKey)}
                                    onClick={() =>
                                      void handleCloneOrgItem(
                                        "skill",
                                        skill.name
                                      )
                                    }
                                    className="inline-flex items-center gap-1.5 rounded-full bg-[var(--bg-elevated)] hover:bg-[var(--bg-hover)] border border-[var(--border-subtle)] px-3 py-1 text-[11px] font-medium text-[var(--text-primary)] transition-colors shrink-0 disabled:opacity-60"
                                  >
                                    {isCloning ? (
                                      <Loader2 className="w-3 h-3 animate-spin" />
                                    ) : (
                                      <Copy className="w-3 h-3 text-[var(--accent)]" />
                                    )}
                                    Clonar p/ Studio
                                  </button>
                                )}
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    )}
                  </section>
                </>
              )}
            </div>
          )}

          {/* ABA: INSTALAR DO GITHUB */}
          {activeTab === "github" && (
            <div className="max-w-4xl mx-auto space-y-5">
              {/* Formulário de URL */}
              <div className="rounded-3xl bg-[var(--bg-surface)] border border-[var(--border-subtle)] p-6 space-y-4">
                <div className="flex flex-col sm:flex-row sm:items-start sm:justify-between gap-3">
                  <div>
                    <h2 className="font-[family-name:var(--font-display)] text-base font-semibold text-[var(--text-primary)] flex items-center gap-2">
                      <FolderGit2 className="w-4 h-4 text-[var(--accent)]" />
                      Instalar Skills & Plugins do GitHub
                    </h2>
                    <p className="text-xs text-[var(--text-secondary)] mt-1">
                      Aceita links de repositório completo, subpasta (
                      <code>/tree/main/...</code>) ou arquivo direto{" "}
                      <code>SKILL.md</code>.
                    </p>
                  </div>

                  <button
                    type="button"
                    onClick={() => {
                      const exampleUrl = "https://github.com/anthropics/skills";
                      setGithubUrl(exampleUrl);
                      void handleInspectGitHub(exampleUrl);
                    }}
                    className="inline-flex items-center gap-1.5 rounded-full border border-[var(--accent)]/40 bg-[var(--accent-soft)] hover:bg-[var(--accent)]/20 px-3 py-1.5 text-[11px] font-semibold text-[var(--accent)] transition-colors self-start shrink-0"
                  >
                    <Sparkles className="w-3 h-3" />
                    Exemplo: anthropics/skills
                  </button>
                </div>

                <div className="flex flex-col sm:flex-row gap-2.5">
                  <input
                    type="url"
                    value={githubUrl}
                    onChange={(e) => setGithubUrl(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") {
                        e.preventDefault();
                        void handleInspectGitHub();
                      }
                    }}
                    placeholder="https://github.com/owner/repo ou .../tree/main/skills/minha-skill"
                    className="flex-1 rounded-full bg-[var(--bg-elevated)] border border-[var(--border-subtle)] px-4 py-2.5 text-xs text-[var(--text-primary)] placeholder:text-[var(--text-secondary)]/70 focus:outline-none focus:border-[var(--accent)]"
                  />

                  <button
                    type="button"
                    disabled={githubInspecting || !githubUrl.trim()}
                    onClick={() => void handleInspectGitHub()}
                    className="inline-flex items-center justify-center gap-2 rounded-full bg-[var(--accent)] hover:bg-[var(--accent-hover)] text-white dark:text-[var(--brand-navy)] px-5 py-2.5 text-xs font-semibold transition-colors disabled:opacity-60 shrink-0"
                  >
                    {githubInspecting ? (
                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    ) : (
                      <Search className="w-3.5 h-3.5" />
                    )}
                    Explorar Repositório
                  </button>
                </div>

                {/* Opções avançadas */}
                <div className="pt-1">
                  <button
                    type="button"
                    onClick={() => setGithubShowAdvanced((prev) => !prev)}
                    className="inline-flex items-center gap-1.5 text-xs font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                  >
                    {githubShowAdvanced ? (
                      <ChevronUp className="w-3.5 h-3.5" />
                    ) : (
                      <ChevronDown className="w-3.5 h-3.5" />
                    )}
                    Opções avançadas (branch / repositório privado)
                  </button>

                  {githubShowAdvanced && (
                    <div className="mt-3 rounded-2xl bg-[var(--bg-elevated)] border border-[var(--border-subtle)] p-4 grid grid-cols-1 sm:grid-cols-2 gap-3">
                      <div>
                        <label className="block text-[11px] font-medium text-[var(--text-secondary)] mb-1">
                          Branch ou tag (opcional)
                        </label>
                        <input
                          type="text"
                          value={githubBranch}
                          onChange={(e) => setGithubBranch(e.target.value)}
                          placeholder="main"
                          className="w-full rounded-xl bg-[var(--bg-surface)] border border-[var(--border-subtle)] px-3 py-1.5 font-mono text-xs text-[var(--text-primary)] focus:outline-none focus:border-[var(--accent)]"
                        />
                      </div>

                      <div>
                        <label className="flex items-center gap-1 text-[11px] font-medium text-[var(--text-secondary)] mb-1">
                          <Lock className="w-3 h-3" />
                          Token GitHub (opcional, repo privado)
                        </label>
                        <input
                          type="password"
                          value={githubToken}
                          onChange={(e) => setGithubToken(e.target.value)}
                          placeholder="ghp_..."
                          autoComplete="off"
                          className="w-full rounded-xl bg-[var(--bg-surface)] border border-[var(--border-subtle)] px-3 py-1.5 font-mono text-xs text-[var(--text-primary)] focus:outline-none focus:border-[var(--accent)]"
                        />
                        <p className="text-[10px] text-[var(--text-secondary)] mt-1">
                          Usado apenas nesta requisição; não é salvo no banco
                          de dados.
                        </p>
                      </div>
                    </div>
                  )}
                </div>

                {githubError && (
                  <div className="rounded-2xl bg-[var(--danger-soft)] text-[var(--danger)] px-4 py-3 text-xs font-medium">
                    {githubError}
                  </div>
                )}
              </div>

              {/* Card de Sucesso da Instalação */}
              {githubInstallResult && (
                <div className="rounded-3xl bg-[var(--bg-surface)] border border-[var(--success)]/40 p-5 space-y-3">
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <div className="flex items-center gap-2">
                      <CheckCircle2 className="w-5 h-5 text-[var(--success)]" />
                      <div>
                        <h3 className="text-sm font-semibold text-[var(--text-primary)]">
                          Instalação concluída (
                          {githubInstallResult.installed.length}{" "}
                          {githubInstallResult.installed.length === 1
                            ? "item"
                            : "itens"}
                          )
                        </h3>
                        <p className="text-[11px] text-[var(--text-secondary)]">
                          {githubInstallResult.message ||
                            `${githubInstallResult.owner}/${githubInstallResult.repo} (${githubInstallResult.branch})`}
                        </p>
                      </div>
                    </div>

                    <button
                      type="button"
                      onClick={() => setActiveTab("catalog")}
                      className="rounded-full bg-[var(--accent)] hover:bg-[var(--accent-hover)] text-white dark:text-[var(--brand-navy)] px-4 py-1.5 text-xs font-semibold transition-colors"
                    >
                      Ver no Catálogo
                    </button>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                    {githubInstallResult.installed.map((inst) => (
                      <div
                        key={`${inst.kind}-${inst.name}-${inst.path}`}
                        className="rounded-xl bg-[var(--bg-elevated)] border border-[var(--border-subtle)] p-3 space-y-1.5"
                      >
                        <div className="flex items-center justify-between gap-2">
                          <div className="flex items-center gap-1.5 min-w-0">
                            <span className="rounded-full bg-[var(--accent-soft)] text-[var(--accent)] px-2 py-0.5 text-[10px] font-semibold uppercase">
                              {inst.kind === "skill" ? "Skill" : "Plugin"}
                            </span>
                            <span className="font-mono text-xs font-semibold text-[var(--text-primary)] truncate">
                              {inst.name}
                            </span>
                          </div>

                          {inst.validation?.valid ? (
                            <span className="inline-flex items-center gap-1 text-[10px] font-semibold text-[var(--success)]">
                              <CheckCircle2 className="w-3 h-3" />
                              Validado
                            </span>
                          ) : (
                            <span className="inline-flex items-center gap-1 text-[10px] font-semibold text-[var(--warning)]">
                              <AlertTriangle className="w-3 h-3" />
                              Atenção
                            </span>
                          )}
                        </div>
                        <div className="text-[11px] font-mono text-[var(--text-secondary)] truncate">
                          {inst.path} • {inst.files_count} arquivos
                        </div>
                        {inst.validation?.errors?.length > 0 && (
                          <p className="text-[10px] text-[var(--danger)]">
                            {inst.validation.errors.join("; ")}
                          </p>
                        )}
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {/* Resultados da Inspeção */}
              {githubInspectResult && (
                <div className="rounded-3xl bg-[var(--bg-surface)] border border-[var(--border-subtle)] p-5 space-y-4">
                  {/* Cabeçalho dos resultados */}
                  <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3 pb-3 border-b border-[var(--border-subtle)]">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-mono text-sm font-semibold text-[var(--text-primary)]">
                        {githubInspectResult.owner}/{githubInspectResult.repo}
                      </span>
                      <span className="inline-flex items-center gap-1 rounded-full bg-[var(--bg-elevated)] border border-[var(--border-subtle)] px-2.5 py-0.5 font-mono text-[11px] text-[var(--text-secondary)]">
                        <GitBranch className="w-3 h-3" />
                        {githubInspectResult.branch}
                      </span>
                      <span className="rounded-full bg-[var(--accent-soft)] text-[var(--accent)] px-2.5 py-0.5 text-[11px] font-semibold">
                        {githubInspectResult.items.length}{" "}
                        {githubInspectResult.items.length === 1
                          ? "item encontrado"
                          : "itens encontrados"}
                      </span>
                    </div>

                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        onClick={() =>
                          setGithubSelectedPaths(
                            filteredGitHubItems.map((i) => i.path)
                          )
                        }
                        className="rounded-full border border-[var(--border-subtle)] bg-[var(--bg-elevated)] hover:bg-[var(--bg-hover)] px-3 py-1 text-[11px] font-medium text-[var(--text-primary)]"
                      >
                        Selecionar todos
                      </button>
                      <button
                        type="button"
                        onClick={() => setGithubSelectedPaths([])}
                        className="rounded-full border border-[var(--border-subtle)] bg-[var(--bg-elevated)] hover:bg-[var(--bg-hover)] px-3 py-1 text-[11px] font-medium text-[var(--text-secondary)]"
                      >
                        Limpar seleção
                      </button>
                    </div>
                  </div>

                  {/* Busca local e filtro de tipo */}
                  <div className="flex flex-col sm:flex-row gap-3 items-stretch sm:items-center justify-between">
                    <div className="relative flex-1 max-w-md">
                      <Search className="w-3.5 h-3.5 text-[var(--text-secondary)] absolute left-3.5 top-1/2 -translate-y-1/2" />
                      <input
                        type="text"
                        value={githubSearch}
                        onChange={(e) => setGithubSearch(e.target.value)}
                        placeholder="Filtrar itens encontrados..."
                        className="w-full rounded-full bg-[var(--bg-elevated)] border border-[var(--border-subtle)] pl-9 pr-3.5 py-1.5 text-xs text-[var(--text-primary)] placeholder:text-[var(--text-secondary)]/70 focus:outline-none focus:border-[var(--accent)]"
                      />
                    </div>

                    <div className="flex items-center gap-1.5">
                      {(
                        [
                          { id: "all", label: "Todos" },
                          { id: "skill", label: "Skills" },
                          { id: "plugin", label: "Plugins" },
                        ] as const
                      ).map((opt) => (
                        <button
                          key={opt.id}
                          type="button"
                          onClick={() => setGithubKindFilter(opt.id)}
                          className={`rounded-full px-3 py-1 text-xs font-medium border transition-colors ${
                            githubKindFilter === opt.id
                              ? "bg-[var(--accent-soft)] border-[var(--accent)]/40 text-[var(--accent)]"
                              : "bg-[var(--bg-elevated)] border-[var(--border-subtle)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                          }`}
                        >
                          {opt.label}
                        </button>
                      ))}
                    </div>
                  </div>

                  {/* Lista de itens */}
                  {filteredGitHubItems.length === 0 ? (
                    <div className="rounded-2xl border border-dashed border-[var(--border-subtle)] p-6 text-center text-xs text-[var(--text-secondary)]">
                      Nenhum pacote encontrado com os filtros atuais.
                    </div>
                  ) : (
                    <div className="space-y-2.5 max-h-[460px] overflow-y-auto pr-1">
                      {filteredGitHubItems.map((item: GitHubDiscoveredItemOut) => {
                        const checked = githubSelectedPaths.includes(item.path);
                        return (
                          <label
                            key={item.path}
                            className={`flex items-start gap-3 rounded-2xl border p-3.5 cursor-pointer transition-colors ${
                              checked
                                ? "border-[var(--accent)]/60 bg-[var(--accent-soft)]/30"
                                : "border-[var(--border-subtle)] bg-[var(--bg-elevated)] hover:bg-[var(--bg-hover)]"
                            }`}
                          >
                            <input
                              type="checkbox"
                              checked={checked}
                              onChange={() =>
                                toggleGitHubItemSelection(item.path)
                              }
                              className="mt-1 h-4 w-4 rounded accent-[var(--accent)] shrink-0"
                            />

                            <div className="flex-1 min-w-0 space-y-1.5">
                              <div className="flex flex-wrap items-center gap-2">
                                <span className="inline-flex items-center gap-1 rounded-full bg-[var(--accent-soft)] text-[var(--accent)] px-2 py-0.5 text-[10px] font-semibold uppercase">
                                  {item.kind === "skill" ? (
                                    <Sparkles className="w-3 h-3" />
                                  ) : (
                                    <Blocks className="w-3 h-3" />
                                  )}
                                  {item.kind === "skill" ? "Skill" : "Plugin"}
                                </span>

                                <span className="font-mono text-xs font-semibold text-[var(--text-primary)]">
                                  {item.name}
                                </span>

                                {item.version && (
                                  <span className="font-mono text-[10px] text-[var(--text-secondary)]">
                                    v{item.version}
                                  </span>
                                )}

                                {item.already_installed && (
                                  <span className="rounded-full bg-[var(--warning-soft)] text-[var(--warning)] px-2 py-0.5 text-[10px] font-semibold">
                                    Já instalado (atualizar)
                                  </span>
                                )}
                              </div>

                              <div className="font-mono text-[11px] text-[var(--text-secondary)] truncate">
                                {item.path}
                              </div>

                              {item.description && (
                                <p className="text-xs text-[var(--text-secondary)] line-clamp-2">
                                  {item.description}
                                </p>
                              )}

                              <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
                                <span className="rounded-full bg-[var(--bg-surface)] border border-[var(--border-subtle)] px-2 py-0.5 text-[10px] text-[var(--text-secondary)]">
                                  {item.files_count}{" "}
                                  {item.files_count === 1
                                    ? "arquivo"
                                    : "arquivos"}
                                </span>

                                {item.has_scripts && (
                                  <span className="inline-flex items-center gap-1 rounded-full bg-[var(--bg-surface)] border border-[var(--border-subtle)] px-2 py-0.5 text-[10px] text-[var(--text-secondary)]">
                                    <Terminal className="w-3 h-3" />
                                    Scripts ({item.scripts_count})
                                  </span>
                                )}

                                {item.skills_included.map((sk) => (
                                  <span
                                    key={sk}
                                    className="rounded-full bg-[var(--bg-surface)] border border-[var(--border-subtle)] px-2 py-0.5 font-mono text-[10px] text-[var(--text-secondary)]"
                                  >
                                    {sk}
                                  </span>
                                ))}
                              </div>
                            </div>
                          </label>
                        );
                      })}
                    </div>
                  )}

                  {/* Botão Instalar Selecionados */}
                  <div className="pt-2 border-t border-[var(--border-subtle)] flex items-center justify-between gap-3">
                    <span className="text-xs text-[var(--text-secondary)]">
                      {githubSelectedPaths.length}{" "}
                      {githubSelectedPaths.length === 1
                        ? "item selecionado"
                        : "itens selecionados"}
                    </span>

                    <button
                      type="button"
                      disabled={
                        githubSelectedPaths.length === 0 || githubInstalling
                      }
                      onClick={() => void handleInstallGitHubSelected()}
                      className="inline-flex items-center gap-2 rounded-full bg-[var(--accent)] hover:bg-[var(--accent-hover)] text-white dark:text-[var(--brand-navy)] px-5 py-2 text-xs font-semibold transition-colors disabled:opacity-60"
                    >
                      {githubInstalling ? (
                        <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      ) : (
                        <Download className="w-3.5 h-3.5" />
                      )}
                      Instalar Selecionados ({githubSelectedPaths.length})
                    </button>
                  </div>
                </div>
              )}
            </div>
          )}

          {/* ABA 2: MONTAR / EDITOR */}
          {activeTab === "editor" && (
            <div className="space-y-4">
              {/* Barra Superior: Tipo + Templates Prontos */}
              <div className="rounded-2xl bg-[var(--bg-surface)] border border-[var(--border-subtle)] p-4 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div className="flex items-center gap-2">
                    <span className="text-xs font-semibold text-[var(--text-primary)]">
                      {editorMode === "edit"
                        ? `Editando ${pkgKind === "skill" ? "Skill" : "Plugin"}: ${editingOriginalName}`
                        : "Criar Novo Pacote:"}
                    </span>

                    <div className="inline-flex rounded-full bg-[var(--bg-elevated)] border border-[var(--border-subtle)] p-0.5">
                      <button
                        type="button"
                        onClick={() => resetNewPackage("skill")}
                        className={`rounded-full px-3 py-1 text-xs font-medium transition-colors ${
                          pkgKind === "skill" && editorMode === "create"
                            ? "bg-[var(--accent)] text-white dark:text-[var(--brand-navy)]"
                            : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                        }`}
                      >
                        Nova Skill
                      </button>
                      <button
                        type="button"
                        onClick={() => resetNewPackage("plugin")}
                        className={`rounded-full px-3 py-1 text-xs font-medium transition-colors ${
                          pkgKind === "plugin" && editorMode === "create"
                            ? "bg-[var(--accent)] text-white dark:text-[var(--brand-navy)]"
                            : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                        }`}
                      >
                        Novo Plugin
                      </button>
                    </div>
                  </div>

                  <button
                    type="button"
                    onClick={handleSaveAndActivate}
                    disabled={savingEditor}
                    className="inline-flex items-center gap-1.5 rounded-full bg-[var(--accent)] hover:bg-[var(--accent-hover)] text-white dark:text-[var(--brand-navy)] px-5 py-2 text-xs font-semibold transition-colors disabled:opacity-60"
                  >
                    {savingEditor ? (
                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    ) : (
                      <Play className="w-3.5 h-3.5 fill-current" />
                    )}
                    Salvar e Ativar
                  </button>
                </div>

                {/* Templates Prontos */}
                <div className="pt-2 border-t border-[var(--border-subtle)]">
                  <div className="text-[11px] font-semibold uppercase tracking-wider text-[var(--text-secondary)] mb-2">
                    Templates Prontos (Padrão Internacional)
                  </div>
                  <div className="grid grid-cols-1 md:grid-cols-3 gap-2">
                    {PACKAGE_TEMPLATES.map((tpl) => (
                      <button
                        key={tpl.id}
                        type="button"
                        onClick={() => applyTemplate(tpl)}
                        className="text-left rounded-xl bg-[var(--bg-elevated)] hover:border-[var(--accent)]/50 border border-[var(--border-subtle)] px-3 py-2 transition-colors"
                      >
                        <div className="text-xs font-semibold text-[var(--text-primary)]">
                          {tpl.title}
                        </div>
                        <div className="text-[11px] text-[var(--text-secondary)] mt-0.5 line-clamp-1">
                          {tpl.subtitle}
                        </div>
                      </button>
                    ))}
                  </div>
                </div>
              </div>

              {editorMessage && (
                <div
                  className={`rounded-2xl px-4 py-3 text-xs font-medium ${
                    editorMessage.type === "success"
                      ? "bg-[var(--success-soft)] text-[var(--success)]"
                      : "bg-[var(--danger-soft)] text-[var(--danger)]"
                  }`}
                >
                  {editorMessage.text}
                </div>
              )}

              {/* Formulário Guiado do Padrão Internacional */}
              <div className="rounded-2xl bg-[var(--bg-surface)] border border-[var(--border-subtle)] p-4 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-xs font-semibold text-[var(--text-primary)]">
                    Metadados do Padrão Internacional (
                    {pkgKind === "skill"
                      ? "Agent Skills / SKILL.md"
                      : ".claude-plugin/plugin.json"}
                    )
                  </span>
                  <button
                    type="button"
                    onClick={handleSyncMetadataToManifest}
                    className="inline-flex items-center gap-1.5 rounded-full bg-[var(--bg-elevated)] hover:bg-[var(--bg-hover)] border border-[var(--border-subtle)] px-3.5 py-1 text-xs font-medium text-[var(--accent)]"
                  >
                    <Wand2 className="w-3.5 h-3.5" />
                    Sincronizar metadados com{" "}
                    {pkgKind === "skill" ? "SKILL.md" : "plugin.json"}
                  </button>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
                  <div>
                    <label className="block text-[11px] font-medium text-[var(--text-secondary)] mb-1">
                      Nome (kebab-case)
                    </label>
                    <input
                      type="text"
                      value={pkgName}
                      disabled={editorMode === "edit"}
                      onChange={(e) => setPkgName(e.target.value)}
                      placeholder="minha-skill"
                      className="w-full rounded-xl bg-[var(--bg-elevated)] border border-[var(--border-subtle)] px-3 py-1.5 font-mono text-xs text-[var(--text-primary)] disabled:opacity-60 focus:outline-none focus:border-[var(--accent)]"
                    />
                    {pkgName && !isValidKebabCase(pkgName) && (
                      <p className="text-[10px] text-[var(--warning)] mt-1">
                        Use apenas letras minúsculas, números e hífens.
                      </p>
                    )}
                  </div>

                  {pkgKind === "skill" ? (
                    <>
                      <div>
                        <label className="block text-[11px] font-medium text-[var(--text-secondary)] mb-1">
                          allowed-tools
                        </label>
                        <input
                          type="text"
                          value={pkgAllowedTools}
                          onChange={(e) => setPkgAllowedTools(e.target.value)}
                          placeholder="Read, Bash, Grep"
                          className="w-full rounded-xl bg-[var(--bg-elevated)] border border-[var(--border-subtle)] px-3 py-1.5 font-mono text-xs text-[var(--text-primary)] focus:outline-none focus:border-[var(--accent)]"
                        />
                      </div>
                      <div>
                        <label className="block text-[11px] font-medium text-[var(--text-secondary)] mb-1">
                          license
                        </label>
                        <input
                          type="text"
                          value={pkgLicense}
                          onChange={(e) => setPkgLicense(e.target.value)}
                          placeholder="MIT"
                          className="w-full rounded-xl bg-[var(--bg-elevated)] border border-[var(--border-subtle)] px-3 py-1.5 font-mono text-xs text-[var(--text-primary)] focus:outline-none focus:border-[var(--accent)]"
                        />
                      </div>
                    </>
                  ) : (
                    <>
                      <div>
                        <label className="block text-[11px] font-medium text-[var(--text-secondary)] mb-1">
                          version (SemVer)
                        </label>
                        <input
                          type="text"
                          value={pkgVersion}
                          onChange={(e) => setPkgVersion(e.target.value)}
                          placeholder="1.0.0"
                          className="w-full rounded-xl bg-[var(--bg-elevated)] border border-[var(--border-subtle)] px-3 py-1.5 font-mono text-xs text-[var(--text-primary)] focus:outline-none focus:border-[var(--accent)]"
                        />
                      </div>
                      <div>
                        <label className="block text-[11px] font-medium text-[var(--text-secondary)] mb-1">
                          author.name
                        </label>
                        <input
                          type="text"
                          value={pkgAuthorName}
                          onChange={(e) => setPkgAuthorName(e.target.value)}
                          placeholder="Nome do autor"
                          className="w-full rounded-xl bg-[var(--bg-elevated)] border border-[var(--border-subtle)] px-3 py-1.5 text-xs text-[var(--text-primary)] focus:outline-none focus:border-[var(--accent)]"
                        />
                      </div>
                      <div>
                        <label className="block text-[11px] font-medium text-[var(--text-secondary)] mb-1">
                          author.email
                        </label>
                        <input
                          type="email"
                          value={pkgAuthorEmail}
                          onChange={(e) => setPkgAuthorEmail(e.target.value)}
                          placeholder="autor@dominio.com"
                          className="w-full rounded-xl bg-[var(--bg-elevated)] border border-[var(--border-subtle)] px-3 py-1.5 text-xs text-[var(--text-primary)] focus:outline-none focus:border-[var(--accent)]"
                        />
                      </div>
                    </>
                  )}

                  <div className={pkgKind === "skill" ? "sm:col-span-2 lg:col-span-1" : "sm:col-span-2 lg:col-span-4"}>
                    <label className="block text-[11px] font-medium text-[var(--text-secondary)] mb-1">
                      description (quando acionar)
                    </label>
                    <input
                      type="text"
                      value={pkgDescription}
                      onChange={(e) => setPkgDescription(e.target.value)}
                      placeholder="Descreva objetivamente o que faz e quando o Claude deve usar"
                      className="w-full rounded-xl bg-[var(--bg-elevated)] border border-[var(--border-subtle)] px-3 py-1.5 text-xs text-[var(--text-primary)] focus:outline-none focus:border-[var(--accent)]"
                    />
                  </div>
                </div>
              </div>

              {/* Árvore de Arquivos (Esquerda) + Editor Monoespaçado (Direita) */}
              <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 min-h-[440px]">
                {/* Árvore de Arquivos */}
                <div className="lg:col-span-4 rounded-2xl bg-[var(--bg-surface)] border border-[var(--border-subtle)] flex flex-col overflow-hidden">
                  <div className="px-3.5 py-2.5 border-b border-[var(--border-subtle)] flex items-center justify-between">
                    <span className="text-xs font-semibold text-[var(--text-primary)]">
                      Arquivos do Pacote ({files.length})
                    </span>
                  </div>

                  {/* Atalhos rápidos */}
                  <div className="p-2.5 border-b border-[var(--border-subtle)] flex flex-wrap gap-1.5">
                    <button
                      type="button"
                      onClick={() =>
                        openQuickAddFile(
                          pkgKind === "plugin"
                            ? "skills/principal/scripts/helper.py"
                            : "scripts/helper.py",
                          `#!/usr/bin/env python3\nimport sys\n\nprint("Executado com sucesso!")\n`
                        )
                      }
                      className="inline-flex items-center gap-1 rounded-full bg-[var(--bg-elevated)] hover:bg-[var(--bg-hover)] border border-[var(--border-subtle)] px-2.5 py-1 text-[11px] font-medium text-[var(--text-primary)]"
                    >
                      <Plus className="w-3 h-3 text-[var(--accent)]" />
                      Script Python
                    </button>
                    <button
                      type="button"
                      onClick={() =>
                        openQuickAddFile(
                          pkgKind === "plugin"
                            ? "skills/principal/scripts/run.sh"
                            : "scripts/run.sh",
                          `#!/usr/bin/env bash\nset -euo pipefail\necho "Executando script..."\n`
                        )
                      }
                      className="inline-flex items-center gap-1 rounded-full bg-[var(--bg-elevated)] hover:bg-[var(--bg-hover)] border border-[var(--border-subtle)] px-2.5 py-1 text-[11px] font-medium text-[var(--text-primary)]"
                    >
                      <Plus className="w-3 h-3 text-[var(--accent)]" />
                      Script Shell/JS
                    </button>
                    <button
                      type="button"
                      onClick={() =>
                        openQuickAddFile(
                          pkgKind === "plugin"
                            ? "skills/principal/references/guia.md"
                            : "references/guia.md",
                          `# Referência Técnica\n\nAdicione regras, exemplos e critérios de qualidade aqui.\n`
                        )
                      }
                      className="inline-flex items-center gap-1 rounded-full bg-[var(--bg-elevated)] hover:bg-[var(--bg-hover)] border border-[var(--border-subtle)] px-2.5 py-1 text-[11px] font-medium text-[var(--text-primary)]"
                    >
                      <Plus className="w-3 h-3 text-[var(--accent)]" />
                      Referência .md
                    </button>
                    {pkgKind === "plugin" && (
                      <>
                        <button
                          type="button"
                          onClick={() =>
                            openQuickAddFile(
                              "skills/nova-skill/SKILL.md",
                              buildSkillMarkdown({
                                name: "nova-skill",
                                description:
                                  "Descreva quando acionar esta skill do plugin.",
                              })
                            )
                          }
                          className="inline-flex items-center gap-1 rounded-full bg-[var(--bg-elevated)] hover:bg-[var(--bg-hover)] border border-[var(--border-subtle)] px-2.5 py-1 text-[11px] font-medium text-[var(--text-primary)]"
                        >
                          <Plus className="w-3 h-3 text-[var(--accent)]" />
                          Skill no Plugin
                        </button>
                        <button
                          type="button"
                          onClick={() =>
                            openQuickAddFile(
                              "commands/novo-comando.md",
                              `---\ndescription: Executa fluxo rápido personalizado\n---\n\nExecute a tarefa descrita utilizando os recursos deste plugin.\n`
                            )
                          }
                          className="inline-flex items-center gap-1 rounded-full bg-[var(--bg-elevated)] hover:bg-[var(--bg-hover)] border border-[var(--border-subtle)] px-2.5 py-1 text-[11px] font-medium text-[var(--text-primary)]"
                        >
                          <Plus className="w-3 h-3 text-[var(--accent)]" />
                          Comando
                        </button>
                      </>
                    )}
                  </div>

                  {newFilePrompt.open && (
                    <div className="p-2.5 border-b border-[var(--border-subtle)] bg-[var(--bg-elevated)] space-y-2">
                      <label className="block text-[11px] font-medium text-[var(--text-secondary)]">
                        Caminho relativo do novo arquivo:
                      </label>
                      <input
                        type="text"
                        value={newFilePrompt.path}
                        autoFocus
                        onChange={(e) =>
                          setNewFilePrompt((prev) => ({
                            ...prev,
                            path: e.target.value,
                          }))
                        }
                        onKeyDown={(e) => {
                          if (e.key === "Enter") confirmAddFile();
                          if (e.key === "Escape")
                            setNewFilePrompt({
                              open: false,
                              path: "",
                              templateContent: "",
                            });
                        }}
                        className="w-full rounded-lg bg-[var(--bg-surface)] border border-[var(--accent)] px-2.5 py-1 font-mono text-xs text-[var(--text-primary)] focus:outline-none"
                      />
                      <div className="flex justify-end gap-1.5">
                        <button
                          type="button"
                          onClick={() =>
                            setNewFilePrompt({
                              open: false,
                              path: "",
                              templateContent: "",
                            })
                          }
                          className="px-2.5 py-1 rounded-full text-[11px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
                        >
                          Cancelar
                        </button>
                        <button
                          type="button"
                          onClick={confirmAddFile}
                          className="px-3 py-1 rounded-full bg-[var(--accent)] text-white dark:text-[var(--brand-navy)] text-[11px] font-medium"
                        >
                          Criar arquivo
                        </button>
                      </div>
                    </div>
                  )}

                  {/* Lista de Arquivos */}
                  <div className="flex-1 overflow-y-auto p-2 space-y-1">
                    {files.map((file) => {
                      const isActive = selectedFile?.path === file.path;
                      const isCore =
                        file.path === "SKILL.md" ||
                        file.path === ".claude-plugin/plugin.json";
                      return (
                        <div
                          key={file.path}
                          className={`group flex items-center justify-between gap-2 rounded-xl px-2.5 py-1.5 text-xs transition-colors ${
                            isActive
                              ? "bg-[var(--bg-active-nav)] text-[var(--text-primary)] font-medium"
                              : "text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                          }`}
                        >
                          <button
                            type="button"
                            onClick={() => setSelectedFilePath(file.path)}
                            className="flex-1 min-w-0 flex items-center gap-2 text-left"
                          >
                            <FileCode2 className="w-3.5 h-3.5 shrink-0 text-[var(--accent)]" />
                            <span className="truncate font-mono text-[11px]">
                              {file.path}
                            </span>
                          </button>

                          {!isCore && files.length > 1 && (
                            <button
                              type="button"
                              onClick={() => handleRemoveFile(file.path)}
                              className="opacity-0 group-hover:opacity-100 p-1 rounded-full hover:bg-[var(--danger-soft)] hover:text-[var(--danger)] transition-opacity"
                              title="Remover arquivo"
                            >
                              <Trash2 className="w-3 h-3" />
                            </button>
                          )}
                        </div>
                      );
                    })}
                  </div>
                </div>

                {/* Editor Monoespaçado */}
                <div className="lg:col-span-8 rounded-2xl bg-[var(--bg-surface)] border border-[var(--border-subtle)] flex flex-col overflow-hidden">
                  <div className="px-4 py-2.5 border-b border-[var(--border-subtle)] flex items-center justify-between bg-[var(--bg-elevated)]">
                    <div className="flex items-center gap-2 min-w-0">
                      <Code2 className="w-4 h-4 text-[var(--accent)] shrink-0" />
                      <span className="font-mono text-xs font-semibold text-[var(--text-primary)] truncate">
                        {selectedFile?.path || "Nenhum arquivo selecionado"}
                      </span>
                    </div>
                    {selectedFile && (
                      <span className="text-[11px] font-mono text-[var(--text-secondary)]">
                        {selectedFile.content.split(/\r?\n/).length} linhas
                      </span>
                    )}
                  </div>

                  {selectedFile ? (
                    <textarea
                      value={selectedFile.content}
                      onChange={(e) => {
                        const nextContent = e.target.value;
                        const targetPath = selectedFile.path;
                        setFiles((prev) =>
                          prev.map((f) =>
                            f.path === targetPath
                              ? { ...f, content: nextContent }
                              : f
                          )
                        );
                      }}
                      spellCheck={false}
                      className="flex-1 min-h-[380px] w-full resize-none bg-[var(--bg-code-block)] p-4 font-mono text-xs leading-6 text-[var(--text-primary)] focus:outline-none"
                    />
                  ) : (
                    <div className="flex-1 flex items-center justify-center text-xs text-[var(--text-secondary)]">
                      Selecione um arquivo à esquerda para editar.
                    </div>
                  )}
                </div>
              </div>
            </div>
          )}

          {/* ABA 3: SUBIR PACOTE */}
          {activeTab === "upload" && (
            <div className="max-w-3xl mx-auto space-y-5">
              <div className="rounded-3xl bg-[var(--bg-surface)] border border-[var(--border-subtle)] p-6 space-y-5">
                <div>
                  <h2 className="font-[family-name:var(--font-display)] text-base font-semibold text-[var(--text-primary)]">
                    Importar Skill ou Plugin Pronto
                  </h2>
                  <p className="text-xs text-[var(--text-secondary)] mt-1">
                    Envie um arquivo <code>.zip</code>, arquivos individuais (
                    <code>SKILL.md</code> + scripts <code>.py</code>/
                    <code>.sh</code>/<code>.js</code>/<code>.ps1</code>) ou uma
                    pasta inteira. Após o envio, o item será aberto
                    automaticamente no editor.
                  </p>
                </div>

                {/* Tipo e Nome Opcional */}
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label className="block text-[11px] font-medium text-[var(--text-secondary)] mb-1">
                      Tipo de Pacote
                    </label>
                    <select
                      value={uploadTargetKind}
                      onChange={(e) =>
                        setUploadTargetKind(
                          e.target.value as "auto" | "skill" | "plugin"
                        )
                      }
                      className="w-full rounded-xl bg-[var(--bg-elevated)] border border-[var(--border-subtle)] px-3 py-2 text-xs text-[var(--text-primary)] focus:outline-none focus:border-[var(--accent)]"
                    >
                      <option value="auto">Automático (detectar estrutura)</option>
                      <option value="skill">Skill</option>
                      <option value="plugin">Plugin</option>
                    </select>
                  </div>

                  <div>
                    <label className="block text-[11px] font-medium text-[var(--text-secondary)] mb-1">
                      Nome do pacote (opcional, kebab-case)
                    </label>
                    <input
                      type="text"
                      value={uploadPackageName}
                      onChange={(e) => setUploadPackageName(e.target.value)}
                      placeholder="Ex: meu-pacote-personalizado"
                      className="w-full rounded-xl bg-[var(--bg-elevated)] border border-[var(--border-subtle)] px-3 py-2 font-mono text-xs text-[var(--text-primary)] focus:outline-none focus:border-[var(--accent)]"
                    />
                  </div>
                </div>

                {/* Dropzone */}
                <div
                  onDragOver={(e) => {
                    e.preventDefault();
                    setDragUploadOver(true);
                  }}
                  onDragLeave={() => setDragUploadOver(false)}
                  onDrop={(e) => {
                    e.preventDefault();
                    setDragUploadOver(false);
                    if (e.dataTransfer.files?.length) {
                      stageSelectedFiles(e.dataTransfer.files);
                    }
                  }}
                  className={`rounded-2xl border-2 border-dashed p-8 text-center transition-colors ${
                    dragUploadOver
                      ? "border-[var(--accent)] bg-[var(--accent-soft)]"
                      : "border-[var(--border-subtle)] bg-[var(--bg-elevated)]"
                  }`}
                >
                  <Upload className="w-8 h-8 mx-auto text-[var(--accent)] mb-2.5" />
                  <p className="text-sm font-medium text-[var(--text-primary)]">
                    Arraste seu .zip ou arquivos aqui
                  </p>
                  <p className="text-xs text-[var(--text-secondary)] mt-1 mb-4">
                    Suporta .zip, .md, .json, .py, .sh, .js, .ps1 ou pasta completa
                  </p>

                  <input
                    ref={zipOrFilesInputRef}
                    type="file"
                    multiple
                    accept=".zip,.md,.json,.py,.sh,.js,.ts,.ps1,.yaml,.yml,.txt"
                    className="hidden"
                    onChange={(e) => {
                      if (e.target.files?.length) {
                        stageSelectedFiles(e.target.files);
                      }
                      e.target.value = "";
                    }}
                  />
                  <input
                    ref={folderInputRef}
                    type="file"
                    multiple
                    {...({
                      webkitdirectory: "",
                      directory: "",
                    } as Record<string, string>)}
                    className="hidden"
                    onChange={(e) => {
                      if (e.target.files?.length) {
                        stageSelectedFiles(e.target.files);
                      }
                      e.target.value = "";
                    }}
                  />

                  <div className="flex flex-wrap items-center justify-center gap-2">
                    <button
                      type="button"
                      onClick={() => zipOrFilesInputRef.current?.click()}
                      className="inline-flex items-center gap-1.5 rounded-full border border-[var(--border-subtle)] bg-[var(--bg-surface)] hover:bg-[var(--bg-hover)] px-4 py-2 text-xs font-medium text-[var(--text-primary)]"
                    >
                      <FilePlus2 className="w-3.5 h-3.5 text-[var(--accent)]" />
                      Selecionar .zip ou arquivos
                    </button>
                    <button
                      type="button"
                      onClick={() => folderInputRef.current?.click()}
                      className="inline-flex items-center gap-1.5 rounded-full border border-[var(--border-subtle)] bg-[var(--bg-surface)] hover:bg-[var(--bg-hover)] px-4 py-2 text-xs font-medium text-[var(--text-primary)]"
                    >
                      <FolderUp className="w-3.5 h-3.5 text-[var(--accent)]" />
                      Selecionar pasta inteira
                    </button>
                  </div>
                </div>

                {/* Lista de arquivos selecionados */}
                {stagedUploadFiles.length > 0 && (
                  <div className="rounded-2xl bg-[var(--bg-elevated)] border border-[var(--border-subtle)] p-4 space-y-3">
                    <div className="flex items-center justify-between">
                      <span className="text-xs font-semibold text-[var(--text-primary)]">
                        {stagedUploadFiles.length}{" "}
                        {stagedUploadFiles.length === 1
                          ? "arquivo pronto para envio"
                          : "arquivos prontos para envio"}
                      </span>
                      <button
                        type="button"
                        onClick={() => setStagedUploadFiles([])}
                        className="text-xs text-[var(--text-secondary)] hover:text-[var(--danger)]"
                      >
                        Limpar
                      </button>
                    </div>

                    <div className="max-h-44 overflow-y-auto space-y-1">
                      {stagedUploadFiles.map((item, idx) => (
                        <div
                          key={`${item.relativePath}-${idx}`}
                          className="text-[11px] font-mono text-[var(--text-secondary)] truncate"
                        >
                          • {item.relativePath}
                        </div>
                      ))}
                    </div>

                    <button
                      type="button"
                      onClick={handleExecuteUpload}
                      disabled={uploadingPkg}
                      className="w-full inline-flex items-center justify-center gap-2 rounded-full bg-[var(--accent)] hover:bg-[var(--accent-hover)] text-white dark:text-[var(--brand-navy)] py-2.5 text-xs font-semibold transition-colors disabled:opacity-60"
                    >
                      {uploadingPkg ? (
                        <Loader2 className="w-4 h-4 animate-spin" />
                      ) : (
                        <Upload className="w-4 h-4" />
                      )}
                      Importar e Abrir no Editor
                    </button>
                  </div>
                )}

                {uploadError && (
                  <div className="rounded-2xl bg-[var(--danger-soft)] text-[var(--danger)] px-4 py-3 text-xs font-medium">
                    {uploadError}
                  </div>
                )}
              </div>
            </div>
          )}
        </div>
      </div>

      {/* Modal de Resultado da Validação */}
      {validationModal && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 backdrop-blur-[2px] p-4"
          onClick={() => setValidationModal(null)}
        >
          <div
            className="w-full max-w-xl rounded-3xl bg-[var(--bg-elevated)] border border-[var(--border-subtle)] shadow-2xl overflow-hidden"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between px-6 py-4 border-b border-[var(--border-subtle)]">
              <div className="flex items-center gap-2.5">
                {validationModal.result.valid ? (
                  <CheckCircle2 className="w-5 h-5 text-[var(--success)]" />
                ) : (
                  <AlertTriangle className="w-5 h-5 text-[var(--warning)]" />
                )}
                <div>
                  <h3 className="font-[family-name:var(--font-display)] text-sm font-semibold text-[var(--text-primary)]">
                    Validação: {validationModal.name}
                  </h3>
                  <p className="text-[11px] text-[var(--text-secondary)]">
                    Verificação local de padrão internacional + Claude CLI
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setValidationModal(null)}
                className="p-2 rounded-full text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="p-6 space-y-4 max-h-[75vh] overflow-y-auto text-xs">
              <div
                className={`rounded-2xl px-4 py-3 font-medium ${
                  validationModal.result.valid
                    ? "bg-[var(--success-soft)] text-[var(--success)]"
                    : "bg-[var(--danger-soft)] text-[var(--danger)]"
                }`}
              >
                {validationModal.result.valid
                  ? "Pacote válido e em conformidade com o padrão internacional."
                  : "Foram encontrados problemas que precisam ser corrigidos."}
              </div>

              {validationModal.result.errors.length > 0 && (
                <div>
                  <div className="font-semibold text-[var(--danger)] mb-1.5">
                    Erros ({validationModal.result.errors.length})
                  </div>
                  <ul className="space-y-1 list-disc pl-5 text-[var(--text-primary)]">
                    {validationModal.result.errors.map((err, i) => (
                      <li key={i}>{err}</li>
                    ))}
                  </ul>
                </div>
              )}

              {validationModal.result.warnings.length > 0 && (
                <div>
                  <div className="font-semibold text-[var(--warning)] mb-1.5">
                    Avisos ({validationModal.result.warnings.length})
                  </div>
                  <ul className="space-y-1 list-disc pl-5 text-[var(--text-primary)]">
                    {validationModal.result.warnings.map((warn, i) => (
                      <li key={i}>{warn}</li>
                    ))}
                  </ul>
                </div>
              )}

              {validationModal.result.cli_output && (
                <div>
                  <div className="font-semibold text-[var(--text-secondary)] mb-1.5">
                    Saída do CLI
                  </div>
                  <pre className="font-mono text-[11px] bg-[var(--bg-code-block)] border border-[var(--border-subtle)] rounded-2xl p-3.5 whitespace-pre-wrap break-words text-[var(--text-primary)]">
                    {validationModal.result.cli_output}
                  </pre>
                </div>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
