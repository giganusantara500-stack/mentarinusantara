import { saneMentariFee, sheetCount } from "../src/lib/billQueue";
import { resolveDeskWallet, type LedgerEnv, type LoketSale } from "./ledger";

interface Caller {
  id: string;
  role: string;
}

interface Person {
  id: string;
  role: string;
  full_name: string;
  username: string;
  loket_code: string;
  parent_id: string;
  mitra_id: string;
  created_by: string;
}

interface MoneyMeta {
  tagihan?: number;
  denda?: number;
  adminFee?: number;
  collfee?: number;
  period?: string;
  buyerSkuCode?: string;
  refId?: string;
  sn?: string;
  billerRef?: string;
  kind?: string;
  costPrice?: number;
  sellPrice?: number;
  profit?: number;
}

function canonRole(value: unknown) {
  const stored = String(value ?? "").trim().toLowerCase().replace(/[\s-]+/g, "_");
  if (stored === "super_admin" || stored === "superadmin") return "super_admin";
  if (stored === "submitra" || stored === "sub_mitra") return "submitra";
  if (stored === "mitra" || stored === "loket") return stored;
  return "";
}

function text(value: unknown) {
  return typeof value === "string" ? value.trim() : "";
}

function num(value: unknown) {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? Math.round(parsed) : 0;
}

function headers(env: LedgerEnv) {
  return { apikey: env.serviceRoleKey, Authorization: `Bearer ${env.serviceRoleKey}` };
}

async function readRows(env: LedgerEnv, path: string) {
  const rows: Record<string, unknown>[] = [];
  for (let offset = 0; offset < 4000; offset += 1000) {
    const response = await fetch(`${env.supabaseUrl}/rest/v1/${path}`, {
      headers: { ...headers(env), Range: `${offset}-${offset + 999}` },
      signal: AbortSignal.timeout(20_000),
    });
    const body = await response.json().catch(() => null);
    if (!response.ok || !Array.isArray(body)) {
      const message = body && typeof body === "object" && "message" in body ? String(body.message) : "Data laporan tidak terbaca.";
      return { rows, error: message };
    }
    rows.push(...body);
    if (body.length < 1000) break;
  }
  return { rows, error: "" };
}

function personFrom(row: Record<string, unknown>): Person {
  return {
    id: text(row.id),
    role: canonRole(row.role),
    full_name: text(row.full_name),
    username: text(row.username),
    loket_code: text(row.loket_code),
    parent_id: text(row.parent_id),
    mitra_id: text(row.mitra_id),
    created_by: text(row.created_by),
  };
}

function labelOf(person?: Person) {
  if (!person) return "";
  return person.full_name || person.username || "";
}

function chainOf(startId: string, people: Map<string, Person>) {
  const seen = new Set<string>();
  let current = people.get(startId);
  let submitra = "";
  let mitra = "";
  let superAdmin = "";
  let steps = 0;
  while (current && steps < 6 && !seen.has(current.id)) {
    seen.add(current.id);
    steps += 1;
    if (current.role === "submitra" && !submitra) submitra = current.id;
    if (current.role === "mitra" && !mitra) mitra = current.id;
    if (current.role === "super_admin" && !superAdmin) superAdmin = current.id;
    const next = current.parent_id || current.created_by || current.mitra_id;
    if (!next || next === current.id) break;
    current = people.get(next);
  }
  if (!mitra) {
    const self = people.get(startId);
    if (self?.mitra_id) mitra = self.mitra_id;
  }
  return { submitra, mitra, superAdmin };
}

function metaOf(row: Record<string, unknown>) {
  const raw = row.provider_response;
  return raw && typeof raw === "object" ? raw as Record<string, unknown> : {};
}

function moneyOf(total: number, tagihan: number, admin: number, denda: number, period: string, status: string) {
  const bill = tagihan > 0 ? tagihan : Math.max(0, total - admin - denda);
  const bank = admin > 0 ? admin : (tagihan > 0 ? Math.max(0, total - bill - denda) : 0);
  const priced = tagihan > 0 ? tagihan : Math.max(0, total - bank - denda);
  return { lembar: sheetCount(period, total, status), tagihan: priced, harga: priced, admin: bank, denda, total, gap: priced + bank + denda - total };
}

function tokenText(value: string) {
  const digits = value.replace(/\D/g, "");
  if (digits.length < 16 || digits.length > 24) return "";
  return digits.replace(/(\d{4})(?=\d)/g, "$1 ").trim();
}

