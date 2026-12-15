import { readDotEnv, sendAccountEmail, sendPasswordEmail } from "./mail";
import { codeFromMetadata, listAuthUsers, makeLoketCode } from "./loketCode";
import { ensureCollectivesOffToken, metadataForAuth, verifyAccessToken } from "./sessionToken";

export interface CreateAccountInput {
  role: string;
  fullName: string;
  email?: string;
  phone?: string;
  businessName?: string;
  address?: string;
  city?: string;
  status?: string;
  parentId?: string;
  loketType?: string;
  handsetOf?: string;
}

export interface CreateAccountResult {
  success: true;
  user_id: string;
  username: string;
  temp_password: string;
  email_sent: boolean;
  email_error: string | null;
  loket_code: string | null;
  must_change_password: true;
  mfa_required: boolean;
  account: Record<string, unknown>;
}

interface Env {
  supabaseUrl: string;
  anonKey: string;
  serviceRoleKey: string;
  resendApiKey?: string;
  emailFrom?: string;
  senderName?: string;
  senderEmail?: string;
  supportEmail?: string;
}

const ALLOWED: Record<string, string[]> = {
  super_admin: ["mitra", "loket"],
  mitra: ["submitra", "loket"],
  submitra: ["loket"],
};

function clean(value: unknown) {
  return typeof value === "string" ? value.trim() : "";
}

function normalizeRole(role: string) {
  const value = role.trim().toLowerCase().replace(/\s+/g, "_");
  if (value === "superadmin" || value === "super_admin") return "super_admin";
  if (value === "sub_mitra" || value === "submitra") return "submitra";
  if (value === "mitra" || value === "loket" || value === "role_loket") return value === "role_loket" ? "loket" : value;
  return "";
}

function authMeta(body: unknown) {
  if (!body || typeof body !== "object") return {} as Record<string, unknown>;
  const record = body as { user?: { user_metadata?: Record<string, unknown> }; user_metadata?: Record<string, unknown> };
  return record.user?.user_metadata ?? record.user_metadata ?? {};
}

function generatePassword() {
  const bytes = new Uint8Array(6);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (byte) => String(byte % 10)).join("");
}

export function usernameBase(fullName: string) {
  return fullName.toLowerCase().replace(/[^a-z0-9]/g, "").slice(0, 24) || "akun";
}

export function nextUsername(base: string, existing: string[]) {
  const taken = new Set(existing.map((name) => name.toLowerCase()));
  if (!taken.has(base)) return base;
  let number = 1;
  while (taken.has(`${base}${number}`)) number += 1;
  return `${base}${number}`;
}

function supabaseError(body: unknown) {
  if (!body || typeof body !== "object") return "Supabase tidak mengembalikan detail error.";
  const record = body as Record<string, unknown>;
  const nested = record.error && typeof record.error === "object" ? record.error as Record<string, unknown> : null;
  const parts = [
    record.message, record.msg, record.error_description, record.hint, record.details, record.code, record.error_code,
    nested?.message, nested?.msg,
    typeof record.error === "string" ? record.error : "",
  ].filter((value) => typeof value === "string" && value.trim());
  return parts.join(" | ") || JSON.stringify(body);
}

function columnName(message: string) {
  return message.match(/'([^']+)' column/)?.[1]
    || message.match(/column "([^"]+)"/)?.[1]
    || "";
}

function timedFetch(url: string, init: RequestInit, ms = 8_000) {
  return fetch(url, { ...init, signal: AbortSignal.timeout(ms) });
}

function serviceHeaders(env: Env, prefer?: string) {
  return {
    apikey: env.serviceRoleKey,
    Authorization: `Bearer ${env.serviceRoleKey}`,
    "Content-Type": "application/json",
    ...(prefer ? { Prefer: prefer } : {}),
  };
}

function firstRow(body: unknown) {
  if (Array.isArray(body)) return body[0] as Record<string, unknown> | undefined;
  if (body && typeof body === "object" && "id" in body) return body as Record<string, unknown>;
  return undefined;
}

