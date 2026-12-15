const configured = (typeof import.meta.env.VITE_API_BASE === "string" ? import.meta.env.VITE_API_BASE.trim() : "").replace(/\/$/, "");
// Situs di Worker memakai path relatif. WebView Capacitor (https://localhost) tidak punya /api,
// jadi permintaan relatif menjadi TypeError: Failed to fetch.
const CAPACITOR_API = "https://mentarinusantara.giganusantara500.workers.dev";

export const apiBase = configured;

function capacitorWebView() {
  if (typeof window === "undefined") return false;
  const { protocol, hostname, port } = window.location;
  if (protocol === "capacitor:" || protocol === "ionic:") return true;
  if (hostname === "loket.mentari.local") return true;
  return protocol === "https:" && (hostname === "localhost" || hostname === "127.0.0.1") && (port === "" || port === "443");
}

export const NETWORK_HINT = "Koneksi ke server/VPS sedang terganggu atau dalam perbaikan. Silakan coba beberapa saat lagi.";

export function isNetworkFailure(error: unknown) {
  const name = error instanceof Error ? error.name : "";
  const message = error instanceof Error ? error.message : typeof error === "string" ? error : "";
  if (name === "AbortError") return true;
  if (message === NETWORK_HINT) return true;
  return /failed to fetch|networkerror|network request failed|load failed/i.test(message);
}

export function operatorMessage(error: unknown, fallback = NETWORK_HINT) {
  if (isNetworkFailure(error)) return NETWORK_HINT;
  if (error instanceof Error && error.message.trim()) return error.message.trim();
  if (typeof error === "string" && error.trim()) return error.trim();
  return fallback;
}

export function apiUrl(path: string) {
  if (/^https?:\/\//i.test(path)) return path;
  const suffix = path.startsWith("/") ? path : `/${path}`;
  const base = configured || (capacitorWebView() ? CAPACITOR_API : "");
  return `${base}${suffix}`;
}

export async function readApiJson<T>(response: Response): Promise<{ ok: boolean; status: number; body: T | null; error: string }> {
  const type = (response.headers.get("content-type") || "").toLowerCase();
  let text = "";
  try {
    text = await response.text();
  } catch {
    return { ok: false, status: response.status, body: null, error: "Balasan server tidak dapat dibaca." };
  }
  const trimmed = text.trim();
  const html = type.includes("text/html") || /^<!doctype/i.test(trimmed) || /^<html/i.test(trimmed);
  if (html) {
    return { ok: false, status: response.status, body: null, error: "Server mengembalikan halaman HTML, bukan data API." };
  }
  if (!trimmed) {
    return { ok: response.ok, status: response.status, body: null, error: response.ok ? "" : `Server membalas HTTP ${response.status}.` };
  }
  if (!(trimmed.startsWith("{") || trimmed.startsWith("["))) {
    return { ok: false, status: response.status, body: null, error: response.ok ? "Balasan server bukan JSON." : `Server membalas HTTP ${response.status}.` };
  }
  try {
    const body = JSON.parse(trimmed) as T;
    const message = body && typeof body === "object" && "error" in body ? String((body as { error?: unknown }).error || "") : "";
    return { ok: response.ok, status: response.status, body, error: response.ok ? "" : (message || `Server membalas HTTP ${response.status}.`) };
  } catch {
    return { ok: false, status: response.status, body: null, error: "Balasan server bukan JSON." };
  }
}
