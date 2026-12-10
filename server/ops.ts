import fs from "node:fs";
import path from "node:path";
import { listWalletBalances } from "./ledger";
import { setLoketActive } from "./createAccount";
import { listAccounts, networkLoketIds, setManagedActive } from "./accountAdmin";
import { ensureLoketCode, listAuthUsers } from "./loketCode";
import { metadataForAuth, markCollectivesStored } from "./sessionToken";

interface Member { number: string; name: string; product?: string; createdAt?: string }
interface Bill {
  number: string;
  name: string;
  product?: string;
  period: string;
  total: number;
  status: "LUNAS" | "BL LNS" | "LAINNYA";
  note?: string;
  sku?: string;
  providerRef?: string;
  menuCategory?: string;
  menuProduct?: string;
  tagihan?: number;
  denda?: number;
  adminFee?: number;
  providerCost?: number;
  stand?: string;
  checkedAt?: number;
}
interface Collective {
  id: string;
  ownerId: string;
  loketId: string;
  submitraId: string;
  mitraId: string;
  ownerName: string;
  loketCode: string;
  name: string;
  collector: string;
  category: string;
  members: Member[];
  bills: Bill[];
  history: { at: string; count: number; total: number }[];
  numbers: string[];
  status: "aktif" | "nonaktif";
  createdAt: string;
}

interface OpsFile {
  runText: string;
  runNotices: RunNotice[];
  collectives: Collective[];
}

interface RunNotice {
  id: string;
  text: string;
  authorId: string;
  authorRole: "super_admin" | "mitra";
  target: "all" | "mitra";
  mitraId: string | null;
  updatedAt: string;
  expiresAt: string;
}

const filePath = path.join(process.cwd(), "server", "data", "ops.json");

function normalizeCollective(row: Partial<Collective> & { numbers?: string[] }): Collective {
  const members = Array.isArray(row.members) && row.members.length > 0
    ? row.members
    : (row.numbers ?? []).map((number) => ({ number, name: "" }));
  return {
    id: row.id || crypto.randomUUID(),
    ownerId: row.ownerId || row.loketId || "",
    loketId: row.loketId || row.ownerId || "",
    submitraId: row.submitraId || "",
    mitraId: row.mitraId || "",
    ownerName: row.ownerName || "Loket",
    loketCode: row.loketCode || "",
    name: row.name || "Kolektif",
    collector: row.collector || row.ownerName || "Loket",
    category: typeof row.category === "string" ? row.category.trim() : "",
    members,
    bills: Array.isArray(row.bills) ? row.bills : [],
    history: Array.isArray(row.history) ? row.history : [],
    numbers: members.map((member) => member.number),
    status: row.status === "nonaktif" ? "nonaktif" : "aktif",
    createdAt: row.createdAt || new Date().toISOString(),
  };
}

function readOps(): OpsFile {
  try {
    const parsed = JSON.parse(fs.readFileSync(filePath, "utf8")) as OpsFile;
    return {
      runText: parsed.runText ?? "",
      runNotices: Array.isArray(parsed.runNotices) ? parsed.runNotices.filter((item) => item && typeof item.text === "string") : [],
      collectives: Array.isArray(parsed.collectives) ? parsed.collectives.map((row) => normalizeCollective(row)) : [],
    };
  } catch {
    return { runText: "", runNotices: [], collectives: [] };
  }
}

function writeOps(data: OpsFile) {
  try {
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    fs.writeFileSync(filePath, JSON.stringify(data, null, 2));
    return true;
  } catch {
    return false;
  }
}

function serviceHeaders(env: { serviceRoleKey: string }) {
  return {
    apikey: env.serviceRoleKey,
    Authorization: `Bearer ${env.serviceRoleKey}`,
    "Content-Type": "application/json",
  };
}

function collectivesFromMeta(metadata: Record<string, unknown> | undefined, ownerId: string) {
  const raw = metadata?.collectives;
  if (!Array.isArray(raw)) return [];
  return raw.map((item) => normalizeCollective({ ...(item as Collective), ownerId: (item as Collective).ownerId || ownerId }));
}

export async function ownerCollectives(env: { supabaseUrl: string; serviceRoleKey: string }, ownerId: string) {
  const loaded = await loadOwnedCollectives(env, ownerId);
  return loaded.rows;
}

