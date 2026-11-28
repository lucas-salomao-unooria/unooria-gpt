export const JWT_STORAGE_KEY = "unooria_jwt";
export const JWT_COOKIE_NAME = "unooria_token";

export function getStoredJwt(): string | null {
  if (typeof window === "undefined") return null;

  try {
    const stored = window.localStorage.getItem(JWT_STORAGE_KEY);
    if (stored && stored.trim()) {
      return stored.trim();
    }
  } catch {
    // ignore storage errors
  }

  try {
    const prefix = `${JWT_COOKIE_NAME}=`;
    const cookies = document.cookie ? document.cookie.split(";") : [];
    for (const rawCookie of cookies) {
      const cookie = rawCookie.trim();
      if (cookie.startsWith(prefix)) {
        const value = decodeURIComponent(cookie.slice(prefix.length)).trim();
        if (value) return value;
      }
    }
  } catch {
    // ignore cookie errors
  }

  return null;
}

export function setStoredJwt(token: string): void {
  if (typeof window === "undefined") return;
  const clean = token.trim();
  if (!clean) return;

  try {
    window.localStorage.setItem(JWT_STORAGE_KEY, clean);
  } catch {
    // ignore storage errors
  }

  try {
    document.cookie = `${JWT_COOKIE_NAME}=${encodeURIComponent(clean)}; Path=/; Max-Age=604800; SameSite=Lax`;
  } catch {
    // ignore cookie errors
  }
}

export function clearStoredJwt(): void {
  if (typeof window === "undefined") return;

  try {
    window.localStorage.removeItem(JWT_STORAGE_KEY);
  } catch {
    // ignore storage errors
  }

  try {
    document.cookie = `${JWT_COOKIE_NAME}=; Path=/; Max-Age=0; SameSite=Lax`;
  } catch {
    // ignore cookie errors
  }
}
