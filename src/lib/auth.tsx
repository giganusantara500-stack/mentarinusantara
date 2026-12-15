import { createContext, useContext, useEffect, useMemo, useState, useCallback, type ReactNode } from "react";
import type { Session, User } from "@supabase/supabase-js";
import { operatorMessage } from "./apiBase";
import { accountHolderName } from "./brand";
import { confirmActivePassword, holdStoredSession, releaseStoredSessionBlock, storedSessionBlocked, supabase, type Profile } from "./supabase";

type MFAState = "loading" | "none" | "required" | "enrolled";

interface AuthContextValue {
  session: Session | null;
  user: User | null;
  profile: Profile | null;
  loading: boolean;
  mfaState: MFAState;
  isSuperAdmin: boolean;
  signIn: (email: string, password: string) => Promise<{ error?: string }>;
  signOut: () => Promise<void>;
  locked: boolean;
  lockScreen: () => void;
  unlockScreen: (password: string) => Promise<{ error?: string }>;
  refreshProfile: () => Promise<void>;
  recoverPassword: (email: string) => Promise<{ error?: string }>;
  // MFA
  enrollMFA: () => Promise<{ data?: { qrCode: string; secret: string; id: string }; error?: string }>;
  verifyMFAEnroll: (factorId: string, code: string) => Promise<{ error?: string }>;
  unenrollMFA: (factorId: string, code: string) => Promise<{ error?: string }>;
  challengeMFA: (factorId: string) => Promise<{ data?: { challengeId: string }; error?: string }>;
  verifyMFAChallenge: (challengeId: string, code: string) => Promise<{ error?: string }>;
  getEnrolledFactors: () => Promise<{ data: { id: string; status: string; friendly_name?: string | null }[]; error?: string }>;
}

const AuthContext = createContext<AuthContextValue | undefined>(undefined);

export async function saveOwnAccount(input: { city?: string; password?: string; mfaEnabled?: boolean; mfaStatus?: string }) {
  const { data } = await supabase.auth.getSession();
  const token = data.session?.access_token ?? "";
  if (!token) return { error: "Sesi tidak valid. Silakan login ulang." };
  try {
    const response = await fetch("/api/self", {
      method: "POST",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify(input),
    });
    const body = await response.json().catch(() => null) as { error?: string; passwordChanged?: boolean } | null;
    if (!response.ok) return { error: body?.error || "Profil gagal disimpan." };
    if (input.password && body?.passwordChanged !== true) {
      return { error: body?.error || "Password baru belum tersimpan. Password lama tetap berlaku." };
    }
    return {};
  } catch {
    return { error: "Server belum menjawab. Profil tidak diubah." };
  }
}

async function proveNewPassword(email: string, nextPassword: string) {
  if (!email) return false;
  const proven = await supabase.auth.signInWithPassword({ email, password: nextPassword });
  return !proven.error;
}

export async function applySessionPassword(email: string, nextPassword: string) {
  const current = await supabase.auth.getUser();
  const loginEmail = current.data.user?.email || email;
  if (!loginEmail) return { error: "Email login belum terbaca." };
  const direct = await supabase.auth.updateUser({ password: nextPassword });
  let note = direct.error?.message || "";
  if (direct.error) {
    const saved = await saveOwnAccount({ password: nextPassword });
    note = saved.error || note;
    if (saved.error) return { error: note };
  }
  if (await proveNewPassword(loginEmail, nextPassword) || (email !== loginEmail && await proveNewPassword(email, nextPassword))) return {};
  if (!direct.error) {
    const saved = await saveOwnAccount({ password: nextPassword });
    if (!saved.error && (await proveNewPassword(loginEmail, nextPassword) || await proveNewPassword(email, nextPassword))) return {};
    note = saved.error || note;
  }
  return { error: note || "Password baru belum tersimpan. Password lama tetap berlaku." };
}

export async function changeOwnPassword(email: string, oldPassword: string, nextPassword: string) {
  const signed = await supabase.auth.signInWithPassword({ email, password: oldPassword });
  if (signed.error) return { error: "Password lama tidak sesuai." };
  return applySessionPassword(signed.data.user?.email || email, nextPassword);
}

