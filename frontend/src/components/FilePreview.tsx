"use client";

import React, { useEffect, useRef, useState } from "react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { Download, FileQuestion, Loader2 } from "lucide-react";

/**
 * Mostra um arquivo como ele é: PDF, HTML, Word (.docx), imagens, áudio, vídeo,
 * Markdown e texto. Tipos sem visualização no navegador (planilhas, apresentações,
 * binários) ficam com o botão de baixar.
 */

export type FilePreviewKind =
  | "pdf"
  | "html"
  | "docx"
  | "image"
  | "audio"
  | "video"
  | "markdown"
  | "text"
  | "unsupported";

const IMAGE_EXTS = new Set(["png", "jpg", "jpeg", "gif", "webp", "svg", "bmp", "avif", "ico"]);
const AUDIO_EXTS = new Set(["mp3", "wav", "m4a", "ogg", "flac", "aac", "webm"]);
const VIDEO_EXTS = new Set(["mp4", "mov", "m4v", "ogv"]);
const TEXT_EXTS = new Set([
  "txt", "csv", "tsv", "json", "jsonl", "yaml", "yml", "xml", "toml", "ini", "log",
  "py", "js", "jsx", "ts", "tsx", "css", "scss", "sql", "sh", "mmd", "env",
]);

export function getFileExtension(filename: string): string {
  const idx = filename.lastIndexOf(".");
  return idx >= 0 ? filename.slice(idx + 1).toLowerCase() : "";
}

export function detectPreviewKind(filename: string): FilePreviewKind {
  const ext = getFileExtension(filename);
  if (ext === "pdf") return "pdf";
  if (ext === "html" || ext === "htm") return "html";
  if (ext === "docx") return "docx";
  if (IMAGE_EXTS.has(ext)) return "image";
  if (AUDIO_EXTS.has(ext)) return "audio";
  if (VIDEO_EXTS.has(ext)) return "video";
  if (ext === "md" || ext === "markdown") return "markdown";
  if (TEXT_EXTS.has(ext)) return "text";
  return "unsupported";
}

function useFetchedText(src: string, enabled: boolean) {
  const [state, setState] = useState<{ src: string; text: string | null; error: string | null }>({
    src: "",
    text: null,
    error: null,
  });

  useEffect(() => {
    if (!enabled) return;
    let cancelled = false;
    fetch(src)
      .then(async (res) => {
        if (!res.ok) throw new Error(`Falha ao carregar o arquivo (${res.status}).`);
        const body = await res.text();
        if (!cancelled) setState({ src, text: body, error: null });
      })
      .catch((err: unknown) => {
        if (!cancelled) {
          setState({
            src,
            text: null,
            error: err instanceof Error ? err.message : "Falha ao carregar o arquivo.",
          });
        }
      });
    return () => {
      cancelled = true;
    };
  }, [src, enabled]);

  const current = state.src === src;
  return {
    text: current ? state.text : null,
    error: current ? state.error : null,
    loading: enabled && !current,
  };
}

/**
 * O Word desenha marcadores de lista com glifos das fontes Symbol/Wingdings
 * (U+F0B7, U+F0A7), que o navegador não tem: viram quadradinhos. Troca por
 * marcadores Unicode comuns no CSS que o docx-preview gerou.
 */
