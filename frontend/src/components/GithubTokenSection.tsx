"use client";

import React, { useEffect, useState } from "react";
import {
  AlertTriangle,
  CheckCircle2,
  ExternalLink,
  GitBranch,
  Loader2,
  Trash2,
} from "lucide-react";
import {
  deleteGithubCredentials,
  getGithubCredentials,
  saveGithubCredentials,
} from "@/lib/api";
import type { GithubCredentialsStatus } from "@/lib/types";

// Link do token fine-grained já com nome, validade e permissão de Contents preenchidos.
const NEW_TOKEN_URL =
  "https://github.com/settings/personal-access-tokens/new?name=Unooria%20GPT%20-%20miss%C3%B5es&description=Versionamento%20das%20miss%C3%B5es%20Entre%20Redes&expires_in=366&contents=write";

/**
 * Token do GitHub da pessoa para os plugins de missão versionarem os artefatos
 * (commits no nome dela). Sem ele, vale o token da organização, se o servidor tiver.
 */
export function GithubTokenSection({ open }: { open: boolean }) {
  const [status, setStatus] = useState<GithubCredentialsStatus | null>(null);
  const [tokenInput, setTokenInput] = useState("");
  const [saving, setSaving] = useState(false);
  const [removing, setRemoving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);

  useEffect(() => {
    // O modal desmonta ao fechar, então o estado (mensagens, token digitado) já volta limpo.
    if (!open) return;
    let cancelled = false;
    getGithubCredentials()
      .then((s) => {
        if (!cancelled) setStatus(s);
      })
      .catch((err: unknown) => {
        if (!cancelled) setError(err instanceof Error ? err.message : "Não deu para ler o token do GitHub.");
      });
    return () => {
      cancelled = true;
    };
  }, [open]);

  const handleSave = async () => {
    setSaving(true);
    setError(null);
    setMessage(null);
    try {
      const next = await saveGithubCredentials(tokenInput.trim());
      setStatus(next);
      setTokenInput("");
      setMessage(`Token salvo. Os commits das suas missões saem como ${next.name || next.login}.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Não deu para salvar o token.");
    } finally {
      setSaving(false);
    }
  };

  const handleRemove = async () => {
    setRemoving(true);
    setError(null);
    setMessage(null);
    try {
      setStatus(await deleteGithubCredentials());
      setMessage("Token removido.");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Não deu para remover o token.");
    } finally {
      setRemoving(false);
    }
  };

  const repo = status?.repo || "letramentodigital/missoes-entreredes";
  const personal = status?.source === "usuario";

  return (
    <div className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-4 space-y-3 text-xs">
      <div className="flex items-start gap-2.5">
        <div className="w-8 h-8 shrink-0 rounded-xl bg-[var(--accent-soft)] text-[var(--accent)] flex items-center justify-center">
          <GitBranch className="w-4 h-4" />
        </div>
        <div className="space-y-0.5">
          <h3 className="text-sm font-semibold text-[var(--text-primary)]">GitHub das missões</h3>
          <p className="text-[var(--text-secondary)] leading-relaxed">
            Os plugins de missão (Produto, Design e Dev) versionam os artefatos em{" "}
            <span className="font-mono">{repo}</span>, com commits no seu nome.
          </p>
        </div>
      </div>

      {status && (
        <div className="flex items-center gap-2 rounded-xl bg-[var(--bg-elevated)] border border-[var(--border-subtle)] px-3 py-2">
          {status.configured ? (
            <CheckCircle2 className="w-3.5 h-3.5 shrink-0 text-[var(--success,#16a34a)]" />
          ) : (
            <AlertTriangle className="w-3.5 h-3.5 shrink-0 text-[var(--warning,#d97706)]" />
          )}
          <span className="text-[var(--text-primary)] min-w-0">
            {personal && (
              <>
                Seu token: <strong>{status.login}</strong>
                {status.email ? <span className="text-[var(--text-secondary)]"> · {status.email}</span> : null}
              </>
            )}
            {status.source === "organizacao" &&
              "Usando o token da organização. Salve o seu para os commits saírem no seu nome."}
            {status.source === "nenhum" &&
              "Sem token: os artefatos das missões não serão versionados. Salve o seu abaixo."}
          </span>
        </div>
      )}

      <ol className="list-decimal pl-4 space-y-1 text-[var(--text-secondary)] leading-relaxed">
        <li>
          <a
            href={NEW_TOKEN_URL}
            target="_blank"
            rel="noreferrer"
            className="inline-flex items-center gap-1 text-[var(--accent)] hover:underline"
          >
            Crie um token fine-grained no GitHub <ExternalLink className="w-3 h-3" />
          </a>
          : em <em>Resource owner</em>, escolha <strong>{repo.split("/")[0]}</strong>; em{" "}
          <em>Repository access</em>, só <strong>{repo.split("/")[1]}</strong>; em <em>Contents</em>,{" "}
          <strong>Read and write</strong>.
        </li>
        <li>Cole o token abaixo e salve. Ele fica guardado só para a sua conta.</li>
      </ol>

      <div className="flex gap-2">
        <input
          type="password"
          value={tokenInput}
          onChange={(e) => setTokenInput(e.target.value)}
          placeholder={personal ? "Trocar token (github_pat_...)" : "Cole o token (github_pat_...)"}
          autoComplete="off"
          className="flex-1 min-w-0 rounded-xl bg-[var(--bg-elevated)] border border-[var(--border-subtle)] px-3 py-2 font-mono text-[var(--text-primary)] placeholder:text-[var(--text-secondary)]/60 focus:outline-none focus:border-[var(--accent)]"
        />
        <button
          type="button"
          onClick={handleSave}
          disabled={saving || !tokenInput.trim()}
          className="inline-flex items-center gap-1.5 rounded-xl bg-[var(--accent)] hover:bg-[var(--accent-hover)] text-white dark:text-[var(--brand-navy)] font-medium py-2 px-3 transition-colors disabled:opacity-50"
        >
          {saving ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <CheckCircle2 className="w-3.5 h-3.5" />}
          Salvar
        </button>
      </div>

      {personal && (
        <button
          type="button"
          onClick={handleRemove}
          disabled={removing}
          className="inline-flex items-center gap-1.5 text-[var(--text-secondary)] hover:text-[var(--danger)] transition-colors disabled:opacity-50"
        >
          {removing ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Trash2 className="w-3.5 h-3.5" />}
          Remover meu token
        </button>
      )}

      {message && <p className="text-[var(--text-secondary)]">{message}</p>}
      {error && <p className="text-[var(--danger)]">{error}</p>}
    </div>
  );
}