function metadataText(metadata: User["user_metadata"] | undefined, key: string) {
  const value = metadata?.[key];
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

export function canonicalRole(role: string | null | undefined): Profile["role"] {
  const value = String(role ?? "").trim().toLowerCase().replace(/[\s-]+/g, "_");
  if (value === "super_admin" || value === "superadmin") return "super_admin";
  if (value === "mitra") return "mitra";
  if (value === "submitra" || value === "sub_mitra") return "submitra";
  if (value === "loket" || value === "role_loket") return "loket";
  return "pending";
}

function roleFromMetadata(metadata: User["user_metadata"] | undefined): Profile["role"] {
  const explicit = canonicalRole(metadataText(metadata, "role"));
  if (explicit !== "pending") return explicit;
  const code = metadataText(metadata, "loket_code");
  const kind = metadataText(metadata, "loket_type");
  if ((code && /^\d{7}$/.test(code)) || kind) return "loket";
  return "pending";
}

function accountSkipsMfa(role: string | null | undefined, metadata?: User["user_metadata"]) {
  if (canonicalRole(role) === "loket") return true;
  if (canonicalRole(role) !== "pending") return false;
  return roleFromMetadata(metadata) === "loket";
}

function deskChannel() {
  if (typeof document !== "undefined" && document.documentElement.classList.contains("handset")) return "HP";
  return "Desktop";
}

function deskDeviceId() {
  const key = "mentari-device";
  try {
    const saved = localStorage.getItem(key) || "";
    if (saved) return saved.slice(0, 80);
    const next = crypto.randomUUID();
    localStorage.setItem(key, next);
    return next;
  } catch {
    return "";
  }
}

function mustChangePassword(rowFlag: boolean | null | undefined, metadata: User["user_metadata"] | undefined) {
  const meta = metadata?.must_change_password;
  if (meta === false || meta === "false") return false;
  return rowFlag === true || meta === true || meta === "true";
}

function withAccountMetadata(profile: Profile, metadata: User["user_metadata"] | undefined): Profile {
  const fullName = metadataText(metadata, "full_name");
  return {
    ...profile,
    full_name: accountHolderName(profile.username, fullName || profile.full_name),
    phone: metadataText(metadata, "phone") || profile.phone,
    business_name: metadataText(metadata, "business_name") || profile.business_name,
    address: metadataText(metadata, "address") || profile.address,
    city: metadataText(metadata, "city") || profile.city,
    parent_id: metadataText(metadata, "parent_id") || profile.parent_id,
    loket_type: metadataText(metadata, "loket_type") || profile.loket_type,
    loket_code: metadataText(metadata, "loket_code") || profile.loket_code,
    wallet_owner_id: metadataText(metadata, "wallet_owner_id") || profile.wallet_owner_id,
    wallet_owner_username: metadataText(metadata, "wallet_owner_username") || profile.wallet_owner_username,
  };
}

const IDLE_LOCK_MS = 5 * 60 * 1000;
let screenHolds = 0;
const screenFree = new Set<() => void>();

export function holdScreenLock() {
  screenHolds += 1;
  let released = false;
  return () => {
    if (released) return;
    released = true;
    screenHolds = Math.max(0, screenHolds - 1);
    if (screenHolds === 0) screenFree.forEach((notify) => notify());
  };
}

export function AuthProvider({ children }: { children: ReactNode }) {
  const [session, setSession] = useState<Session | null>(null);
  const [user, setUser] = useState<User | null>(null);
  const [profile, setProfile] = useState<Profile | null>(null);
  const [loading, setLoading] = useState(true);
  const [mfaState, setMfaState] = useState<MFAState>("loading");
  const [locked, setLocked] = useState(false);

  const fetchProfile = useCallback(async (uid: string, email = "", metadata?: User["user_metadata"], accessToken?: string): Promise<Profile | null> => {
    const fromRow = (row: { id: string; username?: string | null; role?: string | null; is_active?: boolean | null; created_at?: string; updated_at?: string; email?: string; full_name?: string | null; city?: string | null; phone?: string | null; business_name?: string | null; address?: string | null; must_change_password?: boolean | null }) => withAccountMetadata({
      id: row.id,
      email: row.email || email,
      full_name: accountHolderName(row.username, row.full_name || row.username || ""),
      username: row.username ?? null,
      phone: row.phone ?? null,
      business_name: row.business_name ?? null,
      address: row.address ?? null,
      city: row.city ?? null,
      role: canonicalRole(row.role),
      parent_id: null,
      status: row.is_active === false ? "suspended" : "active",
      must_change_password: mustChangePassword(row.must_change_password, metadata),
      loket_type: null,
      loket_code: null,
      deleted_at: null,
      last_login_at: null,
      created_by: null,
      created_at: row.created_at ?? "",
      updated_at: row.updated_at ?? "",
    }, metadata);

    const token = accessToken || (await supabase.auth.getSession()).data.session?.access_token;
    if (token) {
      const device = deskDeviceId();
      const channel = deskChannel();
      const query = device ? `?device=${encodeURIComponent(device)}&channel=${channel}` : "";
      const response = await fetch(`/api/me${query}`, { headers: { Authorization: `Bearer ${token}` } }).catch(() => null);
      if (response?.status === 409) {
        const body = await response.json().catch(() => null) as { deviceBusy?: boolean; error?: string } | null;
        if (body?.deviceBusy) {
          sessionStorage.setItem("mentari-device-busy", body.error || "Perangkat ini tidak bisa masuk. Sesi yang lain tetap aktif.");
          await supabase.auth.signOut({ scope: "local" });
          return null;
        }
      }
      if (response?.ok) {
        const body = await response.json().catch(() => null);
        if (body?.profile && canonicalRole(body.profile.role) !== "pending") {
          const profile = fromRow(body.profile);
          if (typeof body.profile.loket_code === "string" && body.profile.loket_code) profile.loket_code = body.profile.loket_code;
          if (typeof body.profile.wallet_owner_id === "string") profile.wallet_owner_id = body.profile.wallet_owner_id;
          if (typeof body.profile.wallet_owner_username === "string") profile.wallet_owner_username = body.profile.wallet_owner_username;
          return profile;
        }
      }
    }

    const metadataRole = roleFromMetadata(metadata);
    if (metadataRole !== "pending") {
      const metadataStatus = metadataText(metadata, "status");
      return fromRow({
        id: uid,
        email,
        username: metadataText(metadata, "username"),
        full_name: metadataText(metadata, "full_name"),
        role: metadataRole,
        is_active: metadataStatus !== "suspended",
        created_at: "",
        updated_at: "",
      });
    }

    return null;
  }, []);

  const checkMFA = useCallback(async (): Promise<MFAState> => {
    try {
      const { data, error } = await supabase.auth.mfa.listFactors();
      if (error) return "none";
      const totp = data.totp ?? [];
      const verified = totp.filter((f) => f.status === "verified");
      if (verified.length > 0) {
        // Cek apakah level AAL2 sudah tercapai di sesi ini
        const { data: aaData } = await supabase.auth.mfa.getAuthenticatorAssuranceLevel();
        if (aaData?.currentLevel === "aal2") return "enrolled";
        return "required";
      }
      return "none";
    } catch {
      return "none";
    }
  }, []);

  const refreshProfile = useCallback(async () => {
    if (!user) return;
    const { data } = await supabase.auth.getUser();
    const current = data.user ?? user;
    setUser(current);
    const p = await fetchProfile(current.id, current.email ?? "", current.user_metadata);
    setProfile(p);
  }, [user, fetchProfile]);

  useEffect(() => {
    let mounted = true;

    const init = async () => {
      if (storedSessionBlocked()) await supabase.auth.signOut({ scope: "local" });
      const { data } = await supabase.auth.getSession();
      if (!mounted) return;
      if (storedSessionBlocked()) {
        setSession(null);
        setUser(null);
        setProfile(null);
        setMfaState("none");
        setLoading(false);
        return;
      }
      const s = data.session;
      setSession(s);
      const u = s?.user ?? null;
      setUser(u);
      if (u) {
        const p = await fetchProfile(u.id, u.email ?? "", u.user_metadata, s?.access_token);
        if (!mounted) return;
        setProfile(p);
        const m = accountSkipsMfa(p?.role, u.user_metadata) ? "enrolled" : await checkMFA();
        if (!mounted) return;
        setMfaState(m);
      } else {
        setProfile(null);
        setMfaState("none");
      }
      setLoading(false);
    };
    init();

    const { data: sub } = supabase.auth.onAuthStateChange((_event, s) => {
      (async () => {
        if (!mounted) return;
        if (storedSessionBlocked()) {
          setSession(null);
          setUser(null);
          setProfile(null);
          setMfaState("none");
          setLoading(false);
          return;
        }
        setSession(s);
        const u = s?.user ?? null;
        setUser(u);
        if (u) {
          const p = await fetchProfile(u.id, u.email ?? "", u.user_metadata, s?.access_token);
          if (!mounted) return;
          setProfile(p);
          const m = accountSkipsMfa(p?.role, u.user_metadata) ? "enrolled" : await checkMFA();
          if (!mounted) return;
          setMfaState(m);
        } else {
          setProfile(null);
          setMfaState("none");
        }
        setLoading(false);
      })();
    });

    return () => {
      mounted = false;
      sub.subscription.unsubscribe();
    };
  }, [fetchProfile, checkMFA]);

  const signIn = useCallback(async (email: string, password: string) => {
    releaseStoredSessionBlock();
    const { data, error } = await supabase.auth.signInWithPassword({ email, password });
    if (error) {
      holdStoredSession();
      return { error: operatorMessage(error, "Login gagal. Periksa username dan password.") };
    }
    // Setelah login, cek MFA
    if (data.user) {
      const m = accountSkipsMfa(typeof data.user.user_metadata?.role === "string" ? data.user.user_metadata.role : null, data.user.user_metadata) ? "enrolled" : await checkMFA();
      setMfaState(m);
    }
    return {};
  }, [checkMFA]);

  const signOut = useCallback(async () => {
    await supabase.auth.signOut({ scope: "local" });
    setSession(null);
    setUser(null);
    setProfile(null);
    setMfaState("none");
    setLocked(false);
  }, []);

  const lockScreen = useCallback(() => {
    if (user) setLocked(true);
  }, [user]);

  const unlockScreen = useCallback(async (password: string) => {
    const result = await confirmActivePassword(password);
    if (result.error) return result;
    setLocked(false);
    return {};
  }, []);

  useEffect(() => {
    if (!user || locked) return;
    let timer = 0;
    let due = false;
    const arm = () => {
      window.clearTimeout(timer);
      timer = window.setTimeout(tryLock, IDLE_LOCK_MS);
    };
    const tryLock = () => {
      if (screenHolds > 0) {
        due = true;
        return;
      }
      due = false;
      setLocked(true);
    };
    const onFree = () => {
      if (due) tryLock();
    };
    const bump = () => {
      due = false;
      arm();
    };
    let movedAt = 0;
    const onMove = () => {
      const now = Date.now();
      if (now - movedAt < 1000) return;
      movedAt = now;
      bump();
    };
    screenFree.add(onFree);
    arm();
    const names = ["pointerdown", "keydown", "touchstart", "wheel", "scroll"] as const;
    for (const name of names) window.addEventListener(name, bump, { passive: true, capture: true });
    window.addEventListener("mousemove", onMove, { passive: true });
    return () => {
      window.clearTimeout(timer);
      screenFree.delete(onFree);
      for (const name of names) window.removeEventListener(name, bump, { capture: true });
      window.removeEventListener("mousemove", onMove);
    };
  }, [user, locked]);

  const recoverPassword = useCallback(async (email: string) => {
    try {
      const response = await fetch("/api/forgot-password", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email }),
      });
      const raw = await response.text();
      let data: { error?: string } | null = null;
      try { data = raw ? JSON.parse(raw) as { error?: string } : null; } catch { data = null; }
      if (!response.ok || data?.error) {
        const message = data?.error || raw || `HTTP ${response.status}`;
        console.error("Reset password gagal:", response.status, data ?? raw);
        return { error: message };
      }
      return { data };
    } catch (error) {
      const message = operatorMessage(error, "Email reset gagal dikirim.");
      console.error("Reset password gagal:", error);
      return { error: message };
    }
  }, []);

  // ===== MFA =====
  const enrollMFA = useCallback(async () => {
    const issuer = mfaIssuer(profile?.role);
    if (!issuer || accountSkipsMfa(profile?.role)) return { error: "Peran ini tidak menggunakan verifikasi dua langkah." };
    if (enrollInFlight) return enrollInFlight;

    const run = async (): Promise<EnrollResult> => {
      const listed = await listTotpFactors();
      if (listed.error) return { error: listed.error };
      await removeUnverifiedTotp(listed.factors);

      const fresh = await listTotpFactors();
      if (fresh.error) return { error: fresh.error };
      const verified = fresh.factors.filter((factor) => factor.status === "verified");
      const { data: assurance } = await supabase.auth.mfa.getAuthenticatorAssuranceLevel();
      if (verified.length > 0 && assurance?.currentLevel !== "aal2") {
        setMfaState("required");
        return {};
      }

      const attempt = (friendlyName: string) => supabase.auth.mfa.enroll({
        factorType: "totp",
        issuer,
        friendlyName,
      });
      let { data, error } = await attempt(nextFriendlyName(fresh.factors, issuer));
      if (error && /friendly name/i.test(error.message)) {
        const again = await listTotpFactors();
        await removeUnverifiedTotp(again.factors);
        const after = await listTotpFactors();
        const verifiedAfter = after.factors.filter((factor) => factor.status === "verified");
        if (verifiedAfter.length > 0 && assurance?.currentLevel !== "aal2") {
          setMfaState("required");
          return {};
        }
        ({ data, error } = await attempt(`${issuer}-${Date.now()}`));
      }
      if (error) return { error: operatorMessage(error) };
      if (!data?.totp?.qr_code || !data.totp.secret) return { error: "Kode QR 2FA gagal dibuat." };
      return { data: { qrCode: data.totp.qr_code, secret: data.totp.secret, id: data.id } };
    };

    enrollInFlight = run().finally(() => {
      enrollInFlight = null;
    });
    return enrollInFlight;
  }, [profile?.role]);

  const verifyMFAEnroll = useCallback(async (factorId: string, code: string) => {
    const { error } = await supabase.auth.mfa.challengeAndVerify({ factorId, code });
    if (error) return { error: operatorMessage(error) };
    await saveOwnAccount({ mfaEnabled: true, mfaStatus: "active" });
    setMfaState("enrolled");
    return {};
  }, []);

  const unenrollMFA = useCallback(async (factorId: string, code: string) => {
    // Verifikasi ulang: challenge dulu, lalu unenroll
    const { data: ch, error: chErr } = await supabase.auth.mfa.challenge({ factorId });
    if (chErr) return { error: operatorMessage(chErr) };
    const { error: vErr } = await supabase.auth.mfa.verify({
      factorId,
      challengeId: ch.id,
      code,
    });
    if (vErr) return { error: "Kode verifikasi salah. Faktor tidak dihapus." };
    const { error: unErr } = await supabase.auth.mfa.unenroll({ factorId });
    if (unErr) return { error: operatorMessage(unErr) };
    setMfaState("none");
    return {};
  }, []);

  const challengeMFA = useCallback(async (factorId: string) => {
    const { data, error } = await supabase.auth.mfa.challenge({ factorId });
    if (error) return { error: operatorMessage(error) };
    return { data: { challengeId: data.id } };
  }, []);

  const verifyMFAChallenge = useCallback(async (challengeId: string, code: string) => {
    // Ambil factor pertama yang verified (dari listFactors)
    const { data: factors, error: fErr } = await supabase.auth.mfa.listFactors();
    if (fErr) return { error: operatorMessage(fErr) };
    const totp = (factors.totp ?? []).find((f) => f.status === "verified");
    if (!totp) return { error: "Tidak ada faktor TOTP terdaftar" };
    const { error } = await supabase.auth.mfa.verify({
      factorId: totp.id,
      challengeId,
      code,
    });
    if (error) return { error: operatorMessage(error) };
    setMfaState("enrolled");
    return {};
  }, []);

  const getEnrolledFactors = useCallback(async () => {
    const { data, error } = await supabase.auth.mfa.listFactors();
    if (error) return { data: [], error: operatorMessage(error) };
    return { data: data.totp ?? [] };
  }, []);

  const isSuperAdmin = profile?.role === "super_admin" && profile?.status === "active";

  const value = useMemo<AuthContextValue>(() => ({
    session, user, profile, loading, mfaState, isSuperAdmin,
    signIn, signOut, lockScreen, unlockScreen, locked, refreshProfile, recoverPassword,
    enrollMFA, verifyMFAEnroll, unenrollMFA, challengeMFA, verifyMFAChallenge, getEnrolledFactors,
  }), [session, user, profile, loading, mfaState, isSuperAdmin, signIn, signOut, lockScreen, unlockScreen, locked, refreshProfile, recoverPassword, enrollMFA, verifyMFAEnroll, unenrollMFA, challengeMFA, verifyMFAChallenge, getEnrolledFactors]);

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error("useAuth must be used within AuthProvider");
  return ctx;
}