function fixSymbolBullets(container: HTMLElement) {
  container.querySelectorAll("style").forEach((style) => {
    const css = style.textContent ?? "";
    const fixed = css
      .replace(/|\\f0b7/gi, "•")
      .replace(/|\\f0a7/gi, "▪")
      .replace(/|\\f0d8/gi, "➢")
      .replace(/font-family:\s*["']?(Symbol|Wingdings)["']?/gi, "font-family: inherit");
    if (fixed !== css) style.textContent = fixed;
  });
}

/** Renderiza um .docx no navegador com o docx-preview (fontes, tabelas, imagens, cabeçalhos). */
function DocxView({ src }: { src: string }) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const [result, setResult] = useState<{ src: string; error: string | null } | null>(null);

  useEffect(() => {
    let cancelled = false;
    const container = containerRef.current;
    if (!container) return;
    container.innerHTML = "";

    (async () => {
      try {
        const res = await fetch(src);
        if (!res.ok) throw new Error(`Falha ao carregar o arquivo (${res.status}).`);
        const blob = await res.blob();
        const { renderAsync } = await import("docx-preview");
        if (cancelled) return;
        await renderAsync(blob, container, undefined, {
          className: "docx",
          inWrapper: true,
          breakPages: true,
          ignoreLastRenderedPageBreak: true,
          useBase64URL: true,
        });
        fixSymbolBullets(container);
        if (!cancelled) setResult({ src, error: null });
      } catch (err) {
        if (!cancelled) {
          setResult({
            src,
            error: err instanceof Error ? err.message : "Não foi possível abrir o documento Word.",
          });
        }
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [src]);

  const done = result?.src === src;
  return (
    <div className="relative flex-1 min-h-0 overflow-auto bg-[var(--bg-surface)]/60">
      {!done && (
        <div className="absolute inset-0 flex items-center justify-center gap-2 text-xs text-[var(--text-secondary)]">
          <Loader2 className="w-4 h-4 animate-spin text-[var(--accent)]" />
          <span>Abrindo documento Word...</span>
        </div>
      )}
      {done && result?.error && (
        <div className="p-6 text-center text-xs text-[var(--danger)]">{result.error}</div>
      )}
      {/* O docx-preview desenha as páginas aqui dentro (fundo branco, como no Word). */}
      <div ref={containerRef} className="docx-preview-host" />
    </div>
  );
}

interface FilePreviewProps {
  /** URL do arquivo bruto (já com o token de autenticação). */
  src: string;
  filename: string;
  /** URL para baixar (com download=1). Se ausente, usa ``src``. */
  downloadUrl?: string;
  /** Força um tipo de visualização (por padrão, pela extensão). */
  kind?: FilePreviewKind;
  /** Largura do texto/markdown: em tela cheia, mais largo. */
  wide?: boolean;
}

export function FilePreview({ src, filename, downloadUrl, kind, wide = false }: FilePreviewProps) {
  const effectiveKind = kind ?? detectPreviewKind(filename);
  const needsText = effectiveKind === "markdown" || effectiveKind === "text";
  const { text, error, loading } = useFetchedText(src, needsText);

  switch (effectiveKind) {
    case "pdf":
      return (
        <iframe key={src} src={src} title={filename} className="w-full h-full flex-1 border-0 bg-white" />
      );
    case "html":
      // Isolado: o HTML roda, mas sem acesso à sessão do app.
      return (
        <iframe
          key={src}
          src={src}
          title={filename}
          sandbox="allow-scripts allow-popups allow-forms allow-modals"
          className="w-full h-full flex-1 border-0 bg-white"
        />
      );
    case "docx":
      return <DocxView key={src} src={src} />;
    case "image":
      return (
        <div className="flex-1 overflow-auto flex items-center justify-center p-6 bg-[var(--bg-surface)]/40">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img
            src={src}
            alt={filename}
            className="max-w-full max-h-full object-contain rounded-xl border border-[var(--border-subtle)] bg-white p-2 shadow-sm"
          />
        </div>
      );
    case "audio":
      return (
        <div className="flex-1 flex items-center justify-center p-8">
          <audio controls src={src} className="w-full max-w-md" />
        </div>
      );
    case "video":
      return (
        <div className="flex-1 flex items-center justify-center p-4 bg-black/80">
          <video controls src={src} className="max-w-full max-h-full" />
        </div>
      );
    case "markdown":
    case "text":
      if (loading) {
        return (
          <div className="flex-1 flex items-center justify-center gap-2 text-xs text-[var(--text-secondary)]">
            <Loader2 className="w-4 h-4 animate-spin text-[var(--accent)]" />
            <span>Carregando arquivo...</span>
          </div>
        );
      }
      if (error) {
        return <div className="flex-1 p-6 text-center text-xs text-[var(--danger)]">{error}</div>;
      }
      return effectiveKind === "markdown" ? (
        <div className={`flex-1 overflow-y-auto ${wide ? "px-6 py-8 md:px-12" : "p-6"}`}>
          <div className={`markdown-body mx-auto ${wide ? "max-w-[1400px]" : "max-w-3xl"}`}>
            <ReactMarkdown remarkPlugins={[remarkGfm]}>{text ?? ""}</ReactMarkdown>
          </div>
        </div>
      ) : (
        <pre className="flex-1 overflow-auto p-4 font-mono text-xs leading-relaxed text-[var(--text-primary)] bg-[var(--bg-code-block)] whitespace-pre-wrap break-words">
          {text}
        </pre>
      );
    default:
      return (
        <div className="flex-1 flex flex-col items-center justify-center p-8 text-center">
          <FileQuestion className="w-10 h-10 text-[var(--text-secondary)] opacity-60 mb-3" />
          <p className="text-sm font-medium text-[var(--text-primary)] break-words max-w-sm">{filename}</p>
          <p className="text-xs text-[var(--text-secondary)] mt-1 max-w-xs">
            Este tipo de arquivo não tem visualização no navegador. Baixe para abrir no programa certo.
          </p>
          <a
            href={downloadUrl ?? src}
            download={filename}
            className="mt-5 inline-flex items-center gap-2 rounded-full bg-[var(--accent)] hover:bg-[var(--accent-hover)] text-white dark:text-[var(--brand-navy)] px-5 py-2 text-xs font-semibold transition-colors"
          >
            <Download className="w-4 h-4" />
            <span>Baixar arquivo</span>
          </a>
        </div>
      );
  }
}
