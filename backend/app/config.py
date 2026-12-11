"""Configurações centrais de diretórios, CLI do Claude e sanitização de ambiente."""

from __future__ import annotations

import json
import os
import re
import shutil
from contextvars import ContextVar
from typing import Any
from pathlib import Path
from urllib.parse import quote_plus

from dotenv import load_dotenv

BASE_DIR = Path(__file__).resolve().parent.parent
load_dotenv(BASE_DIR / ".env", override=False)
load_dotenv(BASE_DIR.parent / ".env", override=False)

DATA_DIR = BASE_DIR / "data"
DB_PATH = DATA_DIR / "app.db"
SUBSCRIPTION_TOKEN_PATH = DATA_DIR / "subscription_token.json"
DOCUMENTS_DIR = DATA_DIR / "documents"
SKILLS_STORE_DIR = DATA_DIR / "skills_store"
PLUGINS_STORE_DIR = DATA_DIR / "plugins_store"
AGENT_WORKSPACE_DIR = DATA_DIR / "agent_workspace"

CLAUDE_CLI_PATH = shutil.which("claude") or r"C:\Users\salom\.local\bin\claude.exe"

ENV_VARS_TO_STRIP = ("ANTHROPIC_API_KEY", "ANTHROPIC_AUTH_TOKEN")

# --- Credenciais do Claude por usuário (multiusuário) ---
# Com ``CLAUDE_CREDENTIALS_PER_USER=true`` (Cloud Run), cada usuário da aplicação
# conecta a PRÓPRIA conta Claude: o CLI roda com ``CLAUDE_CONFIG_DIR`` em
# ``data/claude-users/<id>/config`` e o token de ``setup-token`` (fallback) fica em
# ``data/claude-users/<id>/subscription_token.json``. Desligado (padrão local), vale
# o comportamento de sempre: uma conta só, no ``~/.claude`` da máquina.
#
# O usuário da requisição entra por ``CURRENT_USER_ID``, gravado pela dependência
# de autenticação (``jwt_auth_service.require_authenticated_user``). ContextVar
# acompanha a requisição inteira, inclusive tasks criadas nela e ``to_thread``.
CLAUDE_USERS_DIR = DATA_DIR / "claude-users"
CURRENT_USER_ID: ContextVar[str | None] = ContextVar("current_user_id", default=None)
# Organização ativa de quem fez a requisição (``None`` se não está em nenhuma).
# Gravada junto com ``CURRENT_USER_ID``; limita o que é "da organização"
# (MCPs de escopo organização, projetos visíveis para a organização).
CURRENT_ORG_ID: ContextVar[str | None] = ContextVar("current_org_id", default=None)
# Papel de quem fez a requisição na org ativa ("admin" | "member" | None).
CURRENT_ORG_ROLE: ContextVar[str | None] = ContextVar("current_org_role", default=None)


def claude_credentials_per_user() -> bool:
    """Indica se cada usuário usa a própria credencial do Claude."""
    return os.getenv("CLAUDE_CREDENTIALS_PER_USER", "false").strip().lower() in {"1", "true", "yes", "on"}


def current_credentials_key() -> str:
    """Chave de isolamento das credenciais: o usuário atual ou ``__global__``."""
    uid = CURRENT_USER_ID.get() if claude_credentials_per_user() else None
    return re.sub(r"[^A-Za-z0-9_.-]", "_", uid) if uid else "__global__"


def _user_credentials_dir() -> Path | None:
    key = current_credentials_key()
    if key == "__global__":
        return None
    return CLAUDE_USERS_DIR / key


def current_claude_config_dir() -> Path | None:
    """``CLAUDE_CONFIG_DIR`` do usuário atual (criado sob demanda), ou ``None`` no modo global."""
    base = _user_credentials_dir()
    if base is None:
        return None
    cfg = base / "config"
    cfg.mkdir(parents=True, exist_ok=True)
    ensure_real_synced_dirs(cfg)
    return cfg