export function lineFromTransaction(row: Record<string, unknown>, people: Map<string, Person>) {
  const meta = metaOf(row);
  const loketId = text(row.loket_id) || text(row.user_id);
  const operatorId = text(row.operator_id) || text(row.user_id) || loketId;
  const walked = chainOf(loketId, people);
  const submitraId = text(row.submitra_id) || walked.submitra;
  const mitraId = text(row.mitra_id) || walked.mitra;
  const superAdminId = text(row.super_admin_id) || walked.superAdmin;
  const loket = people.get(loketId);
  const operator = people.get(operatorId) || loket;
  const pic = people.get(mitraId) || people.get(submitraId);
  const productName = text(row.product_name_snapshot);
  const category = text(row.category_slug_snapshot);
  const referenceNo = text(row.reference_no) || text(row.client_ref) || text(row.idempotency_key) || text(row.invoice_code);
  const switcherRef = text(row.switcher_ref) || text(meta.billerRef) || text(row.provider_reference) || text(meta.refId);
  const qris = /qris/i.test(`${productName} ${category}`);
  const total = num(row.amount);
  const admin = num(row.admin_fee) || num(meta.adminFee);
  const denda = num(row.denda) || num(meta.denda);
  const tagihan = num(row.tagihan) || num(meta.tagihan);
  const storedFee = num(row.profit) || num(meta.profit);
  const cost = num(row.cost_price) || num(meta.providerCost) || num(meta.costPrice);
  const counted = text(row.status) === "success" && total >= 1000 && text(row.channel) !== "simulation";
  const period = text(row.period) || text(meta.period);
  const fee = counted ? saneMentariFee({ amount: total, profit: storedFee, providerCost: cost, adminFee: admin, sheets: sheetCount(period, total, "success") }) : 0;
  return {
    id: text(row.id),
    at: text(row.created_at),
    status: text(row.status),
    picId: pic?.username || (pic ? pic.id.slice(0, 8) : ""),
    picName: labelOf(pic),
    loketId,
    loketCode: text(row.loket_code) || loket?.loket_code || "",
    loketName: text(row.loket_name) || labelOf(loket),
    operatorId,
    operatorCode: operator?.username || operator?.loket_code || text(meta.actor),
    origin: text(meta.origin),
    submitraName: labelOf(people.get(submitraId)),
    submitraId: submitraId || null,
    mitraId: mitraId || null,
    superAdminId: superAdminId || null,
    referenceNo,
    switcherRef,
    qrisReference: text(row.qris_reference) || (qris ? switcherRef || referenceNo : ""),
    productCode: text(row.product_code) || text(meta.buyerSkuCode) || category,
    productName,
    category,
    customerNumber: text(row.customer_number),
    customerName: text(row.customer_name) || text(meta.customerName),
    period: text(row.period) || text(meta.period),
    token: tokenText(text(meta.sn) || text(meta.token) || ""),
    fee,
    ...moneyOf(total, tagihan, admin, denda, text(row.period) || text(meta.period), text(row.status)),
  };
}

async function loketDeskId(env: LedgerEnv, caller: Caller) {
  if (caller.role !== "loket") return caller.id;
  const desk = await resolveDeskWallet(env, caller.id);
  return desk.walletId || caller.id;
}

function visible(caller: Caller, line: { loketId: string; operatorId: string; submitraId: string | null; mitraId: string | null }, network?: { loket: Set<string>; submitra: Set<string> }, deskId = "") {
  if (caller.role === "super_admin") return true;
  if (caller.role === "loket") {
    const desk = deskId || caller.id;
    return line.loketId === desk || line.loketId === caller.id || line.operatorId === desk || line.operatorId === caller.id;
  }
  if (caller.role === "submitra") return line.submitraId === caller.id || Boolean(network?.loket.has(line.loketId) || network?.loket.has(line.operatorId));
  if (caller.role === "mitra") return line.mitraId === caller.id || Boolean(network?.loket.has(line.loketId) || network?.loket.has(line.operatorId) || (line.submitraId && network?.submitra.has(line.submitraId)));
  return false;
}

async function peopleByIds(env: LedgerEnv, ids: string[]) {
  const unique = [...new Set(ids.filter((id) => /^[0-9a-f-]{36}$/i.test(id)))];
  const people = new Map<string, Person>();
  for (let index = 0; index < unique.length; index += 80) {
    const chunk = unique.slice(index, index + 80).map((id) => encodeURIComponent(id)).join(",");
    const selects = [
      "id,role,full_name,username,loket_code,parent_id,mitra_id,created_by",
      "id,role,username,loket_code,parent_id,mitra_id,created_by",
      "id,role,username,parent_id,created_by",
    ];
    let loaded = { rows: [] as Record<string, unknown>[], error: "Profil belum terbaca." };
    for (const select of selects) {
      loaded = await readRows(env, `profiles?select=${select}&id=in.(${chunk})`);
      if (!loaded.error) break;
    }
    for (const row of loaded.rows) {
      const person = personFrom(row);
      if (person.id) people.set(person.id, person);
    }
  }
  return people;
}

