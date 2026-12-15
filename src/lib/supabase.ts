import { createClient } from "@supabase/supabase-js";

const supabaseUrl = import.meta.env.VITE_SUPABASE_URL as string;
const supabaseAnonKey = import.meta.env.VITE_SUPABASE_ANON_KEY as string;

if (!supabaseUrl || !supabaseAnonKey) {
  throw new Error("Supabase URL atau anon key belum dikonfigurasi di .env");
}

const LOGIN_ORIGIN_KEY = "mentari-login-origin";

let blockStoredSession = false;

function dropPersistedLogin() {
  if (typeof window === "undefined" || typeof sessionStorage === "undefined") return;
  const origin = String(performance.timeOrigin);
  if (sessionStorage.getItem(LOGIN_ORIGIN_KEY) === origin) return;
  sessionStorage.setItem(LOGIN_ORIGIN_KEY, origin);
  const nav = performance.getEntriesByType("navigation")[0] as PerformanceNavigationTiming | undefined;
  if (nav?.type === "reload") return;
  const here = `${window.location.hash}${window.location.search}`;
  if (/type=recovery|access_token=|type=magiclink|type=invite/i.test(here)) return;
  blockStoredSession = true;
  const drop: string[] = [];
  for (let index = 0; index < localStorage.length; index += 1) {
    const key = localStorage.key(index);
    if (key && /^sb-.+-auth-token/.test(key)) drop.push(key);
  }
  drop.forEach((key) => localStorage.removeItem(key));
}

dropPersistedLogin();

export function storedSessionBlocked() {
  return blockStoredSession;
}

export function releaseStoredSessionBlock() {
  blockStoredSession = false;
}

export function holdStoredSession() {
  blockStoredSession = true;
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

export async function confirmActivePassword(password: string) {
  if (!password) return { error: "Password wajib diisi." };
  const current = await supabase.auth.getSession();
  const email = current.data.session?.user?.email || "";
  if (!email) return { error: "Sesi tidak ada. Silakan login ulang." };
  const controller = new AbortController();
  const timer = window.setTimeout(() => controller.abort(), 12_000);
  try {
    const response = await fetch(`${supabaseUrl}/auth/v1/token?grant_type=password`, {
      method: "POST",
      headers: { apikey: supabaseAnonKey, "Content-Type": "application/json" },
      body: JSON.stringify({ email, password }),
      signal: controller.signal,
    });
    await response.body?.cancel().catch(() => undefined);
    if (!response.ok) return { error: "Password tidak sesuai." };
    return {};
  } catch {
    return { error: "Password belum terverifikasi. Coba lagi." };
  } finally {
    window.clearTimeout(timer);
  }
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
  return { ...extra, Authorization: `Bearer ${clean}` };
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
  wallet_owner_id?: string | null;
  wallet_owner_username?: string | null;
  created_at: string;
  updated_at: string;
}
