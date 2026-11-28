"""Configurações centrais de diretórios, CLI do Claude e sanitização de ambiente."""

from __future__ import annotations

import json
import os
import shutil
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


def load_saved_oauth_token() -> str | None:
    """Lê o token OAuth de assinatura salvo localmente em ``SUBSCRIPTION_TOKEN_PATH``."""
    try:
        if not SUBSCRIPTION_TOKEN_PATH.is_file():
            return None
        data = json.loads(SUBSCRIPTION_TOKEN_PATH.read_text(encoding="utf-8"))
        token = data.get("oauth_token") if isinstance(data, dict) else None
        if isinstance(token, str) and token.strip():
            return token.strip()
    except Exception:
        return None
    return None


def save_oauth_token(token: str | None) -> None:
    """Salva ou remove o token OAuth de assinatura em ``SUBSCRIPTION_TOKEN_PATH``."""
    if token and token.strip():
        SUBSCRIPTION_TOKEN_PATH.parent.mkdir(parents=True, exist_ok=True)
        SUBSCRIPTION_TOKEN_PATH.write_text(
            json.dumps({"oauth_token": token.strip()}, ensure_ascii=False, indent=2),
            encoding="utf-8",
        )
    else:
        SUBSCRIPTION_TOKEN_PATH.unlink(missing_ok=True)


def sanitize_claude_env() -> None:
    """Remove chaves de API pagas de ``os.environ`` e aplica ``CLAUDE_CODE_OAUTH_TOKEN`` salvo, se houver."""
    for var in ENV_VARS_TO_STRIP:
        os.environ.pop(var, None)

    saved_token = load_saved_oauth_token()
    if saved_token:
        os.environ["CLAUDE_CODE_OAUTH_TOKEN"] = saved_token
    else:
        os.environ.pop("CLAUDE_CODE_OAUTH_TOKEN", None)


def build_sanitized_subprocess_env() -> dict[str, str]:
    """Retorna uma cópia do ambiente atual sem chaves de API que sobrescrevam a assinatura."""
    env = os.environ.copy()
    for var in ENV_VARS_TO_STRIP:
        env.pop(var, None)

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
