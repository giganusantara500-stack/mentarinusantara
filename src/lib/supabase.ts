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
