import { FEE_PER_SHEET_CAP, saneMentariFee, sheetCount } from "../src/lib/billQueue";
import { displayToken } from "./digiflazz";
import { syncOpenNetworkSales } from "./biller";
import type { LedgerEnv } from "./ledger";

interface Caller {
  id: string;
  role: string;
}

interface StoredRow {
  id: string;
  user_id: string;
  product_name_snapshot: string;
  category_slug_snapshot: string;
  customer_number: string;
  customer_name: string | null;
  amount: number;
  cost_price: number;
  sell_price: number;
  profit: number;
  admin_fee?: number | null;
  status: string;
  created_at: string;
  period?: string | null;
  provider_response?: {
    sn?: string;
    tagihan?: number;
    denda?: number;
    providerCost?: number;
    providerAdmin?: number;
    adminFee?: number;
    period?: string;
  } | null;
}

export interface FeeParts {
  nominal: number;
  modal: number;
  h2hFee: number;
  mentariFee: number;
  amount: number;
}

export function splitFee(input: {
  amount: number;
  tagihan: number;
  denda: number;
  providerCost: number;
  providerAdmin: number;
  adminFee?: number;
  profit: number;
  status: string;
  sheets?: number;
}): FeeParts {
  const amount = Math.max(0, Math.round(input.amount) || 0);
  const denda = Math.max(0, Math.round(input.denda) || 0);
  const tagihan = Math.max(0, Math.round(input.tagihan) || 0);
  const nominal = tagihan > 0 ? tagihan : Math.max(0, amount - denda);
  if (input.status !== "success") return { nominal, modal: 0, h2hFee: 0, mentariFee: 0, amount };
  const cost = Math.max(0, Math.round(input.providerCost) || 0);
  const stated = Math.max(0, Math.round(input.providerAdmin) || 0);
  const bank = Math.max(0, Math.round(input.adminFee) || 0);
  const gap = Math.max(0, cost - nominal - denda);
  const h2hFee = stated > 0
    ? (cost >= nominal + denda + stated ? stated : Math.min(stated, gap))
    : (bank > 0 && gap > 0 && gap < bank ? gap : (bank > 0 ? 0 : gap));
  const modal = cost > 0 ? Math.max(0, cost - h2hFee) : nominal;
  const mentariFee = saneMentariFee({ amount, profit: input.profit, providerCost: cost, adminFee: bank, sheets: input.sheets });
  return { nominal, modal, h2hFee, mentariFee, amount };
}

function monthWindow(month: string) {
  const match = /^(\d{4})-(0[1-9]|1[0-2])$/.exec(month);
  if (!match) return null;
  const year = Number(match[1]);
  const part = Number(match[2]);
  const nextMonth = part === 12 ? 1 : part + 1;
  const nextYear = part === 12 ? year + 1 : year;
  const start = `${match[1]}-${match[2]}-01T00:00:00.000+07:00`;
  const end = `${nextYear}-${String(nextMonth).padStart(2, "0")}-01T00:00:00.000+07:00`;
  return { start, end };
}

function currentMonth() {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Jakarta", year: "numeric", month: "2-digit" }).format(new Date());
}

async function readRows(env: LedgerEnv, params: URLSearchParams) {
  const response = await fetch(`${env.supabaseUrl}/rest/v1/transactions?${params.toString()}`, {
    headers: { apikey: env.serviceRoleKey, Authorization: `Bearer ${env.serviceRoleKey}` },
    signal: AbortSignal.timeout(12_000),
  });
  const body = await response.json().catch(() => null);
  if (!response.ok || !Array.isArray(body)) return { ok: false as const, rows: [] as StoredRow[] };
  return { ok: true as const, rows: body as StoredRow[] };
}

async function profilesByIds(env: LedgerEnv, ids: string[]) {
  const unique = [...new Set(ids.filter((id) => /^[0-9a-f-]{36}$/i.test(id)))];
  const names = new Map<string, { id: string; name: string; code: string }>();
  for (let index = 0; index < unique.length; index += 80) {
    const chunk = unique.slice(index, index + 80).join(",");
    const response = await fetch(`${env.supabaseUrl}/rest/v1/profiles?select=id,full_name,username,loket_code&id=in.(${chunk})`, {
      headers: { apikey: env.serviceRoleKey, Authorization: `Bearer ${env.serviceRoleKey}` },
      signal: AbortSignal.timeout(12_000),
    });
    const body = await response.json().catch(() => null);
    if (!response.ok || !Array.isArray(body)) continue;
    for (const row of body as { id?: string; full_name?: string | null; username?: string | null; loket_code?: string | null }[]) {
      const id = String(row.id || "");
      if (!id) continue;
      names.set(id, { id, name: String(row.full_name || row.username || ""), code: String(row.loket_code || "") });
    }
  }
  return names;
}

