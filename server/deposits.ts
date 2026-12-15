import { request as httpRequest } from "node:http";
import { request as httpsRequest } from "node:https";
import { DEPOSIT_ACCOUNTS } from "../src/lib/banks";
import { networkLoketIds, touchActivity } from "./accountAdmin";
import { attachSaleReceipts, omitFeeBreakdown, requestedMode, runBillerPayment, syncPendingSales } from "./biller";
import { digiflazzDeposit } from "./digiflazz";
import { rajabillerBalance } from "./pln/rajabiller";
import { balancePayload, cancelOwnTicket, claimTicket, createTicket, decideTicket, distributeBalance, listMutations, moneySnapshot, PUSAT_ACCOUNT, readNetworkSales, readTickets, readWalletBalance, resolveDeskWallet, syncProviderDeposit, walletBalance, type DepositTicket, type LoketSale } from "./ledger";
import { loketCodeFor } from "./loketCode";
import { recentNetworkSales } from "./reporting";
import { releaseJwtCollectives } from "./ops";
import { verifyAccessToken } from "./sessionToken";

interface Env {
  supabaseUrl: string;
  anonKey: string;
  serviceRoleKey: string;
}

interface Caller {
  id: string;
  role: string;
  username: string | null;
}

function clean(value: unknown) {
  return typeof value === "string" ? value.trim() : "";
}

function canonRole(value: unknown) {
  const stored = String(value ?? "").trim().toLowerCase().replace(/[\s-]+/g, "_");
  if (stored === "super_admin" || stored === "superadmin") return "super_admin";
  if (stored === "mitra") return "mitra";
  if (stored === "submitra" || stored === "sub_mitra") return "submitra";
  if (stored === "loket" || stored === "role_loket") return "loket";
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

const callerCache = new Map<string, { at: number; caller: Caller }>();
const callerInflight = new Map<string, Promise<{ caller: Caller | null; failure: CallerFailure }>>();
const deskCache = new Map<string, { at: number; body: Record<string, unknown> }>();
const CALLER_TTL_MS = 45_000;
const CALLER_CACHE_MAX = 20_000;

export type CallerFailure = "" | "missing" | "invalid" | "inactive" | "unread" | "mismatch";

export async function explainCaller(authorization: string, env: Env): Promise<{ caller: Caller | null; failure: CallerFailure }> {
  const token = authorization.replace(/^Bearer\s+/i, "").replace(/\s+/g, "");
  if (!token || token === "Bearer") return { caller: null, failure: "missing" };
  const cached = callerCache.get(token);
  if (cached && Date.now() - cached.at < CALLER_TTL_MS) return { caller: cached.caller, failure: "" };
  const inflight = callerInflight.get(token);
  if (inflight) return inflight;
  const pending = loadCallerUncached(token, env).finally(() => callerInflight.delete(token));
  callerInflight.set(token, pending);
  const explained = await pending;
  if (!explained.caller) return explained;
  if (callerCache.size >= CALLER_CACHE_MAX) callerCache.clear();
  callerCache.set(token, { at: Date.now(), caller: explained.caller });
  return explained;
}

export async function loadCaller(authorization: string, env: Env): Promise<Caller | null> {
  const explained = await explainCaller(authorization, env);
  return explained.caller;
}

function requestJson(url: string, headers: Record<string, string>, timeoutMs: number): Promise<{ status: number; body: unknown }> {
  return new Promise((resolve, reject) => {
    const target = new URL(url);
    const transport = target.protocol === "http:" ? httpRequest : httpsRequest;
    const req = transport({
      protocol: target.protocol,
      hostname: target.hostname,
      port: target.port || undefined,
      path: `${target.pathname}${target.search}`,
      method: "GET",
      headers: { ...headers, Accept: "application/json", Connection: "close" },
      timeout: timeoutMs,
    }, (res) => {
      const chunks: Buffer[] = [];
      res.on("data", (chunk: Buffer) => chunks.push(chunk));
      res.on("end", () => {
        const text = Buffer.concat(chunks).toString("utf8");
        let body: unknown = null;
        if (text) {
          try {
            body = JSON.parse(text);
          } catch {
            body = { message: text.slice(0, 180) };
          }
        }
        resolve({ status: res.statusCode || 0, body });
      });
    });
    req.on("error", reject);
    req.on("timeout", () => req.destroy(new Error("timeout")));
    req.end();
  });
}

async function loadCallerUncached(token: string, env: Env): Promise<{ caller: Caller | null; failure: CallerFailure }> {
  const verified = await verifyAccessToken(token, env);
  const callerAuth = verified.user;
  const callerId = callerAuth?.id ?? "";
  if (!callerAuth || !callerId) {
    if (verified.failure === "mismatch" || verified.failure === "invalid") return { caller: null, failure: verified.failure };
    console.error(`[api] sesi belum terbaca ${verified.detail.slice(0, 120)}`);
    return { caller: null, failure: "unread" };
  }
  let profileStatus = 0;
  let rows: unknown = null;
  try {
    const profileResponse = await requestJson(
      `${env.supabaseUrl}/rest/v1/profiles?id=eq.${callerId}&select=*`,
      { apikey: env.serviceRoleKey, Authorization: `Bearer ${env.serviceRoleKey}` },
      8_000,
    );
    profileStatus = profileResponse.status;
    rows = profileResponse.body;
  } catch (error) {
    const detail = error instanceof Error ? error.message : "gangguan";
    console.error(`[api] profil sesi belum terbaca ${detail.slice(0, 120)}`);
    return { caller: null, failure: "unread" };
  }
  const profile = Array.isArray(rows) ? rows[0] as { role?: string; is_active?: boolean; status?: string; username?: string | null } : null;
  if (profileStatus < 200 || profileStatus >= 300 || !profile) {
    console.error(`[api] profil sesi belum terbaca HTTP ${profileStatus}`);
    return { caller: null, failure: "unread" };
  }
  if (profile.is_active === false || profile.status === "suspended") return { caller: null, failure: "inactive" };
  const meta = callerAuth.user_metadata;
  const loketCode = typeof meta.loket_code === "string" && /^\d{7}$/.test(meta.loket_code);
  const role = canonRole(profile.role) || canonRole(meta.role) || (loketCode || meta.loket_type ? "loket" : "");
  if (!role) return { caller: null, failure: "unread" };
  if (token.length >= 3_072) void releaseJwtCollectives(env, callerId).catch(() => undefined);
  return { caller: { id: callerId, role, username: profile.username ?? null }, failure: "" };
}

function applicantWithdrew(ticket: { status?: string; decidedBy?: string | null }) {
  return ticket.status === "cancelled" && !ticket.decidedBy;
}

function accountFor(bank: string) {
  return DEPOSIT_ACCOUNTS.find((account) => account.bank === bank);
}

async function profileRow(env: Env, id: string) {
  if (!id) return null;
  const response = await fetch(`${env.supabaseUrl}/rest/v1/profiles?id=eq.${id}&select=id,role,parent_id,mitra_id,created_by`, {
    headers: { apikey: env.serviceRoleKey, Authorization: `Bearer ${env.serviceRoleKey}` },
    signal: AbortSignal.timeout(12_000),
  });
  const rows = await readJson(response);
  return Array.isArray(rows) ? rows[0] as { role?: string; parent_id?: string | null; mitra_id?: string | null; created_by?: string | null } : null;
}

function isUuid(value: string) {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value);
}

