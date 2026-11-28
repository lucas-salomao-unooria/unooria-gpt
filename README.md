# Chatbot Agêntico com Claude Agent SDK

Sistema completo de chatbot agêntico construído **exclusivamente com o `claude-agent-sdk` (Python)** autenticado pela **assinatura (subscription) do usuário** via Claude Code CLI — sem depender de `ANTHROPIC_API_KEY`.

A interface em **Next.js (React + TypeScript + Tailwind CSS)** segue uma estética limpa inspirada no **Google Gemini**, com alternância entre **Tema Claro** e **Tema Escuro**, streaming em tempo real de raciocínio e chamadas de ferramentas/skills, upload e extração multi-formato de documentos e um **Studio Internacional de Skills e Plugins**.

---

## Principais Recursos

- **Autenticação Exclusiva por Assinatura Claude (Pro / Max)**:
  - Sanitiza `ANTHROPIC_API_KEY` e `ANTHROPIC_AUTH_TOKEN` no boot do backend para garantir uso da sessão OAuth do `claude` CLI (`claude auth login --claudeai`).
  - Modal integrado na interface para diagnóstico do CLI, login no navegador com atualização automática de status e desconexão.
- **Upload e Extração Multi-formato de Documentos**:
  - Suporta **`.docx`** (parágrafos, títulos e tabelas convertidas em Markdown), **`.pdf`** (extração página a página), **`.html` / `.htm`** (limpeza de scripts/estilos e conversão para Markdown), **`.md`** e **`.txt`**.
  - Drag-and-drop direto no chat, chips clicáveis no composer para inspecionar o texto extraído e gaveta lateral de biblioteca de documentos.
  - Os documentos são preparados automaticamente no workspace da conversa para leitura direta, busca (`Read`, `Grep`) ou processamento por scripts das Skills ativas.
- **Studio de Skills e Plugins no Padrão Internacional**:
  - **Agent Skills Open Standard**: diretórios contendo `SKILL.md` com frontmatter YAML (`name` em kebab-case, `description`, `license`, `allowed-tools`, etc.), `scripts/` (Python, Shell, PowerShell, JS/TS), `references/` e `assets/`, sincronizados automaticamente para `backend/data/agent_workspace/.claude/skills/`.
  - **Claude Code Plugins Standard**: diretórios contendo `.claude-plugin/plugin.json` e pastas planas na raiz (`skills/`, `commands/`, `agents/`, `scripts/`, `hooks/`, `.mcp.json`), carregados dinamicamente via `ClaudeAgentOptions(plugins=[{"type": "local", "path": ...}])`.
  - **Montar, Cadastrar, Subir, Validar e Exportar**:
    - Templates prontos para criar Skills com script Python, Skills de revisão documental ou Plugins completos.
    - Árvore de arquivos interativa e editor de código/markdown em fonte monoespaçada.
    - Upload de pacotes **`.zip`**, arquivos soltos (`.md` + scripts) ou pastas inteiras (`webkitdirectory`) com proteção anti *Path Traversal / Zip Slip*.
    - Validação dupla (regras estruturais + `claude plugin validate --json`) e exportação em `.zip`.
  - **Exemplos pré-carregados (Seeds)**:
    - Skill `document-insights` (com `scripts/doc_stats.py`)
    - Plugin `mission-toolkit` (com skill `structured-report`, script `format_report.py`, comando `/relatorio` e agente `analista-chefe`)
- **Streaming Agêntico e Rastro de Execução**:
  - SSE em tempo real (`thinking_delta`, `text_delta`, `tool_use`, `tool_result`, `done`) com suporte a interrupção imediata (`POST /api/chat/{conv_id}/stop`) e continuidade de sessão (`resume`).

---

## Estrutura do Projeto

```text
gerador de missoes/
├── backend/                  # FastAPI + SQLite + claude-agent-sdk (gerenciado via uv)
│   ├── app/
│   │   ├── main.py
│   │   ├── config.py
│   │   ├── database.py
│   │   ├── schemas.py
│   │   ├── routers/          # auth, documents, registry, conversations
│   │   └── services/         # auth_service, document_service, registry_service, agent_service
│   └── tests/                # Suíte pytest (11 testes automatizados)
├── frontend/                 # Next.js App Router + TypeScript + Tailwind CSS
│   └── src/
│       ├── app/
│       ├── lib/
│       └── components/       # Sidebar, ChatArea, Composer, SkillsPluginsStudio, DocumentsDrawer, SubscriptionModal
├── start.ps1                 # Script PowerShell para subir backend + frontend
└── README.md
```

---

## Pré-requisitos

- **Python 3.12+** e **`uv`**
- **Node.js 20+** e **`npm`**
- **Claude Code CLI (`claude`)** instalado e autenticado com sua conta Claude (`claude auth login --claudeai`)

---

## Como Executar

### Opção 1 — Script único (PowerShell no Windows)

```powershell
.\start.ps1
```

Ou para abrir Backend e Frontend em janelas separadas:

```powershell
.\start.ps1 -SeparateWindows
```

Acesse:
- **Interface Web**: http://localhost:3000
- **API & Swagger**: http://127.0.0.1:8000/docs

### Opção 2 — Execução manual por serviço

**Backend (`http://127.0.0.1:8000`):**
```powershell
cd backend
uv sync
uv run uvicorn app.main:app --host 127.0.0.1 --port 8000 --reload
```

**Frontend (`http://localhost:3000`):**
```powershell
cd frontend
npm install
npm run dev -- --port 3000
```

---

## Verificação e Testes

**Testes do Backend (`pytest`):**
```powershell
cd backend
uv run pytest -v
```

**Lint e Build do Frontend:**
```powershell
cd frontend
npm run lint
npm run build
```

---

## Deploy (Cloud Run — dev)

Publicado em **https://entreredes-dev.unooria.com/unooriagpt**.

| Peça | Onde |
|------|------|
| Frontend | Cloud Run `unooria-gpt-frontend-dev` (Next com `basePath=/unooriagpt`) |
| Backend | Cloud Run `unooria-gpt-backend-dev`, atrás de `/unooriagpt/backend` (o LB remove o prefixo) |
| Banco | Database `unooria_gpt` na instância Cloud SQL da plataforma (IP privado) |
| Dados (`backend/data`, `/app/data` no contêiner) | Bucket GCS montado no contêiner: token da assinatura, documentos, skills, plugins e workspace |

- **Infra**: Terraform da Fundação Plataforma Unooria (`unooria_gpt.tf`): serviços, variáveis de ambiente, segredos, banco, bucket e rotas do load balancer.
- **CI/CD** (`.github/workflows/deploy.yml`): cada push na `main` gera as duas imagens, publica no Artifact Registry e faz `gcloud run deploy`, trocando só a imagem. A autenticação é por Workload Identity Federation (sem chave).
- **Login**: Google OAuth restrito a `@unooria.com`. Redirect URI: `https://entreredes-dev.unooria.com/unooriagpt/backend/api/auth/google/callback`.
- **Assinatura Claude**: depois do primeiro deploy, gere o token com `claude setup-token` e cole na tela **Assinatura** da aplicação. O token fica no bucket e sobrevive a novas revisões.
