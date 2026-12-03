import { createClient } from "@supabase/supabase-js";

const supabaseUrl = import.meta.env.VITE_SUPABASE_URL as string;
const supabaseAnonKey = import.meta.env.VITE_SUPABASE_ANON_KEY as string;

if (!supabaseUrl || !supabaseAnonKey) {
  throw new Error("Supabase URL atau anon key belum dikonfigurasi di .env");
}

const authTails = new Map<string, Promise<unknown>>();

function authLock<R>(name: string, _acquireTimeout: number, fn: () => Promise<R>): Promise<R> {
  const previous = authTails.get(name) ?? Promise.resolve();
  const run = previous.then(() => fn(), () => fn());
  authTails.set(name, run.then(() => undefined, () => undefined));
  return run;
}

export const supabase = createClient(supabaseUrl, supabaseAnonKey, {
  auth: {
    persistSession: true,
    autoRefreshToken: true,
    detectSessionInUrl: true,
    lock: authLock,
  },
});

const nativeFetch = globalThis.fetch.bind(globalThis);
if (typeof window !== "undefined" && !(window as Window & { __mentariFetch?: boolean }).__mentariFetch) {
  (window as Window & { __mentariFetch?: boolean }).__mentariFetch = true;
  window.fetch = (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    const api = url === "/api" || url.startsWith("/api/") || url.startsWith("/api?") || /\/api(?:\/|\?|$)/.test(url);
    if (!api) return nativeFetch(input, init);
    const headers = new Headers(init?.headers ?? (input instanceof Request ? input.headers : undefined));
    const token = (headers.get("authorization") || "").replace(/^Bearer\s+/i, "").replace(/[\r\n]/g, "").trim();
    if (token && !headers.get("x-mentari-token")) headers.set("x-mentari-token", token);
    return nativeFetch(input, { ...init, headers });
  };
}

export async function freshAccessToken() {
  const current = await supabase.auth.getSession();
  const session = current.data.session;
  const token = session?.access_token ?? "";
  if (!token) return "";
  const expMs = (session?.expires_at ?? 0) * 1000;
  if (!session?.expires_at || expMs - Date.now() > 90_000) return token;
  const refreshed = await supabase.auth.refreshSession();
  return refreshed.data.session?.access_token || token;
}

export function sessionHeaders(token: string, extra: Record<string, string> = {}) {
  const clean = token.replace(/[\r\n]/g, "").trim();
  return { ...extra, Authorization: `Bearer ${clean}`, "X-Mentari-Token": clean };
}

export type AppRole = "pending" | "super_admin" | "mitra" | "submitra" | "loket";

export interface Profile {
  id: string;
  email: string;
  full_name: string;
  username: string | null;
  phone: string | null;
  business_name: string | null;
  address: string | null;
  city: string | null;
  role: AppRole;
  parent_id: string | null;
  mitra_id?: string | null;
  status: "pending" | "active" | "suspended";
  must_change_password: boolean;
  loket_type: string | null;
  loket_code: string | null;
  deleted_at: string | null;
  last_login_at: string | null;
  created_by: string | null;
  created_at: string;
  updated_at: string;
}
