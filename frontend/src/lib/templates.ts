import type { PackageFilePayload } from "./types";

export const MODEL_OPTIONS = [
  {
    id: "opus",
    label: "Opus 5.5",
    description: "Ideal para tarefas complexas e uso diário",
  },
  {
    id: "claude-fable-5-2",
    label: "Fable 5.2",
    description: "Para os desafios mais exigentes",
  },
  {
    id: "sonnet",
    label: "Sonnet 5.5",
    description: "Mais eficiente para tarefas simples e ágeis",
  },
  {
    id: "haiku",
    label: "Haiku 5.5",
    description: "Mais rápido para respostas diretas",
  },
] as const;

export const ACCEPTED_DOCUMENT_EXTENSIONS = [
  ".docx",
  ".pdf",
  ".html",
  ".htm",
  ".md",
  ".txt",
  ".mp3",
  ".wav",
  ".m4a",
  ".webm",
  ".ogg",
  ".flac",
  ".aac",
];

export const ACCEPTED_DOCUMENT_ACCEPT =
  ".docx,.pdf,.html,.htm,.md,.txt,.mp3,.wav,.m4a,.webm,.ogg,.flac,.aac,audio/*,application/pdf,application/vnd.openxmlformats-officedocument.wordprocessingml.document,text/html,text/markdown,text/plain";

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 B";
  const units = ["B", "KB", "MB", "GB"];
  const idx = Math.min(
    Math.floor(Math.log(bytes) / Math.log(1024)),
    units.length - 1
  );
  const value = bytes / Math.pow(1024, idx);
  return `${value >= 10 || idx === 0 ? Math.round(value) : value.toFixed(1)} ${units[idx]}`;
}

export function formatRelativeDate(iso: string): string {
  try {
    const date = new Date(iso);
    if (Number.isNaN(date.getTime())) return "";
    const diffMs = Date.now() - date.getTime();
    const diffMin = Math.floor(diffMs / 60000);
    if (diffMin < 1) return "Agora";
    if (diffMin < 60) return `${diffMin} min`;
    const diffH = Math.floor(diffMin / 60);
    if (diffH < 24) return `${diffH} h`;
    return new Intl.DateTimeFormat("pt-BR", {
      day: "2-digit",
      month: "short",
    }).format(date);
  } catch {
    return "";
  }
}

export function sanitizeKebabCase(value: string): string {
  return value
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .replace(/-{2,}/g, "-");
}

export function isValidKebabCase(value: string): boolean {
  return /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(value);
}

export function buildSkillMarkdown(params: {
  name: string;
  description: string;
  license?: string;
  allowedTools?: string[];
  body?: string;
}): string {
  const lines: string[] = ["---"];
  lines.push(`name: ${params.name || "minha-skill"}`);
  const safeDesc = (params.description || "Descrição objetiva da skill.")
    .replace(/\r?\n/g, " ")
    .trim();
  lines.push(`description: ${safeDesc}`);
  if (params.license?.trim()) {
    lines.push(`license: ${params.license.trim()}`);
  }
  const tools = (params.allowedTools ?? []).filter((t) => t.trim().length > 0);
  if (tools.length > 0) {
    lines.push(`allowed-tools: ${tools.join(", ")}`);
  }
  lines.push("---", "");
  lines.push(
    params.body?.trim() ||
      `# ${params.name || "Minha Skill"}\n\n## Objetivo\nDescreva quando e como o Claude deve aplicar esta skill.\n\n## Fluxo de execução\n1. Leia os documentos ou arquivos indicados.\n2. Execute os scripts auxiliares em \`scripts/\` quando necessário.\n3. Entregue a resposta estruturada em Português Brasileiro.`
  );
  lines.push("");
  return lines.join("\n");
}

export function syncSkillMdFrontmatter(
  currentContent: string,
  metadata: {
    name: string;
    description: string;
    license: string;
    allowedTools: string[];
  }
): string {
  const match = currentContent.match(/^---\r?\n[\s\S]*?\r?\n---\r?\n?/);
  const body = match
    ? currentContent.slice(match[0].length).trimStart()
    : currentContent.trimStart();

  return buildSkillMarkdown({
    name: metadata.name,
    description: metadata.description,
    license: metadata.license,
    allowedTools: metadata.allowedTools,
    body,
  });
}