async function accountIdentity(env: Env, id: string) {
  if (!isUuid(id)) return null;
  const response = await fetch(`${env.supabaseUrl}/rest/v1/profiles?id=eq.${id}&select=id,role,parent_id,full_name,username,loket_code`, {
    headers: { apikey: env.serviceRoleKey, Authorization: `Bearer ${env.serviceRoleKey}` },
    signal: AbortSignal.timeout(2_500),
  });
  const rows = await readJson(response);
  if (!Array.isArray(rows)) return null;
  return (rows[0] ?? null) as { id?: string; role?: string; parent_id?: string | null; full_name?: string; username?: string; loket_code?: string } | null;
}

function jakartaDayStartIso(now = new Date()) {
  const parts = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Jakarta", year: "numeric", month: "2-digit", day: "2-digit" }).format(now);
  return `${parts}T00:00:00+07:00`;
}

function countedMoney(value: unknown) {
  if (value == null || value === "") return 0;
  const numeric = Number(value);
  return Number.isFinite(numeric) ? Math.round(numeric) : null;
}

async function amountsFor(env: Env, filter: string) {
  try {
    const response = await fetch(`${env.supabaseUrl}/rest/v1/transactions?${filter}&select=amount&limit=1000`, {
      headers: { apikey: env.serviceRoleKey, Authorization: `Bearer ${env.serviceRoleKey}`, Accept: "application/json" },
      signal: AbortSignal.timeout(8_000),
    });
    const body = await response.json().catch(() => null);
    if (!response.ok || !Array.isArray(body)) return null;
    let total = 0;
    for (const row of body) {
      const amount = countedMoney(row && typeof row === "object" ? (row as { amount?: unknown }).amount : null);
      if (amount == null) return null;
      total += amount;
    }
    return { total, count: body.length };
  } catch {
    return null;
  }
}

function openOwnTicket(tickets: DepositTicket[], actorId: string) {
  return tickets.find((ticket) => {
    const expired = Boolean(ticket.expiresAt) && new Date(ticket.expiresAt as string).getTime() <= Date.now();
    return ticket.loketId === actorId && ticket.status === "pending" && !expired && (ticket.route === "jaringan" ? "jaringan" : "pusat") === "pusat";
  }) ?? null;
}

async function readPages(env: Env, path: string) {
  const rows: Record<string, unknown>[] = [];
  for (let offset = 0; offset < 20000; offset += 1000) {
    const joiner = path.includes("?") ? "&" : "?";
    let response: Response;
    try {
      response = await fetch(`${env.supabaseUrl}/rest/v1/${path}${joiner}limit=1000&offset=${offset}`, {
        headers: { apikey: env.serviceRoleKey, Authorization: `Bearer ${env.serviceRoleKey}` },
        signal: AbortSignal.timeout(12_000),
      });
    } catch {
      return rows.length > 0 ? rows : null;
    }
    const body = await response.json().catch(() => null);
    if (!response.ok || !Array.isArray(body)) return rows.length > 0 ? rows : null;
    rows.push(...body as Record<string, unknown>[]);
    if (body.length < 1000) break;
  }
  return rows;
}