async function saveProfile(env: Env, userId: string, fields: Record<string, unknown>) {
  const payload = { ...fields };
  let lastError = "Profil gagal disimpan.";
  for (let attempt = 0; attempt < 16; attempt += 1) {
    const listed = await fetch(`${env.supabaseUrl}/rest/v1/profiles?id=eq.${userId}&select=*`, { headers: serviceHeaders(env), signal: AbortSignal.timeout(8_000) });
    const rows = await readJson(listed);
    if (!listed.ok) {
      lastError = supabaseError(rows);
      const missing = columnName(lastError);
      if (missing && missing in payload) {
        delete payload[missing];
        continue;
      }
      return { ok: false as const, error: lastError };
    }
    const row = firstRow(rows);
    const write = async (method: "PATCH" | "POST", body: Record<string, unknown>) => {
      const url = method === "PATCH"
        ? `${env.supabaseUrl}/rest/v1/profiles?id=eq.${userId}`
        : `${env.supabaseUrl}/rest/v1/profiles`;
      return fetch(url, {
        method,
        headers: serviceHeaders(env, "return=representation"),
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(8_000),
      });
    };
    if (row) {
      const patch: Record<string, unknown> = {};
      for (const [key, value] of Object.entries(payload)) {
        if (key in row) patch[key] = value;
      }
      if (Object.keys(patch).length === 0) return { ok: true as const, row };
      const response = await write("PATCH", patch);
      const detail = await readJson(response);
      if (response.ok) return { ok: true as const, row: firstRow(detail) ?? { ...row, ...patch } };
      lastError = supabaseError(detail);
      const missing = columnName(lastError);
      if (missing && missing in payload) {
        delete payload[missing];
        continue;
      }
      console.error("Supabase profil gagal diperbarui:", lastError);
      return { ok: false as const, error: lastError };
    }
    const response = await write("POST", { id: userId, ...payload });
    const detail = await readJson(response);
    if (response.ok) return { ok: true as const, row: firstRow(detail) ?? { id: userId, ...payload } };
    lastError = supabaseError(detail);
    const missing = columnName(lastError);
    if ((missing && missing in payload) || /duplicate key|23505/i.test(lastError)) {
      if (missing) delete payload[missing];
      continue;
    }
    console.error("Supabase profil gagal disimpan:", lastError);
    return { ok: false as const, error: lastError };
  }
  return { ok: false as const, error: lastError };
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

async function signedCaller(authorization: string, env: { supabaseUrl: string; anonKey: string }) {
  const token = authorization.replace(/^Bearer\s+/i, "").replace(/\s+/g, "");
  if (!token) return null;
  const verified = await verifyAccessToken(token, env);
  return verified.user ? { id: verified.user.id } : null;
}

function nextHandsetNumber(base: string, names: string[]) {
  const pattern = new RegExp(`^${base}(\\d+)$`, "i");
  let max = 0;
  names.forEach((name) => {
    const match = pattern.exec(name.trim().toLowerCase());
    if (match) max = Math.max(max, Number(match[1]) || 0);
  });
  return max + 1;
}

export async function createHandsetAccount(authorization: string, deskId: string, env: Env) {
  const signed = await signedCaller(authorization, env);
  if (!signed?.id) return { status: 401, body: { error: "Sesi tidak valid. Silakan login ulang." } };
  if (!/^[0-9a-f-]{36}$/i.test(deskId)) return { status: 400, body: { error: "Loket induk tidak valid." } };
  const headers = serviceHeaders(env);
  let profileResponse: Response;
  let callerAuthResponse: Response;
  let deskAuthResponse: Response;
  try {
    [profileResponse, callerAuthResponse, deskAuthResponse] = await Promise.all([
      timedFetch(`${env.supabaseUrl}/rest/v1/profiles?id=in.(${signed.id},${deskId})&select=*`, { headers }),
      timedFetch(`${env.supabaseUrl}/auth/v1/admin/users/${signed.id}`, { headers }),
      timedFetch(`${env.supabaseUrl}/auth/v1/admin/users/${deskId}`, { headers }),
    ]);
  } catch {
    return { status: 504, body: { error: "Pembacaan loket induk terputus. Akun turunan tidak dibuat. Coba lagi." } };
  }
  const rows = await readJson(profileResponse);
  if (!profileResponse.ok) return { status: profileResponse.status || 502, body: { error: `Profil loket belum terbaca. ${supabaseError(rows)}` } };
  const caller = Array.isArray(rows) ? rows.find((row) => row.id === signed.id) : null;
  const desk = Array.isArray(rows) ? rows.find((row) => row.id === deskId) : null;
  const callerMeta = authMeta(await readJson(callerAuthResponse));
  const callerRole = normalizeRole(clean(caller?.role) || clean(callerMeta.role));
  const deskAuthBody = await readJson(deskAuthResponse);
  if (!deskAuthResponse.ok) return { status: deskAuthResponse.status || 502, body: { error: `Akun loket induk belum terbaca. ${supabaseError(deskAuthBody)}` } };
  const deskMeta = authMeta(deskAuthBody);
  const deskRole = normalizeRole(clean(desk?.role) || clean(deskMeta.role));
  const deskItself = callerRole === "loket" && signed.id === deskId && !clean(callerMeta.wallet_owner_id);
  if (!caller || caller.is_active === false || caller.status === "suspended" || (!["super_admin", "mitra", "submitra"].includes(callerRole) && !deskItself)) {
    return { status: 403, body: { error: "Akun Anda tidak aktif atau tidak berhak membuat kasir loket." } };
  }
  if (!desk || deskRole !== "loket") {
    return { status: 403, body: { error: "Akun turunan hanya dapat dibuat dari loket induk yang aktif." } };
  }
  if (clean(deskMeta.wallet_owner_id)) return { status: 400, body: { error: "Akun turunan tidak dapat dijadikan induk. Pilih loket utamanya." } };
  const parentId = clean(desk?.parent_id) || clean(deskMeta.parent_id);
  const mitraId = clean(desk?.mitra_id) || clean(deskMeta.mitra_id) || (callerRole === "mitra" ? signed.id : "");
  let parentOfParent = "";
  if (callerRole !== "super_admin" && parentId) {
    try {
      const parentProfile = await timedFetch(`${env.supabaseUrl}/rest/v1/profiles?id=eq.${parentId}&select=id,parent_id,mitra_id,role`, { headers });
      const parentRows = await readJson(parentProfile);
      const parent = Array.isArray(parentRows) ? parentRows[0] : null;
      parentOfParent = clean(parent?.parent_id);
      if (!parentOfParent) {
        const parentAuth = await timedFetch(`${env.supabaseUrl}/auth/v1/admin/users/${parentId}`, { headers });
        parentOfParent = clean(authMeta(await readJson(parentAuth)).parent_id);
      }
    } catch {
      return { status: 504, body: { error: "Jalur mitra loket induk belum terbaca. Akun turunan tidak dibuat." } };
    }
  }
  const allowed = callerRole === "super_admin"
    || deskItself
    || (callerRole === "mitra" && (parentId === signed.id || parentOfParent === signed.id || mitraId === signed.id))
    || (callerRole === "submitra" && parentId === signed.id);
  if (!allowed) return { status: 403, body: { error: "Anda hanya dapat membuat kasir untuk loket di jaringan Anda." } };

  const base = usernameBase(clean(deskMeta.username) || clean(desk?.username) || clean(deskMeta.full_name) || "loket");
  let listedRows: unknown = null;
  try {
    const listed = await timedFetch(`${env.supabaseUrl}/rest/v1/profiles?or=(username.eq.${encodeURIComponent(base)},username.like.${encodeURIComponent(base)}*)&select=username`, { headers });
    listedRows = await readJson(listed);
    if (!listed.ok) return { status: listed.status || 502, body: { error: `Nomor username berikutnya belum terbaca. ${supabaseError(listedRows)}` } };
  } catch {
    return { status: 504, body: { error: "Nomor username berikutnya belum terbaca. Akun turunan tidak dibuat." } };
  }
  const nameRows = Array.isArray(listedRows) ? listedRows as { username?: unknown }[] : [];
  const names = nameRows.map((row) => clean(row.username)).filter(Boolean);
  names.push(base);
  let number = nextHandsetNumber(base, names);
  if (number > 6) return { status: 409, body: { error: "Kasir HP loket ini sudah 6. Perangkat yang sudah masuk tidak dikeluarkan." } };
  let loketCode = clean(desk?.loket_code) || clean(deskMeta.loket_code);
  if (!/^\d{7}$/.test(loketCode)) {
    loketCode = makeLoketCode(new Set());
    await fetch(`${env.supabaseUrl}/rest/v1/profiles?id=eq.${deskId}`, {
      method: "PATCH",
      headers: { ...headers, Prefer: "return=minimal" },
      body: JSON.stringify({ loket_code: loketCode }),
      signal: AbortSignal.timeout(8_000),
    }).catch(() => undefined);
    await ensureCollectivesOffToken(env, deskId);
    await fetch(`${env.supabaseUrl}/auth/v1/admin/users/${deskId}`, {
      method: "PUT",
      headers,
      body: JSON.stringify({ user_metadata: metadataForAuth(deskId, deskMeta, { loket_code: loketCode }) }),
      signal: AbortSignal.timeout(8_000),
    }).catch(() => undefined);
  }
  const phone = clean(deskMeta.phone) || clean(desk?.phone) || "080000000000";
  const city = clean(deskMeta.city) || clean(desk?.city) || "Loket";
  const contact = clean(deskMeta.contact_email) || clean(desk?.email);
  const fullName = clean(deskMeta.full_name) || clean(desk?.full_name) || base;

  for (let attempt = 0; attempt < 12; attempt += 1) {
    if (number > 6) return { status: 409, body: { error: "Kasir HP loket ini sudah 6. Perangkat yang sudah masuk tidak dikeluarkan." } };
    const username = `${base}${number}`;
    const tempPassword = generatePassword();
    const loginEmail = `${username}@gigamentarinusantara.id`;
    let createdResponse: Response;
    try {
      createdResponse = await timedFetch(`${env.supabaseUrl}/auth/v1/admin/users`, {
      method: "POST",
      headers,
      body: JSON.stringify({
        email: loginEmail,
        password: tempPassword,
        email_confirm: true,
        user_metadata: {
          full_name: `${fullName} ${number}`,
          phone,
          city,
          contact_email: contact && !contact.endsWith("@gigamentarinusantara.id") ? contact : loginEmail,
          parent_id: parentId || null,
          mitra_id: mitraId || null,
          created_by: signed.id,
          role: "loket",
          status: "active",
          username,
          loket_type: clean(deskMeta.loket_type) || clean(desk?.loket_type) || "lainnya",
          loket_code: loketCode,
          wallet_owner_id: deskId,
          wallet_owner_username: base,
          mfa_enabled: false,
          mfa_status: "off",
          must_change_password: true,
        },
      }),
    }, 10_000);
    } catch {
      return { status: 504, body: { error: "Penyimpanan akun login terputus. Cek daftar loket induk sebelum mencoba lagi." } };
    }
    const created = await readJson(createdResponse);
    const userId = created?.id ?? created?.user?.id;
    if (!createdResponse.ok || !userId) {
      const message = supabaseError(created);
      if (/already|duplicate|registered/i.test(message)) {
        number += 1;
        continue;
      }
      return { status: createdResponse.status || 500, body: { error: `Akun turunan belum tersimpan di database. ${message}` } };
    }
    const savedProfile = await saveProfile(env, userId, {
      username,
      role: "loket",
      is_active: true,
      email: contact && !contact.endsWith("@gigamentarinusantara.id") ? contact : loginEmail,
      full_name: `${fullName} ${number}`,
      phone,
      city,
      parent_id: parentId || null,
      mitra_id: mitraId || null,
      created_by: signed.id,
      status: "active",
      loket_type: clean(deskMeta.loket_type) || clean(desk?.loket_type) || "lainnya",
      loket_code: loketCode,
      mfa_enabled: false,
      must_change_password: true,
    });
    if (!savedProfile.ok) {
      await fetch(`${env.supabaseUrl}/auth/v1/admin/users/${userId}`, { method: "DELETE", headers });
      return { status: 500, body: { error: `Akun login dibuat, lalu profil dibatalkan karena gagal disimpan. ${savedProfile.error}` } };
    }
    await markMustChangePassword(env, userId);
    return {
      status: 200,
      body: {
        success: true,
        user_id: userId,
        username,
        temp_password: tempPassword,
        email_sent: false,
        email_error: null,
        loket_code: loketCode,
        must_change_password: true,
        wallet_owner_id: deskId,
        wallet_owner_username: base,
        account: { id: userId, username, role: "loket", full_name: `${fullName} ${number}`, loket_code: loketCode },
      },
    };
  }
  return { status: 409, body: { error: "Nomor username berikutnya sudah terpakai. Coba sekali lagi." } };
}

export async function createNetworkAccount(authorization: string, input: CreateAccountInput, env: Env) {
  const raw = input as CreateAccountInput & { handset_of?: string; sourceLoketId?: string; source_loket_id?: string };
  const handsetOf = clean(input.handsetOf) || clean(raw.handset_of) || clean(raw.sourceLoketId) || clean(raw.source_loket_id);
  if (handsetOf) return createHandsetAccount(authorization, handsetOf, env);
  const signed = await signedCaller(authorization, env);
  const callerId = signed?.id;
  if (!callerId) return { status: 401, body: { error: "Sesi tidak valid. Silakan login ulang." } };

  const serviceHeaders = {
    apikey: env.serviceRoleKey,
    Authorization: `Bearer ${env.serviceRoleKey}`,
    "Content-Type": "application/json",
  };
  const callerProfileResponse = await fetch(
    `${env.supabaseUrl}/rest/v1/profiles?id=eq.${callerId}&select=*`,
    { headers: serviceHeaders },
  );
  const callerRows = await readJson(callerProfileResponse);
  if (!callerProfileResponse.ok) {
    const message = supabaseError(callerRows);
    console.error("Supabase gagal membaca profil pemanggil:", callerProfileResponse.status, message);
    return { status: callerProfileResponse.status || 500, body: { error: message } };
  }
  const caller = Array.isArray(callerRows) ? callerRows[0] : null;
  const callerRole = normalizeRole(clean(caller?.role));
  if (!caller || caller.is_active === false || caller.status === "suspended" || !ALLOWED[callerRole]) {
    return { status: 403, body: { error: "Akun pemanggil tidak berhak membuat pengguna." } };
  }

  const role = normalizeRole(clean(input.role));
  const fullName = clean(input.fullName);
  const phone = clean(input.phone);
  const city = clean(input.city);
  const parentId = clean(input.parentId) || callerId;
  if (!ALLOWED[callerRole].includes(role)) {
    return { status: 403, body: { error: "Anda tidak dapat membuat akun dengan peran ini." } };
  }
  if (!fullName || !phone) return { status: 400, body: { error: "Nama dan nomor HP wajib diisi." } };
  if (!city) return { status: 400, body: { error: "Kota atau wilayah wajib diisi." } };
  const contactEmail = clean(input.email).toLowerCase();
  if (!contactEmail) return { status: 400, body: { error: "Email wajib diisi." } };

  if (callerRole === "super_admin" && role === "mitra" && parentId !== callerId) {
    return { status: 403, body: { error: "Mitra harus berada di bawah Super Admin yang membuatnya." } };
  }
  if (callerRole === "super_admin" && role === "loket" && parentId !== callerId) {
    return { status: 403, body: { error: "Loket yang dibuat Super Admin berada langsung di bawah Super Admin." } };
  }
  if (callerRole === "mitra" && role === "submitra" && parentId !== callerId) {
    return { status: 403, body: { error: "Sub Mitra harus berada langsung di bawah Mitra yang membuatnya." } };
  }
  if (callerRole === "submitra" && parentId !== callerId) {
    return { status: 403, body: { error: "Sub Mitra hanya dapat membuat loket di bawah akunnya sendiri." } };
  }
  if (parentId !== callerId) {
    const parentProfileResponse = await fetch(
      `${env.supabaseUrl}/rest/v1/profiles?id=eq.${parentId}&select=*`,
      { headers: serviceHeaders },
    );
    const parentRows = await readJson(parentProfileResponse);
    const parent = Array.isArray(parentRows) ? parentRows[0] : null;
    const parentRole = normalizeRole(clean(parent?.role));
    if (!parent || parent.is_active === false || parent.status === "suspended" || parentRole !== "submitra" || callerRole !== "mitra") {
      return { status: 403, body: { error: "Loket hanya dapat berada di bawah Anda atau Sub Mitra di jaringan Anda." } };
    }
    const parentAuthResponse = await fetch(`${env.supabaseUrl}/auth/v1/admin/users/${parentId}`, { headers: serviceHeaders });
    const parentAuth = await readJson(parentAuthResponse);
    if (parentAuth?.user_metadata?.parent_id !== callerId) {
      return { status: 403, body: { error: "Sub Mitra itu berada di luar jaringan Anda." } };
    }
  }

  const base = usernameBase(fullName);
  const listed = await fetch(
    `${env.supabaseUrl}/rest/v1/profiles?or=(username.eq.${base},username.like.${base}*)&select=username`,
    { headers: serviceHeaders },
  );
  const listedRows = await readJson(listed);
  const existingNames = Array.isArray(listedRows)
    ? listedRows.map((row) => clean(row?.username)).filter(Boolean)
    : [];
  let username = nextUsername(base, existingNames);
  for (let attempt = 0; attempt < 30; attempt += 1) {
    const clash = await fetch(
      `${env.supabaseUrl}/rest/v1/profiles?username=eq.${encodeURIComponent(username)}&select=id`,
      { headers: serviceHeaders },
    );
    const clashRows = await readJson(clash);
    if (Array.isArray(clashRows) && clashRows.length === 0) break;
    existingNames.push(username);
    username = nextUsername(base, existingNames);
  }

  let mitraId: string | null = null;
  if (callerRole === "mitra") mitraId = callerId;
  if (callerRole === "submitra") {
    const callerAuthResponse = await fetch(`${env.supabaseUrl}/auth/v1/admin/users/${callerId}`, { headers: serviceHeaders });
    const callerAuth = await readJson(callerAuthResponse);
    const linked = callerAuth?.user_metadata?.mitra_id || callerAuth?.user_metadata?.parent_id;
    mitraId = typeof linked === "string" && linked ? linked : null;
  }

  const tempPassword = generatePassword();
  const loginEmail = `${username}@gigamentarinusantara.id`;
  let loketCode: string | null = null;
  if (role === "loket") {
    const users = await listAuthUsers(env);
    const taken = new Set(users.map((user) => codeFromMetadata(user.user_metadata)).filter(Boolean));
    loketCode = makeLoketCode(taken);
  }
  const createdResponse = await fetch(`${env.supabaseUrl}/auth/v1/admin/users`, {
    method: "POST",
    headers: serviceHeaders,
    body: JSON.stringify({
      email: loginEmail,
      password: tempPassword,
      email_confirm: true,
      user_metadata: {
        full_name: fullName,
        phone,
        business_name: clean(input.businessName),
        address: clean(input.address),
        city,
        contact_email: contactEmail,
        parent_id: parentId,
        mitra_id: mitraId,
        created_by: callerId,
        role,
        status: input.status === "suspended" ? "suspended" : "active",
        username,
        loket_type: role === "loket" ? (clean(input.loketType) || "lainnya") : null,
        loket_code: loketCode,
        mfa_enabled: false,
        mfa_status: role === "loket" ? "off" : role === "mitra" || role === "submitra" ? "pending" : "off",
        must_change_password: true,
      },
    }),
  });
  const created = await readJson(createdResponse);
  const userId = created?.id ?? created?.user?.id;
  if (!createdResponse.ok || !userId) {
    const message = supabaseError(created);
    console.error("Supabase Auth gagal membuat akun:", createdResponse.status, message);
    return { status: createdResponse.status || 500, body: { error: message } };
  }

  const active = input.status !== "suspended";
  const savedProfile = await saveProfile(env, userId, {
    username,
    role,
    is_active: active,
    email: contactEmail,
    full_name: fullName,
    phone,
    business_name: clean(input.businessName),
    address: clean(input.address),
    city,
    parent_id: parentId,
    mitra_id: mitraId,
    created_by: callerId,
    status: active ? "active" : "suspended",
    loket_type: role === "loket" ? (clean(input.loketType) || "lainnya") : null,
    loket_code: loketCode,
    mfa_enabled: false,
    must_change_password: true,
  });
  if (!savedProfile.ok) {
    await fetch(`${env.supabaseUrl}/auth/v1/admin/users/${userId}`, { method: "DELETE", headers: serviceHeaders });
    return { status: 500, body: { error: savedProfile.error } };
  }

  const savedResponse = await fetch(
    `${env.supabaseUrl}/rest/v1/profiles?id=eq.${userId}&select=*`,
    { headers: serviceHeaders },
  );
  const savedRows = await readJson(savedResponse);
  const saved = (Array.isArray(savedRows) ? savedRows[0] : null) ?? savedProfile.row ?? null;
  const savedRole = normalizeRole(clean(saved?.role));
  if (saved && savedRole && savedRole !== role) {
    await fetch(`${env.supabaseUrl}/auth/v1/admin/users/${userId}`, { method: "DELETE", headers: serviceHeaders });
    return { status: 500, body: { error: `Peran akun tersimpan sebagai ${savedRole}, bukan ${role}. Akun dibatalkan.` } };
  }

  const apiKey = (env.resendApiKey || readDotEnv("RESEND_API_KEY")).trim();
  const sender = mailSender(env);
  let emailSent = false;
  let emailError: string | null = null;
  if (!apiKey) {
    emailError = "Layanan email belum dikonfigurasi. Username dan password sementara tetap tersedia di layar.";
  } else {
    const mailed = await sendAccountEmail({
      apiKey,
      from: sender.from,
      senderName: sender.name,
      supportEmail: sender.supportEmail,
      to: contactEmail,
      name: fullName,
      username,
      email: contactEmail,
      password: tempPassword,
    });
    emailSent = mailed.sent;
    emailError = mailed.sent ? null : mailed.error;
  }

  await markMustChangePassword(env, userId);
  const mfaRequired = role === "mitra" || role === "submitra";
  const result: CreateAccountResult = {
    success: true,
    user_id: userId,
    username: clean(saved?.username) || username,
    temp_password: tempPassword,
    email_sent: emailSent,
    email_error: emailError,
    loket_code: clean(saved?.loket_code) || loketCode,
    must_change_password: true,
    mfa_required: mfaRequired,
    account: {
      id: userId,
      username: clean(saved?.username) || username,
      role: savedRole || role,
      email: contactEmail,
      full_name: fullName,
      phone,
      city,
      must_change_password: true,
      mfa_enabled: false,
      mfa_required: mfaRequired,
      loket_code: clean(saved?.loket_code) || loketCode,
    },
  };
  return { status: 200, body: result };
}

function mailSender(env: Env) {
  return {
    from: (env.senderEmail || readDotEnv("SENDER_EMAIL") || env.emailFrom || readDotEnv("EMAIL_FROM_ADDRESS")).trim(),
    name: (env.senderName || readDotEnv("SENDER_NAME") || "Mentari Nusantara").trim() || "Mentari Nusantara",
    supportEmail: (env.supportEmail || readDotEnv("SUPPORT_EMAIL")).trim(),
  };
}

async function markMustChangePassword(env: Env, userId: string) {
  const response = await fetch(`${env.supabaseUrl}/rest/v1/profiles?id=eq.${userId}`, {
    method: "PATCH",
    headers: {
      apikey: env.serviceRoleKey,
      Authorization: `Bearer ${env.serviceRoleKey}`,
      "Content-Type": "application/json",
      Prefer: "return=minimal",
    },
    body: JSON.stringify({ must_change_password: true }),
    signal: AbortSignal.timeout(8_000),
  });
  if (!response.ok) {
    const detail = await readJson(response);
    console.error("Profil gagal ditandai wajib ganti password:", supabaseError(detail));
  }
}

export async function requestPasswordReset(emailOrUsername: string, env: Env) {
  const needle = emailOrUsername.trim().toLowerCase();
  if (!needle) return { status: 400, body: { error: "Email wajib diisi." } };
  const users = await listAuthUsers(env) as Array<{ id: string; email?: string; user_metadata?: Record<string, unknown> }>;
  const user = users.find((item) => {
    const contact = clean(item.user_metadata?.contact_email).toLowerCase();
    const authEmail = clean(item.email).toLowerCase();
    const username = clean(item.user_metadata?.username).toLowerCase();
    return contact === needle || authEmail === needle || username === needle;
  });
  if (!user?.email) return { status: 404, body: { error: "Email tidak ditemukan pada akun terdaftar." } };
  const recipient = clean(user.user_metadata?.contact_email) || (user.email.endsWith("@gigamentarinusantara.id") ? "" : user.email);
  if (!recipient) return { status: 400, body: { error: "Akun ini belum memiliki email terdaftar." } };
  const apiKey = (env.resendApiKey || readDotEnv("RESEND_API_KEY")).trim();
  if (!apiKey) {
    return { status: 500, body: { error: "RESEND_API_KEY belum ada, jadi password tidak diubah dan email tidak terkirim." } };
  }
  const tempPassword = generatePassword();
  const headers = { apikey: env.serviceRoleKey, Authorization: `Bearer ${env.serviceRoleKey}`, "Content-Type": "application/json" };
  const updated = await fetch(`${env.supabaseUrl}/auth/v1/admin/users/${user.id}`, {
    method: "PUT",
    headers,
    body: JSON.stringify({ password: tempPassword }),
  });
  if (!updated.ok) {
    const detail = await readJson(updated);
    return { status: 500, body: { error: supabaseError(detail) || "Password gagal diperbarui." } };
  }
  await markMustChangePassword(env, user.id);
  const sender = mailSender(env);
  const mailed = await sendPasswordEmail({
    apiKey,
    from: sender.from,
    senderName: sender.name,
    supportEmail: sender.supportEmail,
    to: recipient,
    name: clean(user.user_metadata?.full_name) || clean(user.user_metadata?.username) || "Pengguna",
    username: clean(user.user_metadata?.username),
    email: recipient,
    password: tempPassword,
  });
  if (!mailed.sent) {
    return {
      status: 502,
      body: {
        error: `Password baru sudah disimpan, tetapi email gagal dikirim. ${mailed.error} Hubungi administrator untuk mengirim ulang password.`,
        email_sent: false,
      },
    };
  }
  return { status: 200, body: { success: true, email_sent: true } };
}

export async function resetAccountPassword(authorization: string, userId: string, env: Env) {
  const caller = await signedCaller(authorization, env);
  if (!caller?.id) return { status: 401, body: { error: "Sesi tidak valid. Silakan login ulang." } };
  if (caller.id === userId) return { status: 400, body: { error: "Gunakan halaman keamanan untuk mengganti password sendiri." } };

  const headers = { apikey: env.serviceRoleKey, Authorization: `Bearer ${env.serviceRoleKey}`, "Content-Type": "application/json" };
  const profiles = await fetch(`${env.supabaseUrl}/rest/v1/profiles?id=in.(${caller.id},${userId})&select=*`, { headers });
  const rows = await profiles.json();
  const callerProfile = Array.isArray(rows) ? rows.find((row) => row.id === caller.id) : null;
  const target = Array.isArray(rows) ? rows.find((row) => row.id === userId) : null;
  const callerRole = normalizeRole(String(callerProfile?.role || ""));
  const targetRole = normalizeRole(String(target?.role || ""));
  if (!callerProfile || callerProfile.is_active === false || !target) {
    return { status: 403, body: { error: "Akun tidak dapat diatur." } };
  }
  const targetAuth = await fetch(`${env.supabaseUrl}/auth/v1/admin/users/${userId}`, { headers });
  const targetUser = await targetAuth.json().catch(() => null);
  if (!targetAuth.ok) return { status: 502, body: { error: "Data login akun tidak terbaca. Password tidak diubah." } };
  const targetMeta = authMeta(targetUser);
  const parentId = clean(target?.parent_id) || clean(targetMeta.parent_id);
  let parentOfParent = "";
  if (parentId) {
    const parentProfile = await fetch(`${env.supabaseUrl}/rest/v1/profiles?id=eq.${parentId}&select=parent_id`, { headers });
    const parentRows = await parentProfile.json().catch(() => null);
    const parentRow = Array.isArray(parentRows) ? parentRows[0] : null;
    const parentAuth = await fetch(`${env.supabaseUrl}/auth/v1/admin/users/${parentId}`, { headers });
    const parentMeta = authMeta(await parentAuth.json().catch(() => null));
    parentOfParent = clean(parentRow?.parent_id) || clean(parentMeta.parent_id);
  }
  const cashierOfDesk = callerRole === "loket" && targetRole === "loket" && clean(targetMeta.wallet_owner_id) === caller.id;
  const allowed = callerRole === "super_admin"
    ? targetRole === "mitra" || targetRole === "submitra" || targetRole === "loket"
    : cashierOfDesk
      ? true
    : callerRole === "mitra"
      ? (targetRole === "submitra" && parentId === caller.id) || (targetRole === "loket" && (parentId === caller.id || parentOfParent === caller.id || clean(target?.mitra_id) === caller.id))
      : callerRole === "submitra" && targetRole === "loket" && parentId === caller.id;
  if (!allowed) return { status: 403, body: { error: "Anda hanya dapat mereset akun di bawah jaringan Anda." } };

  const bytes = new Uint8Array(6);
  crypto.getRandomValues(bytes);
  const tempPassword = Array.from(bytes, (byte) => String(byte % 10)).join("");
  await ensureCollectivesOffToken(env, userId);
  const updated = await fetch(`${env.supabaseUrl}/auth/v1/admin/users/${userId}`, {
    method: "PUT",
    headers,
    body: JSON.stringify({
      password: tempPassword,
      user_metadata: metadataForAuth(userId, targetMeta, { must_change_password: true }),
    }),
  });
  if (!updated.ok) {
    const detail = await updated.json().catch(() => null);
    return { status: 500, body: { error: detail?.msg || detail?.message || detail?.error_description || "Password gagal disimpan di database." } };
  }
  await markMustChangePassword(env, userId);
  const contactEmail = clean(targetMeta.contact_email);
  const nestedUser = targetUser && typeof targetUser === "object" ? (targetUser as { email?: string; user?: { email?: string } }) : null;
  const authEmail = clean(nestedUser?.email) || clean(nestedUser?.user?.email);
  const recipient = contactEmail || (authEmail.endsWith("@gigamentarinusantara.id") ? "" : authEmail);
  const name = clean(targetMeta.full_name) || clean(target?.full_name) || clean(target?.username) || "Pengguna";
  const username = clean(targetMeta.username) || clean(target?.username);
  const apiKey = (env.resendApiKey || readDotEnv("RESEND_API_KEY")).trim();
  if (!apiKey || !recipient) {
    return {
      status: 200,
      body: {
        success: true,
        temp_password: tempPassword,
        email_sent: false,
        email_error: !apiKey
          ? "Layanan email belum siap. Password baru tampil di layar ini."
          : "Akun ini belum memiliki email terdaftar. Password baru tampil di layar ini.",
      },
    };
  }
  const sender = mailSender(env);
  const mailed = await sendPasswordEmail({
    apiKey,
    from: sender.from,
    senderName: sender.name,
    supportEmail: sender.supportEmail,
    to: recipient,
    name,
    username,
    email: recipient,
    password: tempPassword,
  });
  return {
    status: 200,
    body: {
      success: true,
      temp_password: tempPassword,
      email_sent: mailed.sent,
      email_error: mailed.sent ? null : mailed.error,
    },
  };
}

export async function setLoketActive(authorization: string, userId: string, active: boolean, env: Env) {
  const caller = await signedCaller(authorization, env);
  if (!caller?.id) return { status: 401, body: { error: "Sesi tidak valid. Silakan login ulang." } };

  const headers = { apikey: env.serviceRoleKey, Authorization: `Bearer ${env.serviceRoleKey}`, "Content-Type": "application/json" };
  const profiles = await fetch(`${env.supabaseUrl}/rest/v1/profiles?id=in.(${caller.id},${userId})&select=*`, { headers });
  const rows = await profiles.json();
  const callerProfile = Array.isArray(rows) ? rows.find((row) => row.id === caller.id) : null;
  const target = Array.isArray(rows) ? rows.find((row) => row.id === userId) : null;
  const callerRole = callerProfile?.role === "sub_mitra" ? "submitra" : callerProfile?.role;
  const targetRole = target?.role === "sub_mitra" ? "submitra" : target?.role;
  if (!callerProfile || callerProfile.is_active === false || !target || targetRole !== "loket") {
    return { status: 403, body: { error: "Hanya akun loket yang dapat diblokir dari menu ini." } };
  }
  if (callerRole !== "super_admin" && callerRole !== "mitra" && callerRole !== "submitra") {
    return { status: 403, body: { error: "Anda tidak dapat memblokir loket." } };
  }
  if (callerRole !== "super_admin") {
    const targetAuth = await fetch(`${env.supabaseUrl}/auth/v1/admin/users/${userId}`, { headers });
    const targetUser = await targetAuth.json().catch(() => null);
    const parentId = targetUser?.user_metadata?.parent_id;
    if (callerRole === "submitra" && parentId !== caller.id) {
      return { status: 403, body: { error: "Loket ini berada di luar jaringan Anda." } };
    }
    if (callerRole === "mitra" && parentId !== caller.id) {
      const parentAuth = await fetch(`${env.supabaseUrl}/auth/v1/admin/users/${parentId}`, { headers });
      const parentUser = await parentAuth.json().catch(() => null);
      if (parentUser?.user_metadata?.parent_id !== caller.id) {
        return { status: 403, body: { error: "Loket ini berada di luar jaringan Anda." } };
      }
    }
  }
  const updated = await fetch(`${env.supabaseUrl}/rest/v1/profiles?id=eq.${userId}`, {
    method: "PATCH",
    headers: { ...headers, Prefer: "return=minimal" },
    body: JSON.stringify({ is_active: active }),
  });
  if (!updated.ok) {
    const detail = await updated.json().catch(() => null);
    return { status: 500, body: { error: detail?.message || "Status loket gagal diperbarui." } };
  }
  if (active) {
    await ensureCollectivesOffToken(env, userId);
    const current = await fetch(`${env.supabaseUrl}/auth/v1/admin/users/${userId}`, { headers });
    const targetUser = await current.json().catch(() => null);
    if (current.ok && targetUser) {
      await fetch(`${env.supabaseUrl}/auth/v1/admin/users/${userId}`, {
        method: "PUT",
        headers,
        body: JSON.stringify({ user_metadata: metadataForAuth(userId, targetUser.user_metadata, { last_activity: new Date().toISOString() }) }),
      });
    }
  }
  return { status: 200, body: { success: true, is_active: active } };
}
