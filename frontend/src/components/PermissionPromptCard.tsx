"use client";

import React, { useState } from "react";
import {
  Check,
  ChevronDown,
  ChevronRight,
  FileCode2,
  Loader2,
  Lock,
  ShieldAlert,
  ShieldCheck,
  ShieldOff,
  ShieldX,
  Terminal,
  Zap,
} from "lucide-react";
import type { PermissionDecision, PermissionRequestItem } from "@/lib/types";
import { AskUserQuestionCard } from "@/components/AskUserQuestionCard";

interface PermissionPromptCardProps {
  request: PermissionRequestItem;
  onResolve: (
    requestId: string,
    decision: PermissionDecision,
    message?: string,
    answers?: Record<string, string>
  ) => Promise<void>;
}

const RESOLVED_DECISION_LABELS: Record<string, string> = {
  allow_once: "Permitido uma vez",
  allow_session: "Permitido na conversa",
  allow_all_edits: "Edições aceitas na conversa",
  bypass_all: "Acesso total ativado",
  deny: "Negado pelo usuário",
};

function getResolvedBadgeLabel(
  status: "allowed" | "denied",
  resolvedDecision?: string
): string {
  if (resolvedDecision && RESOLVED_DECISION_LABELS[resolvedDecision]) {
    return RESOLVED_DECISION_LABELS[resolvedDecision];
  }
  return status === "denied" ? "Negado pelo usuário" : "Permitido";
}

function getStringField(
  obj: Record<string, unknown>,
  keys: string[]
): string | null {
  for (const key of keys) {
    const val = obj[key];
    if (typeof val === "string" && val.length > 0) {
      return val;
    }
  }
  return null;
}

export function PermissionPromptCard(props: PermissionPromptCardProps) {
  // Pergunta do Claude (AskUserQuestion): formulário com opções, não um pedido de permissão.
  if (props.request.tool_name === "AskUserQuestion") {
    return <AskUserQuestionCard {...props} />;
  }
  return <ToolPermissionCard {...props} />;
}