export async function networkReconcile(env: Env, fresh = false) {
  const [profiles, wallets, accounts, pending, digi, raja] = await Promise.all([
    readPages(env, "profiles?select=id,role,is_active,status").then((rows) => rows ?? readPages(env, "profiles?select=id,role,status")),
    readPages(env, "wallets?select=user_id,balance,status"),
    readPages(env, "platform_accounts?select=id,balance&id=in.(__pusat__,__fee__)"),
    readPages(env, "transactions?select=amount&status=eq.pending&channel=eq.production"),
    digiflazzDeposit(fresh).catch(() => ({ balance: null as number | null, error: "Saldo DigiFlazz tidak dapat dihubungi." })),
    rajabillerBalance(fresh).catch(() => ({ balance: null as number | null, error: "Saldo RajaBiller tidak dapat dihubungi." })),
  ]);
  if (!profiles || !wallets || !accounts) return { error: "Saldo jaringan belum terbaca. Muat ulang." };
  const active = new Set<string>();
  const roles = new Map<string, "loket" | "submitra" | "mitra">();
  for (const row of profiles ?? []) {
    const id = clean(row.id);
    const role = canonRole(row.role);
    if (!id || (role !== "loket" && role !== "submitra" && role !== "mitra")) continue;
    if (row.is_active === false || clean(row.status) === "suspended") continue;
    active.add(id);
    roles.set(id, role);
  }
  const tiers = { loket: 0, submitra: 0, mitra: 0 };
  const seenWallet = new Set<string>();
  for (const row of wallets ?? []) {
    const id = clean(row.user_id);
    const role = roles.get(id);
    if (!role || !active.has(id) || seenWallet.has(id) || clean(row.status) === "frozen") continue;
    seenWallet.add(id);
    tiers[role] += Math.round(Number(row.balance) || 0);
  }
  let utama = 0;
  let fee = 0;
  for (const row of accounts ?? []) {
    const balance = Math.round(Number(row.balance) || 0);
    if (row.id === "__pusat__") utama = balance;
    if (row.id === "__fee__") fee = balance;
  }
  let outstanding = 0;
  for (const row of pending ?? []) outstanding += Math.round(Number(row.amount) || 0);
  const users = tiers.loket + tiers.submitra + tiers.mitra;
  const providers = [
    { name: "RajaBiller", role: "Jalur Utama", balance: raja.balance == null ? null : Math.round(raja.balance), error: raja.error || "" },
    { name: "DigiFlazz", role: "Cadangan", balance: digi.balance == null ? null : Math.round(digi.balance), error: digi.error || "" },
  ];
  const h2hTotal = providers.every((item) => item.balance != null)
    ? providers.reduce((sum, item) => sum + (item.balance || 0), 0)
    : null;
  const gap = h2hTotal == null ? null : h2hTotal - users;
  const safety = h2hTotal == null ? "unknown" : h2hTotal >= users ? "aman" : "topup";
  const h2hError = providers.map((item) => item.error).filter(Boolean).join(" ");
  return {
    loket: tiers.loket,
    submitra: tiers.submitra,
    mitra: tiers.mitra,
    utama,
    fee,
    users,
    network: users,
    outstanding,
    outstandingCount: pending?.length ?? 0,
    outstandingReady: pending != null,
    h2h: h2hTotal,
    h2hName: "RajaBiller + DigiFlazz",
    h2hError,
    providers,
    cover: h2hTotal,
    gap,
    safety,
  };
}

