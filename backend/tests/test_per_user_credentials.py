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



def test_links_das_pastas_sincronizadas_viram_pastas_reais(monkeypatch, tmp_path):
    """O CLI recusa sync em pasta que resolve para fora do CLAUDE_CONFIG_DIR."""
    monkeypatch.setenv("CLAUDE_CREDENTIALS_PER_USER", "true")
    monkeypatch.setattr(config, "CLAUDE_USERS_DIR", tmp_path / "claude-users")

    cfg_dir = tmp_path / "claude-users" / "user-a" / "config"
    fora = tmp_path / "local"
    for parent in ("plugins", "skills"):
        (fora / parent).mkdir(parents=True)
        (cfg_dir / parent).mkdir(parents=True)
        (cfg_dir / parent / "synced").symlink_to(fora / parent, target_is_directory=True)

    tok = config.CURRENT_USER_ID.set("user-a")
    try:
        cfg = config.current_claude_config_dir()
        assert cfg == cfg_dir
        for parent in ("plugins", "skills"):
            pasta = cfg / parent / "synced"
            assert pasta.is_dir() and not pasta.is_symlink()
    finally:
        config.CURRENT_USER_ID.reset(tok)


def test_env_marca_sandbox_quando_roda_como_root(monkeypatch):
    monkeypatch.delenv("IS_SANDBOX", raising=False)
    monkeypatch.setattr(config, "_running_as_root", lambda: True)
    assert config.build_sanitized_subprocess_env()["IS_SANDBOX"] == "1"
    assert config.build_org_sync_session_env()["IS_SANDBOX"] == "1"


def test_env_nao_marca_sandbox_fora_do_root(monkeypatch):
    monkeypatch.delenv("IS_SANDBOX", raising=False)
    monkeypatch.setattr(config, "_running_as_root", lambda: False)
    assert "IS_SANDBOX" not in config.build_sanitized_subprocess_env()

def test_token_do_github_e_de_cada_usuario(monkeypatch, tmp_path):
    """Versionamento das missões: o token de A vai só para as sessões de A, com A como autor."""
    monkeypatch.setenv("CLAUDE_CREDENTIALS_PER_USER", "true")
    monkeypatch.setattr(config, "CLAUDE_USERS_DIR", tmp_path / "claude-users")
    monkeypatch.delenv("MISSOES_GITHUB_TOKEN", raising=False)

    tok = config.CURRENT_USER_ID.set("user-a")
    config.save_github_credentials(
        {"token": "github_pat_a", "login": "ana", "name": "Ana Souza", "email": "ana@x.org", "can_push": True}
    )
    env_a = config.build_sanitized_subprocess_env()
    config.CURRENT_USER_ID.reset(tok)

    tok = config.CURRENT_USER_ID.set("user-b")
    env_b = config.build_sanitized_subprocess_env()
    config.CURRENT_USER_ID.reset(tok)

    assert env_a["MISSOES_GITHUB_TOKEN"] == "github_pat_a"
    assert (env_a["MISSOES_GIT_NAME"], env_a["MISSOES_GIT_EMAIL"]) == ("Ana Souza", "ana@x.org")
    assert "MISSOES_GITHUB_TOKEN" not in env_b and "MISSOES_GIT_NAME" not in env_b
    assert (tmp_path / "claude-users" / "user-a" / "github_token.json").is_file()
    assert "MISSOES_GITHUB_TOKEN" not in __import__("os").environ

    tok = config.CURRENT_USER_ID.set("user-a")
    config.save_github_credentials(None)
    assert config.load_github_credentials() is None
    config.CURRENT_USER_ID.reset(tok)