# --- Pastas sincronizadas da org: sempre pastas reais ---
# O CLI recusa sincronizar (``plugins_sync_root_refused``) quando ``plugins/synced``
# ou ``skills/synced`` resolvem para fora do ``CLAUDE_CONFIG_DIR``. Uma versão
# anterior trocou essas pastas por links para o disco local da instância; aqui
# os links são desfeitos para o sync voltar a funcionar.
_SYNCED_SUBDIRS = (("plugins", "synced"), ("skills", "synced"))
_REAL_SYNCED_CHECKED: set[str] = set()


def ensure_real_synced_dirs(cfg: Path) -> None:
    """Troca ``cfg/plugins/synced`` e ``cfg/skills/synced`` de volta para pastas reais, se forem links."""
    if str(cfg) in _REAL_SYNCED_CHECKED:
        return
    import logging

    for parent_name, name in _SYNCED_SUBDIRS:
        link = cfg / parent_name / name
        try:
            if link.is_symlink():
                link.unlink()
                link.mkdir(parents=True, exist_ok=True)
        except Exception as exc:  # pragma: no cover - depende do sistema de arquivos
            logging.getLogger(__name__).warning("Não deu para restaurar %s: %s", link, exc)
            return
    _REAL_SYNCED_CHECKED.add(str(cfg))


def _subscription_token_path() -> Path:
    base = _user_credentials_dir()
    return base / "subscription_token.json" if base is not None else SUBSCRIPTION_TOKEN_PATH


def load_saved_oauth_token() -> str | None:
    """Lê o token OAuth de assinatura salvo (do usuário atual no modo multiusuário)."""
    token_path = _subscription_token_path()
    try:
        if not token_path.is_file():
            return None
        data = json.loads(token_path.read_text(encoding="utf-8"))
        token = data.get("oauth_token") if isinstance(data, dict) else None
        if isinstance(token, str) and token.strip():
            return token.strip()
    except Exception:
        return None
    return None


def save_oauth_token(token: str | None) -> None:
    """Salva ou remove o token OAuth de assinatura (do usuário atual no modo multiusuário)."""
    token_path = _subscription_token_path()
    if token and token.strip():
        token_path.parent.mkdir(parents=True, exist_ok=True)
        token_path.write_text(
            json.dumps({"oauth_token": token.strip()}, ensure_ascii=False, indent=2),
            encoding="utf-8",
        )
    else:
        token_path.unlink(missing_ok=True)


def sanitize_claude_env() -> None:
    """Remove chaves de API pagas de ``os.environ`` e aplica ``CLAUDE_CODE_OAUTH_TOKEN`` salvo, se houver."""
    for var in ENV_VARS_TO_STRIP:
        os.environ.pop(var, None)

    # Multiusuário: o token NUNCA vai para o ambiente do processo (seria de todos);
    # cada subprocesso recebe o do seu usuário em ``build_sanitized_subprocess_env``.
    if claude_credentials_per_user():
        os.environ.pop("CLAUDE_CODE_OAUTH_TOKEN", None)
        return

    saved_token = load_saved_oauth_token()
    if saved_token:
        os.environ["CLAUDE_CODE_OAUTH_TOKEN"] = saved_token
    else:
        os.environ.pop("CLAUDE_CODE_OAUTH_TOKEN", None)


# Sessões headless (SDK e ``claude -p``) esperam o sync dos plugins e skills da
# org com o claude.ai antes da primeira resposta e recarregam o registro. Sem
# isso a sessão usa o que está em disco e a versão nova só vale na seguinte.
# ``CLAUDE_CODE_SYNC_PLUGINS``/``CLAUDE_CODE_SYNC_SKILLS`` ligam o sync em modo
# headless (``-p``/SDK); sem elas ele depende de uma flag da conta no servidor,
# que nem sempre vem ligada, e a sessão sai sem sincronizar nada.
ORG_SYNC_WAIT_ENV = {
    "CLAUDE_CODE_SYNC_PLUGINS": "1",
    "CLAUDE_CODE_SYNC_SKILLS": "1",
    "CLAUDE_CODE_SYNC_PLUGIN_INSTALL": "1",
    "CLAUDE_CODE_SYNC_PLUGINS_INSTALL_TIMEOUT_MS": "30000",
    "CLAUDE_CODE_SYNC_SKILLS_WAIT_TIMEOUT_MS": "15000",
}

