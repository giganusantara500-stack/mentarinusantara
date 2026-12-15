import { creditWallet, latestLedgerActivity, readWalletBalance } from "./ledger";
import { ensureCollectivesOffToken, metadataForAuth, verifyAccessToken, verifyAccessTokenFast } from "./sessionToken";

interface Env {
  supabaseUrl: string;
  anonKey: string;
  serviceRoleKey: string;
}

interface Caller {
  id: string;
  role: string;
}

function clean(value: unknown) {
  return typeof value === "string" ? value.trim() : "";
}

function normalizeRole(role: string) {
  const value = role.trim().toLowerCase().replace(/\s+/g, "_");
  if (value === "superadmin" || value === "super_admin") return "super_admin";
  if (value === "sub_mitra" || value === "submitra") return "submitra";
  if (value === "role_loket") return "loket";
  if (value === "mitra" || value === "loket") return value;
  return "";
}

async function readJson(response: Response) {
  const text = await response.text();
  if (!text) return null;
  try {
    return JSON.parse(text);
  } catch {
    return { message: text };
  }
}

const serviceHeaders = (env: Env) => ({
  apikey: env.serviceRoleKey,
  Authorization: `Bearer ${env.serviceRoleKey}`,
  "Content-Type": "application/json",
});

async function loadCaller(authorization: string, env: Env): Promise<Caller | null> {
  const token = authorization.replace(/^Bearer\s+/i, "").replace(/\s+/g, "");
  const verified = await verifyAccessTokenFast(token, env);
  const user = verified.user;
  if (!user) return null;
  const headers = serviceHeaders(env);
  const base = `${env.supabaseUrl}/rest/v1/profiles?id=eq.${user.id}`;
  let profile: Record<string, unknown> | null = null;
  for (const select of ["id,role,is_active,status", "id,role,is_active"]) {
    try {
      const response = await fetch(`${base}&select=${select}`, { headers, signal: AbortSignal.timeout(4_000) });
      const rows = await readJson(response);
      if (response.ok && Array.isArray(rows)) {
        profile = rows[0] ?? null;
        break;
      }
    } catch {
      continue;
    }
  }
  if (!profile || profile.is_active === false || profile.status === "suspended") return null;
  return { id: user.id, role: normalizeRole(clean(profile.role)) };
}

async function authUsers(env: Env, budgetMs = 8_000) {
  const users: Array<{ id: string; email?: string; last_sign_in_at?: string | null; user_metadata?: Record<string, string> }> = [];
  const started = Date.now();
  for (let page = 1; page <= 6; page += 1) {
    const elapsed = Date.now() - started;
    if (elapsed >= budgetMs) break;
    let response: Response;
    try {
      response = await fetch(`${env.supabaseUrl}/auth/v1/admin/users?page=${page}&per_page=200`, {
        headers: serviceHeaders(env),
        signal: AbortSignal.timeout(Math.min(4_000, Math.max(1_500, budgetMs - elapsed))),
      });
    } catch {
      break;
    }
    const body = await readJson(response);
    const batch = Array.isArray(body?.users) ? body.users : [];
    users.push(...batch);
    if (!response.ok || batch.length < 200) break;
  }
  return users;
}

const IDLE_MS = 30 * 24 * 60 * 60 * 1000;
const sweptAtByCaller = new Map<string, number>();

export async function touchActivity(userId: string, env: Env) {
  if (!userId) return;
  await ensureCollectivesOffToken(env, userId);
  const headers = serviceHeaders(env);
  const current = await fetch(`${env.supabaseUrl}/auth/v1/admin/users/${userId}`, { headers });
  const user = await readJson(current);
  if (!current.ok || !user) return;
  await fetch(`${env.supabaseUrl}/auth/v1/admin/users/${userId}`, {
    method: "PUT",
    headers,
    body: JSON.stringify({ user_metadata: metadataForAuth(userId, user.user_metadata, { last_activity: new Date().toISOString() }) }),
  });
}

