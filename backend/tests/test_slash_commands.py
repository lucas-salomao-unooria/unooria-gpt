"""Comandos `/`: listagem a partir do initialize do CLI e posição no prompt."""

from __future__ import annotations

import asyncio

from app.services import agent_service, auth_service


def test_lista_comandos_normaliza_e_ordena(monkeypatch):
    async def fake_info(force_refresh: bool = False):
        return {
            "commands": [
                {"name": "produto-missao-entre-redes:avaliacao-inicial", "description": "Avalia", "argumentHint": "<material>"},
                {"name": "/compact", "description": "Compacta a conversa", "argumentHint": ""},
                {"name": "compact", "description": "duplicado"},
                {"name": "", "description": "sem nome"},
                "lixo",
            ]
        }

    monkeypatch.setattr(auth_service, "_get_server_info", fake_info)
    cmds = asyncio.run(auth_service.get_slash_commands())
    assert [c.name for c in cmds] == ["compact", "produto-missao-entre-redes:avaliacao-inicial"]
    assert cmds[0].argument_hint is None
    assert cmds[1].argument_hint == "<material>"


def test_sem_login_lista_vazia(monkeypatch):
    async def fake_info(force_refresh: bool = False):
        return None

    monkeypatch.setattr(auth_service, "_get_server_info", fake_info)
    assert asyncio.run(auth_service.get_slash_commands()) == []


def test_comando_fica_no_inicio_mesmo_com_documentos(tmp_path):
    doc = {
        "filename": "material.md",
        "file_type": "md",
        "char_count": 5,
        "workspace_extracted_rel": "docs/material.md",
        "workspace_extracted_abs": str(tmp_path / "material.md"),
        "extracted_path": str(tmp_path / "material.md"),
    }
    (tmp_path / "material.md").write_text("texto", encoding="utf-8")

    prompt = agent_service._build_prompt_with_documents("/avaliacao-inicial missão 3", [doc], [doc])
    assert prompt.startswith("/avaliacao-inicial missão 3")
    assert "material.md" in prompt

    normal = agent_service._build_prompt_with_documents("resuma", [doc], [doc])
    assert not normal.startswith("resuma")
    assert "## Solicitação do usuário\n\nresuma" in normal