function ToolPermissionCard({
  request,
  onResolve,
}: PermissionPromptCardProps) {
  const [submittingDecision, setSubmittingDecision] =
    useState<PermissionDecision | null>(null);
  const [denyReason, setDenyReason] = useState("");
  const [previewExpanded, setPreviewExpanded] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const status = request.status ?? "pending";
  const toolInput = request.tool_input ?? {};
  const toolLower = request.tool_name.toLowerCase();

  const isWriteOrEdit =
    toolLower === "write" ||
    toolLower === "edit" ||
    toolLower === "multiedit" ||
    toolLower === "notebookedit";
  const isShell = toolLower === "bash" || toolLower === "powershell";

  const filePath = getStringField(toolInput, [
    "file_path",
    "path",
    "notebook_path",
  ]);
  const writeContent = getStringField(toolInput, [
    "content",
    "new_string",
    "new_source",
  ]);
  const oldString = getStringField(toolInput, ["old_string"]);
  const shellCommand = getStringField(toolInput, ["command", "cmd"]);
  const shellDescription = getStringField(toolInput, ["description"]);

  const isClaudeProtectedPath = Boolean(
    request.blocked_path &&
      request.blocked_path.replace(/\\/g, "/").includes(".claude")
  );

  const isSubmitting = submittingDecision !== null;

  const handleDecision = async (decision: PermissionDecision) => {
    if (isSubmitting) return;
    setErrorMsg(null);
    setSubmittingDecision(decision);
    try {
      const msg =
        decision === "deny" && denyReason.trim()
          ? denyReason.trim()
          : undefined;
      await onResolve(request.id, decision, msg);
    } catch (err) {
      setErrorMsg(
        err instanceof Error
          ? err.message
          : "Falha ao enviar decisão de permissão."
      );
    } finally {
      setSubmittingDecision(null);
    }
  };

  if (status === "allowed" || status === "denied") {
    const isAllowed = status === "allowed";
    const badgeLabel = getResolvedBadgeLabel(status, request.resolvedDecision);
    const contextHint = filePath || shellCommand;

    return (
      <div className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3.5 py-2.5 flex items-center justify-between gap-3">
        <div className="flex items-center gap-2.5 min-w-0">
          <div
            className={`w-7 h-7 rounded-xl flex items-center justify-center shrink-0 ${
              isAllowed
                ? "bg-[var(--success-soft)] text-[var(--success)]"
                : "bg-[var(--danger-soft)] text-[var(--danger)]"
            }`}
          >
            {isAllowed ? (
              <ShieldCheck className="w-4 h-4" />
            ) : (
              <ShieldX className="w-4 h-4" />
            )}
          </div>
          <div className="min-w-0 flex items-center gap-2 flex-wrap">
            <span className="text-xs font-medium text-[var(--text-primary)] truncate">
              {request.title || `Permissão para ${request.tool_name}`}
            </span>
            <span className="font-mono text-[10px] px-2 py-0.5 rounded-full bg-[var(--bg-elevated)] border border-[var(--border-subtle)] text-[var(--text-secondary)]">
              {request.tool_name}
            </span>
            {contextHint && (
              <span className="font-mono text-[11px] text-[var(--text-secondary)] truncate max-w-[260px]">
                {contextHint}
              </span>
            )}
          </div>
        </div>

        <span
          className={`inline-flex items-center gap-1 rounded-full px-2.5 py-1 text-[11px] font-semibold shrink-0 ${
            isAllowed
              ? "bg-[var(--success-soft)] text-[var(--success)]"
              : "bg-[var(--danger-soft)] text-[var(--danger)]"
          }`}
        >
          {isAllowed ? (
            <Check className="w-3 h-3" />
          ) : (
            <ShieldOff className="w-3 h-3" />
          )}
          <span>{badgeLabel}</span>
        </span>
      </div>
    );
  }

  const previewLineCount = writeContent ? writeContent.split("\n").length : 0;

  return (
    <div className="rounded-2xl border border-[var(--warning)]/45 bg-[var(--bg-surface)] shadow-sm overflow-hidden">
      {/* Cabeçalho */}
      <div className="px-4 py-3 border-b border-[var(--border-subtle)] bg-[var(--bg-elevated)]/70 flex items-start justify-between gap-3">
        <div className="flex items-start gap-2.5 min-w-0">
          <div className="w-8 h-8 rounded-xl bg-[var(--warning-soft)] text-[var(--warning)] flex items-center justify-center shrink-0 mt-0.5">
            <ShieldAlert className="w-4.5 h-4.5" />
          </div>
          <div className="min-w-0">
            <div className="flex items-center gap-2 flex-wrap">
              <h4 className="text-sm font-semibold text-[var(--text-primary)]">
                {request.title ||
                  `Claude solicita permissão para usar ${request.tool_name}`}
              </h4>
              <span className="font-mono text-[11px] font-semibold px-2 py-0.5 rounded-full bg-[var(--accent-soft)] text-[var(--accent)]">
                {request.display_name || request.tool_name}
              </span>
            </div>
            {request.description && (
              <p className="mt-1 text-xs text-[var(--text-secondary)] leading-relaxed">
                {request.description}
              </p>
            )}
          </div>
        </div>
      </div>

      <div className="p-4 space-y-3">
        {/* Chips de caminho protegido / motivo */}
        {(request.blocked_path || request.decision_reason) && (
          <div className="flex flex-wrap gap-2">
            {request.blocked_path && (
              <div className="inline-flex items-center gap-1.5 rounded-xl bg-[var(--warning-soft)] border border-[var(--warning)]/30 px-2.5 py-1 text-[11px] font-medium text-[var(--warning)]">
                <Lock className="w-3.5 h-3.5 shrink-0" />
                <span className="font-mono break-all">
                  Caminho protegido: {request.blocked_path}
                </span>
              </div>
            )}
            {request.decision_reason && (
              <div className="inline-flex items-center gap-1.5 rounded-xl bg-[var(--bg-elevated)] border border-[var(--border-subtle)] px-2.5 py-1 text-[11px] text-[var(--text-secondary)]">
                <span>{request.decision_reason}</span>
              </div>
            )}
          </div>
        )}

        {/* Prévia inteligente do tool_input */}
        {isWriteOrEdit ? (
          <div className="space-y-2">
            {filePath && (
              <div className="flex items-center gap-2 rounded-xl bg-[var(--bg-elevated)] border border-[var(--border-subtle)] px-3 py-2 text-xs">
                <FileCode2 className="w-4 h-4 text-[var(--accent)] shrink-0" />
                <span className="text-[var(--text-secondary)] shrink-0">
                  Arquivo:
                </span>
                <span className="font-mono font-medium text-[var(--text-primary)] break-all">
                  {filePath}
                </span>
              </div>
            )}

            {(writeContent || oldString) && (
              <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-code-block)] overflow-hidden">
                <button
                  type="button"
                  onClick={() => setPreviewExpanded((prev) => !prev)}
                  className="w-full flex items-center justify-between px-3 py-2 text-xs font-medium text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] transition-colors"
                >
                  <span>
                    {previewExpanded
                      ? "Ocultar prévia do conteúdo"
                      : `Mostrar prévia do conteúdo (${previewLineCount} ${
                          previewLineCount === 1 ? "linha" : "linhas"
                        })`}
                  </span>
                  {previewExpanded ? (
                    <ChevronDown className="w-3.5 h-3.5" />
                  ) : (
                    <ChevronRight className="w-3.5 h-3.5" />
                  )}
                </button>

                {previewExpanded && (
                  <div className="border-t border-[var(--border-subtle)] p-3 space-y-2.5 max-h-64 overflow-y-auto">
                    {oldString && (
                      <div>
                        <div className="text-[10px] font-semibold uppercase tracking-wider text-[var(--danger)] mb-1">
                          Trecho substituído
                        </div>
                        <pre className="font-mono text-[11px] text-[var(--text-secondary)] whitespace-pre-wrap break-words bg-[var(--danger-soft)]/40 rounded-lg p-2">
                          {oldString}
                        </pre>
                      </div>
                    )}
                    {writeContent && (
                      <div>
                        {oldString && (
                          <div className="text-[10px] font-semibold uppercase tracking-wider text-[var(--success)] mb-1">
                            Novo conteúdo
                          </div>
                        )}
                        <pre className="font-mono text-[11px] text-[var(--text-primary)] whitespace-pre-wrap break-words">
                          {writeContent}
                        </pre>
                      </div>
                    )}
                  </div>
                )}
              </div>
            )}
          </div>
        ) : isShell && shellCommand ? (
          <div className="space-y-1.5">
            {shellDescription && (
              <div className="text-xs text-[var(--text-secondary)]">
                {shellDescription}
              </div>
            )}
            <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-code-block)] p-3">
              <div className="flex items-center gap-1.5 text-[10px] font-semibold uppercase tracking-wider text-[var(--text-secondary)] mb-1.5">
                <Terminal className="w-3 h-3 text-[var(--accent)]" />
                <span>Comando {request.tool_name}</span>
              </div>
              <pre className="font-mono text-xs text-[var(--text-primary)] whitespace-pre-wrap break-words overflow-x-auto">
                {shellCommand}
              </pre>
            </div>
          </div>
        ) : (
          <pre className="font-mono text-[11px] bg-[var(--bg-code-block)] border border-[var(--border-subtle)] rounded-xl p-3 overflow-x-auto max-h-56 text-[var(--text-primary)]">
            {JSON.stringify(toolInput, null, 2)}
          </pre>
        )}

        {errorMsg && (
          <div className="rounded-xl bg-[var(--danger-soft)] text-[var(--danger)] px-3 py-2 text-xs">
            {errorMsg}
          </div>
        )}

        {/* Ações diretas */}
        <div className="flex flex-wrap items-center gap-2 pt-1">
          <button
            type="button"
            disabled={isSubmitting}
            onClick={() => handleDecision("allow_once")}
            className="inline-flex items-center gap-1.5 rounded-full bg-[var(--accent)] hover:bg-[var(--accent-hover)] text-white dark:text-[var(--brand-navy)] px-3.5 py-1.5 text-xs font-semibold transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
          >
            {submittingDecision === "allow_once" ? (
              <Loader2 className="w-3.5 h-3.5 animate-spin" />
            ) : (
              <Check className="w-3.5 h-3.5" />
            )}
            <span>Permitir uma vez</span>
          </button>

          <button
            type="button"
            disabled={isSubmitting}
            onClick={() => handleDecision("allow_session")}
            className="inline-flex items-center gap-1.5 rounded-full bg-[var(--bg-elevated)] hover:bg-[var(--bg-hover)] border border-[var(--border-subtle)] px-3.5 py-1.5 text-xs font-medium text-[var(--text-primary)] transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
          >
            {submittingDecision === "allow_session" && (
              <Loader2 className="w-3.5 h-3.5 animate-spin" />
            )}
            <span>Permitir sempre nesta conversa</span>
          </button>

          {isWriteOrEdit && !isClaudeProtectedPath && (
            <button
              type="button"
              disabled={isSubmitting}
              onClick={() => handleDecision("allow_all_edits")}
              className="inline-flex items-center gap-1.5 rounded-full bg-[var(--accent-soft)] hover:opacity-85 border border-[var(--accent)]/30 px-3.5 py-1.5 text-xs font-medium text-[var(--accent)] transition-opacity disabled:opacity-50 disabled:cursor-not-allowed"
            >
              {submittingDecision === "allow_all_edits" && (
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
              )}
              <span>Aceitar edições na conversa</span>
            </button>
          )}

          <button
            type="button"
            disabled={isSubmitting}
            onClick={() => handleDecision("bypass_all")}
            className="inline-flex items-center gap-1.5 rounded-full bg-[var(--warning-soft)]/70 hover:bg-[var(--warning-soft)] border border-[var(--warning)]/35 px-3.5 py-1.5 text-xs font-medium text-[var(--warning)] transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
          >
            {submittingDecision === "bypass_all" ? (
              <Loader2 className="w-3.5 h-3.5 animate-spin" />
            ) : (
              <Zap className="w-3.5 h-3.5" />
            )}
            <span>Liberar tudo (Acesso Total)</span>
          </button>
        </div>

        {/* Linha de negação com motivo opcional */}
        <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2 pt-1 border-t border-[var(--border-subtle)]/70">
          <input
            type="text"
            value={denyReason}
            disabled={isSubmitting}
            onChange={(e) => setDenyReason(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !isSubmitting) {
                e.preventDefault();
                void handleDecision("deny");
              }
            }}
            placeholder="Motivo / instrução alternativa para o Claude (opcional)"
            className="flex-1 min-w-0 rounded-full bg-[var(--bg-elevated)] border border-[var(--border-subtle)] px-3.5 py-1.5 text-xs text-[var(--text-primary)] placeholder:text-[var(--text-secondary)]/70 focus:outline-none focus:border-[var(--danger)]/60 disabled:opacity-50"
          />
          <button
            type="button"
            disabled={isSubmitting}
            onClick={() => handleDecision("deny")}
            className="inline-flex items-center justify-center gap-1.5 rounded-full bg-[var(--danger-soft)] hover:bg-[var(--danger)]/20 border border-[var(--danger)]/30 px-3.5 py-1.5 text-xs font-semibold text-[var(--danger)] transition-colors shrink-0 disabled:opacity-50 disabled:cursor-not-allowed"
          >
            {submittingDecision === "deny" ? (
              <Loader2 className="w-3.5 h-3.5 animate-spin" />
            ) : (
              <ShieldX className="w-3.5 h-3.5" />
            )}
            <span>Negar</span>
          </button>
        </div>
      </div>
    </div>
  );
}