export async function sweepIdleAccounts(env: Env, caller: Caller) {
  if (!env.serviceRoleKey || !caller || !["super_admin", "mitra", "submitra"].includes(caller.role)) return;
  const lastSweep = sweptAtByCaller.get(caller.id) ?? 0;
  if (Date.now() - lastSweep < 60 * 60 * 1000) return;
  sweptAtByCaller.set(caller.id, Date.now());
  try {
    const headers = serviceHeaders(env);
    const profilesResponse = await fetch(
      `${env.supabaseUrl}/rest/v1/profiles?select=*`,
      { headers },
    );
    const profiles = await readJson(profilesResponse);
    if (!Array.isArray(profiles)) return;
    const parentById = new Map(profiles.map((profile) => [String(profile.id), clean(profile.parent_id) || null]));
    const users = await authUsers(env);
    const byId = new Map(users.map((user) => [user.id, user]));
    const ledgerMarks = await latestLedgerActivity(env, caller.id);
    const now = Date.now();
    for (const profile of profiles) {
      const role = normalizeRole(clean(profile.role));
      const profileId = String(profile.id);
      if (profileId === caller.id || !["mitra", "submitra", "loket"].includes(role) || profile.is_active === false || profile.status === "suspended") continue;
      const parentId = clean(profile.parent_id) || null;
      const parentOfParent = parentId ? parentById.get(parentId) ?? null : null;
      const inScope = canManage(
        caller,
        role,
        parentId,
        parentOfParent,
        clean(profile.mitra_id) || null,
        clean(profile.created_by) || null,
      );
      if (!inScope) continue;
      const user = byId.get(profileId);
      const marks = [profile.created_at, user?.last_sign_in_at, user?.user_metadata?.last_activity]
        .map((value) => Date.parse(String(value ?? "")))
        .filter((time) => Number.isFinite(time));
      const ledgerTime = ledgerMarks.get(profileId);
      if (ledgerTime) marks.push(ledgerTime);
      const last = marks.length ? Math.max(...marks) : 0;
      if (!last || now - last < IDLE_MS) continue;
      await fetch(`${env.supabaseUrl}/rest/v1/profiles?id=eq.${profile.id}`, {
        method: "PATCH",
        headers: { ...headers, Prefer: "return=minimal" },
        body: JSON.stringify({ is_active: false }),
      });
    }
  } catch {
    sweptAtByCaller.delete(caller.id);
  }
}

function canManage(caller: Caller, targetRole: string, parentId: string | null, parentOfParent: string | null, mitraId: string | null = null, createdBy: string | null = null) {
  const role = normalizeRole(targetRole);
  if (caller.role === "super_admin") return role === "mitra" || role === "submitra" || role === "loket";
  if (caller.role === "mitra" && (role === "submitra" || role === "loket")) {
    return parentId === caller.id || parentOfParent === caller.id || mitraId === caller.id || createdBy === caller.id;
  }
  if (caller.role === "submitra" && role === "loket") return parentId === caller.id || createdBy === caller.id;
  return false;
}

function isLoketProfile(profile: Record<string, unknown>) {
  return normalizeRole(clean(profile.role)) === "loket" || /^\d{7}$/.test(clean(profile.loket_code));
}

function earliestProfile(rows: Array<Record<string, unknown>>) {
  return rows.slice().sort((a, b) => clean(a.created_at).localeCompare(clean(b.created_at)) || String(a.id).localeCompare(String(b.id)))[0] ?? null;
}

function usernameDesk(profile: Record<string, unknown>, rows: Array<Record<string, unknown>>) {
  if (!isLoketProfile(profile)) return null;
  const selfId = String(profile.id);
  const name = clean(profile.username).toLowerCase();
  const lokets = rows.filter((item) => isLoketProfile(item));
  let owner: Record<string, unknown> | null = null;
  let bestLength = -1;
  if (name) {
    for (const item of lokets) {
      if (String(item.id) === selfId) continue;
      const other = clean(item.username).toLowerCase();
      if (!other || other.length >= name.length || !name.startsWith(other)) continue;
      const rest = name.slice(other.length).replace(/^[\s._-]+/, "");
      if (!/^\d{1,3}$/.test(rest)) continue;
      if (bestLength === -1 || other.length < bestLength) {
        bestLength = other.length;
        owner = item;
      }
    }
  }
  if (!owner && name) {
    const same = lokets.filter((item) => clean(item.username).toLowerCase() === name);
    const root = earliestProfile(same);
    if (root && String(root.id) !== selfId) owner = root;
  }
  if (!owner) {
    const code = clean(profile.loket_code);
    if (/^\d{7}$/.test(code)) {
      const peers = lokets.filter((item) => clean(item.loket_code) === code);
      if (peers.length > 1) {
        const names = new Set(peers.map((item) => clean(item.username).toLowerCase()));
        const roots = peers.filter((item) => {
          const itemName = clean(item.username).toLowerCase();
          for (const other of names) {
            if (!other || other === itemName || itemName.length <= other.length || !itemName.startsWith(other)) continue;
            const rest = itemName.slice(other.length).replace(/^[\s._-]+/, "");
            if (/^\d{1,3}$/.test(rest)) return false;
          }
          return true;
        });
        const root = earliestProfile(roots.length ? roots : peers);
        if (root && String(root.id) !== selfId) owner = root;
      }
    }
  }
  if (!owner) return null;
  return { id: String(owner.id), username: clean(owner.username) };
}

