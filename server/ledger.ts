export interface DepositTicket {
  id: string;
  loketId: string;
  loketName: string;
  loketCode?: string;
  amount: number;
  baseAmount?: number;
  uniqueCode?: string;
  transferAmount?: number;
  bank: string;
  accountNumber: string;
  accountHolder: string;
  transferAt: string;
  expiresAt?: string;
  status: "pending" | "approved" | "cancelled" | "reversed";
  route?: "pusat" | "jaringan";
  approverId?: string | null;
  applicantRole?: string;
  uplineName?: string;
  uplineRole?: string;
  fundedBy?: string;
  decidedBy?: string | null;
  createdAt: string;
  decidedAt: string | null;
  claimedAt?: string | null;
}

export const PUSAT_ACCOUNT = "__pusat__";

export interface FundMutation {
  id: string;
  at: string;
  ticketId: string;
  actorId: string;
  accountId: string;
  counterpartyId: string | null;
  direction: "credit" | "debit";
  amount: number;
  balanceAfter: number;
  route: "pusat" | "jaringan" | "produksi";
  kind?: "distribusi";
  note: string;
}

export interface LoketSale {
  id: string;
  loketId: string;
  loketCode?: string;
  loketName?: string;
  category: string;
  product: string;
  customerNumber: string;
  customerName: string;
  amount: number;
  tagihan?: number;
  denda?: number;
  adminFee?: number;
  collfee?: number;
  period?: string;
  stand?: string;
  tarif?: string;
  daya?: string;
  parentId?: string;
  sn?: string;
  clientRef?: string;
  profit?: number;
  providerCost?: number;
  sellPrice?: number;
  status: "pending" | "success" | "failed" | "refunded" | "simulated";
  channel?: "production" | "simulation";
  createdAt: string;
  operatorName?: string;
  origin?: string;
}

export interface LedgerEnv {
  supabaseUrl: string;
  serviceRoleKey: string;
}

interface LedgerResult {
  error?: string;
  status: number;
  balance?: number;
  poolBalance?: number;
  funderId?: string;
  ticket?: DepositTicket;
  tickets?: DepositTicket[];
  mutations?: FundMutation[];
  sales?: LoketSale[];
  wallets?: Record<string, number>;
  marks?: Record<string, number>;
  sale?: LoketSale;
  id?: string;
  fromBalance?: number;
  toBalance?: number;
  imported?: boolean;
}

