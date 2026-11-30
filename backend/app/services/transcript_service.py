"""Memória central das sessões do Claude (transcripts do CLI) no banco.

O CLI só retoma (``--resume``) uma sessão a partir do arquivo
``<CLAUDE_CONFIG_DIR>/projects/<cwd>/<session_id>.jsonl``, e no modo multiusuário
cada pessoa tem o próprio ``CLAUDE_CONFIG_DIR``. Para que qualquer pessoa com
acesso continue a mesma conversa (projetos compartilhados), a fonte oficial da
memória é a tabela ``session_transcripts``:

- ``materialize`` (antes do turno): grava a memória do banco na pasta de quem
  vai conversar, sobrescrevendo qualquer cópia local antiga;
- ``persist`` (depois do turno): devolve ao banco o que o CLI escreveu e, no modo
  multiusuário, apaga a cópia local — a pasta do usuário não guarda a memória.

Não usamos ``ClaudeAgentOptions.session_store`` do SDK: ao retomar por ele, o CLI
roda com um ``CLAUDE_CONFIG_DIR`` temporário e vazio, sem os plugins e skills
sincronizados da org que moram na pasta do usuário.
"""

from __future__ import annotations

import re
import shutil
from pathlib import Path

from app import config, database

_SESSION_ID_RE = re.compile(r"^[A-Za-z0-9_-]{1,128}$")


def _valid_session_id(session_id: str | None) -> bool:
    return bool(session_id) and bool(_SESSION_ID_RE.match(session_id or ""))


def _local_projects_dir() -> Path:
    return config.claude_home() / "projects"


def _find_local_transcript(projects_dir: Path, session_id: str) -> Path | None:
    """Transcript mais recente da sessão sob um diretório ``projects/``."""
    newest: Path | None = None
    newest_mtime = -1.0
    if not projects_dir.is_dir():
        return None
    for candidate in projects_dir.glob(f"*/{session_id}.jsonl"):
        try:
            mtime = candidate.stat().st_mtime
        except OSError:
            continue
        if mtime > newest_mtime:
            newest, newest_mtime = candidate, mtime
    return newest


def _legacy_transcript_roots() -> list[Path]:
    """Pastas ``projects/`` de todos os usuários (conversas de antes da memória central)."""
    roots: list[Path] = []
    if config.CLAUDE_USERS_DIR.is_dir():
        roots.extend(p / "config" / "projects" for p in config.CLAUDE_USERS_DIR.iterdir() if p.is_dir())
    roots.append(Path.home() / ".claude" / "projects")
    return roots


def _bring_legacy_transcript(session_id: str) -> bool:
    """Conversa antiga, ainda sem memória no banco: traz a cópia mais recente de
    qualquer usuário para a pasta atual. O ``persist`` do fim do turno a importa."""
    newest: Path | None = None
    newest_mtime = -1.0
    for root in _legacy_transcript_roots():
        found = _find_local_transcript(root, session_id)
        if found is None:
            continue
        mtime = found.stat().st_mtime
        if mtime > newest_mtime:
            newest, newest_mtime = found, mtime
    if newest is None:
        return False

    target = _local_projects_dir() / newest.parent.name / f"{session_id}.jsonl"
    try:
        if target.resolve() == newest.resolve():
            return True
        target.parent.mkdir(parents=True, exist_ok=True)
        shutil.copy2(newest, target)
        side_dir = newest.parent / session_id
        if side_dir.is_dir():
            shutil.copytree(side_dir, target.parent / session_id, dirs_exist_ok=True)
    except OSError:
        return target.is_file()
    return True


def _safe_child(base: Path, relative: str) -> Path | None:
    """``base / relative`` só se continuar dentro de ``base``."""
    candidate = (base / relative).resolve()
    try:
        candidate.relative_to(base.resolve())
    except ValueError:
        return None
    return candidate


def materialize(session_id: str) -> bool:
    """Deixa a memória da sessão pronta na pasta de quem vai conversar.

    Retorna ``False`` se a sessão não existe em lugar nenhum (o chamador começa
    uma sessão nova).
    """
    if not _valid_session_id(session_id):
        return False
    rows = database.list_session_transcripts(session_id)
    main = next((r for r in rows if r["subpath"] == ""), None)
    if main is None:
        return _bring_legacy_transcript(session_id)

    project_dir = _local_projects_dir() / main["project_key"]
    side_dir = project_dir / session_id
    project_dir.mkdir(parents=True, exist_ok=True)
    (project_dir / f"{session_id}.jsonl").write_text(main["content"], encoding="utf-8")
    for row in rows:
        if row["subpath"] == "":
            continue
        dest = _safe_child(side_dir, row["subpath"])
        if dest is None:
            continue
        dest.parent.mkdir(parents=True, exist_ok=True)
        dest.write_text(row["content"], encoding="utf-8")
    return True


def persist(conversation_id: str | None, session_id: str | None) -> bool:
    """Leva ao banco o que o CLI escreveu na sessão e limpa a cópia local.

    Só grava arquivos que mudaram (transcripts só crescem, então o tamanho basta).
    A cópia local só é apagada depois de tudo salvo no banco.
    """
    if not _valid_session_id(session_id):
        return False
    assert session_id is not None
    main = _find_local_transcript(_local_projects_dir(), session_id)
    if main is None:
        return False

    project_key = main.parent.name
    side_dir = main.parent / session_id
    files: list[tuple[str, Path]] = [("", main)]
    if side_dir.is_dir():
        files.extend(
            (p.relative_to(side_dir).as_posix(), p) for p in sorted(side_dir.rglob("*")) if p.is_file()
        )

    stored_sizes = database.session_transcript_sizes(session_id)
    updated_by = config.CURRENT_USER_ID.get()
    for subpath, path in files:
        raw = path.read_bytes()
        if stored_sizes.get(subpath) == len(raw):
            continue
        database.upsert_session_transcript(
            session_id=session_id,
            subpath=subpath,
            conversation_id=conversation_id,
            project_key=project_key,
            content=raw.decode("utf-8"),
            size_bytes=len(raw),
            updated_by=updated_by,
        )

    if conversation_id:
        database.delete_conversation_transcripts_except(conversation_id, session_id)

    # No modo conta única a pasta é o ~/.claude da máquina: deixamos como está.
    if config.claude_credentials_per_user():
        main.unlink(missing_ok=True)
        if side_dir.is_dir():
            shutil.rmtree(side_dir, ignore_errors=True)
    return True
