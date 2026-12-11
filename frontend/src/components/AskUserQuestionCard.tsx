"use client";

import React, { useMemo, useState } from "react";
import {
  Check,
  CircleHelp,
  Loader2,
  MessageCircleQuestion,
  PenLine,
  SkipForward,
} from "lucide-react";
import type {
  AskUserQuestionItem,
  PermissionDecision,
  PermissionRequestItem,
} from "@/lib/types";

interface AskUserQuestionCardProps {
  request: PermissionRequestItem;
  onResolve: (
    requestId: string,
    decision: PermissionDecision,
    message?: string,
    answers?: Record<string, string>
  ) => Promise<void>;
}

/** Lê as perguntas do tool_input do AskUserQuestion, ignorando entradas malformadas. */
export function parseAskUserQuestions(
  toolInput: Record<string, unknown> | undefined
): AskUserQuestionItem[] {
  const raw = toolInput?.questions;
  if (!Array.isArray(raw)) return [];
  const result: AskUserQuestionItem[] = [];
  for (const item of raw) {
    if (!item || typeof item !== "object") continue;
    const q = item as Record<string, unknown>;
    if (typeof q.question !== "string" || !q.question.trim()) continue;
    const options = Array.isArray(q.options)
      ? q.options
          .map((opt) => {
            if (typeof opt === "string") return { label: opt };
            if (opt && typeof opt === "object") {
              const o = opt as Record<string, unknown>;
              if (typeof o.label === "string" && o.label.trim()) {
                return {
                  label: o.label,
                  description:
                    typeof o.description === "string" ? o.description : undefined,
                };
              }
            }
            return null;
          })
          .filter((o): o is { label: string; description?: string } => o !== null)
      : [];
    result.push({
      question: q.question,
      header: typeof q.header === "string" ? q.header : undefined,
      multiSelect: Boolean(q.multiSelect),
      options,
    });
  }
  return result;
}

interface QuestionState {
  selected: string[];
  otherActive: boolean;
  otherText: string;
}

const EMPTY_STATE: QuestionState = {
  selected: [],
  otherActive: false,
  otherText: "",
};

function buildAnswer(state: QuestionState): string {
  const parts = [...state.selected];
  const other = state.otherText.trim();
  if (state.otherActive && other) parts.push(other);
  return parts.join(", ");
}