# Sync forçado pelo "Atualizar": ninguém está esperando uma resposta do agente,
# então dá tempo para o download terminar. No bucket (Cloud Storage FUSE) cada
# arquivo é um objeto e uma versão nova inteira leva bem mais que 30 s.
ORG_FORCED_SYNC_WAIT_ENV = {
    "CLAUDE_CODE_SYNC_PLUGINS": "1",
    "CLAUDE_CODE_SYNC_SKILLS": "1",
    "CLAUDE_CODE_SYNC_PLUGIN_INSTALL": "1",
    "CLAUDE_CODE_SYNC_PLUGINS_INSTALL_TIMEOUT_MS": "180000",
    "CLAUDE_CODE_SYNC_PLUGIN_INSTALL_TIMEOUT_MS": "180000",
    "CLAUDE_CODE_SYNC_SKILLS_WAIT_TIMEOUT_MS": "60000",
}


def build_org_sync_session_env(forced: bool = False) -> dict[str, str]:
    """Ambiente sanitizado de uma sessão que deve começar com os plugins da org em dia."""
    env = build_sanitized_subprocess_env()
    for key, value in (ORG_FORCED_SYNC_WAIT_ENV if forced else ORG_SYNC_WAIT_ENV).items():
        env.setdefault(key, value)
    return env


def build_sanitized_subprocess_env() -> dict[str, str]:
    """Retorna uma cópia do ambiente atual sem chaves de API que sobrescrevam a assinatura."""
    env = os.environ.copy()
    for var in ENV_VARS_TO_STRIP:
        env.pop(var, None)

    claude_config_dir = current_claude_config_dir()
    if claude_config_dir is not None:
        env["CLAUDE_CONFIG_DIR"] = str(claude_config_dir)

    saved_token = load_saved_oauth_token()
    if saved_token:
        env["CLAUDE_CODE_OAUTH_TOKEN"] = saved_token
    else:
        env.pop("CLAUDE_CODE_OAUTH_TOKEN", None)

    # GitHub do versionamento das missões: o token da pessoa vale para as sessões dela;
    # sem ele, fica o ``MISSOES_GITHUB_TOKEN`` da org (secret do Cloud Run), se houver.
    github = load_github_credentials()
    if github:
        env["MISSOES_GITHUB_TOKEN"] = github["token"]
        if github.get("name") and github.get("email"):
            env["MISSOES_GIT_NAME"] = github["name"]
            env["MISSOES_GIT_EMAIL"] = github["email"]
    _apply_github_git_auth(env)

    # O container (Cloud Run) roda como root, e o CLI recusa ``bypassPermissions``
    # (``--dangerously-skip-permissions``) para root fora de sandbox. O container já
    # é o sandbox, então avisamos o CLI; sem isso o modo "acesso total" falha ao abrir a sessão.
    if _running_as_root():
        env.setdefault("IS_SANDBOX", "1")
    return env


# Credential helper que o git roda a cada acesso HTTPS ao github.com: responde ao ``get``
# com o token que está no ambiente do processo. O token não vai para disco nem para a URL.
_GITHUB_CREDENTIAL_HELPER = (
    '!f() { test "$1" = get || return 0; '
    'echo username=x-access-token; echo "password=$MISSOES_GITHUB_TOKEN"; }; f'
)


def _apply_github_git_auth(env: dict[str, str]) -> None:
    """Faz o ``git``/``gh`` que o agente roda usar o ``MISSOES_GITHUB_TOKEN`` do ambiente.

    Sem isso só o hook dos plugins lia o token: um ``git push`` direto no clone das missões
    caía em ``could not read Username for 'https://github.com'``. A config vai por
    ``GIT_CONFIG_COUNT``/``GIT_CONFIG_KEY_n``, somada à que já estiver no ambiente.
    """
    token = env.get("MISSOES_GITHUB_TOKEN", "").strip()
    if not token:
        return
    try:
        count = int(env.get("GIT_CONFIG_COUNT", "0") or 0)
    except ValueError:
        count = 0
    entries = [
        # Zera helpers herdados (ex.: um store vazio) e põe o nosso só para o github.com.
        ("credential.https://github.com.helper", ""),
        ("credential.https://github.com.helper", _GITHUB_CREDENTIAL_HELPER),
    ]
    for key, value in entries:
        env[f"GIT_CONFIG_KEY_{count}"] = key
        env[f"GIT_CONFIG_VALUE_{count}"] = value
        count += 1
    env["GIT_CONFIG_COUNT"] = str(count)
    env["GIT_TERMINAL_PROMPT"] = "0"
    env["GH_TOKEN"] = token
    name, email = env.get("MISSOES_GIT_NAME", "").strip(), env.get("MISSOES_GIT_EMAIL", "").strip()
    if name and email:
        for role in ("AUTHOR", "COMMITTER"):
            env[f"GIT_{role}_NAME"] = name
            env[f"GIT_{role}_EMAIL"] = email