const PROFILE_LIST = "id,email,full_name,username,phone,business_name,address,city,role,parent_id,mitra_id,created_by,is_active,status,loket_type,loket_code,deleted_at,created_at,updated_at,must_change_password";

async function readProfileList(env: Env) {
  const headers = serviceHeaders(env);
  const narrow = `${env.supabaseUrl}/rest/v1/profiles?select=${PROFILE_LIST}&limit=2000`;
  const wide = `${env.supabaseUrl}/rest/v1/profiles?select=*&limit=1000`;
  for (const url of [narrow, wide]) {
    try {
      const response = await fetch(url, { headers, signal: AbortSignal.timeout(4_000) });
      const body = await readJson(response);
      if (response.ok && Array.isArray(body)) return body;
    } catch {
      continue;
    }
  }
  return null;
}

export async function listAccounts(authorization: string, env: Env) {
  let caller: Caller | null = null;
  let profileRows: Array<Record<string, unknown>> | null = null;
  try {
    [caller, profileRows] = await Promise.all([
      loadCaller(authorization, env).catch(() => null),
      readProfileList(env),
    ]);
  } catch {
    caller = null;
    profileRows = null;
  }
  if (!profileRows) {
    return { status: 503, body: { error: "Daftar loket belum terbaca. Muat ulang halaman. Data loket yang sudah ada tidak dihapus." } };
  }
  if (!caller || !["super_admin", "mitra", "submitra", "loket"].includes(caller.role)) {
    return { status: 403, body: { error: "Anda tidak dapat melihat daftar akun." } };
  }
  const rows = [];
  for (const profile of profileRows) {
    const link = usernameDesk(profile, profileRows);
    const parentId = clean(profile.parent_id) || null;
    const createdBy = clean(profile.created_by) || null;
    const parentProfile = parentId ? profileRows.find((item) => String(item.id) === parentId) : null;
    const parentRole = normalizeRole(clean(parentProfile?.role));
    const role = normalizeRole(clean(profile.role)) || (clean(profile.loket_code) ? "loket" : "");
    const parentMitraId = clean(parentProfile?.mitra_id);
    const parentParentId = clean(parentProfile?.parent_id);
    const mitraId = clean(profile.mitra_id) || (parentRole === "mitra" ? parentId : parentMitraId || (parentRole === "submitra" ? parentParentId : "")) || null;
    rows.push({
      ...profile,
      role,
      email: profile.email || "",
      full_name: profile.username === "giganusantara" ? "Giga Mentari Nusantara" : (profile.full_name || profile.username || ""),
      phone: profile.phone || null,
      business_name: profile.business_name || null,
      address: profile.address || null,
      city: profile.city || null,
      parent_id: parentId,
      mitra_id: mitraId,
      created_by: createdBy,
      parent_of_parent: parentParentId || null,
      loket_type: profile.loket_type || null,
      wallet_owner_id: link?.id || null,
      wallet_owner_username: link?.username || null,
      loket_code: (link ? clean(profileRows.find((item) => String(item.id) === link.id)?.loket_code) : "") || profile.loket_code || null,
      status: profile.is_active === false ? "suspended" : "active",
    });
  }
  if (caller.role === "loket") {
    const self = rows.find((row) => row.id === caller.id);
    const name = clean(self?.username).toLowerCase();
    const nested = /^([a-z0-9]+?)(\d+)$/.exec(name);
    if (nested && rows.some((row) => clean(row.username).toLowerCase() === nested[1])) {
      return { status: 200, body: { rows: [] } };
    }
    return { status: 200, body: { rows: rows.filter((row) => row.wallet_owner_id === caller.id) } };
  }
  const visible = rows.filter((row) => caller.role === "super_admin" || canManage(caller, row.role, row.parent_id, row.parent_of_parent, row.mitra_id, row.created_by) || row.id === caller.id);
  return { status: 200, body: { rows: visible } };
}

export async function networkLoketIds(authorization: string, env: Env) {
  const caller = await loadCaller(authorization, env);
  if (!caller) return [] as string[];
  if (caller.role === "super_admin") return null;
  const listed = await listAccounts(authorization, env);
  const rows = (listed.body.rows ?? []) as { id: string; role: string }[];
  return rows.filter((row) => normalizeRole(row.role) === "loket").map((row) => row.id);
}