async function peopleReach(env: LedgerEnv, ids: string[]) {
  const people = await peopleByIds(env, ids);
  for (let step = 0; step < 5; step += 1) {
    const more = [...people.values()].flatMap((person) => [person.parent_id, person.created_by, person.mitra_id]).filter((id) => id && !people.has(id));
    if (more.length === 0) break;
    const extra = await peopleByIds(env, more);
    for (const [id, person] of extra) people.set(id, person);
  }
  return people;
}

async function loadProfiles(env: LedgerEnv, filter: string) {
  const selects = ["id,role,parent_id,created_by,mitra_id", "id,role,parent_id,mitra_id", "id,role,parent_id"];
  for (const select of selects) {
    const loaded = await readRows(env, `profiles?select=${select}&${filter}&limit=200`);
    if (!loaded.error) return loaded.rows.map(personFrom).filter((person) => person.id);
  }
  return [] as Person[];
}

async function downline(env: LedgerEnv, caller: Caller) {
  const loket = new Set<string>();
  const submitra = new Set<string>();
  if (caller.role === "submitra") {
    const rows = await loadProfiles(env, `or=(parent_id.eq.${caller.id},created_by.eq.${caller.id})`);
    for (const row of rows) if (row.role === "loket") loket.add(row.id);
  }
  if (caller.role === "mitra") {
    const rows = await loadProfiles(env, `or=(parent_id.eq.${caller.id},created_by.eq.${caller.id},mitra_id.eq.${caller.id})`);
    const submitraIds: string[] = [];
    for (const row of rows) {
      if (row.role === "submitra") {
        submitra.add(row.id);
        submitraIds.push(row.id);
      }
      if (row.role === "loket") loket.add(row.id);
    }
    const childIds = submitraIds.slice(0, 40);
    if (childIds.length > 0) {
      const children = await loadProfiles(env, `or=(parent_id.in.(${childIds.join(",")}),created_by.in.(${childIds.join(",")}))`);
      for (const row of children) if (row.role === "loket") loket.add(row.id);
    }
  }
  return { loket, submitra };
}

function rowActorIds(row: Record<string, unknown>) {
  return [text(row.loket_id), text(row.user_id), text(row.operator_id), text(row.submitra_id), text(row.mitra_id), text(row.super_admin_id), text(row.actor_id), text(row.changed_by)];
}

function quoted(value: string) {
  return value.replace(/[%*,()]/g, "").trim().slice(0, 80);
}

function isUuid(value: string) {
  return /^[0-9a-f-]{36}$/i.test(value);
}

function currentMonthBounds() {
  const today = jakartaDay();
  const month = today.slice(0, 7);
  const [year, part] = month.split("-").map(Number);
  const last = new Date(Date.UTC(year, part, 0)).getUTCDate();
  return { from: `${month}-01`, to: `${month}-${String(last).padStart(2, "0")}` };
}

function dayWindow(from: string, to: string, maxDays: number) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(from) || !/^\d{4}-\d{2}-\d{2}$/.test(to) || from > to) return null;
  const [fromYear, fromMonth, fromDay] = from.split("-").map(Number);
  const [toYear, toMonth, toDay] = to.split("-").map(Number);
  const startUtc = Date.UTC(fromYear, fromMonth - 1, fromDay);
  const endUtc = Date.UTC(toYear, toMonth - 1, toDay);
  const days = Math.round((endUtc - startUtc) / 86_400_000) + 1;
  if (days < 1 || days > maxDays) return null;
  const endText = new Date(endUtc + 86_400_000).toISOString().slice(0, 10);
  return { start: `${from}T00:00:00.000+07:00`, end: `${endText}T00:00:00.000+07:00` };
}

async function accountIds(env: LedgerEnv, role: string, raw: string) {
  const query = quoted(raw);
  if (!query || query === "semua") return { ids: [] as string[], open: true };
  if (isUuid(query)) return { ids: [query], open: false };
  const looks = [
    `or=(full_name.ilike.*${encodeURIComponent(query)}*,username.ilike.*${encodeURIComponent(query)}*,loket_code.ilike.*${encodeURIComponent(query)}*)`,
    `or=(username.ilike.*${encodeURIComponent(query)}*,loket_code.ilike.*${encodeURIComponent(query)}*)`,
    `username=ilike.*${encodeURIComponent(query)}*`,
  ];
  let loaded = { rows: [] as Record<string, unknown>[], error: "Akun belum terbaca." };
  for (const look of looks) {
    loaded = await readRows(env, `profiles?select=id&role=eq.${encodeURIComponent(role)}&${look}&limit=41`);
    if (!loaded.error) break;
  }
  if (loaded.error && loaded.rows.length === 0) return { ids: [] as string[], open: false, error: loaded.error };
  const ids = loaded.rows.map((row) => text(row.id)).filter(isUuid);
  return { ids, open: false, overflow: ids.length > 40 };
}