def _running_as_root() -> bool:
    """Indica se o processo roda com UID efetivo 0 (sempre ``False`` onde não há ``geteuid``)."""
    geteuid = getattr(os, "geteuid", None)
    return geteuid is not None and geteuid() == 0



# --- GitHub do versionamento das missões (hooks dos plugins de missão) ---
# Os plugins de missão (Produto, Design, Dev) versionam os artefatos no repositório
# ``MISSOES_REPO`` com o token em ``MISSOES_GITHUB_TOKEN``. Cada pessoa pode salvar o
# próprio token (commits no nome dela); fica em ``data/claude-users/<id>/github_token.json``
# no modo multiusuário, como o token do Claude, e nunca entra no ``os.environ`` do processo.
MISSOES_REPO = os.getenv("MISSOES_REPO", "letramentodigital/missoes-entreredes")


def _github_token_path() -> Path:
    base = _user_credentials_dir()
    return base / "github_token.json" if base is not None else DATA_DIR / "github_token.json"


def load_github_credentials() -> dict[str, Any] | None:
    """Credencial do GitHub salva pelo usuário atual: ``{token, login, name, email, can_push, saved_at}``."""
    path = _github_token_path()
    try:
        if not path.is_file():
            return None
        data = json.loads(path.read_text(encoding="utf-8"))
    except Exception:
        return None
    if not isinstance(data, dict) or not str(data.get("token") or "").strip():
        return None
    return data


def save_github_credentials(data: dict[str, Any] | None) -> None:
    """Salva (ou remove, com ``None``) a credencial do GitHub do usuário atual."""
    path = _github_token_path()
    if not data:
        path.unlink(missing_ok=True)
        return
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_name(path.name + ".tmp")
    tmp.write_text(json.dumps(data, ensure_ascii=False, indent=2), encoding="utf-8")
    try:
        os.chmod(tmp, 0o600)
    except OSError:  # pragma: no cover - sistemas de arquivos sem permissão POSIX (GCS FUSE)
        pass
    os.replace(tmp, path)


def ensure_directories() -> None:
    """Garante que todos os diretórios de dados e workspace existam."""
    for directory in (
        DATA_DIR,
        DATA_DIR / "artifacts",
        DOCUMENTS_DIR,
        SKILLS_STORE_DIR,
        PLUGINS_STORE_DIR,
        AGENT_WORKSPACE_DIR,
        AGENT_WORKSPACE_DIR / ".claude" / "skills",
        AGENT_WORKSPACE_DIR / "conversations",
    ):
        directory.mkdir(parents=True, exist_ok=True)


def get_database_url() -> str:
    """Retorna a URL de conexão com o banco (DATABASE_URL, Cloud SQL, DB_HOST ou fallback SQLite)."""
    db_url = os.getenv("DATABASE_URL", "").strip()
    if db_url:
        if db_url.startswith("postgres://"):
            return "postgresql://" + db_url[len("postgres://") :]
        return db_url

    cloud_sql_conn = os.getenv("CLOUD_SQL_CONNECTION_NAME", "").strip()
    if cloud_sql_conn:
        user = os.getenv("DB_USER", "unooria").strip() or "unooria"
        pwd = os.getenv("DB_PASSWORD", "")
        dbname = os.getenv("DB_NAME", "unooria_gpt").strip() or "unooria_gpt"
        return f"postgresql://{quote_plus(user)}:{quote_plus(pwd)}@/{dbname}?host=/cloudsql/{cloud_sql_conn}"

    db_host = os.getenv("DB_HOST", "").strip()
    if db_host:
        user = os.getenv("DB_USER", "unooria").strip() or "unooria"
        pwd = os.getenv("DB_PASSWORD", "")
        port = os.getenv("DB_PORT", "5432").strip() or "5432"
        dbname = os.getenv("DB_NAME", "unooria_gpt").strip() or "unooria_gpt"
        return f"postgresql://{quote_plus(user)}:{quote_plus(pwd)}@{db_host}:{port}/{dbname}"

    return f"sqlite:///{DB_PATH}"