async function ledgerApi(env: LedgerEnv, action: string, actorId: string, payload: Record<string, unknown> = {}): Promise<LedgerResult> {
  if (!env.supabaseUrl || !env.serviceRoleKey) {
    return { error: "Konfigurasi database belum lengkap.", status: 500 };
  }
  let response: Response;
  try {
    response = await fetch(`${env.supabaseUrl}/rest/v1/rpc/ledger_api`, {
      method: "POST",
      headers: {
        apikey: env.serviceRoleKey,
        Authorization: `Bearer ${env.serviceRoleKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ p_action: action, p_actor: actorId, p_payload: payload }),
      signal: AbortSignal.timeout(12_000),
    });
  } catch (error) {
    const timedOut = error instanceof Error && (error.name === "TimeoutError" || error.name === "AbortError");
    return {
      error: timedOut
        ? "Database saldo tidak menjawab tepat waktu. Cek status sebelum mengulang. Saldo hanya terpotong bila status Sukses."
        : "Database saldo tidak dapat dihubungi.",
      status: timedOut ? 504 : 500,
    };
  }
  const body = await response.json().catch(() => null) as (LedgerResult & { message?: string; details?: string; hint?: string; code?: string; balance?: unknown }) | null;
  if (body && typeof body === "object" && !Array.isArray(body)) {
    const balance = moneyNumber(body.balance);
    if (balance != null) body.balance = balance;
  }
  if (!response.ok || !body || typeof body !== "object" || Array.isArray(body)) {
    const message = String(body?.message || "");
    const code = String(body?.code || "");
    const detail = [body?.message, body?.details, body?.hint, code].filter(Boolean).join(" — ");
    const quotedColumn = /column ["']([^"']+)["']/i.exec(message)?.[1] || "";
    const missingFunction = /ledger_api/i.test(message) && /does not exist|42883/i.test(`${message} ${code}`);
    const clientRefClash = /client_ref/i.test(message) && (code === "42702" || /ambiguous/i.test(message) || (code === "42703" && quotedColumn === "client_ref"));
    if (!response.ok) console.log(`[saldo] ${action} ${response.status} ${detail.replace(/\s+/g, " ").slice(0, 280)}`);
    return {
      error: missingFunction
        ? `Fungsi saldo di database belum terpasang. ${detail}`
        : clientRefClash
          ? `Kunci pembayaran di fungsi saldo masih memakai nama client_ref. Jalankan SQL 20261209020000_ledger_v_client_ref.sql di Supabase. ${detail}`
          : (detail || "Database saldo menolak permintaan."),
      status: response.status || 500,
    };
  }
  if (body.error && !body.status) return { error: body.message || body.error, status: 500 };
  return body;
}

export function importLedgerSnapshot(env: LedgerEnv, snapshot: Record<string, unknown>) {
  return ledgerApi(env, "import", "00000000-0000-0000-0000-000000000000", snapshot);
}

export interface BalanceRead {
  balance: number | null;
  unavailable: boolean;
  error?: string;
  status: number;
}

export function moneyNumber(value: unknown): number | null {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string" && value.trim() !== "") {
    const numeric = Number(value);
    if (Number.isFinite(numeric)) return numeric;
  }
  return null;
}

export function balancePayload(balance: number | null): { balance?: number; balanceUnavailable?: true } {
  if (typeof balance === "number" && Number.isFinite(balance)) return { balance };
  return { balanceUnavailable: true };
}

export async function readWalletBalance(env: LedgerEnv, actorId: string, userId = actorId): Promise<BalanceRead> {
  const asked = userId || actorId;
  if (asked !== PUSAT_ACCOUNT && asked !== "__fee__") {
    const desk = await resolveDeskWallet(env, asked);
    if (desk.walletId !== asked) {
    const result = await ledgerApi(env, "balance", desk.walletId, { userId: desk.walletId });
    const balance = moneyNumber(result.balance);
    if (result.error || (result.status && result.status >= 400) || balance == null) {
      return {
        balance: null,
        unavailable: true,
        error: result.error || "Saldo belum terbaca. Angka sebelumnya tidak diubah.",
        status: result.status && result.status >= 400 ? result.status : 503,
      };
    }
    return { balance, unavailable: false, status: 200 };
    }
  }
  const result = await ledgerApi(env, "balance", actorId, { userId: asked });
  const balance = moneyNumber(result.balance);
  if (result.error || (result.status && result.status >= 400) || balance == null) {
    return {
      balance: null,
      unavailable: true,
      error: result.error || "Saldo belum terbaca. Angka sebelumnya tidak diubah.",
      status: result.status && result.status >= 400 ? result.status : 503,
    };
  }
  return { balance, unavailable: false, status: 200 };
}

export async function walletBalance(env: LedgerEnv, actorId: string, userId = actorId) {
  const read = await readWalletBalance(env, actorId, userId);
  return read.balance;
}

export async function listWalletBalances(env: LedgerEnv, actorId: string) {
  const result = await ledgerApi(env, "balances", actorId);
  return result.wallets ?? {};
}

export async function latestLedgerActivity(env: LedgerEnv, actorId: string) {
  const result = await ledgerApi(env, "activity", actorId);
  return new Map(Object.entries(result.marks ?? {}).map(([id, at]) => [id, Number(at)]));
}

export async function readTickets(env: LedgerEnv, actorId: string): Promise<{ tickets: DepositTicket[] | null; error?: string; status: number }> {
  const desk = await resolveDeskWallet(env, actorId);
  const result = await ledgerApi(env, "tickets", desk.walletId);
  if (result.error || (result.status && result.status >= 400)) {
    return { tickets: null, error: result.error || "Daftar tiket belum terbaca.", status: result.status && result.status >= 400 ? result.status : 503 };
  }
  return { tickets: result.tickets ?? [], status: 200 };
}

export async function listTickets(env: LedgerEnv, actorId: string) {
  const read = await readTickets(env, actorId);
  return read.tickets ?? [];
}

export async function listMutations(env: LedgerEnv, actorId: string) {
  const desk = await resolveDeskWallet(env, actorId);
  const result = await ledgerApi(env, "mutations", desk.walletId);
  return annotateMutationActors(env, result.mutations ?? []);
}

async function annotateMutationActors(env: LedgerEnv, rows: FundMutation[]) {
  if (!env.supabaseUrl || !env.serviceRoleKey || rows.length === 0) return rows;
  const pending = rows.filter((row) => row.direction === "debit" && accountIdPattern.test(row.ticketId || "") && !String(row.note || "").includes("petugas ")).slice(0, 120);
  const ids = [...new Set(pending.map((row) => row.ticketId))];
  if (ids.length === 0) return rows;
  try {
    const response = await fetch(`${env.supabaseUrl}/rest/v1/transactions?id=in.(${ids.join(",")})&select=id,user_id,operator_id,provider_response`, {
      headers: serviceHeaders(env),
      signal: AbortSignal.timeout(8_000),
    });
    const sales = await response.json().catch(() => null) as { id?: string; user_id?: string; operator_id?: string; provider_response?: { actor?: unknown; origin?: unknown } | null }[] | null;
    if (!response.ok || !Array.isArray(sales)) return rows;
    const operatorIds = [...new Set(sales.map((sale) => sale.operator_id).filter((id): id is string => typeof id === "string" && accountIdPattern.test(id)))];
    const names = new Map<string, string>();
    if (operatorIds.length > 0) {
      const people = await fetch(`${env.supabaseUrl}/rest/v1/profiles?id=in.(${operatorIds.join(",")})&select=id,username`, {
        headers: serviceHeaders(env),
        signal: AbortSignal.timeout(8_000),
      });
      const profiles = await people.json().catch(() => null) as { id?: string; username?: string }[] | null;
      if (people.ok && Array.isArray(profiles)) {
        for (const profile of profiles) {
          if (profile.id && profile.username) names.set(profile.id, profile.username);
        }
      }
    }
    const bySale = new Map(sales.flatMap((sale) => sale.id ? [[sale.id, sale] as const] : []));
    return rows.map((row) => {
      const sale = bySale.get(row.ticketId);
      if (!sale) return row;
      const operatorId = typeof sale.operator_id === "string" ? sale.operator_id : "";
      const wallet = typeof sale.user_id === "string" ? sale.user_id : "";
      const actor = names.get(operatorId) || (typeof sale.provider_response?.actor === "string" ? sale.provider_response.actor : "");
      const origin = saleOrigin(sale.provider_response?.origin);
      const mark = [actor ? `petugas ${actor}` : "", origin ? `asal ${origin}` : ""].filter(Boolean).join(" · ");
      const note = String(row.note || "");
      const actorId = operatorId && operatorId !== wallet ? operatorId : row.actorId;
      if (!mark || note.includes(mark)) return actorId === row.actorId ? row : { ...row, actorId };
      return { ...row, actorId, note: note ? `${note} · ${mark}` : mark };
    });
  } catch {
    return rows;
  }
}

export async function readNetworkSales(env: LedgerEnv, actorId: string): Promise<{ sales: LoketSale[] | null; error?: string; status: number }> {
  const desk = await resolveDeskWallet(env, actorId);
  const result = await ledgerApi(env, "sales", desk.walletId);
  if (result.error || (result.status && result.status >= 400)) {
    return { sales: null, error: result.error || "Transaksi belum terbaca.", status: result.status && result.status >= 400 ? result.status : 503 };
  }
  return { sales: result.sales ?? [], status: 200 };
}

export async function listNetworkSales(env: LedgerEnv, actorId: string) {
  const read = await readNetworkSales(env, actorId);
  return read.sales ?? [];
}

export async function createTicket(env: LedgerEnv, actorId: string, ticket: DepositTicket) {
  const desk = await resolveDeskWallet(env, actorId);
  const name = desk.walletId === actorId || !desk.ownerUsername ? ticket.loketName : `${ticket.loketName} · saldo ${desk.ownerUsername}`;
  return ledgerApi(env, "create_ticket", desk.walletId, {
    amount: ticket.amount,
    uniqueCode: ticket.uniqueCode,
    bank: ticket.bank,
    accountNumber: ticket.accountNumber,
    accountHolder: ticket.accountHolder,
    loketName: name,
    loketCode: ticket.loketCode,
    uplineName: ticket.uplineName,
    uplineRole: ticket.uplineRole,
    route: "pusat",
  });
}

export async function cancelOwnTicket(env: LedgerEnv, actorId: string, ticketId: string) {
  const desk = await resolveDeskWallet(env, actorId);
  return ledgerApi(env, "cancel_ticket", desk.walletId, { id: ticketId });
}

export function claimTicket(env: LedgerEnv, actorId: string, ticketId: string) {
  return ledgerApi(env, "claim_ticket", actorId, { id: ticketId });
}

function serviceHeaders(env: LedgerEnv, prefer = "") {
  return {
    apikey: env.serviceRoleKey,
    Authorization: `Bearer ${env.serviceRoleKey}`,
    "Content-Type": "application/json",
    ...(prefer ? { Prefer: prefer } : {}),
  };
}

const accountIdPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const deskMemo = new Map<string, { at: number; walletId: string; ownerUsername: string; actorUsername: string; loketCode: string }>();

export function saleOrigin(value: unknown) {
  const text = String(value ?? "").trim();
  if (/^hp$/i.test(text)) return "HP";
  if (/^desktop$/i.test(text)) return "Desktop";
  if (/^web$/i.test(text)) return "Web";
  return "";
}

async function authMetadata(env: LedgerEnv, userId: string) {
  if (!env.supabaseUrl || !env.serviceRoleKey || !accountIdPattern.test(userId)) return null;
  try {
    const response = await fetch(`${env.supabaseUrl}/auth/v1/admin/users/${userId}`, {
      headers: serviceHeaders(env),
      signal: AbortSignal.timeout(8_000),
    });
    const body = await response.json().catch(() => null) as { user_metadata?: Record<string, unknown>; user?: { user_metadata?: Record<string, unknown> } } | null;
    if (!response.ok || !body) return null;
    return body.user?.user_metadata ?? body.user_metadata ?? null;
  } catch {
    return null;
  }
}

function metaCode(meta: Record<string, unknown> | null | undefined) {
  const code = typeof meta?.loket_code === "string" ? meta.loket_code.trim() : "";
  return /^\d{7}$/.test(code) ? code : "";
}

function cashierBase(username: string) {
  const match = /^([a-z0-9]+?)[\s._-]*(\d{1,3})$/.exec(username.trim().toLowerCase());
  return match?.[1] || "";
}

async function deskByUsername(env: LedgerEnv, username: string) {
  if (!username) return null;
  try {
    const response = await fetch(`${env.supabaseUrl}/rest/v1/profiles?username=eq.${encodeURIComponent(username)}&select=id,username,role,loket_code&limit=5`, {
      headers: serviceHeaders(env),
      signal: AbortSignal.timeout(4_000),
    });
    const rows = await response.json().catch(() => null) as { id?: string; username?: string; role?: string; loket_code?: string }[] | null;
    return Array.isArray(rows) ? rows.find((row) => row.id && (row.role === "loket" || /^\d{7}$/.test(row.loket_code || ""))) ?? null : null;
  } catch {
    return null;
  }
}

export async function resolveDeskWallet(env: LedgerEnv, userId: string) {
  const self = { walletId: userId, operatorId: userId, ownerUsername: "", actorUsername: "", loketCode: "" };
  if (!accountIdPattern.test(userId)) return self;
  const cached = deskMemo.get(userId);
  if (cached && Date.now() - cached.at < 20_000) return { walletId: cached.walletId, operatorId: userId, ownerUsername: cached.ownerUsername, actorUsername: cached.actorUsername, loketCode: cached.loketCode };
  const meta = await authMetadata(env, userId);
  const owner = typeof meta?.wallet_owner_id === "string" ? meta.wallet_owner_id : "";
  const actorUsername = typeof meta?.username === "string" ? meta.username.trim() : "";
  let walletId = userId;
  let ownerUsername = "";
  let loketCode = metaCode(meta);
  if (accountIdPattern.test(owner) && owner !== userId) {
    const ownerMeta = await authMetadata(env, owner);
    const nested = typeof ownerMeta?.wallet_owner_id === "string" ? ownerMeta.wallet_owner_id : "";
    if (ownerMeta && !accountIdPattern.test(nested)) {
      walletId = owner;
      ownerUsername = typeof ownerMeta.username === "string" ? ownerMeta.username : "";
      loketCode = metaCode(ownerMeta) || loketCode;
    }
  }
  if (walletId === userId) {
    const linked = await deskByUsername(env, cashierBase(actorUsername));
    if (linked?.id && linked.id !== userId) {
      walletId = linked.id;
      ownerUsername = linked.username || cashierBase(actorUsername);
      const shared = typeof linked.loket_code === "string" ? linked.loket_code.trim() : "";
      if (/^\d{7}$/.test(shared)) loketCode = shared;
    }
  }
  if (!loketCode) {
    const profile = await fetch(`${env.supabaseUrl}/rest/v1/profiles?id=eq.${walletId}&select=loket_code`, {
      headers: serviceHeaders(env),
      signal: AbortSignal.timeout(4_000),
    }).catch(() => null);
    const rows = profile ? await profile.json().catch(() => null) as { loket_code?: unknown }[] | null : null;
    const code = typeof rows?.[0]?.loket_code === "string" ? rows[0].loket_code.trim() : "";
    if (/^\d{7}$/.test(code)) loketCode = code;
  }
  deskMemo.set(userId, { at: Date.now(), walletId, ownerUsername, actorUsername, loketCode });
  return { walletId, operatorId: userId, ownerUsername, actorUsername, loketCode };
}

async function stampFundActor(env: LedgerEnv, saleId: string, operatorId: string, walletId: string, actorName: string, origin: string) {
  const mark = [actorName ? `petugas ${actorName}` : "", origin ? `asal ${origin}` : ""].filter(Boolean).join(" · ");
  if (!mark && operatorId === walletId) return;
  try {
    const read = await fetch(`${env.supabaseUrl}/rest/v1/fund_entries?ticket_id=eq.${saleId}&select=id,note,actor_id`, {
      headers: serviceHeaders(env),
      signal: AbortSignal.timeout(8_000),
    });
    const rows = await read.json().catch(() => null) as { id?: string; note?: string; actor_id?: string }[] | null;
    if (!read.ok || !Array.isArray(rows)) return;
    for (const entry of rows) {
      if (!entry?.id) continue;
      const note = typeof entry.note === "string" ? entry.note : "";
      const patch: Record<string, unknown> = {};
      if (operatorId && operatorId !== walletId && entry.actor_id !== operatorId) patch.actor_id = operatorId;
      if (mark && !note.includes(mark)) patch.note = note ? `${note} · ${mark}` : mark;
      if (Object.keys(patch).length === 0) continue;
      await fetch(`${env.supabaseUrl}/rest/v1/fund_entries?id=eq.${entry.id}`, {
        method: "PATCH",
        headers: serviceHeaders(env, "return=minimal"),
        body: JSON.stringify(patch),
        signal: AbortSignal.timeout(8_000),
      });
    }
  } catch {
    return;
  }
}

async function stampSaleOperator(env: LedgerEnv, walletId: string, operatorId: string, clientRef: string, actorName: string, origin: string) {
  if (!env.supabaseUrl || !env.serviceRoleKey || !clientRef) return;
  const encoded = encodeURIComponent(clientRef);
  const filters = [`idempotency_key=eq.${encoded}`, `client_ref=eq.${encoded}`];
  const name = actorName.trim();
  const place = saleOrigin(origin);
  for (const filter of filters) {
    try {
      const read = await fetch(`${env.supabaseUrl}/rest/v1/transactions?user_id=eq.${walletId}&${filter}&select=id,operator_id,provider_response&limit=1`, {
        headers: serviceHeaders(env),
        signal: AbortSignal.timeout(8_000),
      });
      const rows = await read.json().catch(() => null) as { id?: string; operator_id?: string; provider_response?: Record<string, unknown> | null }[] | null;
      if (!read.ok || !Array.isArray(rows) || !rows[0]?.id) continue;
      const row = rows[0];
      const current = row.provider_response && typeof row.provider_response === "object" ? row.provider_response : {};
      const meta = { ...current };
      const patch: Record<string, unknown> = {};
      if (operatorId && operatorId !== walletId && row.operator_id !== operatorId) patch.operator_id = operatorId;
      if (name && typeof meta.actor !== "string") meta.actor = name;
      if (place && typeof meta.origin !== "string") meta.origin = place;
      if (meta.actor !== current.actor || meta.origin !== current.origin) patch.provider_response = meta;
      if (Object.keys(patch).length > 0) {
        const response = await fetch(`${env.supabaseUrl}/rest/v1/transactions?id=eq.${row.id}`, {
          method: "PATCH",
          headers: serviceHeaders(env, "return=minimal"),
          body: JSON.stringify(patch),
          signal: AbortSignal.timeout(8_000),
        });
        if (!response.ok) continue;
      }
      await stampFundActor(env, row.id, operatorId, walletId, name, place);
      return;
    } catch {
      return;
    }
  }
}

function depositFailure(text: string, status = 409): LedgerResult {
  const raw = text.replace(/^SALDO:/, "").trim();
  if (/saldo utama tidak cukup/i.test(raw)) {
    return {
      error: "Persetujuan ditolak karena database masih memotong Saldo Utama. Setoran loket tidak memakai saldo itu. Jalankan migrasi 20261208233000 di SQL Editor Supabase, lalu setujui lagi. Saldo tidak berubah.",
      status,
    };
  }
  return { error: raw || "Database saldo menolak persetujuan. Saldo tidak berubah.", status };
}

async function approveFullDeposit(env: LedgerEnv, actorId: string, ticketId: string): Promise<LedgerResult> {
  if (!env.supabaseUrl || !env.serviceRoleKey) {
    return { error: "Konfigurasi database belum lengkap.", status: 500 };
  }
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(ticketId)) {
    return { error: "Tiket deposit tidak valid. Saldo tidak berubah.", status: 400 };
  }
  let response: Response;
  try {
    response = await fetch(`${env.supabaseUrl}/rest/v1/rpc/ledger_approve_deposit`, {
      method: "POST",
      headers: serviceHeaders(env),
      body: JSON.stringify({ p_actor: actorId, p_ticket: ticketId }),
      signal: AbortSignal.timeout(12_000),
    });
  } catch (error) {
    const timedOut = error instanceof Error && (error.name === "TimeoutError" || error.name === "AbortError");
    return {
      error: timedOut
        ? "Database saldo tidak menjawab tepat waktu. Cek saldo sebelum menyetujui lagi."
        : "Database saldo tidak dapat dihubungi. Saldo tidak berubah.",
      status: timedOut ? 504 : 500,
    };
  }
  const body = await response.json().catch(() => null) as (LedgerResult & { message?: string; details?: string; hint?: string; code?: string }) | null;
  const message = String(body?.message || "");
  const missing = response.status === 404 || body?.code === "PGRST202" || /schema cache|could not find the function|ledger_approve_deposit/i.test(`${message} ${body?.details || ""}`);
  if (missing) {
    return {
      error: "Fungsi persetujuan deposit belum terpasang di database. Jalankan migrasi 20261208233000 di SQL Editor Supabase. Saldo tidak berubah.",
      status: 503,
    };
  }
  if (!response.ok || !body || typeof body !== "object" || Array.isArray(body)) {
    return depositFailure([body?.message, body?.details, body?.hint].filter(Boolean).join(" — "), response.status || 500);
  }
  if (body.error) return depositFailure(String(body.message || body.error), body.status || 409);
  console.log(`[deposit] approve ${ticketId} nominal ${body.ticket?.amount ?? ""} status ${body.ticket?.status || ""}`);
  return body;
}

export function decideTicket(env: LedgerEnv, actorId: string, ticketId: string, action: "approve" | "cancel" | "pending" | "void") {
  if (action === "approve") return approveFullDeposit(env, actorId, ticketId);
  return ledgerApi(env, "decide_ticket", actorId, { id: ticketId, action });
}

export async function distributeBalance(env: LedgerEnv, actorId: string, toId: string, amount: number, toName: string, clientRef = "") {
  const desk = await resolveDeskWallet(env, toId);
  return ledgerApi(env, "distribute", actorId, { loketId: desk.walletId, amount, loketName: desk.ownerUsername || toName, clientRef });
}

export async function moneySnapshot(env: LedgerEnv, actorId: string) {
  if (!env.supabaseUrl || !env.serviceRoleKey) return null;
  try {
    const response = await fetch(`${env.supabaseUrl}/rest/v1/rpc/ledger_money_snapshot`, {
      method: "POST",
      headers: {
        apikey: env.serviceRoleKey,
        Authorization: `Bearer ${env.serviceRoleKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ p_actor: actorId }),
      signal: AbortSignal.timeout(12_000),
    });
    const body = await response.json().catch(() => null) as { error?: string; pusat?: number; fee?: number; wallets?: number; providerUsed?: number } | null;
    if (!response.ok || !body || body.error) return null;
    return {
      pusat: Number(body.pusat) || 0,
      fee: Number(body.fee) || 0,
      wallets: Number(body.wallets) || 0,
      providerUsed: Number(body.providerUsed) || 0,
    };
  } catch {
    return null;
  }
}