export function AskUserQuestionCard({
  request,
  onResolve,
}: AskUserQuestionCardProps) {
  const questions = useMemo(
    () => parseAskUserQuestions(request.tool_input),
    [request.tool_input]
  );
  const [states, setStates] = useState<Record<number, QuestionState>>({});
  const [submitting, setSubmitting] = useState<"answer" | "deny" | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const status = request.status ?? "pending";
  const getState = (idx: number) => states[idx] ?? EMPTY_STATE;
  const updateState = (idx: number, patch: Partial<QuestionState>) =>
    setStates((prev) => ({ ...prev, [idx]: { ...(prev[idx] ?? EMPTY_STATE), ...patch } }));

  const answers = useMemo(() => {
    const out: Record<string, string> = {};
    questions.forEach((q, idx) => {
      const ans = buildAnswer(states[idx] ?? EMPTY_STATE);
      if (ans) out[q.question] = ans;
    });
    return out;
  }, [questions, states]);

  const allAnswered =
    questions.length > 0 && questions.every((q) => Boolean(answers[q.question]));

  const submit = async (decision: "answer" | "deny") => {
    if (submitting) return;
    setErrorMsg(null);
    setSubmitting(decision);
    try {
      await onResolve(
        request.id,
        decision,
        undefined,
        decision === "answer" ? answers : undefined
      );
    } catch (err) {
      setErrorMsg(
        err instanceof Error ? err.message : "Falha ao enviar a resposta."
      );
    } finally {
      setSubmitting(null);
    }
  };

  const toggleOption = (idx: number, label: string, multi: boolean) => {
    const st = getState(idx);
    if (multi) {
      const selected = st.selected.includes(label)
        ? st.selected.filter((l) => l !== label)
        : [...st.selected, label];
      updateState(idx, { selected });
    } else {
      updateState(idx, { selected: [label], otherActive: false });
    }
  };

  const toggleOther = (idx: number, multi: boolean) => {
    const st = getState(idx);
    if (multi) {
      updateState(idx, { otherActive: !st.otherActive });
    } else {
      updateState(idx, { selected: [], otherActive: true });
    }
  };

  // --- Estado resolvido: resumo compacto das respostas ---
  if (status === "allowed" || status === "denied") {
    const answered = status === "allowed";
    const finalAnswers = request.answers ?? {};
    return (
      <div className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3.5 py-2.5 space-y-1.5">
        <div className="flex items-center gap-2">
          <div
            className={`w-6 h-6 rounded-lg flex items-center justify-center shrink-0 ${
              answered
                ? "bg-[var(--accent-soft)] text-[var(--accent)]"
                : "bg-[var(--bg-elevated)] text-[var(--text-secondary)]"
            }`}
          >
            {answered ? (
              <Check className="w-3.5 h-3.5" />
            ) : (
              <SkipForward className="w-3.5 h-3.5" />
            )}
          </div>
          <span className="text-xs font-medium text-[var(--text-primary)]">
            {answered ? "Você respondeu" : "Pergunta não respondida"}
          </span>
        </div>
        {questions.map((q) => (
          <div key={q.question} className="pl-8 text-xs leading-relaxed">
            <span className="text-[var(--text-secondary)]">{q.question}</span>
            {finalAnswers[q.question] && (
              <span className="ml-1.5 font-medium text-[var(--text-primary)]">
                → {finalAnswers[q.question]}
              </span>
            )}
          </div>
        ))}
      </div>
    );
  }

  // --- Estado pendente: formulário com opções e campo livre ---
  return (
    <div
      role="group"
      aria-label="Pergunta do Claude"
      className="rounded-2xl border border-[var(--accent)]/40 bg-[var(--bg-surface)] shadow-sm overflow-hidden"
    >
      <div className="px-4 py-3 border-b border-[var(--border-subtle)] bg-[var(--bg-elevated)]/70 flex items-center gap-2.5">
        <div className="w-8 h-8 rounded-xl bg-[var(--accent-soft)] text-[var(--accent)] flex items-center justify-center shrink-0">
          <MessageCircleQuestion className="w-4.5 h-4.5" />
        </div>
        <div className="min-w-0">
          <h4 className="text-sm font-semibold text-[var(--text-primary)]">
            {questions.length > 1
              ? "Claude tem algumas perguntas"
              : "Claude tem uma pergunta"}
          </h4>
          <p className="text-xs text-[var(--text-secondary)]">
            Escolha uma opção ou escreva a sua resposta.
          </p>
        </div>
      </div>

      <div className="p-4 space-y-5">
        {questions.length === 0 && (
          <p className="text-xs text-[var(--text-secondary)]">
            Não foi possível ler as perguntas enviadas pelo Claude.
          </p>
        )}

        {questions.map((q, idx) => {
          const st = getState(idx);
          const multi = Boolean(q.multiSelect);
          return (
            <fieldset key={`${idx}-${q.question}`} className="space-y-2.5">
              <legend className="w-full">
                {q.header && (
                  <span className="inline-block mb-1.5 text-[10px] font-semibold uppercase tracking-wider px-2 py-0.5 rounded-full bg-[var(--accent-soft)] text-[var(--accent)]">
                    {q.header}
                  </span>
                )}
                <span className="block text-sm font-medium text-[var(--text-primary)] leading-snug">
                  {q.question}
                </span>
                {multi && (
                  <span className="block mt-0.5 text-[11px] text-[var(--text-secondary)]">
                    Você pode marcar mais de uma opção.
                  </span>
                )}
              </legend>

              <div className="grid gap-2 sm:grid-cols-2">
                {q.options.map((opt) => {
                  const active = st.selected.includes(opt.label);
                  return (
                    <button
                      key={opt.label}
                      type="button"
                      role={multi ? "checkbox" : "radio"}
                      aria-checked={active}
                      disabled={submitting !== null}
                      onClick={() => toggleOption(idx, opt.label, multi)}
                      className={`text-left rounded-xl border px-3 py-2.5 transition-colors disabled:opacity-50 ${
                        active
                          ? "border-[var(--accent)] bg-[var(--accent-soft)]"
                          : "border-[var(--border-subtle)] bg-[var(--bg-elevated)] hover:bg-[var(--bg-hover)]"
                      }`}
                    >
                      <span className="flex items-start gap-2">
                        <span
                          className={`mt-0.5 w-4 h-4 shrink-0 flex items-center justify-center border ${
                            multi ? "rounded-md" : "rounded-full"
                          } ${
                            active
                              ? "border-[var(--accent)] bg-[var(--accent)] text-white dark:text-[var(--brand-navy)]"
                              : "border-[var(--border-subtle)]"
                          }`}
                        >
                          {active && <Check className="w-3 h-3" />}
                        </span>
                        <span className="min-w-0">
                          <span className="block text-xs font-semibold text-[var(--text-primary)]">
                            {opt.label}
                          </span>
                          {opt.description && (
                            <span className="block mt-0.5 text-[11px] text-[var(--text-secondary)] leading-relaxed">
                              {opt.description}
                            </span>
                          )}
                        </span>
                      </span>
                    </button>
                  );
                })}

                <button
                  type="button"
                  role={multi ? "checkbox" : "radio"}
                  aria-checked={st.otherActive}
                  disabled={submitting !== null}
                  onClick={() => toggleOther(idx, multi)}
                  className={`text-left rounded-xl border border-dashed px-3 py-2.5 transition-colors disabled:opacity-50 ${
                    st.otherActive
                      ? "border-[var(--accent)] bg-[var(--accent-soft)]"
                      : "border-[var(--border-subtle)] hover:bg-[var(--bg-hover)]"
                  }`}
                >
                  <span className="flex items-center gap-2 text-xs font-semibold text-[var(--text-primary)]">
                    <PenLine className="w-3.5 h-3.5 text-[var(--accent)]" />
                    Outra resposta
                  </span>
                </button>
              </div>

              {st.otherActive && (
                <textarea
                  autoFocus
                  rows={2}
                  value={st.otherText}
                  disabled={submitting !== null}
                  onChange={(e) => updateState(idx, { otherText: e.target.value })}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" && !e.shiftKey && allAnswered) {
                      e.preventDefault();
                      void submit("answer");
                    }
                  }}
                  placeholder="Escreva a sua resposta…"
                  className="w-full resize-y rounded-xl bg-[var(--bg-elevated)] border border-[var(--border-subtle)] px-3 py-2 text-xs text-[var(--text-primary)] placeholder:text-[var(--text-secondary)]/70 focus:outline-none focus:border-[var(--accent)]/60"
                />
              )}
            </fieldset>
          );
        })}

        {errorMsg && (
          <div className="rounded-xl bg-[var(--danger-soft)] text-[var(--danger)] px-3 py-2 text-xs">
            {errorMsg}
          </div>
        )}

        <div className="flex flex-wrap items-center justify-between gap-2 pt-1 border-t border-[var(--border-subtle)]/70">
          <span className="inline-flex items-center gap-1 text-[11px] text-[var(--text-secondary)] pt-2">
            <CircleHelp className="w-3.5 h-3.5" />
            {allAnswered
              ? "Tudo pronto para enviar."
              : "Responda todas as perguntas para continuar."}
          </span>
          <div className="flex items-center gap-2 pt-2">
            <button
              type="button"
              disabled={submitting !== null}
              onClick={() => void submit("deny")}
              className="inline-flex items-center gap-1.5 rounded-full bg-[var(--bg-elevated)] hover:bg-[var(--bg-hover)] border border-[var(--border-subtle)] px-3.5 py-1.5 text-xs font-medium text-[var(--text-secondary)] transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
            >
              {submitting === "deny" ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
              ) : (
                <SkipForward className="w-3.5 h-3.5" />
              )}
              <span>Pular</span>
            </button>
            <button
              type="button"
              disabled={!allAnswered || submitting !== null}
              onClick={() => void submit("answer")}
              className="inline-flex items-center gap-1.5 rounded-full bg-[var(--accent)] hover:bg-[var(--accent-hover)] text-white dark:text-[var(--brand-navy)] px-3.5 py-1.5 text-xs font-semibold transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
            >
              {submitting === "answer" ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
              ) : (
                <Check className="w-3.5 h-3.5" />
              )}
              <span>Responder</span>
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
