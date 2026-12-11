"""Camada de persistência dual (PostgreSQL via psycopg3 + SQLite) com migração não-destrutiva."""

from __future__ import annotations

import json
import os
import sqlite3
import threading
import uuid
from contextlib import contextmanager
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any, Iterable, Iterator, Sequence

from psycopg.rows import dict_row
from psycopg_pool import ConnectionPool

from app import config

_UNSET: Any = object()

DEFAULT_ORG_USER_ID = "owner-default"
# Org criada na migração para o modelo de várias organizações: recebe a org
# única de antes (nome/domínio de ``organization_settings``), seus membros,
# projetos visíveis para a organização e MCPs de escopo organização.
DEFAULT_ORG_ID = "org-default"

_AVATAR_PALETTE = [
    "#1B6EF3",
    "#0F9D58",
    "#E67C00",
    "#8E24AA",
    "#D93025",
    "#00838F",
]

_PG_POOLS: dict[tuple[str, str], ConnectionPool] = {}
_PG_POOL_LOCK = threading.Lock()


def utc_now_iso() -> str:
    """Retorna o timestamp UTC atual no formato ISO-8601."""
    return datetime.now(timezone.utc).isoformat()


def _is_postgres_url(url: str) -> bool:
    return url.startswith("postgresql://") or url.startswith("postgres://")


def _translate_qmarks(sql: str, escape_percent: bool = False) -> str:
    """Converte placeholders `?` em `%s` fora de literais SQL `'...'`."""
    out: list[str] = []
    in_single_quote = False
    i = 0
    n = len(sql)
    while i < n:
        ch = sql[i]
        if in_single_quote:
            if ch == "'":
                if i + 1 < n and sql[i + 1] == "'":
                    out.append("''")
                    i += 2
                    continue
                in_single_quote = False
                out.append(ch)
            elif ch == "%" and escape_percent:
                out.append("%%")
            else:
                out.append(ch)
        else:
            if ch == "'":
                in_single_quote = True
                out.append(ch)
            elif ch == "?":
                out.append("%s")
            elif ch == "%" and escape_percent:
                out.append("%%")
            else:
                out.append(ch)
        i += 1
    return "".join(out)


class _RowDict(dict[str, Any]):
    """Dicionário de linha compatível com acesso por coluna e índice inteiro (`row[0]`)."""

    def __getitem__(self, key: Any) -> Any:
        if isinstance(key, int):
            return list(self.values())[key]
        return super().__getitem__(key)


class _PgCursor:
    """Wrapper de cursor psycopg com interface compatível com sqlite3.Cursor."""

    def __init__(self, cur: Any) -> None:
        self._cur = cur

    @property
    def lastrowid(self) -> Any:
        return getattr(self._cur, "lastrowid", None)

    @property
    def rowcount(self) -> int:
        rc = getattr(self._cur, "rowcount", 0)
        return int(rc) if rc is not None and rc >= 0 else 0

    def fetchone(self) -> _RowDict | None:
        row = self._cur.fetchone()
        if row is None:
            return None
        return _RowDict(row) if isinstance(row, dict) else row

    def fetchall(self) -> list[Any]:
        rows = self._cur.fetchall()
        return [_RowDict(r) if isinstance(r, dict) else r for r in rows]


class _SqlConnectionAdapter:
    """Adaptador unificado para conexões SQLite e PostgreSQL (psycopg3)."""

    def __init__(self, raw_conn: Any, *, is_postgres: bool) -> None:
        self._conn = raw_conn
        self.is_postgres = is_postgres

    def execute(self, sql: str, params: Sequence[Any] | None = None) -> Any:
        if not self.is_postgres:
            if params is None:
                return self._conn.execute(sql)
            return self._conn.execute(sql, params)

        has_params = params is not None and len(params) > 0
        pg_sql = _translate_qmarks(sql, escape_percent=has_params)
        if has_params:
            cur = self._conn.execute(pg_sql, tuple(params))  # type: ignore[arg-type]
        else:
            cur = self._conn.execute(pg_sql)
        return _PgCursor(cur)

    def executemany(self, sql: str, seq_of_params: Iterable[Sequence[Any]]) -> Any:
        if not self.is_postgres:
            return self._conn.executemany(sql, seq_of_params)
        pg_sql = _translate_qmarks(sql, escape_percent=True)
        with self._conn.cursor() as cur:
            cur.executemany(pg_sql, [tuple(p) for p in seq_of_params])
            return _PgCursor(cur)

    def commit(self) -> None:
        self._conn.commit()

    def rollback(self) -> None:
        self._conn.rollback()

    def close(self) -> None:
        self._conn.close()


def _get_pg_pool(dsn: str, search_path: str = "") -> ConnectionPool:
    key = (dsn, search_path)
    with _PG_POOL_LOCK:
        pool = _PG_POOLS.get(key)
        if pool is None:
            pool = ConnectionPool(
                conninfo=dsn,
                min_size=1,
                max_size=10,
                kwargs={"row_factory": dict_row},
                open=True,
            )
            _PG_POOLS[key] = pool
        return pool


def close_pools() -> None:
    """Fecha todos os pools de conexões PostgreSQL ativos."""
    with _PG_POOL_LOCK:
        pools = list(_PG_POOLS.values())
        _PG_POOLS.clear()
    for pool in pools:
        try:
            pool.close()
        except Exception:
            pass


@contextmanager
def get_connection() -> Iterator[_SqlConnectionAdapter]:
    """Abre uma conexão configurada para PostgreSQL (pool) ou SQLite (WAL + FK)."""
    db_url = config.get_database_url()
    if _is_postgres_url(db_url):
        search_path = os.getenv("PG_SEARCH_PATH", "").strip()
        pool = _get_pg_pool(db_url, search_path)
        with pool.connection() as raw_conn:
            if search_path:
                safe_schema = search_path.replace('"', '""')
                raw_conn.execute(f'SET search_path TO "{safe_schema}"')
            adapter = _SqlConnectionAdapter(raw_conn, is_postgres=True)
            try:
                yield adapter
                raw_conn.commit()
            except Exception:
                raw_conn.rollback()
                raise
        return

    sqlite_target = db_url[len("sqlite:///") :] if db_url.startswith("sqlite:///") else str(config.DB_PATH)
    sqlite_path = Path(sqlite_target) if sqlite_target != ":memory:" else None
    if sqlite_path is not None:
        sqlite_path.parent.mkdir(parents=True, exist_ok=True)
    raw_sqlite = sqlite3.connect(sqlite_target, check_same_thread=False)
    raw_sqlite.row_factory = sqlite3.Row
    adapter = _SqlConnectionAdapter(raw_sqlite, is_postgres=False)
    try:
        adapter.execute("PRAGMA journal_mode=WAL;")
        adapter.execute("PRAGMA foreign_keys=ON;")
        yield adapter
        adapter.commit()
    except Exception:
        adapter.rollback()
        raise
    finally:
        adapter.close()


def _table_columns(conn: _SqlConnectionAdapter, table_name: str) -> set[str]:
    if conn.is_postgres:
        rows = conn.execute(
            """
            SELECT column_name
              FROM information_schema.columns
             WHERE table_schema = current_schema()
               AND table_name = ?
            """,
            (table_name,),
        ).fetchall()
        return {row["column_name"] for row in rows}
    rows = conn.execute(f"PRAGMA table_info({table_name})").fetchall()
    return {row["name"] for row in rows}