// Mapping role DB -> role lama untuk kompatibilitas UI yang sudah ada.
// sub_mitra adalah nama peran yang sama dengan submitra di skema yang sudah ada.
export function dbRoleToAppRole(role: string): "superadmin" | "mitra" | "submitra" | "loket" | "pending" {
  const canonical = canonicalRole(role);
  if (canonical === "super_admin") return "superadmin";
  if (canonical === "mitra") return "mitra";
  if (canonical === "submitra") return "submitra";
  if (canonical === "loket") return "loket";
  return "pending";
}

type TotpFactor = {
  id: string;
  status: string;
  friendly_name?: string | null;
  factor_type?: string;
};

type EnrollResult = { data?: { qrCode: string; secret: string; id: string }; error?: string };

let enrollInFlight: Promise<EnrollResult> | null = null;

async function listTotpFactors(): Promise<{ factors: TotpFactor[]; error?: string }> {
  const { data, error } = await supabase.auth.mfa.listFactors();
  if (error || !data) return { factors: [], error: operatorMessage(error, "Daftar faktor 2FA gagal dibaca.") };
  const fromAll = data.all.filter((factor) => factor.factor_type === "totp");
  return { factors: fromAll.length > 0 ? fromAll : data.totp };
}

async function removeUnverifiedTotp(factors: TotpFactor[]) {
  const stale = factors.filter((factor) => factor.status && factor.status !== "verified");
  for (const factor of stale) {
    const { error } = await supabase.auth.mfa.unenroll({ factorId: factor.id });
    if (error && !/not found|not exist/i.test(error.message)) {
      return operatorMessage(error);
    }
  }
  return "";
}

function nextFriendlyName(factors: TotpFactor[], issuer: string) {
  const taken = new Set(factors.map((factor) => factor.friendly_name || ""));
  if (!taken.has(issuer)) return issuer;
  for (let index = 2; index < 20; index += 1) {
    const candidate = `${issuer}-${index}`;
    if (!taken.has(candidate)) return candidate;
  }
  return `${issuer}-${Date.now()}`;
}

export function roleUsesMfa(role: string | null | undefined): boolean {
  return role === "super_admin" || role === "mitra" || role === "submitra" || role === "sub_mitra";
}

export function mfaIssuer(role: string | null | undefined): string | null {
  if (role === "super_admin") return "mentari.superadmin";
  if (role === "mitra") return "mentari.com";
  if (role === "submitra" || role === "sub_mitra") return "mentari.submitra";
  return null;
}
