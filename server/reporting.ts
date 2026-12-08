import type { LedgerEnv } from "./ledger";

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

function moneyOf(total: number, tagihan: number, admin: number, denda: number) {
  const bill = tagihan > 0 ? tagihan : Math.max(0, total - admin - denda);
  return { lembar: 1, tagihan: bill, harga: bill, admin, denda, total, gap: bill + admin + denda - total };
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
  const switcherRef = text(row.switcher_ref) || text(row.provider_reference) || text(meta.refId) || text(meta.sn);
  const qris = /qris/i.test(`${productName} ${category}`);
  const total = num(row.amount);
  const admin = num(row.admin_fee) || num(meta.adminFee);
  const denda = num(row.denda) || num(meta.denda);
  const tagihan = num(row.tagihan) || num(meta.tagihan);
  return {
    id: text(row.id),
    at: text(row.created_at),
    status: text(row.status) || "pending",
    picId: pic?.username || (pic ? pic.id.slice(0, 8) : ""),
    picName: labelOf(pic),
    loketId,
    loketCode: text(row.loket_code) || loket?.loket_code || "",
    loketName: text(row.loket_name) || labelOf(loket),
    operatorId,
    operatorCode: operator?.username || operator?.loket_code || "",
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
    ...moneyOf(total, tagihan, admin, denda),
  };
}

function visible(caller: Caller, line: { loketId: string; operatorId: string; submitraId: string | null; mitraId: string | null }) {
  if (caller.role === "super_admin") return true;
  if (caller.role === "loket") return line.loketId === caller.id || line.operatorId === caller.id;
  if (caller.role === "submitra") return line.submitraId === caller.id;
  if (caller.role === "mitra") return line.mitraId === caller.id;
  return false;
}

async function peopleMap(env: LedgerEnv) {
  const loaded = await readRows(env, "profiles?select=id,role,full_name,username,loket_code,parent_id,mitra_id,created_by&order=created_at.asc");
  const people = new Map<string, Person>();
  for (const row of loaded.rows) {
    const person = personFrom(row);
    if (person.id) people.set(person.id, person);
  }
  return people;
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
  if (meta.sn) facts.switcher_ref = meta.sn;
  else if (meta.refId) facts.switcher_ref = meta.refId;
  if (/qris/i.test(`${meta.kind || ""} ${meta.buyerSkuCode || ""}`) && (meta.refId || meta.sn)) {
    facts.qris_reference = meta.refId || meta.sn;
  }
  if (Object.keys(facts).length === 0) return;
  await fetch(`${env.supabaseUrl}/rest/v1/transactions?id=eq.${encodeURIComponent(id)}`, {
    method: "PATCH",
    headers: { ...headers(env), "Content-Type": "application/json", Prefer: "return=minimal" },
    body: JSON.stringify(facts),
    signal: AbortSignal.timeout(12_000),
  }).catch(() => undefined);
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
  const key = `${caller.role}:${caller.id}`;
  const cached = curveCache.get(key);
  if (cached && Date.now() - cached.at < 20_000) return { status: 200, body: cached.body };
  const since = jakartaDay(new Date(Date.now() - 100 * 24 * 60 * 60 * 1000));
  let response: Response;
  try {
    response = await fetch(`${env.supabaseUrl}/rest/v1/rpc/sale_curve`, {
      method: "POST",
      headers: { ...headers(env), "Content-Type": "application/json" },
      body: JSON.stringify({ p_actor: caller.id, p_role: caller.role, p_since: since }),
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

export async function handleReporting(method: string, pathname: string, search: string, caller: Caller, env: LedgerEnv) {
  if (method !== "GET") return { status: 405, body: { error: "Metode tidak didukung." } };
  if (!["super_admin", "mitra", "submitra", "loket"].includes(caller.role)) {
    return { status: 403, body: { error: "Anda tidak dapat melihat laporan ini." } };
  }
  if (pathname === "/api/reporting/curve") return saleCurve(env, caller);
  const people = await peopleMap(env);

  if (pathname === "/api/reporting/trail") {
    const id = new URLSearchParams(search).get("id") || "";
    if (!/^[0-9a-f-]{36}$/i.test(id)) return { status: 400, body: { error: "Transaksi tidak valid." } };
    const sale = await readRows(env, `transactions?id=eq.${id}&select=*`);
    const row = sale.rows[0];
    if (!row) return { status: 404, body: { error: "Transaksi tidak ditemukan." } };
    const line = lineFromTransaction(row, people);
    if (!visible(caller, line)) return { status: 403, body: { error: "Transaksi ini di luar jangkauan akun Anda." } };
    const [history, funds, audits] = await Promise.all([
      readRows(env, `transaction_status_history?transaction_id=eq.${id}&select=*&order=created_at.asc`),
      readRows(env, `fund_entries?ticket_id=eq.${id}&select=*&order=at.asc`),
      readRows(env, `audit_logs?target_id=eq.${id}&select=*&order=created_at.asc`),
    ]);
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
        detail: `${text(item.direction) === "credit" ? "Masuk" : "Keluar"} ${num(item.amount)} · saldo ${num(item.balance_after)} · ${text(item.note) || text(item.route)}`,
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
  const loaded = await readRows(env, "transactions?select=*&order=created_at.desc");
  if (loaded.error && loaded.rows.length === 0) return { status: 502, body: { error: loaded.error } };
  const lines = loaded.rows
    .filter((row) => text(row.channel) !== "simulation")
    .map((row) => lineFromTransaction(row, people))
    .filter((line) => visible(caller, line));
  return { status: 200, body: { lines } };
}