_DDL_STATEMENTS: tuple[str, ...] = (
    """
    CREATE TABLE IF NOT EXISTS organization_settings (
        id INTEGER PRIMARY KEY CHECK (id = 1),
        name TEXT NOT NULL,
        domain TEXT NOT NULL DEFAULT '',
        use_org_mcps INTEGER NOT NULL DEFAULT 1,
        use_org_registry INTEGER NOT NULL DEFAULT 1,
        design_consent_status TEXT NOT NULL DEFAULT 'unknown',
        updated_at TEXT NOT NULL
    )
    """,
    """
    CREATE TABLE IF NOT EXISTS org_users (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        email TEXT NOT NULL UNIQUE,
        role TEXT NOT NULL DEFAULT 'member',
        avatar_color TEXT NOT NULL DEFAULT '#1B6EF3',
        google_sub TEXT,
        picture_url TEXT NOT NULL DEFAULT '',
        last_login_at TEXT,
        is_default INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL
    )
    """,
    """
    CREATE TABLE IF NOT EXISTS projects (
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
        updated_at TEXT NOT NULL,
        FOREIGN KEY (owner_id) REFERENCES org_users(id)
    )
    """,
    "CREATE INDEX IF NOT EXISTS idx_projects_owner ON projects(owner_id)",
    """
    CREATE TABLE IF NOT EXISTS project_shares (
        project_id TEXT NOT NULL,
        user_id TEXT NOT NULL,
        role TEXT NOT NULL DEFAULT 'viewer',
        shared_by TEXT,
        created_at TEXT NOT NULL,
        PRIMARY KEY (project_id, user_id),
        FOREIGN KEY (project_id) REFERENCES projects(id) ON DELETE CASCADE,
        FOREIGN KEY (user_id) REFERENCES org_users(id) ON DELETE CASCADE
    )
    """,
    "CREATE INDEX IF NOT EXISTS idx_project_shares_user ON project_shares(user_id)",
    """
    CREATE TABLE IF NOT EXISTS organizations (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        domain TEXT NOT NULL DEFAULT '',
        created_by TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
    )
    """,
    """
    CREATE TABLE IF NOT EXISTS organization_members (
        org_id TEXT NOT NULL,
        user_id TEXT NOT NULL,
        role TEXT NOT NULL DEFAULT 'member',
        invited_by TEXT,
        created_at TEXT NOT NULL,
        PRIMARY KEY (org_id, user_id),
        FOREIGN KEY (org_id) REFERENCES organizations(id) ON DELETE CASCADE,
        FOREIGN KEY (user_id) REFERENCES org_users(id) ON DELETE CASCADE
    )
    """,
    "CREATE INDEX IF NOT EXISTS idx_organization_members_user ON organization_members(user_id)",
    """
    CREATE TABLE IF NOT EXISTS conversations (
        id TEXT PRIMARY KEY,
        title TEXT NOT NULL,
        model TEXT,
        claude_session_id TEXT,
        project_id TEXT,
        owner_id TEXT,
        permission_mode TEXT NOT NULL DEFAULT 'default',
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
    )
    """,
    """
    CREATE TABLE IF NOT EXISTS messages (
        id TEXT PRIMARY KEY,
        conversation_id TEXT NOT NULL,
        role TEXT NOT NULL,
        content TEXT NOT NULL DEFAULT '',
        thinking TEXT NOT NULL DEFAULT '',
        tool_calls_json TEXT NOT NULL DEFAULT '[]',
        attachments_json TEXT NOT NULL DEFAULT '[]',
        created_at TEXT NOT NULL,
        FOREIGN KEY (conversation_id) REFERENCES conversations(id) ON DELETE CASCADE
    )
    """,
    "CREATE INDEX IF NOT EXISTS idx_messages_conversation_created ON messages(conversation_id, created_at)",
    """
    CREATE TABLE IF NOT EXISTS documents (
        id TEXT PRIMARY KEY,
        filename TEXT NOT NULL,
        file_type TEXT NOT NULL,
        size_bytes BIGINT NOT NULL,
        char_count BIGINT NOT NULL,
        preview TEXT NOT NULL DEFAULT '',
        original_path TEXT NOT NULL,
        extracted_path TEXT NOT NULL,
        conversation_id TEXT,
        project_id TEXT,
        created_at TEXT NOT NULL,
        FOREIGN KEY (conversation_id) REFERENCES conversations(id) ON DELETE SET NULL
    )
    """,
    "CREATE INDEX IF NOT EXISTS idx_documents_created ON documents(created_at DESC)",
    """
    CREATE TABLE IF NOT EXISTS artifacts (
        id TEXT PRIMARY KEY,
        conversation_id TEXT,
        project_id TEXT,
        message_id TEXT,
        title TEXT NOT NULL,
        filename TEXT NOT NULL,
        artifact_type TEXT NOT NULL,
        language TEXT NOT NULL DEFAULT '',
        mime_type TEXT NOT NULL DEFAULT 'text/plain',
        file_path TEXT NOT NULL,
        size_bytes BIGINT NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        FOREIGN KEY (conversation_id) REFERENCES conversations(id) ON DELETE CASCADE,
        FOREIGN KEY (project_id) REFERENCES projects(id) ON DELETE SET NULL
    )
    """,
    "CREATE INDEX IF NOT EXISTS idx_artifacts_conversation ON artifacts(conversation_id, created_at DESC)",
    "CREATE INDEX IF NOT EXISTS idx_artifacts_project ON artifacts(project_id, created_at DESC)",
    """
    CREATE TABLE IF NOT EXISTS registry_state (
        kind TEXT NOT NULL,
        name TEXT NOT NULL,
        enabled INTEGER NOT NULL DEFAULT 1,
        updated_at TEXT NOT NULL,
        PRIMARY KEY (kind, name)
    )
    """,
    """
    CREATE TABLE IF NOT EXISTS mcp_servers (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL UNIQUE,
        description TEXT NOT NULL DEFAULT '',
        transport TEXT NOT NULL,
        url TEXT,
        command TEXT,
        args_json TEXT NOT NULL DEFAULT '[]',
        headers_json TEXT NOT NULL DEFAULT '{}',
        env_json TEXT NOT NULL DEFAULT '{}',
        scope TEXT NOT NULL DEFAULT 'organization',
        project_id TEXT,
        enabled INTEGER NOT NULL DEFAULT 1,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        FOREIGN KEY (project_id) REFERENCES projects(id) ON DELETE CASCADE
    )
    """,
    """
    CREATE TABLE IF NOT EXISTS mcp_org_preferences (
        server_name TEXT PRIMARY KEY,
        enabled INTEGER NOT NULL DEFAULT 1,
        updated_at TEXT NOT NULL
    )
    """,
    """
    CREATE TABLE IF NOT EXISTS design_systems (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        description TEXT NOT NULL DEFAULT '',
        tokens_json TEXT NOT NULL DEFAULT '{}',
        guidelines TEXT NOT NULL DEFAULT '',
        source_artifact_ids_json TEXT NOT NULL DEFAULT '[]',
        is_default INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
    )
    """,
    """
    CREATE TABLE IF NOT EXISTS design_sessions (
        id TEXT PRIMARY KEY,
        title TEXT NOT NULL,
        category TEXT NOT NULL DEFAULT 'prototype',
        conversation_id TEXT NOT NULL,
        project_id TEXT,
        design_system_id TEXT,
        reference_artifact_ids_json TEXT NOT NULL DEFAULT '[]',
        current_artifact_id TEXT,
        versions_json TEXT NOT NULL DEFAULT '[]',
        comments_json TEXT NOT NULL DEFAULT '[]',
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        FOREIGN KEY (conversation_id) REFERENCES conversations(id) ON DELETE CASCADE,
        FOREIGN KEY (project_id) REFERENCES projects(id) ON DELETE SET NULL,
        FOREIGN KEY (design_system_id) REFERENCES design_systems(id) ON DELETE SET NULL
    )
    """,
    "CREATE INDEX IF NOT EXISTS idx_design_sessions_updated ON design_sessions(updated_at DESC, created_at DESC)",
    # Memória central das sessões do Claude (transcripts do CLI). É a fonte oficial:
    # antes de cada turno é gravada na pasta de quem conversa; depois, volta para cá.
    # ``subpath`` vazio = transcript principal; senão, arquivo de subagente.
    """
    CREATE TABLE IF NOT EXISTS session_transcripts (
        session_id TEXT NOT NULL,
        subpath TEXT NOT NULL DEFAULT '',
        conversation_id TEXT,
        project_key TEXT NOT NULL,
        content TEXT NOT NULL,
        size_bytes INTEGER NOT NULL,
        updated_by TEXT,
        updated_at TEXT NOT NULL,
        PRIMARY KEY (session_id, subpath)
    )
    """,
    "CREATE INDEX IF NOT EXISTS idx_session_transcripts_conv ON session_transcripts(conversation_id)",
    # Pedidos de permissão / perguntas à espera de decisão. A decisão pode chegar
    # a outra instância do backend (Cloud Run); ela grava aqui e a instância que
    # segura o turno lê. ``decision`` fica NULL até alguém responder.
    """
    CREATE TABLE IF NOT EXISTS pending_tool_decisions (
        request_id TEXT PRIMARY KEY,
        conversation_id TEXT NOT NULL,
        decision TEXT,
        payload TEXT,
        created_at TEXT NOT NULL
    )
    """,
)


_LEGACY_MIGRATION_TABLES: tuple[str, ...] = (
    "organization_settings",
    "org_users",
    "projects",
    "project_shares",
    "conversations",
    "messages",
    "documents",
    "artifacts",
    "registry_state",
    "mcp_servers",
    "mcp_org_preferences",
    "design_systems",
    "design_sessions",
    "organizations",
    "organization_members",
)


def migrate_legacy_sqlite_to_postgres_if_needed(conn: _SqlConnectionAdapter) -> bool:
    """Copia dados do SQLite legado (`config.DB_PATH`) para PostgreSQL caso o banco Postgres esteja vazio."""
    if not conn.is_postgres or not config.DB_PATH.is_file():
        return False

    conv_count = int(conn.execute("SELECT COUNT(*) FROM conversations").fetchone()[0])
    proj_count = int(conn.execute("SELECT COUNT(*) FROM projects").fetchone()[0])
    if conv_count > 0 or proj_count > 0:
        return False

    sqlite_conn = sqlite3.connect(str(config.DB_PATH))
    sqlite_conn.row_factory = sqlite3.Row
    migrated_any = False
    try:
        for table in _LEGACY_MIGRATION_TABLES:
            exists = sqlite_conn.execute(
                "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?",
                (table,),
            ).fetchone()
            if not exists:
                continue

            sqlite_cols = [
                r["name"]
                for r in sqlite_conn.execute(f"PRAGMA table_info({table})").fetchall()
            ]
            pg_cols = _table_columns(conn, table)
            common_cols = [c for c in sqlite_cols if c in pg_cols]
            if not common_cols:
                continue

            cols_sql = ", ".join(common_cols)
            rows = sqlite_conn.execute(f"SELECT {cols_sql} FROM {table}").fetchall()
            if not rows:
                continue

            placeholders = ", ".join("?" for _ in common_cols)
            insert_sql = f"INSERT INTO {table} ({cols_sql}) VALUES ({placeholders}) ON CONFLICT DO NOTHING"
            conn.executemany(
                insert_sql,
                [tuple(row[col] for col in common_cols) for row in rows],
            )
            migrated_any = True
    finally:
        sqlite_conn.close()

    return migrated_any


def init_db() -> None:
    """Inicializa e migra de forma não-destrutiva o esquema do banco (PostgreSQL ou SQLite)."""
    now = utc_now_iso()
    with get_connection() as conn:
        for stmt in _DDL_STATEMENTS:
            conn.execute(stmt)

        # Migrações seguras em tabelas pré-existentes
        org_cols = _table_columns(conn, "organization_settings")
        if "use_org_mcps" not in org_cols:
            conn.execute(
                "ALTER TABLE organization_settings ADD COLUMN use_org_mcps INTEGER NOT NULL DEFAULT 1"
            )
        if "use_org_registry" not in org_cols:
            conn.execute(
                "ALTER TABLE organization_settings ADD COLUMN use_org_registry INTEGER NOT NULL DEFAULT 1"
            )
        if "design_consent_status" not in org_cols:
            conn.execute(
                "ALTER TABLE organization_settings ADD COLUMN design_consent_status TEXT NOT NULL DEFAULT 'unknown'"
            )

        user_cols = _table_columns(conn, "org_users")
        if "google_sub" not in user_cols:
            conn.execute("ALTER TABLE org_users ADD COLUMN google_sub TEXT")
        if "picture_url" not in user_cols:
            conn.execute(
                "ALTER TABLE org_users ADD COLUMN picture_url TEXT NOT NULL DEFAULT ''"
            )
        if "last_login_at" not in user_cols:
            conn.execute("ALTER TABLE org_users ADD COLUMN last_login_at TEXT")
        if "active_org_id" not in user_cols:
            conn.execute("ALTER TABLE org_users ADD COLUMN active_org_id TEXT")

        if "org_id" not in _table_columns(conn, "projects"):
            conn.execute("ALTER TABLE projects ADD COLUMN org_id TEXT")
        if "org_id" not in _table_columns(conn, "mcp_servers"):
            conn.execute("ALTER TABLE mcp_servers ADD COLUMN org_id TEXT")

        conv_cols = _table_columns(conn, "conversations")
        if "project_id" not in conv_cols:
            conn.execute("ALTER TABLE conversations ADD COLUMN project_id TEXT")
        if "owner_id" not in conv_cols:
            conn.execute("ALTER TABLE conversations ADD COLUMN owner_id TEXT")
        if "permission_mode" not in conv_cols:
            conn.execute(
                "ALTER TABLE conversations ADD COLUMN permission_mode TEXT NOT NULL DEFAULT 'default'"
            )

        doc_cols = _table_columns(conn, "documents")
        if "project_id" not in doc_cols:
            conn.execute("ALTER TABLE documents ADD COLUMN project_id TEXT")

        conv_cols = _table_columns(conn, "conversations")
        for col in ("busy_token", "busy_by", "busy_until"):
            if col not in conv_cols:
                conn.execute(f"ALTER TABLE conversations ADD COLUMN {col} TEXT")

        conn.execute(
            "CREATE INDEX IF NOT EXISTS idx_conversations_project ON conversations(project_id, updated_at DESC)"
        )
        conn.execute(
            "CREATE INDEX IF NOT EXISTS idx_documents_project ON documents(project_id, created_at DESC)"
        )
        conn.execute(
            "CREATE UNIQUE INDEX IF NOT EXISTS idx_org_users_google_sub ON org_users(google_sub) WHERE google_sub IS NOT NULL"
        )

        # Se for PostgreSQL recém-criado, migra dados legados do SQLite antes de inserir seeds padrão
        if conn.is_postgres:
            migrate_legacy_sqlite_to_postgres_if_needed(conn)

        # Seeds padrão não-destrutivos
        conn.execute(
            """
            INSERT INTO organization_settings (id, name, domain, updated_at)
            VALUES (1, 'Minha Organização', '', ?)
            ON CONFLICT DO NOTHING
            """,
            (now,),
        )
        has_default_user = conn.execute(
            "SELECT 1 FROM org_users WHERE id = ? OR is_default = 1 LIMIT 1",
            (DEFAULT_ORG_USER_ID,),
        ).fetchone()
        if not has_default_user:
            conn.execute(
                """
                INSERT INTO org_users (
                    id, name, email, role, avatar_color, is_default, created_at
                )
                VALUES (?, ?, ?, 'admin', '#1B6EF3', 1, ?)
                ON CONFLICT DO NOTHING
                """,
                (
                    DEFAULT_ORG_USER_ID,
                    "Você (Administrador)",
                    "admin@organizacao.local",
                    now,
                ),
            )

        _migrate_to_multi_org(conn, now)