export function parseSkillMdFrontmatter(content: string): {
  name?: string;
  description?: string;
  license?: string;
  allowedTools?: string[];
} {
  const match = content.match(/^---\r?\n([\s\S]*?)\r?\n---/);
  if (!match) return {};
  const yaml = match[1];
  const result: {
    name?: string;
    description?: string;
    license?: string;
    allowedTools?: string[];
  } = {};

  for (const line of yaml.split(/\r?\n/)) {
    const colonIdx = line.indexOf(":");
    if (colonIdx === -1) continue;
    const key = line.slice(0, colonIdx).trim();
    const rawVal = line
      .slice(colonIdx + 1)
      .trim()
      .replace(/^["']|["']$/g, "");

    if (key === "name") result.name = rawVal;
    if (key === "description") result.description = rawVal;
    if (key === "license") result.license = rawVal;
    if (key === "allowed-tools" || key === "allowed_tools") {
      result.allowedTools = rawVal
        .replace(/^\[|\]$/g, "")
        .split(/[,\s]+/)
        .map((s) => s.trim())
        .filter(Boolean);
    }
  }
  return result;
}

export function buildPluginManifestJson(params: {
  name: string;
  version: string;
  description: string;
  authorName?: string;
  authorEmail?: string;
  existingJson?: string;
}): string {
  let base: Record<string, unknown> = {};
  if (params.existingJson) {
    try {
      const parsed = JSON.parse(params.existingJson);
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        base = parsed as Record<string, unknown>;
      }
    } catch {
      base = {};
    }
  }

  const next: Record<string, unknown> = {
    ...base,
    name: params.name || "meu-plugin",
    version: params.version || "1.0.0",
    description: params.description || "Plugin personalizado para Claude.",
  };

  if (params.authorName?.trim() || params.authorEmail?.trim()) {
    next.author = {
      ...(params.authorName?.trim() ? { name: params.authorName.trim() } : {}),
      ...(params.authorEmail?.trim()
        ? { email: params.authorEmail.trim() }
        : {}),
    };
  } else {
    delete next.author;
  }

  return JSON.stringify(next, null, 2) + "\n";
}

export interface PackageTemplate {
  id: string;
  kind: "skill" | "plugin";
  title: string;
  subtitle: string;
  name: string;
  description: string;
  license: string;
  version: string;
  authorName: string;
  authorEmail: string;
  allowedTools: string[];
  files: PackageFilePayload[];
}

export const PACKAGE_TEMPLATES: PackageTemplate[] = [
  {
    id: "skill-python",
    kind: "skill",
    title: "Skill com Script Python",
    subtitle: "SKILL.md + script Python executável + guia de referência",
    name: "analise-estruturada",
    description:
      "Extrai métricas, indicadores e sumários objetivos executando script Python auxiliar sobre textos ou JSON.",
    license: "MIT",
    version: "1.0.0",
    authorName: "",
    authorEmail: "",
    allowedTools: ["Read", "Bash", "Grep"],
    files: [
      {
        path: "SKILL.md",
        content: buildSkillMarkdown({
          name: "analise-estruturada",
          description:
            "Extrai métricas, indicadores e sumários objetivos executando script Python auxiliar sobre textos ou JSON.",
          license: "MIT",
          allowedTools: ["Read", "Bash", "Grep"],
          body: `# Análise Estruturada\n\n## Quando usar\nAtive esta skill quando o usuário pedir métricas quantitativas, contagem de seções, palavras-chave ou resumo estruturado de documentos.\n\n## Passo a passo\n1. Salve ou aponte o conteúdo alvo para o script \`scripts/analyze.py\`.\n2. Execute \`python scripts/analyze.py <caminho_ou_texto>\` via Bash.\n3. Consulte \`references/guide.md\` para padronizar o formato final da resposta em Português Brasileiro.`,
        }),
      },
      {
        path: "scripts/analyze.py",
        content: `#!/usr/bin/env python3
"""Script auxiliar para análise rápida de texto e métricas estruturais."""

import json
import sys
from pathlib import Path


def analyze_text(text: str) -> dict:
    lines = [line for line in text.splitlines() if line.strip()]
    words = text.split()
    headings = [line.strip() for line in lines if line.strip().startswith("#")]
    return {
        "caracteres": len(text),
        "linhas_nao_vazias": len(lines),
        "palavras": len(words),
        "titulos_markdown": headings[:20],
    }


def main() -> None:
    if len(sys.argv) < 2:
        print(json.dumps({"erro": "Informe um arquivo ou texto como argumento."}, ensure_ascii=False))
        sys.exit(1)

    target = Path(sys.argv[1])
    content = target.read_text(encoding="utf-8") if target.exists() and target.is_file() else " ".join(sys.argv[1:])
    print(json.dumps(analyze_text(content), ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()
`,
      },
      {
        path: "references/guide.md",
        content: `# Guia de Saída\n\nApresente os resultados em 3 blocos claros:\n- **Resumo Executivo**\n- **Indicadores Extraídos** (tabela)\n- **Próximos Passos Recomendados**\n`,
      },
    ],
  },
  {
    id: "skill-doc-review",
    kind: "skill",
    title: "Skill de Revisão Documental",
    subtitle: "Checklist editorial, consistência e riscos em PDF/DOCX",
    name: "revisao-documental",
    description:
      "Realiza auditoria técnica e editorial de documentos anexados verificando lacunas, inconsistências e plano de ação.",
    license: "Apache-2.0",
    version: "1.0.0",
    authorName: "",
    authorEmail: "",
    allowedTools: ["Read", "Grep"],
    files: [
      {
        path: "SKILL.md",
        content: buildSkillMarkdown({
          name: "revisao-documental",
          description:
            "Realiza auditoria técnica e editorial de documentos anexados verificando lacunas, inconsistências e plano de ação.",
          license: "Apache-2.0",
          allowedTools: ["Read", "Grep"],
          body: `# Revisão Documental\n\n## Critérios de Auditoria\nUse \`references/checklist.md\` como matriz obrigatória para avaliar:\n- Clareza de escopo e objetivos\n- Coerência entre prazos, métricas e responsáveis\n- Riscos não mitigados ou dependências implícitas\n\n## Formato de Entrega\nProduza uma tabela de achados com severidade (Alta, Média, Baixa) e sugestão prática de correção.`,
        }),
      },
      {
        path: "references/checklist.md",
        content: `# Checklist de Revisão\n\n1. **Objetivos**: Estão mensuráveis e com critério de aceite?\n2. **Riscos**: Existem contingências explícitas?\n3. **Termos e Siglas**: Todas as siglas foram definidas na primeira ocorrência?\n4. **Cronograma**: Marcos possuem datas e donos claros?\n`,
      },
    ],
  },
  {
    id: "plugin-completo",
    kind: "plugin",
    title: "Plugin Completo (Skill + Script + Comando)",
    subtitle: "Estrutura completa padrão .claude-plugin/plugin.json",
    name: "kit-missoes",
    description:
      "Plugin completo com skill analítica, script Python de apoio e comando rápido para geração de missões.",
    license: "MIT",
    version: "1.0.0",
    authorName: "Equipe Unooria GPT",
    authorEmail: "studio@exemplo.local",
    allowedTools: ["Read", "Bash"],
    files: [
      {
        path: ".claude-plugin/plugin.json",
        content: buildPluginManifestJson({
          name: "kit-missoes",
          version: "1.0.0",
          description:
            "Plugin completo com skill analítica, script Python de apoio e comando rápido para geração de missões.",
          authorName: "Equipe Unooria GPT",
          authorEmail: "studio@exemplo.local",
        }),
      },
      {
        path: "skills/planejador-missao/SKILL.md",
        content: buildSkillMarkdown({
          name: "planejador-missao",
          description:
            "Transforma briefings e documentos em planos de missão estruturados com entregas, marcos e critérios de sucesso.",
          license: "MIT",
          allowedTools: ["Read", "Bash"],
          body: `# Planejador de Missão\n\nUse o script \`scripts/format_mission.py\` quando precisar padronizar JSON de metas ou validar marcos.\n\n## Estrutura da Missão\n- Contexto & Propósito\n- Entregáveis Prioritários\n- Critérios de Verificação`,
        }),
      },
      {
        path: "skills/planejador-missao/scripts/format_mission.py",
        content: `#!/usr/bin/env python3
"""Formata e valida um resumo de missão em JSON."""

import json
import sys


def main() -> None:
    titulo = sys.argv[1] if len(sys.argv) > 1 else "Missão Padrão"
    payload = {
        "missao": titulo,
        "status": "pronta",
        "etapas": ["Diagnóstico", "Execução", "Validação"],
    }
    print(json.dumps(payload, ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()
`,
      },
      {
        path: "commands/gerar-missao.md",
        content: `---
description: Gera um plano de missão estruturado a partir do contexto atual
---

Analise os documentos anexados e o pedido do usuário usando a skill \`planejador-missao\` e entregue um plano de missão completo com marcos, responsáveis e critérios de aceite em Português Brasileiro.
`,
      },
    ],
  },
];