async function loadOwnedCollectives(env: { supabaseUrl: string; serviceRoleKey: string }, ownerId: string) {
  const headers = serviceHeaders(env);
  const response = await fetch(`${env.supabaseUrl}/auth/v1/admin/users/${ownerId}`, { headers, signal: AbortSignal.timeout(8_000) });
  const user = await response.json().catch(() => null);
  const users = user?.id ? [user] : [];
  let rows = user?.id ? collectivesFromMeta(user.user_metadata, user.id) : [];
  if (user?.id && rows.length === 0) {
    const filed = readOps().collectives.filter((row) => row.ownerId === user.id).map((row) => normalizeCollective(row));
    if (filed.length > 0) {
      rows = filed;
      await saveCollectives(env, users, rows);
    }
  }
  return { users, rows };
}

async function loadCollectiveUsers(env: { supabaseUrl: string; serviceRoleKey: string }) {
  const users = await listAuthUsers(env);
  let rows = users.flatMap((user) => collectivesFromMeta(user.user_metadata, user.id));
  if (rows.length === 0) {
    const filed = readOps().collectives;
    if (filed.length > 0) {
      rows = filed.map((row) => normalizeCollective(row));
      await saveCollectives(env, users, rows);
    }
  }
  return { users, rows };
}

async function saveCollectives(
  env: { supabaseUrl: string; serviceRoleKey: string },
  users: Awaited<ReturnType<typeof listAuthUsers>>,
  rows: Collective[],
) {
  const headers = serviceHeaders(env);
  const owners = new Set<string>([
    ...rows.map((row) => row.ownerId),
    ...users.filter((user) => collectivesFromMeta(user.user_metadata, user.id).length > 0).map((user) => user.id),
  ]);
  const file = readOps();
  file.collectives = rows;
  writeOps(file);
  for (const ownerId of owners) {
    const user = users.find((item) => item.id === ownerId);
    if (!user) continue;
    const owned = rows.filter((row) => row.ownerId === ownerId);
    for (const row of owned) await writeCollectiveTable(env, row).catch(() => undefined);
    const metadata = user.user_metadata ?? {};
    if (!("collectives" in metadata)) continue;
    markCollectivesStored(ownerId);
    const saved = await fetch(`${env.supabaseUrl}/auth/v1/admin/users/${ownerId}`, {
      method: "PUT",
      headers,
      body: JSON.stringify({ user_metadata: metadataForAuth(ownerId, metadata) }),
      signal: AbortSignal.timeout(8_000),
    });
    if (saved.ok) user.user_metadata = metadataForAuth(ownerId, metadata);
  }
}

function management(role: string) {
  return role === "super_admin" || role === "mitra" || role === "submitra";
}

const WEEK_MS = 7 * 24 * 60 * 60 * 1000;

function activeNotices(notices: RunNotice[]) {
  const now = Date.now();
  return notices.filter((item) => item.text.trim() && Date.parse(item.expiresAt) > now);
}

const scopeCache = new Map<string, { at: number; mitraId: string | null }>();

async function mitraScope(caller: { id: string; role: string }, env: { supabaseUrl: string; serviceRoleKey: string }) {
  if (caller.role === "super_admin") return null;
  if (caller.role === "mitra") return caller.id;
  const hit = scopeCache.get(caller.id);
  if (hit && Date.now() - hit.at < 60_000) return hit.mitraId;
  const headers = { apikey: env.serviceRoleKey, Authorization: `Bearer ${env.serviceRoleKey}` };
  const own = await fetch(`${env.supabaseUrl}/auth/v1/admin/users/${caller.id}`, { headers, signal: AbortSignal.timeout(3_000) });
  const ownBody = await own.json().catch(() => null);
  const parentId = typeof ownBody?.user_metadata?.parent_id === "string" ? ownBody.user_metadata.parent_id : "";
  let mitraId = "";
  if (parentId && caller.role === "submitra") mitraId = parentId;
  else if (parentId) {
    const parentProfile = await fetch(`${env.supabaseUrl}/rest/v1/profiles?id=eq.${parentId}&select=role,parent_id,mitra_id`, { headers, signal: AbortSignal.timeout(3_000) });
    const parentRows = await parentProfile.json().catch(() => null);
    const parent = Array.isArray(parentRows) ? parentRows[0] : null;
    const parentRole = roleName(parent?.role);
    if (parentRole === "mitra") mitraId = parentId;
    else mitraId = typeof parent?.mitra_id === "string" ? parent.mitra_id : (typeof parent?.parent_id === "string" ? parent.parent_id : "");
  }
  scopeCache.set(caller.id, { at: Date.now(), mitraId });
  return mitraId;
}