def _migrate_to_multi_org(conn: _SqlConnectionAdapter, now: str) -> None:
    """Leva a org única de antes para o modelo de várias organizações (idempotente).

    Roda só enquanto não existe nenhuma organização: cria ``DEFAULT_ORG_ID`` com o
    nome/domínio de ``organization_settings``, torna membros todos os usuários
    (com o papel que já tinham) e liga a ela os projetos e MCPs da organização.
    """
    if conn.execute("SELECT 1 FROM organizations LIMIT 1").fetchone():
        return
    settings = conn.execute(
        "SELECT name, domain FROM organization_settings WHERE id = 1"
    ).fetchone()
    name = (settings["name"] if settings else "") or "Minha Organização"
    domain = (settings["domain"] if settings else "") or ""
    conn.execute(
        """
        INSERT INTO organizations (id, name, domain, created_by, created_at, updated_at)
        VALUES (?, ?, ?, NULL, ?, ?)
        ON CONFLICT DO NOTHING
        """,
        (DEFAULT_ORG_ID, name, domain, now, now),
    )
    users = conn.execute("SELECT id, role FROM org_users").fetchall()
    conn.executemany(
        """
        INSERT INTO organization_members (org_id, user_id, role, invited_by, created_at)
        VALUES (?, ?, ?, NULL, ?)
        ON CONFLICT DO NOTHING
        """,
        [
            (DEFAULT_ORG_ID, u["id"], "admin" if u["role"] == "admin" else "member", now)
            for u in users
        ],
    )
    conn.execute(
        "UPDATE org_users SET active_org_id = ? WHERE active_org_id IS NULL",
        (DEFAULT_ORG_ID,),
    )
    conn.execute(
        "UPDATE projects SET org_id = ? WHERE org_id IS NULL AND visibility = 'organization'",
        (DEFAULT_ORG_ID,),
    )
    conn.execute(
        "UPDATE mcp_servers SET org_id = ? WHERE org_id IS NULL AND scope = 'organization'",
        (DEFAULT_ORG_ID,),
    )


def _row_to_conversation(row: Any) -> dict[str, Any]:
    keys = set(row.keys())
    return {
        "id": row["id"],
        "title": row["title"],
        "model": row["model"],
        "claude_session_id": row["claude_session_id"],
        "project_id": row["project_id"] if "project_id" in keys else None,
        "owner_id": row["owner_id"] if "owner_id" in keys else None,
        "permission_mode": (row["permission_mode"] or "default") if "permission_mode" in keys else "default",
        "created_at": row["created_at"],
        "updated_at": row["updated_at"],
    }


def _row_to_message(row: Any) -> dict[str, Any]:
    return {
        "id": row["id"],
        "conversation_id": row["conversation_id"],
        "role": row["role"],
        "content": row["content"],
        "thinking": row["thinking"] or "",
        "tool_calls": json.loads(row["tool_calls_json"] or "[]"),
        "attachments": json.loads(row["attachments_json"] or "[]"),
        "created_at": row["created_at"],
    }


def _row_to_document(row: Any) -> dict[str, Any]:
    keys = set(row.keys())
    return {
        "id": row["id"],
        "filename": row["filename"],
        "file_type": row["file_type"],
        "size_bytes": row["size_bytes"],
        "char_count": row["char_count"],
        "preview": row["preview"],
        "original_path": row["original_path"],
        "extracted_path": row["extracted_path"],
        "conversation_id": row["conversation_id"],
        "project_id": row["project_id"] if "project_id" in keys else None,
        "created_at": row["created_at"],
    }


def _row_to_org_settings(row: Any) -> dict[str, Any]:
    keys = set(row.keys())
    return {
        "id": row["id"],
        "name": row["name"],
        "domain": row["domain"],
        "use_org_mcps": bool(row["use_org_mcps"]) if "use_org_mcps" in keys else True,
        "use_org_registry": bool(row["use_org_registry"]) if "use_org_registry" in keys else True,
        "design_consent_status": (
            (row["design_consent_status"] or "unknown")
            if "design_consent_status" in keys
            else "unknown"
        ),
        "updated_at": row["updated_at"],
    }


def _row_to_mcp_server(row: Any) -> dict[str, Any]:
    return {
        "id": row["id"],
        "name": row["name"],
        "description": row["description"] or "",
        "transport": row["transport"],
        "url": row["url"],
        "command": row["command"],
        "args": json.loads(row["args_json"] or "[]"),
        "headers": json.loads(row["headers_json"] or "{}"),
        "env": json.loads(row["env_json"] or "{}"),
        "scope": row["scope"] or "organization",
        "project_id": row["project_id"],
        "org_id": row["org_id"] if "org_id" in set(row.keys()) else None,
        "enabled": bool(row["enabled"]),
        "created_at": row["created_at"],
        "updated_at": row["updated_at"],
    }


def _row_to_org_user(row: Any) -> dict[str, Any]:
    keys = set(row.keys())
    return {
        "id": row["id"],
        "name": row["name"],
        "email": row["email"],
        "role": row["role"],
        "avatar_color": row["avatar_color"],
        "picture_url": (row["picture_url"] or "") if "picture_url" in keys else "",
        "google_sub": row["google_sub"] if "google_sub" in keys else None,
        "last_login_at": row["last_login_at"] if "last_login_at" in keys else None,
        "active_org_id": row["active_org_id"] if "active_org_id" in keys else None,
        "is_default": bool(row["is_default"]),
        "created_at": row["created_at"],
    }


def _row_to_project(row: Any) -> dict[str, Any]:
    return {
        "id": row["id"],
        "name": row["name"],
        "description": row["description"],
        "color": row["color"],
        "instructions": row["instructions"],
        "owner_id": row["owner_id"],
        "org_id": row["org_id"] if "org_id" in set(row.keys()) else None,
        "visibility": row["visibility"],
        "org_default_role": row["org_default_role"],
        "share_token": row["share_token"],
        "created_at": row["created_at"],
        "updated_at": row["updated_at"],
    }


def _row_to_project_share(row: Any) -> dict[str, Any]:
    return {
        "project_id": row["project_id"],
        "user_id": row["user_id"],
        "role": row["role"],
        "shared_by": row["shared_by"],
        "created_at": row["created_at"],
    }


def _row_to_artifact(row: Any) -> dict[str, Any]:
    return {
        "id": row["id"],
        "conversation_id": row["conversation_id"],
        "project_id": row["project_id"],
        "message_id": row["message_id"],
        "title": row["title"],
        "filename": row["filename"],
        "artifact_type": row["artifact_type"],
        "language": row["language"] or "",
        "mime_type": row["mime_type"] or "text/plain",
        "file_path": row["file_path"],
        "size_bytes": row["size_bytes"],
        "created_at": row["created_at"],
        "updated_at": row["updated_at"],
    }


# --- Conversas e Mensagens ---


def list_conversations(project_id: str | None = None) -> list[dict[str, Any]]:
    """Lista conversas ordenadas pela atualização mais recente, opcionalmente filtradas por projeto."""
    with get_connection() as conn:
        if project_id is not None:
            rows = conn.execute(
                "SELECT * FROM conversations WHERE project_id = ? ORDER BY updated_at DESC, created_at DESC",
                (project_id,),
            ).fetchall()
        else:
            rows = conn.execute(
                "SELECT * FROM conversations ORDER BY updated_at DESC, created_at DESC"
            ).fetchall()
        return [_row_to_conversation(r) for r in rows]


def get_conversation(conv_id: str) -> dict[str, Any] | None:
    """Retorna uma conversa por ID ou None."""
    with get_connection() as conn:
        row = conn.execute(
            "SELECT * FROM conversations WHERE id = ?", (conv_id,)
        ).fetchone()
        return _row_to_conversation(row) if row else None


def get_conversation_with_messages(conv_id: str) -> dict[str, Any] | None:
    """Retorna uma conversa com todas as suas mensagens em ordem cronológica."""
    with get_connection() as conn:
        conv_row = conn.execute(
            "SELECT * FROM conversations WHERE id = ?", (conv_id,)
        ).fetchone()
        if not conv_row:
            return None
        msg_rows = conn.execute(
            "SELECT * FROM messages WHERE conversation_id = ? ORDER BY created_at ASC, id ASC",
            (conv_id,),
        ).fetchall()
        conv = _row_to_conversation(conv_row)
        conv["messages"] = [_row_to_message(m) for m in msg_rows]
        return conv