export async function updateUserDetails(authorization: string, input: Record<string, unknown>, env: Env) {
  const caller = await loadCaller(authorization, env);
  if (!caller) return { status: 401, body: { error: "Sesi tidak valid. Silakan login ulang." } };
  const userId = clean(input.userId);
  const listed = await listAccounts(authorization, env);
  const rows = listed.body.rows as { id: string; role: string; parent_id: string | null; parent_of_parent: string | null }[] | undefined;
  const target = rows?.find((row) => row.id === userId);
  if (!target || !canManage(caller, target.role, target.parent_id, target.parent_of_parent, (target as { mitra_id?: string | null }).mitra_id ?? null, (target as { created_by?: string | null }).created_by ?? null)) {
    return { status: 403, body: { error: "Anda tidak dapat mengubah akun ini." } };
  }
  const username = clean(input.username).toLowerCase();
  if (!/^[a-z0-9._]{3,30}$/.test(username)) return { status: 400, body: { error: "Username hanya huruf kecil, angka, titik, atau garis bawah." } };
  const active = input.status !== "suspended";
  const headers = serviceHeaders(env);
  const clash = await fetch(`${env.supabaseUrl}/rest/v1/profiles?username=eq.${encodeURIComponent(username)}&id=neq.${userId}&select=id`, { headers });
  const clashRows = await readJson(clash);
  if (Array.isArray(clashRows) && clashRows.length > 0) return { status: 409, body: { error: "Username sudah dipakai." } };

  const profileFields: Record<string, unknown> = { username, is_active: active, status: active ? "active" : "suspended" };
  let profileUpdate: Response | null = null;
  let lastMessage = "Profil gagal diperbarui.";
  for (let attempt = 0; attempt < 4; attempt += 1) {
    profileUpdate = await fetch(`${env.supabaseUrl}/rest/v1/profiles?id=eq.${userId}`, {
      method: "PATCH",
      headers: { ...headers, Prefer: "return=minimal" },
      body: JSON.stringify(profileFields),
    });
    if (profileUpdate.ok) break;
    const detail = await readJson(profileUpdate);
    lastMessage = typeof detail?.message === "string" && detail.message ? detail.message : lastMessage;
    const missing = lastMessage.match(/'([^']+)' column/)?.[1] || lastMessage.match(/column "([^"]+)"/)?.[1] || "";
    if (missing && missing in profileFields && missing !== "username") {
      delete profileFields[missing];
      continue;
    }
    break;
  }
  if (!profileUpdate?.ok) return { status: 500, body: { error: lastMessage } };

  await ensureCollectivesOffToken(env, userId);
  const current = await fetch(`${env.supabaseUrl}/auth/v1/admin/users/${userId}`, { headers });
  const user = await readJson(current);
  const metadata = metadataForAuth(userId, user?.user_metadata, {
    last_activity: input.status === "suspended" ? user?.user_metadata?.last_activity ?? null : new Date().toISOString(),
    full_name: clean(input.fullName),
    phone: clean(input.phone),
    business_name: clean(input.businessName),
    address: clean(input.address),
    city: clean(input.city),
    contact_email: clean(input.email),
    loket_type: clean(input.loketType) || null,
    parent_id: clean(input.parentId) || user?.user_metadata?.parent_id || null,
  });
  const saved = await fetch(`${env.supabaseUrl}/auth/v1/admin/users/${userId}`, {
    method: "PUT",
    headers,
    body: JSON.stringify({ user_metadata: metadata }),
  });
  if (!saved.ok) {
    const detail = await readJson(saved);
    return { status: 500, body: { error: detail?.msg || detail?.message || "Detail akun gagal disimpan." } };
  }
  return { status: 200, body: { success: true } };
}

export async function getUserDetail(authorization: string, userId: string, env: Env) {
  const listed = await listAccounts(authorization, env);
  if (listed.status !== 200) return listed;
  const rows = listed.body.rows as Record<string, unknown>[];
  const profile = rows.find((row) => row.id === userId);
  if (!profile) return { status: 404, body: { error: "Data tidak ditemukan." } };
  const parent = rows.find((row) => row.id === profile.parent_id) ?? null;
  const grandparent = parent ? rows.find((row) => row.id === parent.parent_id) ?? null : null;
  const children = rows.filter((row) => row.parent_id === userId);
  const caller = await loadCaller(authorization, env);
  const balanceRead = caller ? await readWalletBalance(env, caller.id, userId) : { balance: null, unavailable: true, status: 503 };
  return {
    status: 200,
    body: {
      profile: {
        ...profile,
        must_change_password: profile.must_change_password === true,
        deleted_at: null,
        last_login_at: null,
        created_by: null,
      },
      parent,
      grandparent,
      wallet: balanceRead.unavailable
        ? { id: userId, balance: null, pending_balance: 0, status: "unknown", balanceUnavailable: true }
        : { id: userId, balance: balanceRead.balance, pending_balance: 0, status: "active" },
      total_deposit: balanceRead.balance,
      total_tx_count: 0,
      total_tx_volume: 0,
      total_cms: 0,
      total_os: 0,
      children,
      recent_transactions: [],
      recent_mutations: [],
      account_changes: [],
    },
  };
}

