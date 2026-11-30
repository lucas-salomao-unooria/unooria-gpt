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
    ensure_local_synced_dirs(cfg, current_credentials_key())
    return cfg


# --- Plugins e skills sincronizados da org em disco local ---
# No Cloud Run a pasta de cada usuário fica no bucket (Cloud Storage FUSE). O sync
# da org com o claude.ai grava centenas de arquivos pequenos em ``.staging`` e
# depois troca de pasta; no bucket isso esbarra em 429/503 e em operações que o
# FUSE não suporta, e o download nunca termina (a versão nova não entra). Por
# isso ``plugins/synced`` e ``skills/synced`` viram links para uma pasta local da
# instância: é só cache (o CLI baixa de novo numa instância nova), enquanto
# credenciais, configurações e plugins instalados pela pessoa seguem no bucket.
_SYNCED_SUBDIRS = (("plugins", "synced"), ("skills", "synced"))
_LOCAL_SYNCED_READY: set[tuple[str, str]] = set()


def local_synced_root() -> Path | None:
    """Raiz local das pastas sincronizadas, ou ``None`` se desligado (``CLAUDE_SYNCED_LOCAL_ROOT=off``)."""
    raw = os.getenv("CLAUDE_SYNCED_LOCAL_ROOT", "").strip()
    if raw.lower() in {"off", "false", "0", "no"}:
        return None
    if raw:
        return Path(raw)
    import tempfile

    return Path(tempfile.gettempdir()) / "claude-synced"


def ensure_local_synced_dirs(cfg: Path, key: str) -> None:
    """Garante ``cfg/plugins/synced`` e ``cfg/skills/synced`` como links para o disco local.

    Idempotente e barato depois da primeira chamada por processo. Uma pasta real
    deixada por versões anteriores é apagada (é só cache do claude.ai). Falhas
    não impedem a sessão: o CLI continua usando a pasta que existir.
    """
    root = local_synced_root()
    if root is None:
        return
    import logging

    for parent_name, name in _SYNCED_SUBDIRS:
        link = cfg / parent_name / name
        target = root / key / f"{parent_name}-{name}"
        marker = (str(link), str(target))
        if marker in _LOCAL_SYNCED_READY and target.is_dir():
            continue
        try:
            target.mkdir(parents=True, exist_ok=True)
            link.parent.mkdir(parents=True, exist_ok=True)
            if link.is_symlink():
                if Path(os.readlink(link)) != target:
                    link.unlink()
                    link.symlink_to(target, target_is_directory=True)
            else:
                if link.is_dir():
                    shutil.rmtree(link, ignore_errors=True)
                elif link.exists():
                    link.unlink()
                if link.exists() and not link.is_symlink():
                    raise OSError(f"não foi possível liberar {link}")
                link.symlink_to(target, target_is_directory=True)
            _LOCAL_SYNCED_READY.add(marker)
        except Exception as exc:  # pragma: no cover - depende do sistema de arquivos
            logging.getLogger(__name__).warning(
                "Pasta sincronizada local indisponível (%s): %s", link, exc
            )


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
ORG_SYNC_WAIT_ENV = {
    "CLAUDE_CODE_SYNC_PLUGIN_INSTALL": "1",
    "CLAUDE_CODE_SYNC_PLUGINS_INSTALL_TIMEOUT_MS": "30000",
    "CLAUDE_CODE_SYNC_SKILLS_WAIT_TIMEOUT_MS": "15000",
}


def build_org_sync_session_env() -> dict[str, str]:
    """Ambiente sanitizado de uma sessão que deve começar com os plugins da org em dia."""
    env = build_sanitized_subprocess_env()
    for key, value in ORG_SYNC_WAIT_ENV.items():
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
    return env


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