def create_conversation(
    conv_id: str,
    title: str = "Nova Conversa",
    model: str | None = None,
    claude_session_id: str | None = None,
    project_id: str | None = None,
    owner_id: str | None = None,
    permission_mode: str = "default",
) -> dict[str, Any]:
    """Cria uma nova conversa."""
    now = utc_now_iso()
    effective_mode = permission_mode or "default"
    with get_connection() as conn:
        conn.execute(
            """
            INSERT INTO conversations (
                id, title, model, claude_session_id, project_id, owner_id, permission_mode, created_at, updated_at
            )
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (conv_id, title, model, claude_session_id, project_id, owner_id, effective_mode, now, now),
        )
        row = conn.execute(
            "SELECT * FROM conversations WHERE id = ?", (conv_id,)
        ).fetchone()
        assert row is not None
        return _row_to_conversation(row)


def update_conversation(
    conv_id: str,
    *,
    title: str | None = None,
    model: str | None = None,
    claude_session_id: str | None = None,
    clear_session_id: bool = False,
    project_id: Any = _UNSET,
    clear_project_id: bool = False,
    permission_mode: str | None = None,
) -> dict[str, Any] | None:
    """Atualiza campos de uma conversa existente."""
    now = utc_now_iso()
    with get_connection() as conn:
        existing = conn.execute(
            "SELECT * FROM conversations WHERE id = ?", (conv_id,)
        ).fetchone()
        if not existing:
            return None

        new_title = title if title is not None else existing["title"]
        new_model = model if model is not None else existing["model"]
        if clear_session_id:
            new_session_id = None
        elif claude_session_id is not None:
            new_session_id = claude_session_id
        else:
            new_session_id = existing["claude_session_id"]

        if clear_project_id:
            new_project_id = None
        elif project_id is not _UNSET:
            new_project_id = project_id
        else:
            new_project_id = existing["project_id"]

        existing_keys = set(existing.keys())
        current_perm = (
            existing["permission_mode"] if "permission_mode" in existing_keys and existing["permission_mode"] else "default"
        )
        new_permission_mode = permission_mode if permission_mode is not None else current_perm

        conn.execute(
            """
            UPDATE conversations
               SET title = ?, model = ?, claude_session_id = ?, project_id = ?, permission_mode = ?, updated_at = ?
             WHERE id = ?
            """,
            (new_title, new_model, new_session_id, new_project_id, new_permission_mode, now, conv_id),
        )
        row = conn.execute(
            "SELECT * FROM conversations WHERE id = ?", (conv_id,)
        ).fetchone()
        assert row is not None
        return _row_to_conversation(row)


def delete_conversation(conv_id: str) -> bool:
    """Remove uma conversa e suas mensagens em cascata."""
    with get_connection() as conn:
        conn.execute("DELETE FROM session_transcripts WHERE conversation_id = ?", (conv_id,))
        cur = conn.execute("DELETE FROM conversations WHERE id = ?", (conv_id,))
        return cur.rowcount > 0


def add_message(
    msg_id: str,
    conversation_id: str,
    role: str,
    content: str,
    thinking: str = "",
    tool_calls: list[dict[str, Any]] | None = None,
    attachments: list[dict[str, Any]] | None = None,
) -> dict[str, Any]:
    """Insere uma mensagem na conversa e atualiza ``updated_at`` da conversa."""
    now = utc_now_iso()
    tool_calls_json = json.dumps(tool_calls or [], ensure_ascii=False)
    attachments_json = json.dumps(attachments or [], ensure_ascii=False)
    with get_connection() as conn:
        conn.execute(
            """
            INSERT INTO messages (
                id, conversation_id, role, content, thinking,
                tool_calls_json, attachments_json, created_at
            )
            VALUES (?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (
                msg_id,
                conversation_id,
                role,
                content,
                thinking,
                tool_calls_json,
                attachments_json,
                now,
            ),
        )
        conn.execute(
            "UPDATE conversations SET updated_at = ? WHERE id = ?",
            (now, conversation_id),
        )
        row = conn.execute(
            "SELECT * FROM messages WHERE id = ?", (msg_id,)
        ).fetchone()
        assert row is not None
        return _row_to_message(row)


def list_assistant_messages_with_tools() -> list[dict[str, Any]]:
    """Lista mensagens de assistente para backfill de artefatos."""
    with get_connection() as conn:
        rows = conn.execute(
            """
            SELECT m.*, c.project_id AS conv_project_id
              FROM messages m
              JOIN conversations c ON c.id = m.conversation_id
             WHERE m.role = 'assistant'
             ORDER BY m.created_at ASC, m.id ASC
            """
        ).fetchall()
        results: list[dict[str, Any]] = []
        for r in rows:
            msg = _row_to_message(r)
            msg["project_id"] = r["conv_project_id"]
            results.append(msg)
        return results


# --- Documentos ---


def insert_document(doc: dict[str, Any]) -> dict[str, Any]:
    """Insere metadados de um documento processado."""
    now = doc.get("created_at") or utc_now_iso()
    with get_connection() as conn:
        conn.execute(
            """
            INSERT INTO documents (
                id, filename, file_type, size_bytes, char_count, preview,
                original_path, extracted_path, conversation_id, project_id, created_at
            )
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (
                doc["id"],
                doc["filename"],
                doc["file_type"],
                doc["size_bytes"],
                doc["char_count"],
                doc["preview"],
                doc["original_path"],
                doc["extracted_path"],
                doc.get("conversation_id"),
                doc.get("project_id"),
                now,
            ),
        )
        row = conn.execute(
            "SELECT * FROM documents WHERE id = ?", (doc["id"],)
        ).fetchone()
        assert row is not None
        return _row_to_document(row)


def list_documents(
    conversation_id: str | None = None,
    project_id: str | None = None,
) -> list[dict[str, Any]]:
    """Lista documentos, opcionalmente filtrados por conversa e/ou projeto."""
    with get_connection() as conn:
        clauses: list[str] = []
        params: list[Any] = []
        if conversation_id:
            clauses.append("conversation_id = ?")
            params.append(conversation_id)
        if project_id:
            clauses.append("project_id = ?")
            params.append(project_id)

        where_sql = f"WHERE {' AND '.join(clauses)}" if clauses else ""
        rows = conn.execute(
            f"SELECT * FROM documents {where_sql} ORDER BY created_at DESC",
            tuple(params),
        ).fetchall()
        return [_row_to_document(r) for r in rows]


def get_document(doc_id: str) -> dict[str, Any] | None:
    """Retorna os metadados de um documento por ID."""
    with get_connection() as conn:
        row = conn.execute(
            "SELECT * FROM documents WHERE id = ?", (doc_id,)
        ).fetchone()
        return _row_to_document(row) if row else None


def get_documents_by_ids(doc_ids: list[str]) -> list[dict[str, Any]]:
    """Retorna documentos correspondentes à lista de IDs."""
    if not doc_ids:
        return []
    placeholders = ",".join("?" for _ in doc_ids)
    with get_connection() as conn:
        rows = conn.execute(
            f"SELECT * FROM documents WHERE id IN ({placeholders})",
            tuple(doc_ids),
        ).fetchall()
        by_id = {row["id"]: _row_to_document(row) for row in rows}
        return [by_id[doc_id] for doc_id in doc_ids if doc_id in by_id]


def link_documents_to_conversation(doc_ids: list[str], conversation_id: str) -> None:
    """Associa documentos sem conversa (ou especificados) à conversa ativa."""
    if not doc_ids:
        return
    placeholders = ",".join("?" for _ in doc_ids)
    with get_connection() as conn:
        conn.execute(
            f"UPDATE documents SET conversation_id = ? WHERE id IN ({placeholders}) AND conversation_id IS NULL",
            (conversation_id, *doc_ids),
        )


def delete_document(doc_id: str) -> bool:
    """Remove o registro do documento no SQLite."""
    with get_connection() as conn:
        cur = conn.execute("DELETE FROM documents WHERE id = ?", (doc_id,))
        return cur.rowcount > 0


# --- Organização e Membros ---


def get_organization_settings() -> dict[str, Any]:
    """Retorna as configurações da organização (garantindo existência do registro id=1)."""
    with get_connection() as conn:
        row = conn.execute(
            "SELECT * FROM organization_settings WHERE id = 1"
        ).fetchone()
        if not row:
            now = utc_now_iso()
            conn.execute(
                "INSERT INTO organization_settings (id, name, domain, updated_at) VALUES (1, 'Minha Organização', '', ?)",
                (now,),
            )
            row = conn.execute(
                "SELECT * FROM organization_settings WHERE id = 1"
            ).fetchone()
        assert row is not None
        return _row_to_org_settings(row)


def update_organization_settings(
    *,
    name: str | None = None,
    domain: str | None = None,
) -> dict[str, Any]:
    """Atualiza nome e/ou domínio da organização."""
    current = get_organization_settings()
    now = utc_now_iso()
    new_name = name if name is not None else current["name"]
    new_domain = domain if domain is not None else current["domain"]
    with get_connection() as conn:
        conn.execute(
            """
            UPDATE organization_settings
               SET name = ?, domain = ?, updated_at = ?
             WHERE id = 1
            """,
            (new_name, new_domain, now),
        )
        row = conn.execute(
            "SELECT * FROM organization_settings WHERE id = 1"
        ).fetchone()
        assert row is not None
        return _row_to_org_settings(row)


def list_org_users() -> list[dict[str, Any]]:
    """Lista todos os membros da organização ordenados por padrão e criação."""
    with get_connection() as conn:
        rows = conn.execute(
            "SELECT * FROM org_users ORDER BY is_default DESC, created_at ASC"
        ).fetchall()
        return [_row_to_org_user(r) for r in rows]


def get_org_user(user_id: str) -> dict[str, Any] | None:
    """Busca um membro da organização por ID."""
    with get_connection() as conn:
        row = conn.execute(
            "SELECT * FROM org_users WHERE id = ?", (user_id,)
        ).fetchone()
        return _row_to_org_user(row) if row else None


def get_org_user_by_email(email: str) -> dict[str, Any] | None:
    """Busca um membro da organização por email (case-insensitive)."""
    with get_connection() as conn:
        row = conn.execute(
            "SELECT * FROM org_users WHERE LOWER(email) = LOWER(?)", (email.strip(),)
        ).fetchone()
        return _row_to_org_user(row) if row else None


def get_org_user_by_google_sub(google_sub: str) -> dict[str, Any] | None:
    """Busca um membro da organização pelo identificador Google `sub`."""
    clean_sub = google_sub.strip()
    if not clean_sub:
        return None
    with get_connection() as conn:
        row = conn.execute(
            "SELECT * FROM org_users WHERE google_sub = ?", (clean_sub,)
        ).fetchone()
        return _row_to_org_user(row) if row else None


def upsert_google_user(
    *,
    google_sub: str,
    email: str,
    name: str,
    picture_url: str = "",
    hd: str | None = None,
) -> dict[str, Any]:
    """Cria ou atualiza um usuário autenticado via Google OAuth 2.0."""
    now = utc_now_iso()
    clean_sub = google_sub.strip()
    clean_email = email.strip().lower()
    clean_name = name.strip() or clean_email.split("@")[0]
    clean_picture = picture_url.strip()
    clean_hd = (hd or "").strip().lower()

    with get_connection() as conn:
        existing = conn.execute(
            "SELECT * FROM org_users WHERE google_sub = ? LIMIT 1",
            (clean_sub,),
        ).fetchone()
        if not existing:
            existing = conn.execute(
                "SELECT * FROM org_users WHERE LOWER(email) = LOWER(?) LIMIT 1",
                (clean_email,),
            ).fetchone()

        if existing:
            existing_keys = set(existing.keys())
            current_picture = existing["picture_url"] if "picture_url" in existing_keys else ""
            next_picture = clean_picture or (current_picture or "")
            conn.execute(
                """
                UPDATE org_users
                   SET name = ?,
                       google_sub = ?,
                       picture_url = ?,
                       last_login_at = ?
                 WHERE id = ?
                """,
                (clean_name, clean_sub, next_picture, now, existing["id"]),
            )
            user_id = existing["id"]
        else:
            # Papel global não manda em nada: quem administra é definido por
            # organização (``organization_members``). Sem convite, a pessoa entra
            # sem organização e pode criar a própria.
            role = "member"
            user_id = uuid.uuid4().hex
            avatar_color = _AVATAR_PALETTE[sum(ord(ch) for ch in clean_email) % len(_AVATAR_PALETTE)]
            conn.execute(
                """
                INSERT INTO org_users (
                    id, name, email, role, avatar_color,
                    google_sub, picture_url, last_login_at, is_default, created_at
                )
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0, ?)
                """,
                (
                    user_id,
                    clean_name,
                    clean_email,
                    role,
                    avatar_color,
                    clean_sub,
                    clean_picture,
                    now,
                    now,
                ),
            )

        row = conn.execute("SELECT * FROM org_users WHERE id = ?", (user_id,)).fetchone()
        assert row is not None
        return _row_to_org_user(row)


def get_default_org_user() -> dict[str, Any]:
    """Retorna o usuário padrão da organização."""
    with get_connection() as conn:
        row = conn.execute(
            "SELECT * FROM org_users WHERE is_default = 1 ORDER BY created_at ASC LIMIT 1"
        ).fetchone()
        if not row:
            row = conn.execute(
                "SELECT * FROM org_users ORDER BY created_at ASC LIMIT 1"
            ).fetchone()
        if not row:
            now = utc_now_iso()
            conn.execute(
                """
                INSERT INTO org_users (
                    id, name, email, role, avatar_color, is_default, created_at
                )
                VALUES (?, ?, ?, 'admin', '#1B6EF3', 1, ?)
                """,
                (DEFAULT_ORG_USER_ID, "Você (Administrador)", "admin@organizacao.local", now),
            )
            row = conn.execute(
                "SELECT * FROM org_users WHERE id = ?", (DEFAULT_ORG_USER_ID,)
            ).fetchone()
        assert row is not None
        return _row_to_org_user(row)


def create_org_user(
    *,
    user_id: str,
    name: str,
    email: str,
    role: str = "member",
    avatar_color: str = "#1B6EF3",
    is_default: bool = False,
) -> dict[str, Any]:
    """Cria um novo membro na organização."""
    now = utc_now_iso()
    with get_connection() as conn:
        conn.execute(
            """
            INSERT INTO org_users (id, name, email, role, avatar_color, is_default, created_at)
            VALUES (?, ?, ?, ?, ?, ?, ?)
            """,
            (user_id, name, email.strip().lower(), role, avatar_color, 1 if is_default else 0, now),
        )
        row = conn.execute(
            "SELECT * FROM org_users WHERE id = ?", (user_id,)
        ).fetchone()
        assert row is not None
        return _row_to_org_user(row)


def update_org_user_role(user_id: str, role: str) -> dict[str, Any] | None:
    """Altera o papel de um membro da organização."""
    with get_connection() as conn:
        conn.execute("UPDATE org_users SET role = ? WHERE id = ?", (role, user_id))
        row = conn.execute("SELECT * FROM org_users WHERE id = ?", (user_id,)).fetchone()
        return _row_to_org_user(row) if row else None


def delete_org_user(user_id: str) -> bool:
    """Remove um membro da organização."""
    with get_connection() as conn:
        cur = conn.execute("DELETE FROM org_users WHERE id = ?", (user_id,))
        return cur.rowcount > 0


# --- Organizações (várias por instalação) e seus membros ---


def _row_to_organization(row: Any) -> dict[str, Any]:
    keys = set(row.keys())
    out = {
        "id": row["id"],
        "name": row["name"],
        "domain": row["domain"] or "",
        "created_by": row["created_by"],
        "created_at": row["created_at"],
        "updated_at": row["updated_at"],
    }
    if "role" in keys:
        out["role"] = row["role"]
    if "member_count" in keys:
        out["member_count"] = int(row["member_count"] or 0)
    return out


def get_organization(org_id: str) -> dict[str, Any] | None:
    with get_connection() as conn:
        row = conn.execute("SELECT * FROM organizations WHERE id = ?", (org_id,)).fetchone()
        return _row_to_organization(row) if row else None


def list_user_organizations(user_id: str) -> list[dict[str, Any]]:
    """Organizações de que o usuário é membro, com o papel dele e o total de membros."""
    with get_connection() as conn:
        rows = conn.execute(
            """
            SELECT o.*, m.role AS role,
                   (SELECT COUNT(*) FROM organization_members mm WHERE mm.org_id = o.id) AS member_count
              FROM organizations o
              JOIN organization_members m ON m.org_id = o.id
             WHERE m.user_id = ?
             ORDER BY m.created_at ASC, o.name ASC
            """,
            (user_id,),
        ).fetchall()
        return [_row_to_organization(r) for r in rows]


def create_organization(*, org_id: str, name: str, domain: str, created_by: str) -> dict[str, Any]:
    """Cria a organização com o criador como admin e a torna a org ativa dele."""
    now = utc_now_iso()
    with get_connection() as conn:
        conn.execute(
            """
            INSERT INTO organizations (id, name, domain, created_by, created_at, updated_at)
            VALUES (?, ?, ?, ?, ?, ?)
            """,
            (org_id, name, domain, created_by, now, now),
        )
        conn.execute(
            """
            INSERT INTO organization_members (org_id, user_id, role, invited_by, created_at)
            VALUES (?, ?, 'admin', NULL, ?)
            """,
            (org_id, created_by, now),
        )
        conn.execute("UPDATE org_users SET active_org_id = ? WHERE id = ?", (org_id, created_by))
        row = conn.execute("SELECT * FROM organizations WHERE id = ?", (org_id,)).fetchone()
        assert row is not None
        return _row_to_organization(row)


def update_organization(
    org_id: str, *, name: str | None = None, domain: str | None = None
) -> dict[str, Any] | None:
    current = get_organization(org_id)
    if not current:
        return None
    with get_connection() as conn:
        conn.execute(
            "UPDATE organizations SET name = ?, domain = ?, updated_at = ? WHERE id = ?",
            (
                name if name is not None else current["name"],
                domain if domain is not None else current["domain"],
                utc_now_iso(),
                org_id,
            ),
        )
    return get_organization(org_id)


def get_org_membership(org_id: str, user_id: str) -> dict[str, Any] | None:
    with get_connection() as conn:
        row = conn.execute(
            "SELECT * FROM organization_members WHERE org_id = ? AND user_id = ?",
            (org_id, user_id),
        ).fetchone()
        if not row:
            return None
        return {
            "org_id": row["org_id"],
            "user_id": row["user_id"],
            "role": row["role"],
            "invited_by": row["invited_by"],
            "created_at": row["created_at"],
        }


def add_org_member(org_id: str, user_id: str, *, role: str, invited_by: str | None) -> None:
    with get_connection() as conn:
        conn.execute(
            """
            INSERT INTO organization_members (org_id, user_id, role, invited_by, created_at)
            VALUES (?, ?, ?, ?, ?)
            ON CONFLICT DO NOTHING
            """,
            (org_id, user_id, role, invited_by, utc_now_iso()),
        )


def update_org_member_role(org_id: str, user_id: str, role: str) -> None:
    with get_connection() as conn:
        conn.execute(
            "UPDATE organization_members SET role = ? WHERE org_id = ? AND user_id = ?",
            (role, org_id, user_id),
        )


def remove_org_member(org_id: str, user_id: str) -> bool:
    """Tira o usuário da organização (a conta dele continua existindo)."""
    with get_connection() as conn:
        cur = conn.execute(
            "DELETE FROM organization_members WHERE org_id = ? AND user_id = ?",
            (org_id, user_id),
        )
        conn.execute(
            "UPDATE org_users SET active_org_id = NULL WHERE id = ? AND active_org_id = ?",
            (user_id, org_id),
        )
        return cur.rowcount > 0


def list_org_members(org_id: str) -> list[dict[str, Any]]:
    """Membros da organização; ``role`` é o papel na organização."""
    with get_connection() as conn:
        rows = conn.execute(
            """
            SELECT u.*, m.role AS member_role
              FROM organization_members m
              JOIN org_users u ON u.id = m.user_id
             WHERE m.org_id = ?
             ORDER BY m.created_at ASC, u.name ASC
            """,
            (org_id,),
        ).fetchall()
        out = []
        for r in rows:
            user = _row_to_org_user(r)
            user["role"] = r["member_role"]
            out.append(user)
        return out


def set_active_org(user_id: str, org_id: str | None) -> None:
    with get_connection() as conn:
        conn.execute("UPDATE org_users SET active_org_id = ? WHERE id = ?", (org_id, user_id))


def resolve_active_org(user: dict[str, Any]) -> tuple[str | None, str | None]:
    """Org ativa do usuário e o papel dele nela.

    Usa a org escolhida (``active_org_id``) se ele ainda for membro; senão, a
    primeira de que participa. ``(None, None)`` quando não está em nenhuma.
    """
    user_id = user["id"]
    preferred = user.get("active_org_id")
    if preferred:
        membership = get_org_membership(preferred, user_id)
        if membership:
            return preferred, membership["role"]
    orgs = list_user_organizations(user_id)
    if not orgs:
        return None, None
    first = orgs[0]
    set_active_org(user_id, first["id"])
    return first["id"], first.get("role")


def current_org_name() -> str:
    """Nome da organização ativa da requisição (``config.CURRENT_ORG_ID``), ou vazio."""
    org_id = config.CURRENT_ORG_ID.get()
    org = get_organization(org_id) if org_id else None
    return (org or {}).get("name", "") or ""


def set_project_org(project_id: str, org_id: str | None) -> None:
    with get_connection() as conn:
        conn.execute("UPDATE projects SET org_id = ? WHERE id = ?", (org_id, project_id))


# --- Projetos e Compartilhamentos ---


def list_projects() -> list[dict[str, Any]]:
    """Lista todos os projetos ordenados pela atualização mais recente."""
    with get_connection() as conn:
        rows = conn.execute(
            "SELECT * FROM projects ORDER BY updated_at DESC, created_at DESC"
        ).fetchall()
        return [_row_to_project(r) for r in rows]


def get_project(project_id: str) -> dict[str, Any] | None:
    """Retorna um projeto por ID ou None."""
    with get_connection() as conn:
        row = conn.execute(
            "SELECT * FROM projects WHERE id = ?", (project_id,)
        ).fetchone()
        return _row_to_project(row) if row else None


def get_project_by_share_token(share_token: str) -> dict[str, Any] | None:
    """Retorna um projeto pelo token de compartilhamento."""
    with get_connection() as conn:
        row = conn.execute(
            "SELECT * FROM projects WHERE share_token = ?", (share_token,)
        ).fetchone()
        return _row_to_project(row) if row else None


def create_project(
    *,
    project_id: str,
    name: str,
    description: str = "",
    color: str = "#1B6EF3",
    instructions: str = "",
    owner_id: str,
    visibility: str = "private",
    org_default_role: str = "viewer",
    share_token: str,
) -> dict[str, Any]:
    """Cria um novo projeto."""
    now = utc_now_iso()
    with get_connection() as conn:
        conn.execute(
            """
            INSERT INTO projects (
                id, name, description, color, instructions, owner_id,
                visibility, org_default_role, share_token, created_at, updated_at
            )
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (
                project_id,
                name,
                description,
                color,
                instructions,
                owner_id,
                visibility,
                org_default_role,
                share_token,
                now,
                now,
            ),
        )
        row = conn.execute(
            "SELECT * FROM projects WHERE id = ?", (project_id,)
        ).fetchone()
        assert row is not None
        return _row_to_project(row)


