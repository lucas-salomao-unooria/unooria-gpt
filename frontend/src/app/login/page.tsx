"use client";

import React, { Suspense, useEffect, useMemo, useState } from "react";
import { withBasePath } from "@/lib/basePath";
import { useSearchParams } from "next/navigation";
import {
  AlertCircle,
  Check,
  Copy,
  Info,
  Loader2,
  Moon,
  ShieldCheck,
  Sun,
} from "lucide-react";
import { useTheme } from "@/components/ThemeProvider";
import {
  API_BASE_URL,
  getGoogleAuthConfig,
  getGoogleLoginUrl,
} from "@/lib/api";
import type { GoogleAuthConfigResponse } from "@/lib/types";

function GoogleColorIcon() {
  return (
    <svg
      className="w-5 h-5 shrink-0"
      viewBox="0 0 24 24"
      aria-hidden="true"
    >
      <path
        fill="#4285F4"
        d="M23.745 12.27c0-.7-.06-1.4-.19-2.07H12v4.51h6.6c-.29 1.52-1.14 2.82-2.4 3.68v3.05h3.88c2.27-2.09 3.665-5.17 3.665-9.17Z"
      />
      <path
        fill="#34A853"
        d="M12 24c3.3 0 6.08-1.09 8.1-2.96l-3.88-3.05c-1.08.72-2.45 1.16-4.22 1.16-3.24 0-5.99-2.19-6.97-5.13H1.03v3.14C3.04 21.14 7.21 24 12 24Z"
      />
      <path
        fill="#FBBC05"
        d="M5.03 14.02A7.18 7.18 0 0 1 4.65 12c0-.7.13-1.38.38-2.02V6.84H1.03A11.98 11.98 0 0 0 0 12c0 1.94.46 3.77 1.03 5.16l4-3.14Z"
      />
      <path
        fill="#EA4335"
        d="M12 4.85c1.8 0 3.41.62 4.68 1.84l3.51-3.51C18.07 1.19 15.3 0 12 0 7.21 0 3.04 2.86 1.03 6.84l4 3.14c.98-2.94 3.73-5.13 6.97-5.13Z"
      />
    </svg>
  );
}

function resolveErrorMessage(
  errorCode: string | null,
  allowedDomain?: string
): string | null {
  if (!errorCode) return null;

  switch (errorCode) {
    case "oauth_denied":
      return "Autorização cancelada. Você recusou o acesso com sua conta Google.";
    case "domain_not_allowed":
      return allowedDomain
        ? `Acesso restrito ao domínio corporativo @${allowedDomain}. Entre usando sua conta autorizada.`
        : "Acesso restrito ao domínio corporativo autorizado. Entre usando sua conta corporativa.";
    case "invalid_state":
      return "Sessão de autenticação expirada ou inválida. Tente entrar novamente.";
    case "google_not_configured":
      return "O login com Google OAuth 2.0 ainda não está configurado no servidor.";
    case "missing_token":
      return "Não foi possível receber o token de autenticação. Tente fazer login novamente.";
    case "invalid_token":
    case "token_expired":
      return "Sua sessão expirou ou é inválida. Faça login novamente para continuar.";
    default:
      return "Não foi possível concluir a autenticação com o Google. Tente novamente.";
  }
}

