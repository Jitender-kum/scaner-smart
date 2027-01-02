/**
 * Frontend API URL & header helpers for direct Vercel -> Render calls.
 * When NEXT_PUBLIC_API_BASE_URL is unset (local single-origin dev), returns relative path.
 */
const PASSCODE_STORAGE_KEY = "rto_sync_passcode";

export function apiUrl(path: string): string {
  const base = (process.env.NEXT_PUBLIC_API_BASE_URL || "").trim().replace(/\/+$/, "");
  const normalizedPath = path.startsWith("/") ? path : `/${path}`;
  return base ? `${base}${normalizedPath}` : normalizedPath;
}

export function getClientPasscode(): string {
  if (typeof window === "undefined") return "";
  try {
    return window.sessionStorage.getItem(PASSCODE_STORAGE_KEY)?.trim() || "";
  } catch {
    return "";
  }
}

export function setClientPasscode(value: string): void {
  if (typeof window === "undefined") return;
  try {
    const clean = value.trim();
    if (clean) window.sessionStorage.setItem(PASSCODE_STORAGE_KEY, clean);
    else window.sessionStorage.removeItem(PASSCODE_STORAGE_KEY);
  } catch {
    // Ignore storage quota/privacy errors
  }
}

export function apiHeaders(extra: Record<string, string> = {}): Record<string, string> {
  const passcode = getClientPasscode();
  return passcode ? { ...extra, "x-rto-passcode": passcode } : { ...extra };
}