export async function handleDepositRequest(method: string, pathname: string, body: Record<string, unknown>, caller: Caller, env: Env, authorization = "", search = "") {
  if (pathname === "/api/deposits" && method === "GET") {
    const loketCode = caller.role === "loket" ? await loketCodeFor(env, caller.id).catch(() => "") : "";
    const bookId = caller.role === "loket" ? (await resolveDeskWallet(env, caller.id)).walletId : caller.id;
    const [ticketRead, mutations, balanceRead] = await Promise.all([
      readTickets(env, caller.id),
      listMutations(env, caller.id),
      readWalletBalance(env, caller.id),
    ]);
    if (!ticketRead.tickets && balanceRead.unavailable) {
      return { status: 503, body: { error: "Data deposit belum terbaca. Saldo dan tiket di layar tidak diubah menjadi Rp0.", balanceUnavailable: true, retryable: true } };
    }
    const tickets = ticketRead.tickets;
    const visibleTickets = !tickets ? null : caller.role === "super_admin"
      ? tickets.filter((ticket) => !applicantWithdrew(ticket))
      : tickets.filter((ticket) => ticket.loketId === bookId || ticket.loketId === caller.id || ticket.status !== "pending");
    const visibleMutations = caller.role === "super_admin"
      ? mutations
      : mutations
        .filter((row) => row.accountId === bookId || row.accountId === caller.id)
        .map((row) => ({ ...row, note: String(row.note ?? "").replace(/super\s*admin/gi, "pusat") }));
    return {
      status: 200,
      body: {
        ...(visibleTickets ? { tickets: visibleTickets } : { ticketsUnavailable: true }),
        mutations: visibleMutations,
        accounts: DEPOSIT_ACCOUNTS,
        ...balancePayload(balanceRead.balance),
        loketCode,
      },
    };
  }

  if (pathname === "/api/transactions" && method === "GET") {
    const bookId = caller.role === "loket" ? (await resolveDeskWallet(env, caller.id)).walletId : caller.id;
    const scope = caller.role === "super_admin"
      ? ""
      : caller.role === "mitra"
        ? `&or=(mitra_id.eq.${caller.id},user_id.eq.${caller.id})`
        : caller.role === "submitra"
          ? `&or=(submitra_id.eq.${caller.id},user_id.eq.${caller.id})`
          : `&or=(loket_id.eq.${bookId},user_id.eq.${bookId},operator_id.eq.${bookId},loket_id.eq.${caller.id},user_id.eq.${caller.id})`;
    try {
      const select = "id,invoice_code,user_id,product_id,product_name_snapshot,category_slug_snapshot,customer_number,amount,cost_price,sell_price,profit,status,provider_reference,note,created_at,completed_at,submitra_id,mitra_id,super_admin_id";
      const headers = { apikey: env.serviceRoleKey, Authorization: `Bearer ${env.serviceRoleKey}` };
      const [recentRes, pendingRes] = await Promise.all([
        fetch(`${env.supabaseUrl}/rest/v1/transactions?select=${select}&order=created_at.desc&limit=100${scope}`, { headers, signal: AbortSignal.timeout(4_000) }),
        fetch(`${env.supabaseUrl}/rest/v1/transactions?select=${select}&status=eq.pending&channel=eq.production&order=created_at.desc&limit=200${scope}`, { headers, signal: AbortSignal.timeout(4_000) }),
      ]);
      const recent = await recentRes.json().catch(() => null);
      const pending = await pendingRes.json().catch(() => null);
      if (!recentRes.ok || !Array.isArray(recent)) {
        return { status: 200, body: { rows: [], unavailable: true, error: "Transaksi belum terbaca. Daftar di layar tidak diubah menjadi kosong." } };
      }
      const merged = new Map<string, Record<string, unknown>>();
      for (const row of recent) {
        if (row && typeof row === "object" && typeof (row as { id?: string }).id === "string") merged.set((row as { id: string }).id, row as Record<string, unknown>);
      }
      if (pendingRes.ok && Array.isArray(pending)) {
        for (const row of pending) {
          if (row && typeof row === "object" && typeof (row as { id?: string }).id === "string") merged.set((row as { id: string }).id, row as Record<string, unknown>);
        }
      }
      const rows = [...merged.values()].sort((a, b) => String(b.created_at || "").localeCompare(String(a.created_at || "")));
      return { status: 200, body: { rows } };
    } catch {
      return { status: 200, body: { rows: [], unavailable: true, error: "Transaksi belum terbaca. Daftar di layar tidak diubah menjadi kosong." } };
    }
  }

  if (pathname === "/api/desk-stats" && method === "GET") {
    if (!isUuid(caller.id)) return { status: 400, body: { error: "Akun tidak valid.", balanceUnavailable: true } };
    const cached = deskCache.get(caller.id);
    if (cached && Date.now() - cached.at < 8_000) return { status: 200, body: cached.body };
    const dayStart = encodeURIComponent(jakartaDayStartIso());
    const bookId = caller.role === "loket" ? (await resolveDeskWallet(env, caller.id)).walletId : caller.id;
    const owner = `user_id=eq.${bookId}&channel=eq.production`;
    const [balanceRead, today, pending, identity] = await Promise.all([
      readWalletBalance(env, caller.id),
      amountsFor(env, `${owner}&status=eq.success&created_at=gte.${dayStart}`),
      amountsFor(env, `${owner}&status=eq.pending`),
      caller.role === "loket" ? accountIdentity(env, caller.id) : Promise.resolve(null),
    ]);
    const salesReady = today != null && pending != null;
    if (balanceRead.unavailable && !salesReady) {
      return { status: 503, body: { error: "Saldo dan transaksi hari ini belum terbaca. Angka di layar tidak diubah menjadi Rp0.", balanceUnavailable: true, salesUnavailable: true, retryable: true } };
    }
    const code = typeof identity?.loket_code === "string" && /^\d{7}$/.test(identity.loket_code) ? identity.loket_code : "";
    const body = {
      ...balancePayload(balanceRead.balance),
      ...(salesReady
        ? { todayCount: today.count, todayAmount: today.total, outstanding: pending.total, outstandingCount: pending.count }
        : { salesUnavailable: true }),
      loketCode: code,
    };
    if (!balanceRead.unavailable && salesReady) {
      if (deskCache.size > 20_000) deskCache.clear();
      deskCache.set(caller.id, { at: Date.now(), body });
    }
    return { status: 200, body };
  }

  if (pathname === "/api/loket-sales" && method === "GET") {
    if (!["loket", "super_admin", "mitra", "submitra"].includes(caller.role)) {
      return { status: 403, body: { error: "Anda tidak dapat melihat transaksi loket." } };
    }
    const sync = new URLSearchParams(search).get("sync") === "1";
    if (sync && caller.role === "loket") void syncPendingSales(env, caller.id).catch(() => undefined);
    const [listed, balanceRead, extra] = await Promise.all([
      readNetworkSales(env, caller.id),
      readWalletBalance(env, caller.id),
      recentNetworkSales(env, caller).catch(() => []),
    ]);
    const combined = new Map((listed.sales ?? []).map((sale) => [sale.id, sale]));
    for (const sale of extra) if (sale.id && !combined.has(sale.id)) combined.set(sale.id, sale);
    const rows = listed.sales || extra.length > 0 ? [...combined.values()] : null;
    if (!rows && balanceRead.unavailable) {
      return { status: 503, body: { error: "Transaksi dan saldo belum terbaca. Angka OS, transaksi hari ini, dan saldo tidak diubah menjadi Rp0.", balanceUnavailable: true, salesUnavailable: true, retryable: true } };
    }
    const sales = rows
      ? (await attachSaleReceipts(env, rows).catch(() => rows)).map((sale) => caller.role === "super_admin" ? sale : omitFeeBreakdown(sale))
      : null;
    const loketCode = caller.role === "loket" ? await loketCodeFor(env, caller.id).catch(() => "") : "";
    return {
      status: 200,
      body: {
        ...(sales ? { sales } : { salesUnavailable: true }),
        ...balancePayload(balanceRead.balance),
        loketCode,
      },
    };
  }

  if (pathname === "/api/loket-sales/cleanup" && method === "POST") {
    if (caller.role !== "loket") return { status: 403, body: { error: "Hanya Loket yang dapat membersihkan percobaan di riwayatnya." } };
    const desk = await resolveDeskWallet(env, caller.id);
    await syncPendingSales(env, desk.walletId, true).catch(() => 0);
    const cutoff = new Date(Date.now() - 15 * 60 * 1000).toISOString();
    const headers = {
      apikey: env.serviceRoleKey,
      Authorization: `Bearer ${env.serviceRoleKey}`,
      "Content-Type": "application/json",
      Prefer: "return=representation",
    };
    const removed = await fetch(`${env.supabaseUrl}/rest/v1/payment_simulations?loket_id=eq.${encodeURIComponent(caller.id)}`, {
      method: "DELETE",
      headers,
      signal: AbortSignal.timeout(12_000),
    }).then(async (response) => response.ok ? await response.json().catch(() => []) : []).catch(() => []);
    const closed = await fetch(`${env.supabaseUrl}/rest/v1/transactions?user_id=eq.${encodeURIComponent(desk.walletId)}&status=eq.pending&created_at=lt.${encodeURIComponent(cutoff)}`, {
      method: "PATCH",
      headers,
      body: JSON.stringify({ status: "failed", completed_at: new Date().toISOString() }),
      signal: AbortSignal.timeout(12_000),
    }).then(async (response) => response.ok ? await response.json().catch(() => []) : []).catch(() => []);
    const balance = await walletBalance(env, caller.id);
    return {
      status: 200,
      body: {
        removedSimulations: Array.isArray(removed) ? removed.length : 0,
        closedPending: Array.isArray(closed) ? closed.length : 0,
        ...balancePayload(balance),
        message: "Percobaan simulasi dihapus dan pending yang menggantung ditutup tanpa memotong saldo. Transaksi Sukses tetap tersimpan.",
      },
    };
  }

  if (pathname === "/api/loket-sales" && method === "POST") {
    if (caller.role !== "loket") return { status: 403, body: { error: "Hanya Loket yang dapat membayar dari saldo." } };
    const postedAccount = clean(body.userId) || clean(body.loketId) || clean(body.accountId);
    if (postedAccount && postedAccount !== caller.id) {
      return { status: 403, body: { error: "Transaksi hanya memakai saldo akun yang sedang login. Loket, Sub Mitra, dan Mitra tidak dapat saling menitip." } };
    }
    if (body.channel === "simulation" || /^transfer\b/i.test(clean(body.category))) {
      return { status: 403, body: { error: "Mode simulasi dimatikan. Transfer antar rekening dan pemindahan saldo antar akun tidak diizinkan. Saldo tidak berubah." } };
    }
    const amount = Number(body.amount);
    const category = clean(body.category);
    const product = clean(body.product);
    const customerNumber = clean(body.customerNumber);
    const clientRef = clean(body.clientRef);
    if (!clientRef) return { status: 400, body: { error: "Transaksi tidak memiliki kunci unik." } };
    if (!category || !product || !customerNumber) return { status: 400, body: { error: "Kategori, produk, dan nomor pelanggan wajib diisi." } };
    if (!Number.isFinite(amount) || amount < 1000) return { status: 400, body: { error: "Nominal pembayaran minimal Rp1.000." } };
    const mode = requestedMode(body.channel);
    const tail = clientRef.replace(/[^a-z0-9]/gi, "").slice(-6) || "------";
    const loketCode = await loketCodeFor(env, caller.id).catch(() => "");
    const selfProfile = await profileRow(env, caller.id);
    const parentId = selfProfile?.parent_id || "";
    const result = await runBillerPayment(env, caller.id, mode, {
      loketCode,
      loketName: clean(body.loketName) || caller.username || "Loket",
      category,
      product,
      customerNumber,
      customerName: clean(body.customerName),
      amount,
      tagihan: Number(body.tagihan) || 0,
      denda: Number(body.denda) || 0,
      adminFee: Number(body.adminFee) || 0,
      collfee: Number(body.collfee) || 0,
      period: clean(body.period),
      stand: clean(body.stand),
      tarif: clean(body.tarif),
      daya: clean(body.daya),
      providerCost: Number(body.providerCost) || 0,
      parentId,
      clientRef,
      buyerSkuCode: clean(body.buyerSkuCode),
      kind: clean(body.kind),
      providerRef: clean(body.providerRef),
      provider: clean(body.provider) || clean(body.billerUsed),
      origin: clean(body.origin),
    });
    let balance = typeof result.balance === "number" && Number.isFinite(result.balance) ? result.balance : null;
    if (balance == null) balance = await walletBalance(env, caller.id);
    const providerSn = "sn" in result && typeof result.sn === "string" ? result.sn : "";
    const recordedStatus = "sale" in result && result.sale ? result.sale.status : "";
    const statusText = ("paymentStatus" in result && result.paymentStatus) || recordedStatus || "failed";
    const failed = statusText === "failed" || statusText === "refunded";
    console.log(`[bayar] ${result.sale ? (failed ? "gagal" : statusText) : "berhenti"} ref···${tail}${result.error ? ` ${String(result.error).replace(/\s+/g, " ").slice(0, 160)}` : ""}`);
    if (!result.sale) {
      return { status: result.status || 409, body: { error: result.error || "Pembayaran gagal. Saldo tidak dipotong.", ...balancePayload(balance), statusText } };
    }
    const recorded = result.sale as LoketSale;
    const enriched = (await attachSaleReceipts(env, [recorded]).catch(() => [recorded]))[0] ?? recorded;
    const sale = omitFeeBreakdown({ ...enriched, sn: enriched.sn || providerSn });
    await touchActivity(caller.id, env).catch(() => undefined);
    const inFlight = Boolean(result.error) && !failed && statusText !== "success" && statusText !== "simulated";
    if (inFlight) {
      return { status: result.status || 409, body: { error: result.error, sale, ...balancePayload(balance), statusText, channel: sale.channel } };
    }
    return {
      status: failed ? 409 : 200,
      body: {
        sale,
        ...balancePayload(balance),
        channel: sale.channel,
        statusText,
        ...(failed ? { error: result.error || "Pembayaran gagal. Saldo tidak dipotong." } : {}),
      },
    };
  }

  if (pathname === "/api/wallet/reconcile" && method === "GET") {
    if (caller.role !== "super_admin") return { status: 403, body: { error: "Rekonsiliasi saldo hanya untuk Super Admin." } };
    const fresh = new URLSearchParams(search).get("fresh") === "1";
    const body = await networkReconcile(env, fresh);
    if ("error" in body && body.error) return { status: 502, body: { error: body.error } };
    return { status: 200, body };
  }

  if (pathname === "/api/wallet" && method === "GET") {
    const loketCode = caller.role === "loket" ? await loketCodeFor(env, caller.id).catch(() => "") : "";
    const ownRead = await readWalletBalance(env, caller.id);
    const mainRead = caller.role === "super_admin" ? await readWalletBalance(env, caller.id, PUSAT_ACCOUNT) : ownRead;
    if (ownRead.unavailable && mainRead.unavailable) {
      return { status: 503, body: { error: ownRead.error || "Saldo belum terbaca. Angka di layar tidak diubah menjadi Rp0.", balanceUnavailable: true, retryable: true } };
    }
    const own = ownRead.balance;
    const mainBalance = mainRead.balance;
    const shown = caller.role === "super_admin" ? mainBalance : own;
    const [provider, rajaProvider] = caller.role === "super_admin"
      ? await Promise.all([
        digiflazzDeposit().catch(() => ({ balance: null as number | null, error: "Saldo DigiFlazz tidak dapat dihubungi." })),
        rajabillerBalance().catch(() => ({ balance: null as number | null, error: "Saldo RajaBiller tidak dapat dihubungi." })),
      ])
      : [{ balance: null as number | null, error: "" }, { balance: null as number | null, error: "" }];
    const feeRead = caller.role === "super_admin" ? await readWalletBalance(env, caller.id, "__fee__") : { balance: 0, unavailable: false, status: 200 };
    const feeBalance = feeRead.balance;
    const snapshot = caller.role === "super_admin" ? await moneySnapshot(env, caller.id) : null;
    const networkBalance = snapshot?.wallets ?? 0;
    const providerUsed = snapshot?.providerUsed ?? 0;
    const liveProvider = provider.balance != null && rajaProvider.balance != null ? Math.round(provider.balance) + Math.round(rajaProvider.balance) : null;
    const circulating = snapshot?.wallets ?? 0;
    const reconciledGap = liveProvider == null ? null : liveProvider - circulating;
    return {
      status: 200,
      body: {
        ...balancePayload(shown),
        ...(mainBalance == null ? { mainBalanceUnavailable: true } : { mainBalance }),
        loketCode,
        providerBalance: liveProvider,
        providerError: [rajaProvider.error, provider.error].filter(Boolean).join(" "),
        providers: caller.role === "super_admin" ? [
          { name: "RajaBiller", role: "Jalur Utama", balance: rajaProvider.balance, error: rajaProvider.error },
          { name: "DigiFlazz", role: "Cadangan", balance: provider.balance, error: provider.error },
        ] : [],
        ...(feeBalance == null ? {} : { feeBalance }),
        ...(feeBalance != null && mainBalance != null ? { feePool: mainBalance + feeBalance } : {}),
        networkBalance: circulating,
        providerUsed,
        reconciledGap,
        reconcileReady: Boolean(snapshot),
      },
    };
  }

  if (pathname === "/api/wallet/sync" && method === "POST") {
    if (caller.role !== "super_admin") return { status: 403, body: { error: "Hanya Super Admin yang dapat menarik saldo DigiFlazz." } };
    const provider = await digiflazzDeposit(true).catch(() => ({ balance: null as number | null, error: "Saldo DigiFlazz tidak dapat dihubungi." }));
    if (provider.balance == null) return { status: 502, body: { error: provider.error || "Saldo DigiFlazz tidak terbaca." } };
    const synced = await syncProviderDeposit(env, caller.id, provider.balance);
    if (synced.error || synced.balance === undefined) return { status: synced.status || 500, body: { error: synced.error || "Saldo Utama gagal diselaraskan." } };
    const credited = Number(synced.credited) || 0;
    const consumed = Number(synced.consumed) || 0;
    const rupiah = (value: number) => `Rp${Math.round(value).toLocaleString("id-ID")}`;
    const note = credited > 0
      ? `Setoran baru ${rupiah(credited)} masuk ke Saldo Utama. Tarikan berhenti di batas saldo DigiFlazz.`
      : synced.capped
        ? "Saldo Utama sudah mencapai saldo penyedia. Setoran baru tidak ditambahkan."
        : "Tidak ada setoran baru. Saldo yang sudah ditarik tidak ditarik ulang.";
    const snapshot = await moneySnapshot(env, caller.id);
    const networkBalance = snapshot?.wallets ?? 0;
    const providerUsed = snapshot?.providerUsed ?? 0;
    const reconciledGap = provider.balance == null ? null : Math.round(provider.balance) - networkBalance;
    return { status: 200, body: { balance: synced.balance, providerBalance: provider.balance, credited, consumed, networkBalance, providerUsed, reconciledGap, feeBalance: snapshot?.fee ?? 0, feePool: Number(synced.balance) + (snapshot?.fee ?? 0), reconcileReady: Boolean(snapshot), message: note } };
  }

  if (pathname === "/api/deposits" && method === "POST") {
    if (!["loket", "mitra", "submitra"].includes(caller.role)) return { status: 403, body: { error: "Hanya Mitra, Sub Mitra, atau Loket yang dapat membuat tiket deposit." } };
    const amount = Number(body.amount);
    const requested = "pusat";
    if (clean(body.route) === "jaringan") return { status: 400, body: { error: "Setoran deposit hanya ke rekening pusat. Saldo loket diisi langsung oleh Mitra." } };
    if (!Number.isFinite(amount) || amount < 10000) return { status: 400, body: { error: "Nominal deposit minimal Rp10.000." } };
    const listed = await readTickets(env, caller.id);
    if (!listed.tickets) {
      return { status: 503, body: { error: "Daftar tiket belum terbaca. Tiket baru tidak dibuat dan saldo tidak berubah.", balanceUnavailable: true, retryable: true } };
    }
    const open = openOwnTicket(listed.tickets, caller.id);
    if (open) return { status: 200, body: { ticket: open, duplicate: true } };
    const selfProfile = await accountIdentity(env, caller.id) ?? await profileRow(env, caller.id);
    const parentId = selfProfile && "parent_id" in selfProfile ? (selfProfile.parent_id || "") : "";
    const parentProfile = parentId ? await accountIdentity(env, parentId) ?? await profileRow(env, parentId) : null;
    const parentRole = canonRole(parentProfile && "role" in parentProfile ? parentProfile.role : "");
    const bank = clean(body.bank);
    const account = accountFor(bank || DEPOSIT_ACCOUNTS[0].bank);
    if (!account) return { status: 400, body: { error: "Pilih rekening tujuan." } };
    const createdAt = new Date();
    const selfName = selfProfile && "full_name" in selfProfile ? clean(selfProfile.full_name) : "";
    const selfUser = selfProfile && "username" in selfProfile ? clean(selfProfile.username) : "";
    const parentName = parentProfile && "full_name" in parentProfile ? clean(parentProfile.full_name) : "";
    const parentUser = parentProfile && "username" in parentProfile ? clean(parentProfile.username) : "";
    const storedCode = selfProfile && "loket_code" in selfProfile && typeof selfProfile.loket_code === "string" ? selfProfile.loket_code : "";
    const loketCode = caller.role === "loket" ? (storedCode || await loketCodeFor(env, caller.id).catch(() => "")) : "";
    const baseAmount = Math.round(amount);
    const clientRef = clean(body.clientRef).replace(/[^A-Za-z0-9:_-]/g, "").slice(0, 80);
    if (clientRef) console.log(`[deposit] buat ${caller.id} ref ${clientRef.slice(0, 12)}`);
    const ticket: DepositTicket = {
      id: globalThis.crypto?.randomUUID?.() ?? `${createdAt.getTime()}`,
      loketId: caller.id,
      loketName: selfName || selfUser || caller.username || (caller.role === "loket" ? "Loket" : "Mitra"),
      loketCode,
      amount: baseAmount,
      baseAmount,
      uniqueCode: "000",
      transferAmount: baseAmount,
      bank: account.bank,
      accountNumber: account.accountNumber,
      accountHolder: account.holder,
      transferAt: createdAt.toISOString(),
      expiresAt: new Date(createdAt.getTime() + 6 * 60 * 60 * 1000).toISOString(),
      status: "pending",
      route: requested,
      approverId: null,
      applicantRole: caller.role,
      uplineName: parentId ? (parentName || parentUser || "Upline") : "Pusat",
      uplineRole: parentRole || "super_admin",
      createdAt: createdAt.toISOString(),
      decidedAt: null,
    };
    try {
      const created = await createTicket(env, caller.id, ticket);
      if (created.ticket?.id) {
        await touchActivity(caller.id, env).catch(() => undefined);
        return { status: 200, body: { ticket: created.ticket } };
      }
      const again = await readTickets(env, caller.id);
      const raced = again.tickets ? openOwnTicket(again.tickets, caller.id) : null;
      if (raced) return { status: 200, body: { ticket: raced, duplicate: true } };
      const collided = /kode unik|unique|23505|duplicate/i.test(created.error || "");
      return {
        status: created.status || 500,
        body: {
          error: collided
            ? "Kode unik transfer bentrok dengan tiket lain. Ulangi sekali. Saldo tidak berubah."
            : (created.error || "Database tidak mengembalikan tiket deposit. Saldo tidak berubah."),
          retryable: true,
        },
      };
    } catch {
      const again = await readTickets(env, caller.id);
      const raced = again.tickets ? openOwnTicket(again.tickets, caller.id) : null;
      if (raced) return { status: 200, body: { ticket: raced, duplicate: true } };
      return { status: 503, body: { error: "Tiket belum terkonfirmasi. Muat ulang daftar sebelum membuat ulang. Saldo tidak berubah.", retryable: true, balanceUnavailable: true } };
    }
  }

  if (pathname === "/api/distribute" && method === "POST") {
    if (caller.role !== "super_admin") return { status: 403, body: { error: "Hanya Super Admin yang dapat mendistribusikan saldo ke Loket." } };
    const loketId = clean(body.loketId);
    const amount = Math.round(Number(body.amount));
    if (!loketId || !Number.isFinite(amount) || amount < 1000) return { status: 400, body: { error: "Pilih loket dan nominal minimal Rp1.000." } };
    const scope = await networkLoketIds(authorization, env);
    if (scope && !scope.includes(loketId)) return { status: 403, body: { error: "Loket ini tidak berada di jaringan Anda." } };
    const target = await profileRow(env, loketId);
    if (canonRole(target?.role) !== "loket") return { status: 403, body: { error: "Saldo hanya dapat dikirim ke loket." } };
    const named = await accountIdentity(env, loketId);
    const loketName = clean(named?.full_name) || clean(named?.username) || "Loket";
    const rawRef = clean(body.clientRef);
    const clientRef = /^[A-Za-z0-9:_-]{8,80}$/.test(rawRef) ? rawRef : "";
    const result = await distributeBalance(env, caller.id, loketId, amount, loketName, clientRef);
    if (result.error || result.fromBalance === undefined || result.toBalance === undefined) return { status: result.status, body: { error: result.error } };
    return { status: 200, body: { id: result.id, balance: result.fromBalance, loketBalance: result.toBalance } };
  }

  if (pathname === "/api/deposits/claim" && method === "POST") {
    const result = await claimTicket(env, caller.id, clean(body.id));
    if (result.error || !result.ticket) return { status: result.status, body: { error: result.error } };
    return { status: 200, body: { ticket: result.ticket } };
  }

  if (pathname === "/api/deposits/cancel" && method === "POST") {
    if (!["loket", "mitra", "submitra"].includes(caller.role)) return { status: 403, body: { error: "Hanya pemohon yang dapat membatalkan tiketnya sendiri." } };
    const result = await cancelOwnTicket(env, caller.id, clean(body.id));
    if (result.error || !result.ticket) return { status: result.status, body: { error: result.error } };
    return { status: 200, body: { ticket: result.ticket } };
  }

  if (pathname === "/api/deposits/decide" && method === "POST") {
    if (caller.role !== "super_admin") return { status: 403, body: { error: "Aksi ini tidak diizinkan." } };
    const action = body.action === "approve" || body.action === "cancel" || body.action === "pending" || body.action === "void"
      ? body.action
      : "";
    if (!action) return { status: 400, body: { error: "Aksi tidak valid." } };
    const result = await decideTicket(env, caller.id, clean(body.id), action);
    if (result.error || !result.ticket || (action === "approve" && result.ticket.status !== "approved")) {
      const error = (result.error || "Persetujuan tidak mengubah status tiket. Saldo tidak dipindahkan.").replace(/^SALDO:/, "");
      console.log(`[deposit] ${action} ${clean(body.id)} gagal ${error}`);
      return { status: result.status || 409, body: { error } };
    }
    if (action === "approve") console.log(`[deposit] approve ${result.ticket.id} nominal ${result.ticket.amount} saldo ${result.balance ?? ""}`);
    return { status: 200, body: { ticket: result.ticket, balance: result.balance } };
  }

  return null;
}
