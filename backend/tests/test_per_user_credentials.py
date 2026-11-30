"""Isolamento da credencial do Claude por usuário (CLAUDE_CREDENTIALS_PER_USER)."""

from __future__ import annotations

from app import config


def test_cada_usuario_tem_config_e_token_proprios(monkeypatch, tmp_path):
    monkeypatch.setenv("CLAUDE_CREDENTIALS_PER_USER", "true")
    monkeypatch.setattr(config, "CLAUDE_USERS_DIR", tmp_path / "claude-users")
    monkeypatch.setattr(config, "SUBSCRIPTION_TOKEN_PATH", tmp_path / "global_token.json")

    tok_a = config.CURRENT_USER_ID.set("user-a")
    config.save_oauth_token("sk-ant-oat01-token-a")
    env_a = config.build_sanitized_subprocess_env()
    config.CURRENT_USER_ID.reset(tok_a)

    tok_b = config.CURRENT_USER_ID.set("user-b")
    env_b = config.build_sanitized_subprocess_env()
    config.CURRENT_USER_ID.reset(tok_b)

    assert env_a["CLAUDE_CONFIG_DIR"] == str(tmp_path / "claude-users" / "user-a" / "config")
    assert env_b["CLAUDE_CONFIG_DIR"] == str(tmp_path / "claude-users" / "user-b" / "config")
    assert env_a["CLAUDE_CODE_OAUTH_TOKEN"] == "sk-ant-oat01-token-a"
    assert "CLAUDE_CODE_OAUTH_TOKEN" not in env_b
    assert not (tmp_path / "global_token.json").exists()


def test_cache_por_usuario_nao_vaza(monkeypatch):
    monkeypatch.setenv("CLAUDE_CREDENTIALS_PER_USER", "true")
    cache = config.PerUserCache({"items": None})

    tok = config.CURRENT_USER_ID.set("user-a")
    cache["items"] = ["plugin-da-org-a"]
    config.CURRENT_USER_ID.reset(tok)

    tok = config.CURRENT_USER_ID.set("user-b")
    assert cache["items"] is None
    config.CURRENT_USER_ID.reset(tok)


def test_modo_conta_unica_mantem_comportamento(monkeypatch, tmp_path):
    monkeypatch.delenv("CLAUDE_CREDENTIALS_PER_USER", raising=False)
    tok = config.CURRENT_USER_ID.set("user-a")
    try:
        env = config.build_sanitized_subprocess_env()
        assert "CLAUDE_CONFIG_DIR" not in env or env["CLAUDE_CONFIG_DIR"] == __import__("os").environ.get("CLAUDE_CONFIG_DIR")
        assert config.current_credentials_key() == "__global__"
    finally:
        config.CURRENT_USER_ID.reset(tok)


def test_pastas_sincronizadas_da_org_seguem_o_usuario(monkeypatch, tmp_path):
    from app.services import design_service, registry_service

    monkeypatch.setenv("CLAUDE_CREDENTIALS_PER_USER", "true")
    monkeypatch.setattr(config, "CLAUDE_USERS_DIR", tmp_path / "claude-users")

    tok = config.CURRENT_USER_ID.set("user-a")
    try:
        home_a = tmp_path / "claude-users" / "user-a" / "config"
        assert registry_service._synced_plugins_dir() == home_a / "plugins" / "synced"
        assert registry_service._synced_skills_dir() == home_a / "skills" / "synced"
        assert registry_service._user_skills_dir() == home_a / "skills"
        assert design_service._synced_plugins_dir() == home_a / "plugins" / "synced"
    finally:
        config.CURRENT_USER_ID.reset(tok)



def test_outro_usuario_retoma_sessao_compartilhada(monkeypatch, tmp_path):
    """Conversa de projeto compartilhado: quem continua recebe o transcript de quem começou."""
    import os
    from app.services import agent_service

    monkeypatch.setenv("CLAUDE_CREDENTIALS_PER_USER", "true")
    monkeypatch.setattr(config, "CLAUDE_USERS_DIR", tmp_path / "claude-users")
    monkeypatch.setattr(agent_service.Path, "home", lambda: tmp_path / "home")

    src = tmp_path / "claude-users" / "user-a" / "config" / "projects" / "-app-data-agent-workspace"
    src.mkdir(parents=True)
    (src / "sess-1.jsonl").write_text('{"v": "a"}\n')
    (src / "sess-1").mkdir()
    (src / "sess-1" / "agent-x.jsonl").write_text("{}\n")

    tok = config.CURRENT_USER_ID.set("user-b")
    try:
        assert agent_service.ensure_session_transcript("sess-1") is True
        dst = tmp_path / "claude-users" / "user-b" / "config" / "projects" / "-app-data-agent-workspace"
        assert (dst / "sess-1.jsonl").read_text() == '{"v": "a"}\n'
        assert (dst / "sess-1" / "agent-x.jsonl").is_file()

        # B continuou a conversa; depois A retoma e recebe a versão mais nova.
        (dst / "sess-1.jsonl").write_text('{"v": "a"}\n{"v": "b"}\n')
        os.utime(dst / "sess-1.jsonl", (2_000_000_000, 2_000_000_000))
        assert agent_service.ensure_session_transcript("inexistente") is False
        assert agent_service.ensure_session_transcript("../x") is False
    finally:
        config.CURRENT_USER_ID.reset(tok)

    tok = config.CURRENT_USER_ID.set("user-a")
    try:
        assert agent_service.ensure_session_transcript("sess-1") is True
        assert (src / "sess-1.jsonl").read_text().count("\n") == 2
    finally:
        config.CURRENT_USER_ID.reset(tok)