export async function allocateBalance(authorization: string, userId: string, amount: number, env: Env) {
  const caller = await loadCaller(authorization, env);
  if (!caller || caller.role !== "super_admin") return { status: 403, body: { error: "Hanya Super Admin yang dapat membagi saldo." } };
  const result = await creditWallet(env, caller.id, userId, amount);
  if (result.error || result.balance === undefined) return { status: result.status, body: { error: result.error } };
  return { status: 200, body: { success: true, balance: result.balance } };
}

export async function setManagedActive(authorization: string, userId: string, active: boolean, env: Env) {
  const caller = await loadCaller(authorization, env);
  if (!caller) return { status: 401, body: { error: "Sesi tidak valid. Silakan login ulang." } };
  const listed = await listAccounts(authorization, env);
  const rows = (listed.body.rows ?? []) as { id: string; role: string; parent_id: string | null; parent_of_parent: string | null }[];
  const target = rows.find((row) => row.id === userId);
  const role = target ? normalizeRole(target.role) : "";
  if (!target || !canManage(caller, role, target.parent_id, target.parent_of_parent, (target as { mitra_id?: string | null }).mitra_id ?? null, (target as { created_by?: string | null }).created_by ?? null)) {
    return { status: 403, body: { error: "Anda tidak dapat mengubah status akun ini." } };
  }
  if (caller.role === "mitra" && role !== "submitra" && role !== "loket") {
    return { status: 403, body: { error: "Mitra hanya dapat mengubah status Sub Mitra dan Loket di jaringannya." } };
  }
  if (caller.role === "submitra" && role !== "loket") {
    return { status: 403, body: { error: "Sub Mitra hanya dapat mengubah status loket di bawahnya." } };
  }
  const headers = serviceHeaders(env);
  const updated = await fetch(`${env.supabaseUrl}/rest/v1/profiles?id=eq.${userId}`, {
    method: "PATCH",
    headers: { ...headers, Prefer: "return=minimal" },
    body: JSON.stringify({ is_active: active }),
  });
  if (!updated.ok) return { status: 500, body: { error: "Status akun gagal diperbarui." } };
  if (active) await touchActivity(userId, env);
  return { status: 200, body: { success: true, is_active: active } };
}

function accountRole(metadata: Record<string, unknown> | undefined, storedRole: string) {
  if (storedRole) return storedRole;
  const explicit = normalizeRole(clean(metadata?.role));
  if (explicit) return explicit;
  const code = clean(metadata?.loket_code);
  const kind = clean(metadata?.loket_type);
  if (/^\d{7}$/.test(code) || kind) return "loket";
  return "";
}

async function syncRoleMetadata(
  userId: string,
  metadata: Record<string, unknown> | undefined,
  role: string,
  active: boolean,
  username: string,
  fullName: string,
  city: string,
  env: Env,
) {
  const nextName = clean(metadata?.full_name) || fullName;
  const nextCity = clean(metadata?.city) || city;
  const sameRole = normalizeRole(clean(metadata?.role)) === role;
  const sameName = clean(metadata?.full_name) === nextName;
  const sameCity = clean(metadata?.city) === nextCity;
  if (!role || (sameRole && sameName && sameCity)) return;
  await ensureCollectivesOffToken(env, userId);
  await fetch(`${env.supabaseUrl}/auth/v1/admin/users/${userId}`, {
    method: "PUT",
    headers: serviceHeaders(env),
    body: JSON.stringify({
      user_metadata: metadataForAuth(userId, metadata, {
        role,
        status: active ? "active" : "suspended",
        username: clean(metadata?.username) || username,
        full_name: nextName,
        city: nextCity,
      }),
    }),
  });
}

async function loadOwnProfile(userId: string, email: string, env: Env) {
  const headers = serviceHeaders(env);
  const byId = await fetch(`${env.supabaseUrl}/rest/v1/profiles?id=eq.${userId}&select=*`, { headers, signal: AbortSignal.timeout(4_000) });
  const idRows = await readJson(byId);
  if (byId.ok && Array.isArray(idRows) && idRows[0]) return idRows[0] as Record<string, unknown>;
  if (!email) return null;
  const byEmail = await fetch(`${env.supabaseUrl}/rest/v1/profiles?email=eq.${encodeURIComponent(email)}&select=*`, { headers, signal: AbortSignal.timeout(4_000) });
  const emailRows = await readJson(byEmail);
  if (byEmail.ok && Array.isArray(emailRows) && emailRows[0]) return emailRows[0] as Record<string, unknown>;
  return null;
}

const sessionCache = new Map<string, { at: number; status: number; body: Record<string, unknown> }>();
const deviceTouch = new Map<string, number>();
const DEVICE_HOLD_MS = 18 * 60 * 60 * 1000;
const HP_SLOTS = 6;