function LoginPageContent() {
  const { theme, toggleTheme } = useTheme();
  const searchParams = useSearchParams();

  const errorCode = searchParams.get("error");
  const nextPath = searchParams.get("next") || "/";

  const [config, setConfig] = useState<GoogleAuthConfigResponse | null>(null);
  const [loadingConfig, setLoadingConfig] = useState(true);
  const [configError, setConfigError] = useState<string | null>(null);
  const [redirecting, setRedirecting] = useState(false);
  const [copiedCallback, setCopiedCallback] = useState(false);

  useEffect(() => {
    let active = true;
    void (async () => {
      try {
        const res = await getGoogleAuthConfig();
        if (!active) return;
        setConfig(res);
      } catch (err) {
        if (!active) return;
        setConfigError(
          err instanceof Error
            ? err.message
            : "Não foi possível consultar a configuração de login."
        );
      } finally {
        if (active) setLoadingConfig(false);
      }
    })();
    return () => {
      active = false;
    };
  }, []);

  const alertMessage = useMemo(
    () => resolveErrorMessage(errorCode, config?.allowed_domain),
    [errorCode, config?.allowed_domain]
  );

  const callbackUrl =
    config?.callback_url || `${API_BASE_URL}/api/auth/google/callback`;

  const handleGoogleLogin = () => {
    setRedirecting(true);
    window.location.href = getGoogleLoginUrl(nextPath);
  };

  const handleCopyCallback = async () => {
    try {
      await navigator.clipboard.writeText(callbackUrl);
      setCopiedCallback(true);
      window.setTimeout(() => setCopiedCallback(false), 2200);
    } catch {
      // ignore clipboard errors
    }
  };

  return (
    <div className="relative h-full w-full overflow-y-auto bg-[var(--bg-app)] text-[var(--text-primary)] flex flex-col">
      {/* Alternância de tema no canto superior direito */}
      <div className="fixed top-4 right-4 z-20">
        <button
          type="button"
          onClick={toggleTheme}
          className="w-9 h-9 rounded-full border border-[var(--border-subtle)] bg-[var(--bg-elevated)] hover:bg-[var(--bg-hover)] shadow-sm flex items-center justify-center transition-colors"
          title={theme === "dark" ? "Tema claro" : "Tema escuro"}
          aria-label={theme === "dark" ? "Tema claro" : "Tema escuro"}
        >
          {theme === "dark" ? (
            <Sun className="w-4 h-4 text-[var(--warning)]" />
          ) : (
            <Moon className="w-4 h-4 text-[var(--text-secondary)]" />
          )}
        </button>
      </div>

      {/* Conteúdo centralizado */}
      <div className="flex-1 flex items-center justify-center px-4 py-12">
        <div className="w-full max-w-[440px] space-y-5">
          {/* Card Principal */}
          <div className="rounded-3xl border border-[var(--border-subtle)] bg-[var(--bg-elevated)] shadow-xl p-7 sm:p-9 space-y-6">
            {/* Identidade Unooria GPT */}
            <div className="flex flex-col items-center text-center space-y-4">
              <div className="w-16 h-16 rounded-2xl bg-[var(--bg-surface)] border border-[var(--border-subtle)] flex items-center justify-center shadow-xs">
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img
                  src={withBasePath("/brand/mascote-256.png")}
                  alt="Mascote Unooria"
                  className="w-11 h-11 object-contain select-none"
                />
              </div>

              <div className="flex items-center justify-center gap-2">
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img
                  src={
                    theme === "dark"
                      ? withBasePath("/brand/logo-unooria-dark.png")
                      : withBasePath("/brand/logo-unooria.png")
                  }
                  alt="Unooria"
                  className="h-5 w-auto select-none"
                />
                <span className="font-[family-name:var(--font-display)] text-sm font-bold tracking-tight px-2 py-0.5 rounded-full bg-[var(--accent-soft)] text-[var(--accent)]">
                  GPT
                </span>
              </div>

              <div className="space-y-1.5">
                <h1 className="font-[family-name:var(--font-display)] text-xl sm:text-2xl font-semibold tracking-tight text-[var(--text-primary)]">
                  Entrar na plataforma
                </h1>
                <p className="text-xs sm:text-sm text-[var(--text-secondary)] leading-relaxed">
                  Acesse seu workspace com documentos, projetos, artefatos,
                  Design Studio, Skills e servidores MCP.
                </p>
              </div>
            </div>

            {/* Alertas de erro OAuth / Backend */}
            {alertMessage && (
              <div
                role="alert"
                className="rounded-2xl border border-[var(--danger)]/25 bg-[var(--danger-soft)] px-4 py-3 text-xs text-[var(--danger)] flex items-start gap-2.5"
              >
                <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
                <span className="leading-relaxed font-medium">
                  {alertMessage}
                </span>
              </div>
            )}

            {configError && (
              <div
                role="alert"
                className="rounded-2xl border border-[var(--warning)]/25 bg-[var(--warning-soft)] px-4 py-3 text-xs text-[var(--warning)] flex items-start gap-2.5"
              >
                <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
                <span className="leading-relaxed font-medium">
                  {configError}
                </span>
              </div>
            )}

            {/* Botão oficial Entrar com Google */}
            <div className="space-y-3">
              <button
                type="button"
                onClick={handleGoogleLogin}
                disabled={redirecting}
                className="w-full h-12 rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] hover:bg-[var(--bg-hover)] hover:border-[var(--accent)]/50 active:scale-[0.99] transition-all flex items-center justify-center gap-3 px-4 text-sm font-semibold text-[var(--text-primary)] shadow-xs disabled:opacity-60 disabled:cursor-not-allowed cursor-pointer"
              >
                {redirecting ? (
                  <Loader2 className="w-5 h-5 animate-spin text-[var(--accent)]" />
                ) : (
                  <GoogleColorIcon />
                )}
                <span>
                  {redirecting
                    ? "Redirecionando para o Google..."
                    : "Entrar com Google"}
                </span>
              </button>

              {config?.allowed_domain && (
                <div className="flex items-center justify-center gap-1.5 text-[11px] text-[var(--text-secondary)]">
                  <ShieldCheck className="w-3.5 h-3.5 text-[var(--accent)] shrink-0" />
                  <span>
                    Domínio corporativo permitido:{" "}
                    <strong className="font-semibold text-[var(--text-primary)]">
                      @{config.allowed_domain}
                    </strong>
                  </span>
                </div>
              )}
            </div>

            {/* Card informativo discreto quando Google OAuth não está configurado */}
            {!loadingConfig && config && config.google_configured === false && (
              <div className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)]/80 p-4 space-y-3 text-xs">
                <div className="flex items-start gap-2 text-[var(--text-primary)]">
                  <Info className="w-4 h-4 text-[var(--accent)] shrink-0 mt-0.5" />
                  <div className="space-y-1">
                    <p className="font-semibold">
                      Google OAuth 2.0 ainda não configurado
                    </p>
                    <p className="text-[var(--text-secondary)] leading-relaxed">
                      Preencha{" "}
                      <code className="px-1 py-0.5 rounded bg-[var(--bg-code-inline)] font-mono text-[11px]">
                        GOOGLE_CLIENT_ID
                      </code>{" "}
                      e{" "}
                      <code className="px-1 py-0.5 rounded bg-[var(--bg-code-inline)] font-mono text-[11px]">
                        GOOGLE_CLIENT_SECRET
                      </code>{" "}
                      no arquivo{" "}
                      <code className="px-1 py-0.5 rounded bg-[var(--bg-code-inline)] font-mono text-[11px]">
                        backend/.env
                      </code>{" "}
                      e cadastre a URL de redirecionamento abaixo no Google
                      Cloud Console:
                    </p>
                  </div>
                </div>

                <div className="flex items-center gap-2 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-elevated)] px-3 py-2">
                  <code className="flex-1 min-w-0 truncate font-mono text-[11px] text-[var(--text-primary)]">
                    {callbackUrl}
                  </code>
                  <button
                    type="button"
                    onClick={handleCopyCallback}
                    className="inline-flex items-center gap-1 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] hover:bg-[var(--bg-hover)] px-2.5 py-1 text-[11px] font-medium text-[var(--text-primary)] transition-colors shrink-0 cursor-pointer"
                  >
                    {copiedCallback ? (
                      <>
                        <Check className="w-3 h-3 text-[var(--success)]" />
                        <span>Copiado!</span>
                      </>
                    ) : (
                      <>
                        <Copy className="w-3 h-3" />
                        <span>Copiar URL de Callback</span>
                      </>
                    )}
                  </button>
                </div>
              </div>
            )}
          </div>

          <p className="text-center text-[11px] text-[var(--text-secondary)]">
            Autenticação segura via Google OAuth 2.0 e token JWT
          </p>
        </div>
      </div>
    </div>
  );
}

export default function LoginPage() {
  return (
    <Suspense
      fallback={
        <div className="h-full w-full flex items-center justify-center bg-[var(--bg-app)] text-[var(--text-secondary)]">
          <Loader2 className="w-6 h-6 animate-spin text-[var(--accent)]" />
        </div>
      }
    >
      <LoginPageContent />
    </Suspense>
  );
}
