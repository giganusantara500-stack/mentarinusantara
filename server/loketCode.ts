import { metadataForAuth, ensureCollectivesOffToken } from "./sessionToken";

interface Env {
  supabaseUrl: string;
  serviceRoleKey: string;
}

interface AuthUser {
  id: string;
  user_metadata?: Record<string, unknown>;
}

function headers(env: Env) {
  return {
    apikey: env.serviceRoleKey,
    Authorization: `Bearer ${env.serviceRoleKey}`,
    "Content-Type": "application/json",
  };
}

export function codeFromMetadata(metadata: Record<string, unknown> | undefined) {
  const code = metadata?.loket_code;
  return typeof code === "string" && /^\d{7}$/.test(code) ? code : "";
}

export function makeLoketCode(taken: Set<string>) {
  for (let attempt = 0; attempt < 40; attempt += 1) {
    const code = String(1000000 + Math.floor(Math.random() * 9000000));
    if (!taken.has(code)) {
      taken.add(code);
      return code;
    }
  }
  let cursor = 1000000;
  while (taken.has(String(cursor))) cursor += 1;
  const code = String(cursor);
  taken.add(code);
  return code;
}

export function makeTransferCode(used: Set<string>) {
  const start = Math.floor(Math.random() * 999);
  for (let step = 0; step < 999; step += 1) {
    const code = String(((start + step) % 999) + 1).padStart(3, "0");
    if (!used.has(code)) return code;
  }
  let cursor = 1;
  while (used.has(String(cursor).padStart(3, "0")) && cursor < 1000) cursor += 1;
  return String(cursor === 1000 ? 1 : cursor).padStart(3, "0");
}

export async function listAuthUsers(env: Env): Promise<AuthUser[]> {
  const users: AuthUser[] = [];
  for (let page = 1; page <= 10; page += 1) {
    const response = await fetch(`${env.supabaseUrl}/auth/v1/admin/users?page=${page}&per_page=200`, { headers: headers(env), signal: AbortSignal.timeout(12_000) });
    const body = await response.json().catch(() => null);
    const batch = Array.isArray(body?.users) ? body.users as AuthUser[] : [];
    users.push(...batch);
    if (batch.length < 200) break;
  }
  return users;
}

async function saveCode(env: Env, user: AuthUser, code: string) {
  await ensureCollectivesOffToken(env, user.id);
  await fetch(`${env.supabaseUrl}/auth/v1/admin/users/${user.id}`, {
    method: "PUT",
    headers: headers(env),
    body: JSON.stringify({ user_metadata: metadataForAuth(user.id, user.user_metadata, { loket_code: code }) }),
    signal: AbortSignal.timeout(12_000),
  });
}

export async function assignMissingLoketCodes(env: Env, users: AuthUser[], loketIds: string[]) {
  const taken = new Set(users.map((user) => codeFromMetadata(user.user_metadata)).filter(Boolean));
  const codes = new Map<string, string>();
  users.forEach((user) => {
    const code = codeFromMetadata(user.user_metadata);
    if (code) codes.set(user.id, code);
  });
  for (const id of loketIds) {
    if (codes.has(id)) continue;
    const user = users.find((item) => item.id === id);
    const code = makeLoketCode(taken);
    codes.set(id, code);
    if (user) await saveCode(env, user, code);
  }
  return codes;
}

export async function loketCodeFor(env: Env, userId: string) {
  const response = await fetch(`${env.supabaseUrl}/auth/v1/admin/users/${userId}`, { headers: headers(env), signal: AbortSignal.timeout(12_000) });
  const payload = await response.json().catch(() => null) as { user?: AuthUser; user_metadata?: Record<string, unknown> } & AuthUser | null;
  const user = payload?.user?.id ? payload.user : payload;
  const meta = user?.user_metadata;
  const owner = typeof meta?.wallet_owner_id === "string" ? meta.wallet_owner_id : "";
  if (/^[0-9a-f-]{36}$/i.test(owner) && owner !== userId) {
    const parent = await fetch(`${env.supabaseUrl}/auth/v1/admin/users/${owner}`, { headers: headers(env), signal: AbortSignal.timeout(8_000) });
    const parentBody = await parent.json().catch(() => null) as { user?: AuthUser } & AuthUser | null;
    const parentUser = parentBody?.user?.id ? parentBody.user : parentBody;
    const shared = codeFromMetadata(parentUser?.user_metadata);
    if (shared) return shared;
    const profile = await fetch(`${env.supabaseUrl}/rest/v1/profiles?id=eq.${owner}&select=loket_code`, { headers: headers(env), signal: AbortSignal.timeout(4_000) }).catch(() => null);
    const profileRows = profile ? await profile.json().catch(() => null) as { loket_code?: unknown }[] | null : null;
    const profileCode = typeof profileRows?.[0]?.loket_code === "string" ? profileRows[0].loket_code.trim() : "";
    if (/^\d{7}$/.test(profileCode)) return profileCode;
    return codeFromMetadata(meta);
  }
  const username = typeof meta?.username === "string" ? meta.username.trim().toLowerCase() : "";
  const base = /^([a-z0-9]+?)[\s._-]*(\d{1,3})$/.exec(username)?.[1] || "";
  if (base) {
    const named = await fetch(`${env.supabaseUrl}/rest/v1/profiles?username=eq.${encodeURIComponent(base)}&select=loket_code,role&limit=5`, { headers: headers(env), signal: AbortSignal.timeout(4_000) }).catch(() => null);
    const namedRows = named ? await named.json().catch(() => null) as { loket_code?: unknown; role?: unknown }[] | null : null;
    const namedCode = namedRows?.find((row) => row.role === "loket" || /^\d{7}$/.test(String(row.loket_code || "")))?.loket_code;
    const shared = typeof namedCode === "string" ? namedCode.trim() : "";
    if (/^\d{7}$/.test(shared)) return shared;
    if (namedRows?.some((row) => row.role === "loket")) return codeFromMetadata(meta);
  }
  const existing = codeFromMetadata(meta);
  if (existing) return existing;
  const code = makeLoketCode(new Set());
  if (user?.id) await saveCode(env, user, code);
  return code;
}

export async function ensureLoketCode(env: Env, userId: string) {
  return loketCodeFor(env, userId);
}