function calendarWindow(from: string, to: string, maxDays: number) {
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

function shiftMonth(year: number, month: number, delta: number) {
  const index = year * 12 + (month - 1) + delta;
  return { year: Math.floor(index / 12), month: (index % 12) + 1 };
}

function rollingFeeWindow() {
  const [yearText, monthText, dayText] = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Jakarta", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date()).split("-");
  const year = Number(yearText);
  const month = Number(monthText);
  const day = Number(dayText);
  const start = shiftMonth(year, month, -2);
  const end = shiftMonth(year, month, 1);
  const months = [0, 1, 2].map((offset) => {
    const part = shiftMonth(start.year, start.month, offset);
    return `${part.year}-${String(part.month).padStart(2, "0")}`;
  });
  return {
    start: `${start.year}-${String(start.month).padStart(2, "0")}-01T00:00:00.000+07:00`,
    end: `${end.year}-${String(end.month).padStart(2, "0")}-01T00:00:00.000+07:00`,
    months,
    today: `${yearText}-${monthText}-${dayText}`,
  };
}

function jakartaDay(iso: string) {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Jakarta", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(iso));
}

async function loadSuccessWindow(env: LedgerEnv, start: string, end: string) {
  const rows: StoredRow[] = [];
  const page = 1000;
  let capped = false;
  for (let offset = 0; offset < 8000; offset += page) {
    const params = new URLSearchParams();
    params.set("select", "id,user_id,product_name_snapshot,category_slug_snapshot,customer_number,customer_name,amount,cost_price,sell_price,profit,admin_fee,status,created_at,period,provider_response");
    params.set("channel", "eq.production");
    params.set("status", "eq.success");
    params.set("created_at", `gte.${start}`);
    params.append("created_at", `lt.${end}`);
    params.set("order", "created_at.asc");
    params.set("limit", String(page));
    params.set("offset", String(offset));
    const stored = await readRows(env, params);
    if (!stored.ok) return { ok: false as const, rows, capped };
    rows.push(...stored.rows);
    if (stored.rows.length < page) break;
    if (offset + page >= 8000) capped = true;
  }
  return { ok: true as const, rows, capped };
}

async function feeReport(env: LedgerEnv) {
  const window = rollingFeeWindow();
  const stored = await loadSuccessWindow(env, window.start, window.end);
  if (!stored.ok) return { status: 502, body: { error: "Laporan fee belum dapat dibaca." } };
  const names = await profilesByIds(env, stored.rows.map((row) => row.user_id));
  const daily = new Map<string, { h2h: number; mentari: number; count: number }>();
  const byLoket = new Map<string, { id: string; name: string; code: string; h2h: number; mentari: number; count: number; months: Record<string, { h2h: number; mentari: number; count: number }> }>();
  for (const row of stored.rows) {
    const meta = row.provider_response ?? {};
    const amount = Number(row.amount) || 0;
    if (amount < 1000) continue;
    const sheets = sheetCount(String(row.period || meta.period || ""), amount, row.status);
    const parts = splitFee({
      amount,
      tagihan: Number(meta.tagihan) || 0,
      denda: Number(meta.denda) || 0,
      providerCost: Number(meta.providerCost) || Number(row.cost_price) || 0,
      providerAdmin: Number(meta.providerAdmin) || 0,
      adminFee: Number(meta.adminFee) || Number(row.admin_fee) || 0,
      profit: Number(row.profit) || 0,
      status: row.status,
      sheets,
    });
    const date = jakartaDay(row.created_at);
    const month = date.slice(0, 7);
    const bucket = daily.get(date) ?? { h2h: 0, mentari: 0, count: 0 };
    bucket.h2h += parts.h2hFee;
    bucket.mentari += parts.mentariFee;
    bucket.count += sheets;
    daily.set(date, bucket);
    const loket = names.get(row.user_id);
    const entry = byLoket.get(row.user_id) ?? { id: row.user_id, name: loket?.name || "Loket", code: loket?.code || "", h2h: 0, mentari: 0, count: 0, months: {} };
    entry.h2h += parts.h2hFee;
    entry.mentari += parts.mentariFee;
    entry.count += sheets;
    const monthEntry = entry.months[month] ?? { h2h: 0, mentari: 0, count: 0 };
    monthEntry.h2h += parts.h2hFee;
    monthEntry.mentari += parts.mentariFee;
    monthEntry.count += sheets;
    entry.months[month] = monthEntry;
    byLoket.set(row.user_id, entry);
  }
  const days: { date: string; month: string; h2h: number; mentari: number; total: number; count: number; h2hAccum: number; mentariAccum: number; totalAccum: number }[] = [];
  const monthsSummary: { month: string; h2h: number; mentari: number; total: number; count: number }[] = [];
  for (const month of window.months) {
    const [yearText, monthText] = month.split("-");
    const length = new Date(Date.UTC(Number(yearText), Number(monthText), 0)).getUTCDate();
    let h2hAccum = 0;
    let mentariAccum = 0;
    let count = 0;
    for (let day = 1; day <= length; day += 1) {
      const date = `${month}-${String(day).padStart(2, "0")}`;
      if (date > window.today) break;
      const bucket = daily.get(date) ?? { h2h: 0, mentari: 0, count: 0 };
      h2hAccum += bucket.h2h;
      mentariAccum += bucket.mentari;
      count += bucket.count;
      days.push({ date, month, h2h: bucket.h2h, mentari: bucket.mentari, total: bucket.h2h + bucket.mentari, count: bucket.count, h2hAccum, mentariAccum, totalAccum: h2hAccum + mentariAccum });
    }
    monthsSummary.push({ month, h2h: h2hAccum, mentari: mentariAccum, total: h2hAccum + mentariAccum, count });
  }
  const loketRows = [...byLoket.values()]
    .map((entry) => ({ ...entry, total: entry.h2h + entry.mentari }))
    .sort((a, b) => b.total - a.total);
  const totals = monthsSummary.reduce((sum, month) => ({
    h2h: sum.h2h + month.h2h,
    mentari: sum.mentari + month.mentari,
    total: sum.total + month.total,
    count: sum.count + month.count,
  }), { h2h: 0, mentari: 0, total: 0, count: 0 });
  return {
    status: 200,
    body: {
      months: window.months,
      days,
      monthsSummary,
      lokets: loketRows,
      totals,
      notice: stored.capped ? "Kurva harian memakai 8.000 transaksi sukses terawal. Export Excel memakai rekap lengkap per akun dan produk." : "",
    },
  };
}

async function feeSheet(env: LedgerEnv, search: string) {
  const query = new URLSearchParams(search.startsWith("?") ? search.slice(1) : search);
  const window = calendarWindow(query.get("from") || "", query.get("to") || "", 366);
  if (!window) return { status: 400, body: { error: "Periode rekap fee tidak valid. Gunakan tanggal mulai dan selesai, paling lama 366 hari." } };
  const needle = (query.get("q") || "").replace(/[%_\\*,()]/g, "").trim().slice(0, 80);
  const cap = 20000;
  const rows: Record<string, unknown>[] = [];
  let complete = true;
  for (let offset = 0; offset < cap; offset += 1000) {
    const response = await fetch(`${env.supabaseUrl}/rest/v1/rpc/fee_sheet`, {
      method: "POST",
      headers: {
        apikey: env.serviceRoleKey,
        Authorization: `Bearer ${env.serviceRoleKey}`,
        "Content-Type": "application/json",
        Range: `${offset}-${Math.min(offset + 999, cap - 1)}`,
        Prefer: "count=exact",
      },
      body: JSON.stringify({ p_start: window.start, p_end: window.end, p_query: needle }),
      signal: AbortSignal.timeout(20_000),
    });
    const body = await response.json().catch(() => null);
    if (!response.ok || !Array.isArray(body)) {
      const message = body && typeof body === "object" && "message" in body ? String((body as { message?: unknown }).message) : "";
      const missing = /fee_sheet|schema cache|could not find/i.test(message);
      return { status: 502, body: { error: missing ? "Fungsi rekap fee belum aktif. Jalankan SQL fee_sheet di Supabase SQL Editor." : "Rekap fee belum dapat dibaca." } };
    }
    rows.push(...body);
    const total = Number(String(response.headers.get("content-range") || "").split("/")[1]);
    if (body.length < 1000 || offset + body.length >= cap) {
      complete = Number.isFinite(total) ? total <= rows.length : body.length < 1000;
      break;
    }
  }
  const safeRows = rows.map((row) => {
    const sheets = Number(row.sheets) || 0;
    const fee = Number(row.fee_total) || 0;
    const each = sheets > 0 ? fee / sheets : fee;
    if (each <= FEE_PER_SHEET_CAP) return row;
    return { ...row, fee_total: 0, fee_each: 0 };
  });
  return {
    status: 200,
    body: {
      rows: safeRows,
      complete,
      notice: complete ? "" : "Rekap melebihi 20.000 baris. Persempit tanggal atau akun sebelum mengunduh.",
    },
  };
}

export async function handleFeeAudit(method: string, pathname: string, search: string, caller: Caller, env: LedgerEnv) {
  if (caller.role !== "super_admin") return { status: 403, body: { error: "Rincian fee hanya untuk Super Admin." } };
  if (!env.supabaseUrl || !env.serviceRoleKey) return { status: 500, body: { error: "Konfigurasi database belum lengkap." } };
  if (pathname === "/api/fee-audit/sync" && method === "POST") {
    const checked = await syncOpenNetworkSales(env, true);
    return { status: 200, body: { checked: checked.changed } };
  }
  if (pathname === "/api/fee-report" && method === "GET") return feeReport(env);
  if (pathname === "/api/fee-sheet" && method === "GET") return feeSheet(env, search);
  if (pathname !== "/api/fee-audit" || method !== "GET") return null;
  const query = new URLSearchParams(search.startsWith("?") ? search.slice(1) : search);
  const month = monthWindow(query.get("month") || "") ? query.get("month") || "" : currentMonth();
  const window = monthWindow(month);
  if (!window) return { status: 400, body: { error: "Periode bulan tidak valid." } };
  const status = query.get("status") || "success";
  const product = (query.get("product") || "").trim().slice(0, 80);
  const loketId = (query.get("loket") || "").trim();
  const params = new URLSearchParams();
  params.set("select", "id,user_id,product_name_snapshot,category_slug_snapshot,customer_number,customer_name,amount,cost_price,sell_price,profit,admin_fee,status,created_at,period,provider_response");
  params.set("channel", "eq.production");
  params.set("created_at", `gte.${window.start}`);
  params.append("created_at", `lt.${window.end}`);
  params.set("order", "created_at.desc");
  params.set("limit", "800");
  if (status && status !== "semua") params.set("status", `eq.${status}`);
  if (/^[0-9a-f-]{36}$/i.test(loketId)) params.set("user_id", `eq.${loketId}`);
  if (product) params.set("product_name_snapshot", `ilike.*${product.replace(/[%*,()]/g, "")}*`);
  const stored = await readRows(env, params);
  if (!stored.ok) return { status: 502, body: { error: "Rincian transaksi belum dapat dibaca." } };
  const names = await profilesByIds(env, stored.rows.map((row) => row.user_id));
  const rows = stored.rows.map((row) => {
    const meta = row.provider_response ?? {};
    const parts = splitFee({
      amount: Number(row.amount) || 0,
      tagihan: Number(meta.tagihan) || 0,
      denda: Number(meta.denda) || 0,
      providerCost: Number(meta.providerCost) || Number(row.cost_price) || 0,
      providerAdmin: Number(meta.providerAdmin) || 0,
      adminFee: Number(meta.adminFee) || Number(row.admin_fee) || 0,
      profit: Number(row.profit) || 0,
      status: row.status,
      sheets: sheetCount(String(row.period || meta.period || ""), Number(row.amount) || 0, row.status),
    });
    const loket = names.get(row.user_id);
    return {
      id: row.id,
      at: row.created_at,
      loketId: row.user_id,
      loketName: loket ? loket.name : "Loket",
      loketCode: loket?.code || "",
      product: row.product_name_snapshot,
      category: row.category_slug_snapshot,
      customerNumber: row.customer_number,
      customerName: row.customer_name || "",
      status: row.status,
      sn: displayToken(meta.sn || "") || meta.sn || "",
      sheets: sheetCount(String(row.period || meta.period || ""), Number(row.amount) || 0, row.status),
      ...parts,
    };
  });
  const settled = rows.filter((row) => row.status === "success" && row.amount >= 1000);
  const totals = settled.reduce((sum, row) => ({
    count: sum.count + row.sheets,
    nominal: sum.nominal + row.nominal,
    modal: sum.modal + row.modal,
    h2hFee: sum.h2hFee + row.h2hFee,
    mentariFee: sum.mentariFee + row.mentariFee,
    amount: sum.amount + row.amount,
  }), { count: 0, nominal: 0, modal: 0, h2hFee: 0, mentariFee: 0, amount: 0 });
  const lokets = [...names.values()];
  return { status: 200, body: { month, rows, totals, lokets, notice: "Tabel menampilkan hingga 800 baris. Export Excel memakai rekap lengkap per Mitra, Sub Mitra, Loket, dan produk." } };
}
