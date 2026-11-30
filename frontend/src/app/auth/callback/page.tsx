"use client";

import { withBasePath } from "@/lib/basePath";

import React, { useEffect, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { AlertCircle, ArrowLeft, Loader2 } from "lucide-react";
import { useTheme } from "@/components/ThemeProvider";
import { getCurrentMe } from "@/lib/api";
import { clearStoredJwt, setStoredJwt } from "@/lib/auth";

export default function AuthCallbackPage() {
  const router = useRouter();
  const { theme } = useTheme();
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  useEffect(() => {
    let active = true;

    const processCallback = async () => {
      const hashRaw = window.location.hash.replace(/^#/, "");
      const hashParams = new URLSearchParams(hashRaw);
      const queryParams = new URLSearchParams(window.location.search);

      const token =
        hashParams.get("token")?.trim() ||
        queryParams.get("token")?.trim() ||
        "";

      if (!token) {
        router.replace("/login?error=missing_token");
        return;
      }

      setStoredJwt(token);

      try {
        await getCurrentMe();
        if (!active) return;
        router.replace("/");
      } catch (err) {
        if (!active) return;
        clearStoredJwt();
        setErrorMessage(
          err instanceof Error
            ? err.message
            : "Não foi possível validar sua sessão com o servidor."
        );
      }
    };

    void processCallback();

    return () => {
      active = false;
    };
  }, [router]);

  return (
    <div className="h-full w-full overflow-y-auto bg-[var(--bg-app)] text-[var(--text-primary)] flex items-center justify-center px-4">
      <div className="w-full max-w-[420px] rounded-3xl border border-[var(--border-subtle)] bg-[var(--bg-elevated)] shadow-xl p-8 text-center space-y-5">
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

        {errorMessage ? (
          <div className="space-y-4">
            <div className="rounded-2xl border border-[var(--danger)]/25 bg-[var(--danger-soft)] px-4 py-3 text-xs text-[var(--danger)] flex items-start gap-2.5 text-left">
              <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
              <div className="space-y-1">
                <p className="font-semibold">Falha ao concluir o login</p>
                <p className="leading-relaxed">{errorMessage}</p>
              </div>
            </div>

            <Link
              href="/login"
              className="inline-flex items-center justify-center gap-2 w-full h-11 rounded-2xl bg-[var(--accent)] hover:bg-[var(--accent-hover)] text-white dark:text-[var(--brand-navy)] text-sm font-semibold transition-colors"
            >
              <ArrowLeft className="w-4 h-4" />
              <span>Voltar para o login</span>
            </Link>
          </div>
        ) : (
          <div className="flex flex-col items-center space-y-3 py-2">
            <Loader2 className="w-7 h-7 animate-spin text-[var(--accent)]" />
            <div className="space-y-1">
              <p className="font-[family-name:var(--font-display)] text-base font-semibold text-[var(--text-primary)]">
                Validando sua sessão...
              </p>
              <p className="text-xs text-[var(--text-secondary)]">
                Aguarde enquanto confirmamos sua conta Unooria.
              </p>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