export async function releaseFailedFee(env: LedgerEnv, actorId: string, saleId: string) {
  if (!env.supabaseUrl || !env.serviceRoleKey || !saleId) return;
  try {
    const response = await fetch(`${env.supabaseUrl}/rest/v1/rpc/ledger_release_failed_fee`, {
      method: "POST",
      headers: {
        apikey: env.serviceRoleKey,
        Authorization: `Bearer ${env.serviceRoleKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ p_actor: actorId, p_sale: saleId }),
      signal: AbortSignal.timeout(12_000),
    });
    if (!response.ok) {
      const text = await response.text().catch(() => "");
      if (!/ledger_release_failed_fee|schema cache|PGRST202/i.test(text)) {
        console.log(`[bayar] fee transaksi tidak sukses belum dilepas ${response.status}`);
      }
    }
  } catch {
    /* pembayaran tetap gagal tanpa menambah fee bila fungsi database belum terpasang */
  }
}

export async function syncProviderDeposit(env: LedgerEnv, actorId: string, deposit: number) {
  if (!env.supabaseUrl || !env.serviceRoleKey) {
    return { error: "Konfigurasi database belum lengkap.", status: 500 };
  }
  let response: Response;
  try {
    response = await fetch(`${env.supabaseUrl}/rest/v1/rpc/ledger_sync_provider`, {
      method: "POST",
      headers: {
        apikey: env.serviceRoleKey,
        Authorization: `Bearer ${env.serviceRoleKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ p_actor: actorId, p_deposit: Math.round(deposit) }),
      signal: AbortSignal.timeout(12_000),
    });
  } catch {
    return { error: "Database saldo tidak dapat dihubungi.", status: 500 };
  }
  const body = await response.json().catch(() => null) as ({ error?: string; status?: number; balance?: number; providerBalance?: number; credited?: number; consumed?: number; capped?: boolean; message?: string } | null);
  if (!response.ok || !body || typeof body !== "object" || Array.isArray(body)) {
    const missing = String(body && "message" in body ? body.message : "").includes("ledger_sync_provider");
    return { error: missing ? "Fungsi tarik saldo DigiFlazz belum terpasang. Jalankan migrasi terbaru, lalu muat ulang." : "Database saldo menolak penarikan DigiFlazz.", status: response.status || 500 };
  }
  if (body.error && !body.status) return { error: body.message || body.error, status: 500 };
  return body;
}