def update_project(
    project_id: str,
    *,
    name: str | None = None,
    description: str | None = None,
    color: str | None = None,
    instructions: str | None = None,
    visibility: str | None = None,
    org_default_role: str | None = None,
    share_token: str | None = None,
) -> dict[str, Any] | None:
    """Atualiza campos de um projeto existente."""
    now = utc_now_iso()
    with get_connection() as conn:
        existing = conn.execute(
            "SELECT * FROM projects WHERE id = ?", (project_id,)
        ).fetchone()
        if not existing:
            return None

        conn.execute(
            """
            UPDATE projects
               SET name = ?,
                   description = ?,
                   color = ?,
                   instructions = ?,
                   visibility = ?,
                   org_default_role = ?,
                   share_token = ?,
                   updated_at = ?
             WHERE id = ?
            """,
            (
                name if name is not None else existing["name"],
                description if description is not None else existing["description"],
                color if color is not None else existing["color"],
                instructions if instructions is not None else existing["instructions"],
                visibility if visibility is not None else existing["visibility"],
                org_default_role if org_default_role is not None else existing["org_default_role"],
                share_token if share_token is not None else existing["share_token"],
                now,
                project_id,
            ),
        )
        row = conn.execute(
            "SELECT * FROM projects WHERE id = ?", (project_id,)
        ).fetchone()
        assert row is not None
        return _row_to_project(row)


def delete_project(project_id: str) -> bool:
    """Exclui um projeto e desvincula conversas/documentos associados."""
    with get_connection() as conn:
        conn.execute(
            "UPDATE conversations SET project_id = NULL WHERE project_id = ?",
            (project_id,),
        )
        conn.execute(
            "UPDATE documents SET project_id = NULL WHERE project_id = ?",
            (project_id,),
        )
        cur = conn.execute("DELETE FROM projects WHERE id = ?", (project_id,))
        return cur.rowcount > 0


def count_project_resources(project_id: str) -> dict[str, int]:
    """Conta conversas, documentos e artefatos associados ao projeto."""
    with get_connection() as conn:
        conv_count = conn.execute(
            "SELECT COUNT(*) FROM conversations WHERE project_id = ?",
            (project_id,),
        ).fetchone()[0]
        doc_count = conn.execute(
            "SELECT COUNT(*) FROM documents WHERE project_id = ?",
            (project_id,),
        ).fetchone()[0]
        art_count = conn.execute(
            """
            SELECT COUNT(*) FROM artifacts
             WHERE project_id = ?
                OR conversation_id IN (SELECT id FROM conversations WHERE project_id = ?)
            """,
            (project_id, project_id),
        ).fetchone()[0]
        return {
            "conversation_count": int(conv_count),
            "document_count": int(doc_count),
            "artifact_count": int(art_count),
        }


def list_project_shares(project_id: str) -> list[dict[str, Any]]:
    """Lista compartilhamentos explícitos de um projeto."""
    with get_connection() as conn:
        rows = conn.execute(
            "SELECT * FROM project_shares WHERE project_id = ? ORDER BY created_at ASC",
            (project_id,),
        ).fetchall()
        return [_row_to_project_share(r) for r in rows]


def get_project_share(project_id: str, user_id: str) -> dict[str, Any] | None:
    """Busca um compartilhamento específico de usuário em um projeto."""
    with get_connection() as conn:
        row = conn.execute(
            "SELECT * FROM project_shares WHERE project_id = ? AND user_id = ?",
            (project_id, user_id),
        ).fetchone()
        return _row_to_project_share(row) if row else None