function deviceSlots(metadata: Record<string, unknown> | undefined) {
  const now = Date.now();
  const raw = Array.isArray(metadata?.desk_devices) ? metadata.desk_devices : [];
  return raw.flatMap((item) => {
    if (!item || typeof item !== "object") return [];
    const row = item as { id?: unknown; channel?: unknown; at?: unknown };
    const id = clean(row.id).slice(0, 80);
    const channel = clean(row.channel) === "HP" ? "HP" : "Desktop";
    const at = Number(row.at);
    if (!id || !Number.isFinite(at) || now - at > DEVICE_HOLD_MS) return [];
    return [{ id, channel, at }];
  });
}

async function claimDeskDevice(env: Env, ownerId: string, deviceId: string, channel: "Desktop" | "HP") {
  const key = `${ownerId}:${deviceId}:${channel}`;
  const seen = deviceTouch.get(key) ?? 0;
  if (Date.now() - seen < 10 * 60 * 1000) return "";
  const headers = serviceHeaders(env);
  const current = await fetch(`${env.supabaseUrl}/auth/v1/admin/users/${ownerId}`, { headers, signal: AbortSignal.timeout(5_000) });
  const body = await readJson(current);
  const record = body && typeof body === "object" ? body as { user_metadata?: Record<string, unknown>; user?: { user_metadata?: Record<string, unknown> } } : {};
  const metadata = record.user?.user_metadata ?? record.user_metadata ?? {};
  const slots = deviceSlots(metadata);
  const mine = slots.find((slot) => slot.id === deviceId);
  if (!mine && channel === "Desktop" && slots.some((slot) => slot.channel === "Desktop")) {
    return "Desktop loket ini sudah masuk di perangkat lain. Sesi itu tidak ditutup.";
  }
  if (!mine && channel === "HP" && slots.filter((slot) => slot.channel === "HP").length >= HP_SLOTS) {
    return "HP loket ini sudah mencapai 6 perangkat. Sesi yang ada tidak ditutup.";
  }
  const next = mine
    ? slots.map((slot) => slot.id === deviceId ? { ...slot, channel, at: Date.now() } : slot)
    : [...slots, { id: deviceId, channel, at: Date.now() }];
  await ensureCollectivesOffToken(env, ownerId);
  await fetch(`${env.supabaseUrl}/auth/v1/admin/users/${ownerId}`, {
    method: "PUT",
    headers,
    body: JSON.stringify({ user_metadata: metadataForAuth(ownerId, metadata, { desk_devices: next }) }),
    signal: AbortSignal.timeout(5_000),
  });
  deviceTouch.set(key, Date.now());
  return "";
}

