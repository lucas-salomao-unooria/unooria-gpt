"use client";

import React, { useCallback, useEffect, useRef, useState } from "react";
import {
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  ExternalLink,
  KeyRound,
  Loader2,
  LogOut,
  RefreshCw,
  ShieldCheck,
  Terminal,
  X,
} from "lucide-react";
import {
  getAuthStatus,
  loginAuth,
  logoutAuth,
  saveSubscriptionToken,
  startSetupToken,
  submitLoginCode,
} from "@/lib/api";
import type { AuthStatus } from "@/lib/types";
import { GithubTokenSection } from "@/components/GithubTokenSection";

interface SubscriptionModalProps {
  open: boolean;
  authStatus: AuthStatus | null;
  onClose: () => void;
  onAuthChanged: (status: AuthStatus) => void;
}

export function SubscriptionModal({
  open,
  authStatus,
  onClose,
  onAuthChanged,
}: SubscriptionModalProps) {
  const [emailInput, setEmailInput] = useState("");
  const [connecting, setConnecting] = useState(false);
  const [polling, setPolling] = useState(false);
  const [loggingOut, setLoggingOut] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [authUrl, setAuthUrl] = useState<string | null>(null);
  // Login no servidor (Cloud Run): a página do Claude mostra um código que volta pra cá.
  const [needsCode, setNeedsCode] = useState(false);
  const [loginCode, setLoginCode] = useState("");
  const [submittingCode, setSubmittingCode] = useState(false);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const [fallbackOpen, setFallbackOpen] = useState(false);
  const [startingSetupToken, setStartingSetupToken] = useState(false);
  const [oauthTokenInput, setOauthTokenInput] = useState("");
  const [savingToken, setSavingToken] = useState(false);

  const pollTimerRef = useRef<ReturnType<typeof setInterval> | null>(null);

  const stopPolling = useCallback(() => {
    if (pollTimerRef.current) {
      clearInterval(pollTimerRef.current);
      pollTimerRef.current = null;
    }
    setPolling(false);
  }, []);

  const handleClose = useCallback(() => {
    stopPolling();
    onClose();
  }, [onClose, stopPolling]);

  useEffect(() => {
    if (!open && pollTimerRef.current) {
      clearInterval(pollTimerRef.current);
      pollTimerRef.current = null;
    }
    return () => {
      if (pollTimerRef.current) {
        clearInterval(pollTimerRef.current);
        pollTimerRef.current = null;
      }
    };
  }, [open]);

  const handleRefresh = useCallback(async () => {
    setRefreshing(true);
    setErrorMsg(null);
    try {
      const latest = await getAuthStatus();
      onAuthChanged(latest);
      if (latest.logged_in) {
        stopPolling();
        setAuthUrl(null);
        setStatusMessage("Assinatura Claude conectada e pronta para uso.");
      }
    } catch (err) {
      setErrorMsg(
        err instanceof Error
          ? err.message
          : "Não foi possível consultar o status da assinatura."
      );
    } finally {
      setRefreshing(false);
    }
  }, [onAuthChanged, stopPolling]);

  const startPolling = useCallback(() => {
    stopPolling();
    setPolling(true);
    pollTimerRef.current = setInterval(async () => {
      try {
        const latest = await getAuthStatus();
        onAuthChanged(latest);
        if (latest.logged_in) {
          stopPolling();
          setAuthUrl(null);
          setStatusMessage("Conexão concluída com sucesso!");
        }
      } catch {
        // Mantém polling silencioso enquanto login está em andamento
      }
    }, 2000);
  }, [onAuthChanged, stopPolling]);

  const handleConnect = async () => {
    setConnecting(true);
    setErrorMsg(null);
    setStatusMessage(null);
    setNeedsCode(false);
    setLoginCode("");
    // A aba abre AQUI, ainda dentro do clique: depois do `await` o navegador
    // trataria o window.open como pop-up e o bloquearia.
    const loginTab =
      typeof window !== "undefined" ? window.open("about:blank", "_blank") : null;
    try {
      const res = await loginAuth(emailInput.trim() || null);
      if (res.auth_url) {
        setAuthUrl(res.auth_url);
        if (loginTab) {
          loginTab.location.href = res.auth_url;
        }
      } else {
        setAuthUrl(null);
        loginTab?.close();
      }
      setNeedsCode(Boolean(res.needs_code));
      setStatusMessage(
        res.message ||
          "Fluxo de autenticação iniciado. Conclua o login na janela aberta."
      );
      if (res.started) {
        startPolling();
      } else {
        await handleRefresh();
      }
    } catch (err) {
      loginTab?.close();
      setErrorMsg(
        err instanceof Error
          ? err.message
          : "Falha ao iniciar conexão com a assinatura Claude."
      );
    } finally {
      setConnecting(false);
    }
  };

  const handleSubmitCode = async () => {
    const code = loginCode.trim();
    if (!code) {
      setErrorMsg("Cole o código exibido pela página do Claude.");
      return;
    }
    setSubmittingCode(true);
    setErrorMsg(null);
    setStatusMessage(null);
    try {
      const updated = await submitLoginCode(code);
      onAuthChanged(updated);
      stopPolling();
      setNeedsCode(false);
      setLoginCode("");
      setAuthUrl(null);
      setStatusMessage(
        updated.logged_in
          ? "Conta Claude conectada com sucesso!"
          : "O código foi aceito, mas a sessão ainda não aparece. Clique em atualizar."
      );
    } catch (err) {
      setErrorMsg(
        err instanceof Error ? err.message : "Não foi possível concluir o login."
      );
    } finally {
      setSubmittingCode(false);
    }
  };

  const handleStartSetupToken = async () => {
    setStartingSetupToken(true);
    setErrorMsg(null);
    setStatusMessage(null);
    try {
      const res = await startSetupToken();
      setStatusMessage(res.message);
    } catch (err) {
      setErrorMsg(
        err instanceof Error
          ? err.message
          : "Não foi possível abrir o terminal para 'claude setup-token'."
      );
    } finally {
      setStartingSetupToken(false);
    }
  };

  const handleSaveToken = async () => {
    const token = oauthTokenInput.trim();
    if (!token) {
      setErrorMsg("Cole o token OAuth gerado por 'claude setup-token'.");
      return;
    }
    setSavingToken(true);
    setErrorMsg(null);
    setStatusMessage(null);
    try {
      const updated = await saveSubscriptionToken(token);
      onAuthChanged(updated);
      if (updated.logged_in) {
        stopPolling();
        setOauthTokenInput("");
        setFallbackOpen(false);
        setStatusMessage("Token da assinatura salvo e validado com sucesso!");
      }
    } catch (err) {
      setErrorMsg(
        err instanceof Error
          ? err.message
          : "Não foi possível validar o token informado."
      );
    } finally {
      setSavingToken(false);
    }
  };

  const handleLogout = async () => {
    setLoggingOut(true);
    setErrorMsg(null);
    try {
      await logoutAuth();
      const latest = await getAuthStatus();
      onAuthChanged(latest);
      setAuthUrl(null);
      setStatusMessage("Sessão desconectada.");
    } catch (err) {
      setErrorMsg(
        err instanceof Error ? err.message : "Não foi possível desconectar."
      );
    } finally {
      setLoggingOut(false);
    }
  };

  if (!open) return null;

  const isLoggedIn = Boolean(authStatus?.logged_in);

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 backdrop-blur-[2px] p-4"
      onClick={handleClose}
    >
      <div
        className="w-full max-w-lg max-h-[90vh] overflow-y-auto rounded-3xl bg-[var(--bg-elevated)] border border-[var(--border-subtle)] shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between px-6 py-4 border-b border-[var(--border-subtle)]">
          <div className="flex items-center gap-2.5">
            <div className="w-9 h-9 rounded-2xl bg-[var(--accent-soft)] text-[var(--accent)] flex items-center justify-center">
              <ShieldCheck className="w-5 h-5" />
            </div>
            <div>
              <h2 className="font-[family-name:var(--font-display)] text-base font-semibold text-[var(--text-primary)]">
                Assinatura Claude
              </h2>
              <p className="text-xs text-[var(--text-secondary)]">
                Autenticação oficial via Claude Code CLI
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={handleClose}
            className="p-2 rounded-full text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] transition-colors"
            aria-label="Fechar modal de assinatura"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-6 space-y-5 max-h-[82vh] overflow-y-auto">
          {/* Aviso explícito de uso exclusivo de assinatura */}
          <div className="rounded-2xl bg-[var(--accent-soft)] border border-[var(--accent)]/25 px-4 py-3 text-xs leading-relaxed text-[var(--text-primary)]">
            <strong className="font-semibold">Modo Assinatura Exclusivo:</strong>{" "}
            Esta aplicação utiliza exclusivamente sua assinatura Claude (Pro, Max,
            Team ou Enterprise) através do CLI oficial. Nenhuma chave de API
            externa (<code className="font-mono">ANTHROPIC_API_KEY</code>) é
            utilizada ou solicitada.
          </div>

          {/* Diagnóstico */}
          <div className="rounded-2xl bg-[var(--bg-surface)] border border-[var(--border-subtle)] p-4 space-y-3">
            <div className="flex items-center justify-between">
              <span className="text-xs font-semibold uppercase tracking-wider text-[var(--text-secondary)]">
                Diagnóstico do Ambiente
              </span>
              <button
                type="button"
                onClick={handleRefresh}
                disabled={refreshing}
                className="inline-flex items-center gap-1.5 text-xs font-medium text-[var(--accent)] hover:underline disabled:opacity-50"
              >
                <RefreshCw
                  className={`w-3.5 h-3.5 ${refreshing ? "animate-spin" : ""}`}
                />
                Atualizar
              </button>
            </div>

            <div className="grid grid-cols-2 gap-3 text-sm">
              <div className="rounded-xl bg-[var(--bg-elevated)] border border-[var(--border-subtle)] px-3 py-2.5">
                <div className="text-[11px] text-[var(--text-secondary)]">
                  Status da Conta
                </div>
                <div className="mt-1 flex items-center gap-1.5 font-medium">
                  {isLoggedIn ? (
                    <>
                      <CheckCircle2 className="w-4 h-4 text-[var(--success)]" />
                      <span className="text-[var(--success)]">Conectado</span>
                    </>
                  ) : (
                    <>
                      <AlertTriangle className="w-4 h-4 text-[var(--warning)]" />
                      <span className="text-[var(--warning)]">Desconectado</span>
                    </>
                  )}
                </div>
              </div>

              <div className="rounded-xl bg-[var(--bg-elevated)] border border-[var(--border-subtle)] px-3 py-2.5">
                <div className="text-[11px] text-[var(--text-secondary)]">
                  Claude CLI
                </div>
                <div className="mt-1 flex items-center gap-1.5 font-medium text-[var(--text-primary)]">
                  <Terminal className="w-4 h-4 text-[var(--text-secondary)]" />
                  <span className="truncate">
                    {authStatus?.cli_available
                      ? authStatus.cli_version || "Disponível"
                      : "Não detectado"}
                  </span>
                </div>
              </div>

              <div className="rounded-xl bg-[var(--bg-elevated)] border border-[var(--border-subtle)] px-3 py-2.5">
                <div className="text-[11px] text-[var(--text-secondary)]">
                  E-mail
                </div>
                <div className="mt-1 font-medium text-[var(--text-primary)] truncate">
                  {authStatus?.email || "—"}
                </div>
              </div>

              <div className="rounded-xl bg-[var(--bg-elevated)] border border-[var(--border-subtle)] px-3 py-2.5">
                <div className="text-[11px] text-[var(--text-secondary)]">
                  Plano / Método
                </div>
                <div className="mt-1 font-medium text-[var(--text-primary)] truncate">
                  {authStatus?.auth_method === "claude.ai"
                    ? "Assinatura Claude"
                    : authStatus?.auth_method || "—"}
                </div>
              </div>
            </div>
          </div>

          {/* Fluxo de Login / Ações */}
          {!isLoggedIn && (
            <div className="space-y-3">
              <div>
                <label className="block text-xs font-medium text-[var(--text-secondary)] mb-1.5">
                  E-mail da conta Claude (opcional)
                </label>
                <input
                  type="email"
                  value={emailInput}
                  onChange={(e) => setEmailInput(e.target.value)}
                  placeholder="voce@empresa.com"
                  className="w-full rounded-xl bg-[var(--bg-surface)] border border-[var(--border-subtle)] px-3.5 py-2.5 text-sm text-[var(--text-primary)] placeholder:text-[var(--text-secondary)]/60 focus:outline-none focus:border-[var(--accent)]"
                />
              </div>

              <button
                type="button"
                onClick={handleConnect}
                disabled={connecting}
                className="w-full inline-flex items-center justify-center gap-2 rounded-full bg-[var(--accent)] hover:bg-[var(--accent-hover)] text-white dark:text-[var(--brand-navy)] font-medium text-sm py-2.5 px-5 transition-colors disabled:opacity-60"
              >
                {connecting ? (
                  <Loader2 className="w-4 h-4 animate-spin" />
                ) : (
                  <ShieldCheck className="w-4 h-4" />
                )}
                Conectar com Assinatura Claude
              </button>

              <p className="text-[11px] leading-relaxed text-[var(--text-secondary)]">
                Abre o login oficial do Claude em uma nova aba, com a sua conta
                (e a da sua organização). Se a página exibir um código no final,
                cole-o aqui para concluir.
              </p>
            </div>
          )}

          {polling && (
            <div className="flex items-center justify-between rounded-2xl bg-[var(--bg-surface)] border border-[var(--border-subtle)] px-4 py-3 text-xs text-[var(--text-secondary)]">
              <div className="flex items-center gap-2">
                <Loader2 className="w-4 h-4 animate-spin text-[var(--accent)]" />
                <span>Aguardando confirmação OAuth (verificando a cada 2s)...</span>
              </div>
              <button
                type="button"
                onClick={stopPolling}
                className="text-[var(--text-primary)] hover:underline font-medium"
              >
                Parar
              </button>
            </div>
          )}

          {needsCode && (
            <div className="rounded-2xl bg-[var(--bg-surface)] border border-[var(--accent)]/40 p-4 space-y-3">
              <p className="text-xs font-medium text-[var(--text-primary)]">
                Autorize o acesso na aba do Claude e cole aqui o código exibido no final:
              </p>
              <div className="flex gap-2">
                <input
                  type="text"
                  value={loginCode}
                  onChange={(e) => setLoginCode(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") void handleSubmitCode();
                  }}
                  placeholder="Código de autorização"
                  autoComplete="off"
                  spellCheck={false}
                  className="flex-1 min-w-0 rounded-xl bg-[var(--bg-surface)] border border-[var(--border-subtle)] px-3.5 py-2.5 text-sm font-mono text-[var(--text-primary)] placeholder:text-[var(--text-secondary)]/60 focus:outline-none focus:border-[var(--accent)]"
                />
                <button
                  type="button"
                  onClick={() => void handleSubmitCode()}
                  disabled={submittingCode || !loginCode.trim()}
                  className="inline-flex items-center gap-1.5 rounded-xl bg-[var(--accent)] hover:bg-[var(--accent-hover)] px-4 py-2 text-xs font-semibold text-white dark:text-[var(--brand-navy)] transition-colors disabled:opacity-50"
                >
                  {submittingCode && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                  Concluir
                </button>
              </div>
            </div>
          )}

          {authUrl && (
            <div className="rounded-2xl bg-[var(--bg-surface)] border border-[var(--accent)]/40 p-4 space-y-2">
              <p className="text-xs font-medium text-[var(--text-primary)]">
                Caso o navegador não tenha aberto automaticamente, acesse o link OAuth abaixo:
              </p>
              <a
                href={authUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1.5 text-xs font-medium text-[var(--accent)] hover:underline break-all"
              >
                <span>{authUrl}</span>
                <ExternalLink className="w-3.5 h-3.5 shrink-0" />
              </a>
            </div>
          )}

          {statusMessage && (
            <div className="rounded-2xl bg-[var(--success-soft)] text-[var(--success)] px-4 py-3 text-xs font-medium">
              {statusMessage}
            </div>
          )}

          {errorMsg && (
            <div className="rounded-2xl bg-[var(--danger-soft)] text-[var(--danger)] px-4 py-3 text-xs font-medium">
              {errorMsg}
            </div>
          )}

          {/* Contingência via Token da Assinatura (setup-token) */}
          {!isLoggedIn && (
            <div className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] overflow-hidden">
              <button
                type="button"
                onClick={() => setFallbackOpen((v) => !v)}
                className="w-full flex items-center justify-between px-4 py-3 text-left text-xs font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)] transition-colors"
              >
                <span className="flex items-center gap-2">
                  <KeyRound className="w-3.5 h-3.5 text-[var(--accent)]" />
                  <span>
                    O navegador exibiu &ldquo;O login não foi concluído&rdquo;?
                    Conectar via Token da Assinatura
                  </span>
                </span>
                {fallbackOpen ? (
                  <ChevronUp className="w-4 h-4 text-[var(--text-secondary)] shrink-0" />
                ) : (
                  <ChevronDown className="w-4 h-4 text-[var(--text-secondary)] shrink-0" />
                )}
              </button>

              {fallbackOpen && (
                <div className="px-4 pb-4 pt-2 border-t border-[var(--border-subtle)] space-y-3 text-xs">
                  <p className="text-[var(--text-secondary)] leading-relaxed">
                    Se você tiver múltiplas contas no navegador ou bloqueador de
                    callback local (ex.: extensões de privacidade), autorize no
                    navegador padrão ou gere um token oficial da assinatura:
                  </p>

                  <button
                    type="button"
                    onClick={handleStartSetupToken}
                    disabled={startingSetupToken}
                    className="w-full inline-flex items-center justify-center gap-2 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-elevated)] hover:bg-[var(--bg-hover)] text-[var(--text-primary)] font-medium py-2 px-3 transition-colors disabled:opacity-60"
                  >
                    {startingSetupToken ? (
                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    ) : (
                      <Terminal className="w-3.5 h-3.5" />
                    )}
                    1. Gerar Token no Terminal (claude setup-token)
                  </button>

                  <div className="space-y-2">
                    <input
                      type="password"
                      value={oauthTokenInput}
                      onChange={(e) => setOauthTokenInput(e.target.value)}
                      placeholder="Cole aqui o token gerado (sk-ant-oat01-...)"
                      className="w-full rounded-xl bg-[var(--bg-elevated)] border border-[var(--border-subtle)] px-3 py-2 text-xs font-mono text-[var(--text-primary)] placeholder:text-[var(--text-secondary)]/60 focus:outline-none focus:border-[var(--accent)]"
                    />
                    <button
                      type="button"
                      onClick={handleSaveToken}
                      disabled={savingToken || !oauthTokenInput.trim()}
                      className="w-full inline-flex items-center justify-center gap-2 rounded-xl bg-[var(--accent)] hover:bg-[var(--accent-hover)] text-white dark:text-[var(--brand-navy)] font-medium py-2 px-3 transition-colors disabled:opacity-50"
                    >
                      {savingToken ? (
                        <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      ) : (
                        <CheckCircle2 className="w-3.5 h-3.5" />
                      )}
                      2. Salvar Token da Assinatura
                    </button>
                  </div>
                </div>
              )}
            </div>
          )}

          {isLoggedIn && (
            <div className="flex items-center justify-between pt-2 border-t border-[var(--border-subtle)]">
              <span className="text-xs text-[var(--text-secondary)]">
                Conectado como{" "}
                <strong className="text-[var(--text-primary)]">
                  {authStatus?.email || "Assinante"}
                </strong>
              </span>
              <button
                type="button"
                onClick={handleLogout}
                disabled={loggingOut}
                className="inline-flex items-center gap-1.5 rounded-full border border-[var(--border-subtle)] hover:bg-[var(--danger-soft)] hover:text-[var(--danger)] hover:border-[var(--danger)]/30 px-4 py-1.5 text-xs font-medium text-[var(--text-secondary)] transition-colors disabled:opacity-50"
              >
                {loggingOut ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                ) : (
                  <LogOut className="w-3.5 h-3.5" />
                )}
                Desconectar
              </button>
            </div>
          )}

          <GithubTokenSection open={open} />
        </div>
      </div>
    </div>
  );
}