def upsert_project_share(
    *,
    project_id: str,
    user_id: str,
    role: str,
    shared_by: str | None = None,
) -> dict[str, Any]:
    """Cria ou atualiza um compartilhamento de projeto para o usuário."""
    now = utc_now_iso()
    with get_connection() as conn:
        conn.execute(
            """
            INSERT INTO project_shares (project_id, user_id, role, shared_by, created_at)
            VALUES (?, ?, ?, ?, ?)
            ON CONFLICT(project_id, user_id) DO UPDATE SET
                role = excluded.role,
                shared_by = COALESCE(excluded.shared_by, project_shares.shared_by)
            """,
            (project_id, user_id, role, shared_by, now),
        )
        row = conn.execute(
            "SELECT * FROM project_shares WHERE project_id = ? AND user_id = ?",
            (project_id, user_id),
        ).fetchone()
        assert row is not None
        return _row_to_project_share(row)


def delete_project_share(project_id: str, user_id: str) -> bool:
    """Remove o compartilhamento de um usuário em um projeto."""
    with get_connection() as conn:
        cur = conn.execute(
            "DELETE FROM project_shares WHERE project_id = ? AND user_id = ?",
            (project_id, user_id),
        )
        return cur.rowcount > 0


# --- Artefatos ---


def list_artifacts(
    conversation_id: str | None = None,
    project_id: str | None = None,
) -> list[dict[str, Any]]:
    """Lista artefatos, opcionalmente filtrados por conversa e/ou projeto."""
    with get_connection() as conn:
        clauses: list[str] = []
        params: list[Any] = []
        if conversation_id:
            clauses.append("conversation_id = ?")
            params.append(conversation_id)
        if project_id:
            clauses.append(
                "(project_id = ? OR conversation_id IN (SELECT id FROM conversations WHERE project_id = ?))"
            )
            params.extend([project_id, project_id])

        where_sql = f"WHERE {' AND '.join(clauses)}" if clauses else ""
        rows = conn.execute(
            f"SELECT * FROM artifacts {where_sql} ORDER BY updated_at DESC, created_at DESC",
            tuple(params),
        ).fetchall()
        return [_row_to_artifact(r) for r in rows]


def get_artifact(artifact_id: str) -> dict[str, Any] | None:
    """Retorna um artefato por ID ou None."""
    with get_connection() as conn:
        row = conn.execute(
            "SELECT * FROM artifacts WHERE id = ?", (artifact_id,)
        ).fetchone()
        return _row_to_artifact(row) if row else None


def find_artifact_by_path(
    file_path: str,
    conversation_id: str | None = None,
) -> dict[str, Any] | None:
    """Busca artefato por (conversation_id, file_path) ou por file_path quando conversation_id é None."""
    with get_connection() as conn:
        if conversation_id is not None:
            row = conn.execute(
                "SELECT * FROM artifacts WHERE conversation_id = ? AND file_path = ? LIMIT 1",
                (conversation_id, file_path),
            ).fetchone()
        else:
            row = conn.execute(
                "SELECT * FROM artifacts WHERE file_path = ? LIMIT 1",
                (file_path,),
            ).fetchone()
        return _row_to_artifact(row) if row else None


def upsert_artifact(
    *,
    artifact_id: str,
    conversation_id: str | None,
    project_id: str | None,
    message_id: str | None,
    title: str,
    filename: str,
    artifact_type: str,
    language: str,
    mime_type: str,
    file_path: str,
    size_bytes: int,
) -> dict[str, Any]:
    """Cria ou atualiza um artefato identificado por ``(conversation_id, file_path)`` ou ``file_path``."""
    now = utc_now_iso()
    with get_connection() as conn:
        if conversation_id is not None:
            existing = conn.execute(
                "SELECT * FROM artifacts WHERE conversation_id = ? AND file_path = ? LIMIT 1",
                (conversation_id, file_path),
            ).fetchone()
        else:
            existing = conn.execute(
                "SELECT * FROM artifacts WHERE conversation_id IS NULL AND file_path = ? LIMIT 1",
                (file_path,),
            ).fetchone()

        if existing:
            conn.execute(
                """
                UPDATE artifacts
                   SET project_id = COALESCE(?, project_id),
                       message_id = COALESCE(?, message_id),
                       title = ?,
                       filename = ?,
                       artifact_type = ?,
                       language = ?,
                       mime_type = ?,
                       size_bytes = ?,
                       updated_at = ?
                 WHERE id = ?
                """,
                (
                    project_id,
                    message_id,
                    title or existing["title"],
                    filename,
                    artifact_type,
                    language,
                    mime_type,
                    size_bytes,
                    now,
                    existing["id"],
                ),
            )
            row = conn.execute(
                "SELECT * FROM artifacts WHERE id = ?", (existing["id"],)
            ).fetchone()
        else:
            conn.execute(
                """
                INSERT INTO artifacts (
                    id, conversation_id, project_id, message_id, title, filename,
                    artifact_type, language, mime_type, file_path, size_bytes,
                    created_at, updated_at
                )
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                """,
                (
                    artifact_id,
                    conversation_id,
                    project_id,
                    message_id,
                    title,
                    filename,
                    artifact_type,
                    language,
                    mime_type,
                    file_path,
                    size_bytes,
                    now,
                    now,
                ),
            )
            row = conn.execute(
                "SELECT * FROM artifacts WHERE id = ?", (artifact_id,)
            ).fetchone()

        assert row is not None
        return _row_to_artifact(row)


def update_artifact_record(
    artifact_id: str,
    *,
    title: str | None = None,
    size_bytes: int | None = None,
) -> dict[str, Any] | None:
    """Atualiza metadados de um artefato após edição de conteúdo."""
    now = utc_now_iso()
    with get_connection() as conn:
        existing = conn.execute(
            "SELECT * FROM artifacts WHERE id = ?", (artifact_id,)
        ).fetchone()
        if not existing:
            return None
        conn.execute(
            """
            UPDATE artifacts
               SET title = ?, size_bytes = ?, updated_at = ?
             WHERE id = ?
            """,
            (
                title if title is not None else existing["title"],
                size_bytes if size_bytes is not None else existing["size_bytes"],
                now,
                artifact_id,
            ),
        )
        row = conn.execute(
            "SELECT * FROM artifacts WHERE id = ?", (artifact_id,)
        ).fetchone()
        assert row is not None
        return _row_to_artifact(row)


def delete_artifact(artifact_id: str) -> bool:
    """Remove o registro do artefato no SQLite."""
    with get_connection() as conn:
        cur = conn.execute("DELETE FROM artifacts WHERE id = ?", (artifact_id,))
        return cur.rowcount > 0


# --- Estado do Registro (Skills & Plugins) ---


def get_registry_state(kind: str, name: str) -> dict[str, Any] | None:
    """Busca o estado de ativação de uma skill ou plugin."""
    with get_connection() as conn:
        row = conn.execute(
            "SELECT kind, name, enabled, updated_at FROM registry_state WHERE kind = ? AND name = ?",
            (kind, name),
        ).fetchone()
        if not row:
            return None
        return {
            "kind": row["kind"],
            "name": row["name"],
            "enabled": bool(row["enabled"]),
            "updated_at": row["updated_at"],
        }


def list_registry_states(kind: str | None = None) -> dict[tuple[str, str], dict[str, Any]]:
    """Retorna um mapa {(kind, name): state_dict}."""
    with get_connection() as conn:
        if kind:
            rows = conn.execute(
                "SELECT kind, name, enabled, updated_at FROM registry_state WHERE kind = ?",
                (kind,),
            ).fetchall()
        else:
            rows = conn.execute(
                "SELECT kind, name, enabled, updated_at FROM registry_state"
            ).fetchall()
        return {
            (r["kind"], r["name"]): {
                "kind": r["kind"],
                "name": r["name"],
                "enabled": bool(r["enabled"]),
                "updated_at": r["updated_at"],
            }
            for r in rows
        }


def set_registry_state(kind: str, name: str, enabled: bool) -> dict[str, Any]:
    """Cria ou atualiza o estado de ativação no SQLite."""
    now = utc_now_iso()
    with get_connection() as conn:
        conn.execute(
            """
            INSERT INTO registry_state (kind, name, enabled, updated_at)
            VALUES (?, ?, ?, ?)
            ON CONFLICT(kind, name) DO UPDATE SET
                enabled = excluded.enabled,
                updated_at = excluded.updated_at
            """,
            (kind, name, 1 if enabled else 0, now),
        )
        return {
            "kind": kind,
            "name": name,
            "enabled": enabled,
            "updated_at": now,
        }


def delete_registry_state(kind: str, name: str) -> None:
    """Remove o estado do registro ao excluir uma skill ou plugin."""
    with get_connection() as conn:
        conn.execute(
            "DELETE FROM registry_state WHERE kind = ? AND name = ?",
            (kind, name),
        )


# --- MCPs (Organização e Customizados) ---


def get_use_org_mcps() -> bool:
    """Retorna se os MCPs da organização (claude.ai / plugins / CLI) estão habilitados."""
    settings = get_organization_settings()
    return bool(settings.get("use_org_mcps", True))


def set_use_org_mcps(enabled: bool) -> bool:
    """Atualiza a flag global ``use_org_mcps`` da organização."""
    get_organization_settings()
    now = utc_now_iso()
    with get_connection() as conn:
        conn.execute(
            "UPDATE organization_settings SET use_org_mcps = ?, updated_at = ? WHERE id = 1",
            (1 if enabled else 0, now),
        )
    return bool(enabled)


def get_use_org_registry() -> bool:
    """Retorna se as skills e plugins da organização (claude.ai / usuário) estão habilitados."""
    settings = get_organization_settings()
    return bool(settings.get("use_org_registry", True))


def set_use_org_registry(enabled: bool) -> bool:
    """Atualiza a flag global ``use_org_registry`` da organização."""
    get_organization_settings()
    now = utc_now_iso()
    with get_connection() as conn:
        conn.execute(
            "UPDATE organization_settings SET use_org_registry = ?, updated_at = ? WHERE id = 1",
            (1 if enabled else 0, now),
        )
    return bool(enabled)


def list_org_mcp_preferences() -> dict[str, bool]:
    """Retorna o mapa ``{server_name: enabled}`` de preferências individuais de MCPs da organização."""
    with get_connection() as conn:
        rows = conn.execute(
            "SELECT server_name, enabled FROM mcp_org_preferences"
        ).fetchall()
        return {row["server_name"]: bool(row["enabled"]) for row in rows}


def set_org_mcp_preference(server_name: str, enabled: bool) -> dict[str, Any]:
    """Cria ou atualiza a preferência de ativação de um MCP da organização."""
    now = utc_now_iso()
    with get_connection() as conn:
        conn.execute(
            """
            INSERT INTO mcp_org_preferences (server_name, enabled, updated_at)
            VALUES (?, ?, ?)
            ON CONFLICT(server_name) DO UPDATE SET
                enabled = excluded.enabled,
                updated_at = excluded.updated_at
            """,
            (server_name, 1 if enabled else 0, now),
        )
    return {
        "server_name": server_name,
        "enabled": bool(enabled),
        "updated_at": now,
    }


def list_custom_mcp_servers(
    project_id: str | None = None,
    only_enabled: bool = False,
    org_id: str | None = None,
) -> list[dict[str, Any]]:
    """Lista MCPs customizados: os da organização ``org_id`` e, com ``project_id``, os do projeto."""
    with get_connection() as conn:
        scopes: list[str] = []
        params: list[Any] = []
        if org_id:
            scopes.append("(scope = 'organization' AND org_id = ?)")
            params.append(org_id)
        if project_id is not None:
            scopes.append("(scope = 'project' AND project_id = ?)")
            params.append(project_id)
        if not scopes:
            return []
        where_sql = f"WHERE ({' OR '.join(scopes)})"
        if only_enabled:
            where_sql += " AND enabled = 1"
        rows = conn.execute(
            f"SELECT * FROM mcp_servers {where_sql} ORDER BY scope ASC, name ASC, created_at ASC",
            tuple(params),
        ).fetchall()
        return [_row_to_mcp_server(r) for r in rows]