function noticeVisible(item: RunNotice, callerRole: string, mitraId: string | null, callerId: string) {
  if (item.authorRole === "super_admin") {
    if (callerRole !== "mitra") return false;
    if (item.target === "all") return true;
    return item.mitraId === callerId;
  }
  if (item.authorRole === "mitra") {
    if (callerRole !== "submitra" && callerRole !== "loket") return false;
    return item.authorId === mitraId || item.mitraId === mitraId;
  }
  return false;
}

function mapMembers(body: Record<string, unknown>, previous: Member[] = []) {
  const source = Array.isArray(body.members)
    ? body.members
    : (Array.isArray(body.numbers) ? body.numbers.map((item) => ({ number: item, name: "", product: "" })) : null);
  if (!source) return null;
  return source.map((item) => {
    const number = String((item as Member)?.number ?? "").trim();
    const product = String((item as Member)?.product ?? "").trim();
    const current = previous.find((member) => member.number === number && String(member.product ?? "").trim().toUpperCase() === product.toUpperCase())
      ?? previous.find((member) => member.number === number && !String(member.product ?? "").trim());
    return {
      number,
      name: String((item as Member)?.name ?? "").trim().replace(/^pelanggan(\s+\d+)?$/i, ""),
      product,
      createdAt: current?.createdAt || new Date().toISOString(),
    };
  }).filter((item) => item.number);
}

async function ownedLoket(authorization: string, env: { supabaseUrl: string; anonKey: string; serviceRoleKey: string }, ownerId: string) {
  const listed = await listAccounts(authorization, env);
  const rows = (listed.body.rows ?? []) as { id: string; role: string; username?: string; full_name?: string; loket_code?: string | null }[];
  return rows.find((row) => row.id === ownerId && row.role === "loket") ?? null;
}

interface Chain { loketId: string; submitraId: string; mitraId: string }
const chainCache = new Map<string, { at: number; chain: Chain | null }>();
const collectiveReady = new Set<string>();
const collectiveJobs = new Set<string>();

function roleName(value: unknown) {
  const stored = String(value ?? "").trim().toLowerCase().replace(/[\s-]+/g, "_");
  if (stored === "superadmin" || stored === "super_admin") return "super_admin";
  if (stored === "sub_mitra" || stored === "submitra") return "submitra";
  if (stored === "mitra" || stored === "loket") return stored;
  return "";
}

async function profileBrief(env: { supabaseUrl: string; serviceRoleKey: string }, id: string) {
  const response = await fetch(`${env.supabaseUrl}/rest/v1/profiles?id=eq.${id}&select=id,role,parent_id,mitra_id,created_by,full_name,username,loket_code`, {
    headers: serviceHeaders(env),
    signal: AbortSignal.timeout(4_000),
  });
  const rows = await response.json().catch(() => null);
  return response.ok && Array.isArray(rows) ? rows[0] as { id?: string; role?: string; parent_id?: string | null; mitra_id?: string | null; created_by?: string | null; full_name?: string; username?: string; loket_code?: string } : null;
}

async function chainFor(env: { supabaseUrl: string; serviceRoleKey: string }, loketId: string) {
  if (!/^[0-9a-f-]{36}$/i.test(loketId)) return null;
  const hit = chainCache.get(loketId);
  if (hit && Date.now() - hit.at < (hit.chain ? 60_000 : 5_000)) return hit.chain;
  let chain: Chain | null = null;
  try {
    const response = await fetch(`${env.supabaseUrl}/rest/v1/rpc/ledger_hierarchy`, {
      method: "POST",
      headers: serviceHeaders(env),
      body: JSON.stringify({ p_loket: loketId }),
      signal: AbortSignal.timeout(4_000),
    });
    const body = await response.json().catch(() => null);
    const row = Array.isArray(body) ? body[0] : body;
    if (response.ok && row?.loket_id) {
      const self = await profileBrief(env, loketId);
      if (roleName(self?.role) === "loket") {
        chain = { loketId: String(row.loket_id), submitraId: row.submitra_id ? String(row.submitra_id) : "", mitraId: row.mitra_id ? String(row.mitra_id) : "" };
      }
    }
  } catch {
    chain = null;
  }
  if (!chain) {
    const self = await profileBrief(env, loketId).catch(() => null);
    if (self && roleName(self.role) === "loket") {
      let submitraId = "";
      let mitraId = self.mitra_id || "";
      const parentId = self.parent_id || self.created_by || "";
      if (parentId && parentId !== loketId) {
        const parent = await profileBrief(env, parentId).catch(() => null);
        const parentRole = roleName(parent?.role);
        if (parentRole === "submitra") {
          submitraId = parentId;
          mitraId = mitraId || parent?.mitra_id || "";
          const upId = parent?.parent_id || parent?.created_by || "";
          if (!mitraId && upId) {
            const up = await profileBrief(env, upId).catch(() => null);
            if (roleName(up?.role) === "mitra") mitraId = upId;
          }
        } else if (parentRole === "mitra") mitraId = parentId;
      }
      chain = { loketId, submitraId, mitraId };
    }
  }
  chainCache.set(loketId, { at: Date.now(), chain });
  return chain;
}

