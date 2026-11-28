/**
 * Subcaminho público da aplicação (ex.: `/unooriagpt`), o mesmo `basePath` do
 * `next.config.ts`. Fixado no build por `NEXT_PUBLIC_BASE_PATH`; vazio = raiz.
 *
 * O Next prefixa sozinho `Link`, `router.push` e os assets de `_next/`, mas NÃO
 * prefixa `src` de `<img>`, URLs de metadata nem `window.location`: esses usam
 * `withBasePath`.
 */
export const BASE_PATH = (process.env.NEXT_PUBLIC_BASE_PATH || "").replace(/\/+$/, "");

export function withBasePath(path: string): string {
  return `${BASE_PATH}${path.startsWith("/") ? path : `/${path}`}`;
}