export async function stampSaleBook(env: LedgerEnv, id: string, meta: MoneyMeta) {
  if (!env.supabaseUrl || !env.serviceRoleKey || !id) return;
  const facts: Record<string, unknown> = {};
  if (meta.tagihan != null) facts.tagihan = num(meta.tagihan);
  if (meta.denda != null) facts.denda = num(meta.denda);
  if (meta.adminFee != null) facts.admin_fee = num(meta.adminFee);
  if (meta.collfee != null) facts.collfee = num(meta.collfee);
  if (meta.costPrice != null) facts.cost_price = num(meta.costPrice);
  if (meta.sellPrice != null) facts.sell_price = num(meta.sellPrice);
  if (meta.profit != null) facts.profit = num(meta.profit);
  if (meta.period) facts.period = meta.period;
  if (meta.buyerSkuCode) facts.product_code = meta.buyerSkuCode;
  if (meta.refId) facts.reference_no = meta.refId;
  if (meta.billerRef) facts.switcher_ref = meta.billerRef;
  else if (meta.sn) facts.switcher_ref = meta.sn;
  else if (meta.refId) facts.switcher_ref = meta.refId;
  if (/qris/i.test(`${meta.kind || ""} ${meta.buyerSkuCode || ""}`) && (meta.refId || meta.sn)) {
    facts.qris_reference = meta.refId || meta.sn;
  }
  if (Object.keys(facts).length > 0) {
    await fetch(`${env.supabaseUrl}/rest/v1/transactions?id=eq.${encodeURIComponent(id)}`, {
      method: "PATCH",
      headers: { ...headers(env), "Content-Type": "application/json", Prefer: "return=minimal" },
      body: JSON.stringify(facts),
      signal: AbortSignal.timeout(12_000),
    }).catch(() => undefined);
  }
  await ensureSaleChain(env, id).catch(() => undefined);
}

async function ensureSaleChain(env: LedgerEnv, id: string) {
  const loaded = await readRows(env, `transactions?id=eq.${encodeURIComponent(id)}&select=id,user_id,loket_id,submitra_id,mitra_id,super_admin_id&limit=1`);
  const row = loaded.rows[0];
  if (!row || loaded.error) return;
  const owner = text(row.loket_id) || text(row.user_id);
  if (!owner) return;
  if (text(row.loket_id) && text(row.submitra_id) && text(row.mitra_id) && text(row.super_admin_id)) return;
  const people = await peopleReach(env, [owner]);
  const chain = chainOf(owner, people);
  let superAdmin = chain.superAdmin;
  if (!superAdmin && !text(row.super_admin_id)) {
    const admins = await loadProfiles(env, `or=(role.eq.super_admin,role.eq.superadmin)&order=created_at.asc`);
    superAdmin = admins.find((person) => person.role === "super_admin")?.id || "";
  }
  const patch: Record<string, string> = {};
  if (!text(row.loket_id)) patch.loket_id = owner;
  if (!text(row.submitra_id) && chain.submitra) patch.submitra_id = chain.submitra;
  if (!text(row.mitra_id) && chain.mitra) patch.mitra_id = chain.mitra;
  if (!text(row.super_admin_id) && superAdmin) patch.super_admin_id = superAdmin;
  if (Object.keys(patch).length === 0) return;
  await fetch(`${env.supabaseUrl}/rest/v1/transactions?id=eq.${encodeURIComponent(id)}`, {
    method: "PATCH",
    headers: { ...headers(env), "Content-Type": "application/json", Prefer: "return=minimal" },
    body: JSON.stringify(patch),
    signal: AbortSignal.timeout(12_000),
  }).catch(() => undefined);
}

