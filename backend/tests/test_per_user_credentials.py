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


def _central_memory_env(monkeypatch, tmp_path):
    """Banco SQLite isolado + modo multiusuário, para os testes da memória central."""
    from app import database

    monkeypatch.setenv("CLAUDE_CREDENTIALS_PER_USER", "true")
    monkeypatch.setattr(config, "CLAUDE_USERS_DIR", tmp_path / "claude-users")
    monkeypatch.setattr(config, "DB_PATH", tmp_path / "app.db")
    monkeypatch.setenv("DATABASE_URL", f"sqlite:///{tmp_path / 'app.db'}")
    monkeypatch.setattr("pathlib.Path.home", lambda: tmp_path / "home")
    database.init_db()
    database.create_conversation("conv-1", title="Compartilhada", model=None)
    return database


def _projects(tmp_path, user):
    return tmp_path / "claude-users" / user / "config" / "projects" / "-app-data-agent-workspace"


def _as_user(user):
    return config.CURRENT_USER_ID.set(user)


def test_memoria_central_entre_usuarios(monkeypatch, tmp_path):
    """Conversa de projeto compartilhado: a memória fica no banco, não na pasta de ninguém."""
    from app.services import transcript_service

    database = _central_memory_env(monkeypatch, tmp_path)
    sid = "0b6f3c1e-1111-4a5b-9c7d-000000000001"

    # A começa: o CLI escreve na pasta de A; no fim do turno vai para o banco.
    tok = _as_user("user-a")
    try:
        a_dir = _projects(tmp_path, "user-a")
        a_dir.mkdir(parents=True)
        (a_dir / f"{sid}.jsonl").write_text('{"v":"a"}\n')
        (a_dir / sid / "subagents").mkdir(parents=True)
        (a_dir / sid / "subagents" / "agent-x.jsonl").write_text("{}\n")
        assert transcript_service.persist("conv-1", sid) is True
        assert not (a_dir / f"{sid}.jsonl").exists()  # saiu da pasta do usuário
        assert not (a_dir / sid).exists()
    finally:
        config.CURRENT_USER_ID.reset(tok)

    stored = {r["subpath"]: r["content"] for r in database.list_session_transcripts(sid)}
    assert stored == {"": '{"v":"a"}\n', "subagents/agent-x.jsonl": "{}\n"}

    # B continua: recebe a memória do banco, o CLI acrescenta, volta para o banco.
    tok = _as_user("user-b")
    try:
        assert transcript_service.materialize(sid) is True
        b_file = _projects(tmp_path, "user-b") / f"{sid}.jsonl"
        assert b_file.read_text() == '{"v":"a"}\n'
        assert (b_file.parent / sid / "subagents" / "agent-x.jsonl").is_file()
        b_file.write_text('{"v":"a"}\n{"v":"b"}\n')
        transcript_service.persist("conv-1", sid)
    finally:
        config.CURRENT_USER_ID.reset(tok)

    # A volta e vê o que B fez, mesmo tendo uma cópia local antiga.
    tok = _as_user("user-a")
    try:
        a_file = _projects(tmp_path, "user-a") / f"{sid}.jsonl"
        a_file.write_text('{"v":"a"}\n')
        assert transcript_service.materialize(sid) is True
        assert a_file.read_text() == '{"v":"a"}\n{"v":"b"}\n'
        assert transcript_service.materialize("nao-existe") is False
        assert transcript_service.materialize("../x") is False
    finally:
        config.CURRENT_USER_ID.reset(tok)


def test_conversa_antiga_e_importada_para_a_memoria_central(monkeypatch, tmp_path):
    from app.services import transcript_service

    database = _central_memory_env(monkeypatch, tmp_path)
    sid = "0b6f3c1e-2222-4a5b-9c7d-000000000002"
    a_dir = _projects(tmp_path, "user-a")
    a_dir.mkdir(parents=True)
    (a_dir / f"{sid}.jsonl").write_text('{"v":"antiga"}\n')

    tok = _as_user("user-b")
    try:
        assert transcript_service.materialize(sid) is True  # veio da pasta de A
        transcript_service.persist("conv-1", sid)
    finally:
        config.CURRENT_USER_ID.reset(tok)
    assert database.list_session_transcripts(sid)[0]["content"] == '{"v":"antiga"}\n'


