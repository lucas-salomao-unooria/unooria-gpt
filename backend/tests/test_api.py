"""Testes de integração e contrato REST para o backend do Gerador de Missões."""

from __future__ import annotations

import io
import json
import os
import subprocess
import sys
import wave
import zipfile
from pathlib import Path
from typing import Any

import pytest
from claude_agent_sdk import (
    AssistantMessage,
    ResultMessage,
    StreamEvent,
    SystemMessage,
    TextBlock,
    ThinkingBlock,
    ToolResultBlock,
    ToolUseBlock,
    UserMessage,
)
from docx import Document as DocxDocument
from fastapi.testclient import TestClient
from reportlab.pdfgen import canvas

from app import config, database
from app.main import app
from app.schemas import AuthStatusResponse
from app.services import (
    agent_service,
    artifact_service,
    audio_service,
    auth_service,
    design_service,
    github_registry_service,
    jwt_auth_service,
    mcp_service,
    registry_service,
)


@pytest.fixture()
def isolated_env(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Path:
    """Isola DATA_DIR e todos os subdiretórios em ``tmp_path`` para cada teste."""
    data_dir = tmp_path / "data"
    monkeypatch.setattr(config, "DATA_DIR", data_dir)
    monkeypatch.setattr(config, "DB_PATH", data_dir / "app.db")
    monkeypatch.setattr(config, "SUBSCRIPTION_TOKEN_PATH", data_dir / "subscription_token.json")
    monkeypatch.setattr(config, "DOCUMENTS_DIR", data_dir / "documents")
    monkeypatch.setattr(config, "SKILLS_STORE_DIR", data_dir / "skills_store")
    monkeypatch.setattr(config, "PLUGINS_STORE_DIR", data_dir / "plugins_store")
    monkeypatch.setattr(config, "AGENT_WORKSPACE_DIR", data_dir / "agent_workspace")
    monkeypatch.setenv("DATABASE_URL", f"sqlite:///{data_dir / 'app.db'}")
    monkeypatch.setenv("JWT_SECRET_KEY", "test-secret-key-for-pytest-32chars!")
    monkeypatch.setenv("AUTH_REQUIRED", "true")
    monkeypatch.delenv("PG_SEARCH_PATH", raising=False)
    return data_dir


@pytest.fixture()
def client(isolated_env: Path) -> TestClient:
    """Retorna TestClient autenticado com JWT e ciclo lifespan executado sobre ambiente isolado."""
    with TestClient(app) as test_client:
        admin_user = database.get_default_org_user()
        token = jwt_auth_service.create_access_token(admin_user)
        test_client.headers.update({"Authorization": f"Bearer {token}"})
        yield test_client


def _auth_as(user_id: str) -> dict[str, str]:
    """Cabeçalho de autenticação JWT de um membro (cada pessoa age como ela mesma)."""
    user = database.get_org_user(user_id)
    assert user is not None
    return {"Authorization": f"Bearer {jwt_auth_service.create_access_token(user)}"}


def _make_docx_bytes() -> bytes:
    doc = DocxDocument()
    doc.add_heading("Plano de Missão", level=1)
    doc.add_paragraph("Objetivo principal da operação.")
    doc.add_heading("Cronograma", level=2)
    table = doc.add_table(rows=2, cols=2)
    table.cell(0, 0).text = "Fase"
    table.cell(0, 1).text = "Status"
    table.cell(1, 0).text = "Descoberta"
    table.cell(1, 1).text = "Concluída"
    buf = io.BytesIO()
    doc.save(buf)
    return buf.getvalue()


def _make_pdf_bytes() -> bytes:
    buf = io.BytesIO()
    c = canvas.Canvas(buf)
    c.drawString(72, 750, "Relatorio confidencial da missao Alpha")
    c.showPage()
    c.drawString(72, 750, "Segunda pagina com indicadores")
    c.showPage()
    c.save()
    return buf.getvalue()


def _parse_sse_lines(raw_text: str) -> list[dict[str, Any]]:
    events: list[dict[str, Any]] = []
    for line in raw_text.splitlines():
        line = line.strip()
        if line.startswith("data: "):
            events.append(json.loads(line[6:]))
    return events


def test_health_and_env_sanitization(client: TestClient, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("ANTHROPIC_API_KEY", "sk-ant-fake")
    monkeypatch.setenv("ANTHROPIC_AUTH_TOKEN", "tok-fake")
    config.sanitize_claude_env()
    assert "ANTHROPIC_API_KEY" not in os.environ
    assert "ANTHROPIC_AUTH_TOKEN" not in os.environ

    res = client.get("/api/health")
    assert res.status_code == 200
    assert res.json() == {"status": "ok", "sdk": "claude-agent-sdk"}


def test_auth_status_parses_json_even_on_exit_1(client: TestClient, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(auth_service, "_resolve_cli_path", lambda: "claude")

    async def fake_run(args: list[str], timeout: float = 10.0) -> tuple[int, str, str]:
        if args == ["--version"]:
            return 0, "2.1.299 (Claude Code)", ""
        if args == ["auth", "status", "--json"]:
            return 1, json.dumps({
                "loggedIn": False,
                "authMethod": "none",
                "apiProvider": "firstParty",
            }), ""
        return 0, "", ""

    monkeypatch.setattr(auth_service, "_run_cli_capture", fake_run)
    res = client.get("/api/auth/status")
    assert res.status_code == 200
    body = res.json()
    assert body["logged_in"] is False
    assert body["auth_method"] == "none"
    assert body["api_provider"] == "firstParty"
    assert body["cli_available"] is True
    assert body["cli_version"] == "2.1.299 (Claude Code)"


def test_documents_upload_all_formats_and_crud(client: TestClient) -> None:
    # 1. TXT
    r_txt = client.post(
        "/api/documents/upload",
        files={"file": ("notas.txt", "Linha um\nLinha dois".encode("utf-8"), "text/plain")},
    )
    assert r_txt.status_code == 201
    txt_id = r_txt.json()["id"]

    # 2. MD
    r_md = client.post(
        "/api/documents/upload",
        files={"file": ("briefing.md", "# Título\n\nConteúdo em Markdown.".encode("utf-8"), "text/markdown")},
    )
    assert r_md.status_code == 201

    # 3. HTML (deve remover script/style)
    html_payload = (
        "<html><head><style>body{color:red}</style><script>alert(1)</script></head>"
        "<body><h1>Visão Geral</h1><p>Texto limpo.</p><noscript>Sem JS</noscript></body></html>"
    )
    r_html = client.post(
        "/api/documents/upload",
        files={"file": ("pagina.html", html_payload.encode("utf-8"), "text/html")},
    )
    assert r_html.status_code == 201
    html_detail = client.get(f"/api/documents/{r_html.json()['id']}").json()
    assert "# Visão Geral" in html_detail["extracted_text"]
    assert "Texto limpo." in html_detail["extracted_text"]
    assert "alert(1)" not in html_detail["extracted_text"]
    assert "color:red" not in html_detail["extracted_text"]

    # 4. DOCX (headings + tabela Markdown)
    r_docx = client.post(
        "/api/documents/upload",
        files={
            "file": (
                "missao.docx",
                _make_docx_bytes(),
                "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
            )
        },
    )
    assert r_docx.status_code == 201
    docx_detail = client.get(f"/api/documents/{r_docx.json()['id']}").json()
    assert "# Plano de Missão" in docx_detail["extracted_text"]

    # Arquivo original, como foi enviado (para o visualizador)
    raw_docx = client.get(f"/api/documents/{r_docx.json()['id']}/raw")
    assert raw_docx.status_code == 200
    assert raw_docx.content == _make_docx_bytes()
    assert raw_docx.headers["content-type"].startswith(
        "application/vnd.openxmlformats-officedocument.wordprocessingml.document"
    )
    assert raw_docx.headers["content-disposition"].startswith("inline")
    raw_html = client.get(f"/api/documents/{r_html.json()['id']}/raw?download=1")
    assert raw_html.status_code == 200
    assert "<script>alert(1)</script>" in raw_html.text
    assert raw_html.headers["content-disposition"].startswith("attachment")
    assert "sandbox" in raw_html.headers["content-security-policy"]
    assert client.get("/api/documents/inexistente/raw").status_code == 404
    assert "## Cronograma" in docx_detail["extracted_text"]
    assert "| Fase | Status |" in docx_detail["extracted_text"]
    assert "| Descoberta | Concluída |" in docx_detail["extracted_text"]

    # 5. PDF (extração página a página)
    r_pdf = client.post(
        "/api/documents/upload",
        files={"file": ("relatorio.pdf", _make_pdf_bytes(), "application/pdf")},
    )
    assert r_pdf.status_code == 201
    pdf_detail = client.get(f"/api/documents/{r_pdf.json()['id']}").json()
    assert "## Página 1" in pdf_detail["extracted_text"]
    assert "Relatorio confidencial da missao Alpha" in pdf_detail["extracted_text"]
    assert "## Página 2" in pdf_detail["extracted_text"]

    # 6. Formato rejeitado
    r_bad = client.post(
        "/api/documents/upload",
        files={"file": ("script.exe", b"MZ", "application/octet-stream")},
    )
    assert r_bad.status_code == 400

    # Listagem e exclusão
    r_list = client.get("/api/documents")
    assert r_list.status_code == 200
    assert len(r_list.json()) == 5

    r_del = client.delete(f"/api/documents/{txt_id}")
    assert r_del.status_code == 200
    assert client.get(f"/api/documents/{txt_id}").status_code == 404


def test_seeds_and_doc_stats_script(client: TestClient, tmp_path: Path) -> None:
    skills = client.get("/api/skills").json()
    assert any(s["name"] == "document-insights" and s["enabled"] is True for s in skills)

    # Verifica sincronização no workspace do agente
    workspace_skill = config.AGENT_WORKSPACE_DIR / ".claude" / "skills" / "document-insights" / "SKILL.md"
    assert workspace_skill.is_file()

    # Executa o script seed doc_stats.py em um Markdown real
    sample_md = tmp_path / "amostra.md"
    sample_md.write_text(
        "# Título Principal\n\nMissão estratégia missão dados.\n\n| ColA | ColB |\n| --- | --- |\n| 1 | 2 |\n",
        encoding="utf-8",
    )
    script_path = config.SKILLS_STORE_DIR / "document-insights" / "scripts" / "doc_stats.py"
    proc = subprocess.run(
        [sys.executable, str(script_path), str(sample_md)],
        capture_output=True,
        text=True,
        check=True,
    )
    stats = json.loads(proc.stdout)
    assert stats["headings_count"] == 1
    assert stats["tables_count"] == 1
    assert stats["word_count"] > 0
    assert any(item["word"] == "missão" for item in stats["top_words"])

    plugins = client.get("/api/plugins").json()
    assert any(p["name"] == "mission-toolkit" and p["enabled"] is True for p in plugins)
    toolkit = client.get("/api/plugins/mission-toolkit").json()
    assert toolkit["components"]["skills"] >= 1
    assert toolkit["components"]["commands"] >= 1
    assert toolkit["components"]["agents"] >= 1


def test_skills_crud_toggle_validate_export(client: TestClient) -> None:
    # Create
    res = client.post(
        "/api/skills",
        json={
            "name": "analise-risco",
            "description": "Identifica riscos operacionais em documentos.",
            "instructions": "# Análise de Risco\n\nListe os riscos por severidade.",
            "allowed_tools": ["Read", "Grep"],
            "files": [{"path": "references/matriz.md", "content": "| Risco | Impacto |\n| --- | --- |"}],
        },
    )
    assert res.status_code == 201
    assert res.json()["name"] == "analise-risco"
    assert (config.AGENT_WORKSPACE_DIR / ".claude" / "skills" / "analise-risco" / "SKILL.md").is_file()

    # Validate
    val = client.post("/api/skills/analise-risco/validate")
    assert val.status_code == 200
    assert val.json()["valid"] is True

    # Update
    upd = client.put(
        "/api/skills/analise-risco",
        json={"description": "Identifica e classifica riscos operacionais."},
    )
    assert upd.status_code == 200
    assert "classifica" in upd.json()["description"]

    # Toggle off -> remove do .claude/skills/
    tog = client.patch("/api/skills/analise-risco/toggle", json={"enabled": False})
    assert tog.status_code == 200
    assert tog.json()["enabled"] is False
    assert not (config.AGENT_WORKSPACE_DIR / ".claude" / "skills" / "analise-risco").exists()

    # Toggle on -> restaura em .claude/skills/
    tog2 = client.patch("/api/skills/analise-risco/toggle")
    assert tog2.status_code == 200
    assert tog2.json()["enabled"] is True
    assert (config.AGENT_WORKSPACE_DIR / ".claude" / "skills" / "analise-risco" / "SKILL.md").is_file()

    # Export ZIP
    exp = client.get("/api/skills/analise-risco/export")
    assert exp.status_code == 200
    assert exp.headers["content-type"] == "application/zip"
    with zipfile.ZipFile(io.BytesIO(exp.content)) as zf:
        names = zf.namelist()
        assert "analise-risco/SKILL.md" in names
        assert "analise-risco/references/matriz.md" in names

    # Delete
    d = client.delete("/api/skills/analise-risco")
    assert d.status_code == 200
    assert not (config.AGENT_WORKSPACE_DIR / ".claude" / "skills" / "analise-risco").exists()


def test_plugins_crud_toggle_validate_export(client: TestClient) -> None:
    res = client.post(
        "/api/plugins",
        json={
            "name": "campo-ops",
            "version": "1.2.0",
            "description": "Plugin de operações de campo.",
            "author": {"name": "Equipe Ops"},
            "files": {
                "commands/checklist.md": "---\ndescription: Gera checklist\n---\nCrie um checklist.",
                "agents/auditor.md": "---\nname: auditor\ndescription: Revisa conformidade.\n---\nAudite.",
            },
        },
    )
    assert res.status_code == 201
    assert res.json()["components"]["commands"] == 1
    assert res.json()["components"]["agents"] == 1

    # Tentativa de colocar skills dentro de .claude-plugin deve falhar
    bad = client.post(
        "/api/plugins",
        json={
            "name": "plugin-invalido",
            "version": "1.0.0",
            "description": "Inválido",
            "files": {".claude-plugin/skills/x/SKILL.md": "---\nname: x\ndescription: x\n---\n"},
        },
    )
    assert bad.status_code == 400

    # Validate
    val = client.post("/api/plugins/campo-ops/validate")
    assert val.status_code == 200
    assert val.json()["valid"] is True

    # Update + Toggle + Export + Delete
    upd = client.put("/api/plugins/campo-ops", json={"version": "1.3.0"})
    assert upd.status_code == 200
    assert upd.json()["version"] == "1.3.0"

    tog = client.patch("/api/plugins/campo-ops/toggle")
    assert tog.status_code == 200
    assert tog.json()["enabled"] is False

    exp = client.get("/api/plugins/campo-ops/export")
    assert exp.status_code == 200
    with zipfile.ZipFile(io.BytesIO(exp.content)) as zf:
        assert "campo-ops/.claude-plugin/plugin.json" in zf.namelist()
        assert "campo-ops/commands/checklist.md" in zf.namelist()

    assert client.delete("/api/plugins/campo-ops").status_code == 200


def test_registry_upload_zip_and_loose_files(client: TestClient) -> None:
    # 1. Upload .zip de skill com pasta raiz única
    skill_zip = io.BytesIO()
    with zipfile.ZipFile(skill_zip, "w") as zf:
        zf.writestr(
            "minha-skill-zip/SKILL.md",
            "---\nname: minha-skill-zip\ndescription: Skill empacotada via ZIP.\n---\n\n# Instruções\nFaça X.\n",
        )
        zf.writestr("minha-skill-zip/scripts/helper.py", "print('ok')\n")

    r_zip_skill = client.post(
        "/api/registry/upload",
        files=[("files", ("minha-skill-zip.zip", skill_zip.getvalue(), "application/zip"))],
    )
    assert r_zip_skill.status_code == 201
    assert r_zip_skill.json()["kind"] == "skill"
    assert r_zip_skill.json()["name"] == "minha-skill-zip"
    assert r_zip_skill.json()["validation"]["valid"] is True
    assert "scripts/helper.py" in r_zip_skill.json()["files"]

    # 2. Upload .zip de plugin
    plugin_zip = io.BytesIO()
    with zipfile.ZipFile(plugin_zip, "w") as zf:
        zf.writestr(
            "pacote-plugin/.claude-plugin/plugin.json",
            json.dumps({
                "name": "pacote-plugin",
                "version": "0.5.0",
                "description": "Plugin via ZIP",
                "author": {"name": "Teste"},
            }),
        )
        zf.writestr("pacote-plugin/commands/run.md", "---\ndescription: Executa\n---\nRode.")

    r_zip_plugin = client.post(
        "/api/registry/upload",
        files=[("files", ("pacote-plugin.zip", plugin_zip.getvalue(), "application/zip"))],
    )
    assert r_zip_plugin.status_code == 201
    assert r_zip_plugin.json()["kind"] == "plugin"
    assert r_zip_plugin.json()["name"] == "pacote-plugin"
    assert r_zip_plugin.json()["validation"]["valid"] is True

    # 3. Upload múltiplo: .md solto (não SKILL.md, sem frontmatter) + .py solto
    r_loose = client.post(
        "/api/registry/upload",
        files=[
            ("files", ("Guia Operacional.md", "# Guia Operacional\n\nSiga estes passos.".encode("utf-8"), "text/markdown")),
            ("files", ("coletor.py", "print('coletando')\n".encode("utf-8"), "text/x-python")),
        ],
    )
    assert r_loose.status_code == 201
    body = r_loose.json()
    assert body["kind"] == "skill"
    assert body["name"] == "guia-operacional"
    assert "SKILL.md" in body["files"]
    assert "scripts/coletor.py" in body["files"]
    assert body["validation"]["valid"] is True


def test_chat_stream_requires_auth_when_logged_out(
    client: TestClient,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    async def fake_auth_status() -> AuthStatusResponse:
        return AuthStatusResponse(
            logged_in=False,
            auth_method="none",
            api_provider="firstParty",
            cli_available=True,
            cli_version="2.1.299",
        )

    monkeypatch.setattr(auth_service, "get_auth_status", fake_auth_status)

    res = client.post("/api/chat/stream", json={"message": "Olá, analise este plano."})
    assert res.status_code == 200
    events = _parse_sse_lines(res.text)
    assert len(events) == 1
    assert events[0]["type"] == "error"
    assert events[0]["code"] == "AUTH_REQUIRED"


def test_conversations_and_chat_stream_mocked_sdk(
    client: TestClient,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    async def fake_auth_status() -> AuthStatusResponse:
        return AuthStatusResponse(
            logged_in=True,
            auth_method="claude.ai",
            api_provider="firstParty",
            email="usuario@exemplo.com",
            subscription_type="max",
            cli_available=True,
            cli_version="2.1.299",
        )

    monkeypatch.setattr(auth_service, "get_auth_status", fake_auth_status)

    # Faz upload de documento para anexar à conversa
    r_doc = client.post(
        "/api/documents/upload",
        files={"file": ("dados.md", "# Dados\n\nIndicador chave: 99%.".encode("utf-8"), "text/markdown")},
    )
    assert r_doc.status_code == 201
    doc_id = r_doc.json()["id"]

    # Cria conversa via API
    r_conv = client.post("/api/conversations", json={"title": "Missão Teste", "model": "claude-sonnet-5"})
    assert r_conv.status_code == 201
    conv_id = r_conv.json()["id"]

    captured_queries: list[str] = []
    captured_options: list[Any] = []

    class FakeClaudeSDKClient:
        def __init__(self, options: Any = None, **kwargs: Any) -> None:
            captured_options.append(options)

        async def __aenter__(self) -> "FakeClaudeSDKClient":
            return self

        async def __aexit__(self, exc_type: Any, exc_val: Any, exc_tb: Any) -> bool:
            return False

        async def query(self, prompt: str, session_id: str = "default") -> None:
            captured_queries.append(prompt)

        async def receive_response(self):
            yield SystemMessage(subtype="init", data={"session_id": "sess-123"})
            # Thinking e Text via StreamEvent + AssistantMessage completo (não deve duplicar!)
            yield StreamEvent(
                uuid="ev1",
                session_id="sess-123",
                event={"type": "content_block_delta", "delta": {"type": "thinking_delta", "thinking": "Analisando..."}},
            )
            yield StreamEvent(
                uuid="ev2",
                session_id="sess-123",
                event={"type": "content_block_delta", "delta": {"type": "text_delta", "text": "Resumo "}},
            )
            yield StreamEvent(
                uuid="ev3",
                session_id="sess-123",
                event={"type": "content_block_delta", "delta": {"type": "text_delta", "text": "pronto."}},
            )
            yield AssistantMessage(
                content=[
                    ThinkingBlock(thinking="Analisando...", signature="sig1"),
                    TextBlock(text="Resumo pronto."),
                    ToolUseBlock(id="tool-1", name="Read", input={"file_path": "dados.md"}),
                ],
                model="claude-sonnet-5",
                session_id="sess-123",
            )
            yield UserMessage(
                content=[ToolResultBlock(tool_use_id="tool-1", content="Indicador chave: 99%.", is_error=False)],
            )
            yield ResultMessage(
                subtype="success",
                duration_ms=100,
                duration_api_ms=80,
                is_error=False,
                num_turns=1,
                session_id="sess-123",
                result="Resumo pronto.",
            )

        async def interrupt(self) -> None:
            return None

    monkeypatch.setattr(agent_service, "ClaudeSDKClient", FakeClaudeSDKClient)

    res = client.post(
        "/api/chat/stream",
        json={
            "conversation_id": conv_id,
            "message": "Resuma o documento.",
            "document_ids": [doc_id],
        },
    )
    assert res.status_code == 200
    events = _parse_sse_lines(res.text)
    types = [e["type"] for e in events]
    assert "thinking_delta" in types
    assert "text_delta" in types
    assert "tool_use" in types
    assert "tool_result" in types
    assert types[-1] == "done"

    # Garante que não houve duplicação de texto nem de thinking
    text_joined = "".join(e["delta"] for e in events if e["type"] == "text_delta")
    thinking_joined = "".join(e["delta"] for e in events if e["type"] == "thinking_delta")
    assert text_joined == "Resumo pronto."
    assert thinking_joined == "Analisando..."

    # Verifica prompt com documento embutido e arquivo staged no workspace
    assert "Indicador chave: 99%." in captured_queries[0]
    staged_dir = config.AGENT_WORKSPACE_DIR / "conversations" / conv_id / "documents"
    assert any(p.name.endswith("dados.md.extracted.md") for p in staged_dir.iterdir())

    # Verifica persistência no SQLite
    detail = client.get(f"/api/conversations/{conv_id}").json()
    assert detail["claude_session_id"] == "sess-123"
    assert len(detail["messages"]) == 2
    assert detail["messages"][0]["role"] == "user"
    assert detail["messages"][1]["role"] == "assistant"
    assert detail["messages"][1]["content"] == "Resumo pronto."
    assert detail["messages"][1]["thinking"] == "Analisando..."
    assert detail["messages"][1]["tool_calls"][0]["status"] == "completed"

    # Atualiza título e verifica stop quando ocioso + delete
    patch_res = client.patch(f"/api/conversations/{conv_id}", json={"title": "Missão Atualizada"})
    assert patch_res.status_code == 200
    assert patch_res.json()["title"] == "Missão Atualizada"

    stop_res = client.post(f"/api/chat/{conv_id}/stop")
    assert stop_res.status_code == 200
    assert stop_res.json()["stopped"] is False

    del_res = client.delete(f"/api/conversations/{conv_id}")
    assert del_res.status_code == 200
    assert client.get(f"/api/conversations/{conv_id}").status_code == 404


def test_registry_blocks_path_traversal_and_zip_slip(client: TestClient) -> None:
    # Path traversal via JSON create
    r_bad = client.post(
        "/api/skills",
        json={
            "name": "skill-segura",
            "description": "Teste de segurança",
            "files": [{"path": "../../etc/passwd", "content": "x"}],
        },
    )
    assert r_bad.status_code == 400

    # Zip-slip via /api/registry/upload
    evil_zip = io.BytesIO()
    with zipfile.ZipFile(evil_zip, "w") as zf:
        zf.writestr("../../fora.txt", "conteudo malicioso")
    r_zip = client.post(
        "/api/registry/upload",
        files=[("files", ("evil.zip", evil_zip.getvalue(), "application/zip"))],
    )
    assert r_zip.status_code == 400


@pytest.mark.asyncio
async def test_stop_active_conversation_calls_interrupt(
    client: TestClient,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    r_conv = client.post("/api/conversations", json={"title": "Interrupção"})
    conv_id = r_conv.json()["id"]

    class DummyClient:
        def __init__(self) -> None:
            self.interrupted = False

        async def interrupt(self) -> None:
            self.interrupted = True

    dummy = DummyClient()
    monkeypatch.setitem(agent_service.ACTIVE_CLIENTS, conv_id, dummy)
    res = client.post(f"/api/chat/{conv_id}/stop")
    assert res.status_code == 200
    assert res.json()["stopped"] is True
    assert dummy.interrupted is True


def test_subscription_token_rejects_api_key_and_saves_oauth_token(
    client: TestClient,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    r_bad = client.post("/api/auth/token", json={"oauth_token": "sk-ant-api03-forbidden"})
    assert r_bad.status_code == 400
    assert "assinatura" in r_bad.json()["detail"].lower()

    monkeypatch.setattr(auth_service, "_resolve_cli_path", lambda: "claude")

    async def fake_run(args: list[str], timeout: float = 10.0) -> tuple[int, str, str]:
        if args == ["--version"]:
            return 0, "2.1.299 (Claude Code)", ""
        if args == ["auth", "status", "--json"]:
            has_token = bool(os.environ.get("CLAUDE_CODE_OAUTH_TOKEN"))
            return (0 if has_token else 1), json.dumps({
                "loggedIn": has_token,
                "authMethod": "oauth_token" if has_token else "none",
                "apiProvider": "firstParty",
            }), ""
        return 0, "", ""

    monkeypatch.setattr(auth_service, "_run_cli_capture", fake_run)
    r_ok = client.post("/api/auth/token", json={"oauth_token": "sk-ant-oat01-valid-token"})
    assert r_ok.status_code == 200
    assert r_ok.json()["logged_in"] is True
    assert r_ok.json()["auth_method"] == "oauth_token"
    assert config.load_saved_oauth_token() == "sk-ant-oat01-valid-token"

    # Logout deve limpar token salvo e encerrar processos pendentes
    class DummyProc:
        def __init__(self) -> None:
            self.terminated = False

        def poll(self) -> None:
            return None

        def terminate(self) -> None:
            self.terminated = True

        def wait(self, timeout: float = 1.5) -> int:
            return 0

    dummy_proc = DummyProc()
    auth_service._login_procs().append(dummy_proc)  # type: ignore[arg-type]
    r_logout = client.post("/api/auth/logout")
    assert r_logout.status_code == 200
    assert dummy_proc.terminated is True
    assert config.load_saved_oauth_token() is None


def test_artifacts_crud_raw_docx_and_backfill(client: TestClient) -> None:
    # 1. Criação via POST
    r_create = client.post(
        "/api/artifacts",
        json={
            "title": "Dashboard Missão",
            "filename": "painel.html",
            "content": "<h1>Painel</h1><p>Online</p>",
        },
    )
    assert r_create.status_code == 201
    art = r_create.json()
    art_id = art["id"]
    assert art["artifact_type"] == "html"
    assert art["language"] == "html"
    assert art["raw_url"] == f"/api/artifacts/{art_id}/raw"
    assert art["is_binary"] is False
    assert "<h1>Painel</h1>" in art["content"]

    # 2. GET detail e GET raw (inline e attachment)
    r_detail = client.get(f"/api/artifacts/{art_id}")
    assert r_detail.status_code == 200
    assert r_detail.json()["title"] == "Dashboard Missão"

    r_inline = client.get(f"/api/artifacts/{art_id}/raw")
    assert r_inline.status_code == 200
    assert "text/html" in r_inline.headers["content-type"]
    assert r_inline.headers["content-disposition"].startswith("inline;")
    assert "<h1>Painel</h1>" in r_inline.text

    r_dl = client.get(f"/api/artifacts/{art_id}/raw?download=1")
    assert r_dl.status_code == 200
    assert r_dl.headers["content-disposition"].startswith("attachment;")

    # 3. PUT atualização
    r_put = client.put(
        f"/api/artifacts/{art_id}",
        json={"title": "Dashboard v2", "content": "<h1>Painel v2</h1>"},
    )
    assert r_put.status_code == 200
    assert r_put.json()["title"] == "Dashboard v2"
    assert r_put.json()["content"] == "<h1>Painel v2</h1>"

    # 4. DOCX registrado no workspace deve extrair Markdown no GET /{id}
    docx_path = config.AGENT_WORKSPACE_DIR / "relatorio_final.docx"
    docx_path.write_bytes(_make_docx_bytes())
    docx_art = artifact_service.register_artifact_from_file(docx_path)
    r_docx = client.get(f"/api/artifacts/{docx_art.id}")
    assert r_docx.status_code == 200
    docx_body = r_docx.json()
    assert docx_body["artifact_type"] == "document"
    assert docx_body["is_binary"] is False
    assert "# Plano de Missão" in docx_body["content"]
    assert "| Fase | Status |" in docx_body["content"]

    # 5. Backfill: arquivo solto na raiz (ex: cobrinha.html) e Write em mensagem antiga
    r_conv = client.post("/api/conversations", json={"title": "Conversa Legada"})
    conv_id = r_conv.json()["id"]

    script_file = config.AGENT_WORKSPACE_DIR / "conversations" / conv_id / "artifacts" / "analise.py"
    script_file.parent.mkdir(parents=True, exist_ok=True)
    script_file.write_text("print('ok')\n", encoding="utf-8")

    database.add_message(
        msg_id="msg-legacy-write",
        conversation_id=conv_id,
        role="assistant",
        content="Arquivo criado.",
        tool_calls=[
            {
                "id": "tc-1",
                "name": "Write",
                "input": {"file_path": f"conversations/{conv_id}/artifacts/analise.py"},
                "status": "completed",
            }
        ],
    )

    cobrinha_path = config.AGENT_WORKSPACE_DIR / "cobrinha.html"
    cobrinha_path.write_text("<html><body>Cobrinha</body></html>", encoding="utf-8")

    registered = artifact_service.backfill_artifacts_from_workspace()
    assert registered >= 2

    all_arts = client.get("/api/artifacts").json()
    filenames = {a["filename"] for a in all_arts}
    assert "analise.py" in filenames
    assert "cobrinha.html" in filenames

    conv_arts = client.get(f"/api/artifacts?conversation_id={conv_id}").json()
    assert any(a["filename"] == "analise.py" for a in conv_arts)

    # 6. DELETE remove do banco e do disco
    r_del = client.delete(f"/api/artifacts/{art_id}")
    assert r_del.status_code == 200
    assert client.get(f"/api/artifacts/{art_id}").status_code == 404


def test_chat_stream_emits_artifact_event_on_write(
    client: TestClient,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    async def fake_auth_status() -> AuthStatusResponse:
        return AuthStatusResponse(
            logged_in=True,
            auth_method="claude.ai",
            api_provider="firstParty",
            cli_available=True,
        )

    monkeypatch.setattr(auth_service, "get_auth_status", fake_auth_status)

    r_conv = client.post("/api/conversations", json={"title": "Gerar HTML"})
    conv_id = r_conv.json()["id"]
    target_rel = f"conversations/{conv_id}/artifacts/jogo.html"

    class FakeWriteSDKClient:
        def __init__(self, options: Any = None, **kwargs: Any) -> None:
            self.options = options

        async def __aenter__(self) -> "FakeWriteSDKClient":
            return self

        async def __aexit__(self, exc_type: Any, exc_val: Any, exc_tb: Any) -> bool:
            return False

        async def query(self, prompt: str, session_id: str = "default") -> None:
            return None

        async def receive_response(self):
            out_file = config.AGENT_WORKSPACE_DIR / target_rel
            out_file.parent.mkdir(parents=True, exist_ok=True)
            out_file.write_text("<!doctype html><h1>Jogo</h1>", encoding="utf-8")

            yield SystemMessage(subtype="init", data={"session_id": "sess-art-1"})
            yield AssistantMessage(
                content=[
                    TextBlock(text="Criei o jogo em HTML."),
                    ToolUseBlock(id="tw-1", name="Write", input={"file_path": target_rel}),
                ],
                model="claude-sonnet-5",
                session_id="sess-art-1",
            )
            yield UserMessage(
                content=[ToolResultBlock(tool_use_id="tw-1", content="File written", is_error=False)],
            )
            yield ResultMessage(
                subtype="success",
                duration_ms=50,
                duration_api_ms=40,
                is_error=False,
                num_turns=1,
                session_id="sess-art-1",
                result="Criei o jogo em HTML.",
            )

        async def interrupt(self) -> None:
            return None

    monkeypatch.setattr(agent_service, "ClaudeSDKClient", FakeWriteSDKClient)

    res = client.post(
        "/api/chat/stream",
        json={"conversation_id": conv_id, "message": "Crie um jogo HTML."},
    )
    assert res.status_code == 200
    events = _parse_sse_lines(res.text)
    artifact_events = [e for e in events if e["type"] == "artifact"]
    assert len(artifact_events) == 1
    art_payload = artifact_events[0]["artifact"]
    assert art_payload["filename"] == "jogo.html"
    assert art_payload["artifact_type"] == "html"
    assert art_payload["conversation_id"] == conv_id

    conv_detail = client.get(f"/api/conversations/{conv_id}").json()
    assert len(conv_detail["artifacts"]) == 1
    assert conv_detail["artifacts"][0]["filename"] == "jogo.html"


def test_organization_projects_sharing_rbac_and_instructions(
    client: TestClient,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    # 1. Organização padrão + atualização + membros
    r_org = client.get("/api/organization")
    assert r_org.status_code == 200
    org_data = r_org.json()
    assert org_data["name"] == "Minha Organização"
    assert org_data["current_user"]["is_default"] is True

    r_org_upd = client.patch(
        "/api/organization",
        json={"name": "Comando Espacial", "domain": "comando.local"},
    )
    assert r_org_upd.status_code == 200
    assert r_org_upd.json()["name"] == "Comando Espacial"
    assert r_org_upd.json()["domain"] == "comando.local"

    r_u1 = client.post(
        "/api/organization/users",
        json={"name": "Alice Editora", "email": "alice@comando.local", "role": "member"},
    )
    assert r_u1.status_code == 201
    alice_id = r_u1.json()["id"]

    r_u2 = client.post(
        "/api/organization/users",
        json={"name": "Bob Leitor", "email": "bob@comando.local", "role": "member"},
    )
    assert r_u2.status_code == 201
    bob_id = r_u2.json()["id"]

    # Não pode remover usuário padrão
    assert client.delete("/api/organization/users/owner-default").status_code == 400

    # 2. Criar projeto privado com instruções
    r_proj = client.post(
        "/api/projects",
        json={
            "name": "Operação Orion",
            "description": "Projeto estratégico",
            "color": "#0F9D58",
            "instructions": "Sempre responda com foco em análise de risco tático.",
            "visibility": "private",
            "org_default_role": "viewer",
        },
    )
    assert r_proj.status_code == 201
    proj = r_proj.json()
    proj_id = proj["id"]
    share_token = proj["share_token"]
    assert proj["current_user_role"] == "owner"

    # Sem share, Alice e Bob não têm acesso ao projeto privado
    assert client.get(f"/api/projects/{proj_id}", headers=_auth_as(alice_id)).status_code == 403
    assert client.get("/api/projects", headers=_auth_as(bob_id)).json() == []

    # Compartilhar com Alice (editor) e com novo e-mail (auto-cria na organização como viewer)
    r_share_alice = client.post(
        f"/api/projects/{proj_id}/shares",
        json={"user_id": alice_id, "role": "editor"},
    )
    assert r_share_alice.status_code == 201
    assert r_share_alice.json()["role"] == "editor"

    r_share_carol = client.post(
        f"/api/projects/{proj_id}/shares",
        json={"email": "carol@comando.local", "name": "Carol", "role": "viewer"},
    )
    assert r_share_carol.status_code == 201
    carol_id = r_share_carol.json()["user_id"]
    assert r_share_carol.json()["role"] == "viewer"

    # Upload de documento no projeto por editor (Alice) deve funcionar; por viewer (Carol) deve dar 403
    r_doc_ok = client.post(
        "/api/documents/upload",
        headers=_auth_as(alice_id),
        data={"project_id": proj_id},
        files={"file": ("diretriz.md", "# Diretriz\n\nRegra de ouro.".encode("utf-8"), "text/markdown")},
    )
    assert r_doc_ok.status_code == 201

    r_doc_forbidden = client.post(
        "/api/documents/upload",
        headers=_auth_as(carol_id),
        data={"project_id": proj_id},
        files={"file": ("negado.txt", b"bloqueado", "text/plain")},
    )
    assert r_doc_forbidden.status_code == 403

    # Viewer (Carol) não pode editar projeto nem iniciar chat nele (READ_ONLY via SSE)
    assert (
        client.patch(
            f"/api/projects/{proj_id}",
            headers=_auth_as(carol_id),
            json={"name": "Hack"},
        ).status_code
        == 403
    )
    r_viewer_chat = client.post(
        "/api/chat/stream",
        headers=_auth_as(carol_id),
        json={"project_id": proj_id, "message": "Posso enviar mensagem?"},
    )
    assert r_viewer_chat.status_code == 200
    viewer_events = _parse_sse_lines(r_viewer_chat.text)
    assert viewer_events[0]["type"] == "error"
    assert viewer_events[0]["code"] == "READ_ONLY"

    # 3. Chat com editor (Alice) deve injetar instruções do projeto no system_prompt e documentos do projeto
    async def fake_auth_status() -> AuthStatusResponse:
        return AuthStatusResponse(logged_in=True, auth_method="claude.ai", cli_available=True)

    monkeypatch.setattr(auth_service, "get_auth_status", fake_auth_status)

    captured_options: list[Any] = []
    captured_queries: list[str] = []

    class FakeProjectSDKClient:
        def __init__(self, options: Any = None, **kwargs: Any) -> None:
            captured_options.append(options)

        async def __aenter__(self) -> "FakeProjectSDKClient":
            return self

        async def __aexit__(self, exc_type: Any, exc_val: Any, exc_tb: Any) -> bool:
            return False

        async def query(self, prompt: str, session_id: str = "default") -> None:
            captured_queries.append(prompt)

        async def receive_response(self):
            yield ResultMessage(
                subtype="success",
                duration_ms=10,
                duration_api_ms=5,
                is_error=False,
                num_turns=1,
                session_id="sess-proj-1",
                result="Análise tática concluída.",
            )

        async def interrupt(self) -> None:
            return None

    monkeypatch.setattr(agent_service, "ClaudeSDKClient", FakeProjectSDKClient)

    r_editor_chat = client.post(
        "/api/chat/stream",
        headers=_auth_as(alice_id),
        json={"project_id": proj_id, "message": "Avalie o cenário."},
    )
    assert r_editor_chat.status_code == 200
    editor_events = _parse_sse_lines(r_editor_chat.text)
    assert editor_events[-1]["type"] == "done"
    assert captured_options[0].system_prompt["preset"] == "claude_code"
    assert "Sempre responda com foco em análise de risco tático." in captured_options[0].system_prompt["append"]
    assert "diretriz.md" in captured_queries[0]

    # 4. Acesso por share_token para Bob (mesmo privado, recebe papel viewer no detalhe)
    r_shared = client.get(f"/api/projects/shared/{share_token}", headers=_auth_as(bob_id))
    assert r_shared.status_code == 200
    shared_detail = r_shared.json()
    assert shared_detail["id"] == proj_id
    assert shared_detail["current_user_role"] == "viewer"
    assert len(shared_detail["conversations"]) == 1
    assert len(shared_detail["documents"]) == 1

    # Regenerar share_token invalida o antigo
    r_regen = client.post(f"/api/projects/{proj_id}/share-link/regenerate")
    assert r_regen.status_code == 200
    new_token = r_regen.json()["share_token"]
    assert new_token != share_token
    assert client.get(f"/api/projects/shared/{share_token}", headers=_auth_as(bob_id)).status_code == 404
    assert client.get(f"/api/projects/shared/{new_token}", headers=_auth_as(bob_id)).status_code == 200

    # 5. Visibilidade organization libera acesso para Bob automaticamente
    r_vis = client.patch(
        f"/api/projects/{proj_id}",
        json={"visibility": "organization", "org_default_role": "viewer"},
    )
    assert r_vis.status_code == 200
    bob_projects = client.get("/api/projects", headers=_auth_as(bob_id)).json()
    assert len(bob_projects) == 1
    assert bob_projects[0]["current_user_role"] == "viewer"

    # Apenas owner pode excluir projeto; editor (Alice) recebe 403
    assert client.delete(f"/api/projects/{proj_id}", headers=_auth_as(alice_id)).status_code == 403
    assert client.delete(f"/api/projects/{proj_id}").status_code == 200
    assert client.get(f"/api/projects/{proj_id}").status_code == 404


def test_non_destructive_migration_from_legacy_sqlite(isolated_env: Path) -> None:
    """Garante que init_db migra um app.db legado preservando conversas e documentos."""
    import sqlite3

    config.DB_PATH.parent.mkdir(parents=True, exist_ok=True)
    conn = sqlite3.connect(str(config.DB_PATH))
    conn.executescript(
        """
        CREATE TABLE conversations (
            id TEXT PRIMARY KEY,
            title TEXT NOT NULL,
            model TEXT,
            claude_session_id TEXT,
            created_at TEXT NOT NULL,
            updated_at TEXT NOT NULL
        );
        CREATE TABLE documents (
            id TEXT PRIMARY KEY,
            filename TEXT NOT NULL,
            file_type TEXT NOT NULL,
            size_bytes INTEGER NOT NULL,
            char_count INTEGER NOT NULL,
            preview TEXT NOT NULL DEFAULT '',
            original_path TEXT NOT NULL,
            extracted_path TEXT NOT NULL,
            conversation_id TEXT,
            created_at TEXT NOT NULL
        );
        CREATE TABLE organization_settings (
            id INTEGER PRIMARY KEY CHECK (id = 1),
            name TEXT NOT NULL,
            domain TEXT NOT NULL DEFAULT '',
            updated_at TEXT NOT NULL
        );
        INSERT INTO organization_settings VALUES (1, 'Org Legada', 'legada.local', '2026-01-01');
        INSERT INTO conversations VALUES ('conv-old', 'Antiga', NULL, NULL, '2026-01-01', '2026-01-01');
        """
    )
    conn.commit()
    conn.close()

    database.init_db()

    conv = database.get_conversation("conv-old")
    assert conv is not None
    assert conv["title"] == "Antiga"
    assert conv["project_id"] is None
    assert conv["permission_mode"] == "default"
    assert database.get_default_org_user()["id"] == "owner-default"
    assert database.get_organization_settings()["name"] == "Org Legada"
    assert database.get_use_org_mcps() is True
    # A org única de antes vira a primeira organização, com os usuários como membros.
    legacy_org = database.get_organization(database.DEFAULT_ORG_ID)
    assert legacy_org is not None
    assert legacy_org["name"] == "Org Legada" and legacy_org["domain"] == "legada.local"
    membership = database.get_org_membership(database.DEFAULT_ORG_ID, "owner-default")
    assert membership is not None and membership["role"] == "admin"
    # Idempotente: rodar de novo não duplica nada.
    database.init_db()
    assert len(database.list_user_organizations("owner-default")) == 1


def test_conversation_permission_mode_persistence(client: TestClient) -> None:
    """Valida criação, atualização e validação de permission_mode em conversas."""
    r_default = client.post("/api/conversations", json={"title": "Conversa Padrão"})
    assert r_default.status_code == 201
    assert r_default.json()["permission_mode"] == "default"

    r_custom = client.post(
        "/api/conversations",
        json={"title": "Conversa Edits", "permission_mode": "acceptEdits"},
    )
    assert r_custom.status_code == 201
    conv_id = r_custom.json()["id"]
    assert r_custom.json()["permission_mode"] == "acceptEdits"

    r_get = client.get(f"/api/conversations/{conv_id}")
    assert r_get.status_code == 200
    assert r_get.json()["permission_mode"] == "acceptEdits"

    r_patch = client.patch(
        f"/api/conversations/{conv_id}",
        json={"permission_mode": "plan"},
    )
    assert r_patch.status_code == 200
    assert r_patch.json()["permission_mode"] == "plan"

    r_patch_bypass = client.patch(
        f"/api/conversations/{conv_id}",
        json={"permission_mode": "bypassPermissions"},
    )
    assert r_patch_bypass.status_code == 200
    assert r_patch_bypass.json()["permission_mode"] == "bypassPermissions"

    r_invalid = client.patch(
        f"/api/conversations/{conv_id}",
        json={"permission_mode": "modoInvalido"},
    )
    assert r_invalid.status_code == 422


@pytest.mark.asyncio
async def test_interactive_permissions_sse_and_decisions(
    client: TestClient,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Testa fluxo completo de can_use_tool + permission_request SSE + POST /api/chat/permissions/{id}."""
    import httpx
    from claude_agent_sdk.types import (
        PermissionResultAllow,
        PermissionResultDeny,
        PermissionRuleValue,
        PermissionUpdate,
        ToolPermissionContext,
    )

    async def fake_auth_status() -> AuthStatusResponse:
        return AuthStatusResponse(logged_in=True, auth_method="claude.ai", cli_available=True)

    monkeypatch.setattr(auth_service, "get_auth_status", fake_auth_status)

    r_conv = client.post("/api/conversations", json={"title": "Teste Permissões"})
    assert r_conv.status_code == 201
    conv_id = r_conv.json()["id"]

    agent_service.SESSION_APPROVED_TOOLS.pop(conv_id, None)
    agent_service.PENDING_PERMISSIONS.clear()

    callback_results: list[tuple[str, Any]] = []
    captured_options: list[Any] = []

    class FakePermissionSDKClient:
        def __init__(self, options: Any = None, **kwargs: Any) -> None:
            self.options = options
            captured_options.append(options)

        async def __aenter__(self) -> "FakePermissionSDKClient":
            return self

        async def __aexit__(self, exc_type: Any, exc_val: Any, exc_tb: Any) -> bool:
            return False

        async def query(self, prompt: str, session_id: str = "default") -> None:
            return None

        async def receive_response(self):
            can_use = self.options.can_use_tool
            assert can_use is not None
            assert self.options.permission_prompt_tool_name is None

            # 1. allow_once
            res1 = await can_use(
                "Write",
                {"file_path": "nota.txt", "content": "oi"},
                ToolPermissionContext(
                    title="Permitir escrita em nota.txt?",
                    display_name="Write",
                    description="Cria arquivo nota.txt",
                    suggestions=[
                        PermissionUpdate(
                            type="addRules",
                            rules=[PermissionRuleValue(tool_name="Write")],
                            behavior="allow",
                            destination="session",
                        )
                    ],
                ),
            )
            callback_results.append(("Write", res1))

            # 2. allow_session (1ª chamada pergunta; 2ª chamada na mesma conversa aprova direto)
            res2 = await can_use(
                "Bash",
                {"command": "echo 1"},
                ToolPermissionContext(title="Executar Bash?"),
            )
            callback_results.append(("Bash-1", res2))

            res3 = await can_use(
                "Bash",
                {"command": "echo 2"},
                ToolPermissionContext(title="Executar Bash novamente?"),
            )
            callback_results.append(("Bash-2", res3))

            # 3. deny com mensagem customizada
            res4 = await can_use(
                "Edit",
                {"file_path": "segredo.txt"},
                ToolPermissionContext(title="Editar segredo.txt?"),
            )
            callback_results.append(("Edit", res4))

            # 4. bypass_all (altera modo da conversa; próxima ferramenta passa direto)
            res5 = await can_use(
                "WebFetch",
                {"url": "https://example.com"},
                ToolPermissionContext(title="Buscar URL?"),
            )
            callback_results.append(("WebFetch", res5))

            res6 = await can_use(
                "WebSearch",
                {"query": "doc"},
                ToolPermissionContext(title="Pesquisar na web?"),
            )
            callback_results.append(("WebSearch", res6))

            yield ResultMessage(
                subtype="success",
                duration_ms=20,
                duration_api_ms=10,
                is_error=False,
                num_turns=1,
                session_id="sess-perm-1",
                result="Fluxo concluído.",
            )

        async def interrupt(self) -> None:
            return None

    monkeypatch.setattr(agent_service, "ClaudeSDKClient", FakePermissionSDKClient)

    decisions_by_tool = {
        "Write": {"decision": "allow_once"},
        "Bash": {"decision": "allow_session"},
        "Edit": {"decision": "deny", "message": "Negado no teste"},
        "WebFetch": {"decision": "bypass_all"},
    }

    observed_events: list[dict[str, Any]] = []
    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=app),
        base_url="http://test",
        headers=dict(client.headers),
    ) as async_client:
        # 404 para request_id inexistente
        r_missing = await async_client.post(
            "/api/chat/permissions/inexistente",
            json={"decision": "allow_once"},
        )
        assert r_missing.status_code == 404

        async for raw_sse in agent_service.stream_chat(
            conversation_id=conv_id,
            message="Execute ações.",
        ):
            for ev in _parse_sse_lines(raw_sse):
                observed_events.append(ev)
                if ev["type"] == "permission_request":
                    req = ev["request"]
                    tool_name = req["tool_name"]
                    payload = decisions_by_tool[tool_name]
                    dec_res = await async_client.post(
                        f"/api/chat/permissions/{req['id']}",
                        json=payload,
                    )
                    assert dec_res.status_code == 200
                    assert dec_res.json()["resolved"] is True
                    assert dec_res.json()["decision"] == payload["decision"]

    # Apenas 4 permission_request devem ter sido emitidos (Bash-2 e WebSearch passaram sem prompt)
    perm_requests = [e for e in observed_events if e["type"] == "permission_request"]
    assert [e["request"]["tool_name"] for e in perm_requests] == ["Write", "Bash", "Edit", "WebFetch"]
    assert perm_requests[0]["request"]["title"] == "Permitir escrita em nota.txt?"
    assert len(perm_requests[0]["request"]["suggestions"]) == 1

    perm_resolved = [e for e in observed_events if e["type"] == "permission_resolved"]
    assert [e["decision"] for e in perm_resolved] == ["allow_once", "allow_session", "deny", "bypass_all"]
    assert perm_resolved[-1]["new_permission_mode"] == "bypassPermissions"
    assert observed_events[-1]["type"] == "done"

    # Valida retornos recebidos pelo SDK callback
    by_label = dict(callback_results)
    assert isinstance(by_label["Write"], PermissionResultAllow)
    assert isinstance(by_label["Bash-1"], PermissionResultAllow)
    assert by_label["Bash-1"].updated_permissions is not None
    assert isinstance(by_label["Bash-2"], PermissionResultAllow)
    assert isinstance(by_label["Edit"], PermissionResultDeny)
    assert by_label["Edit"].message == "Negado no teste"
    assert isinstance(by_label["WebFetch"], PermissionResultAllow)
    assert by_label["WebFetch"].updated_permissions[0].mode == "bypassPermissions"
    assert isinstance(by_label["WebSearch"], PermissionResultAllow)

    # Opções iniciais devem usar READ_ONLY_SAFE_TOOLS e permission_mode default
    assert captured_options[0].permission_mode == "default"
    assert captured_options[0].allowed_tools == agent_service.READ_ONLY_SAFE_TOOLS

    # Conversa no SQLite foi atualizada para bypassPermissions
    conv_after = client.get(f"/api/conversations/{conv_id}").json()
    assert conv_after["permission_mode"] == "bypassPermissions"


@pytest.mark.asyncio
@pytest.mark.parametrize("permission_mode", ["default", "bypassPermissions"])
async def test_ask_user_question_collects_answers_from_ui(
    client: TestClient,
    monkeypatch: pytest.MonkeyPatch,
    permission_mode: str,
) -> None:
    """AskUserQuestion vira um pedido de resposta na interface (até no Acesso Total) e as respostas voltam ao CLI."""
    import httpx
    from claude_agent_sdk.types import (
        PermissionResultAllow,
        PermissionResultDeny,
        ToolPermissionContext,
    )

    async def fake_auth_status() -> AuthStatusResponse:
        return AuthStatusResponse(logged_in=True, auth_method="claude.ai", cli_available=True)

    monkeypatch.setattr(auth_service, "get_auth_status", fake_auth_status)

    r_conv = client.post(
        "/api/conversations",
        json={"title": "Teste Pergunta", "permission_mode": permission_mode},
    )
    assert r_conv.status_code == 201
    conv_id = r_conv.json()["id"]
    agent_service.PENDING_PERMISSIONS.clear()

    questions = [
        {
            "question": "Qual cor você prefere?",
            "header": "Cor",
            "multiSelect": False,
            "options": [
                {"label": "Azul", "description": "Frio"},
                {"label": "Vermelho", "description": "Quente"},
            ],
        },
        {
            "question": "Quais frutas?",
            "header": "Frutas",
            "multiSelect": True,
            "options": [
                {"label": "Maçã", "description": ""},
                {"label": "Uva", "description": ""},
            ],
        },
    ]
    callback_results: list[Any] = []

    class FakeQuestionSDKClient:
        def __init__(self, options: Any = None, **kwargs: Any) -> None:
            self.options = options

        async def __aenter__(self) -> "FakeQuestionSDKClient":
            return self

        async def __aexit__(self, exc_type: Any, exc_val: Any, exc_tb: Any) -> bool:
            return False

        async def query(self, prompt: str, session_id: str = "default") -> None:
            return None

        async def receive_response(self):
            can_use = self.options.can_use_tool
            callback_results.append(
                await can_use("AskUserQuestion", {"questions": questions}, ToolPermissionContext())
            )
            callback_results.append(
                await can_use("AskUserQuestion", {"questions": questions[:1]}, ToolPermissionContext())
            )
            yield ResultMessage(
                subtype="success",
                duration_ms=5,
                duration_api_ms=2,
                is_error=False,
                num_turns=1,
                session_id="sess-ask-1",
                result="Ok.",
            )

        async def interrupt(self) -> None:
            return None

    monkeypatch.setattr(agent_service, "ClaudeSDKClient", FakeQuestionSDKClient)

    replies = [
        {
            "decision": "answer",
            "answers": {
                "Qual cor você prefere?": "Verde-água",
                "Quais frutas?": "Maçã, Uva",
                "Pergunta inventada": "ignorar",
            },
        },
        {"decision": "deny"},
    ]
    observed: list[dict[str, Any]] = []
    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=app),
        base_url="http://test",
        headers=dict(client.headers),
    ) as async_client:
        async for raw_sse in agent_service.stream_chat(conversation_id=conv_id, message="Pergunte."):
            for ev in _parse_sse_lines(raw_sse):
                observed.append(ev)
                if ev["type"] == "permission_request":
                    req_id = ev["request"]["id"]
                    if len(replies) == 2:
                        # Simula a resposta caindo em OUTRA instância do Cloud Run:
                        # sem o pedido na memória local, a decisão vai pelo banco.
                        agent_service.PENDING_PERMISSIONS.pop(req_id, None)
                    res = await async_client.post(
                        f"/api/chat/permissions/{req_id}",
                        json=replies.pop(0),
                    )
                    assert res.status_code == 200
                    # Pedido já decidido não aceita segunda resposta.
                    again = await async_client.post(
                        f"/api/chat/permissions/{req_id}", json={"decision": "deny"}
                    )
                    assert again.status_code == 404

    requests = [e for e in observed if e["type"] == "permission_request"]
    assert [e["request"]["tool_name"] for e in requests] == ["AskUserQuestion", "AskUserQuestion"]
    assert requests[0]["request"]["tool_input"]["questions"][0]["header"] == "Cor"

    resolved = [e for e in observed if e["type"] == "permission_resolved"]
    assert [e["decision"] for e in resolved] == ["answer", "deny"]
    assert resolved[0]["answers"] == {
        "Qual cor você prefere?": "Verde-água",
        "Quais frutas?": "Maçã, Uva",
    }

    answered, declined = callback_results
    assert isinstance(answered, PermissionResultAllow)
    assert answered.updated_input["answers"] == resolved[0]["answers"]
    assert answered.updated_input["questions"] == questions
    assert isinstance(declined, PermissionResultDeny)
    # Pedidos consumidos saem do banco.
    for e in requests:
        assert database.fetch_pending_decision(e["request"]["id"]) is None


@pytest.mark.asyncio
async def test_artefato_aparece_antes_da_pergunta(
    client: TestClient,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Skill que grava o artefato e pergunta "salvar?": o artefato chega à tela antes do card."""
    import httpx
    from claude_agent_sdk.types import ToolPermissionContext

    async def fake_auth_status() -> AuthStatusResponse:
        return AuthStatusResponse(logged_in=True, auth_method="claude.ai", cli_available=True)

    monkeypatch.setattr(auth_service, "get_auth_status", fake_auth_status)
    conv_id = client.post("/api/conversations", json={"title": "Missão"}).json()["id"]
    agent_service.PENDING_PERMISSIONS.clear()

    class FakeSkillSDKClient:
        def __init__(self, options: Any = None, **kwargs: Any) -> None:
            self.options = options

        async def __aenter__(self) -> "FakeSkillSDKClient":
            return self

        async def __aexit__(self, *exc: Any) -> bool:
            return False

        async def query(self, prompt: str, session_id: str = "default") -> None:
            return None

        async def receive_response(self):
            # um script da skill grava o .md (no clone) e o .docx (compartilhar)
            env = self.options.env
            md = Path(env["FABRICA_MISSOES_DIR"]) / "7ef" / "2b" / "produto" / "04-sintese-pedagogica.md"
            md.parent.mkdir(parents=True, exist_ok=True)
            md.write_text("# Síntese", encoding="utf-8")
            docx = Path(env["FABRICA_COMPARTILHAR_DIR"]) / "7ef-2b" / "sintese-pedagogica-7ef-2b.docx"
            docx.parent.mkdir(parents=True, exist_ok=True)
            docx.write_bytes(_make_docx_bytes())
            await self.options.can_use_tool(
                "AskUserQuestion",
                {"questions": [{"question": "Salvar?", "header": "Síntese", "options": [{"label": "Salvar"}]}]},
                ToolPermissionContext(),
            )
            yield ResultMessage(
                subtype="success",
                duration_ms=5,
                duration_api_ms=2,
                is_error=False,
                num_turns=1,
                session_id="sess-skill-1",
                result="Ok.",
            )

        async def interrupt(self) -> None:
            return None

    monkeypatch.setattr(agent_service, "ClaudeSDKClient", FakeSkillSDKClient)

    observed: list[dict[str, Any]] = []
    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=app), base_url="http://test", headers=dict(client.headers)
    ) as async_client:
        async for raw_sse in agent_service.stream_chat(conversation_id=conv_id, message="Consolide."):
            for ev in _parse_sse_lines(raw_sse):
                observed.append(ev)
                if ev["type"] == "permission_request":
                    await async_client.post(
                        f"/api/chat/permissions/{ev['request']['id']}",
                        json={"decision": "answer", "answers": {"Salvar?": "Salvar"}},
                    )

    types = [e["type"] for e in observed]
    first_question = types.index("permission_request")
    before = [e["artifact"]["filename"] for e in observed[:first_question] if e["type"] == "artifact"]
    assert sorted(before) == ["04-sintese-pedagogica.md", "sintese-pedagogica-7ef-2b.docx"]
    # sem duplicar no fim do turno
    assert len([e for e in observed if e["type"] == "artifact"]) == 2
    assert all(e["artifact"]["message_id"] == observed[-1]["message_id"] for e in observed if e["type"] == "artifact")


def test_import_workspace_skills_to_store_and_registry_updated(
    client: TestClient,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Garante que skills criadas em .claude/skills/ sejam importadas ao store e não apagadas."""
    ws_skill_dir = config.AGENT_WORKSPACE_DIR / ".claude" / "skills" / "frontend-design"
    (ws_skill_dir / "assets").mkdir(parents=True, exist_ok=True)
    (ws_skill_dir / "SKILL.md").write_text(
        "---\nname: frontend-design\ndescription: Cria interfaces web refinadas.\n---\n\n# Frontend Design\n",
        encoding="utf-8",
    )
    (ws_skill_dir / "assets" / "tokens.css").write_text(":root { --bg: #fff; }\n", encoding="utf-8")

    # sync_active_skills deve importar para skills_store/ e preservar no workspace
    active = registry_service.sync_active_skills()
    assert "frontend-design" in active
    assert (config.SKILLS_STORE_DIR / "frontend-design" / "SKILL.md").is_file()
    assert (config.SKILLS_STORE_DIR / "frontend-design" / "assets" / "tokens.css").is_file()
    assert (ws_skill_dir / "SKILL.md").is_file()

    skills = client.get("/api/skills").json()
    assert any(s["name"] == "frontend-design" and s["enabled"] is True for s in skills)

    # Simula o Claude criando uma nova skill durante stream_chat -> deve emitir registry_updated
    async def fake_auth_status() -> AuthStatusResponse:
        return AuthStatusResponse(logged_in=True, auth_method="claude.ai", cli_available=True)

    monkeypatch.setattr(auth_service, "get_auth_status", fake_auth_status)

    class FakeSkillCreatorSDKClient:
        def __init__(self, options: Any = None, **kwargs: Any) -> None:
            self.options = options

        async def __aenter__(self) -> "FakeSkillCreatorSDKClient":
            return self

        async def __aexit__(self, exc_type: Any, exc_val: Any, exc_tb: Any) -> bool:
            return False

        async def query(self, prompt: str, session_id: str = "default") -> None:
            return None

        async def receive_response(self):
            new_skill = config.AGENT_WORKSPACE_DIR / ".claude" / "skills" / "claude-generated"
            new_skill.mkdir(parents=True, exist_ok=True)
            (new_skill / "SKILL.md").write_text(
                "---\nname: claude-generated\ndescription: Skill gerada pelo agente.\n---\n\n# Auto\n",
                encoding="utf-8",
            )
            yield ResultMessage(
                subtype="success",
                duration_ms=10,
                duration_api_ms=5,
                is_error=False,
                num_turns=1,
                session_id="sess-skill-1",
                result="Skill criada.",
            )

        async def interrupt(self) -> None:
            return None

    monkeypatch.setattr(agent_service, "ClaudeSDKClient", FakeSkillCreatorSDKClient)

    res = client.post(
        "/api/chat/stream",
        json={"message": "Crie uma skill.", "permission_mode": "dontAsk"},
    )
    assert res.status_code == 200
    events = _parse_sse_lines(res.text)
    reg_events = [e for e in events if e["type"] == "registry_updated"]
    assert len(reg_events) == 1
    assert reg_events[0]["skills_imported"] == ["claude-generated"]
    assert events[-1]["type"] == "done"
    assert (config.SKILLS_STORE_DIR / "claude-generated" / "SKILL.md").is_file()


def test_free_model_uses_claude_code_preset_without_project_instructions(
    client: TestClient,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Sem instruções de projeto, usa o preset do Claude Code sem ``append`` (nunca prompt vazio)."""
    mcp_service.invalidate_org_mcp_cache()

    async def fake_auth_status() -> AuthStatusResponse:
        return AuthStatusResponse(logged_in=True, auth_method="claude.ai", cli_available=True)

    monkeypatch.setattr(auth_service, "get_auth_status", fake_auth_status)

    captured_options: list[Any] = []

    class FakeFreeModelSDKClient:
        def __init__(self, options: Any = None, **kwargs: Any) -> None:
            captured_options.append(options)

        async def __aenter__(self) -> "FakeFreeModelSDKClient":
            return self

        async def __aexit__(self, exc_type: Any, exc_val: Any, exc_tb: Any) -> bool:
            return False

        async def query(self, prompt: str, session_id: str = "default") -> None:
            return None

        async def receive_response(self):
            yield ResultMessage(
                subtype="success",
                duration_ms=10,
                duration_api_ms=5,
                is_error=False,
                num_turns=1,
                session_id="sess-free-1",
                result="Resposta livre.",
            )

        async def interrupt(self) -> None:
            return None

    monkeypatch.setattr(agent_service, "ClaudeSDKClient", FakeFreeModelSDKClient)

    res = client.post(
        "/api/chat/stream",
        json={"message": "Olá, quem é você?", "permission_mode": "dontAsk"},
    )
    assert res.status_code == 200
    events = _parse_sse_lines(res.text)
    assert events[-1]["type"] == "done"
    assert len(captured_options) == 1
    assert captured_options[0].system_prompt == {
        "type": "preset",
        "preset": "claude_code",
        "append": agent_service.WEB_INTERFACE_GUIDANCE,
    }
    assert captured_options[0].setting_sources == ["user", "project"]

    # Projeto com instruções vazias: só o preset e o aviso da interface web
    r_proj = client.post(
        "/api/projects",
        json={"name": "Projeto Sem Instruções", "instructions": "   "},
    )
    assert r_proj.status_code == 201
    proj_id = r_proj.json()["id"]

    res2 = client.post(
        "/api/chat/stream",
        json={"project_id": proj_id, "message": "Teste sem instruções.", "permission_mode": "dontAsk"},
    )
    assert res2.status_code == 200
    assert captured_options[1].system_prompt == {
        "type": "preset",
        "preset": "claude_code",
        "append": agent_service.WEB_INTERFACE_GUIDANCE,
    }


def test_mcp_custom_crud_import_json_and_sdk_injection(
    client: TestClient,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Testa CRUD de MCP customizado, importação JSON, toggle e injeção em ClaudeAgentOptions."""
    mcp_service.invalidate_org_mcp_cache()
    monkeypatch.setattr(mcp_service, "_resolve_cli_path", lambda: None)

    # Criar projeto para testar escopo project
    r_proj = client.post("/api/projects", json={"name": "Projeto MCP", "instructions": ""})
    assert r_proj.status_code == 201
    proj_id = r_proj.json()["id"]

    r_other_proj = client.post("/api/projects", json={"name": "Outro Projeto", "instructions": ""})
    assert r_other_proj.status_code == 201
    other_proj_id = r_other_proj.json()["id"]

    # Validação 400: http sem url, stdio sem command, project sem project_id
    assert (
        client.post(
            "/api/mcp/custom",
            json={"name": "sem-url", "transport": "http"},
        ).status_code
        == 400
    )
    assert (
        client.post(
            "/api/mcp/custom",
            json={"name": "sem-cmd", "transport": "stdio"},
        ).status_code
        == 400
    )
    assert (
        client.post(
            "/api/mcp/custom",
            json={
                "name": "sem-proj",
                "transport": "http",
                "url": "https://mcp.local/sse",
                "scope": "project",
            },
        ).status_code
        == 400
    )

    # 1. Criar MCP HTTP organizacional
    r_http = client.post(
        "/api/mcp/custom",
        json={
            "name": "context7",
            "description": "Docs técnicas",
            "transport": "http",
            "url": "https://mcp.context7.com/mcp",
            "headers": {"Authorization": "Bearer tok-123"},
            "scope": "organization",
            "enabled": True,
        },
    )
    assert r_http.status_code == 201
    http_id = r_http.json()["id"]
    assert r_http.json()["transport"] == "http"

    # 2. Criar MCP stdio vinculado ao projeto
    r_stdio = client.post(
        "/api/mcp/custom",
        json={
            "name": "python-local",
            "description": "Servidor stdio local",
            "transport": "stdio",
            "command": sys.executable,
            "args": ["-m", "http.server"],
            "env": {"PYTHONUNBUFFERED": "1"},
            "scope": "project",
            "project_id": proj_id,
            "enabled": True,
        },
    )
    assert r_stdio.status_code == 201
    stdio_id = r_stdio.json()["id"]
    assert r_stdio.json()["scope"] == "project"
    assert r_stdio.json()["project_id"] == proj_id

    # Testar endpoint /test para stdio existente e inexistente
    r_test_stdio = client.post(f"/api/mcp/custom/{stdio_id}/test")
    assert r_test_stdio.status_code == 200
    assert r_test_stdio.json()["ok"] is True

    # Atualizar descrição via PUT
    r_put = client.put(
        f"/api/mcp/custom/{http_id}",
        json={"description": "Documentação atualizada"},
    )
    assert r_put.status_code == 200
    assert r_put.json()["description"] == "Documentação atualizada"

    # 3. Importar via JSON (formato mcpServers e formato direto)
    r_import = client.post(
        "/api/mcp/custom/import-json",
        json={
            "json_text": json.dumps(
                {
                    "mcpServers": {
                        "sentry-sse": {
                            "type": "sse",
                            "url": "https://mcp.sentry.dev/sse",
                            "headers": {"X-Api-Key": "abc"},
                        },
                        "fs-stdio": {
                            "command": "npx",
                            "args": ["-y", "@modelcontextprotocol/server-filesystem", "/tmp"],
                            "env": {"NODE_ENV": "production"},
                        },
                    }
                }
            ),
            "scope": "organization",
        },
    )
    assert r_import.status_code == 200
    imported = {item["name"]: item for item in r_import.json()}
    assert imported["sentry-sse"]["transport"] == "sse"
    assert imported["fs-stdio"]["transport"] == "stdio"

    # Desabilitar fs-stdio via toggle
    r_tog = client.patch(
        f"/api/mcp/custom/{imported['fs-stdio']['id']}/toggle",
        json={"enabled": False},
    )
    assert r_tog.status_code == 200
    assert r_tog.json()["enabled"] is False

    # Testar PATCH /api/mcp/org-settings -> use_org_mcps = False
    r_org_set = client.patch("/api/mcp/org-settings", json={"use_org_mcps": False})
    assert r_org_set.status_code == 200
    assert r_org_set.json()["use_org_mcps"] is False

    # 4. Validar injeção em ClaudeAgentOptions durante stream_chat
    async def fake_auth_status() -> AuthStatusResponse:
        return AuthStatusResponse(logged_in=True, auth_method="claude.ai", cli_available=True)

    monkeypatch.setattr(auth_service, "get_auth_status", fake_auth_status)

    captured_options: list[Any] = []

    class FakeMcpSDKClient:
        def __init__(self, options: Any = None, **kwargs: Any) -> None:
            captured_options.append(options)

        async def __aenter__(self) -> "FakeMcpSDKClient":
            return self

        async def __aexit__(self, exc_type: Any, exc_val: Any, exc_tb: Any) -> bool:
            return False

        async def query(self, prompt: str, session_id: str = "default") -> None:
            return None

        async def receive_response(self):
            yield ResultMessage(
                subtype="success",
                duration_ms=10,
                duration_api_ms=5,
                is_error=False,
                num_turns=1,
                session_id="sess-mcp-1",
                result="OK",
            )

        async def interrupt(self) -> None:
            return None

    monkeypatch.setattr(agent_service, "ClaudeSDKClient", FakeMcpSDKClient)

    # Chat dentro de proj_id com bypassPermissions: recebe context7, sentry-sse e python-local (NÃO fs-stdio)
    r_stream1 = client.post(
        "/api/chat/stream",
        json={
            "project_id": proj_id,
            "message": "Use os MCPs.",
            "permission_mode": "bypassPermissions",
        },
    )
    assert r_stream1.status_code == 200
    opt1 = captured_options[0]
    assert opt1.env["ENABLE_CLAUDEAI_MCP_SERVERS"] == "false"
    assert set(opt1.mcp_servers.keys()) == {"context7", "sentry-sse", "python-local"}
    assert opt1.mcp_servers["context7"] == {
        "type": "http",
        "url": "https://mcp.context7.com/mcp",
        "headers": {"Authorization": "Bearer tok-123"},
    }
    assert opt1.mcp_servers["python-local"] == {
        "type": "stdio",
        "command": sys.executable,
        "args": ["-m", "http.server"],
        "env": {"PYTHONUNBUFFERED": "1"},
    }
    assert "mcp__*" in opt1.allowed_tools

    # Reabilita use_org_mcps e roda em outro projeto -> não deve incluir python-local
    assert client.patch("/api/mcp/org-settings", json={"use_org_mcps": True}).status_code == 200
    r_stream2 = client.post(
        "/api/chat/stream",
        json={
            "project_id": other_proj_id,
            "message": "Outro projeto.",
            "permission_mode": "dontAsk",
        },
    )
    assert r_stream2.status_code == 200
    opt2 = captured_options[1]
    assert opt2.env["ENABLE_CLAUDEAI_MCP_SERVERS"] == "true"
    assert set(opt2.mcp_servers.keys()) == {"context7", "sentry-sse"}
    assert "python-local" not in opt2.mcp_servers

    # Delete custom MCP
    r_del = client.delete(f"/api/mcp/custom/{http_id}")
    assert r_del.status_code == 200
    assert r_del.json() == {"deleted": True, "id": http_id}


def test_mcp_org_list_parser_and_toggle_preferences(
    client: TestClient,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Testa parser de `claude mcp list`, preferências org MCP, login/logout e toggle_mcp_server no stream."""
    mcp_service.invalidate_org_mcp_cache()

    raw_cli_output = "\n".join(
        [
            "Checking MCP server health...",
            "",
            "claude.ai gerador-missoes: https://gerador.example.com/mcp (HTTP) - ! needs authentication",
            "claude.ai Slack: https://mcp.slack.com/mcp - √ connected",
            "plugin:figma:figma: https://mcp.figma.com/mcp (SSE) - not configured",
            "custom-broken: https://broken.local/mcp - × failed to connect",
        ]
    )
    parsed = mcp_service.parse_claude_mcp_list(raw_cli_output)
    assert len(parsed) == 4
    assert parsed[0] == {
        "name": "claude.ai gerador-missoes",
        "display_name": "gerador-missoes",
        "url": "https://gerador.example.com/mcp",
        "status": "needs-auth",
        "status_detail": "! needs authentication",
        "source": "claude.ai",
    }
    assert parsed[1]["display_name"] == "Slack"
    assert parsed[1]["status"] == "connected"
    assert parsed[1]["source"] == "claude.ai"
    assert parsed[2]["name"] == "plugin:figma:figma"
    assert parsed[2]["url"] == "https://mcp.figma.com/mcp"
    assert parsed[2]["status"] == "not-configured"
    assert parsed[2]["source"] == "plugin"
    assert parsed[3]["name"] == "custom-broken"
    assert parsed[3]["status"] == "failed"
    assert parsed[3]["source"] == "cli"

    # Mock subprocess.run para GET /api/mcp?refresh=1 e POST /api/mcp/org/logout
    cli_calls: list[list[str]] = []

    def fake_subprocess_run(cmd: list[str], **kwargs: Any) -> subprocess.CompletedProcess[bytes]:
        cli_calls.append(cmd)
        if cmd[1:] == ["mcp", "list"]:
            return subprocess.CompletedProcess(
                args=cmd,
                returncode=0,
                stdout=raw_cli_output.encode("utf-8"),
                stderr=b"",
            )
        if cmd[1:3] == ["mcp", "logout"]:
            return subprocess.CompletedProcess(
                args=cmd,
                returncode=0,
                stdout=b"Logged out",
                stderr=b"",
            )
        return subprocess.CompletedProcess(args=cmd, returncode=0, stdout=b"", stderr=b"")

    monkeypatch.setattr(mcp_service, "_resolve_cli_path", lambda: "claude")
    monkeypatch.setattr(mcp_service.subprocess, "run", fake_subprocess_run)

    r_get = client.get("/api/mcp?refresh=1")
    assert r_get.status_code == 200
    body = r_get.json()
    assert body["use_org_mcps"] is True
    assert body["cached_at"] is not None
    assert len(body["org_servers"]) == 4
    assert all(srv["enabled"] is True for srv in body["org_servers"])

    # Segunda chamada sem refresh=1 deve usar cache TTL (não reexecuta subprocess.run)
    r_cached = client.get("/api/mcp")
    assert r_cached.status_code == 200
    assert len([c for c in cli_calls if c[1:] == ["mcp", "list"]]) == 1

    # Desabilitar Slack via POST /api/mcp/org/toggle
    r_tog = client.post(
        "/api/mcp/org/toggle",
        json={"name": "claude.ai Slack", "enabled": False},
    )
    assert r_tog.status_code == 200
    assert r_tog.json() == {"name": "claude.ai Slack", "enabled": False}

    r_after = client.get("/api/mcp")
    by_name = {s["name"]: s for s in r_after.json()["org_servers"]}
    assert by_name["claude.ai Slack"]["enabled"] is False
    assert by_name["claude.ai gerador-missoes"]["enabled"] is True

    # Logout org MCP deve chamar CLI e invalidar cache
    r_logout = client.post("/api/mcp/org/logout", json={"name": "claude.ai Slack"})
    assert r_logout.status_code == 200
    assert r_logout.json()["ok"] is True
    assert mcp_service._ORG_MCP_CACHE["items"] is None

    # Stream deve chamar client.toggle_mcp_server("claude.ai Slack", False)
    async def fake_auth_status() -> AuthStatusResponse:
        return AuthStatusResponse(logged_in=True, auth_method="claude.ai", cli_available=True)

    monkeypatch.setattr(auth_service, "get_auth_status", fake_auth_status)

    toggled_calls: list[tuple[str, bool]] = []

    class FakeOrgToggleSDKClient:
        def __init__(self, options: Any = None, **kwargs: Any) -> None:
            self.options = options

        async def __aenter__(self) -> "FakeOrgToggleSDKClient":
            return self

        async def __aexit__(self, exc_type: Any, exc_val: Any, exc_tb: Any) -> bool:
            return False

        async def toggle_mcp_server(self, server_name: str, enabled: bool) -> None:
            toggled_calls.append((server_name, enabled))

        async def query(self, prompt: str, session_id: str = "default") -> None:
            return None

        async def receive_response(self):
            yield ResultMessage(
                subtype="success",
                duration_ms=10,
                duration_api_ms=5,
                is_error=False,
                num_turns=1,
                session_id="sess-org-1",
                result="Concluído.",
            )

        async def interrupt(self) -> None:
            return None

    monkeypatch.setattr(agent_service, "ClaudeSDKClient", FakeOrgToggleSDKClient)

    r_stream = client.post(
        "/api/chat/stream",
        json={"message": "Teste org toggle.", "permission_mode": "dontAsk"},
    )
    assert r_stream.status_code == 200
    events = _parse_sse_lines(r_stream.text)
    assert events[-1]["type"] == "done"
    assert toggled_calls == [("claude.ai Slack", False)]


def test_design_overview_systems_sessions_and_handoff_zip(
    client: TestClient,
    monkeypatch: pytest.MonkeyPatch,
    tmp_path: Path,
) -> None:
    """Testa overview do Design Studio, CRUD de design systems/sessões e exportação do ZIP de handoff."""
    mcp_service.invalidate_org_mcp_cache()
    design_service.invalidate_design_probe_cache()
    monkeypatch.setattr(design_service, "_synced_plugins_dir", lambda: tmp_path / "empty_synced")
    monkeypatch.setattr(mcp_service, "_resolve_cli_path", lambda: "claude")
    monkeypatch.setattr(design_service.auth_service, "_resolve_cli_path", lambda: None)

    raw_cli_output = "\n".join(
        [
            "claude.ai Figma: https://mcp.figma.com/mcp (HTTP) - √ connected",
            "claude.ai Notion: https://mcp.notion.com/mcp (HTTP) - ! needs authentication",
            "claude.ai Slack: https://mcp.slack.com/mcp - √ connected",
        ]
    )

    def fake_subprocess_run(cmd: list[str], **kwargs: Any) -> subprocess.CompletedProcess[bytes]:
        if cmd[1:] == ["mcp", "list"]:
            return subprocess.CompletedProcess(
                args=cmd,
                returncode=0,
                stdout=raw_cli_output.encode("utf-8"),
                stderr=b"",
            )
        return subprocess.CompletedProcess(args=cmd, returncode=0, stdout=b"", stderr=b"")

    monkeypatch.setattr(mcp_service.subprocess, "run", fake_subprocess_run)

    # Criar artefato da organização e registrar skill frontend-design
    r_art = client.post(
        "/api/artifacts",
        json={
            "title": "Protótipo Centro de Comando",
            "filename": "centro-comando.html",
            "content": "<!doctype html><html><body><h1>Centro de Comando</h1></body></html>",
        },
    )
    assert r_art.status_code == 201
    art_id = r_art.json()["id"]

    r_skill = client.post(
        "/api/skills",
        json={
            "name": "frontend-design",
            "description": "Skill de UI e Design Studio.",
            "instructions": "# Frontend Design\nCrie interfaces acessíveis.",
        },
    )
    assert r_skill.status_code == 201

    # 1. GET /api/design/overview
    r_overview = client.get("/api/design/overview")
    assert r_overview.status_code == 200
    overview = r_overview.json()
    assert overview["consent_status"] == "unknown"
    assert any(a["id"] == art_id for a in overview["org_artifacts"])

    connector_names = {c["name"]: c for c in overview["connectors"]}
    assert "claude.ai Figma" in connector_names
    assert connector_names["claude.ai Figma"]["kind"] == "mcp"
    assert connector_names["claude.ai Figma"]["status"] == "connected"
    assert "claude.ai Notion" in connector_names
    assert "claude.ai Slack" not in connector_names
    assert "document-insights" in connector_names
    assert "frontend-design" in connector_names
    assert connector_names["frontend-design"]["kind"] == "skill"
    assert connector_names["frontend-design"]["enabled"] is True

    # 2. CRUD de Design Systems (validando exclusividade de is_default)
    r_ds1 = client.post(
        "/api/design/systems",
        json={
            "name": "Sistema Alpha",
            "description": "Tema padrão inicial",
            "tokens": {"colors": {"primary": "#1B6EF3"}},
            "guidelines": "Usar alto contraste.",
            "source_artifact_ids": [art_id],
            "is_default": True,
        },
    )
    assert r_ds1.status_code == 201
    ds1_id = r_ds1.json()["id"]
    assert r_ds1.json()["is_default"] is True

    r_ds2 = client.post(
        "/api/design/systems",
        json={
            "name": "Sistema Orbital",
            "description": "Tema escuro de missão",
            "tokens": {"colors": {"primary": "#10B981", "bg": "#0B1120"}},
            "guidelines": "Priorizar legibilidade noturna.",
            "source_artifact_ids": [art_id],
            "is_default": True,
        },
    )
    assert r_ds2.status_code == 201
    ds2_id = r_ds2.json()["id"]
    assert r_ds2.json()["is_default"] is True

    systems = client.get("/api/design/systems").json()
    by_ds_id = {s["id"]: s for s in systems}
    assert by_ds_id[ds1_id]["is_default"] is False
    assert by_ds_id[ds2_id]["is_default"] is True

    r_ds_upd = client.put(
        f"/api/design/systems/{ds1_id}",
        json={"description": "Tema Alpha revisado", "is_default": True},
    )
    assert r_ds_upd.status_code == 200
    assert r_ds_upd.json()["description"] == "Tema Alpha revisado"
    assert r_ds_upd.json()["is_default"] is True

    systems_after = {s["id"]: s for s in client.get("/api/design/systems").json()}
    assert systems_after[ds2_id]["is_default"] is False

    # 3. Criação de sessão com initial_artifact_id
    r_sess = client.post(
        "/api/design/sessions",
        json={
            "title": "Painel Operacional v1",
            "category": "dashboard",
            "design_system_id": ds1_id,
            "initial_artifact_id": art_id,
        },
    )
    assert r_sess.status_code == 201
    sess = r_sess.json()
    sess_id = sess["id"]
    conv_id = sess["conversation_id"]
    assert sess["category"] == "dashboard"
    assert sess["current_artifact_id"] == art_id
    assert art_id in sess["reference_artifact_ids"]
    assert sess["current_artifact"]["filename"] == "centro-comando.html"
    assert sess["design_system"]["id"] == ds1_id
    assert len(sess["versions"]) == 1
    assert sess["versions"][0]["version"] == 1
    assert sess["versions"][0]["label"] == "v1 (Artefato da Org)"

    conv_data = client.get(f"/api/conversations/{conv_id}").json()
    assert conv_data["permission_mode"] == "acceptEdits"

    # Adiciona mensagem na conversa e comentários inline / versões na sessão
    database.add_message(
        msg_id="msg-design-1",
        conversation_id=conv_id,
        role="user",
        content="Ajustar o cabeçalho para destacar alertas críticos.",
    )
    database.add_message(
        msg_id="msg-design-2",
        conversation_id=conv_id,
        role="assistant",
        content="Cabeçalho atualizado com badge de status em tempo real.",
    )

    r_patch = client.patch(
        f"/api/design/sessions/{sess_id}",
        json={
            "comments": [
                {
                    "id": "c-1",
                    "x_percent": 42.5,
                    "y_percent": 18.0,
                    "text": "Aumentar contraste do botão principal",
                    "resolved": False,
                    "created_at": "2026-11-27T18:00:00Z",
                }
            ],
            "versions": [
                sess["versions"][0],
                {
                    "version": 2,
                    "artifact_id": art_id,
                    "label": "v2 (Revisão de Contraste)",
                    "filename": "centro-comando.html",
                    "created_at": "2026-11-27T18:05:00Z",
                },
            ],
        },
    )
    assert r_patch.status_code == 200
    patched = r_patch.json()
    assert len(patched["comments"]) == 1
    assert patched["comments"][0]["x_percent"] == 42.5
    assert len(patched["versions"]) == 2

    # Listagem de sessões
    r_list = client.get("/api/design/sessions")
    assert r_list.status_code == 200
    assert any(item["id"] == sess_id for item in r_list.json())

    # 4. Download e inspeção do pacote ZIP de handoff
    r_zip = client.get(f"/api/design/sessions/{sess_id}/handoff")
    assert r_zip.status_code == 200
    assert r_zip.headers["content-type"] == "application/zip"
    assert "handoff.zip" in r_zip.headers["content-disposition"]

    with zipfile.ZipFile(io.BytesIO(r_zip.content)) as zf:
        names = set(zf.namelist())
        assert "centro-comando.html" in names
        assert "DESIGN_TOKENS.json" in names
        assert "HANDOFF_TRANSCRIPT.md" in names
        assert "README_HANDOFF.md" in names

        assert "Centro de Comando" in zf.read("centro-comando.html").decode("utf-8")

        tokens_data = json.loads(zf.read("DESIGN_TOKENS.json").decode("utf-8"))
        assert tokens_data["design_system"]["id"] == ds1_id
        assert tokens_data["tokens"]["colors"]["primary"] == "#1B6EF3"
        assert "Usar alto contraste." in tokens_data["guidelines"]

        transcript_md = zf.read("HANDOFF_TRANSCRIPT.md").decode("utf-8")
        assert "Ajustar o cabeçalho para destacar alertas críticos." in transcript_md
        assert "Cabeçalho atualizado com badge de status em tempo real." in transcript_md
        assert "(42.5%, 18.0%)" in transcript_md
        assert "Aumentar contraste do botão principal" in transcript_md

        readme_md = zf.read("README_HANDOFF.md").decode("utf-8")
        assert "Painel Operacional v1" in readme_md
        assert "Protótipo Centro de Comando" in readme_md

    # Limpar design_system_id via PATCH para None usando model_fields_set
    r_clear_ds = client.patch(
        f"/api/design/sessions/{sess_id}",
        json={"design_system_id": None},
    )
    assert r_clear_ds.status_code == 200
    assert r_clear_ds.json()["design_system_id"] is None
    assert r_clear_ds.json()["design_system"] is None

    # Exclusão da sessão e dos design systems
    assert client.delete(f"/api/design/sessions/{sess_id}").json() == {
        "deleted": True,
        "id": sess_id,
    }
    assert client.get(f"/api/design/sessions/{sess_id}").status_code == 404
    assert client.delete(f"/api/design/systems/{ds1_id}").json() == {
        "deleted": True,
        "id": ds1_id,
    }
    assert client.delete(f"/api/design/systems/{ds2_id}").json() == {
        "deleted": True,
        "id": ds2_id,
    }


def test_design_consent_and_sync_endpoints(
    client: TestClient,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Testa /api/design/consent (consent/revoke), /api/design/sync e fallback sem 500."""
    mcp_service.invalidate_org_mcp_cache()
    monkeypatch.setattr(mcp_service, "_resolve_cli_path", lambda: None)

    captured_queries: list[str] = []
    captured_options: list[Any] = []
    should_fail = {"value": False}

    class FakeDesignSDKClient:
        def __init__(self, options: Any = None, **kwargs: Any) -> None:
            captured_options.append(options)

        async def __aenter__(self) -> "FakeDesignSDKClient":
            if should_fail["value"]:
                raise RuntimeError("Falha de conexão com Claude CLI")
            return self

        async def __aexit__(self, exc_type: Any, exc_val: Any, exc_tb: Any) -> bool:
            return False

        async def query(self, prompt: str, session_id: str = "default") -> None:
            captured_queries.append(prompt)

        async def receive_response(self):
            last_cmd = captured_queries[-1]
            yield AssistantMessage(
                content=[TextBlock(text=f"Executado com sucesso: {last_cmd}")],
                model="claude-sonnet-5",
                session_id="sess-design-cmd",
            )
            yield ResultMessage(
                subtype="success",
                duration_ms=15,
                duration_api_ms=10,
                is_error=False,
                num_turns=1,
                session_id="sess-design-cmd",
                result=f"Executado com sucesso: {last_cmd}",
            )

    monkeypatch.setattr(design_service, "ClaudeSDKClient", FakeDesignSDKClient)

    # 1. Consent
    r_consent = client.post("/api/design/consent", json={"action": "consent"})
    assert r_consent.status_code == 200
    assert r_consent.json() == {
        "ok": True,
        "status": "granted",
        "output": "Executado com sucesso: /design-consent",
    }
    assert captured_queries[-1] == "/design-consent"
    assert captured_options[-1].setting_sources == ["user", "project"]
    assert captured_options[-1].system_prompt is None
    assert captured_options[-1].permission_mode == "bypassPermissions"
    assert database.get_design_consent_status() == "granted"

    # 2. Sync com project_hint
    r_sync = client.post("/api/design/sync", json={"project_hint": "Design System Org"})
    assert r_sync.status_code == 200
    assert r_sync.json() == {
        "ok": True,
        "status": "granted",
        "output": "Executado com sucesso: /design-sync Design System Org",
    }
    assert captured_queries[-1] == "/design-sync Design System Org"

    # 3. Erro no CLI não deve retornar 500 e deve preservar status atual
    should_fail["value"] = True
    r_err = client.post("/api/design/consent", json={"action": "revoke"})
    assert r_err.status_code == 200
    assert r_err.json()["ok"] is False
    assert r_err.json()["status"] == "granted"
    assert "Falha de conexão" in r_err.json()["output"]
    assert database.get_design_consent_status() == "granted"

    # 4. Revoke bem-sucedido
    should_fail["value"] = False
    r_revoke = client.post("/api/design/consent", json={"action": "revoke"})
    assert r_revoke.status_code == 200
    assert r_revoke.json() == {
        "ok": True,
        "status": "revoked",
        "output": "Executado com sucesso: /design-revoke",
    }
    assert captured_queries[-1] == "/design-revoke"
    assert database.get_design_consent_status() == "revoked"
    design_service.invalidate_design_probe_cache()
    monkeypatch.setattr(design_service, "_synced_plugins_dir", lambda: Path("Z:/nao-existe-synced"))
    monkeypatch.setattr(design_service.auth_service, "_resolve_cli_path", lambda: None)
    assert client.get("/api/design/overview").json()["consent_status"] == "revoked"


def test_design_org_catalog_discovery_and_connect(
    client: TestClient,
    monkeypatch: pytest.MonkeyPatch,
    tmp_path: Path,
) -> None:
    """Testa descoberta de design systems em plugins sincronizados, importação idempotente, connect e novas categorias."""
    mcp_service.invalidate_org_mcp_cache()
    design_service.invalidate_design_probe_cache()
    monkeypatch.setattr(design_service.auth_service, "_resolve_cli_path", lambda: None)

    synced_root = tmp_path / "synced"
    bucket_dir = synced_root / "org-bucket-1"
    (bucket_dir / ".staging").mkdir(parents=True, exist_ok=True)
    (bucket_dir / "design-missao-entre-redes~g2.meta.json").write_text("{}", encoding="utf-8")

    # Versão antiga e versão mais recente ~g2 do mesmo plugin
    old_ref = bucket_dir / "design-missao-entre-redes" / "skills" / "prototipo-missao" / "references"
    old_ref.mkdir(parents=True, exist_ok=True)
    (old_ref / "design-systems.md").write_text(
        "# Antigo\n\n| DS | O que é | Namespace | Tokens | Tema claro | Link |\n|---|---|---|---|---|---|\n| Antigo DS | antigo | `OldUI` | `--old-*` | `data-old=\"light\"` | https://claude.ai/artifact/OLD123 |\n",
        encoding="utf-8",
    )

    new_ref = bucket_dir / "design-missao-entre-redes~g2" / "skills" / "prototipo-missao" / "references"
    new_ref.mkdir(parents=True, exist_ok=True)
    real_md_content = """# Os design systems do protótipo

Fotografia de 16/11/2026: os 2 DS do Claude Design, sincronizados do Storybook da Unooria.

## Os 2 DS

| DS | O que é | Namespace (`window.…`) | Tokens | Tema claro | Link |
|---|---|---|---|---|---|
| Plataforma Unooria | a casca, o hub do professor e as páginas de desktop | `UnooriaUI` | `--unooria-*` | prop `theme` ou classe `.unooria-theme-light` | https://claude.ai/artifact/CYRBx3RdVAtsJy5y7aCe3i |
| Unoochat | mensageiro em grupo | `UnoochatUI` | `--unc-*` | `data-unc-theme="light"` | https://claude.ai/artifact/XEsFLrocBBpjYrwAnAbSHC |

## Componentes de cada DS

**Plataforma Unooria** (`UnooriaUI`, 3 componentes): AgentAvatar, AlertBox, Button.

**Unoochat** (`UnoochatUI`, 2 componentes): Avatar, ChatHeader.
"""
    (new_ref / "design-systems.md").write_text(real_md_content, encoding="utf-8")
    (bucket_dir / "produto-missao-entre-redes~g2").mkdir(parents=True, exist_ok=True)

    monkeypatch.setattr(design_service, "_synced_plugins_dir", lambda: synced_root)
    monkeypatch.setattr(mcp_service, "_resolve_cli_path", lambda: "claude")

    def fake_mcp_list_run(cmd: list[str], **kwargs: Any) -> subprocess.CompletedProcess[bytes]:
        if cmd[1:] == ["mcp", "list"]:
            raw = "claude-design: https://api.anthropic.com/v1/design/mcp (HTTP) - ! needs authentication\n"
            return subprocess.CompletedProcess(
                args=cmd,
                returncode=0,
                stdout=raw.encode("utf-8"),
                stderr=b"",
            )
        return subprocess.CompletedProcess(args=cmd, returncode=0, stdout=b"", stderr=b"")

    monkeypatch.setattr(mcp_service.subprocess, "run", fake_mcp_list_run)

    # 1. GET /api/design/overview?refresh=true descobre o catálogo, sincroniza e vincula local_system_id
    r_ov = client.get("/api/design/overview?refresh=true")
    assert r_ov.status_code == 200
    ov = r_ov.json()

    assert ov["synced_org_plugins"] == ["design-missao-entre-redes", "produto-missao-entre-redes"]
    assert ov["org_name"] == "Minha Organização"
    assert ov["claude_design_connection"]["status"] == "auth_required"
    assert ov["claude_design_connection"]["registered_in_cli"] is True
    assert ov["claude_design_connection"]["error_code"] == "NEEDS_AUTH"

    items = ov["claude_design_items"]
    assert len(items) == 2
    by_item_id = {item["id"]: item for item in items}
    plat = by_item_id["CYRBx3RdVAtsJy5y7aCe3i"]
    assert plat["name"] == "Plataforma Unooria"
    assert plat["namespace"] == "UnooriaUI"
    assert plat["css_prefix"] == "--unooria-*"
    assert plat["components"] == ["AgentAvatar", "AlertBox", "Button"]
    assert plat["component_count"] == 3
    assert plat["plugin_name"] == "design-missao-entre-redes"
    assert plat["local_system_id"] is not None

    chat = by_item_id["XEsFLrocBBpjYrwAnAbSHC"]
    assert chat["components"] == ["Avatar", "ChatHeader"]
    assert chat["local_system_id"] is not None

    systems_by_id = {s["id"]: s for s in ov["design_systems"]}
    assert systems_by_id[plat["local_system_id"]]["is_default"] is True
    assert systems_by_id[chat["local_system_id"]]["is_default"] is False

    # 2. POST /api/design/import-org-systems é idempotente e preserva is_default
    r_imp = client.post("/api/design/import-org-systems")
    assert r_imp.status_code == 200
    imp_data = r_imp.json()
    assert imp_data["imported"] == 0
    assert imp_data["updated"] == 2
    imp_by_id = {s["id"]: s for s in imp_data["systems"]}
    assert imp_by_id[plat["local_system_id"]]["is_default"] is True

    # 3. POST /api/design/connect registra e inicia login OAuth sem bloquear
    run_calls: list[list[str]] = []
    popen_calls: list[list[str]] = []

    def fake_design_run(cmd: list[str], **kwargs: Any) -> subprocess.CompletedProcess[bytes]:
        run_calls.append(cmd)
        return subprocess.CompletedProcess(args=cmd, returncode=0, stdout=b"", stderr=b"")

    def fake_design_popen(cmd: list[str], **kwargs: Any) -> Any:
        popen_calls.append(cmd)
        return object()

    monkeypatch.setattr(design_service.subprocess, "run", fake_design_run)
    monkeypatch.setattr(design_service.subprocess, "Popen", fake_design_popen)

    r_conn = client.post("/api/design/connect")
    assert r_conn.status_code == 200
    conn_data = r_conn.json()
    assert conn_data["ok"] is True
    assert conn_data["status"] == "auth_in_progress"
    assert run_calls == [
        [
            "claude",
            "mcp",
            "add",
            "--scope",
            "user",
            "--transport",
            "http",
            "claude-design",
            "https://api.anthropic.com/v1/design/mcp",
        ]
    ]
    assert popen_calls == [["claude", "mcp", "login", "claude-design"]]

    # 4. Criação de sessão com novas categorias (design_system / whiteboard)
    r_sess_ds = client.post(
        "/api/design/sessions",
        json={
            "title": "Sessão DS Unooria",
            "category": "design_system",
            "design_system_id": plat["local_system_id"],
        },
    )
    assert r_sess_ds.status_code == 201
    assert r_sess_ds.json()["category"] == "design_system"

    r_sess_wb = client.post(
        "/api/design/sessions",
        json={
            "title": "Quadro de Fluxo",
            "category": "whiteboard",
        },
    )
    assert r_sess_wb.status_code == 201
    assert r_sess_wb.json()["category"] == "whiteboard"


def test_auth_models_subscription_and_fallback(
    client: TestClient,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Testa GET /api/auth/models com modelos reais da assinatura e fallback."""
    auth_service.invalidate_models_cache()
    monkeypatch.setattr(auth_service, "_resolve_cli_path", lambda: None)

    # 1. Sem CLI -> fallback
    r_fb = client.get("/api/auth/models")
    assert r_fb.status_code == 200
    fb = r_fb.json()
    assert fb["source"] == "fallback"
    assert fb["default_model"] == "opus"
    assert any(m["id"] == "opus" and "Opus 5.5" in m["label"] for m in fb["models"])

    # 2. Com CLI e ClaudeSDKClient retornando modelos reais da assinatura
    monkeypatch.setattr(auth_service, "_resolve_cli_path", lambda: "claude")

    class FakeModelsSDKClient:
        def __init__(self, options: Any = None, **kwargs: Any) -> None:
            self.options = options

        async def __aenter__(self) -> "FakeModelsSDKClient":
            return self

        async def __aexit__(self, exc_type: Any, exc_val: Any, exc_tb: Any) -> bool:
            return False

        async def get_server_info(self) -> dict[str, Any]:
            return {
                "models": [
                    {
                        "value": "default",
                        "resolvedModel": "claude-opus-5-5",
                        "displayName": "Default (recommended)",
                        "description": "Opus 5.5",
                    },
                    {
                        "value": "opus",
                        "resolvedModel": "claude-opus-5-5",
                        "displayName": "Opus 5.5",
                        "description": "For complex work",
                    },
                    {
                        "value": "claude-fable-5-2",
                        "resolvedModel": "claude-fable-5-2",
                        "displayName": "Fable 5.2",
                        "description": "For toughest challenges",
                    },
                    {
                        "value": "sonnet",
                        "resolvedModel": "claude-sonnet-5-5",
                        "displayName": "Sonnet 5.5",
                        "description": "Efficient",
                    },
                ]
            }

    monkeypatch.setattr(auth_service, "ClaudeSDKClient", FakeModelsSDKClient)
    r_sub = client.get("/api/auth/models?refresh=true")
    assert r_sub.status_code == 200
    sub = r_sub.json()
    assert sub["source"] == "subscription"
    assert sub["default_model"] == "opus"
    ids = [m["id"] for m in sub["models"]]
    assert ids == ["opus", "claude-fable-5-2", "sonnet"]
    assert sub["models"][0]["is_default"] is True
    assert sub["models"][1]["label"] == "Fable 5.2"


def _make_wav_bytes(duration_seconds: float = 0.5, sample_rate: int = 16000) -> bytes:
    buf = io.BytesIO()
    n_frames = int(duration_seconds * sample_rate)
    with wave.open(buf, "wb") as wf:
        wf.setnchannels(1)
        wf.setsampwidth(2)
        wf.setframerate(sample_rate)
        wf.writeframes(b"\x00\x00" * n_frames)
    return buf.getvalue()


def test_audio_transcribe_endpoint_and_audio_document_upload(
    client: TestClient,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Testa POST /api/audio/transcribe, rejeição de arquivo vazio e upload de áudio como documento."""
    wav_bytes = _make_wav_bytes(duration_seconds=0.6)

    monkeypatch.setattr(
        audio_service,
        "_transcribe_with_faster_whisper",
        lambda wav_path, language="pt-BR": "Olá Unooria GPT, criar missão nova.",
    )

    # 1. Transcrição direta via /api/audio/transcribe
    r_tr = client.post(
        "/api/audio/transcribe",
        files={"file": ("comando.wav", wav_bytes, "audio/wav")},
        data={"language": "pt-BR"},
    )
    assert r_tr.status_code == 200
    tr_body = r_tr.json()
    assert tr_body["text"] == "Olá Unooria GPT, criar missão nova."
    assert tr_body["duration_seconds"] > 0.4
    assert tr_body["language"] == "pt-BR"
    assert tr_body["engine"] == "faster_whisper"

    # 2. Upload de áudio na biblioteca de documentos (transcrição automática para Markdown)
    r_doc = client.post(
        "/api/documents/upload",
        files={"file": ("reuniao.wav", wav_bytes, "audio/wav")},
    )
    assert r_doc.status_code == 201
    doc_detail = client.get(f"/api/documents/{r_doc.json()['id']}").json()
    assert "# Transcrição de Áudio — reuniao.wav" in doc_detail["extracted_text"]
    assert "Olá Unooria GPT, criar missão nova." in doc_detail["extracted_text"]

    # 3. Arquivo vazio deve retornar 400
    r_empty = client.post(
        "/api/audio/transcribe",
        files={"file": ("vazio.wav", b"", "audio/wav")},
    )
    assert r_empty.status_code == 400


def test_github_registry_inspect_and_install(
    client: TestClient,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Testa parse de URL GitHub, anti-SSRF, inspeção de ZIP e instalação no store + workspace."""
    # 1. Parsing de formatos suportados
    p_short = github_registry_service.parse_github_url("anthropics/skills")
    assert p_short.owner == "anthropics"
    assert p_short.repo == "skills"
    assert p_short.branch is None
    assert p_short.subpath is None

    p_tree = github_registry_service.parse_github_url(
        "https://github.com/unooria/catalog/tree/develop/skills/minha-skill"
    )
    assert p_tree.owner == "unooria"
    assert p_tree.repo == "catalog"
    assert p_tree.branch == "develop"
    assert p_tree.subpath == "skills/minha-skill"

    p_blob_skill = github_registry_service.parse_github_url(
        "https://github.com/unooria/catalog/blob/main/skills/pdf/SKILL.md"
    )
    assert p_blob_skill.branch == "main"
    assert p_blob_skill.subpath == "skills/pdf"

    p_blob_plugin = github_registry_service.parse_github_url(
        "https://github.com/unooria/catalog/blob/main/plugins/meu-plugin/.claude-plugin/plugin.json"
    )
    assert p_blob_plugin.branch == "main"
    assert p_blob_plugin.subpath == "plugins/meu-plugin"

    # 2. Rejeição anti-SSRF para domínios externos ou locais
    for bad_url in (
        "https://gitlab.com/org/repo",
        "http://127.0.0.1:8080/org/repo",
        "https://169.254.169.254/latest/meta-data",
        "https://evil.com/owner/repo",
        "file:///etc/passwd",
    ):
        r_bad = client.post("/api/registry/github/inspect", json={"url": bad_url})
        assert r_bad.status_code == 400

    # 3. ZIP mockado simulando catálogo com 2 skills (uma com scripts) e 1 plugin com sub-skill
    zip_buf = io.BytesIO()
    with zipfile.ZipFile(zip_buf, "w", compression=zipfile.ZIP_DEFLATED) as zf:
        root = "unooria-catalog-abc123"
        zf.writestr(
            f"{root}/.claude-plugin/marketplace.json",
            json.dumps({"name": "unooria-catalog"}),
        )
        zf.writestr(
            f"{root}/skills/analise-missao/SKILL.md",
            "---\nname: analise-missao\ndescription: Analisa documentos de missão.\n---\n\n# Análise\nUse o script.\n",
        )
        zf.writestr(
            f"{root}/skills/analise-missao/scripts/run.py",
            "print('ok')\n",
        )
        zf.writestr(
            f"{root}/skills/resumo-rapido/SKILL.md",
            "---\nname: resumo-rapido\ndescription: Resume textos rapidamente.\n---\n\n# Resumo\n",
        )
        zf.writestr(
            f"{root}/plugins/kit-pedagogico/.claude-plugin/plugin.json",
            json.dumps(
                {
                    "name": "kit-pedagogico",
                    "version": "1.2.0",
                    "description": "Kit pedagógico completo",
                    "author": {"name": "Unooria"},
                }
            ),
        )
        zf.writestr(
            f"{root}/plugins/kit-pedagogico/skills/guia-docente/SKILL.md",
            "---\nname: guia-docente\ndescription: Guia interno do plugin.\n---\n\n# Guia\n",
        )
    sample_zip = zip_buf.getvalue()

    async def fake_download(parsed: Any, branch: str | None = None, token: str | None = None) -> tuple[bytes, str]:
        return sample_zip, (branch or "main")

    monkeypatch.setattr(github_registry_service, "_download_github_zip_bytes", fake_download)
    monkeypatch.setattr(registry_service, "_resolve_cli_path", lambda: None)

    # 4. Inspecionar catálogo completo
    r_inspect = client.post(
        "/api/registry/github/inspect",
        json={"url": "https://github.com/unooria/catalog"},
    )
    assert r_inspect.status_code == 200
    insp = r_inspect.json()
    assert insp["owner"] == "unooria"
    assert insp["repo"] == "catalog"
    assert insp["branch"] == "main"

    items_by_path = {item["path"]: item for item in insp["items"]}
    # A skill interna do plugin não deve vazar como skill avulsa na busca raiz
    assert "plugins/kit-pedagogico/skills/guia-docente" not in items_by_path
    assert set(items_by_path.keys()) == {
        "plugins/kit-pedagogico",
        "skills/analise-missao",
        "skills/resumo-rapido",
    }
    assert items_by_path["skills/analise-missao"]["has_scripts"] is True
    assert items_by_path["skills/analise-missao"]["scripts_count"] == 1
    assert items_by_path["plugins/kit-pedagogico"]["skills_included"] == ["guia-docente"]

    # 5. Instalar seletivamente 1 skill + 1 plugin
    r_install = client.post(
        "/api/registry/github/install",
        json={
            "url": "https://github.com/unooria/catalog",
            "selected_paths": ["skills/analise-missao", "plugins/kit-pedagogico"],
            "enabled": True,
        },
    )
    assert r_install.status_code == 201
    inst = r_install.json()
    assert len(inst["installed"]) == 2
    installed_names = {(i["kind"], i["name"]) for i in inst["installed"]}
    assert installed_names == {("skill", "analise-missao"), ("plugin", "kit-pedagogico")}
    assert all(i["validation"]["valid"] is True for i in inst["installed"])

    # Verificar persistência no store e sincronização no .claude/skills/
    assert (config.SKILLS_STORE_DIR / "analise-missao" / "SKILL.md").is_file()
    assert (config.SKILLS_STORE_DIR / "analise-missao" / "scripts" / "run.py").is_file()
    assert (config.AGENT_WORKSPACE_DIR / ".claude" / "skills" / "analise-missao" / "SKILL.md").is_file()
    assert not (config.SKILLS_STORE_DIR / "resumo-rapido").exists()
    assert (config.PLUGINS_STORE_DIR / "kit-pedagogico" / ".claude-plugin" / "plugin.json").is_file()


def test_org_registry_overview_settings_and_import(
    client: TestClient,
    monkeypatch: pytest.MonkeyPatch,
    tmp_path: Path,
) -> None:
    """Testa listagem do registry da organização, toggle use_org_registry, importação local e add marketplace."""
    registry_service.invalidate_org_registry_cache()
    mcp_service.invalidate_org_mcp_cache()

    synced_plugins_root = tmp_path / "claude_home" / "plugins" / "synced"
    synced_skills_root = tmp_path / "claude_home" / "skills" / "synced"
    user_skills_root = tmp_path / "claude_home" / "skills"

    plugin_bucket = synced_plugins_root / "bucket-org-1"
    skill_bucket = synced_skills_root / "bucket-org-1"
    plugin_bucket.mkdir(parents=True, exist_ok=True)
    skill_bucket.mkdir(parents=True, exist_ok=True)
    user_skills_root.mkdir(parents=True, exist_ok=True)

    # Criar plugin sincronizado produto-missao~g2
    p_dir = plugin_bucket / "produto-missao~g2"
    (p_dir / ".claude-plugin").mkdir(parents=True, exist_ok=True)
    (p_dir / ".claude-plugin" / "plugin.json").write_text(
        json.dumps(
            {
                "name": "produto-missao",
                "version": "0.7.0",
                "description": "Plugin de produto da org",
                "author": {"name": "Unooria"},
            }
        ),
        encoding="utf-8",
    )
    (p_dir / "skills" / "etapa-1").mkdir(parents=True, exist_ok=True)
    (p_dir / "skills" / "etapa-1" / "SKILL.md").write_text(
        "---\nname: etapa-1\ndescription: Etapa inicial.\n---\n\n# Etapa 1\n",
        encoding="utf-8",
    )

    (plugin_bucket / "manifest.json").write_text(
        json.dumps(
            {
                "plugins": [
                    {
                        "name": "produto-missao",
                        "description": "Plugin de produto da org",
                        "version": "0008",
                        "marketplaceName": "Organization library",
                        "installationPreference": "installed",
                        "generation": 2,
                        "updatedAt": "2026-11-20T10:00:00Z",
                    },
                    {
                        "name": "figma",
                        "description": "Figma org plugin",
                        "version": "0059",
                        "marketplaceName": "knowledge-work-plugins",
                        "installationPreference": "available",
                        "generation": 2,
                        "updatedAt": "2026-11-18T19:00:00Z",
                    },
                ]
            }
        ),
        encoding="utf-8",
    )

    (plugin_bucket / ".marketplaces.json").write_text(
        json.dumps(
            {
                "rows": [
                    {
                        "name": "Organization library",
                        "scope": "org",
                        "updated_at": "2026-11-11T13:40:48Z",
                    },
                    {
                        "name": "anthropic-plugin-directory",
                        "scope": "default",
                        "updated_at": "2026-11-28T00:11:14Z",
                    },
                ]
            }
        ),
        encoding="utf-8",
    )

    # Criar skills sincronizadas + skill de usuário
    s_org_dir = skill_bucket / "realizar-projecao"
    (s_org_dir / "scripts").mkdir(parents=True, exist_ok=True)
    (s_org_dir / "SKILL.md").write_text(
        "---\nname: realizar-projecao\ndescription: Projeção financeira da org.\n---\n\n# Projeção\n",
        encoding="utf-8",
    )
    (s_org_dir / "scripts" / "calc.py").write_text("print(42)\n", encoding="utf-8")

    (skill_bucket / "manifest.json").write_text(
        json.dumps(
            {
                "skills": [
                    {
                        "skillId": "skill_01Org",
                        "name": "realizar-projecao",
                        "description": "Projeção financeira da org.",
                        "source": "plugin",
                        "updatedAt": "2026-11-10T12:00:00Z",
                    },
                    {
                        "skillId": "docs",
                        "name": "docs",
                        "description": "Built-in docs",
                        "source": "anthropic-example",
                        "updatedAt": "2026-09-30T00:00:00Z",
                    },
                ]
            }
        ),
        encoding="utf-8",
    )

    user_skill_dir = user_skills_root / "minha-skill-usuario"
    user_skill_dir.mkdir(parents=True, exist_ok=True)
    (user_skill_dir / "SKILL.md").write_text(
        "---\nname: minha-skill-usuario\ndescription: Skill pessoal do usuário.\n---\n\n# Pessoal\n",
        encoding="utf-8",
    )

    monkeypatch.setattr(registry_service, "_synced_plugins_dir", lambda: synced_plugins_root)
    monkeypatch.setattr(registry_service, "_synced_skills_dir", lambda: synced_skills_root)
    monkeypatch.setattr(registry_service, "_user_skills_dir", lambda: user_skills_root)
    monkeypatch.setattr(registry_service, "_resolve_cli_path", lambda: "claude")

    cli_calls: list[list[str]] = []

    def fake_cli_run(cmd: list[str], **kwargs: Any) -> subprocess.CompletedProcess[bytes]:
        cli_calls.append(cmd[1:])
        args = cmd[1:]
        if args == ["plugin", "list", "--json"]:
            payload = [
                {
                    "id": "produto-missao@synced",
                    "version": "0.7.0",
                    "scope": "synced",
                    "enabled": True,
                    "installPath": str(p_dir),
                },
                {
                    "id": "figma@synced",
                    "version": "unknown",
                    "scope": "synced",
                    "enabled": True,
                    "installPath": "",
                    "noteDetails": [{"type": "synced-plugin-shadowed", "related": "figma@claude-plugins-official"}],
                },
            ]
            return subprocess.CompletedProcess(cmd, 0, json.dumps(payload).encode("utf-8"), b"")
        if args == ["plugin", "list", "--available", "--json"]:
            payload = {
                "installed": [],
                "available": [
                    {
                        "pluginId": "user-flow-missao@claudeai-organization-library",
                        "name": "user-flow-missao",
                        "description": "Fluxo de usuário da org",
                        "marketplaceName": "claudeai-organization-library",
                    },
                    {
                        "pluginId": "public-tool@claude-plugins-official",
                        "name": "public-tool",
                        "description": "Público",
                        "marketplaceName": "claude-plugins-official",
                    },
                ],
            }
            return subprocess.CompletedProcess(cmd, 0, json.dumps(payload).encode("utf-8"), b"")
        if args == ["plugin", "marketplace", "list", "--json"]:
            return subprocess.CompletedProcess(cmd, 0, b"[]", b"")
        if args == ["plugin", "marketplace", "list"]:
            txt = (
                "From claude.ai:\n\n"
                '  > claudeai-organization-library (listed as "Organization library") — hosted on claude.ai, org library · not added\n'
                "    Add: claude plugin marketplace add --claudeai claudeai-organization-library\n"
            )
            return subprocess.CompletedProcess(cmd, 0, txt.encode("utf-8"), b"")
        if args == ["plugin", "marketplace", "add", "--claudeai", "claudeai-organization-library"]:
            return subprocess.CompletedProcess(cmd, 0, b"Marketplace adicionado!", b"")
        return subprocess.CompletedProcess(cmd, 0, b"", b"")

    monkeypatch.setattr(registry_service.subprocess, "run", fake_cli_run)

    # 1. GET /api/registry/org
    r_org = client.get("/api/registry/org")
    assert r_org.status_code == 200
    org_data = r_org.json()
    assert org_data["use_org_registry"] is True

    plugins_by_name = {p["name"]: p for p in org_data["plugins"]}
    assert plugins_by_name["produto-missao"]["version"] == "0.7.0"
    assert plugins_by_name["produto-missao"]["status"] == "installed"
    assert plugins_by_name["produto-missao"]["skills_included"] == ["etapa-1"]
    assert plugins_by_name["figma"]["status"] == "shadowed"
    # Apenas plugins de marketplaces claudeai-* aparecem como available (public-tool é filtrado)
    assert "user-flow-missao" in plugins_by_name
    assert plugins_by_name["user-flow-missao"]["status"] == "available"
    assert "public-tool" not in plugins_by_name

    # Skills ordenadas com custom/org/user antes das built-in anthropic
    skill_names = [s["name"] for s in org_data["skills"]]
    assert skill_names[-1] == "docs"
    skills_by_name = {s["name"]: s for s in org_data["skills"]}
    assert skills_by_name["realizar-projecao"]["has_scripts"] is True
    assert skills_by_name["minha-skill-usuario"]["source"] == "user"

    # Marketplaces apenas org/account
    assert len(org_data["marketplaces"]) == 1
    assert org_data["marketplaces"][0]["name"] == "Organization library"
    assert org_data["marketplaces"][0]["cli_name"] == "claudeai-organization-library"
    assert org_data["marketplaces"][0]["configured"] is False

    # 2. Toggle use_org_registry reflete em agent_service._build_agent_options
    opts_on = agent_service._build_agent_options(model=None, resume_session_id=None)
    assert opts_on.setting_sources == ["user", "project"]

    r_off = client.patch("/api/registry/org/settings", json={"use_org_registry": False})
    assert r_off.status_code == 200
    assert r_off.json()["use_org_registry"] is False

    opts_off = agent_service._build_agent_options(model=None, resume_session_id=None)
    assert opts_off.setting_sources == ["project"]

    r_on = client.patch("/api/registry/org/settings", json={"use_org_registry": True})
    assert r_on.status_code == 200
    assert r_on.json()["use_org_registry"] is True

    # 3. Importar skill e plugin da org para o store local
    r_imp_skill = client.post(
        "/api/registry/org/import",
        json={"kind": "skill", "name": "realizar-projecao"},
    )
    assert r_imp_skill.status_code == 201
    assert r_imp_skill.json()["kind"] == "skill"
    assert r_imp_skill.json()["name"] == "realizar-projecao"
    assert (config.SKILLS_STORE_DIR / "realizar-projecao" / "scripts" / "calc.py").is_file()

    r_imp_plugin = client.post(
        "/api/registry/org/import",
        json={"kind": "plugin", "name": "produto-missao"},
    )
    assert r_imp_plugin.status_code == 201
    assert r_imp_plugin.json()["kind"] == "plugin"
    assert r_imp_plugin.json()["name"] == "produto-missao"
    assert (config.PLUGINS_STORE_DIR / "produto-missao" / ".claude-plugin" / "plugin.json").is_file()

    # 4. Adicionar marketplace mockado
    r_add_mp = client.post(
        "/api/registry/org/marketplaces/add",
        json={"cli_name": "claudeai-organization-library"},
    )
    assert r_add_mp.status_code == 200
    assert r_add_mp.json()["ok"] is True
    assert ["plugin", "marketplace", "add", "--claudeai", "claudeai-organization-library"] in cli_calls


def test_jwt_protection_and_google_oauth_flow(
    isolated_env: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Valida proteção JWT nas rotas, ?token= em artifacts raw, Google OAuth e restrição de domínio."""
    from urllib.parse import parse_qs, urlparse

    import httpx

    monkeypatch.setenv("GOOGLE_CLIENT_ID", "google-client-id-test")
    monkeypatch.setenv("GOOGLE_CLIENT_SECRET", "google-client-secret-test")
    monkeypatch.setenv("GOOGLE_REDIRECT_URI", "http://localhost:8000/api/auth/google/callback")
    monkeypatch.setenv("GOOGLE_ALLOWED_DOMAIN", "empresa.com")
    monkeypatch.setenv("FRONTEND_URL", "http://localhost:3000")

    with TestClient(app) as anon_client:
        # 1. Rotas protegidas exigem JWT (401 sem token ou com token inválido)
        assert anon_client.get("/api/conversations").status_code == 401
        assert anon_client.get("/api/auth/me").status_code == 401
        assert (
            anon_client.get(
                "/api/conversations",
                headers={"Authorization": "Bearer token.invalido.aqui"},
            ).status_code
            == 401
        )
        # /api/health e /api/auth/google/config são públicas
        assert anon_client.get("/api/health").status_code == 200

        cfg_res = anon_client.get("/api/auth/google/config")
        assert cfg_res.status_code == 200
        cfg_body = cfg_res.json()
        assert cfg_body["auth_required"] is True
        assert cfg_body["google_configured"] is True
        assert cfg_body["allowed_domain"] == "empresa.com"
        assert cfg_body["login_url"] == "/api/auth/google/login"

        # 2. /api/auth/google/login redireciona para o Google com state assinado e hd
        login_res = anon_client.get("/api/auth/google/login?next=/projetos", follow_redirects=False)
        assert login_res.status_code == 302
        location = login_res.headers["location"]
        assert location.startswith("https://accounts.google.com/o/oauth2/v2/auth?")
        query = parse_qs(urlparse(location).query)
        assert query["client_id"] == ["google-client-id-test"]
        assert query["hd"] == ["empresa.com"]
        state_token = query["state"][0]

        # 3. Mock de httpx.AsyncClient para /api/auth/google/callback
        fake_userinfo_queue: list[dict[str, Any]] = [
            {
                "sub": "sub-maria-001",
                "email": "maria@empresa.com",
                "email_verified": True,
                "name": "Maria Silva",
                "picture": "https://lh3.googleusercontent.com/maria.png",
                "hd": "empresa.com",
            },
            {
                "sub": "sub-joao-002",
                "email": "joao@empresa.com",
                "email_verified": True,
                "name": "João Souza",
                "picture": "https://lh3.googleusercontent.com/joao.png",
                "hd": "empresa.com",
            },
            {
                "sub": "sub-intruso-999",
                "email": "intruso@gmail.com",
                "email_verified": True,
                "name": "Intruso",
                "picture": "",
            },
        ]

        class FakeAsyncClient:
            def __init__(self, *args: Any, **kwargs: Any) -> None:
                pass

            async def __aenter__(self) -> "FakeAsyncClient":
                return self

            async def __aexit__(self, *args: Any) -> None:
                return None

            async def post(self, url: str, **kwargs: Any) -> httpx.Response:
                return httpx.Response(200, json={"access_token": "google-access-token-xyz"})

            async def get(self, url: str, **kwargs: Any) -> httpx.Response:
                payload = fake_userinfo_queue.pop(0)
                return httpx.Response(200, json=payload)

        monkeypatch.setattr(httpx, "AsyncClient", FakeAsyncClient)

        # Login sem convite: entra sem organização (papel é por organização)
        cb_res = anon_client.get(
            f"/api/auth/google/callback?code=auth-code-1&state={state_token}",
            follow_redirects=False,
        )
        assert cb_res.status_code == 302
        cb_loc = cb_res.headers["location"]
        assert cb_loc.startswith("http://localhost:3000/auth/callback#token=")
        maria_jwt = cb_loc.split("#token=", 1)[1]
        assert "unooria_token=" in cb_res.headers.get("set-cookie", "")

        me_res = anon_client.get(
            "/api/auth/me",
            headers={"Authorization": f"Bearer {maria_jwt}"},
        )
        assert me_res.status_code == 200
        me_body = me_res.json()
        assert me_body["email"] == "maria@empresa.com"
        assert me_body["picture_url"] == "https://lh3.googleusercontent.com/maria.png"
        assert me_body["role"] == "member"
        maria_org = anon_client.get(
            "/api/organization", headers={"Authorization": f"Bearer {maria_jwt}"}
        ).json()
        assert maria_org["id"] is None and maria_org["organizations"] == []

        # Segundo usuário Google também entra sem organização
        state_2 = jwt_auth_service.create_oauth_state("/")
        cb_res_2 = anon_client.get(
            f"/api/auth/google/callback?code=auth-code-2&state={state_2}",
            follow_redirects=False,
        )
        assert cb_res_2.status_code == 302
        joao_jwt = cb_res_2.headers["location"].split("#token=", 1)[1]
        me_joao = anon_client.get(
            "/api/auth/me",
            headers={"Authorization": f"Bearer {joao_jwt}"},
        ).json()
        assert me_joao["email"] == "joao@empresa.com"
        assert me_joao["role"] == "member"

        # 4. ?token= permite baixar /api/artifacts/{id}/raw sem header Authorization
        art_res = anon_client.post(
            "/api/artifacts",
            headers={"Authorization": f"Bearer {maria_jwt}"},
            json={
                "filename": "relatorio.md",
                "title": "Relatório JWT",
                "content": "# Conteúdo Protegido",
            },
        )
        assert art_res.status_code == 201
        art_id = art_res.json()["id"]

        # Sem cookie e sem token -> 401
        anon_client.cookies.clear()
        assert anon_client.get(f"/api/artifacts/{art_id}/raw").status_code == 401
        # Com ?token= -> 200
        raw_res = anon_client.get(f"/api/artifacts/{art_id}/raw?token={maria_jwt}")
        assert raw_res.status_code == 200
        assert "Conteúdo Protegido" in raw_res.text

        # 5. Bloqueio por GOOGLE_ALLOWED_DOMAIN
        state_3 = jwt_auth_service.create_oauth_state("/")
        blocked_res = anon_client.get(
            f"/api/auth/google/callback?code=auth-code-3&state={state_3}",
            follow_redirects=False,
        )
        assert blocked_res.status_code == 302
        assert blocked_res.headers["location"] == "http://localhost:3000/login?error=domain_not_allowed"
        assert database.get_org_user_by_email("intruso@gmail.com") is None

        # 6. Logout remove cookie
        logout_res = anon_client.post("/api/auth/user/logout")
        assert logout_res.status_code == 200
        assert logout_res.json() == {"ok": True}


def test_postgresql_real_connection_and_sqlite_migration(
    isolated_env: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Testa init_db, CRUD e migração SQLite->PostgreSQL contra o PostgreSQL real em schema isolado."""
    import sqlite3
    import uuid

    import psycopg

    pg_dsn = "postgresql://unooria:unooria_dev_password@127.0.0.1:5433/unooria_gpt"
    schema = f"test_{uuid.uuid4().hex[:12]}"

    # Prepara um SQLite legado em config.DB_PATH para validar a migração automática não-destrutiva
    config.DB_PATH.parent.mkdir(parents=True, exist_ok=True)
    legacy_conn = sqlite3.connect(str(config.DB_PATH))
    legacy_conn.executescript(
        """
        CREATE TABLE organization_settings (
            id INTEGER PRIMARY KEY CHECK (id = 1),
            name TEXT NOT NULL,
            domain TEXT NOT NULL DEFAULT '',
            use_org_mcps INTEGER NOT NULL DEFAULT 1,
            use_org_registry INTEGER NOT NULL DEFAULT 1,
            updated_at TEXT NOT NULL
        );
        CREATE TABLE org_users (
            id TEXT PRIMARY KEY,
            name TEXT NOT NULL,
            email TEXT NOT NULL UNIQUE,
            role TEXT NOT NULL DEFAULT 'member',
            avatar_color TEXT NOT NULL DEFAULT '#1B6EF3',
            is_default INTEGER NOT NULL DEFAULT 0,
            created_at TEXT NOT NULL
        );
        CREATE TABLE projects (
            id TEXT PRIMARY KEY,
            name TEXT NOT NULL,
            description TEXT NOT NULL DEFAULT '',
            color TEXT NOT NULL DEFAULT '#1B6EF3',
            instructions TEXT NOT NULL DEFAULT '',
            owner_id TEXT NOT NULL,
            visibility TEXT NOT NULL DEFAULT 'private',
            org_default_role TEXT NOT NULL DEFAULT 'viewer',
            share_token TEXT UNIQUE,
            created_at TEXT NOT NULL,
            updated_at TEXT NOT NULL
        );
        CREATE TABLE conversations (
            id TEXT PRIMARY KEY,
            title TEXT NOT NULL,
            model TEXT,
            claude_session_id TEXT,
            project_id TEXT,
            owner_id TEXT,
            permission_mode TEXT NOT NULL DEFAULT 'default',
            created_at TEXT NOT NULL,
            updated_at TEXT NOT NULL
        );
        CREATE TABLE messages (
            id TEXT PRIMARY KEY,
            conversation_id TEXT NOT NULL,
            role TEXT NOT NULL,
            content TEXT NOT NULL DEFAULT '',
            thinking TEXT NOT NULL DEFAULT '',
            tool_calls_json TEXT NOT NULL DEFAULT '[]',
            attachments_json TEXT NOT NULL DEFAULT '[]',
            created_at TEXT NOT NULL
        );
        INSERT INTO organization_settings VALUES (1, 'Org Migrada PG', 'migrada.local', 1, 1, '2026-01-01T00:00:00Z');
        INSERT INTO org_users VALUES ('owner-default', 'Admin Legado', 'admin@migrada.local', 'admin', '#1B6EF3', 1, '2026-01-01T00:00:00Z');
        INSERT INTO projects VALUES ('proj-legado', 'Projeto Legado', 'Desc', '#1B6EF3', 'Inst', 'owner-default', 'private', 'viewer', 'tok-legado', '2026-01-01T00:00:00Z', '2026-01-01T00:00:00Z');
        INSERT INTO conversations VALUES ('conv-legada', 'Conversa Legada', 'sonnet', NULL, 'proj-legado', 'owner-default', 'default', '2026-01-01T00:00:00Z', '2026-01-01T00:00:00Z');
        INSERT INTO messages VALUES ('msg-legada', 'conv-legada', 'user', 'Olá Postgres', '', '[]', '[]', '2026-01-01T00:00:01Z');
        """
    )
    legacy_conn.commit()
    legacy_conn.close()

    with psycopg.connect(pg_dsn, autocommit=True) as admin_conn:
        admin_conn.execute(f'CREATE SCHEMA "{schema}"')

    try:
        monkeypatch.setenv("DATABASE_URL", pg_dsn)
        monkeypatch.setenv("PG_SEARCH_PATH", schema)

        database.init_db()

        # Valida migração não-destrutiva para o PostgreSQL
        assert database.get_organization_settings()["name"] == "Org Migrada PG"
        migrated_proj = database.get_project("proj-legado")
        assert migrated_proj is not None
        assert migrated_proj["name"] == "Projeto Legado"
        migrated_conv = database.get_conversation_with_messages("conv-legada")
        assert migrated_conv is not None
        assert len(migrated_conv["messages"]) == 1
        assert migrated_conv["messages"][0]["content"] == "Olá Postgres"

        # Valida CRUD e upsert Google no PostgreSQL real
        g_user = database.upsert_google_user(
            google_sub="pg-sub-1",
            email="dev@migrada.local",
            name="Dev PG",
            picture_url="https://example.com/dev.png",
            hd="migrada.local",
        )
        assert g_user["role"] == "member"
        assert database.get_org_user_by_google_sub("pg-sub-1") is not None

        new_proj = database.create_project(
            project_id="proj-pg-new",
            name="Projeto PG",
            owner_id=g_user["id"],
            share_token="tok-pg-new",
        )
        assert new_proj["id"] == "proj-pg-new"
        counts = database.count_project_resources("proj-legado")
        assert counts["conversation_count"] == 1

        new_conv = database.create_conversation(
            conv_id="conv-pg-new",
            title="Conversa PG",
            project_id=new_proj["id"],
            owner_id=g_user["id"],
        )
        assert new_conv["title"] == "Conversa PG"
    finally:
        database.close_pools()
        with psycopg.connect(pg_dsn, autocommit=True) as admin_conn:
            admin_conn.execute(f'DROP SCHEMA IF EXISTS "{schema}" CASCADE')


def test_plugin_instalado_da_org_aparece_com_skills(client, monkeypatch, tmp_path):
    """Plugin instalado por "Instalar da Org" sai do --available e não é synced:
    a visão da org precisa listá-lo como instalado, com as skills."""
    import asyncio
    import json as _json

    from app.services import registry_service

    plugin_dir = tmp_path / "cache" / "claudeai-org-mp" / "meu-plugin" / "0001"
    (plugin_dir / ".claude-plugin").mkdir(parents=True)
    (plugin_dir / ".claude-plugin" / "plugin.json").write_text(
        _json.dumps({"name": "meu-plugin", "description": "Plugin da org"}), encoding="utf-8"
    )
    for skill in ("skill-a", "skill-b"):
        (plugin_dir / "skills" / skill).mkdir(parents=True)
        (plugin_dir / "skills" / skill / "SKILL.md").write_text(
            f"---\nname: {skill}\ndescription: x\n---\n", encoding="utf-8"
        )

    async def fake_meta(force_refresh: bool = False):
        return {
            "installed": [{
                "id": "meu-plugin@claudeai-org-mp", "version": "0001", "scope": "user",
                "enabled": True, "installPath": str(plugin_dir),
            }],
            "available": [],
            "marketplaces_json": [],
            "marketplaces_text": "",
        }

    monkeypatch.setattr(registry_service, "_fetch_org_cli_metadata", fake_meta)
    monkeypatch.setattr(registry_service, "_synced_plugins_dir", lambda: tmp_path / "nada")
    monkeypatch.setattr(registry_service, "_synced_skills_dir", lambda: tmp_path / "nada")
    monkeypatch.setattr(registry_service, "_user_skills_dir", lambda: tmp_path / "nada")

    async def no_reconcile(force: bool = False):
        return False, []

    monkeypatch.setattr(registry_service, "reconcile_org_plugins", no_reconcile)

    overview = asyncio.run(registry_service.get_org_registry_overview())
    plugin = next(p for p in overview.plugins if p.name == "meu-plugin")
    assert plugin.status == "installed"
    assert plugin.enabled is True
    assert plugin.description == "Plugin da org"
    assert sorted(plugin.skills_included) == ["skill-a", "skill-b"]


def _org_reconcile_env(monkeypatch, tmp_path, installed: list[dict]):
    """CLI falso para a atualização automática dos plugins da org.

    ``installed`` é a saída de ``plugin list --json``; ``plugin update`` troca a
    versão de ``outro@claudeai-mp-b`` para 0002, como faria o CLI de verdade.
    """
    import json as _json
    import subprocess as _subprocess

    from app.services import registry_service

    bucket = tmp_path / "synced" / "bucket-1"
    bucket.mkdir(parents=True)
    (bucket / "manifest.json").write_text(
        _json.dumps({"plugins": [{
            "name": "produto-missao", "version": "0008",
            "marketplaceName": "org/plugin-produto-missao",
            "installationPreference": "auto_install",
        }]}),
        encoding="utf-8",
    )
    monkeypatch.setattr(registry_service, "_synced_plugins_dir", lambda: tmp_path / "synced")
    monkeypatch.setattr(registry_service, "_synced_skills_dir", lambda: tmp_path / "nada")
    monkeypatch.setattr(registry_service, "_user_skills_dir", lambda: tmp_path / "nada")
    monkeypatch.setattr(registry_service, "_resolve_cli_path", lambda: "claude")
    registry_service._ORG_RECONCILE_STATE["last_run"] = 0.0
    registry_service.invalidate_org_registry_cache()

    state = {"installed": [dict(i) for i in installed]}
    calls: list[list[str]] = []

    def fake_run(cmd, **kwargs):
        args = cmd[1:]
        calls.append(args)
        out = b""
        if args == ["plugin", "list", "--json"]:
            out = _json.dumps(state["installed"]).encode()
        elif args == ["plugin", "list", "--available", "--json"]:
            out = b'{"installed": [], "available": []}'
        elif args == ["plugin", "marketplace", "list", "--json"]:
            out = b"[]"
        elif args[:2] == ["plugin", "uninstall"]:
            state["installed"] = [i for i in state["installed"] if i["id"] != args[2]]
            # Sem a cópia do usuário, a da org deixa de estar sobreposta.
            for i in state["installed"]:
                i.pop("noteDetails", None)
        elif args[:2] == ["plugin", "update"]:
            for i in state["installed"]:
                if i["id"] == args[2] == "outro@claudeai-mp-b":
                    i["version"] = "0002"
        return _subprocess.CompletedProcess(cmd, 0, out, b"")

    monkeypatch.setattr(registry_service.subprocess, "run", fake_run)
    return registry_service, calls


def test_org_plugins_reconcile_remove_copia_duplicada_e_atualiza(client, monkeypatch, tmp_path):
    """Cópia instalada pelo usuário de plugin que a org já entrega é removida;
    plugin de marketplace da org sem cópia synced é atualizado; o resto fica."""
    import asyncio

    registry_service, calls = _org_reconcile_env(monkeypatch, tmp_path, [
        {"id": "produto-missao@synced", "version": "0008", "scope": "synced",
         "noteDetails": [{"type": "synced-plugin-shadowed",
                          "related": "produto-missao@claudeai-mp-a"}]},
        {"id": "produto-missao@claudeai-mp-a", "version": "0008", "scope": "user"},
        {"id": "outro@claudeai-mp-b", "version": "0001", "scope": "user"},
        {"id": "figma@claude-plugins-official", "version": "1.0.0", "scope": "user"},
    ])

    overview = asyncio.run(registry_service.get_org_registry_overview(force_refresh=True))

    assert ["plugin", "uninstall", "produto-missao@claudeai-mp-a", "--scope", "user"] in calls
    assert ["plugin", "marketplace", "update", "claudeai-mp-b"] in calls
    assert ["plugin", "update", "outro@claudeai-mp-b", "--scope", "user", "--yes"] in calls
    # Plugin de marketplace público não é tocado.
    assert not any("figma@claude-plugins-official" in c for c in calls)
    assert not any(c[:3] == ["plugin", "marketplace", "update"] and c[3] == "claudeai-mp-a"
                   for c in calls if len(c) > 3)

    produto = next(p for p in overview.plugins if p.name == "produto-missao")
    assert produto.status == "installed"
    assert len(overview.sync_notes) == 2
    assert any("produto-missao" in n and "duplicada" in n for n in overview.sync_notes)
    assert any("v0001 → v0002" in n for n in overview.sync_notes)


def test_org_plugins_reconcile_respeita_intervalo(client, monkeypatch, tmp_path):
    """Sem clicar em Atualizar, a atualização automática roda no máximo a cada 30 min."""
    import asyncio

    registry_service, calls = _org_reconcile_env(monkeypatch, tmp_path, [
        {"id": "outro@claudeai-mp-b", "version": "0001", "scope": "user"},
    ])

    asyncio.run(registry_service.get_org_registry_overview())
    first = [c for c in calls if c[:2] == ["plugin", "update"]]
    assert len(first) == 1

    asyncio.run(registry_service.get_org_registry_overview())
    assert len([c for c in calls if c[:2] == ["plugin", "update"]]) == 1

    asyncio.run(registry_service.get_org_registry_overview(force_refresh=True))
    assert len([c for c in calls if c[:2] == ["plugin", "update"]]) == 2


def test_atualizar_forca_sync_da_org_e_automatico_nao(client, monkeypatch, tmp_path):
    """Só o Atualizar abre a sessão curta que faz o CLI baixar a versão nova da org."""
    import asyncio

    registry_service, calls = _org_reconcile_env(monkeypatch, tmp_path, [])

    def is_sync(c):
        return c[:1] == ["-p"]

    asyncio.run(registry_service.get_org_registry_overview())
    assert not any(is_sync(c) for c in calls)

    asyncio.run(registry_service.get_org_registry_overview(force_refresh=True))
    sync_calls = [c for c in calls if is_sync(c)]
    assert len(sync_calls) == 1
    assert "--model" in sync_calls[0] and "haiku" in sync_calls[0]
    # O sync acontece antes de ler o estado dos plugins.
    first_sync = calls.index(sync_calls[0])
    assert ["plugin", "list", "--json"] in calls[first_sync:]


def test_org_plugin_sobreposto_mostra_versao_ativa(client, monkeypatch, tmp_path):
    """Selo Sobreposto informa qual cópia está na frente e a versão dela."""
    import asyncio

    registry_service, _ = _org_reconcile_env(monkeypatch, tmp_path, [
        {"id": "produto-missao@synced", "version": "0008", "scope": "synced",
         "noteDetails": [{"type": "synced-plugin-shadowed",
                          "related": "produto-missao@claude-plugins-official"}]},
        {"id": "produto-missao@claude-plugins-official", "version": "0003", "scope": "user"},
    ])

    overview = asyncio.run(registry_service.get_org_registry_overview(force_refresh=True))
    produto = next(p for p in overview.plugins if p.name == "produto-missao")
    assert produto.status == "shadowed"
    assert produto.shadowed_by == "produto-missao@claude-plugins-official"
    assert produto.active_version == "0003"
    assert overview.sync_notes == []


def test_install_org_plugin_recusa_duplicata_do_synced(client, monkeypatch, tmp_path):
    import asyncio

    registry_service, calls = _org_reconcile_env(monkeypatch, tmp_path, [])
    res = asyncio.run(registry_service.install_org_plugin("produto-missao@claudeai-mp-a"))
    assert res.ok is False
    assert "já vem instalado pela organização" in res.message
    assert not any(c[:2] == ["plugin", "install"] for c in calls)


def test_org_members_admin_only_no_impersonation_and_invite_link(client: TestClient) -> None:
    # Admin (usuário padrão do fixture) convida membros.
    r_admin2 = client.post(
        "/api/organization/users",
        json={"name": "Isa", "email": "Isa@Empresa.com", "role": "admin"},
    )
    assert r_admin2.status_code == 201
    isa = r_admin2.json()
    assert isa["status"] == "invited"
    assert isa["email"] == "isa@empresa.com"
    r_member = client.post(
        "/api/organization/users",
        json={"name": "Felipe", "email": "felipe@empresa.com", "role": "member"},
    )
    felipe_id = r_member.json()["id"]

    # Usuário-semente fica fora da lista quando o login é obrigatório.
    users = client.get("/api/organization").json()["users"]
    assert {u["email"] for u in users} == {"isa@empresa.com", "felipe@empresa.com"}

    # Membro comum não gerencia a org.
    as_felipe = _auth_as(felipe_id)
    assert client.patch("/api/organization", json={"name": "X"}, headers=as_felipe).status_code == 403
    assert (
        client.post(
            "/api/organization/users",
            json={"name": "Z", "email": "z@empresa.com"},
            headers=as_felipe,
        ).status_code
        == 403
    )
    assert client.delete(f"/api/organization/users/{isa['id']}", headers=as_felipe).status_code == 403
    assert (
        client.patch(
            f"/api/organization/users/{felipe_id}", json={"role": "admin"}, headers=as_felipe
        ).status_code
        == 403
    )

    # X-User-Id não troca mais de perfil.
    me = client.get("/api/organization", headers={**as_felipe, "X-User-Id": isa["id"]}).json()
    assert me["current_user"]["id"] == felipe_id

    # Último admin não pode ser rebaixado nem removido; a si mesmo também não.
    as_isa = _auth_as(isa["id"])
    r_demote = client.patch(f"/api/organization/users/{isa['id']}", json={"role": "member"}, headers=as_isa)
    assert r_demote.status_code == 400
    assert client.delete(f"/api/organization/users/{isa['id']}", headers=as_isa).status_code == 400

    # Promover Felipe libera rebaixar Isa.
    r_promote = client.patch(f"/api/organization/users/{felipe_id}", json={"role": "admin"}, headers=as_isa)
    assert r_promote.status_code == 200
    assert r_promote.json()["role"] == "admin"
    assert client.patch(f"/api/organization/users/{isa['id']}", json={"role": "member"}).status_code == 200

    # Primeiro login com o mesmo e-mail vincula ao cadastro convidado (mesmo ID).
    logged = database.upsert_google_user(
        google_sub="google-isa", email="isa@empresa.com", name="Isabela"
    )
    assert logged["id"] == isa["id"]
    users = {u["id"]: u for u in client.get("/api/organization").json()["users"]}
    assert users[isa["id"]]["status"] == "active"
    assert users[felipe_id]["status"] == "invited"



def test_multiple_organizations_invites_visibility_and_org_mcps(client: TestClient) -> None:
    # Pessoa que entra sem convite fica sem organização e cria a própria.
    maria = database.upsert_google_user(google_sub="g-maria", email="maria@x.com", name="Maria")
    as_maria = _auth_as(maria["id"])
    detail = client.get("/api/organization", headers=as_maria).json()
    assert detail["id"] is None and detail["organizations"] == []
    assert (
        client.post(
            "/api/organization/users", json={"name": "A", "email": "a@x.com"}, headers=as_maria
        ).status_code
        == 400
    )

    r_new = client.post("/api/organizations", json={"name": "Org da Maria"}, headers=as_maria)
    assert r_new.status_code == 201
    maria_org = r_new.json()
    assert maria_org["name"] == "Org da Maria" and maria_org["role"] == "admin"
    assert [u["email"] for u in maria_org["users"]] == ["maria@x.com"]

    # Convite por e-mail; o primeiro login com o mesmo e-mail vincula a conta.
    r_inv = client.post(
        "/api/organization/users",
        json={"name": "João", "email": "joao@x.com", "role": "member"},
        headers=as_maria,
    )
    assert r_inv.status_code == 201 and r_inv.json()["status"] == "invited"
    joao = database.upsert_google_user(google_sub="g-joao", email="joao@x.com", name="João S.")
    assert joao["id"] == r_inv.json()["id"]
    as_joao = _auth_as(joao["id"])
    joao_detail = client.get("/api/organization", headers=as_joao).json()
    assert joao_detail["id"] == maria_org["id"] and joao_detail["role"] == "member"
    assert {u["email"]: u["status"] for u in joao_detail["users"]} == {
        "maria@x.com": "active",
        "joao@x.com": "active",
    }

    # Orgs são separadas: membros, projetos "da organização" e MCPs da org.
    default_users = {u["email"] for u in client.get("/api/organization").json()["users"]}
    assert "joao@x.com" not in default_users and "maria@x.com" not in default_users

    p_default = client.post(
        "/api/projects", json={"name": "Do default", "visibility": "organization"}
    ).json()
    p_maria = client.post(
        "/api/projects",
        json={"name": "Da Maria", "visibility": "organization"},
        headers=as_maria,
    ).json()
    joao_projects = {p["id"] for p in client.get("/api/projects", headers=as_joao).json()}
    assert p_maria["id"] in joao_projects and p_default["id"] not in joao_projects

    mcp_body = {"name": "mcp-default", "transport": "http", "url": "https://a.example/mcp"}
    mcp_default = client.post("/api/mcp/custom", json=mcp_body).json()
    mcp_maria = client.post(
        "/api/mcp/custom",
        json={**mcp_body, "name": "mcp-maria"},
        headers=as_maria,
    ).json()
    joao_mcps = {m["name"] for m in client.get("/api/mcp", headers=as_joao).json()["custom_servers"]}
    assert joao_mcps == {"mcp-maria"}
    # Membro não gerencia MCP da org; MCP de outra org nem aparece.
    assert client.delete(f"/api/mcp/custom/{mcp_maria['id']}", headers=as_joao).status_code == 403
    assert (
        client.post("/api/mcp/custom", json={**mcp_body, "name": "x"}, headers=as_joao).status_code
        == 403
    )
    assert client.delete(f"/api/mcp/custom/{mcp_default['id']}", headers=as_maria).status_code == 404

    # Participar de duas orgs e trocar a ativa.
    client.post("/api/organization/users", json={"name": "João", "email": "joao@x.com"})
    orgs = client.get("/api/organization", headers=as_joao).json()["organizations"]
    assert len(orgs) == 2
    r_act = client.post(
        f"/api/organizations/{database.DEFAULT_ORG_ID}/activate", headers=as_joao
    )
    assert r_act.status_code == 200 and r_act.json()["id"] == database.DEFAULT_ORG_ID
    joao_mcps = {m["name"] for m in client.get("/api/mcp", headers=as_joao).json()["custom_servers"]}
    assert joao_mcps == {"mcp-default"}
    # Não ativa org de que não participa.
    other = client.post("/api/organizations", json={"name": "Outra"}).json()
    assert client.post(f"/api/organizations/{other['id']}/activate", headers=as_joao).status_code == 404

    # Último admin não sai; membro sai e a conta continua existindo.
    assert client.post("/api/organization/leave", headers=as_maria).status_code == 400
    client.post(f"/api/organizations/{maria_org['id']}/activate", headers=as_joao)
    r_leave = client.post("/api/organization/leave", headers=as_joao)
    assert r_leave.status_code == 200
    assert r_leave.json()["id"] == database.DEFAULT_ORG_ID
    assert database.get_org_user(joao["id"]) is not None
    maria_emails = {u["email"] for u in client.get("/api/organization", headers=as_maria).json()["users"]}
    assert maria_emails == {"maria@x.com"}


def test_plugin_synced_usa_geracao_do_manifest(client, monkeypatch, tmp_path):
    """Com gerações antigas sobrando, vale a que o manifest aponta (versão e skills)."""
    import asyncio
    import json as _json

    registry_service, _ = _org_reconcile_env(monkeypatch, tmp_path, [])
    bucket = tmp_path / "synced" / "bucket-1"
    (bucket / "manifest.json").write_text(
        _json.dumps({"plugins": [{
            "name": "produto-missao", "version": "0009", "generation": 10,
            "marketplaceName": "org/plugin-produto-missao",
            "installationPreference": "auto_install",
        }]}),
        encoding="utf-8",
    )
    for folder, version, skills in (
        ("produto-missao", "0.7.0", ["avaliacao-inicial"]),
        ("produto-missao~g9", "0.7.5", ["avaliacao-inicial"]),
        ("produto-missao~g10", "0.8.0", ["avaliacao-inicial", "gerar-ideias"]),
    ):
        d = bucket / folder
        (d / ".claude-plugin").mkdir(parents=True)
        (d / ".claude-plugin" / "plugin.json").write_text(
            _json.dumps({"name": "produto-missao", "version": version}), encoding="utf-8"
        )
        for sk in skills:
            (d / "skills" / sk).mkdir(parents=True)
            (d / "skills" / sk / "SKILL.md").write_text("---\nname: x\n---\n", encoding="utf-8")

    async def fake_meta(force_refresh: bool = False):
        return {
            "installed": [{
                "id": "produto-missao@synced", "version": "0.7.0", "scope": "synced",
                "installPath": str(bucket / "produto-missao"),
            }],
            "available": [], "marketplaces_json": [], "marketplaces_text": "",
        }

    async def no_reconcile(force: bool = False):
        return False, []

    monkeypatch.setattr(registry_service, "_fetch_org_cli_metadata", fake_meta)
    monkeypatch.setattr(registry_service, "reconcile_org_plugins", no_reconcile)

    overview = asyncio.run(registry_service.get_org_registry_overview())
    produto = next(p for p in overview.plugins if p.name == "produto-missao")
    assert produto.version == "0.8.0"
    assert produto.skills_included == ["avaliacao-inicial", "gerar-ideias"]
    assert produto.install_path.endswith("produto-missao~g10")

    # Sem a geração do manifest em disco, a mais nova numericamente (g10 > g9).
    (bucket / "manifest.json").write_text(
        _json.dumps({"plugins": [{"name": "produto-missao", "version": "0009"}]}), encoding="utf-8"
    )
    import shutil as _shutil
    _shutil.rmtree(bucket / "produto-missao")
    overview = asyncio.run(registry_service.get_org_registry_overview())
    produto = next(p for p in overview.plugins if p.name == "produto-missao")
    assert produto.install_path.endswith("produto-missao~g10")



def test_limpeza_do_sync_da_org(client, monkeypatch, tmp_path):
    """Gerações anteriores à do manifest, .staging parado e cache de plugin da org
    desinstalado saem; geração vigente, mais nova e itens recentes ficam."""
    import json as _json
    import os as _os
    import time as _time

    from app import config as _config
    from app.services import registry_service

    home = tmp_path / "claude"
    plugins_root = home / "plugins" / "synced"
    skills_root = home / "skills" / "synced"
    monkeypatch.setattr(registry_service, "_synced_plugins_dir", lambda: plugins_root)
    monkeypatch.setattr(registry_service, "_synced_skills_dir", lambda: skills_root)
    monkeypatch.setattr(_config, "claude_home", lambda: home)

    now = _time.time()
    old = now - 2 * 3600

    def make(path, mtime=old, version="0.0.0"):
        (path / ".claude-plugin").mkdir(parents=True, exist_ok=True)
        f = path / ".claude-plugin" / "plugin.json"
        f.write_text(_json.dumps({"version": version}), encoding="utf-8")
        _os.utime(f, (mtime, mtime))

    bucket = plugins_root / "b1"
    bucket.mkdir(parents=True)
    (bucket / "manifest.json").write_text(_json.dumps({"plugins": [
        {"name": "produto", "generation": 4},
        {"name": "produto-extra"},
    ]}), encoding="utf-8")
    for d in ("produto", "produto~g2", "produto~g4", "produto~g5", "produto-extra"):
        make(bucket / d)
        (bucket / f"{d}.meta.json").write_text("{}", encoding="utf-8")

    for root in (plugins_root / "b1", skills_root / "s1"):
        make(root / ".staging" / "11" / "velho")
        make(root / ".staging" / "12" / "novo", mtime=now)

    cache = home / "plugins" / "cache"
    make(cache / "claudeai-desinstalado" / "x" / "0001")
    make(cache / "claudeai-em-uso" / "y" / "0002")
    make(cache / "outro-marketplace" / "z" / "1.0.0")
    (home / "plugins" / "installed_plugins.json").write_text(_json.dumps({"version": 2, "plugins": {
        "y@claudeai-em-uso": [{"installPath": str(cache / "claudeai-em-uso" / "y" / "0002")}],
    }}), encoding="utf-8")

    removed = registry_service.prune_stale_synced_items(now=now)

    remaining = sorted(p.name for p in bucket.iterdir())
    assert remaining == sorted([
        ".staging", "manifest.json", "produto-extra", "produto-extra.meta.json",
        "produto~g4", "produto~g4.meta.json", "produto~g5", "produto~g5.meta.json",
    ])
    for root in (plugins_root / "b1", skills_root / "s1"):
        assert sorted(p.name for p in (root / ".staging").iterdir()) == ["12"]
    assert sorted(p.name for p in cache.iterdir()) == ["claudeai-em-uso", "outro-marketplace"]
    assert "plugins/synced/b1/produto" in removed and "plugins/cache/claudeai-desinstalado" in removed

    # Geração vigente recém-chegada: as anteriores esperam (resposta em andamento).
    make(bucket / "produto~g3")
    make(bucket / "produto~g4", mtime=now)
    registry_service.prune_stale_synced_items(now=now)
    assert (bucket / "produto~g3").is_dir()


def test_sessoes_esperam_o_sync_da_org(client, monkeypatch):
    """Conversa (inclusive antiga, com resume) e Atualizar começam com a versão nova."""
    from app import config as _config
    from app.services import agent_service

    env = _config.build_org_sync_session_env()
    assert env["CLAUDE_CODE_SYNC_PLUGIN_INSTALL"] == "1"
    # Sem estas o modo headless só sincroniza se a flag da conta vier ligada.
    assert env["CLAUDE_CODE_SYNC_PLUGINS"] == "1"
    assert env["CLAUDE_CODE_SYNC_SKILLS"] == "1"
    forced = _config.build_org_sync_session_env(forced=True)
    assert forced["CLAUDE_CODE_SYNC_PLUGINS"] == "1"
    assert int(forced["CLAUDE_CODE_SYNC_PLUGINS_INSTALL_TIMEOUT_MS"]) > 30000

    monkeypatch.setattr(agent_service.database, "get_use_org_registry", lambda: True)
    options = agent_service._build_agent_options(model=None, resume_session_id="sessao-antiga")
    assert options.env["CLAUDE_CODE_SYNC_PLUGIN_INSTALL"] == "1"
    assert options.env["CLAUDE_CODE_SYNC_PLUGINS"] == "1"
    assert options.resume == "sessao-antiga"

    monkeypatch.setattr(agent_service.database, "get_use_org_registry", lambda: False)
    options = agent_service._build_agent_options(model=None, resume_session_id=None)
    assert "CLAUDE_CODE_SYNC_PLUGIN_INSTALL" not in options.env


def test_conversa_ocupada_por_outra_pessoa(
    client: TestClient,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Memória central: uma pessoa por vez em cada conversa; a trava sai no fim do turno."""

    async def fake_auth_status() -> AuthStatusResponse:
        return AuthStatusResponse(
            logged_in=True,
            auth_method="claude.ai",
            api_provider="firstParty",
            cli_available=True,
            cli_version="2.1.299",
        )

    monkeypatch.setattr(auth_service, "get_auth_status", fake_auth_status)

    class FakeClient:
        def __init__(self, options: Any = None, **kwargs: Any) -> None:
            pass

        async def __aenter__(self) -> "FakeClient":
            return self

        async def __aexit__(self, *exc: Any) -> bool:
            return False

        async def query(self, prompt: str, session_id: str = "default") -> None:
            return None

        async def receive_response(self):
            yield SystemMessage(subtype="init", data={"session_id": "sess-lock"})
            yield AssistantMessage(content=[TextBlock(text="ok")], model="m", session_id="sess-lock")
            yield ResultMessage(
                subtype="success", duration_ms=1, duration_api_ms=1, is_error=False,
                num_turns=1, session_id="sess-lock", result="ok",
            )

        async def interrupt(self) -> None:
            return None

    monkeypatch.setattr(agent_service, "ClaudeSDKClient", FakeClient)

    conv_id = client.post("/api/conversations", json={"title": "Compartilhada"}).json()["id"]
    other = database.create_org_user(user_id="user-outro", name="Maria", email="maria@exemplo.com")
    assert database.try_lock_conversation(conv_id, "outro-turno", other["id"], 120)[0] is True

    res = client.post("/api/chat/stream", json={"conversation_id": conv_id, "message": "oi"})
    events = _parse_sse_lines(res.text)
    assert [e["type"] for e in events] == ["error"]
    assert events[0]["code"] == "CONVERSATION_BUSY"
    assert events[0]["message"].startswith("Maria está conversando")
    assert len(client.get(f"/api/conversations/{conv_id}").json()["messages"]) == 0

    database.release_conversation_lock(conv_id, "outro-turno")
    for _ in range(2):  # dois turnos seguidos: a trava é liberada ao fim de cada um
        events = _parse_sse_lines(
            client.post("/api/chat/stream", json={"conversation_id": conv_id, "message": "oi"}).text
        )
        assert events[-1]["type"] == "done"


def test_token_do_github_das_missoes(client: TestClient, monkeypatch: pytest.MonkeyPatch) -> None:
    from fastapi import HTTPException

    from app.services import github_credentials_service

    monkeypatch.delenv("MISSOES_GITHUB_TOKEN", raising=False)
    r = client.get("/api/auth/github")
    assert r.status_code == 200
    assert r.json()["configured"] is False and r.json()["source"] == "nenhum"

    async def fake_validate(token: str) -> dict[str, Any]:
        if token != "github_pat_bom":
            raise HTTPException(status_code=400, detail="O GitHub recusou o token (inválido ou expirado).")
        return {"login": "ana", "name": "Ana Souza", "email": "ana@x.org", "can_push": True}

    monkeypatch.setattr(github_credentials_service, "_validate", fake_validate)
    assert client.put("/api/auth/github", json={"token": "github_pat_ruim"}).status_code == 400
    assert client.put("/api/auth/github", json={"token": "com espaço"}).status_code == 400

    r = client.put("/api/auth/github", json={"token": " github_pat_bom "})
    assert r.status_code == 200
    body = r.json()
    assert body["configured"] is True and body["source"] == "usuario" and body["login"] == "ana"
    assert "token" not in body
    assert config.build_sanitized_subprocess_env()["MISSOES_GITHUB_TOKEN"] == "github_pat_bom"

    r = client.delete("/api/auth/github")
    assert r.status_code == 200 and r.json()["configured"] is False
    assert config.load_github_credentials() is None