def set_mcp_server_org(server_id: str, org_id: str | None) -> dict[str, Any] | None:
    """Liga o MCP à organização (escopo organização) ou desliga (escopo projeto)."""
    with get_connection() as conn:
        conn.execute("UPDATE mcp_servers SET org_id = ? WHERE id = ?", (org_id, server_id))
        row = conn.execute("SELECT * FROM mcp_servers WHERE id = ?", (server_id,)).fetchone()
        return _row_to_mcp_server(row) if row else None


def get_custom_mcp_server(server_id: str) -> dict[str, Any] | None:
    """Busca um servidor MCP customizado pelo ID."""
    with get_connection() as conn:
        row = conn.execute(
            "SELECT * FROM mcp_servers WHERE id = ?", (server_id,)
        ).fetchone()
        return _row_to_mcp_server(row) if row else None


def get_custom_mcp_server_by_name(name: str) -> dict[str, Any] | None:
    """Busca um servidor MCP customizado pelo nome único."""
    with get_connection() as conn:
        row = conn.execute(
            "SELECT * FROM mcp_servers WHERE name = ?", (name,)
        ).fetchone()
        return _row_to_mcp_server(row) if row else None


def create_custom_mcp_server(
    *,
    server_id: str,
    name: str,
    description: str = "",
    transport: str,
    url: str | None = None,
    command: str | None = None,
    args: list[str] | None = None,
    headers: dict[str, str] | None = None,
    env: dict[str, str] | None = None,
    scope: str = "organization",
    project_id: str | None = None,
    enabled: bool = True,
) -> dict[str, Any]:
    """Cria um novo servidor MCP customizado."""
    now = utc_now_iso()
    effective_project_id = project_id if scope == "project" else None
    with get_connection() as conn:
        conn.execute(
            """
            INSERT INTO mcp_servers (
                id, name, description, transport, url, command,
                args_json, headers_json, env_json, scope, project_id,
                enabled, created_at, updated_at
            )
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (
                server_id,
                name,
                description,
                transport,
                url,
                command,
                json.dumps(args or [], ensure_ascii=False),
                json.dumps(headers or {}, ensure_ascii=False),
                json.dumps(env or {}, ensure_ascii=False),
                scope,
                effective_project_id,
                1 if enabled else 0,
                now,
                now,
            ),
        )
        row = conn.execute(
            "SELECT * FROM mcp_servers WHERE id = ?", (server_id,)
        ).fetchone()
        assert row is not None
        return _row_to_mcp_server(row)


def upsert_custom_mcp_server(
    *,
    server_id: str,
    name: str,
    description: str = "",
    transport: str,
    url: str | None = None,
    command: str | None = None,
    args: list[str] | None = None,
    headers: dict[str, str] | None = None,
    env: dict[str, str] | None = None,
    scope: str = "organization",
    project_id: str | None = None,
    enabled: bool = True,
) -> dict[str, Any]:
    """Cria ou atualiza um servidor MCP customizado identificado por ``name``."""
    now = utc_now_iso()
    effective_project_id = project_id if scope == "project" else None
    with get_connection() as conn:
        existing = conn.execute(
            "SELECT * FROM mcp_servers WHERE name = ?", (name,)
        ).fetchone()
        if existing:
            conn.execute(
                """
                UPDATE mcp_servers
                   SET description = ?,
                       transport = ?,
                       url = ?,
                       command = ?,
                       args_json = ?,
                       headers_json = ?,
                       env_json = ?,
                       scope = ?,
                       project_id = ?,
                       enabled = ?,
                       updated_at = ?
                 WHERE id = ?
                """,
                (
                    description,
                    transport,
                    url,
                    command,
                    json.dumps(args or [], ensure_ascii=False),
                    json.dumps(headers or {}, ensure_ascii=False),
                    json.dumps(env or {}, ensure_ascii=False),
                    scope,
                    effective_project_id,
                    1 if enabled else 0,
                    now,
                    existing["id"],
                ),
            )
            row = conn.execute(
                "SELECT * FROM mcp_servers WHERE id = ?", (existing["id"],)
            ).fetchone()
        else:
            conn.execute(
                """
                INSERT INTO mcp_servers (
                    id, name, description, transport, url, command,
                    args_json, headers_json, env_json, scope, project_id,
                    enabled, created_at, updated_at
                )
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                """,
                (
                    server_id,
                    name,
                    description,
                    transport,
                    url,
                    command,
                    json.dumps(args or [], ensure_ascii=False),
                    json.dumps(headers or {}, ensure_ascii=False),
                    json.dumps(env or {}, ensure_ascii=False),
                    scope,
                    effective_project_id,
                    1 if enabled else 0,
                    now,
                    now,
                ),
            )
            row = conn.execute(
                "SELECT * FROM mcp_servers WHERE id = ?", (server_id,)
            ).fetchone()
        assert row is not None
        return _row_to_mcp_server(row)


def update_custom_mcp_server(
    server_id: str,
    *,
    name: str | None = None,
    description: str | None = None,
    transport: str | None = None,
    url: Any = _UNSET,
    command: Any = _UNSET,
    args: list[str] | None = None,
    headers: dict[str, str] | None = None,
    env: dict[str, str] | None = None,
    scope: str | None = None,
    project_id: Any = _UNSET,
    enabled: bool | None = None,
) -> dict[str, Any] | None:
    """Atualiza campos de um servidor MCP customizado existente."""
    now = utc_now_iso()
    with get_connection() as conn:
        existing = conn.execute(
            "SELECT * FROM mcp_servers WHERE id = ?", (server_id,)
        ).fetchone()
        if not existing:
            return None

        new_name = name if name is not None else existing["name"]
        new_description = description if description is not None else existing["description"]
        new_transport = transport if transport is not None else existing["transport"]
        new_url = existing["url"] if url is _UNSET else url
        new_command = existing["command"] if command is _UNSET else command
        new_args_json = (
            json.dumps(args, ensure_ascii=False) if args is not None else existing["args_json"]
        )
        new_headers_json = (
            json.dumps(headers, ensure_ascii=False)
            if headers is not None
            else existing["headers_json"]
        )
        new_env_json = (
            json.dumps(env, ensure_ascii=False) if env is not None else existing["env_json"]
        )
        new_scope = scope if scope is not None else existing["scope"]
        new_project_id = existing["project_id"] if project_id is _UNSET else project_id
        if new_scope != "project":
            new_project_id = None
        new_enabled = existing["enabled"] if enabled is None else (1 if enabled else 0)

        conn.execute(
            """
            UPDATE mcp_servers
               SET name = ?,
                   description = ?,
                   transport = ?,
                   url = ?,
                   command = ?,
                   args_json = ?,
                   headers_json = ?,
                   env_json = ?,
                   scope = ?,
                   project_id = ?,
                   enabled = ?,
                   updated_at = ?
             WHERE id = ?
            """,
            (
                new_name,
                new_description,
                new_transport,
                new_url,
                new_command,
                new_args_json,
                new_headers_json,
                new_env_json,
                new_scope,
                new_project_id,
                new_enabled,
                now,
                server_id,
            ),
        )
        row = conn.execute(
            "SELECT * FROM mcp_servers WHERE id = ?", (server_id,)
        ).fetchone()
        assert row is not None
        return _row_to_mcp_server(row)


def delete_custom_mcp_server(server_id: str) -> bool:
    """Remove um servidor MCP customizado do SQLite."""
    with get_connection() as conn:
        cur = conn.execute("DELETE FROM mcp_servers WHERE id = ?", (server_id,))
        return cur.rowcount > 0


# --- Claude Design Studio (Consentimento, Design Systems e Sessões) ---


def _row_to_design_system(row: Any) -> dict[str, Any]:
    return {
        "id": row["id"],
        "name": row["name"],
        "description": row["description"] or "",
        "tokens": json.loads(row["tokens_json"] or "{}"),
        "guidelines": row["guidelines"] or "",
        "source_artifact_ids": json.loads(row["source_artifact_ids_json"] or "[]"),
        "is_default": bool(row["is_default"]),
        "created_at": row["created_at"],
        "updated_at": row["updated_at"],
    }


def _row_to_design_session(row: Any) -> dict[str, Any]:
    return {
        "id": row["id"],
        "title": row["title"],
        "category": row["category"] or "prototype",
        "conversation_id": row["conversation_id"],
        "project_id": row["project_id"],
        "design_system_id": row["design_system_id"],
        "reference_artifact_ids": json.loads(row["reference_artifact_ids_json"] or "[]"),
        "current_artifact_id": row["current_artifact_id"],
        "versions": json.loads(row["versions_json"] or "[]"),
        "comments": json.loads(row["comments_json"] or "[]"),
        "created_at": row["created_at"],
        "updated_at": row["updated_at"],
    }


def get_design_consent_status() -> str:
    """Retorna o status atual de consentimento do Claude Design Studio."""
    settings = get_organization_settings()
    return str(settings.get("design_consent_status") or "unknown")


def set_design_consent_status(status: str) -> str:
    """Atualiza o status de consentimento do Claude Design Studio em ``organization_settings``."""
    get_organization_settings()
    now = utc_now_iso()
    clean_status = (status or "unknown").strip() or "unknown"
    with get_connection() as conn:
        conn.execute(
            "UPDATE organization_settings SET design_consent_status = ?, updated_at = ? WHERE id = 1",
            (clean_status, now),
        )
    return clean_status


def list_design_systems() -> list[dict[str, Any]]:
    """Lista todos os design systems ordenados por padrão e atualização."""
    with get_connection() as conn:
        rows = conn.execute(
            "SELECT * FROM design_systems ORDER BY is_default DESC, updated_at DESC, created_at DESC"
        ).fetchall()
        return [_row_to_design_system(r) for r in rows]


def get_design_system(system_id: str) -> dict[str, Any] | None:
    """Busca um design system por ID."""
    with get_connection() as conn:
        row = conn.execute(
            "SELECT * FROM design_systems WHERE id = ?", (system_id,)
        ).fetchone()
        return _row_to_design_system(row) if row else None


def create_design_system(
    *,
    system_id: str,
    name: str,
    description: str = "",
    tokens: dict[str, Any] | None = None,
    guidelines: str = "",
    source_artifact_ids: list[str] | None = None,
    is_default: bool = False,
) -> dict[str, Any]:
    """Cria um novo design system; se ``is_default=True``, desmarca os demais."""
    now = utc_now_iso()
    with get_connection() as conn:
        if is_default:
            conn.execute("UPDATE design_systems SET is_default = 0")
        conn.execute(
            """
            INSERT INTO design_systems (
                id, name, description, tokens_json, guidelines,
                source_artifact_ids_json, is_default, created_at, updated_at
            )
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (
                system_id,
                name,
                description,
                json.dumps(tokens or {}, ensure_ascii=False),
                guidelines,
                json.dumps(source_artifact_ids or [], ensure_ascii=False),
                1 if is_default else 0,
                now,
                now,
            ),
        )
        row = conn.execute(
            "SELECT * FROM design_systems WHERE id = ?", (system_id,)
        ).fetchone()
        assert row is not None
        return _row_to_design_system(row)