def test_sessao_nova_apaga_memoria_antiga_da_conversa(monkeypatch, tmp_path):
    from app.services import transcript_service

    database = _central_memory_env(monkeypatch, tmp_path)
    tok = _as_user("user-a")
    try:
        d = _projects(tmp_path, "user-a")
        d.mkdir(parents=True)
        for sid in ("sess-velha", "sess-nova"):
            (d / f"{sid}.jsonl").write_text(f'{{"s":"{sid}"}}\n')
            transcript_service.persist("conv-1", sid)
    finally:
        config.CURRENT_USER_ID.reset(tok)
    assert database.list_session_transcripts("sess-velha") == []
    assert len(database.list_session_transcripts("sess-nova")) == 1


def test_uma_pessoa_por_vez_na_conversa(monkeypatch, tmp_path):
    database = _central_memory_env(monkeypatch, tmp_path)

    assert database.try_lock_conversation("conv-1", "t-a", "user-a", 120) == (True, None)
    assert database.try_lock_conversation("conv-1", "t-b", "user-b", 120) == (False, "user-a")
    assert database.try_lock_conversation("inexistente", "t-b", "user-b", 120) == (False, None)

    database.release_conversation_lock("conv-1", "t-b")  # token errado: não libera
    assert database.try_lock_conversation("conv-1", "t-b", "user-b", 120)[0] is False
    database.release_conversation_lock("conv-1", "t-a")
    assert database.try_lock_conversation("conv-1", "t-b", "user-b", 120) == (True, None)

    # Trava vencida (instância morreu) é retomada por outra pessoa.
    database.renew_conversation_lock("conv-1", "t-b", -1)
    assert database.try_lock_conversation("conv-1", "t-c", "user-c", 120) == (True, None)


def test_pastas_sincronizadas_ficam_no_disco_local(monkeypatch, tmp_path):
    """``plugins/synced`` e ``skills/synced`` viram links para a pasta local da instância."""
    monkeypatch.setenv("CLAUDE_CREDENTIALS_PER_USER", "true")
    monkeypatch.setattr(config, "CLAUDE_USERS_DIR", tmp_path / "claude-users")
    local_root = tmp_path / "local"
    monkeypatch.setenv("CLAUDE_SYNCED_LOCAL_ROOT", str(local_root))

    # Pasta real deixada por uma versão anterior (no bucket): vira link.
    antigo = tmp_path / "claude-users" / "user-a" / "config" / "plugins" / "synced" / "org" / ".staging"
    antigo.mkdir(parents=True)
    (antigo / "parcial.md").write_text("x", encoding="utf-8")

    tok = config.CURRENT_USER_ID.set("user-a")
    try:
        cfg = config.current_claude_config_dir()
        assert cfg is not None
        for parent, alvo in (("plugins", "plugins-synced"), ("skills", "skills-synced")):
            link = cfg / parent / "synced"
            assert link.is_symlink()
            assert link.resolve() == (local_root / "user-a" / alvo).resolve()
        assert not (cfg / "plugins" / "synced" / "org").exists()

        (cfg / "plugins" / "synced" / "manifest.json").write_text("{}", encoding="utf-8")
        assert (local_root / "user-a" / "plugins-synced" / "manifest.json").is_file()

        # Instância nova: a pasta local some, o link continua e ela é recriada.
        import shutil

        shutil.rmtree(local_root)
        config.current_claude_config_dir()
        assert (local_root / "user-a" / "plugins-synced").is_dir()
    finally:
        config.CURRENT_USER_ID.reset(tok)


def test_pastas_sincronizadas_locais_desligaveis(monkeypatch, tmp_path):
    monkeypatch.setenv("CLAUDE_CREDENTIALS_PER_USER", "true")
    monkeypatch.setattr(config, "CLAUDE_USERS_DIR", tmp_path / "claude-users")
    monkeypatch.setenv("CLAUDE_SYNCED_LOCAL_ROOT", "off")

    tok = config.CURRENT_USER_ID.set("user-b")
    try:
        cfg = config.current_claude_config_dir()
        assert cfg is not None
        assert not (cfg / "plugins" / "synced").is_symlink()
    finally:
        config.CURRENT_USER_ID.reset(tok)