function seesChain(caller: { id: string; role: string }, chain: Chain) {
  if (caller.role === "super_admin") return true;
  if (caller.role === "loket") return chain.loketId === caller.id;
  if (caller.role === "submitra") return chain.submitraId === caller.id;
  if (caller.role === "mitra") return chain.mitraId === caller.id;
  return false;
}

function stampRow(row: Collective, chain: Chain) {
  return normalizeCollective({ ...row, ownerId: chain.loketId, loketId: chain.loketId, submitraId: chain.submitraId, mitraId: chain.mitraId });
}

async function readCollectiveTable(env: { supabaseUrl: string; serviceRoleKey: string }, filter: string) {
  const response = await fetch(`${env.supabaseUrl}/rest/v1/collective_groups?select=id,loket_id,submitra_id,mitra_id,payload&${filter}&order=updated_at.desc&limit=500`, {
    headers: serviceHeaders(env),
    signal: AbortSignal.timeout(4_000),
  });
  if (response.status === 404 || response.status === 400) return "missing" as const;
  const body = await response.json().catch(() => null);
  const missing = !response.ok && /collective_groups|schema cache|does not exist/i.test(JSON.stringify(body ?? ""));
  if (missing) return "missing" as const;
  if (!response.ok || !Array.isArray(body)) return "missing" as const;
  return body.map((item) => {
    const payload = item.payload && typeof item.payload === "object" ? item.payload as Partial<Collective> : {};
    return normalizeCollective({
      ...payload,
      id: String(item.id || payload.id || ""),
      ownerId: String(item.loket_id || payload.ownerId || ""),
      loketId: String(item.loket_id || ""),
      submitraId: item.submitra_id ? String(item.submitra_id) : "",
      mitraId: item.mitra_id ? String(item.mitra_id) : "",
    });
  });
}

async function writeCollectiveTable(env: { supabaseUrl: string; serviceRoleKey: string }, row: Collective) {
  const response = await fetch(`${env.supabaseUrl}/rest/v1/collective_groups?on_conflict=id`, {
    method: "POST",
    headers: { ...serviceHeaders(env), Prefer: "resolution=merge-duplicates,return=minimal" },
    body: JSON.stringify({
      id: row.id,
      loket_id: row.loketId || row.ownerId,
      submitra_id: row.submitraId || null,
      mitra_id: row.mitraId || null,
      name: row.name,
      collector: row.collector,
      category: row.category,
      status: row.status,
      payload: row,
      updated_at: new Date().toISOString(),
    }),
    signal: AbortSignal.timeout(4_000),
  });
  if (response.status === 404) return "missing" as const;
  const body = await response.text().catch(() => "");
  if (!response.ok && /collective_groups|schema cache|does not exist/i.test(body)) return "missing" as const;
  return response.ok ? "ok" as const : "error" as const;
}

async function deleteCollectiveTable(env: { supabaseUrl: string; serviceRoleKey: string }, id: string) {
  await fetch(`${env.supabaseUrl}/rest/v1/collective_groups?id=eq.${id}`, {
    method: "DELETE",
    headers: serviceHeaders(env),
    signal: AbortSignal.timeout(4_000),
  }).catch(() => undefined);
}

const releaseJobs = new Map<string, Promise<void>>();

export function releaseJwtCollectives(env: { supabaseUrl: string; serviceRoleKey: string }, ownerId: string) {
  if (!ownerId) return Promise.resolve();
  const existing = releaseJobs.get(ownerId);
  if (existing) return existing;
  const pending = storeCollectivesOutsideJwt(env, ownerId).catch(() => {
    releaseJobs.delete(ownerId);
  });
  releaseJobs.set(ownerId, pending);
  return pending;
}