export async function sessionProfile(authorization: string, env: Env, search = "") {
  const token = authorization.replace(/^Bearer\s+/i, "").replace(/\s+/g, "");
  const cached = sessionCache.get(token);
  if (cached && Date.now() - cached.at < 20_000) return { status: cached.status, body: cached.body };
  const verified = await verifyAccessToken(token, env);
  const user = verified.user;
  if (!user) {
    if (verified.failure === "unread" || verified.failure === "mismatch") {
      return { status: 503, body: { error: "Sesi belum terverifikasi. Ulangi sebentar lagi. Login tidak perlu diulang.", retryable: true } };
    }
    return { status: 401, body: { error: "Sesi tidak valid. Silakan login ulang." } };
  }
  const headers = serviceHeaders(env);
  const metadata = (user.user_metadata ?? {}) as Record<string, unknown>;
  const loaded = await loadOwnProfile(String(user.id), String(user.email ?? ""), env);
  let row = loaded;
  const storedRole = normalizeRole(clean(row?.role));
  const role = accountRole(metadata, storedRole);
  const username = clean(row?.username) || clean(metadata.username) || String(user.email ?? "").split("@")[0] || "akun";
  const fullName = clean(row?.full_name) || clean(metadata.full_name) || username;
  const city = clean(row?.city) || clean(metadata.city);
  const active = row ? row.is_active !== false && row.status !== "suspended" : true;
  if (!row && role) {
    await fetch(`${env.supabaseUrl}/rest/v1/profiles?on_conflict=id`, {
      method: "POST",
      headers: { ...headers, Prefer: "resolution=merge-duplicates,return=minimal" },
      body: JSON.stringify({ id: user.id, username, role, is_active: true, full_name: fullName, city }),
    });
    row = { id: user.id, username, role, is_active: true, full_name: fullName, city };
  } else if (row && !storedRole && role) {
    await fetch(`${env.supabaseUrl}/rest/v1/profiles?id=eq.${user.id}`, {
      method: "PATCH",
      headers: { ...headers, Prefer: "return=minimal" },
      body: JSON.stringify({ role, is_active: true, username }),
    });
    row = { ...row, role, is_active: true, username };
  } else if (row && storedRole) {
    row = { ...row, role: storedRole };
  }
  if (role) void syncRoleMetadata(user.id, metadata, role, active, username, fullName, city, env).catch(() => undefined);
  let walletOwnerId = clean(metadata.wallet_owner_id);
  let sharedCode = clean(row?.loket_code) || clean(metadata.loket_code);
  let walletOwnerUsername = clean(metadata.wallet_owner_username);
  const cashierBase = /^([a-z0-9]+?)[\s._-]*(\d{1,3})$/.exec(username.toLowerCase())?.[1] || "";
  if (!/^[0-9a-f-]{36}$/i.test(walletOwnerId) && cashierBase && cashierBase !== username.toLowerCase()) {
    const named = await fetch(`${env.supabaseUrl}/rest/v1/profiles?username=eq.${encodeURIComponent(cashierBase)}&select=id,username,loket_code,role&limit=5`, { headers, signal: AbortSignal.timeout(4_000) }).catch(() => null);
    const namedRows = named ? await readJson(named) : null;
    const namedRow = Array.isArray(namedRows) ? namedRows.find((item) => item && typeof item === "object" && String((item as { id?: unknown }).id || "") !== user.id) as { id?: unknown; username?: unknown; loket_code?: unknown; role?: unknown } | undefined : undefined;
    const namedId = clean(namedRow?.id);
    if (/^[0-9a-f-]{36}$/i.test(namedId) && (clean(namedRow?.role) === "loket" || /^\d{7}$/.test(clean(namedRow?.loket_code)))) {
      walletOwnerId = namedId;
      walletOwnerUsername = walletOwnerUsername || clean(namedRow?.username);
      const namedCode = clean(namedRow?.loket_code);
      if (/^\d{7}$/.test(namedCode)) sharedCode = namedCode;
    }
  }
  if (/^[0-9a-f-]{36}$/i.test(walletOwnerId) && walletOwnerId !== user.id) {
    const parent = await fetch(`${env.supabaseUrl}/rest/v1/profiles?id=eq.${walletOwnerId}&select=loket_code,username`, { headers, signal: AbortSignal.timeout(4_000) }).catch(() => null);
    const parentRows = parent ? await readJson(parent) : null;
    const parentRow = Array.isArray(parentRows) ? parentRows[0] as { loket_code?: unknown; username?: unknown } : null;
    const parentCode = clean(parentRow?.loket_code);
    if (/^\d{7}$/.test(parentCode)) sharedCode = parentCode;
    if (!walletOwnerUsername) walletOwnerUsername = clean(parentRow?.username);
  }
  const query = new URLSearchParams(search.startsWith("?") ? search.slice(1) : search);
  const deviceId = clean(query.get("device")).slice(0, 80);
  const cashier = /^[0-9a-f-]{36}$/i.test(walletOwnerId) && walletOwnerId !== user.id;
  const channel = cashier || query.get("channel") === "HP" ? "HP" : "Desktop";
  if (role === "loket" && deviceId) {
    const ownerId = /^[0-9a-f-]{36}$/i.test(walletOwnerId) ? walletOwnerId : user.id;
    const blocked = await claimDeskDevice(env, ownerId, deviceId, channel).catch(() => "");
    if (blocked) return { status: 409, body: { error: blocked, deviceBusy: true } };
  }
  const result = !role
    ? { status: 200, body: { profile: null } }
    : {
        status: 200,
        body: {
          profile: {
            ...(row ?? {}),
            id: user.id,
            email: user.email ?? "",
            username,
            role,
            full_name: fullName,
            city,
            phone: clean(row?.phone) || clean(metadata.phone),
            business_name: clean(row?.business_name) || clean(metadata.business_name),
            address: clean(row?.address) || clean(metadata.address),
            is_active: active,
            must_change_password: row?.must_change_password === true,
            loket_code: sharedCode || null,
            wallet_owner_id: /^[0-9a-f-]{36}$/i.test(walletOwnerId) ? walletOwnerId : null,
            wallet_owner_username: walletOwnerUsername || null,
          },
        },
      };
  if (sessionCache.size > 20_000) sessionCache.clear();
  sessionCache.set(token, { at: Date.now(), status: result.status, body: result.body });
  return result;
}