def get_jwt_secret() -> str:
    """Retorna a chave secreta usada na assinatura dos tokens JWT (HS256)."""
    return os.getenv("JWT_SECRET_KEY", "").strip() or "unooria-dev-insecure-fallback-change-me"


def get_jwt_expire_minutes() -> int:
    """Retorna o tempo de expiração do JWT em minutos (padrão: 10080 = 7 dias)."""
    raw = os.getenv("JWT_EXPIRE_MINUTES", "10080").strip()
    try:
        minutes = int(raw)
        return minutes if minutes > 0 else 10080
    except ValueError:
        return 10080


def is_auth_required() -> bool:
    """Indica se a proteção JWT é obrigatória nas rotas da API."""
    val = os.getenv("AUTH_REQUIRED", "true")
    return val.strip().lower() not in {"0", "false", "no", "off"}


def get_google_oauth_config() -> dict[str, str]:
    """Retorna as configurações do provedor Google OAuth 2.0 e URL do frontend."""
    redirect_uri = (
        os.getenv("GOOGLE_REDIRECT_URI", "http://localhost:8000/api/auth/google/callback").strip()
        or "http://localhost:8000/api/auth/google/callback"
    )
    frontend_url = (
        os.getenv("FRONTEND_URL", "http://localhost:3000").strip() or "http://localhost:3000"
    ).rstrip("/")
    return {
        "client_id": os.getenv("GOOGLE_CLIENT_ID", "").strip(),
        "client_secret": os.getenv("GOOGLE_CLIENT_SECRET", "").strip(),
        "redirect_uri": redirect_uri,
        "allowed_domain": os.getenv("GOOGLE_ALLOWED_DOMAIN", "").strip().lower(),
        "frontend_url": frontend_url,
    }


def get_cors_origins() -> list[str]:
    """Retorna a lista de origens permitidas no CORS."""
    raw = os.getenv("CORS_ALLOWED_ORIGINS", "http://localhost:3000,http://127.0.0.1:3000")
    origins = [item.strip() for item in raw.split(",") if item.strip()]
    return origins or ["http://localhost:3000", "http://127.0.0.1:3000"]


class PerUserCache:
    """Cache em memória separado por conta Claude (``current_credentials_key``).

    Mesma interface do dict que substitui (``[]``, ``[]=`` e ``get``): os dados
    consultados no CLI (plugins, marketplaces e MCPs da org) são de cada conta e
    não podem vazar de um usuário para outro no modo multiusuário.
    """

    def __init__(self, defaults: dict[str, Any]) -> None:
        self._defaults = dict(defaults)
        self._by_key: dict[str, dict[str, Any]] = {}

    def _current(self) -> dict[str, Any]:
        return self._by_key.setdefault(current_credentials_key(), dict(self._defaults))

    def __getitem__(self, name: str) -> Any:
        return self._current()[name]

    def __setitem__(self, name: str, value: Any) -> None:
        self._current()[name] = value

    def get(self, name: str, default: Any = None) -> Any:
        return self._current().get(name, default)


def claude_home() -> Path:
    """Pasta de dados do Claude CLI do usuário atual.

    É onde o CLI sincroniza os plugins e skills da organização (``plugins/synced``,
    ``skills/synced``) e guarda as skills do usuário. No modo multiusuário é o
    ``CLAUDE_CONFIG_DIR`` da pessoa; no modo conta única, o ``~/.claude`` de sempre.
    """
    return current_claude_config_dir() or (Path.home() / ".claude")