function linkedSale(row: Record<string, unknown>): LoketSale & { submitraId: string | null; mitraId: string | null; superAdminId: string | null } {
  const meta = metaOf(row);
  const status = text(row.status);
  return {
    id: text(row.id),
    loketId: text(row.loket_id) || text(row.user_id),
    loketCode: text(row.loket_code),
    loketName: text(row.loket_name),
    category: text(row.category_slug_snapshot),
    product: text(row.product_name_snapshot),
    customerNumber: text(row.customer_number),
    customerName: text(row.customer_name) || text(meta.customerName),
    amount: num(row.amount),
    tagihan: num(row.tagihan) || num(meta.tagihan),
    denda: num(row.denda) || num(meta.denda),
    adminFee: num(row.admin_fee) || num(meta.adminFee),
    collfee: num(row.collfee) || num(meta.collfee),
    period: text(row.period) || text(meta.period),
    clientRef: text(row.client_ref) || text(row.reference_no) || text(row.idempotency_key),
    operatorName: text(meta.actor),
    origin: text(meta.origin),
    sn: text(meta.sn) || text(meta.token),
    status: status === "success" || status === "pending" || status === "failed" || status === "refunded" ? status : "pending",
    channel: text(row.channel) === "simulation" ? "simulation" : "production",
    createdAt: text(row.created_at),
    submitraId: text(row.submitra_id) || null,
    mitraId: text(row.mitra_id) || null,
    superAdminId: text(row.super_admin_id) || null,
  };
}

export async function recentNetworkSales(env: LedgerEnv, caller: Caller) {
  if (!env.supabaseUrl || !env.serviceRoleKey) return [];
  if (!["loket", "submitra", "mitra", "super_admin"].includes(caller.role)) return [];
  const since = jakartaDay(new Date(Date.now() - 14 * 24 * 60 * 60 * 1000));
  const network = await downline(env, caller);
  const groups = ["or(channel.eq.production,channel.is.null)"];
  const scope = (column: string, ids: string[]) => ids.length === 1 ? `${column}.eq.${ids[0]}` : `${column}.in.(${ids.slice(0, 80).join(",")})`;
  if (caller.role === "loket") {
    const desk = await loketDeskId(env, caller);
    const ids = [...new Set([desk, caller.id].filter(Boolean))];
    groups.push(`or(${ids.flatMap((id) => [`loket_id.eq.${id}`, `user_id.eq.${id}`, `operator_id.eq.${id}`]).join(",")})`);
  }
  if (caller.role === "submitra" || caller.role === "mitra") {
    const ids = [...network.loket].slice(0, 80);
    const parts = [`user_id.eq.${caller.id}`];
    if (caller.role === "submitra") parts.push(`submitra_id.eq.${caller.id}`);
    if (caller.role === "mitra") parts.push(`mitra_id.eq.${caller.id}`);
    if (ids.length) {
      parts.push(scope("loket_id", ids));
      parts.push(scope("user_id", ids));
    }
    if (caller.role === "mitra" && network.submitra.size) parts.push(scope("submitra_id", [...network.submitra]));
    groups.push(`or(${parts.join(",")})`);
  }
  const filter = `&and=(${groups.join(",")})`;
  const loaded = await readRows(env, `transactions?select=id,created_at,status,channel,loket_id,user_id,submitra_id,mitra_id,super_admin_id,loket_code,loket_name,product_name_snapshot,category_slug_snapshot,customer_number,customer_name,period,amount,admin_fee,denda,tagihan,collfee,client_ref,reference_no,idempotency_key,provider_response&status=in.(success,pending)&created_at=gte.${encodeURIComponent(`${since}T00:00:00+07:00`)}&order=created_at.desc&limit=300${filter}`);
  if (loaded.error) return [];
  return loaded.rows.filter((row) => text(row.channel) !== "simulation").map(linkedSale);
}

function actorName(id: string, people: Map<string, Person>) {
  if (!id) return "Sistem";
  return labelOf(people.get(id)) || id.slice(0, 8);
}

const curveCache = new Map<string, { at: number; body: Record<string, unknown> }>();

function jakartaDay(now = new Date()) {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Jakarta", year: "numeric", month: "2-digit", day: "2-digit" }).format(now);
}