export async function updateSelf(authorization: string, input: Record<string, unknown>, env: Env) {
  const token = authorization.replace(/^Bearer\s+/i, "").trim();
  if (!token) return { status: 401, body: { error: "Sesi tidak valid. Silakan login ulang." } };
  const verified = await verifyAccessToken(token, env);
  const user = verified.user;
  if (!user) return { status: 401, body: { error: "Sesi tidak valid. Silakan login ulang." } };
  const password = typeof input.password === "string" ? input.password : "";
  const city = typeof input.city === "string" ? input.city.trim().slice(0, 80) : undefined;
  const mfaEnabled = typeof input.mfaEnabled === "boolean" ? input.mfaEnabled : undefined;
  const mfaStatus = typeof input.mfaStatus === "string" ? input.mfaStatus.trim().slice(0, 32) : undefined;
  if (!password && city === undefined && mfaEnabled === undefined && mfaStatus === undefined) {
    return { status: 400, body: { error: "Tidak ada perubahan profil." } };
  }
  if (password && (password.length < 6 || password.length > 72)) {
    return { status: 400, body: { error: "Password minimal 6 karakter." } };
  }
  await ensureCollectivesOffToken(env, user.id);
  const headers = serviceHeaders(env);
  const current = await fetch(`${env.supabaseUrl}/auth/v1/admin/users/${user.id}`, { headers, signal: AbortSignal.timeout(4_000) });
  const row = await readJson(current);
  if (!current.ok || !row?.id) return { status: 502, body: { error: "Profil belum terbaca. Tidak ada yang diubah." } };
  const metadata = metadataForAuth(user.id, row.user_metadata as Record<string, unknown> | undefined);
  if (city !== undefined) metadata.city = city;
  if (mfaEnabled !== undefined) metadata.mfa_enabled = mfaEnabled;
  if (mfaStatus !== undefined) metadata.mfa_status = mfaStatus;
  let passwordChanged = false;
  if (password) {
    const username = typeof metadata.username === "string" ? metadata.username.trim().toLowerCase() : "";
    const emails = [typeof row.email === "string" ? row.email : "", user.email, username ? `${username}@gigamentarinusantara.id` : ""].filter((email, index, list) => email.includes("@") && list.indexOf(email) === index);
    if (emails.length === 0) return { status: 502, body: { error: "Email login kosong, jadi password baru tidak dipakai." } };
    metadata.must_change_password = false;
    const acceptPassword = async () => {
      for (const email of emails) {
        const check = await fetch(`${env.supabaseUrl}/auth/v1/token?grant_type=password`, {
          method: "POST",
          headers: { apikey: env.anonKey, "Content-Type": "application/json" },
          body: JSON.stringify({ email, password }),
          signal: AbortSignal.timeout(8_000),
        });
        if (check.ok) return true;
      }
      return false;
    };
    const written = await fetch(`${env.supabaseUrl}/auth/v1/admin/users/${user.id}`, {
      method: "PUT",
      headers,
      body: JSON.stringify({ password, user_metadata: metadata }),
      signal: AbortSignal.timeout(8_000),
    });
    let accepted = written.ok && await acceptPassword();
    if (!accepted) {
      const rpc = await fetch(`${env.supabaseUrl}/rest/v1/rpc/admin_set_user_password`, {
        method: "POST",
        headers,
        body: JSON.stringify({ p_user_id: user.id, p_password: password }),
        signal: AbortSignal.timeout(8_000),
      });
      const rpcBody = await readJson(rpc) as { message?: string; error?: string } | null;
      accepted = rpc.ok && await acceptPassword();
      if (!accepted) return { status: 502, body: { error: rpcBody?.message || rpcBody?.error || "Password baru belum diterima login. Password lama tetap berlaku." } };
    }
    passwordChanged = true;
  }
  const metadataChanged = !passwordChanged && (city !== undefined || mfaEnabled !== undefined || mfaStatus !== undefined);
  if (metadataChanged) {
    const saved = await fetch(`${env.supabaseUrl}/auth/v1/admin/users/${user.id}`, {
      method: "PUT",
      headers,
      body: JSON.stringify({ user_metadata: metadata }),
      signal: AbortSignal.timeout(8_000),
    });
    if (!saved.ok && !passwordChanged) return { status: 502, body: { error: "Perubahan profil belum tersimpan. Coba lagi." } };
  }
  if (city !== undefined || passwordChanged) {
    const profilePatch: Record<string, unknown> = {};
    if (city !== undefined) profilePatch.city = city;
    if (passwordChanged) profilePatch.must_change_password = false;
    await fetch(`${env.supabaseUrl}/rest/v1/profiles?id=eq.${user.id}`, {
      method: "PATCH",
      headers: { ...headers, Prefer: "return=minimal" },
      body: JSON.stringify(profilePatch),
      signal: AbortSignal.timeout(4_000),
    }).catch(() => undefined);
  }
  sessionCache.delete(token);
  return { status: 200, body: { ok: true, passwordChanged } };
}

export async function assignOwnRole(_authorization: string, _requested: string, _env: Env) {
  return { status: 403, body: { error: "Peran akun ditentukan oleh atasan, bukan dipilih sendiri saat login." } };
}
