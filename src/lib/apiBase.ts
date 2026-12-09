const configured = (typeof import.meta.env.VITE_API_BASE === "string" ? import.meta.env.VITE_API_BASE.trim() : "").replace(/\/$/, "");
// Situs di Worker memakai path relatif. WebView Capacitor (https://localhost) tidak punya /api,
// jadi permintaan relatif menjadi TypeError: Failed to fetch.
const CAPACITOR_API = "https://mentarininusantara.giganusantara500.workers.dev";

export const apiBase = configured;

function capacitorWebView() {
  if (typeof window === "undefined") return false;
  const { protocol, hostname, port } = window.location;
  if (protocol === "capacitor:" || protocol === "ionic:") return true;
  if (hostname === "loket.mentari.local") return true;
  return protocol === "https:" && (hostname === "localhost" || hostname === "127.0.0.1") && (port === "" || port === "443");
}

export function apiUrl(path: string) {
  const suffix = path.startsWith("/") ? path : `/${path}`;
  const base = configured || (capacitorWebView() ? CAPACITOR_API : "");
  return `${base}${suffix}`;
}