export async function saleCurve(env: LedgerEnv, caller: Caller) {
  if (!["super_admin", "mitra", "submitra", "loket"].includes(caller.role)) {
    return { status: 403, body: { error: "Anda tidak dapat melihat kurva ini." } };
  }
  const actor = caller.role === "loket" ? await loketDeskId(env, caller) : caller.id;
  const key = `${caller.role}:${actor}`;
  const cached = curveCache.get(key);
  if (cached && Date.now() - cached.at < 20_000) return { status: 200, body: cached.body };
  const since = jakartaDay(new Date(Date.now() - 100 * 24 * 60 * 60 * 1000));
  let response: Response;
  try {
    response = await fetch(`${env.supabaseUrl}/rest/v1/rpc/sale_curve`, {
      method: "POST",
      headers: { ...headers(env), "Content-Type": "application/json" },
      body: JSON.stringify({ p_actor: actor, p_role: caller.role, p_since: since }),
      signal: AbortSignal.timeout(4_000),
    });
  } catch {
    return { status: 200, body: { unavailable: true, days: null, error: "Kurva belum terbaca. Grafik yang sudah ada tidak dikosongkan." } };
  }
  const rows = await response.json().catch(() => null);
  if (!response.ok || !Array.isArray(rows)) {
    return { status: 200, body: { unavailable: true, days: null, error: "Kurva belum terbaca. Grafik yang sudah ada tidak dikosongkan." } };
  }
  const todayKey = jakartaDay();
  const monthKey = todayKey.slice(0, 7);
  const days = rows.map((row) => ({
    day: text(row.day),
    count: num(row.success_count),
    amount: num(row.success_amount),
    pendingCount: num(row.pending_count),
    pendingAmount: num(row.pending_amount),
  })).filter((row) => row.day);
  const today = { count: 0, amount: 0 };
  const month = { count: 0, amount: 0 };
  const pending = { count: 0, amount: 0 };
  for (const row of days) {
    if (row.day === todayKey) {
      today.count = row.count;
      today.amount = row.amount;
    }
    if (row.day.startsWith(monthKey)) {
      month.count += row.count;
      month.amount += row.amount;
    }
    pending.count += row.pendingCount;
    pending.amount += row.pendingAmount;
  }
  const body = { days, today, month, pending };
  if (curveCache.size > 100_000) curveCache.clear();
  curveCache.set(key, { at: Date.now(), body });
  return { status: 200, body };
}

function fundDetail(item: Record<string, unknown>) {
  const direction = text(item.direction) === "credit" ? "Masuk" : "Keluar";
  const parts = [`${direction} ${num(item.amount)}`];
  if ("balance_before" in item && item.balance_before != null) parts.push(`saldo sebelum ${num(item.balance_before)}`);
  if ("balance_after" in item && item.balance_after != null) parts.push(`saldo sesudah ${num(item.balance_after)}`);
  if ("cost_price" in item && item.cost_price != null) parts.push(`harga dasar ${num(item.cost_price)}`);
  if ("collfee" in item && item.collfee != null) parts.push(`collfee ${num(item.collfee)}`);
  if ("profit" in item && item.profit != null) parts.push(`fee ${num(item.profit)}`);
  const reference = text(item.reference_no);
  if (reference) parts.push(`ref ${reference}`);
  const note = text(item.note) || text(item.route);
  if (note) parts.push(note);
  return parts.join(" · ");
}