async function storeCollectivesOutsideJwt(env: { supabaseUrl: string; serviceRoleKey: string }, ownerId: string) {
  const headers = serviceHeaders(env);
  const response = await fetch(`${env.supabaseUrl}/auth/v1/admin/users/${ownerId}`, { headers, signal: AbortSignal.timeout(8_000) });
  const user = await response.json().catch(() => null);
  const metadata = user?.user_metadata as Record<string, unknown> | undefined;
  if (!response.ok || !user?.id) throw new Error("akun belum terbaca");
  if (!metadata || !("collectives" in metadata)) {
    markCollectivesStored(ownerId);
    return;
  }
  const rows = collectivesFromMeta(metadata, ownerId);
  if (rows.length > 0) {
    const file = readOps();
    file.collectives = [...file.collectives.filter((item) => item.ownerId !== ownerId && item.loketId !== ownerId), ...rows];
    if (!writeOps(file)) throw new Error("kolektif belum tersimpan");
    void Promise.all(rows.map((row) => writeCollectiveTable(env, row).catch(() => undefined)));
  }
  markCollectivesStored(ownerId);
  const saved = await fetch(`${env.supabaseUrl}/auth/v1/admin/users/${ownerId}`, {
    method: "PUT",
    headers,
    body: JSON.stringify({ user_metadata: metadataForAuth(ownerId, metadata) }),
    signal: AbortSignal.timeout(8_000),
  });
  if (!saved.ok) throw new Error("metadata sesi gagal diperbarui");
}

async function mirrorOwner(env: { supabaseUrl: string; serviceRoleKey: string }, ownerId: string, rows: Collective[]) {
  for (const row of rows) await writeCollectiveTable(env, row).catch(() => undefined);
  const file = readOps();
  file.collectives = [...file.collectives.filter((item) => item.ownerId !== ownerId && item.loketId !== ownerId), ...rows];
  const kept = writeOps(file);
  const headers = serviceHeaders(env);
  const response = await fetch(`${env.supabaseUrl}/auth/v1/admin/users/${ownerId}`, { headers, signal: AbortSignal.timeout(4_000) });
  const user = await response.json().catch(() => null);
  const metadata = user?.user_metadata as Record<string, unknown> | undefined;
  if (!kept || !user?.id || !metadata || !("collectives" in metadata)) return;
  markCollectivesStored(ownerId);
  await fetch(`${env.supabaseUrl}/auth/v1/admin/users/${ownerId}`, {
    method: "PUT",
    headers,
    body: JSON.stringify({ user_metadata: metadataForAuth(ownerId, metadata) }),
    signal: AbortSignal.timeout(4_000),
  }).catch(() => undefined);
}

function tableFilter(caller: { id: string; role: string }, search: string) {
  const params = new URLSearchParams(search);
  const requestedMitra = params.get("mitraId") || "";
  const requestedSubmitra = params.get("submitraId") || "";
  const requestedLoket = params.get("loketId") || "";
  if (caller.role === "loket") return `loket_id=eq.${caller.id}`;
  if (caller.role === "submitra") return `submitra_id=eq.${caller.id}`;
  if (caller.role === "mitra") {
    const loket = /^[0-9a-f-]{36}$/i.test(requestedLoket) ? `&loket_id=eq.${requestedLoket}` : "";
    return `mitra_id=eq.${caller.id}${loket}`;
  }
  const parts = ["id=not.is.null"];
  if (/^[0-9a-f-]{36}$/i.test(requestedMitra)) parts.push(`mitra_id=eq.${requestedMitra}`);
  if (/^[0-9a-f-]{36}$/i.test(requestedSubmitra)) parts.push(`submitra_id=eq.${requestedSubmitra}`);
  if (/^[0-9a-f-]{36}$/i.test(requestedLoket)) parts.push(`loket_id=eq.${requestedLoket}`);
  return parts.join("&");
}

async function legacyScoped(env: { supabaseUrl: string; serviceRoleKey: string }, caller: { id: string; role: string }) {
  if (caller.role === "loket") {
    const owned = await loadOwnedCollectives(env, caller.id);
    return owned.rows.filter((row) => row.ownerId === caller.id);
  }
  if (caller.role === "super_admin") {
    const stored = await loadCollectiveUsers(env);
    return stored.rows;
  }
  const headers = serviceHeaders(env);
  const filter = caller.role === "submitra"
    ? `role=eq.loket&or=(parent_id.eq.${caller.id},created_by.eq.${caller.id})&select=id`
    : `role=eq.loket&or=(mitra_id.eq.${caller.id},parent_id.eq.${caller.id},created_by.eq.${caller.id})&select=id`;
  const response = await fetch(`${env.supabaseUrl}/rest/v1/profiles?${filter}&limit=300`, { headers, signal: AbortSignal.timeout(4_000) });
  const listed = await response.json().catch(() => null);
  const ids = Array.isArray(listed) ? listed.map((row) => String(row.id || "")).filter(Boolean) : [];
  const rows: Collective[] = [];
  for (const id of ids) {
    const owned = await loadOwnedCollectives(env, id);
    rows.push(...owned.rows.filter((row) => row.ownerId === id));
  }
  return rows;
}