def test_sem_token_pessoal_vale_o_da_org(monkeypatch, tmp_path):
    monkeypatch.setenv("CLAUDE_CREDENTIALS_PER_USER", "true")
    monkeypatch.setattr(config, "CLAUDE_USERS_DIR", tmp_path / "claude-users")
    monkeypatch.setenv("MISSOES_GITHUB_TOKEN", "github_pat_org")
    tok = config.CURRENT_USER_ID.set("user-c")
    try:
        assert config.build_sanitized_subprocess_env()["MISSOES_GITHUB_TOKEN"] == "github_pat_org"
    finally:
        config.CURRENT_USER_ID.reset(tok)


def test_cada_conversa_tem_a_sua_pasta_de_missao(monkeypatch, tmp_path):
    from app.services import agent_service

    monkeypatch.setattr(config, "AGENT_WORKSPACE_DIR", tmp_path / "ws")
    env = {}
    agent_service._apply_missoes_env(env, conversation_id="c1", author={"name": "Beto", "email": "beto@x.org"})
    assert env["MISSOES_PASTA_TRABALHO"] == str(tmp_path / "ws" / "conversations" / "c1" / "missao")
    assert (env["MISSOES_GIT_NAME"], env["MISSOES_GIT_EMAIL"]) == ("Beto", "beto@x.org")
    # plugin fabrica-de-missoes: clone e .docx na pasta da conversa, não no HOME do contêiner
    fabrica = tmp_path / "ws" / "conversations" / "c1" / "fabrica-de-missoes"
    assert env["FABRICA_MISSOES_DIR"] == str(fabrica / "repo")
    assert env["FABRICA_COMPARTILHAR_DIR"] == str(fabrica / "compartilhar")
    assert (env["FABRICA_GIT_NAME"], env["FABRICA_GIT_EMAIL"]) == ("Beto", "beto@x.org")

    # o autor do token do GitHub salvo vence o da plataforma
    env = {"MISSOES_GIT_NAME": "Ana Souza", "MISSOES_GIT_EMAIL": "ana@x.org"}
    agent_service._apply_missoes_env(env, conversation_id="c2", author={"name": "Beto", "email": "beto@x.org"})
    assert env["MISSOES_GIT_NAME"] == "Ana Souza"


def test_estado_do_hook_nao_vira_artefato(monkeypatch, tmp_path):
    from app.services import artifact_service

    monkeypatch.setattr(config, "AGENT_WORKSPACE_DIR", tmp_path / "ws")
    base = tmp_path / "ws" / "conversations" / "c1" / "missao"
    assert artifact_service._is_ignored_workspace_path(base / ".missao-entreredes.json")
    assert artifact_service._is_ignored_workspace_path(base / "memory.md.tmp-missao")
    assert not artifact_service._is_ignored_workspace_path(base / "01-takeaway.md")


import httpx as _httpx  # noqa: E402

_ASYNC_CLIENT_REAL = _httpx.AsyncClient


def _github_falso(monkeypatch, repo_status=200, push=True, email=None):
    import httpx

    from app.services import github_credentials_service as svc

    def responder(request: httpx.Request) -> httpx.Response:
        if request.headers.get("Authorization") != "Bearer tok":
            return httpx.Response(401)
        if request.url.path == "/user":
            return httpx.Response(200, json={"id": 7, "login": "ana", "name": "Ana Souza", "email": email})
        if request.url.path == f"/repos/{config.MISSOES_REPO}":
            return httpx.Response(repo_status, json={"permissions": {"push": push}})
        if request.url.path == "/user/emails":
            return httpx.Response(403)
        return httpx.Response(404)

    original = _ASYNC_CLIENT_REAL
    monkeypatch.setattr(
        svc.httpx, "AsyncClient", lambda **kw: original(transport=httpx.MockTransport(responder), **kw)
    )
    return svc