def update_design_system(
    system_id: str,
    *,
    name: str | None = None,
    description: str | None = None,
    tokens: dict[str, Any] | None = None,
    guidelines: str | None = None,
    source_artifact_ids: list[str] | None = None,
    is_default: bool | None = None,
) -> dict[str, Any] | None:
    """Atualiza um design system existente; se ``is_default=True``, desmarca os demais."""
    now = utc_now_iso()
    with get_connection() as conn:
        existing = conn.execute(
            "SELECT * FROM design_systems WHERE id = ?", (system_id,)
        ).fetchone()
        if not existing:
            return None

        if is_default is True:
            conn.execute("UPDATE design_systems SET is_default = 0 WHERE id != ?", (system_id,))

        new_name = name if name is not None else existing["name"]
        new_description = description if description is not None else existing["description"]
        new_tokens_json = (
            json.dumps(tokens, ensure_ascii=False)
            if tokens is not None
            else existing["tokens_json"]
        )
        new_guidelines = guidelines if guidelines is not None else existing["guidelines"]
        new_source_ids_json = (
            json.dumps(source_artifact_ids, ensure_ascii=False)
            if source_artifact_ids is not None
            else existing["source_artifact_ids_json"]
        )
        new_is_default = (
            existing["is_default"]
            if is_default is None
            else (1 if is_default else 0)
        )

        conn.execute(
            """
            UPDATE design_systems
               SET name = ?,
                   description = ?,
                   tokens_json = ?,
                   guidelines = ?,
                   source_artifact_ids_json = ?,
                   is_default = ?,
                   updated_at = ?
             WHERE id = ?
            """,
            (
                new_name,
                new_description,
                new_tokens_json,
                new_guidelines,
                new_source_ids_json,
                new_is_default,
                now,
                system_id,
            ),
        )
        row = conn.execute(
            "SELECT * FROM design_systems WHERE id = ?", (system_id,)
        ).fetchone()
        assert row is not None
        return _row_to_design_system(row)


def delete_design_system(system_id: str) -> bool:
    """Remove um design system pelo ID."""
    with get_connection() as conn:
        cur = conn.execute("DELETE FROM design_systems WHERE id = ?", (system_id,))
        return cur.rowcount > 0


def list_design_sessions() -> list[dict[str, Any]]:
    """Lista todas as sessões de design ordenadas pela atualização mais recente."""
    with get_connection() as conn:
        rows = conn.execute(
            "SELECT * FROM design_sessions ORDER BY updated_at DESC, created_at DESC"
        ).fetchall()
        return [_row_to_design_session(r) for r in rows]


def get_design_session(session_id: str) -> dict[str, Any] | None:
    """Retorna uma sessão de design por ID ou None."""
    with get_connection() as conn:
        row = conn.execute(
            "SELECT * FROM design_sessions WHERE id = ?", (session_id,)
        ).fetchone()
        return _row_to_design_session(row) if row else None


def create_design_session(
    *,
    session_id: str,
    title: str,
    category: str = "prototype",
    conversation_id: str,
    project_id: str | None = None,
    design_system_id: str | None = None,
    reference_artifact_ids: list[str] | None = None,
    current_artifact_id: str | None = None,
    versions: list[dict[str, Any]] | None = None,
    comments: list[dict[str, Any]] | None = None,
) -> dict[str, Any]:
    """Cria uma nova sessão de design no SQLite."""
    now = utc_now_iso()
    with get_connection() as conn:
        conn.execute(
            """
            INSERT INTO design_sessions (
                id, title, category, conversation_id, project_id, design_system_id,
                reference_artifact_ids_json, current_artifact_id, versions_json,
                comments_json, created_at, updated_at
            )
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (
                session_id,
                title,
                category,
                conversation_id,
                project_id,
                design_system_id,
                json.dumps(reference_artifact_ids or [], ensure_ascii=False),
                current_artifact_id,
                json.dumps(versions or [], ensure_ascii=False),
                json.dumps(comments or [], ensure_ascii=False),
                now,
                now,
            ),
        )
        row = conn.execute(
            "SELECT * FROM design_sessions WHERE id = ?", (session_id,)
        ).fetchone()
        assert row is not None
        return _row_to_design_session(row)


def update_design_session(
    session_id: str,
    *,
    title: str | None = None,
    category: str | None = None,
    design_system_id: Any = _UNSET,
    reference_artifact_ids: list[str] | None = None,
    current_artifact_id: Any = _UNSET,
    versions: list[dict[str, Any]] | None = None,
    comments: list[dict[str, Any]] | None = None,
) -> dict[str, Any] | None:
    """Atualiza campos de uma sessão de design existente."""
    now = utc_now_iso()
    with get_connection() as conn:
        existing = conn.execute(
            "SELECT * FROM design_sessions WHERE id = ?", (session_id,)
        ).fetchone()
        if not existing:
            return None

        new_title = title if title is not None else existing["title"]
        new_category = category if category is not None else existing["category"]
        new_design_system_id = (
            existing["design_system_id"]
            if design_system_id is _UNSET
            else design_system_id
        )
        new_ref_ids_json = (
            json.dumps(reference_artifact_ids, ensure_ascii=False)
            if reference_artifact_ids is not None
            else existing["reference_artifact_ids_json"]
        )
        new_current_artifact_id = (
            existing["current_artifact_id"]
            if current_artifact_id is _UNSET
            else current_artifact_id
        )
        new_versions_json = (
            json.dumps(versions, ensure_ascii=False)
            if versions is not None
            else existing["versions_json"]
        )
        new_comments_json = (
            json.dumps(comments, ensure_ascii=False)
            if comments is not None
            else existing["comments_json"]
        )

        conn.execute(
            """
            UPDATE design_sessions
               SET title = ?,
                   category = ?,
                   design_system_id = ?,
                   reference_artifact_ids_json = ?,
                   current_artifact_id = ?,
                   versions_json = ?,
                   comments_json = ?,
                   updated_at = ?
             WHERE id = ?
            """,
            (
                new_title,
                new_category,
                new_design_system_id,
                new_ref_ids_json,
                new_current_artifact_id,
                new_versions_json,
                new_comments_json,
                now,
                session_id,
            ),
        )
        row = conn.execute(
            "SELECT * FROM design_sessions WHERE id = ?", (session_id,)
        ).fetchone()
        assert row is not None
        return _row_to_design_session(row)


def delete_design_session(session_id: str) -> bool:
    """Remove uma sessão de design pelo ID."""
    with get_connection() as conn:
        cur = conn.execute("DELETE FROM design_sessions WHERE id = ?", (session_id,))
        return cur.rowcount > 0


# --- Memória central das sessões do Claude -------------------------------------


def list_session_transcripts(session_id: str) -> list[dict[str, Any]]:
    """Arquivos da sessão guardados no banco (principal + subagentes)."""
    with get_connection() as conn:
        rows = conn.execute(
            "SELECT subpath, project_key, content, size_bytes FROM session_transcripts WHERE session_id = ?",
            (session_id,),
        ).fetchall()
        return [
            {
                "subpath": r["subpath"],
                "project_key": r["project_key"],
                "content": r["content"],
                "size_bytes": r["size_bytes"],
            }
            for r in rows
        ]


def session_transcript_sizes(session_id: str) -> dict[str, int]:
    """``{subpath: tamanho em bytes}`` do que já está no banco para a sessão."""
    with get_connection() as conn:
        rows = conn.execute(
            "SELECT subpath, size_bytes FROM session_transcripts WHERE session_id = ?",
            (session_id,),
        ).fetchall()
        return {r["subpath"]: int(r["size_bytes"]) for r in rows}


def upsert_session_transcript(
    *,
    session_id: str,
    subpath: str,
    conversation_id: str | None,
    project_key: str,
    content: str,
    size_bytes: int,
    updated_by: str | None,
) -> None:
    """Grava (ou substitui) um arquivo de transcript da sessão."""
    with get_connection() as conn:
        conn.execute(
            """
            INSERT INTO session_transcripts (
                session_id, subpath, conversation_id, project_key, content, size_bytes, updated_by, updated_at
            )
            VALUES (?, ?, ?, ?, ?, ?, ?, ?)
            ON CONFLICT (session_id, subpath) DO UPDATE SET
                conversation_id = excluded.conversation_id,
                project_key = excluded.project_key,
                content = excluded.content,
                size_bytes = excluded.size_bytes,
                updated_by = excluded.updated_by,
                updated_at = excluded.updated_at
            """,
            (session_id, subpath, conversation_id, project_key, content, size_bytes, updated_by, utc_now_iso()),
        )


def delete_conversation_transcripts_except(conversation_id: str, session_id: str) -> None:
    """Apaga memórias de sessões antigas da conversa (ex.: depois de recomeçar a sessão)."""
    with get_connection() as conn:
        conn.execute(
            "DELETE FROM session_transcripts WHERE conversation_id = ? AND session_id <> ?",
            (conversation_id, session_id),
        )


# --- Trava "uma pessoa por vez" em cada conversa ---------------------------------


def _lock_time(offset_seconds: float = 0) -> str:
    # Formato fixo (sempre com microssegundos) para a comparação de texto valer.
    moment = datetime.now(timezone.utc) + timedelta(seconds=offset_seconds)
    return moment.strftime("%Y-%m-%dT%H:%M:%S.%fZ")


def try_lock_conversation(
    conv_id: str, token: str, user_id: str | None, ttl_seconds: float
) -> tuple[bool, str | None]:
    """Tenta travar a conversa para um turno.

    Retorna ``(True, None)`` se travou; ``(False, quem_está_usando)`` se outra
    pessoa está com a conversa; ``(False, None)`` se a conversa não existe.
    """
    now = _lock_time()
    with get_connection() as conn:
        cur = conn.execute(
            """
            UPDATE conversations
               SET busy_token = ?, busy_by = ?, busy_until = ?
             WHERE id = ? AND (busy_until IS NULL OR busy_until < ?)
            """,
            (token, user_id, _lock_time(ttl_seconds), conv_id, now),
        )
        if cur.rowcount == 1:
            return True, None
        row = conn.execute("SELECT busy_by FROM conversations WHERE id = ?", (conv_id,)).fetchone()
        if row is None:
            return False, None
        return False, row["busy_by"] or ""


def renew_conversation_lock(conv_id: str, token: str, ttl_seconds: float) -> None:
    """Estende a trava enquanto o turno ainda está rodando."""
    with get_connection() as conn:
        conn.execute(
            "UPDATE conversations SET busy_until = ? WHERE id = ? AND busy_token = ?",
            (_lock_time(ttl_seconds), conv_id, token),
        )


def release_conversation_lock(conv_id: str, token: str) -> None:
    """Libera a trava (só se ainda for deste turno)."""
    with get_connection() as conn:
        conn.execute(
            "UPDATE conversations SET busy_token = NULL, busy_by = NULL, busy_until = NULL "
            "WHERE id = ? AND busy_token = ?",
            (conv_id, token),
        )


# --- Decisões de permissão/pergunta entre instâncias ------------------------------


def register_pending_decision(request_id: str, conversation_id: str) -> None:
    """Registra um pedido aberto para que qualquer instância possa respondê-lo."""
    with get_connection() as conn:
        conn.execute(
            "INSERT INTO pending_tool_decisions (request_id, conversation_id, created_at) VALUES (?, ?, ?)",
            (request_id, conversation_id, utc_now_iso()),
        )


def submit_pending_decision(request_id: str, payload: dict[str, Any]) -> bool:
    """Grava a decisão de um pedido ainda aberto. Retorna False se não existe ou já foi decidido."""
    with get_connection() as conn:
        cur = conn.execute(
            "UPDATE pending_tool_decisions SET decision = ?, payload = ? "
            "WHERE request_id = ? AND decision IS NULL",
            (str(payload.get("decision") or "deny"), json.dumps(payload, ensure_ascii=False), request_id),
        )
        return cur.rowcount == 1


def fetch_pending_decision(request_id: str) -> dict[str, Any] | None:
    """Devolve a decisão gravada por outra instância, ou None se ainda não houve."""
    with get_connection() as conn:
        row = conn.execute(
            "SELECT payload FROM pending_tool_decisions WHERE request_id = ? AND decision IS NOT NULL",
            (request_id,),
        ).fetchone()
    if row is None or not row["payload"]:
        return None
    try:
        data = json.loads(row["payload"])
    except (TypeError, ValueError):
        return None
    return data if isinstance(data, dict) else None


def delete_pending_decision(request_id: str) -> None:
    """Remove o pedido depois que o turno o consumiu (ou desistiu dele)."""
    with get_connection() as conn:
        conn.execute("DELETE FROM pending_tool_decisions WHERE request_id = ?", (request_id,))