export async function handleOpsRequest(
  method: string,
  pathname: string,
  body: Record<string, unknown>,
  caller: { id: string; role: string; username: string | null },
  authorization: string,
  env: { supabaseUrl: string; anonKey: string; serviceRoleKey: string },
  search = "",
) {
  if (pathname === "/api/kolektif" || pathname === "/api/kolektif/bills") {
    const groupsOf = async (ownerId: string) => {
      const table = await readCollectiveTable(env, `loket_id=eq.${ownerId}`).catch(() => "missing" as const);
      if (table !== "missing" && table.length > 0) return table;
      const owned = await loadOwnedCollectives(env, ownerId);
      return owned.rows.filter((row) => row.ownerId === ownerId);
    };
    const persist = async (row: Collective) => {
      const ownerId = row.loketId || row.ownerId;
      const current = await groupsOf(ownerId);
      const next = [row, ...current.filter((item) => item.id !== row.id)];
      await writeCollectiveTable(env, row).catch(() => "error" as const);
      await mirrorOwner(env, ownerId, next);
      return row;
    };
    if (pathname === "/api/kolektif" && method === "GET") {
      const table = await readCollectiveTable(env, tableFilter(caller, search)).catch(() => "missing" as const);
      const migratedKey = caller.role === "super_admin" ? "super" : caller.id;
      if (table !== "missing" && collectiveReady.has(migratedKey)) return { status: 200, body: { rows: table } };
      const legacy = await legacyScoped(env, caller);
      if (table !== "missing" && !collectiveJobs.has(migratedKey)) {
        collectiveJobs.add(migratedKey);
        void (async () => {
          for (const row of legacy) await writeCollectiveTable(env, row).catch(() => undefined);
          collectiveReady.add(migratedKey);
        })();
      }
      return { status: 200, body: { rows: legacy } };
    }
    if (pathname === "/api/kolektif" && method === "POST") {
      if (caller.role !== "loket" && !management(caller.role)) return { status: 403, body: { error: "Anda tidak dapat menyimpan kolektif." } };
      const name = typeof body.name === "string" ? body.name.trim() : "";
      const postedId = typeof body.id === "string" ? body.id.trim() : "";
      const existingId = postedId.includes(":") && /^[0-9a-f-]{36}$/i.test(postedId.slice(0, postedId.indexOf(":"))) ? postedId.slice(0, postedId.indexOf(":")) : postedId;
      if (existingId) {
        const located = caller.role === "loket" ? await groupsOf(caller.id) : await legacyScoped(env, caller);
        const row = located.find((item) => item.id === existingId);
        if (!row && body.action === "delete") return { status: 200, body: { row: { id: existingId }, missing: true } };
        if (!row && !name) return { status: 404, body: { error: "Kelompok kolektif tidak ditemukan. Saldo tidak diubah." } };
        if (!row) {
          const requested = caller.role === "loket" ? caller.id : (typeof body.ownerId === "string" ? body.ownerId : caller.id);
          const chain = await chainFor(env, requested);
          if (!chain || !seesChain(caller, chain)) return { status: 403, body: { error: "Loket tujuan tidak ada di jaringan Anda. Saldo tidak diubah." } };
          const brief = await profileBrief(env, chain.loketId);
          const created = stampRow(normalizeCollective({
            id: /^[0-9a-f-]{36}$/i.test(existingId) ? existingId : crypto.randomUUID(),
            ownerId: chain.loketId,
            ownerName: brief?.full_name || brief?.username || caller.username || "Loket",
            loketCode: brief?.loket_code || (caller.role === "loket" ? await ensureLoketCode(env, caller.id) : ""),
            name,
            collector: typeof body.collector === "string" && body.collector.trim() ? body.collector.trim() : name,
            category: typeof body.category === "string" ? body.category.trim() : "",
            members: mapMembers(body) ?? [],
            status: body.status === "nonaktif" ? "nonaktif" : "aktif",
            createdAt: new Date().toISOString(),
          }), chain);
          return { status: 200, body: { row: await persist(created) } };
        }
        const currentChain = await chainFor(env, row.loketId || row.ownerId);
        if (!currentChain || !seesChain(caller, currentChain)) return { status: 404, body: { error: "Kelompok kolektif tidak ditemukan." } };
        if (body.action === "delete") {
          const ownerId = currentChain.loketId;
          const next = (await groupsOf(ownerId)).filter((item) => item.id !== existingId);
          await deleteCollectiveTable(env, existingId);
          await mirrorOwner(env, ownerId, next);
          return { status: 200, body: { row: stampRow(row, currentChain) } };
        }
        if (name) row.name = name;
        if (typeof body.collector === "string" && body.collector.trim()) row.collector = body.collector.trim();
        if (typeof body.category === "string" && body.category.trim()) row.category = body.category.trim();
        if (body.status === "aktif" || body.status === "nonaktif") row.status = body.status;
        const members = mapMembers(body, row.members);
        if (members) {
          row.members = members;
          row.numbers = members.map((item) => item.number);
        }
        let chain = currentChain;
        if (management(caller.role) && typeof body.ownerId === "string" && body.ownerId && body.ownerId !== row.ownerId) {
          const nextChain = await chainFor(env, body.ownerId);
          if (!nextChain || !seesChain(caller, nextChain)) return { status: 403, body: { error: "Loket tujuan tidak ada di jaringan Anda." } };
          const brief = await profileBrief(env, nextChain.loketId);
          row.ownerName = brief?.full_name || brief?.username || "Loket";
          row.loketCode = brief?.loket_code || "";
          chain = nextChain;
        }
        const saved = await persist(stampRow(row, chain));
        return { status: 200, body: { row: saved } };
      }
      if (!name) return { status: 400, body: { error: "Nama kolektif wajib diisi." } };
      const requested = caller.role === "loket" ? caller.id : (typeof body.ownerId === "string" ? body.ownerId : "");
      if (!requested) return { status: 400, body: { error: "Pilih loket pemilik grup." } };
      const chain = await chainFor(env, requested);
      if (!chain || !seesChain(caller, chain)) return { status: 403, body: { error: "Loket tujuan tidak ada di jaringan Anda." } };
      const brief = await profileBrief(env, chain.loketId);
      const row = stampRow(normalizeCollective({
        id: crypto.randomUUID(),
        ownerId: chain.loketId,
        ownerName: brief?.full_name || brief?.username || caller.username || "Loket",
        loketCode: brief?.loket_code || (caller.role === "loket" ? await ensureLoketCode(env, caller.id) : ""),
        name,
        collector: typeof body.collector === "string" && body.collector.trim() ? body.collector.trim() : name,
        category: typeof body.category === "string" ? body.category.trim() : "",
        members: mapMembers(body) ?? [],
        status: body.status === "nonaktif" ? "nonaktif" : "aktif",
        createdAt: new Date().toISOString(),
      }), chain);
      return { status: 200, body: { row: await persist(row) } };
    }
    if (pathname === "/api/kolektif/bills" && method === "POST") {
      if (caller.role !== "loket") return { status: 403, body: { error: "Hanya Loket yang dapat memperbarui daftar tagihan." } };
      const owned = await groupsOf(caller.id);
      const postedBillId = String(body.id ?? "").trim();
      const billId = postedBillId.includes(":") && /^[0-9a-f-]{36}$/i.test(postedBillId.slice(0, postedBillId.indexOf(":"))) ? postedBillId.slice(0, postedBillId.indexOf(":")) : postedBillId;
      const row = owned.find((item) => item.id === billId && (item.ownerId === caller.id || item.loketId === caller.id));
      if (!row) return { status: 404, body: { error: "Kelompok kolektif tidak ditemukan. Status lunas di layar tetap, saldo tidak diubah." } };
      const chain = await chainFor(env, caller.id);
      if (!chain || !seesChain(caller, chain)) return { status: 404, body: { error: "Kelompok kolektif tidak ditemukan." } };
      const bills = Array.isArray(body.bills) ? body.bills as Bill[] : [];
      row.bills = bills.map((bill) => ({
        number: String(bill.number ?? ""),
        name: String(bill.name ?? "").replace(/^pelanggan(\s+\d+)?$/i, ""),
        product: String(bill.product ?? ""),
        period: String(bill.period ?? ""),
        total: Number(bill.total) || 0,
        status: bill.status === "LUNAS" || bill.status === "LAINNYA" ? bill.status : "BL LNS",
        note: String(bill.note ?? ""),
        sku: String(bill.sku ?? ""),
        providerRef: String(bill.providerRef ?? ""),
        menuCategory: String(bill.menuCategory ?? ""),
        menuProduct: String(bill.menuProduct ?? ""),
        tagihan: Number(bill.tagihan) || 0,
        denda: Number(bill.denda) || 0,
        adminFee: Number(bill.adminFee) || 0,
        providerCost: Number(bill.providerCost) || 0,
        stand: String(bill.stand ?? ""),
        checkedAt: Number(bill.checkedAt) || 0,
      }));
      if (body.paid === true) {
        const paid = row.bills.filter((bill) => bill.status === "LUNAS");
        const count = Number(body.paidCount);
        const total = Number(body.paidTotal);
        row.history.unshift({
          at: new Date().toISOString(),
          count: Number.isFinite(count) && count > 0 ? count : paid.length,
          total: Number.isFinite(total) && total > 0 ? total : paid.reduce((sum, bill) => sum + bill.total, 0),
        });
      }
      await persist(stampRow(row, chain));
      return { status: 200, body: { row } };
    }
  }

  if (!management(caller.role) && pathname !== "/api/runtext" && pathname !== "/api/runtime") return null;

  if ((pathname === "/api/runtext" || pathname === "/api/runtime") && method === "GET") {
    const data = readOps();
    const mitraId = await mitraScope(caller, env);
    const visible = activeNotices(data.runNotices)
      .filter((item) => noticeVisible(item, caller.role, mitraId, caller.id))
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
    const editable = caller.role === "super_admin"
      ? activeNotices(data.runNotices).filter((item) => item.authorRole === "super_admin")
      : caller.role === "mitra"
        ? activeNotices(data.runNotices).filter((item) => item.authorId === caller.id)
        : [];
    return { status: 200, body: { text: visible[0]?.text ?? "", notices: editable } };
  }
  if (pathname === "/api/runtext" && method === "POST") {
    if (caller.role !== "super_admin" && caller.role !== "mitra") {
      return { status: 403, body: { error: "Hanya Super Admin dan Mitra yang dapat menulis running text." } };
    }
    const text = typeof body.text === "string" ? body.text.trim().slice(0, 240) : "";
    const data = readOps();
    data.runText = "";
    const now = new Date();
    const expiresAt = new Date(now.getTime() + WEEK_MS).toISOString();
    if (caller.role === "mitra") {
      data.runNotices = data.runNotices.filter((item) => item.authorId !== caller.id);
      if (text) {
        data.runNotices.unshift({
          id: crypto.randomUUID(),
          text,
          authorId: caller.id,
          authorRole: "mitra",
          target: "mitra",
          mitraId: caller.id,
          updatedAt: now.toISOString(),
          expiresAt,
        });
      }
    } else {
      const target = body.target === "mitra" ? "mitra" : "all";
      const mitraId = target === "mitra" && typeof body.mitraId === "string" ? body.mitraId : null;
      if (target === "mitra" && !mitraId) return { status: 400, body: { error: "Pilih mitra tujuan." } };
      data.runNotices = data.runNotices.filter((item) => !(item.authorRole === "super_admin" && item.target === target && item.mitraId === mitraId));
      if (text) {
        data.runNotices.unshift({
          id: crypto.randomUUID(),
          text,
          authorId: caller.id,
          authorRole: "super_admin",
          target,
          mitraId,
          updatedAt: now.toISOString(),
          expiresAt,
        });
      }
    }
    writeOps(data);
    return { status: 200, body: { text } };
  }
  if (pathname === "/api/account-status" && method === "POST") {
    return setManagedActive(authorization, String(body.userId ?? ""), body.active !== false, env);
  }
  if (pathname === "/api/balances" && method === "GET") {
    const wallets = await listWalletBalances(env, caller.id);
    if (caller.role === "super_admin") return { status: 200, body: { wallets } };
    const scope = await networkLoketIds(authorization, env);
    const allowed = new Set([caller.id, ...(scope ?? [])]);
    const visible = Object.fromEntries(Object.entries(wallets).filter(([id]) => allowed.has(id)));
    return { status: 200, body: { wallets: visible } };
  }
  if (pathname === "/api/block-loket" && method === "POST") {
    const result = await setLoketActive(authorization, String(body.userId ?? ""), body.active !== false, env);
    return result;
  }
  return null;
}