def test_validacao_do_token_no_github(monkeypatch):
    import asyncio

    import pytest
    from fastapi import HTTPException

    svc = _github_falso(monkeypatch)
    info = asyncio.run(svc._validate("tok"))
    assert info == {"login": "ana", "name": "Ana Souza", "email": "7+ana@users.noreply.github.com", "can_push": True}

    with pytest.raises(HTTPException) as e:
        asyncio.run(svc._validate("outro"))
    assert e.value.status_code == 400 and "recusou" in e.value.detail

    svc = _github_falso(monkeypatch, repo_status=404)
    with pytest.raises(HTTPException) as e:
        asyncio.run(svc._validate("tok"))
    assert "não enxerga" in e.value.detail

    svc = _github_falso(monkeypatch, push=False)
    with pytest.raises(HTTPException) as e:
        asyncio.run(svc._validate("tok"))
    assert "não pode gravar" in e.value.detail


def test_git_do_agente_usa_o_token_do_github(monkeypatch, tmp_path):
    """``git push`` direto no clone das missões autentica com o token, sem pedir usuário."""
    import subprocess

    monkeypatch.delenv("CLAUDE_CREDENTIALS_PER_USER", raising=False)
    monkeypatch.setattr(config, "DATA_DIR", tmp_path)
    monkeypatch.delenv("GIT_CONFIG_COUNT", raising=False)
    monkeypatch.setenv("MISSOES_GITHUB_TOKEN", "ghp_org_fake")
    config.save_github_credentials(
        {"token": "ghp_pessoal_fake", "name": "Pessoa", "email": "pessoa@example.com"}
    )

    env = config.build_sanitized_subprocess_env()
    out = subprocess.run(
        ["git", "credential", "fill"],
        input="protocol=https\nhost=github.com\n\n",
        env=env,
        capture_output=True,
        text=True,
        check=True,
    )
    assert "username=x-access-token" in out.stdout
    assert "password=ghp_pessoal_fake" in out.stdout
    assert env["GH_TOKEN"] == "ghp_pessoal_fake"
    assert env["GIT_AUTHOR_EMAIL"] == "pessoa@example.com"
    assert "ghp_pessoal_fake" not in "".join(v for k, v in env.items() if k.startswith("GIT_CONFIG"))


def test_snapshot_ve_so_o_que_mudou_no_clone_git(monkeypatch, tmp_path):
    """O clone das missões não vira centenas de artefatos: entram só os arquivos alterados."""
    import subprocess

    from app.services import agent_service

    ws = tmp_path / "ws"
    monkeypatch.setattr(config, "AGENT_WORKSPACE_DIR", ws)
    repo = ws / "conversations" / "c1" / "fabrica-de-missoes" / "repo"
    (repo / "7ef" / "2b" / "produto").mkdir(parents=True)
    (repo / "7ef" / "2b" / "livro-7ef-2b.md").write_text("livro", encoding="utf-8")
    git = ["git", "-C", str(repo), "-c", "user.name=t", "-c", "user.email=t@x.org"]
    subprocess.run(["git", "init", "-q", str(repo)], check=True)
    subprocess.run([*git, "add", "-A"], check=True)
    subprocess.run([*git, "commit", "-q", "-m", "insumos"], check=True)
    docx = ws / "conversations" / "c1" / "fabrica-de-missoes" / "compartilhar" / "7ef-2b" / "sintese.docx"
    docx.parent.mkdir(parents=True)
    docx.write_bytes(b"PK")

    heads: dict = {}
    before = agent_service._snapshot_workspace_files(heads)
    assert str(docx.resolve()) in before
    assert not any("livro-7ef-2b" in k for k in before)  # insumo intocado fica de fora
    assert not any("/.git/" in k for k in before)

    # rascunho novo, depois commitado no mesmo turno: aparece nas duas situações
    artefato = repo / "7ef" / "2b" / "produto" / "01-analise-material-didatico.md"
    artefato.write_text("# Análise", encoding="utf-8")
    assert str(artefato.resolve()) in agent_service._snapshot_workspace_files(heads)
    subprocess.run([*git, "add", str(artefato)], check=True)
    subprocess.run([*git, "commit", "-q", "-m", "produto"], check=True)
    assert str(artefato.resolve()) in agent_service._snapshot_workspace_files(heads)