async function reportLines(env: LedgerEnv, caller: Caller, search: string) {
  const query = new URLSearchParams(search.startsWith("?") ? search.slice(1) : search);
  const bounds = currentMonthBounds();
  const from = query.get("from") || bounds.from;
  const to = query.get("to") || bounds.to;
  const window = dayWindow(from, to, 93);
  if (!window) return { status: 400, body: { error: "Rentang laporan paling lama 93 hari. Persempit tanggal." } };
  const status = quoted(query.get("status") || "");
  const product = quoted(query.get("product") || "");
  const needle = quoted(query.get("search") || query.get("q") || "");
  const mitra = await accountIds(env, "mitra", query.get("mitra") || query.get("mitraId") || "");
  const submitra = await accountIds(env, "submitra", query.get("submitra") || query.get("submitraId") || "");
  const loket = await accountIds(env, "loket", query.get("loket") || query.get("loketId") || "");
  if (mitra.error || submitra.error || loket.error) {
    return { status: 502, body: { error: "Akun pada filter belum dapat dibaca." } };
  }
  if (mitra.overflow || submitra.overflow || loket.overflow) {
    return { status: 400, body: { error: "Terlalu banyak akun cocok. Perjelas kode atau nama." } };
  }
  if ((!mitra.open && mitra.ids.length === 0) || (!submitra.open && submitra.ids.length === 0) || (!loket.open && loket.ids.length === 0)) {
    return { status: 200, body: { lines: [], complete: true, notice: "" } };
  }
  const params = new URLSearchParams();
  const columns = ["id", "created_at", "status", "channel", "loket_id", "user_id", "operator_id", "submitra_id", "mitra_id", "super_admin_id", "loket_code", "loket_name", "product_name_snapshot", "category_slug_snapshot", "product_code", "reference_no", "client_ref", "idempotency_key", "invoice_code", "switcher_ref", "provider_reference", "qris_reference", "customer_number", "customer_name", "period", "amount", "admin_fee", "denda", "tagihan", "profit", "cost_price", "note", "provider_response"];
  params.set("created_at", `gte.${window.start}`);
  params.append("created_at", `lt.${window.end}`);
  params.set("order", "created_at.desc");
  const scope = (column: string, ids: string[]) => ids.length === 1 ? `${column}.eq.${ids[0]}` : `${column}.in.(${ids.join(",")})`;
  const network = caller.role === "mitra" || caller.role === "submitra" ? await downline(env, caller) : { loket: new Set<string>(), submitra: new Set<string>() };
  const deskId = caller.role === "loket" ? await loketDeskId(env, caller) : "";
  const ownScope = (ids: string[]) => ids.length === 1 ? `loket_id.eq.${ids[0]},user_id.eq.${ids[0]}` : `${scope("loket_id", ids)},${scope("user_id", ids)}`;
  const groups: string[] = ["or(channel.neq.simulation,channel.is.null)"];
  if (caller.role === "mitra") {
    const ids = [...network.loket].slice(0, 80);
    const subs = [...network.submitra].slice(0, 40);
    const parts = [`mitra_id.eq.${caller.id}`, `user_id.eq.${caller.id}`];
    if (ids.length) parts.push(ownScope(ids));
    if (subs.length) parts.push(scope("submitra_id", subs));
    groups.push(`or(${parts.join(",")})`);
  } else if (!mitra.open) groups.push(`or(${scope("mitra_id", mitra.ids)})`);
  if (caller.role === "submitra") {
    const ids = [...network.loket].slice(0, 80);
    const parts = [`submitra_id.eq.${caller.id}`, `user_id.eq.${caller.id}`];
    if (ids.length) parts.push(ownScope(ids));
    groups.push(`or(${parts.join(",")})`);
  } else if (!submitra.open) groups.push(`or(${scope("submitra_id", submitra.ids)})`);
  if (caller.role === "loket") {
    const ids = [...new Set([deskId, caller.id].filter(Boolean))];
    groups.push(`or(${ids.flatMap((id) => [`loket_id.eq.${id}`, `user_id.eq.${id}`, `operator_id.eq.${id}`]).join(",")})`);
  } else if (!loket.open) groups.push(`or(${scope("loket_id", loket.ids)},${scope("user_id", loket.ids)})`);
  const operator = quoted(query.get("operator") || query.get("operatorId") || "");
  if (operator && operator !== "semua") {
    const matched = await accountIds(env, "loket", operator);
    if (matched.error) return { status: 502, body: { error: "Akun pada filter belum dapat dibaca." } };
    if (matched.overflow) return { status: 400, body: { error: "Terlalu banyak akun cocok. Perjelas kode atau nama." } };
    if (!matched.open && matched.ids.length === 0) return { status: 200, body: { lines: [], complete: true, notice: "" } };
    if (matched.ids.length > 0) groups.push(`or(${scope("operator_id", matched.ids)},${scope("user_id", matched.ids)})`);
  }
  if (status && status !== "semua") params.set("status", `eq.${status}`);
  if (product) {
    const term = encodeURIComponent(product);
    groups.push(`or(product_name_snapshot.ilike.*${term}*,category_slug_snapshot.ilike.*${term}*,product_code.ilike.*${term}*)`);
  }
  if (needle) {
    const term = encodeURIComponent(needle);
    groups.push(`or(customer_number.ilike.*${term}*,customer_name.ilike.*${term}*,reference_no.ilike.*${term}*,product_name_snapshot.ilike.*${term}*)`);
  }
  const filter = groups.length === 1 ? `&${groups[0]}` : groups.length > 1 ? `&and=(${groups.join(",")})` : "";
  const cap = 2000;
  const rows: Record<string, unknown>[] = [];
  let complete = true;
  let select = columns;
  for (let offset = 0; offset < cap; offset += 1000) {
    let response: Response | null = null;
    let body: unknown = null;
    for (let attempt = 0; attempt < 8; attempt += 1) {
      params.set("select", select.join(","));
      response = await fetch(`${env.supabaseUrl}/rest/v1/transactions?${params.toString()}${filter}`, {
        headers: { ...headers(env), Range: `${offset}-${Math.min(offset + 999, cap - 1)}`, Prefer: "count=exact" },
        signal: AbortSignal.timeout(20_000),
      });
      body = await response.json().catch(() => null);
      if (response.ok && Array.isArray(body)) break;
      const message = body && typeof body === "object" && "message" in body ? String((body as { message?: unknown }).message) : "";
      const missing = /column ["']?(?:\w+\.)?([a-z_]+)["']?/i.exec(message)?.[1] || "";
      const next = select.filter((column) => column !== missing);
      if (!missing || next.length === select.length || ["id", "created_at", "status", "user_id", "amount"].includes(missing)) {
        return { status: 502, body: { error: message || "Data laporan tidak terbaca." } };
      }
      select = next;
    }
    if (!response || !Array.isArray(body)) return { status: 502, body: { error: "Data laporan tidak terbaca." } };
    rows.push(...body);
    const total = Number(String(response.headers.get("content-range") || "").split("/")[1]);
    if (body.length < 1000 || offset + body.length >= cap) {
      complete = !Number.isFinite(total) ? body.length < 1000 && offset + body.length < cap : total <= rows.length;
      break;
    }
  }
  const people = await peopleReach(env, rows.flatMap(rowActorIds));
  const lines = rows
    .filter((row) => text(row.channel) !== "simulation")
    .map((row) => lineFromTransaction(row, people))
    .filter((line) => visible(caller, line, network, deskId));
  return {
    status: 200,
    body: {
      lines,
      complete,
      notice: complete ? "" : "Menampilkan 2.000 transaksi terbaru pada filter ini. Persempit tanggal atau akun untuk melihat seluruhnya.",
    },
  };
}

export async function handleReporting(method: string, pathname: string, search: string, caller: Caller, env: LedgerEnv) {
  if (method !== "GET") return { status: 405, body: { error: "Metode tidak didukung." } };
  if (!["super_admin", "mitra", "submitra", "loket"].includes(caller.role)) {
    return { status: 403, body: { error: "Anda tidak dapat melihat laporan ini." } };
  }
  if (pathname === "/api/reporting/curve") return saleCurve(env, caller);

  if (pathname === "/api/reporting/trail") {
    const id = new URLSearchParams(search).get("id") || "";
    if (!/^[0-9a-f-]{36}$/i.test(id)) return { status: 400, body: { error: "Transaksi tidak valid." } };
    const sale = await readRows(env, `transactions?id=eq.${id}&select=*`);
    const row = sale.rows[0];
    if (!row) return { status: 404, body: { error: "Transaksi tidak ditemukan." } };
    const [history, funds, audits] = await Promise.all([
      readRows(env, `transaction_status_history?transaction_id=eq.${id}&select=*&order=created_at.asc`),
      readRows(env, `fund_entries?ticket_id=eq.${id}&select=*&order=at.asc`),
      readRows(env, `audit_logs?target_id=eq.${id}&select=*&order=created_at.asc`),
    ]);
    const people = await peopleByIds(env, [
      ...rowActorIds(row),
      ...history.rows.map((item) => text(item.changed_by)),
      ...funds.rows.map((item) => text(item.actor_id)),
      ...audits.rows.map((item) => text(item.actor_id)),
    ]);
    const line = lineFromTransaction(row, people);
    const deskId = caller.role === "loket" ? await loketDeskId(env, caller) : "";
    if (!visible(caller, line, undefined, deskId)) return { status: 403, body: { error: "Transaksi ini di luar jangkauan akun Anda." } };
    const events: { at: string; actorId: string; actorName: string; kind: string; detail: string; originId: string }[] = [];
    const statusEvents = new Map<string, { at: string; actorId: string; actorName: string; kind: string; detail: string; originId: string }>();
    for (const item of history.rows) {
      const reason = text(item.reason);
      const key = `${text(item.old_status)}>${text(item.new_status)}>${text(item.created_at).slice(0, 19)}`;
      const actorId = text(item.changed_by);
      const event = {
        at: text(item.created_at),
        actorId,
        actorName: actorName(actorId, people),
        kind: "Status",
        detail: `${text(item.old_status) || "—"} → ${text(item.new_status)}${reason ? ` · ${reason}` : ""}`,
        originId: id,
      };
      const current = statusEvents.get(key);
      if (!current || (current.detail.includes("otomatis") && !reason.includes("otomatis"))) statusEvents.set(key, event);
    }
    events.push(...statusEvents.values());
    for (const item of funds.rows) {
      const actorId = text(item.actor_id);
      events.push({
        at: text(item.at),
        actorId,
        actorName: actorName(actorId, people),
        kind: "Mutasi saldo",
        detail: fundDetail(item),
        originId: text(item.ticket_id) || id,
      });
    }
    for (const item of audits.rows) {
      const details = item.details && typeof item.details === "object" ? item.details as Record<string, unknown> : {};
      const actorId = text(item.actor_id) || text(details.actorId);
      events.push({
        at: text(details.at) || text(item.created_at),
        actorId,
        actorName: actorName(actorId, people),
        kind: text(item.action) === "balance.mutation" ? "Audit mutasi" : "Audit",
        detail: text(item.action) === "transaction.status"
          ? `${text(details.from) || "—"} → ${text(details.to) || "—"}`
          : text(item.action),
        originId: text(details.originId) || id,
      });
    }
    events.sort((a, b) => a.at.localeCompare(b.at));
    return { status: 200, body: { line, events } };
  }

  if (pathname !== "/api/reporting") return null;
  return reportLines(env, caller, search);
}