export async function alignProviderDeposit(env: LedgerEnv, actorId: string, deposit: number) {
  if (!env.supabaseUrl || !env.serviceRoleKey) {
    return { error: "Konfigurasi database belum lengkap.", status: 500 };
  }
  let response: Response;
  try {
    response = await fetch(`${env.supabaseUrl}/rest/v1/rpc/ledger_align_provider`, {
      method: "POST",
      headers: {
        apikey: env.serviceRoleKey,
        Authorization: `Bearer ${env.serviceRoleKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ p_actor: actorId, p_deposit: Math.round(deposit) }),
      signal: AbortSignal.timeout(12_000),
    });
  } catch {
    return { error: "Database saldo tidak dapat dihubungi.", status: 500 };
  }
  const body = await response.json().catch(() => null) as ({ error?: string; status?: number; balance?: number; providerBalance?: number; reduced?: number; added?: number; remaining?: number; shortfall?: number; direction?: string; message?: string; details?: string; hint?: string } | null);
  const detail = [body && "message" in body ? body.message : "", body?.details, body?.hint].filter(Boolean).join(" — ");
  if (!response.ok || !body || typeof body !== "object" || Array.isArray(body)) {
    console.log(`[normalisasi] fungsi ditolak ${response.status} ${detail.slice(0, 300)}`);
    const missing = detail.includes("ledger_align_provider");
    return { error: missing ? "Fungsi normalisasi saldo belum terpasang. Jalankan migrasi terbaru, lalu muat ulang." : (detail || "Database saldo menolak normalisasi."), status: response.status || 500 };
  }
  if (body.error && !body.status) {
    console.log(`[normalisasi] fungsi gagal ${body.message || body.error}`);
    return { error: body.message || body.error, status: body.status || 500 };
  }
  return body;
}

export async function creditWallet(env: LedgerEnv, actorId: string, userId: string, amount: number, note = "Penyesuaian saldo Super Admin") {
  const desk = await resolveDeskWallet(env, userId);
  return ledgerApi(env, "credit", actorId, { userId: desk.walletId, amount, note });
}

export async function recordLoketSale(env: LedgerEnv, actorId: string, sale: {
  category: string;
  product: string;
  customerNumber: string;
  customerName?: string;
  amount: number;
  tagihan?: number;
  denda?: number;
  adminFee?: number;
  collfee?: number;
  period?: string;
  providerCost?: number;
  parentId?: string;
  loketName?: string;
  loketCode?: string;
  channel?: "production" | "simulation";
  outcome?: "pending" | "success" | "failed" | "refund";
  clientRef: string;
  origin?: string;
}) {
  const desk = await resolveDeskWallet(env, actorId);
  const result = await ledgerApi(env, "record_sale", desk.walletId, { ...sale, loketCode: desk.loketCode || sale.loketCode || "", channel: "production" });
  if (!result.error) await stampSaleOperator(env, desk.walletId, actorId, sale.clientRef, desk.actorUsername, sale.origin || "");
  return result;
}
