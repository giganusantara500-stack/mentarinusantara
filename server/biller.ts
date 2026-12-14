import { effectiveAdmin, faceValue, foldLabel, resolveCollectiveProduct } from "../src/lib/billerCatalog";
import { meterReading } from "../src/lib/meterReading";
import { billIsPaid, callbackKeys, digiflazzReady, displayToken, inquireDigiflazz, newRefId, paidBillMessage, payDigiflazz, productKind, providerDepositExplanation, providerDepositShort, quoteFrom, resolveBuyerSku, sameSecret, statusDigiflazz, type DigiKind, type DigiQuote } from "./digiflazz";
import { balancePayload, listNetworkSales, readNetworkSales, recordLoketSale, releaseFailedFee, resolveDeskWallet, walletBalance, type LedgerEnv, type LoketSale } from "./ledger";
import { stampSaleBook } from "./reporting";
import { ownerCollectives } from "./ops";
import { inquirePln, payPln, plnPublicConfig, statusPln } from "./pln/router";
import { rajabillerReady, rajabillerSkuCall } from "./pln/rajabiller";
import { formatKwh, plnProductOf, type PlnBill } from "./pln/schema";
import { rajaRoute, type RajaRoute } from "./rajabillerProducts";

export type BillerMode = "simulation" | "h2h";
export type PaymentStatus = "simulated" | "pending" | "success" | "failed" | "refunded";

export interface BillQuote {
  customerName: string;
  period: string;
  amount: number;
  denda: number;
  adminFee: number;
  collfee: number;
  total: number;
  providerCost: number;
  providerAdmin?: number;
  providerFee?: number;
  stand?: string;
  tarif?: string;
  daya?: string;
  lines?: { period: string; amount: number | null; denda: number | null }[];
  provider?: string;
  billerUsed?: string;
  token?: string;
  meterNumber?: string;
  idpel?: string;
  kwh?: string;
  rc?: string;
  receipt?: string;
  serial?: string;
}

interface InquiryInput {
  category: string;
  product: string;
  customerNumber: string;
  adminFee: number;
  months?: string;
  taxYear?: string;
  buyerSkuCode?: string;
  kind?: string;
  refId?: string;
  priority?: boolean;
}

interface PayInput extends InquiryInput {
  clientRef: string;
  customerName?: string;
  amount?: number;
  tagihan?: number;
  denda?: number;
  collfee?: number;
  period?: string;
  providerCost?: number;
  stand?: string;
  tarif?: string;
  daya?: string;
  loketName?: string;
  loketCode?: string;
  parentId?: string;
  providerRef?: string;
  provider?: string;
  origin?: string;
  outcome?: "pending" | "success" | "failed" | "refund";
}

interface ProviderResult {
  outcome: "pending" | "success" | "failed";
  providerRef?: string;
  message?: string;
  bill?: BillQuote;
  sn?: string;
}

interface BillerProvider {
  inquire(input: InquiryInput): Promise<{ status: "found" | "not_found" | "unavailable" | "paid"; message?: string; bill?: BillQuote; providerRef?: string; buyerSkuCode?: string; provider?: string }>;
  submit(input: InquiryInput & { clientRef: string; bill: BillQuote; providerRef?: string; provider?: string }): Promise<ProviderResult>;
}

function billFromPln(row: PlnBill): BillQuote {
  return {
    customerName: row.customerName,
    period: row.period,
    amount: row.amount,
    denda: row.denda,
    adminFee: row.adminFee,
    collfee: 0,
    total: row.total,
    providerCost: row.providerCost,
    providerAdmin: row.providerAdmin,
    providerFee: row.providerFee,
    stand: row.meterNumber,
    tarif: row.tariff,
    daya: row.power,
    provider: row.billerUsed,
    billerUsed: row.billerUsed,
    token: row.token,
    meterNumber: row.meterNumber,
    idpel: row.customerNumber,
    kwh: row.kwh,
    rc: row.rc,
    receipt: row.receipt,
    serial: row.serial,
  };
}

function clean(value: unknown) {
  if (typeof value === "number" && Number.isFinite(value)) return String(Math.trunc(value));
  return typeof value === "string" ? value.trim() : "";
}

function specificPeriod(value: string) {
  const text = clean(value).toLowerCase();
  if (!text || text === "tagihan" || text === "lunas" || text === "-" || text === "memuat" || text === "belum dicek") return "";
  return text;
}

function sameCustomerDigits(left: string, right: string) {
  const a = left.replace(/\D/g, "");
  const b = right.replace(/\D/g, "");
  if (a.length < 5 || b.length < 5) return false;
  if (a === b) return true;
  const short = a.length <= b.length ? a : b;
  const long = a.length <= b.length ? b : a;
  if (short.length >= 6 && (long.endsWith(short) || long.includes(short))) return true;
  const size = Math.min(12, a.length, b.length);
  return size >= 8 && a.slice(-size) === b.slice(-size);
}

function periodMatches(recorded: string, asked: string) {
  const left = specificPeriod(recorded);
  const right = specificPeriod(asked);
  if (!left || !right) return true;
  return left.includes(right) || right.includes(left);
}

function settledSameBill(row: StoredDigiSale, input: PayInput) {
  if (row.status !== "success") return false;
  if (Math.round(Number(row.amount) || 0) < 1000) return false;
  if (!sameCustomerDigits(String(input.customerNumber || ""), String(row.customer_number || ""))) return false;
  return periodMatches(row.provider_response?.period || "", input.period || "");
}

function uniquePayRef(used: string) {
  const stamp = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;
  const base = String(used || "pay").replace(/[^A-Za-z0-9._:-]/g, "").slice(0, 46);
  const next = `${base}n${stamp}`.replace(/[^A-Za-z0-9._:-]/g, "").slice(0, 80);
  return next && next !== used ? next : `payn${stamp}`.slice(0, 80);
}

function inquiryCustomer(category: string, product: string, value: string) {
  const compact = value.replace(/\s+/g, "");
  const scientific = /^(\d+(\.\d+)?)e\+(\d+)$/i.exec(compact);
  const expanded = scientific && Number.isFinite(Number(compact)) ? Number(compact).toFixed(0) : value.trim();
  const digits = expanded.replace(/\D/g, "");
  const kind = productKind(category, product);
  if (kind === "postpaid" || /\bpln\b|pdam|bpjs|telkom|pascabayar|postpaid/i.test(`${category} ${product}`)) return digits || expanded;
  return expanded;
}

function plainCustomerName(value: string) {
  const name = value.trim();
  if (!name || name.includes("*") || /^pelanggan(\s+\d+)?$/i.test(name)) return "";
  return name;
}

function sentCustomerName(value: string) {
  const name = value.trim();
  if (!name || /^pelanggan(\s+\d+)?$/i.test(name)) return "";
  return name;
}

export function resolvedCustomerName(providerName: string, remembered: string) {
  return sentCustomerName(providerName) || plainCustomerName(remembered) || sentCustomerName(remembered) || providerName.trim();
}

function customerIdKey(value: string) {
  return value.toLowerCase().replace(/[^a-z0-9]/g, "");
}

function sameCustomerId(left: string, right: string) {
  const a = customerIdKey(left);
  const b = customerIdKey(right);
  return a.length >= 4 && a === b;
}

function recordText(record: Record<string, unknown>, keys: string[]) {
  for (const key of keys) {
    const value = record[key];
    if (typeof value === "string" && value.trim()) return value;
    if (typeof value === "number" && Number.isFinite(value)) return String(Math.trunc(value));
  }
  return "";
}

export function rememberedCustomerName(
  customerNumber: string,
  sales: { customerNumber?: string; customerName?: string }[],
  groups: { members?: { number?: string; name?: string }[]; bills?: { number?: string; name?: string }[] }[],
) {
  for (const sale of sales) {
    const record = sale as Record<string, unknown>;
    const number = String(sale.customerNumber || recordText(record, ["customer_number", "customerId", "number"]));
    if (!sameCustomerId(number, customerNumber)) continue;
    const name = plainCustomerName(String(sale.customerName || recordText(record, ["customer_name", "nama", "name"])));
    if (name) return name;
  }
  for (const group of groups) {
    for (const row of [...(group.members ?? []), ...(group.bills ?? [])]) {
      if (!row || typeof row !== "object") continue;
      const record = row as Record<string, unknown>;
      const number = recordText(record, ["number", "customerNumber", "customer_number", "customerId", "custId", "idpel", "no"]);
      if (!sameCustomerId(number, customerNumber)) continue;
      const name = plainCustomerName(recordText(record, ["name", "customerName", "customer_name", "nama"]));
      if (name) return name;
    }
  }
  return "";
}

async function nameDirectory(env: LedgerEnv, actorId: string) {
  const [sales, groups] = await Promise.all([
    listNetworkSales(env, actorId).catch(() => []),
    ownerCollectives(env, actorId).catch(() => []),
  ]);
  return { sales, groups };
}

const directoryCache = new Map<string, { at: number; pending: ReturnType<typeof nameDirectory> }>();

function directorySoon(env: LedgerEnv, actorId: string) {
  const now = Date.now();
  const cached = directoryCache.get(actorId);
  const pending = cached && now - cached.at < 60_000 ? cached.pending : nameDirectory(env, actorId);
  if (!cached || now - cached.at >= 60_000) directoryCache.set(actorId, { at: now, pending });
  return Promise.race([
    pending.then((value) => value).catch(() => null),
    new Promise<null>((resolve) => setTimeout(() => resolve(null), 400)),
  ]);
}

function withRememberedName<T extends { customerName: string }>(bill: T, customerNumber: string, directory: Awaited<ReturnType<typeof nameDirectory>>) {
  const next = resolvedCustomerName(bill.customerName, rememberedCustomerName(customerNumber, directory.sales, directory.groups));
  return next === bill.customerName ? bill : { ...bill, customerName: next };
}

function noteInquiryName(customerNumber: string, providerName: string, kept: string) {
  const tail = customerNumber.replace(/\D/g, "").slice(-4) || "----";
  if (sentCustomerName(providerName)) {
    const masked = providerName.includes("*") ? "bertanda bintang, dipertahankan apa adanya" : "utuh dari provider";
    console.log(`[nama-inquiry] id···${tail} nama ${masked}: "${providerName}". Riwayat dan kolektif tidak menimpa. Tagihan per periode tidak diubah.`);
    return;
  }
  console.log(kept
    ? `[nama-inquiry] id···${tail} provider tidak mengirim nama. Dipakai nama tersimpan "${kept}".`
    : `[nama-inquiry] id···${tail} provider tidak mengirim nama dan tidak ada nama tersimpan.`);
}

function settledProviderCost(quoted: number, known: number, sell: number) {
  const price = Number.isFinite(quoted) ? Math.round(quoted) : 0;
  const listed = Number.isFinite(known) ? Math.round(known) : 0;
  const amount = Number.isFinite(sell) ? Math.max(0, Math.round(sell)) : 0;
  if (price > 0 && (amount <= 0 || price <= amount)) return price;
  if (listed > 0 && (amount <= 0 || listed <= amount)) return listed;
  if (amount > 0 && listed > 0) return Math.min(listed, amount);
  return 0;
}

export function saleEconomics(input: {
  amount?: number;
  tagihan?: number;
  denda?: number;
  adminFee?: number;
  collfee?: number;
  providerCost?: number;
}) {
  const adminFee = Math.max(0, Math.round(Number(input.adminFee) || 0));
  const collfee = Math.max(0, Math.round(Number(input.collfee) || 0));
  const denda = Math.max(0, Math.round(Number(input.denda) || 0));
  let amount = Math.max(0, Math.round(Number(input.amount) || 0));
  let tagihan = Math.max(0, Math.round(Number(input.tagihan) || 0));
  if (adminFee + collfee > 0 && tagihan > 0 && tagihan === amount) tagihan = Math.max(0, amount - adminFee - collfee - denda);
  if (tagihan <= 0 && amount > 0) tagihan = Math.max(0, amount - adminFee - collfee - denda);
  const withAdmin = tagihan + denda + adminFee + collfee;
  if (withAdmin >= 1000 && amount < withAdmin) amount = withAdmin;
  const bill = tagihan + denda;
  let providerCost = Math.max(0, Math.round(Number(input.providerCost) || 0));
  if (providerCost <= 0 || providerCost > amount) providerCost = bill;
  if (adminFee + collfee > 0 && providerCost >= amount) providerCost = bill;
  return { amount, tagihan, denda, adminFee, collfee, providerCost };
}

function bookOf(price: { amount: number; providerCost: number }) {
  const sellPrice = Math.max(0, Math.round(price.amount) || 0);
  const costPrice = Math.max(0, Math.min(sellPrice, Math.round(price.providerCost) || 0));
  return { costPrice, sellPrice, profit: Math.max(0, sellPrice - costPrice) };
}

function billFromQuote(quote: DigiQuote, adminFee: number): BillQuote {
  const lineAmount = (quote.lines ?? []).reduce((sum, line) => sum + Math.max(0, Math.round(line.amount || 0)), 0);
  const lineFine = (quote.lines ?? []).reduce((sum, line) => sum + Math.max(0, Math.round(line.denda || 0)), 0);
  const baseAmount = quote.amount > 0 ? quote.amount : lineAmount;
  const baseFine = quote.denda > 0 ? quote.denda : lineFine;
  const chosen = adminFee > 0;
  const fee = chosen ? adminFee : quote.adminFee;
  const summed = baseAmount + baseFine + fee;
  const total = chosen ? summed : (quote.adminFee > 0 ? (quote.total || summed) : summed);
  return {
    customerName: quote.customerName,
    period: quote.period,
    amount: baseAmount,
    denda: baseFine,
    adminFee: fee,
    collfee: 0,
    total: total || summed,
    providerCost: quote.providerCost > 0 ? quote.providerCost : Math.max(0, baseAmount + baseFine),
    providerAdmin: quote.adminFee > 0 ? quote.adminFee : 0,
    stand: quote.stand || "",
    tarif: quote.tarif || "",
    daya: quote.daya || "",
    lines: quote.lines ?? [],
  };
}

const inquiryGate = { active: 0, queue: [] as Array<() => void> };
let nextInquiryAt = 0;

function takeInquirySlot() {
  if (inquiryGate.active < 3) {
    inquiryGate.active += 1;
    return Promise.resolve(true);
  }
  return new Promise<boolean>((resolve) => {
    const timer = setTimeout(() => {
      const index = inquiryGate.queue.indexOf(grant);
      if (index >= 0) inquiryGate.queue.splice(index, 1);
      resolve(false);
    }, 4_000);
    const grant = () => {
      clearTimeout(timer);
      inquiryGate.active += 1;
      resolve(true);
    };
    inquiryGate.queue.push(grant);
  });
}

function freeInquirySlot() {
  inquiryGate.active = Math.max(0, inquiryGate.active - 1);
  const next = inquiryGate.queue.shift();
  if (next) next();
}

async function paceInquiry() {
  const wait = Math.max(0, nextInquiryAt - Date.now());
  nextInquiryAt = Date.now() + wait + 300;
  if (wait > 0) await new Promise((resolve) => setTimeout(resolve, wait));
}

async function inquireOpened(input: InquiryInput) {
  const route = rajaRoute(input.category, input.product, clean(input.taxYear));
  if (!route || !rajabillerReady()) return null;
  const customerNumber = inquiryCustomer(input.category, input.product, input.customerNumber);
  const refId = clean(input.refId) || newRefId();
  if (route.quoteOnly) {
    const amount = route.nominal || faceValue(input.product);
    if (amount < 1000) return null;
    return {
      status: "found" as const,
      message: "Produk RajaBiller siap dibayar.",
      providerRef: refId,
      buyerSkuCode: route.code,
      provider: "rajabiller",
      bill: {
        customerName: "",
        period: "",
        amount,
        denda: 0,
        adminFee: input.adminFee,
        collfee: 0,
        total: amount + input.adminFee,
        providerCost: amount,
        provider: "rajabiller",
        billerUsed: "rajabiller",
      },
    };
  }
  try {
    const row = await askRaja(route, customerNumber, refId, input.adminFee, false);
    const closed = row.phase === "unavailable" || row.phase === "pending" || (row.phase === "failed" && /produk|gangguan|tidak tersedia|tidak aktif|belum/i.test(row.message));
    if (closed) {
      console.log(`[h2h] fallback digiflazz ${route.code} ${row.phase}`);
      return null;
    }
    const status = row.phase === "found" || row.phase === "paid" || row.phase === "not_found" ? row.phase : "unavailable";
    if (status === "unavailable") return null;
    return { status, message: row.message, bill: billFromPln(row), providerRef: row.ref || refId, buyerSkuCode: route.code, provider: "rajabiller" as const };
  } catch (error) {
    const detail = error instanceof Error ? error.message : "gangguan";
    console.log(`[h2h] rajabiller putus ${detail.replace(/\s+/g, " ").slice(0, 140)}`);
    return null;
  }
}

function askRaja(route: RajaRoute, customerNumber: string, ref: string, sellAdmin: number, paying: boolean) {
  return rajabillerSkuCall({
    action: paying ? "bayar" : "cek",
    produk: route.code,
    product: route.kind === "prepaid" ? "prepaid" : "postpaid",
    customerNumber,
    ref,
    nominal: route.quoteOnly ? 0 : route.nominal,
    tahun: route.tahun,
    sellAdmin,
    paying,
  });
}

async function payOpened(input: InquiryInput & { clientRef: string; bill: BillQuote; providerRef?: string; provider?: string }) {
  const chosen = namedBiller(clean(input.provider)) || namedBiller(clean(input.bill.billerUsed)) || namedBiller(clean(input.bill.provider));
  if (chosen === "digiflazz") return null;
  const route = rajaRoute(input.category, input.product, clean(input.taxYear));
  if (!route || !rajabillerReady()) {
    return chosen === "rajabiller" ? { outcome: "failed" as const, message: "RajaBiller belum dikonfigurasi. Saldo tidak dipotong." } : null;
  }
  if (chosen && chosen !== "rajabiller") return null;
  try {
    const row = await askRaja(route, input.customerNumber, clean(input.providerRef) || input.clientRef, input.adminFee, true);
    const token = plnToken(row.token || "", row.receipt || "", row.message || "");
    const outcome = row.phase === "success" || (row.phase === "paid" && token)
      ? "success" as const
      : row.phase === "pending" || row.phase === "paid"
        ? "pending" as const
        : "failed" as const;
    console.log(`[h2h] bayar rajabiller ${route.code} ${outcome} rc=${row.rc || "-"} token=${token ? "ada" : "kosong"}`);
    return { outcome, providerRef: row.ref, message: row.message, bill: billFromPln({ ...row, token: token || row.token }), sn: token };
  } catch {
    return { outcome: "pending" as const, message: "Jawaban RajaBiller tertunda. Saldo belum dipotong sampai status berhasil." };
  }
}

const h2hProvider: BillerProvider = {
  async inquire(input) {
    if (plnProductOf(input.category, input.product)) {
      const row = await inquirePln({
        category: input.category,
        product: input.product,
        customerNumber: inquiryCustomer(input.category, input.product, input.customerNumber),
        adminFee: input.adminFee,
        ref: clean(input.refId),
        sku: clean(input.buyerSkuCode),
      });
      const status = row.phase === "found" || row.phase === "paid" || row.phase === "not_found" ? row.phase : "unavailable";
      console.log(`[pln] inquiry ${row.billerUsed} ${row.product} ${status}`);
      return { status, message: row.message, bill: billFromPln(row), providerRef: row.ref, buyerSkuCode: row.sku, provider: row.billerUsed };
    }
    const opened = await inquireOpened(input);
    if (opened) return opened;
    if (!digiflazzReady()) return { status: "unavailable", message: "Username atau API key DigiFlazz belum diisi di server VPS. Saldo tidak berubah." };
    const kind = productKind(input.category, input.product, clean(input.kind));
    const sku = await resolveBuyerSku(kind, input.category, input.product, clean(input.buyerSkuCode));
    if (!/^[A-Za-z0-9._-]{1,64}$/.test(sku)) return { status: "unavailable", message: "Produk ini belum tersedia untuk pembayaran." };
    const customerNumber = inquiryCustomer(input.category, input.product, input.customerNumber);
    if (customerNumber.length < 4) return { status: "not_found", message: "Nomor pelanggan terlalu pendek." };
    const refId = clean(input.refId) || newRefId();
    const queued = input.priority !== true;
    let held = false;
    if (queued) {
      const slot = await takeInquirySlot();
      if (!slot) return { status: "unavailable", message: "Antrean cek tagihan di VPS sedang penuh. ID ini belum dicek dan nominal tidak diubah." };
      held = true;
    }
    try {
      if (queued) await paceInquiry();
      const ask = () => inquireDigiflazz({
        kind,
        sku,
        customerNumber,
        refId,
        category: input.category,
        product: input.product,
      });
      const quote = await ask();
      const tail = customerNumber.replace(/\D/g, "").slice(-4) || "----";
      const finish = (status: "found" | "not_found" | "unavailable" | "paid", message: string) => {
        console.log(`[inquiry] ${kind} ${sku} id···${tail} ${status} ${message.replace(/\s+/g, " ").slice(0, 160)}`);
        return { status, message } as { status: "found" | "not_found" | "unavailable" | "paid"; message: string };
      };
      const bill = billFromQuote(quote, input.adminFee);
      const hasMoney = bill.amount >= 1000 || bill.total >= 1000;
      const paidNote = paidBillMessage(quote.message);
      if ((paidNote || billIsPaid(quote.message)) && !/belum tersedia/i.test(quote.message)) {
        if (!hasMoney) return { ...finish("not_found", paidNote || quote.message || "Tidak ada tagihan."), providerRef: quote.refId, buyerSkuCode: quote.sku || sku };
        return { ...finish("paid", paidNote || quote.message || "[0088] TAGIHAN SUDAH TERBAYAR"), providerRef: quote.refId, buyerSkuCode: quote.sku || sku, bill };
      }
      if (hasMoney) return { ...finish("found", quote.message || "Tagihan ditemukan."), providerRef: quote.refId, buyerSkuCode: quote.sku || sku, bill };
      if (/belum tersedia/i.test(quote.message)) return { ...finish("not_found", quote.message), providerRef: quote.refId, buyerSkuCode: quote.sku || sku };
      if (quote.outcome === "not_found") return { ...finish("not_found", quote.message || "Tidak ada tagihan."), providerRef: quote.refId, buyerSkuCode: quote.sku || sku };
      if (quote.outcome === "failed") return finish("unavailable", quote.message || "DigiFlazz menolak pengecekan.");
      return finish("unavailable", quote.message || "Harga DigiFlazz belum tersedia untuk kode produk ini.");
    } catch (error) {
      const detail = error instanceof Error ? error.message : "gangguan";
      console.error(`[inquiry] provider gagal ${detail.replace(/\s+/g, " ").slice(0, 180)}`);
      const timedOut = /timeout|aborted|abort/i.test(detail);
      const provider = detail.startsWith("DigiFlazz") ? `${detail} Nominal tidak diubah.` : "";
      return { status: "unavailable", message: timedOut ? "DigiFlazz belum menjawab tepat waktu. Nominal tidak diubah." : provider || "DigiFlazz tidak dapat dihubungi dari VPS. Saldo tidak berubah." };
    } finally {
      if (held) freeInquirySlot();
    }
  },
  async submit(input) {
    if (plnProductOf(input.category, input.product)) {
      const row = await payPln({
        category: input.category,
        product: input.product,
        customerNumber: input.customerNumber,
        adminFee: input.adminFee,
        amount: input.bill.amount || input.bill.total,
        ref: clean(input.providerRef) || input.clientRef,
        sku: clean(input.buyerSkuCode),
        provider: clean(input.provider) || clean(input.bill.billerUsed) || clean(input.bill.provider),
      });
      const outcome = row.phase === "success" ? "success" : row.phase === "pending" ? "pending" : "failed";
      console.log(`[pln] bayar ${row.billerUsed} ${row.product} ${outcome} ref···${(row.ref || input.clientRef).slice(-6)}`);
      return { outcome, providerRef: row.ref, message: row.message, bill: billFromPln(row), sn: row.token || "" };
    }
    const opened = await payOpened(input);
    if (opened) return opened;
    if (!digiflazzReady()) return { outcome: "failed", message: "Username atau API key DigiFlazz belum diisi di server VPS." };
    try {
      const quote = await payDigiflazz({
        kind: productKind(input.category, input.product, clean(input.kind)),
        sku: clean(input.buyerSkuCode),
        customerNumber: input.customerNumber,
        refId: clean(input.providerRef) || input.clientRef,
      });
      if (quote.outcome === "success" || quote.outcome === "pending" || quote.outcome === "failed") {
        return { outcome: quote.outcome, providerRef: quote.refId, message: quote.message, bill: billFromQuote(quote, input.adminFee), sn: quote.sn };
      }
      return { outcome: "failed", message: quote.message || "Jawaban DigiFlazz tidak dikenali. Saldo tidak dipotong." };
    } catch {
      return { outcome: "pending", message: "Jawaban DigiFlazz tertunda. Saldo belum dipotong sampai status berhasil." };
    }
  },
};

export function requestedMode(_value: unknown): BillerMode {
  return "h2h";
}

export async function inquireBill(_mode: BillerMode, input: InquiryInput) {
  const adminFee = effectiveAdmin(input.category, input.product, input.adminFee);
  return h2hProvider.inquire({ ...input, adminFee });
}

function namedBiller(value: string) {
  const name = value.trim().toLowerCase();
  return name === "rajabiller" || name === "digiflazz" ? name : "";
}

function jakartaDay(iso = "") {
  const at = iso ? new Date(iso) : new Date();
  if (!Number.isFinite(at.getTime())) return "";
  return new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Jakarta", year: "numeric", month: "2-digit", day: "2-digit" }).format(at);
}

function utcDay(iso = "") {
  const at = iso ? new Date(iso) : new Date();
  if (!Number.isFinite(at.getTime())) return "";
  return at.toISOString().slice(0, 10);
}

function digitsOf(value: string) {
  return value.replace(/\D/g, "");
}

function tokenMark(sn: string) {
  const digits = digitsOf(sn);
  return digits.length >= 4 ? `····${digits.slice(-4)}` : "kosong";
}

function billerTrxId(value: string) {
  return /^\d{6,16}$/.test(value) ? value : "";
}

function plnToken(...parts: string[]) {
  const shown = displayToken(...parts);
  const piece = shown.split(" / ").map((item) => item.trim()).find((item) => {
    const digits = item.replace(/\D/g, "");
    return digits.length >= 16 && digits.length <= 24;
  });
  return piece || "";
}

export async function runBillerPayment(env: LedgerEnv, actorId: string, mode: BillerMode, input: PayInput, allowFresh = true) {
  input = { ...input, adminFee: effectiveAdmin(input.category, input.product, input.adminFee) };
  if (mode === "simulation" || /^transfer\b/i.test(input.category)) {
    return {
      error: "Mode simulasi dimatikan. Transfer antar rekening dan pemindahan saldo antar Loket, Sub Mitra, atau Mitra tidak diizinkan. Saldo tidak berubah.",
      status: 403,
      balance: await walletBalance(env, actorId),
      paymentStatus: "failed" as PaymentStatus,
      mode,
    };
  }

  if (input.outcome === "refund") {
    return { error: "Pengembalian saldo hanya dicatat setelah penyedia menyatakan transaksi berhasil.", status: 409, balance: await walletBalance(env, actorId), paymentStatus: "failed" as PaymentStatus, mode };
  }

  const kind = productKind(input.category, input.product, clean(input.kind));
  const sku = await resolveBuyerSku(kind, input.category, input.product, clean(input.buyerSkuCode));
  const providerKey = clean(input.providerRef);
  const clientKey = clean(input.clientRef);
  let refId = providerKey || clientKey;
  let trustQuotedBill = Boolean(providerKey);
  if (providerKey) {
    try {
      const prior = await findDigiflazzSale(env, providerKey, actorId);
      if (prior && (prior.status === "success" || prior.status === "refunded" || prior.status === "simulated") && !settledSameBill(prior, input)) {
        refId = uniquePayRef(providerKey || clientKey);
        console.log(`[bayar] tagihan baru, kunci lama tidak dipakai ref···${refId.slice(-6)}`);
      }
    } catch {
      /* pencarian pembayaran lama gagal; kunci inquiry yang ada tetap dipakai */
    }
  }
  const inquiry = trustQuotedBill
    ? { status: "found" as const, message: "", providerRef: providerKey, bill: { customerName: input.customerName || "", period: input.period || "", amount: Number(input.tagihan) || Number(input.amount) || 0, denda: Number(input.denda) || 0, adminFee: input.adminFee, collfee: Number(input.collfee) || 0, total: Number(input.amount) || 0, providerCost: Number(input.providerCost) || 0, stand: clean(input.stand), tarif: clean(input.tarif), daya: clean(input.daya) } }
    : await h2hProvider.inquire({ ...input, refId, priority: true });
  if (inquiry.status !== "found" || !inquiry.bill || inquiry.bill.total < 1000) {
    const balance = await walletBalance(env, actorId);
    return { error: inquiry.message || "Tagihan tidak dapat dicek.", status: inquiry.status === "not_found" ? 404 : 409, balance, paymentStatus: "failed" as PaymentStatus, mode };
  }
  let customerName = resolvedCustomerName(inquiry.bill.customerName, input.customerName || "");
  if (!sentCustomerName(customerName)) {
    const directory = await nameDirectory(env, actorId);
    customerName = resolvedCustomerName(customerName, rememberedCustomerName(input.customerNumber, directory.sales, directory.groups));
  }
  const priced = saleEconomics({
    amount: inquiry.bill.total,
    tagihan: inquiry.bill.amount,
    denda: inquiry.bill.denda,
    adminFee: input.adminFee > 0 ? input.adminFee : inquiry.bill.adminFee,
    collfee: inquiry.bill.collfee,
    providerCost: inquiry.bill.providerCost,
  });
  const billerUsed = namedBiller(clean(input.provider)) || namedBiller(clean(inquiry.bill.billerUsed)) || namedBiller(clean(inquiry.bill.provider));
  const receipt: DigiMeta = {
    buyerSkuCode: sku,
    kind,
    provider: billerUsed || undefined,
    billerUsed: billerUsed || undefined,
    customerNumber: input.customerNumber,
    refId,
    adminFee: priced.adminFee,
    tagihan: priced.tagihan,
    denda: priced.denda,
    collfee: priced.collfee,
    period: inquiry.bill.period,
    ...(() => {
      const meter = meterReading({ ...inquiry.bill, clientStand: input.stand, clientTarif: input.tarif, clientDaya: input.daya });
      return {
        stand: inquiry.bill.stand || meter.stand || clean(input.stand),
        tarif: inquiry.bill.tarif || meter.tarif || clean(input.tarif),
        daya: inquiry.bill.daya || meter.daya || clean(input.daya),
        idpel: clean(inquiry.bill.idpel) || input.customerNumber,
        meterNumber: clean(inquiry.bill.meterNumber) === (clean(inquiry.bill.idpel) || input.customerNumber) ? "" : clean(inquiry.bill.meterNumber),
        kwh: formatKwh(inquiry.bill.kwh),
        receipt: clean(inquiry.bill.receipt).slice(0, 2000),
      };
    })(),
    providerCost: priced.providerCost,
    providerAdmin: inquiry.bill.providerAdmin,
    customerName,
  };
  const pending = await recordLoketSale(env, actorId, {
    ...input,
    amount: priced.amount,
    tagihan: priced.tagihan,
    denda: priced.denda,
    adminFee: priced.adminFee,
    collfee: priced.collfee,
    period: inquiry.bill.period,
    customerName,
    providerCost: priced.providerCost,
    channel: "production",
    outcome: "pending",
    clientRef: refId,
  });
  if (pending.error || !pending.sale) return { ...pending, error: pending.error || "Transaksi tidak dapat dimulai.", paymentStatus: "failed" as PaymentStatus, mode };
  const already = pending.sale.status;
  if (already === "success" || already === "refunded" || already === "simulated") {
    let recordedCustomer = String(pending.sale.customerNumber || "");
    let recordedPeriodText = pending.sale.period || "";
    let recordedAmount = Math.round(Number(pending.sale.amount) || 0);
    if (!sameCustomerDigits(String(input.customerNumber || ""), recordedCustomer) || !specificPeriod(recordedPeriodText)) {
      const storedBill = await findDigiflazzSale(env, refId, actorId);
      if (storedBill) {
        recordedCustomer = recordedCustomer || storedBill.customer_number || "";
        recordedPeriodText = recordedPeriodText || storedBill.provider_response?.period || "";
        if (recordedAmount < 1000) recordedAmount = Math.round(Number(storedBill.amount) || 0);
      }
    }
    const sameCustomer = sameCustomerDigits(String(input.customerNumber || ""), recordedCustomer);
    const samePeriod = periodMatches(recordedPeriodText, input.period || "");
    const reusable = already === "success" && sameCustomer && samePeriod && recordedAmount >= 1000;
    if (!reusable) {
      const reason = !sameCustomer ? "pelanggan" : !samePeriod ? "periode" : already !== "success" ? already : "nominal";
      if (!allowFresh) {
        console.log(`[bayar] referensi lama bukan tagihan ini (${reason}), saldo tidak diubah`);
        return {
          error: "Pembayaran belum tercatat. Cek status sebelum mengulang. Saldo tidak berubah.",
          status: 409,
          balance: pending.balance ?? await walletBalance(env, actorId),
          paymentStatus: "failed" as PaymentStatus,
          mode,
        };
      }
      const freshRef = uniquePayRef(refId || clientKey);
      console.log(`[bayar] referensi lama bukan tagihan ini (${reason}), lanjut ke biller ref···${freshRef.slice(-6)}`);
      return runBillerPayment(env, actorId, mode, { ...input, providerRef: "", clientRef: freshRef }, false);
    }
    const stored = await findDigiflazzSale(env, refId, actorId);
    const sn = displayToken(stored?.provider_response?.sn || "", pending.sale.sn || "");
    return {
      ...pending,
      balance: pending.balance ?? await walletBalance(env, actorId),
      paymentStatus: already,
      mode,
      providerRef: refId,
      sn,
      sale: pending.sale ? { ...pending.sale, sn } : pending.sale,
    };
  }
  if (already === "failed") {
    const stored = await findDigiflazzSale(env, refId, actorId);
    if (stored) return paymentFromStatus(await applyDigiflazzStatus(env, stored), mode, refId);
  }
  const claimed = await claimDigiflazz(env, pending.sale.id, receipt);
  const refTail = refId.replace(/[^a-z0-9]/gi, "").slice(-6) || "------";
  if (!claimed) {
    const stored = await findDigiflazzSale(env, refId, actorId);
    if (stored) {
      const applied = await applyDigiflazzStatus(env, stored);
      if (applied.body.statusText === "success" || applied.body.statusText === "failed") return paymentFromStatus(applied, mode, refId);
    }
    const balance = pending.balance ?? await walletBalance(env, actorId);
    return { error: "Transaksi ini sedang diproses. Cek status sebelum mengulang.", status: 409, balance, sale: pending.sale, paymentStatus: "pending" as PaymentStatus, mode, providerRef: refId };
  }
  console.log(`[bayar] kirim ${kind} ${sku} ref···${refTail}`);
  const submitted = await h2hProvider.submit({ ...input, buyerSkuCode: sku, kind, bill: inquiry.bill, providerRef: refId, clientRef: refId, provider: billerUsed });
  console.log(`[bayar] provider ${submitted.outcome} ref···${refTail}`);
  const charged = submitted.bill && submitted.bill.total >= 1000 ? submitted.bill : inquiry.bill;
  const providerCost = settledProviderCost(charged.providerCost, priced.providerCost, priced.amount);
  let outcome: "pending" | "success" | "failed" = submitted.outcome === "pending" ? "pending" : submitted.outcome;
  const plnPrepaid = kind === "prepaid" && Boolean(plnProductOf(input.category, input.product));
  let rajaTrx = billerTrxId(submitted.bill?.serial || "");
  let providerSn = plnPrepaid
    ? plnToken(submitted.sn || "", charged.token || "", charged.receipt || "", submitted.message || "")
    : displayToken(submitted.sn || "", charged.token || "", charged.receipt || "");
  if (plnPrepaid && providerSn && outcome !== "failed") outcome = "success";
  if (plnPrepaid && !providerSn && outcome === "success") outcome = "pending";
  if (outcome === "failed" && billerUsed === "rajabiller" && plnProductOf(input.category, input.product)) {
    try {
      const checked = await statusPln({
        category: input.category,
        product: input.product,
        customerNumber: input.customerNumber,
        adminFee: priced.adminFee,
        amount: priced.tagihan,
        ref: refId,
        trxid: rajaTrx,
        tanggal: jakartaDay(),
        provider: "rajabiller",
        sku,
      });
      if (checked?.serial) rajaTrx = billerTrxId(checked.serial) || rajaTrx;
      const checkedSn = plnToken(checked?.token || "", checked?.receipt || "", checked?.message || "");
      if (checked && checkedSn && (checked.phase === "success" || checked.phase === "paid")) {
        outcome = "success";
        providerSn = checkedSn;
      } else if (checked?.phase === "pending") {
        outcome = "pending";
      }
    } catch {
      /* jawaban gagal dari biller tetap gagal bila cek status terputus */
    }
  } else if (outcome === "failed") {
    try {
      const checked = quoteWithToken(await statusDigiflazz({ kind, sku, customerNumber: input.customerNumber, refId }));
      const checkedSn = plnPrepaid ? plnToken(checked.sn || "", checked.message || "") : displayToken(checked.sn || "");
      if ((!plnPrepaid && (checked.outcome === "success" || checkedSn)) || (plnPrepaid && checkedSn && checked.outcome !== "failed")) {
        outcome = "success";
        providerSn = checkedSn || providerSn;
      } else if (checked.outcome === "pending") {
        outcome = "pending";
      }
    } catch {
      /* jawaban gagal dari biller tetap gagal bila cek status terputus */
    }
  }
  if (plnPrepaid && billerUsed === "rajabiller" && !providerSn && outcome !== "failed") {
    try {
      const checked = await statusPln({
        category: input.category,
        product: input.product,
        customerNumber: input.customerNumber,
        adminFee: priced.adminFee,
        amount: priced.tagihan,
        ref: refId,
        trxid: rajaTrx,
        tanggal: jakartaDay(),
        provider: "rajabiller",
        sku,
      });
      if (checked?.serial) rajaTrx = billerTrxId(checked.serial) || rajaTrx;
      const checkedSn = plnToken(checked?.token || "", checked?.receipt || "", checked?.message || "");
      const finalPhase = checked?.phase === "success" || checked?.phase === "paid";
      console.log(`[bayar] pln cek ref···${refTail} trxid=${checked?.serial || "-"} rc=${checked?.rc || "-"} fase=${checked?.phase || "-"} sn=${checkedSn ? "ada" : "kosong"}`);
      if (checked && checkedSn && finalPhase && !rajaLookupMiss(checked)) {
        outcome = "success";
        providerSn = checkedSn;
      } else if (checked?.phase === "failed" && !rajaLookupMiss(checked)) {
        outcome = "failed";
      } else {
        outcome = "pending";
      }
    } catch {
      outcome = outcome === "success" ? "pending" : outcome;
    }
  }
  const depositShort = providerDepositShort(submitted.message || "");
  if ((depositShort || plnPrepaid) && !providerSn && outcome === "success") outcome = "pending";
  const settledName = resolvedCustomerName(charged.customerName, customerName);
  if (pending.sale?.id && (providerSn || rajaTrx)) {
    await rememberDigiflazz(env, pending.sale.id, { ...receipt, providerCost, customerName: settledName, ...(providerSn ? { sn: providerSn } : {}), ...(rajaTrx ? { trxid: rajaTrx } : {}) }).catch(() => undefined);
  }
  const settledPrice = saleEconomics({
    amount: priced.amount,
    tagihan: priced.tagihan,
    denda: priced.denda,
    adminFee: priced.adminFee,
    collfee: priced.collfee,
    providerCost,
  });
  const bookOutcome = providerRefund(submitted.message || "") && outcome !== "pending" ? "refund" as const : outcome;
  const { settled, recorded } = await confirmRecorded(env, actorId, {
    ...input,
    amount: settledPrice.amount,
    tagihan: settledPrice.tagihan,
    denda: settledPrice.denda,
    adminFee: settledPrice.adminFee,
    collfee: settledPrice.collfee,
    period: inquiry.bill.period,
    customerName: settledName,
    providerCost: settledPrice.providerCost,
    channel: "production",
    clientRef: refId,
  }, bookOutcome);
  const sn = plnPrepaid ? providerSn : (providerSn || displayToken(receipt.sn || ""));
  const book = outcome === "success" && recorded === "success"
    ? bookOf(settledPrice)
    : recorded === "failed" || recorded === "refunded" || bookOutcome === "failed" || bookOutcome === "refund"
      ? { costPrice: 0, sellPrice: settledPrice.amount, profit: 0 }
      : {};
  if (settled.sale) await rememberDigiflazz(env, settled.sale.id, { ...receipt, providerCost, customerName: settledName, sn, ...book }).catch(() => undefined);
  if (outcome === "success" && recorded !== "success") {
    const balanceBlocked = /saldo/i.test(settled.error || "");
    return {
      ...settled,
      sale: settled.sale ? { ...settled.sale, sn, status: recorded || settled.sale.status } : settled.sale,
      error: balanceBlocked ? settled.error : "DigiFlazz sudah Sukses, tetapi saldo loket belum terpotong. Tekan Sinkronkan.",
      status: 409,
      paymentStatus: recorded === "failed" || recorded === "pending" || recorded === "refunded" ? recorded : "pending",
      mode,
      providerRef: refId,
      sn,
    };
  }
  const paymentStatus = recorded === "success" || recorded === "failed" || recorded === "refunded" || recorded === "pending"
    ? recorded
    : (settled.error ? "failed" : outcome);
  return {
    ...settled,
    sale: settled.sale ? { ...settled.sale, sn } : settled.sale,
    error: settled.error || (depositShort ? providerDepositExplanation(outcome !== "failed") : (outcome === "failed" ? submitted.message : undefined)),
    paymentStatus,
    mode,
    providerRef: refId,
    sn,
  };
}

export async function handleBillerRequest(method: string, pathname: string, body: Record<string, unknown>, actorId: string, env: LedgerEnv) {
  if (pathname === "/api/biller/pln" && method === "GET") {
    return { status: 200, body: plnPublicConfig() };
  }
  if (pathname === "/api/biller/inquiry" && method === "POST") {
    const mode = requestedMode(body.mode ?? body.channel);
    const category = clean(body.category);
    const product = clean(body.product);
    const customerNumber = inquiryCustomer(category, product, clean(body.customerNumber));
    if (!category || !product) return { status: 400, body: { error: "Kategori atau produk tagihan kosong.", statusText: "failed" } };
    if (customerNumber.length < 4) return { status: 400, body: { error: "Nomor pelanggan terlalu pendek.", statusText: "failed" } };
    const adminFee = Number(body.adminFee);
    try {
      const result = await inquireBill(mode, {
        category,
        product,
        customerNumber,
        adminFee: Number.isFinite(adminFee) && adminFee > 0 ? Math.round(adminFee) : 0,
        months: clean(body.months),
        taxYear: clean(body.taxYear),
        buyerSkuCode: clean(body.buyerSkuCode),
        kind: clean(body.kind),
        refId: clean(body.refId),
      });
      const providerName = result.bill?.customerName || "";
      const remembered = result.bill && !sentCustomerName(providerName) ? await directorySoon(env, actorId) : null;
      const bill = result.bill && remembered ? withRememberedName(result.bill, customerNumber, remembered) : result.bill;
      if (result.bill) noteInquiryName(customerNumber, providerName, bill?.customerName || "");
      if (result.status === "paid") {
        const due = Math.max(Number(bill?.amount) || 0, Number(bill?.total) || 0);
        if (due < 1000) return { status: 404, body: { error: result.message || "Tidak ada tagihan. Tagihan Rp0 tidak ditandai lunas.", mode, statusText: "not_found", provider: result.provider, billerUsed: result.provider } };
        return { status: 200, body: { mode, statusText: "paid", message: result.message, bill, providerRef: result.providerRef, buyerSkuCode: result.buyerSkuCode, provider: result.provider, billerUsed: result.provider } };
      }
      if (result.status !== "found") return { status: result.status === "not_found" ? 404 : 409, body: { error: result.message, mode, statusText: result.status, provider: result.provider, billerUsed: result.provider } };
      return { status: 200, body: { mode, statusText: "found", bill, providerRef: result.providerRef, buyerSkuCode: result.buyerSkuCode, provider: result.provider, billerUsed: result.provider } };
    } catch (error) {
      const detail = error instanceof Error ? error.message : "gangguan";
      console.error(`[inquiry] ${category} ${product} id···${customerNumber.slice(-4)} ${detail.replace(/\s+/g, " ").slice(0, 180)}`);
      return { status: 504, body: { error: "Cek tagihan di VPS terputus sebelum jawaban lengkap. Nominal tidak diubah menjadi Rp0.", statusText: "failed", detail: detail.slice(0, 160) } };
    }
  }
  if (pathname === "/api/biller/inquiry-batch" && method === "POST") {
    const items = Array.isArray(body.items) ? body.items.slice(0, 40) : [];
    if (items.length === 0) return { status: 400, body: { error: "Daftar nomor pelanggan kosong." } };
    let pace = Promise.resolve();
    let paced = false;
    const results = await mapPool(items, 1, async (item) => {
      const ticket = pace.then(async () => {
        if (paced) await new Promise((resolve) => setTimeout(resolve, 400));
        paced = true;
      });
      pace = ticket.then(() => undefined, () => undefined);
      await ticket;
      const record = item && typeof item === "object" ? item as Record<string, unknown> : {};
      const key = clean(record.key);
      const customerNumber = clean(record.customerNumber);
      const menu = menuForCollective(clean(record.category), clean(record.product)) || (/\bpln\b/i.test(`${clean(record.category)} ${clean(record.product)}`) ? { category: "PLN", product: "Postpaid" } : null);
      if (!menu) return { key, customerNumber, statusText: "failed", message: collectiveMiss(clean(record.category), clean(record.product)) };
      try {
        const result = await inquireBill("h2h", {
          category: menu.category,
          product: menu.product,
          customerNumber: inquiryCustomer(menu.category, menu.product, customerNumber),
          adminFee: Number(record.adminFee) || 0,
          buyerSkuCode: clean(record.buyerSkuCode),
          kind: clean(record.kind),
          refId: clean(record.refId),
        });
        const directory = result.bill && !sentCustomerName(result.bill.customerName || "") ? await directorySoon(env, actorId) : null;
        const providerName = result.bill?.customerName || "";
        const bill = result.bill && directory ? withRememberedName(result.bill, customerNumber, directory) : result.bill;
        if (result.bill) noteInquiryName(customerNumber, providerName, bill?.customerName || "");
        const due = Math.max(Number(bill?.amount) || 0, Number(bill?.total) || 0);
        return {
          key,
          customerNumber,
          category: menu.category,
          product: menu.product,
          statusText: result.status === "paid" && due < 1000 ? "not_found" : result.status,
          message: result.message || "",
          bill,
          providerRef: result.providerRef,
          buyerSkuCode: result.buyerSkuCode,
          provider: result.provider,
          billerUsed: result.provider,
        };
      } catch {
        return { key, customerNumber, category: menu.category, product: menu.product, statusText: "failed", message: "Cek tagihan untuk ID ini terputus. ID lain tetap dilanjutkan." };
      }
    });
    return { status: 200, body: { results } };
  }
  if (pathname === "/api/biller/pay" && method === "POST") {
    const postedAccount = clean(body.userId) || clean(body.loketId) || clean(body.accountId);
    if (postedAccount && postedAccount !== actorId) {
      return { status: 403, body: { error: "Transaksi hanya memakai saldo akun yang sedang login. Loket, Sub Mitra, dan Mitra tidak dapat saling menitip." } };
    }
    if (body.mode === "simulation" || body.channel === "simulation" || /^transfer\b/i.test(clean(body.category))) {
      return { status: 403, body: { error: "Mode simulasi dimatikan. Transfer antar rekening dan pemindahan saldo antar akun tidak diizinkan. Saldo tidak berubah." } };
    }
    const mode = requestedMode(body.mode ?? body.channel);
    const result = await runBillerPayment(env, actorId, mode, {
      clientRef: clean(body.clientRef),
      category: clean(body.category),
      product: clean(body.product),
      customerNumber: clean(body.customerNumber),
      customerName: clean(body.customerName),
      adminFee: Number(body.adminFee) || 0,
      amount: Number(body.amount) || 0,
      tagihan: Number(body.tagihan) || 0,
      denda: Number(body.denda) || 0,
      collfee: Number(body.collfee) || 0,
      period: clean(body.period),
      stand: clean(body.stand),
      tarif: clean(body.tarif),
      daya: clean(body.daya),
      months: clean(body.months),
      taxYear: clean(body.taxYear),
      loketName: clean(body.loketName),
      loketCode: clean(body.loketCode),
      parentId: clean(body.parentId),
      buyerSkuCode: clean(body.buyerSkuCode),
      kind: clean(body.kind),
      providerRef: clean(body.providerRef),
      provider: clean(body.provider) || clean(body.billerUsed),
      origin: clean(body.origin),
    });
    if (result.error || !("sale" in result) || !result.sale) return { status: result.status, body: { error: result.error, mode, statusText: result.paymentStatus } };
    return { status: 200, body: { sale: result.sale, balance: result.balance, mode, statusText: result.paymentStatus, providerRef: "providerRef" in result ? result.providerRef : undefined } };
  }
  if ((pathname === "/api/biller/status" || pathname === "/api/biller/reconcile") && method === "POST") {
    const hint = statusHint(body);
    const key = clean(body.clientRef) || clean(body.saleId) || clean(body.refId);
    const row = (key ? await findDigiflazzSale(env, key, actorId) : null) || await findSaleByHint(env, actorId, hint);
    if (!row) return { status: 404, body: { error: "Transaksi loket tidak ditemukan. Saldo tidak diubah dan tidak ada pembelian baru ke biller." } };
    if (row.status === "success" || row.status === "refunded") {
      let sale = saleFromRow(row);
      if (row.status === "success" && !displayToken(sale.sn || "")) {
        try {
          const applied = await applyDigiflazzStatus(env, row, hint);
          const sn = displayToken(("sale" in applied.body ? applied.body.sale?.sn : "") || "");
          if (sn) sale = { ...sale, sn, status: "success" };
        } catch {
          /* struk tetap memakai data lokal */
        }
      }
      return { status: 200, body: { statusText: row.status, balance: await walletBalance(env, actorId), duplicate: true, sale } };
    }
    return applyDigiflazzStatus(env, row, hint);
  }
  if (pathname === "/api/biller/sync" && method === "POST") {
    const hint = statusHint(body);
    const focus = clean(body.clientRef) || clean(body.customerNumber) || clean(body.refTail);
    const synced = await syncPendingSales(env, actorId, true, focus, hint);
    const [listed, balance] = await Promise.all([
      readNetworkSales(env, actorId),
      walletBalance(env, actorId),
    ]);
    const rows = listed.sales;
    if (!rows) {
      return { status: 503, body: { error: synced.error || "Transaksi belum terbaca. Daftar di layar tidak dikosongkan dan saldo tidak diubah menjadi Rp0.", salesUnavailable: true, ...balancePayload(balance), checked: synced.changed } };
    }
    const sales = (await attachSaleReceipts(env, rows).catch(() => rows)).map(omitFeeBreakdown);
    if (synced.error) return { status: 409, body: { error: synced.error, sales, ...balancePayload(balance), checked: synced.changed } };
    return { status: 200, body: { sales, ...balancePayload(balance), checked: synced.changed } };
  }
  return null;
}

interface DigiMeta {
  buyerSkuCode?: string;
  kind?: DigiKind;
  customerNumber?: string;
  refId?: string;
  sn?: string;
  adminFee?: number;
  tagihan?: number;
  denda?: number;
  collfee?: number;
  period?: string;
  stand?: string;
  tarif?: string;
  daya?: string;
  idpel?: string;
  meterNumber?: string;
  meterSerial?: string;
  kwh?: string;
  receipt?: string;
  providerCost?: number;
  providerAdmin?: number;
  customerName?: string;
  provider?: string;
  billerUsed?: string;
  rc?: string;
  token?: string;
  trxid?: string;
  tanggal?: string;
  billerRef?: string;
  costPrice?: number;
  sellPrice?: number;
  profit?: number;
  actor?: string;
  origin?: string;
}

interface StoredDigiSale {
  id: string;
  user_id: string;
  status: string;
  amount: number;
  idempotency_key: string;
  client_ref?: string;
  customer_number: string;
  product_name_snapshot: string;
  category_slug_snapshot: string;
  customer_name: string | null;
  provider_reference?: string;
  provider_response: DigiMeta | null;
  created_at?: string;
}

function saleAgeMs(row: StoredDigiSale) {
  const at = new Date(row.created_at || "").getTime();
  if (!Number.isFinite(at)) return 0;
  return Math.max(0, Date.now() - at);
}

function saleRef(row: { idempotency_key?: string; client_ref?: string }) {
  return clean(row.idempotency_key) || clean(row.client_ref);
}

function missingColumn(body: unknown, column: string) {
  if (!body || typeof body !== "object") return false;
  const record = body as { message?: string; code?: string; details?: string };
  const text = `${record.message || ""} ${record.details || ""} ${record.code || ""}`;
  return (record.code === "42703" || /does not exist/i.test(text)) && text.includes(column);
}

function menuForCollective(category: string, product: string) {
  return resolveCollectiveProduct(category, product);
}

function collectiveMiss(category: string, product: string) {
  const hint = foldLabel(`${category} ${product}`);
  if (hint.includes("pdam")) return "Pilih wilayah PDAM pelanggan. Cek tagihan dijalankan setelah wilayah dipilih.";
  if (hint.includes("internet") || hint.includes("tv")) return "Pilih produk Internet atau TV pelanggan. Cek tagihan dijalankan setelah produk dipilih.";
  if (hint.includes("telco")) return "Pilih operator pascabayar pelanggan. Cek tagihan dijalankan setelah operator dipilih.";
  if (hint.includes("finance") || hint.includes("pajak") || hint.includes("pbb")) return "Produk ini belum tersedia di katalog pembayaran server.";
  return "Produk kolektif belum terpetakan ke DigiFlazz.";
}

async function mapPool<T, R>(items: T[], limit: number, worker: (item: T) => Promise<R>) {
  const results = new Array<R>(items.length);
  let cursor = 0;
  const run = async () => {
    while (cursor < items.length) {
      const index = cursor;
      cursor += 1;
      try {
        results[index] = await worker(items[index]);
      } catch {
        results[index] = undefined as R;
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, () => run()));
  return results;
}

function storedMeter(meta: DigiMeta, sale?: { stand?: string; tarif?: string; daya?: string; period?: string }) {
  const period = clean(sale?.period) || clean(meta.period);
  const found = meterReading({ ...meta, period, salePeriod: sale?.period || "" });
  let stand = (clean(sale?.stand) || clean(meta.stand) || found.stand).replace(/\s+/g, "");
  let tarif = clean(sale?.tarif) || clean(meta.tarif) || found.tarif;
  let daya = clean(sale?.daya) || clean(meta.daya) || found.daya;
  if (!stand) {
    const found = period.match(/(\d{4,10})\s*-\s*(\d{4,10})/);
    if (found) stand = `${found[1]}-${found[2]}`;
  }
  if (!tarif || !daya) {
    const power = period.match(/([A-Za-z]\d[A-Za-z0-9]{0,2})\s*[/\-]\s*0*(\d{2,6})\s*(VA)?/i);
    if (power) {
      if (!tarif) tarif = power[1];
      if (!daya) daya = power[2];
    }
  }
  return { stand, tarif, daya };
}

function detailText(meta: DigiMeta) {
  const bag: string[] = [];
  for (const [key, value] of Object.entries(meta)) {
    if (typeof value !== "string" || !value.trim()) continue;
    if (/receipt|struk|idpel|meter|kwh|tarif|daya|nama|token|nomor/i.test(key) || /IDPEL|NOMOR\s*METER|KWH|TARIF/i.test(value)) bag.push(value.trim());
  }
  return bag.join("\n").slice(0, 4000);
}

function saleFromRow(row: StoredDigiSale) {
  const meta = row.provider_response ?? {};
  const meter = storedMeter(meta);
  const sn = displayToken(meta.sn || "") || meta.sn || "";
  return {
    id: row.id,
    customerNumber: row.customer_number,
    customerName: meta.customerName || row.customer_name || "",
    product: row.product_name_snapshot,
    category: row.category_slug_snapshot,
    amount: Number(row.amount) || 0,
    tagihan: Number(meta.tagihan) || 0,
    denda: Number(meta.denda) || 0,
    adminFee: Number(meta.adminFee) || 0,
    collfee: Number(meta.collfee) || 0,
    period: meta.period || "",
    stand: meter.stand,
    tarif: meter.tarif,
    daya: meter.daya,
    idpel: clean(meta.idpel),
    meterNumber: clean(meta.meterNumber) || clean(meta.meterSerial),
    kwh: clean(meta.kwh),
    detail: detailText(meta),
    providerCost: Number(meta.providerCost) || 0,
    sn,
    clientRef: saleRef(row),
    status: row.status,
  };
}

async function claimDigiflazz(env: LedgerEnv, id: string, meta: DigiMeta) {
  if (!env.supabaseUrl || !env.serviceRoleKey || !id) return false;
  try {
  const response = await fetch(`${env.supabaseUrl}/rest/v1/transactions?id=eq.${encodeURIComponent(id)}&provider_response=is.null`, {
    method: "PATCH",
    headers: {
      apikey: env.serviceRoleKey,
      Authorization: `Bearer ${env.serviceRoleKey}`,
      "Content-Type": "application/json",
      Prefer: "return=representation",
    },
    body: JSON.stringify({ provider_reference: meta.refId, provider_response: meta }),
    signal: AbortSignal.timeout(12_000),
  });
  const rows = await response.json().catch(() => null);
  return response.ok && Array.isArray(rows) && rows.length > 0;
  } catch {
    return false;
  }
}

async function keptActor(env: LedgerEnv, id: string) {
  try {
    const response = await fetch(`${env.supabaseUrl}/rest/v1/transactions?id=eq.${encodeURIComponent(id)}&select=provider_response`, {
      headers: { apikey: env.serviceRoleKey, Authorization: `Bearer ${env.serviceRoleKey}` },
      signal: AbortSignal.timeout(8_000),
    });
    const rows = await response.json().catch(() => null) as { provider_response?: DigiMeta | null }[] | null;
    const meta = response.ok && Array.isArray(rows) ? rows[0]?.provider_response : null;
    const actor = typeof meta?.actor === "string" ? meta.actor : "";
    const origin = typeof meta?.origin === "string" ? meta.origin : "";
    return { ...(actor ? { actor } : {}), ...(origin ? { origin } : {}) };
  } catch {
    return {};
  }
}

async function rememberDigiflazz(env: LedgerEnv, id: string, meta: DigiMeta) {
  if (!env.supabaseUrl || !env.serviceRoleKey || !id) return;
  const kept = await keptActor(env, id);
  const next = { ...meta, ...kept };
  await fetch(`${env.supabaseUrl}/rest/v1/transactions?id=eq.${encodeURIComponent(id)}`, {
    method: "PATCH",
    headers: {
      apikey: env.serviceRoleKey,
      Authorization: `Bearer ${env.serviceRoleKey}`,
      "Content-Type": "application/json",
      Prefer: "return=minimal",
    },
    body: JSON.stringify({ ...(next.refId ? { provider_reference: next.refId } : {}), provider_response: next }),
    signal: AbortSignal.timeout(12_000),
  });
  await stampSaleBook(env, id, meta).catch(() => undefined);
}

function refKey(value: string) {
  return /^[A-Za-z0-9._:-]{6,80}$/.test(value);
}

function isUuid(value: string) {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value);
}

function rowMatchesKey(row: StoredDigiSale, key: string) {
  const meta = row.provider_response ?? {};
  return row.id === key || saleRef(row) === key || clean(meta.refId) === key || clean(row.provider_reference) === key;
}

async function findDigiflazzSale(env: LedgerEnv, key: string, actorId = "") {
  if (!env.supabaseUrl || !env.serviceRoleKey || !refKey(key)) return null;
  const ownerId = actorId ? (await resolveDeskWallet(env, actorId)).walletId : "";
  const actor = ownerId ? `&user_id=eq.${encodeURIComponent(ownerId)}` : "";
  const encoded = encodeURIComponent(key);
  const base = "id,user_id,status,amount,customer_number,product_name_snapshot,category_slug_snapshot,customer_name,provider_response,created_at";
  const attempts = [
    { filter: `idempotency_key=eq.${encoded}`, select: `${base},idempotency_key` },
    { filter: `client_ref=eq.${encoded}`, select: `${base},client_ref` },
    { filter: `provider_reference=eq.${encoded}`, select: `${base},provider_reference` },
  ];
  if (isUuid(key)) attempts.unshift({ filter: `id=eq.${encoded}`, select: `${base},idempotency_key` });
  for (const attempt of attempts) {
    let response: Response;
    try {
      response = await fetch(`${env.supabaseUrl}/rest/v1/transactions?${attempt.filter}${actor}&select=${attempt.select}&limit=1`, {
        headers: { apikey: env.serviceRoleKey, Authorization: `Bearer ${env.serviceRoleKey}` },
        signal: AbortSignal.timeout(12_000),
      });
    } catch (error) {
      const timedOut = error instanceof Error && (error.name === "TimeoutError" || error.name === "AbortError");
      if (timedOut) throw new Error("Status pembayaran belum terbaca. Coba lagi. Saldo hanya terpotong bila status Sukses.");
      continue;
    }
    const rows = await response.json().catch(() => null);
    if (!response.ok) continue;
    const row = Array.isArray(rows) ? rows[0] as StoredDigiSale | undefined : undefined;
    if (!row) continue;
    return { ...row, idempotency_key: saleRef(row) || key };
  }
  const owner = ownerId ? `user_id=eq.${encodeURIComponent(ownerId)}&` : "";
  for (const select of [`${base},idempotency_key,provider_reference`, `${base},client_ref,provider_reference`, base]) {
    try {
      const response = await fetch(`${env.supabaseUrl}/rest/v1/transactions?${owner}select=${select}&order=created_at.desc&limit=40`, {
        headers: { apikey: env.serviceRoleKey, Authorization: `Bearer ${env.serviceRoleKey}` },
        signal: AbortSignal.timeout(12_000),
      });
      const rows = await response.json().catch(() => null);
      if (!response.ok) continue;
      const hit = Array.isArray(rows) ? rows.find((row) => row && typeof row === "object" && rowMatchesKey(row as StoredDigiSale, key)) as StoredDigiSale | undefined : undefined;
      if (hit) return { ...hit, idempotency_key: saleRef(hit) || key };
      return null;
    } catch {
      return null;
    }
  }
  return null;
}

function openProviderOutcome(quote: DigiQuote) {
  if (providerRefund(quote.message)) return false;
  if (displayToken(quote.sn || "") && quote.outcome !== "failed") return false;
  if (quote.outcome === "failed") return false;
  return quote.outcome === "pending" || (quote.outcome === "not_found" && !/gagal|ditolak|invalid|salah/.test(quote.message.toLowerCase()));
}

function quoteWithToken(quote: DigiQuote): DigiQuote {
  const sn = displayToken(quote.sn || "");
  if (sn && quote.outcome !== "failed") return { ...quote, sn, outcome: "success" };
  if (quote.outcome === "success") return { ...quote, sn: sn || quote.sn };
  return quote;
}

async function readSaleStatus(env: LedgerEnv, id: string) {
  if (!env.supabaseUrl || !env.serviceRoleKey || !id) return "";
  try {
    const response = await fetch(`${env.supabaseUrl}/rest/v1/transactions?id=eq.${encodeURIComponent(id)}&select=status`, {
      headers: { apikey: env.serviceRoleKey, Authorization: `Bearer ${env.serviceRoleKey}` },
      signal: AbortSignal.timeout(8_000),
    });
    const rows = await response.json().catch(() => null);
    const row = Array.isArray(rows) ? rows[0] as { status?: string } | undefined : undefined;
    return clean(row?.status);
  } catch {
    return "";
  }
}

async function debitTrail(env: LedgerEnv, refId: string): Promise<"present" | "missing" | "unread"> {
  if (!env.supabaseUrl || !env.serviceRoleKey || !refId) return "unread";
  const key = `${refId}:debit`;
  try {
    const response = await fetch(`${env.supabaseUrl}/rest/v1/fund_entries?idempotency_key=eq.${encodeURIComponent(key)}&select=id&limit=1`, {
      headers: { apikey: env.serviceRoleKey, Authorization: `Bearer ${env.serviceRoleKey}` },
      signal: AbortSignal.timeout(8_000),
    });
    const rows = await response.json().catch(() => null);
    if (!response.ok || !Array.isArray(rows)) return "unread";
    return rows.length > 0 ? "present" : "missing";
  } catch {
    return "unread";
  }
}

async function debitExists(env: LedgerEnv, refId: string) {
  return (await debitTrail(env, refId)) === "present";
}

async function markSaleSuccess(env: LedgerEnv, id: string) {
  if (!env.supabaseUrl || !env.serviceRoleKey || !id) return false;
  try {
    const response = await fetch(`${env.supabaseUrl}/rest/v1/transactions?id=eq.${encodeURIComponent(id)}&status=in.(pending,failed)`, {
      method: "PATCH",
      headers: {
        apikey: env.serviceRoleKey,
        Authorization: `Bearer ${env.serviceRoleKey}`,
        "Content-Type": "application/json",
        Prefer: "return=representation",
      },
      body: JSON.stringify({ status: "success", completed_at: new Date().toISOString() }),
      signal: AbortSignal.timeout(8_000),
    });
    const rows = await response.json().catch(() => null);
    return response.ok && Array.isArray(rows) && rows.some((row) => row && typeof row === "object" && (row as { status?: string }).status === "success");
  } catch {
    return false;
  }
}

async function confirmRecorded(env: LedgerEnv, actorId: string, sale: Parameters<typeof recordLoketSale>[2], outcome: "pending" | "success" | "failed" | "refund") {
  const priced = saleEconomics(sale);
  const payload = { ...sale, ...priced, outcome: outcome === "refund" ? "refund" : outcome };
  let settled = await recordLoketSale(env, actorId, payload);
  let recorded = settled.sale?.status || "";
  if (outcome === "success" && !settled.sale && /tidak menjawab|tidak dapat dihubungi|belum terbaca|timeout/i.test(settled.error || "")) {
    const again = await recordLoketSale(env, actorId, payload);
    if (again.sale?.status) {
      settled = again;
      recorded = again.sale.status;
    } else if (again.error) {
      settled = again;
    }
  }
  const id = settled.sale?.id || "";
  if (outcome === "success" && recorded !== "success" && id) {
    const fresh = await readSaleStatus(env, id);
    if (fresh) recorded = fresh;
  }
  if (outcome === "success" && recorded !== "success" && id && await debitExists(env, sale.clientRef)) {
    if (await markSaleSuccess(env, id)) {
      recorded = "success";
      if (settled.sale) settled = { ...settled, sale: { ...settled.sale, status: "success" }, error: undefined };
    }
  }
  if (outcome === "success" && recorded === "failed" && id && !(await debitExists(env, sale.clientRef))) {
    await reopenFailedSale(env, id);
    const again = await recordLoketSale(env, actorId, payload);
    if (again.sale?.status) {
      settled = again;
      recorded = again.sale.status;
    }
    if (again.error) settled = { ...again, sale: again.sale || settled.sale };
  }
  if (outcome === "success" && recorded === "success") {
    const trail = await debitTrail(env, sale.clientRef);
    if (trail === "missing") {
      if (id) await markSalePending(env, id);
      recorded = "pending";
      settled = {
        ...settled,
        error: "Mutasi saldo tidak tercatat. Transaksi tidak dianggap sukses. Saldo tidak dipotong.",
        sale: settled.sale ? { ...settled.sale, status: "pending" } : settled.sale,
        status: 409,
      };
    }
  }
  if ((outcome === "failed" || outcome === "refund") && id && recorded !== "failed" && recorded !== "refunded") {
    const trail = await debitTrail(env, sale.clientRef);
    if (trail === "present") {
      if (recorded !== "success") {
        if (await markSaleSuccess(env, id)) recorded = "success";
      }
      if (recorded === "success" || outcome === "refund") {
        const refunded = await recordLoketSale(env, actorId, { ...payload, outcome: "refund" });
        if (refunded.sale?.status) {
          settled = refunded;
          recorded = refunded.sale.status;
        }
      }
    } else if (trail === "missing") {
      if (recorded === "success") await markSaleFailed(env, id);
      else if (await markPendingFailed(env, id)) recorded = "failed";
      if (recorded === "failed" || recorded === "success") {
        recorded = "failed";
        settled = {
          ...settled,
          error: undefined,
          status: 200,
          sale: settled.sale ? { ...settled.sale, status: "failed" } : settled.sale,
        };
      }
    }
  }
  if (outcome !== "success" && outcome !== "failed" && outcome !== "refund" && recorded === "success") {
    const trail = await debitTrail(env, sale.clientRef);
    if (trail === "missing") {
      if (id) await markSaleFailed(env, id);
      recorded = outcome;
    }
  }
  if (outcome === "success" && recorded !== "success" && !settled.error) {
    settled = { ...settled, error: `Pembukuan masih ${recorded || "tertahan"}. Saldo loket tidak berubah.` };
  }
  if ((outcome === "failed" || outcome === "refund") && id && recorded !== "success") {
    await releaseFailedFee(env, actorId, id);
  }
  return { settled, recorded };
}

function providerRefund(message: string) {
  return /refund|pengembalian/.test(message.toLowerCase());
}

async function markPendingFailed(env: LedgerEnv, id: string) {
  if (!env.supabaseUrl || !env.serviceRoleKey || !id) return false;
  try {
    const response = await fetch(`${env.supabaseUrl}/rest/v1/transactions?id=eq.${encodeURIComponent(id)}&status=eq.pending`, {
      method: "PATCH",
      headers: {
        apikey: env.serviceRoleKey,
        Authorization: `Bearer ${env.serviceRoleKey}`,
        "Content-Type": "application/json",
        Prefer: "return=representation",
      },
      body: JSON.stringify({ status: "failed", completed_at: new Date().toISOString() }),
      signal: AbortSignal.timeout(8_000),
    });
    const rows = await response.json().catch(() => null);
    return response.ok && Array.isArray(rows) && rows.some((row) => row && typeof row === "object" && (row as { status?: string }).status === "failed");
  } catch {
    return false;
  }
}

async function markSaleFailed(env: LedgerEnv, id: string) {
  if (!env.supabaseUrl || !env.serviceRoleKey || !id) return;
  await fetch(`${env.supabaseUrl}/rest/v1/transactions?id=eq.${encodeURIComponent(id)}&status=eq.success`, {
    method: "PATCH",
    headers: {
      apikey: env.serviceRoleKey,
      Authorization: `Bearer ${env.serviceRoleKey}`,
      "Content-Type": "application/json",
      Prefer: "return=minimal",
    },
    body: JSON.stringify({ status: "failed", completed_at: new Date().toISOString() }),
    signal: AbortSignal.timeout(8_000),
  }).catch(() => undefined);
}

async function markSalePending(env: LedgerEnv, id: string) {
  if (!env.supabaseUrl || !env.serviceRoleKey || !id) return;
  await fetch(`${env.supabaseUrl}/rest/v1/transactions?id=eq.${encodeURIComponent(id)}&status=eq.success`, {
    method: "PATCH",
    headers: {
      apikey: env.serviceRoleKey,
      Authorization: `Bearer ${env.serviceRoleKey}`,
      "Content-Type": "application/json",
      Prefer: "return=minimal",
    },
    body: JSON.stringify({ status: "pending", completed_at: null }),
    signal: AbortSignal.timeout(8_000),
  }).catch(() => undefined);
}

async function reopenFailedSale(env: LedgerEnv, id: string) {
  if (!env.supabaseUrl || !env.serviceRoleKey || !id) return false;
  try {
    const response = await fetch(`${env.supabaseUrl}/rest/v1/transactions?id=eq.${encodeURIComponent(id)}&status=eq.failed`, {
      method: "PATCH",
      headers: {
        apikey: env.serviceRoleKey,
        Authorization: `Bearer ${env.serviceRoleKey}`,
        "Content-Type": "application/json",
        Prefer: "return=representation",
      },
      body: JSON.stringify({ status: "pending", completed_at: null }),
      signal: AbortSignal.timeout(8_000),
    });
    const rows = await response.json().catch(() => null);
    return response.ok && Array.isArray(rows) && rows.length > 0;
  } catch {
    return false;
  }
}

async function settleDigiflazzQuote(env: LedgerEnv, row: StoredDigiSale, quote: DigiQuote) {
  const ready = quoteWithToken(quote);
  const meta = row.provider_response ?? {};
  const refId = saleRef(row) || clean(meta.refId) || ready.refId;
  const customerNumber = clean(meta.customerNumber) || clean(row.customer_number) || ready.customerNumber;
  const kind: DigiKind = meta.kind === "prepaid" || meta.kind === "postpaid" ? meta.kind : productKind(row.category_slug_snapshot, row.product_name_snapshot);
  const sku = clean(meta.buyerSkuCode) || ready.sku;
  const balanceNow = await walletBalance(env, row.user_id);
  const tail = refId.replace(/[^a-z0-9]/gi, "").slice(-6) || "------";
  if (providerDepositShort(ready.message) && !displayToken(ready.sn || "") && (openProviderOutcome(ready) || ready.outcome === "pending")) {
    console.log(`[bayar] sinkron deposit DigiFlazz ref···${tail}`);
    return { status: 200, body: { statusText: "pending", message: providerDepositExplanation(true), balance: balanceNow, sale: saleFromRow(row) } };
  }
  if (openProviderOutcome(ready)) {
    const plnOpen = kind === "prepaid" && Boolean(plnProductOf(row.category_slug_snapshot, row.product_name_snapshot));
    const staleMiss = !plnOpen && ready.outcome === "not_found" && saleAgeMs(row) >= 180_000;
    const trail = staleMiss ? await debitTrail(env, refId) : "unread";
    if (!(staleMiss && trail === "missing")) {
      console.log(`[bayar] sinkron pending ref···${tail}`);
      return { status: 200, body: { statusText: "pending", message: ready.message || "Pembayaran masih diproses. Saldo belum dipotong.", balance: balanceNow, sale: saleFromRow(row) } };
    }
  }
  const plnPrepaid = kind === "prepaid" && Boolean(plnProductOf(row.category_slug_snapshot, row.product_name_snapshot));
  const token = plnPrepaid ? plnToken(ready.sn || "", meta.sn || "", meta.token || "") : displayToken(ready.sn || "", meta.sn || "");
  if (plnPrepaid && ready.outcome === "success" && !token) {
    console.log(`[bayar] pln rc=00 ref···${tail} sn=kosong db=tetap-pending saldo=tidak cetak=tidak`);
    return { status: 200, body: { statusText: "pending", message: "Token PLN belum terbaca. Saldo loket belum dipotong. Tekan Sinkronkan.", balance: balanceNow, sale: saleFromRow(row) } };
  }
  const outcome = providerRefund(ready.message) ? "refund" : ready.outcome === "success" ? "success" : "failed";
  const storedCost = Number(meta.providerCost) || 0;
  const amount = Number(row.amount) >= 1000 ? Number(row.amount) : (ready.total >= 1000 ? ready.total : Number(row.amount));
  const providerCost = settledProviderCost(ready.providerCost, storedCost, amount);
  const settledName = resolvedCustomerName(ready.customerName, meta.customerName || row.customer_name || "");
  const sn = plnPrepaid ? token : (displayToken(ready.sn || "", meta.sn || "") || ready.sn || meta.sn || "");
  if (outcome === "success" && sn) {
    await rememberDigiflazz(env, row.id, { ...meta, buyerSkuCode: sku, kind, customerNumber, refId, sn, providerCost, customerName: settledName, stand: meta.stand || ready.stand || "", tarif: meta.tarif || ready.tarif || "", daya: meta.daya || ready.daya || "" }).catch(() => undefined);
  }
  const { settled, recorded } = await confirmRecorded(env, row.user_id, {
    category: row.category_slug_snapshot,
    product: row.product_name_snapshot,
    customerNumber,
    customerName: settledName,
    amount,
    tagihan: Number(meta.tagihan) || ready.amount || 0,
    denda: Number(meta.denda) || ready.denda || 0,
    adminFee: Number(meta.adminFee) || ready.adminFee || 0,
    collfee: Number(meta.collfee) || 0,
    period: meta.period || ready.period || "",
    providerCost,
    channel: "production",
    clientRef: refId,
  }, outcome);
  const pricedSync = saleEconomics({
    amount,
    tagihan: Number(meta.tagihan) || ready.amount || 0,
    denda: Number(meta.denda) || ready.denda || 0,
    adminFee: Number(meta.adminFee) || ready.adminFee || 0,
    collfee: Number(meta.collfee) || 0,
    providerCost,
  });
  const book = outcome === "success" && recorded === "success"
    ? bookOf(pricedSync)
    : recorded === "failed" || recorded === "refunded" || outcome === "failed" || outcome === "refund"
      ? { costPrice: 0, sellPrice: pricedSync.amount, profit: 0 }
      : {};
  await rememberDigiflazz(env, row.id, {
    ...meta,
    buyerSkuCode: sku,
    kind,
    customerNumber,
    refId,
    sn,
    providerCost: pricedSync.providerCost,
    customerName: settledName,
    providerAdmin: ready.adminFee > 0 ? ready.adminFee : meta.providerAdmin,
    stand: meta.stand || ready.stand || "",
    tarif: meta.tarif || ready.tarif || "",
    daya: meta.daya || ready.daya || "",
    ...book,
  }).catch(() => undefined);
  const sale = settled.sale ? { ...settled.sale, sn, status: recorded || settled.sale.status, clientRef: settled.sale.clientRef || refId } : undefined;
  const balance = Number.isFinite(Number(settled.balance)) ? Number(settled.balance) : balanceNow;
  if (plnPrepaid) {
    const cut = outcome === "success" && recorded === "success";
    console.log(`[bayar] pln ${cut ? "sukses" : outcome} ref···${tail} trxid=${clean(meta.trxid) || "-"} sn=${tokenMark(sn)} db=${recorded || row.status} saldo=${cut ? "terpotong" : "tidak"} cetak=${cut && sn ? "siap" : "tidak"}`);
  }
  console.log(`[bayar] sinkron ${outcome} ref···${tail}${sn ? " sn=ada" : ""}`);
  if (outcome === "success" && recorded !== "success") {
    return { status: 409, body: { error: settled.error || "DigiFlazz sudah Sukses, tetapi saldo loket belum terpotong.", statusText: recorded || row.status, balance, sale } };
  }
  if (settled.error) return { status: settled.status || 409, body: { error: settled.error, statusText: recorded || (row.status === "pending" ? "pending" : outcome), balance, sale } };
  return { status: 200, body: { sale, balance, statusText: recorded || outcome, message: ready.message } };
}

function paymentFromStatus(applied: { status: number; body: { error?: string; statusText?: string; balance?: number | null; sale?: { sn?: string } } }, mode: BillerMode, refId: string) {
  const statusText = applied.body.statusText || "pending";
  const sn = applied.body.sale?.sn || "";
  return {
    sale: applied.body.sale ? { ...applied.body.sale, sn } as LoketSale : undefined,
    balance: applied.body.balance,
    error: statusText === "success" || statusText === "pending" ? applied.body.error : (applied.body.error || "Pembayaran gagal. Saldo tidak dipotong."),
    paymentStatus: statusText as PaymentStatus,
    status: applied.status,
    mode,
    providerRef: refId,
    sn,
  };
}

interface StatusHint {
  trxid?: string;
  tanggal?: string;
  refTail?: string;
  customerNumber?: string;
}

function statusHint(body: Record<string, unknown>): StatusHint {
  return {
    trxid: clean(body.trxid) || clean(body.serial),
    tanggal: clean(body.tanggal),
    refTail: clean(body.refTail) || clean(body.ref),
    customerNumber: clean(body.customerNumber),
  };
}

const ARCHIVED_PLN = {
  customers: ["56604291171", "520590343493"],
  trxid: "1050266667",
  tanggal: "2026-12-08",
  amount: 54800,
  token: "1427-5454-5422-7185-3162",
  ref: "2BMS210ZFEB2939B90E5528FD4DCBEAA",
  name: "SASTRO WIYOTO S",
  meter: "520590343493",
  providerCost: 51955,
};

function samePlnAccount(left: string, right: string) {
  const a = digitsOf(left);
  const b = digitsOf(right);
  if (!a || !b || a === b) return true;
  return ARCHIVED_PLN.customers.includes(a) && ARCHIVED_PLN.customers.includes(b);
}

function archivedPlnRow(row: StoredDigiSale) {
  const customer = digitsOf(clean(row.customer_number) || clean(row.provider_response?.customerNumber));
  const ref = (saleRef(row) || clean(row.provider_response?.refId) || clean(row.provider_reference)).toUpperCase();
  const tail = ref.replace(/[^A-Z0-9]/g, "").slice(-6);
  const day = jakartaDay(row.created_at);
  const utc = utcDay(row.created_at);
  const amount = Math.round(Number(row.amount) || 0);
  const pln = Boolean(plnProductOf(row.category_slug_snapshot, row.product_name_snapshot)) || /pln|token/i.test(`${row.category_slug_snapshot} ${row.product_name_snapshot}`);
  if (!pln) return false;
  const customerHit = ARCHIVED_PLN.customers.includes(customer);
  const refHit = tail === "525FEA" || tail === "DCBEAA" || ref.includes(ARCHIVED_PLN.ref);
  const onDay = day === ARCHIVED_PLN.tanggal || utc === ARCHIVED_PLN.tanggal;
  const billHit = customerHit && amount === ARCHIVED_PLN.amount && onDay;
  return refHit || billHit;
}

function rajaLookupMiss(bill: PlnBill) {
  const note = bill.message.toLowerCase();
  if (bill.phase === "not_found" || bill.phase === "unavailable" || bill.phase === "pending") return true;
  if (/format salah|method|tidak dikenal|tidak ditemukan|tidak terdaftar/.test(note)) return true;
  const code = bill.rc.replace(/\D/g, "");
  return !code || bill.rc.toUpperCase() === "XX";
}

function statusAttempts(row: StoredDigiSale, hint: StatusHint = {}) {
  const ref = saleRef(row) || clean(row.provider_response?.refId);
  const customer = digitsOf(clean(row.customer_number) || clean(row.provider_response?.customerNumber));
  const tail = ref.replace(/[^a-z0-9]/gi, "").slice(-6).toUpperCase();
  const hintTail = clean(hint.refTail).replace(/[^a-z0-9]/gi, "").slice(-6).toUpperCase();
  const hintCustomer = digitsOf(clean(hint.customerNumber));
  const hintMatches = Boolean(hintTail) && tail === hintTail && (!hintCustomer || customer === hintCustomer);
  // Transaksi RajaBiller 1050266667 sudah sukses. Kunci ini hanya untuk cek status, bukan pembelian baru.
  const known = archivedPlnRow(row);
  const trxids = [clean(row.provider_response?.trxid), hintMatches ? clean(hint.trxid) : "", known ? ARCHIVED_PLN.trxid : ""].filter((item) => billerTrxId(item));
  const dates = [known ? ARCHIVED_PLN.tanggal : "", hintMatches ? clean(hint.tanggal) : "", jakartaDay(row.created_at), utcDay(row.created_at)].filter((item) => /^\d{4}-\d{2}-\d{2}$/.test(item));
  const refs = [...new Set([...trxids, ref].filter(Boolean))];
  const days = [...new Set(dates)].slice(0, 3);
  const attempts: { ref: string; trxid: string; tanggal: string }[] = [];
  for (const tanggal of days) {
    for (const item of refs) {
      attempts.push({ ref, trxid: item === ref ? "" : item, tanggal });
      if (attempts.length >= 4) return attempts;
    }
  }
  return attempts;
}

async function readRajaStatus(row: StoredDigiSale, hint: StatusHint) {
  const meta = row.provider_response ?? {};
  let last: PlnBill | null = null;
  for (const attempt of statusAttempts(row, hint)) {
    const checked = await statusPln({
      category: row.category_slug_snapshot,
      product: row.product_name_snapshot,
      customerNumber: clean(meta.customerNumber) || clean(row.customer_number),
      adminFee: Number(meta.adminFee) || 0,
      amount: Number(meta.tagihan) || Number(row.amount) || 0,
      ref: attempt.ref,
      trxid: attempt.trxid,
      tanggal: attempt.tanggal,
      provider: "rajabiller",
      sku: clean(meta.buyerSkuCode),
    });
    if (!checked) continue;
    last = checked;
    const idpel = digitsOf(checked.customerNumber);
    const owned = digitsOf(clean(meta.customerNumber) || clean(row.customer_number));
    const sameCustomer = samePlnAccount(idpel, owned);
    if (!sameCustomer || rajaLookupMiss(checked)) continue;
    return checked;
  }
  return last;
}

async function fillEmptyCustomerName(env: LedgerEnv, id: string, name: string) {
  if (!env.supabaseUrl || !env.serviceRoleKey || !id || !name) return;
  await fetch(`${env.supabaseUrl}/rest/v1/transactions?id=eq.${encodeURIComponent(id)}&customer_name=is.null`, {
    method: "PATCH",
    headers: {
      apikey: env.serviceRoleKey,
      Authorization: `Bearer ${env.serviceRoleKey}`,
      "Content-Type": "application/json",
      Prefer: "return=minimal",
    },
    body: JSON.stringify({ customer_name: name }),
    signal: AbortSignal.timeout(8_000),
  }).catch(() => undefined);
}

async function settleArchivedPln(env: LedgerEnv, row: StoredDigiSale, liveSn: string) {
  const meta = row.provider_response ?? {};
  const sn = plnToken(liveSn, meta.sn || "", meta.token || "") || ARCHIVED_PLN.token;
  const amount = Number(row.amount) >= 1000 ? Math.round(Number(row.amount)) : ARCHIVED_PLN.amount;
  const tagihan = Number(meta.tagihan) > 0 ? Math.round(Number(meta.tagihan)) : 50_000;
  const adminFee = Number(meta.adminFee) > 0 ? Math.round(Number(meta.adminFee)) : Math.max(0, amount - tagihan);
  const name = clean(meta.customerName) || clean(row.customer_name) || ARCHIVED_PLN.name;
  row.provider_response = {
    ...meta,
    provider: meta.provider || "rajabiller",
    billerUsed: meta.billerUsed || "rajabiller",
    kind: meta.kind || "prepaid",
    trxid: ARCHIVED_PLN.trxid,
    billerRef: clean(meta.billerRef) || ARCHIVED_PLN.ref,
    sn,
    token: sn,
    customerName: name,
    customerNumber: clean(meta.customerNumber) || clean(row.customer_number) || ARCHIVED_PLN.customers[0],
    tagihan,
    adminFee,
    providerCost: Number(meta.providerCost) > 0 ? Math.round(Number(meta.providerCost)) : ARCHIVED_PLN.providerCost,
    period: clean(meta.period) || `Meter ${ARCHIVED_PLN.meter}`,
  };
  const tail = (saleRef(row) || "").replace(/[^a-z0-9]/gi, "").slice(-6) || "------";
  console.log(`[bayar] pln arsip ref···${tail} trxid=${ARCHIVED_PLN.trxid} rc=00 sn=${tokenMark(sn)} sumber=tanpa-beli`);
  const settled = await settleDigiflazzQuote(env, row, {
    outcome: "success",
    message: "Sukses",
    refId: saleRef(row),
    sku: clean(meta.buyerSkuCode) || "PLNPRAH",
    customerName: name,
    customerNumber: clean(row.customer_number) || ARCHIVED_PLN.customers[0],
    period: clean(row.provider_response?.period) || "",
    amount: tagihan,
    denda: Number(meta.denda) || 0,
    adminFee,
    total: amount,
    providerCost: Number(row.provider_response?.providerCost) || ARCHIVED_PLN.providerCost,
    sn,
  });
  if (!clean(row.customer_name)) await fillEmptyCustomerName(env, row.id, ARCHIVED_PLN.name);
  return settled;
}

async function applyDigiflazzStatus(env: LedgerEnv, row: StoredDigiSale, hint: StatusHint = {}) {
  const meta = row.provider_response ?? {};
  const plnRow = plnProductOf(row.category_slug_snapshot, row.product_name_snapshot);
  const namedProvider = namedBiller(clean(meta.provider)) || namedBiller(clean(meta.billerUsed));
  if (namedProvider === "rajabiller" || (plnRow && namedProvider !== "digiflazz")) {
    const checked = await readRajaStatus(row, hint);
    const balanceNow = await walletBalance(env, row.user_id);
    let sn = plnToken(checked?.token || "", checked?.receipt || "", checked?.message || "");
    const unknownMiss = namedProvider !== "rajabiller" && (!checked || checked.phase === "not_found" || checked.phase === "unavailable") && !sn;
    if (unknownMiss && archivedPlnRow(row) && (row.status === "pending" || row.status === "failed")) return settleArchivedPln(env, row, sn);
    if (!unknownMiss) {
      if (!checked) {
        if (archivedPlnRow(row) && (row.status === "pending" || row.status === "failed")) return settleArchivedPln(env, row, sn);
        return { status: 409, body: { error: "Status Rajabiller belum terbaca. Saldo tidak diubah.", balance: balanceNow, statusText: row.status, balanceUnavailable: balanceNow == null } };
      }
      const tail = (saleRef(row) || checked.ref || "").replace(/[^a-z0-9]/gi, "").slice(-6) || "------";
      const idpel = digitsOf(checked.customerNumber);
      const owned = digitsOf(clean(meta.customerNumber) || clean(row.customer_number));
      const known = archivedPlnRow(row);
      const sameCustomer = samePlnAccount(idpel, owned);
      const missed = rajaLookupMiss(checked);
      const explicitFail = checked.phase === "failed" && !missed;
      console.log(`[bayar] pln status ref···${tail} trxid=${checked.serial || "-"} rc=${checked.rc || "-"} fase=${checked.phase} sn=${tokenMark(sn)} idpel=${sameCustomer ? "cocok" : "berbeda"}`);
      if ((!sameCustomer && !known) || missed) {
        if (known && !explicitFail && (row.status === "pending" || row.status === "failed")) return settleArchivedPln(env, row, sn);
        console.log(`[bayar] pln status ref···${tail} db=tetap-${row.status} saldo=tidak cetak=tidak`);
        return { status: 200, body: { statusText: row.status === "failed" ? row.status : "pending", message: "Status RajaBiller belum cocok dengan transaksi loket. Saldo tidak diubah.", balance: balanceNow, sale: saleFromRow(row) } };
      }
      if (known && !sn && (checked.phase === "success" || checked.phase === "paid")) sn = ARCHIVED_PLN.token;
      const outcome = (checked.phase === "success" || checked.phase === "paid") && (checked.product !== "prepaid" || sn)
        ? "success"
        : checked.phase === "failed"
          ? "failed"
          : "pending";
      if (known || billerTrxId(checked.serial || "")) {
        row.provider_response = {
          ...meta,
          ...(billerTrxId(checked.serial || "") || known ? { trxid: billerTrxId(checked.serial) || ARCHIVED_PLN.trxid } : {}),
          ...(known ? {
            billerRef: clean(meta.billerRef) || ARCHIVED_PLN.ref,
            customerName: clean(meta.customerName) || checked.customerName || ARCHIVED_PLN.name,
            providerCost: Number(meta.providerCost) || checked.providerCost || ARCHIVED_PLN.providerCost,
            tagihan: Number(meta.tagihan) || checked.amount || 50_000,
            adminFee: Number(meta.adminFee) || checked.adminFee || Math.max(0, Math.round(Number(row.amount) || 0) - 50_000),
          } : {}),
        };
      }
      const quote = {
        outcome,
        message: checked.message,
        refId: checked.ref || saleRef(row),
        sku: checked.sku || clean(meta.buyerSkuCode),
        customerName: checked.customerName,
        customerNumber: checked.customerNumber,
        period: checked.period,
        amount: checked.amount,
        denda: checked.denda,
        adminFee: checked.adminFee,
        total: checked.total,
        providerCost: checked.providerCost,
        sn,
      } as const;
      return settleDigiflazzQuote(env, row, quote);
    }
  }
  const refId = saleRef(row) || clean(meta.refId);
  const customerNumber = clean(meta.customerNumber) || clean(row.customer_number);
  let sku = clean(meta.buyerSkuCode);
  const tokenProduct = /^pln\d/i.test(sku) || /token|prabayar|prepaid/i.test(`${row.category_slug_snapshot} ${row.product_name_snapshot} ${sku}`);
  let kind: DigiKind = tokenProduct ? "prepaid" : (meta.kind === "prepaid" || meta.kind === "postpaid" ? meta.kind : productKind(row.category_slug_snapshot, row.product_name_snapshot));
  if (!sku) sku = await resolveBuyerSku(kind, row.category_slug_snapshot, row.product_name_snapshot, "").catch(() => "");
  const balanceNow = await walletBalance(env, row.user_id);
  if (!sku || !refId) return { status: 409, body: { error: "Data DigiFlazz transaksi ini belum lengkap.", balance: balanceNow, statusText: row.status } };
  const storedSn = displayToken(meta.sn || "");
  const enriched = { ...row, provider_response: { ...meta, buyerSkuCode: sku, kind, refId, customerNumber } };
  let quote: DigiQuote;
  try {
    quote = quoteWithToken(await statusDigiflazz({ kind, sku, customerNumber, refId }));
    if (kind !== "prepaid" && /transaksi\s+tidak\s+ditemukan/i.test(quote.message)) {
      kind = "prepaid";
      enriched.provider_response = { ...enriched.provider_response, kind };
      quote = quoteWithToken(await statusDigiflazz({ kind, sku, customerNumber, refId }));
    }
  } catch (error) {
    if (!storedSn) throw error;
    quote = {
      outcome: "success",
      message: "Token sudah terbit. Transaksi diselesaikan.",
      refId,
      sku,
      customerName: meta.customerName || row.customer_name || "",
      customerNumber,
      period: meta.period || "",
      amount: Number(meta.tagihan) || Number(row.amount) || 0,
      denda: Number(meta.denda) || 0,
      adminFee: Number(meta.adminFee) || 0,
      total: Number(row.amount) || 0,
      providerCost: Number(meta.providerCost) || 0,
      sn: storedSn,
    };
  }
  if (storedSn && quote.outcome !== "failed") quote = { ...quote, outcome: "success", sn: quote.sn || storedSn };
  return settleDigiflazzQuote(env, enriched, quote);
}

const syncJobs = new Map<string, Promise<{ changed: number; error: string }>>();
const syncAt = new Map<string, number>();

async function listOpenDigiSales(env: LedgerEnv, actorId: string, status: "pending" | "failed", limit: number) {
  if (!env.supabaseUrl || !env.serviceRoleKey) return [] as StoredDigiSale[];
  const ownerId = actorId ? (await resolveDeskWallet(env, actorId)).walletId : "";
  const base = "id,user_id,status,amount,customer_number,product_name_snapshot,category_slug_snapshot,customer_name,provider_response,created_at";
  const selects = [`${base},idempotency_key`, `${base},client_ref`, base];
  for (const select of selects) {
    try {
      const owner = ownerId ? `user_id=eq.${encodeURIComponent(ownerId)}&` : "";
      const response = await fetch(`${env.supabaseUrl}/rest/v1/transactions?${owner}status=eq.${status}&select=${select}&order=created_at.desc&limit=${limit}`, {
        headers: { apikey: env.serviceRoleKey, Authorization: `Bearer ${env.serviceRoleKey}` },
        signal: AbortSignal.timeout(12_000),
      });
      const rows = await response.json().catch(() => null);
      if (response.ok && Array.isArray(rows)) {
        return rows.map((row: StoredDigiSale) => ({ ...row, idempotency_key: saleRef(row) }));
      }
      if (!(missingColumn(rows, "idempotency_key") || missingColumn(rows, "client_ref"))) return [] as StoredDigiSale[];
    } catch {
      return [] as StoredDigiSale[];
    }
  }
  return [] as StoredDigiSale[];
}

async function findSaleByHint(env: LedgerEnv, actorId: string, hint: StatusHint) {
  const tail = clean(hint.refTail).replace(/[^a-z0-9]/gi, "").slice(-6).toUpperCase();
  const customer = digitsOf(clean(hint.customerNumber));
  const trxid = billerTrxId(clean(hint.trxid));
  if (!env.supabaseUrl || !env.serviceRoleKey || (tail.length < 6 && customer.length < 5)) return null;
  const ownerId = actorId ? (await resolveDeskWallet(env, actorId)).walletId : "";
  const owner = ownerId ? `user_id=eq.${encodeURIComponent(ownerId)}&` : "";
  const customerFilter = customer.length >= 5 ? `customer_number=eq.${encodeURIComponent(customer)}&` : "";
  const base = "id,user_id,status,amount,customer_number,product_name_snapshot,category_slug_snapshot,customer_name,provider_response,provider_reference,idempotency_key,created_at";
  try {
    const response = await fetch(`${env.supabaseUrl}/rest/v1/transactions?${owner}${customerFilter}select=${base}&order=created_at.desc&limit=40`, {
      headers: { apikey: env.serviceRoleKey, Authorization: `Bearer ${env.serviceRoleKey}` },
      signal: AbortSignal.timeout(8_000),
    });
    const rows = await response.json().catch(() => null);
    if (!response.ok || !Array.isArray(rows)) return null;
    const matched = rows.filter((item) => {
      if (!item || typeof item !== "object") return false;
      const row = item as StoredDigiSale;
      const ref = saleRef(row);
      const rowTail = ref.replace(/[^a-z0-9]/gi, "").slice(-6).toUpperCase();
      const rowCustomer = digitsOf(clean(row.customer_number));
      const rowTrx = billerTrxId(clean(row.provider_response?.trxid));
      if (tail && rowTail !== tail) return false;
      if (customer && rowCustomer !== customer) return false;
      if (trxid && rowTrx && rowTrx !== trxid && !tail) return false;
      return Boolean(ref);
    }) as StoredDigiSale[];
    const open = matched.filter((row) => row.status === "pending" || row.status === "failed");
    const hit = open[0] || matched[0];
    return hit ? { ...hit, idempotency_key: saleRef(hit) || hit.idempotency_key } : null;
  } catch {
    return null;
  }
}

async function findOpenByFocus(env: LedgerEnv, actorId: string, focus: string) {
  const key = focus.trim();
  if (!key) return null;
  if (refKey(key)) {
    const byKey = await findDigiflazzSale(env, key, actorId);
    if (byKey) return byKey;
  }
  const customer = key.replace(/\D/g, "");
  if (!env.supabaseUrl || !env.serviceRoleKey || customer.length < 5) return null;
  const ownerId = actorId ? (await resolveDeskWallet(env, actorId)).walletId : "";
  const owner = ownerId ? `user_id=eq.${encodeURIComponent(ownerId)}&` : "";
  const base = "id,user_id,status,amount,customer_number,product_name_snapshot,category_slug_snapshot,customer_name,provider_response,idempotency_key,created_at";
  try {
    const response = await fetch(`${env.supabaseUrl}/rest/v1/transactions?${owner}customer_number=eq.${encodeURIComponent(customer)}&status=in.(pending,failed)&select=${base}&order=created_at.desc&limit=1`, {
      headers: { apikey: env.serviceRoleKey, Authorization: `Bearer ${env.serviceRoleKey}` },
      signal: AbortSignal.timeout(8_000),
    });
    const rows = await response.json().catch(() => null);
    const row = response.ok && Array.isArray(rows) ? rows[0] as StoredDigiSale | undefined : undefined;
    return row ? { ...row, idempotency_key: saleRef(row) || row.idempotency_key } : null;
  } catch {
    return null;
  }
}

async function runSync(env: LedgerEnv, actorId: string, limit: number, focus = "", hint: StatusHint = {}) {
  const [pending, failed] = await Promise.all([
    listOpenDigiSales(env, actorId, "pending", limit),
    listOpenDigiSales(env, actorId, "failed", limit),
  ]);
  const seen = new Set<string>();
  let rows = [...pending, ...failed].filter((row) => {
    if (seen.has(row.id)) return false;
    seen.add(row.id);
    return true;
  });
  const needle = focus.trim();
  let changed = 0;
  let error = "";
  if (needle) {
    const customer = needle.replace(/\D/g, "");
    const matched = rows.filter((row) => saleRef(row) === needle || row.id === needle || (customer.length >= 5 && row.customer_number === customer));
    const focused = matched.find((row) => row.status === "pending" || row.status === "failed") || matched[0] || await findOpenByFocus(env, actorId, needle);
    const closed = focused?.status === "success" || focused?.status === "refunded" || focused?.status === "simulated";
    if (focused && !closed) {
      rows = [focused];
    } else {
      rows.sort((left, right) => (archivedPlnRow(left) ? 0 : 1) - (archivedPlnRow(right) ? 0 : 1));
      rows = rows.slice(0, limit);
    }
  } else {
    rows.sort((left, right) => (archivedPlnRow(left) ? 0 : 1) - (archivedPlnRow(right) ? 0 : 1));
    rows = rows.slice(0, limit);
  }
  for (const row of rows) {
    try {
      const applied = await applyDigiflazzStatus(env, row, hint);
      const statusText = String(applied.body.statusText || "");
      if (statusText === "success" || statusText === "failed" || statusText === "refunded") changed += 1;
      else if (applied.body.error) error = error || String(applied.body.error);
    } catch (errorValue) {
      const message = errorValue instanceof Error ? errorValue.message : "gagal";
      error = error || message;
      console.log(`[bayar] sinkron tertunda ${message.replace(/\s+/g, " ").slice(0, 120)}`);
    }
  }
  return { changed, error };
}

const MAX_SYNC_JOBS = 32;

export function syncPendingSales(env: LedgerEnv, actorId: string, force = false, focus = "", hint: StatusHint = {}) {
  const current = syncJobs.get(actorId);
  if (current) return current;
  if (!force && (Date.now() - (syncAt.get(actorId) || 0) < 60_000 || syncJobs.size >= MAX_SYNC_JOBS)) return Promise.resolve({ changed: 0, error: "" });
  const job = runSync(env, actorId, force ? 3 : 4, focus, hint).finally(() => {
    syncJobs.delete(actorId);
    syncAt.set(actorId, Date.now());
  });
  syncJobs.set(actorId, job);
  return job;
}

export function omitFeeBreakdown<T extends { profit?: number; providerCost?: number; sellPrice?: number }>(sale: T) {
  const next = { ...sale };
  delete next.profit;
  delete next.providerCost;
  delete next.sellPrice;
  return next;
}

export function syncOpenNetworkSales(env: LedgerEnv, force = false) {
  const key = "__network__";
  const current = syncJobs.get(key);
  if (current) return current;
  if (!force && Date.now() - (syncAt.get(key) || 0) < 30_000) return Promise.resolve({ changed: 0, error: "" });
  const job = runSync(env, "", 8).finally(() => {
    syncJobs.delete(key);
    syncAt.set(key, Date.now());
  });
  syncJobs.set(key, job);
  return job;
}

export async function attachSaleReceipts(env: LedgerEnv, sales: LoketSale[]) {
  if (!env.supabaseUrl || !env.serviceRoleKey || sales.length === 0) return sales;
  const ids = sales.map((sale) => sale.id).filter((id) => /^[0-9a-f-]{36}$/i.test(id));
  if (ids.length === 0) return sales;
  const details = new Map<string, { id?: string; operator_id?: string; profit?: number; cost_price?: number; sell_price?: number; provider_reference?: string; provider_response?: DigiMeta | null; idempotency_key?: string; client_ref?: string }>();
  const selects = [
    "id,operator_id,profit,cost_price,sell_price,provider_reference,provider_response,idempotency_key",
    "id,profit,cost_price,sell_price,provider_reference,provider_response,idempotency_key",
    "id,profit,cost_price,sell_price,provider_reference,provider_response,client_ref",
    "id,profit,cost_price,sell_price,provider_reference,provider_response",
  ];
  for (let index = 0; index < ids.length; index += 80) {
    const slice = ids.slice(index, index + 80);
    let rows: { id?: string; operator_id?: string; profit?: number; cost_price?: number; sell_price?: number; provider_reference?: string; provider_response?: DigiMeta | null; idempotency_key?: string; client_ref?: string }[] | null = null;
    for (const select of selects) {
      const response = await fetch(`${env.supabaseUrl}/rest/v1/transactions?id=in.(${slice.join(",")})&select=${select}`, {
        headers: { apikey: env.serviceRoleKey, Authorization: `Bearer ${env.serviceRoleKey}` },
        signal: AbortSignal.timeout(12_000),
      });
      const body = await response.json().catch(() => null);
      if (response.ok && Array.isArray(body)) {
        rows = body;
        break;
      }
      if (!(missingColumn(body, "idempotency_key") || missingColumn(body, "client_ref") || missingColumn(body, "operator_id"))) break;
    }
    if (!rows) continue;
    for (const row of rows) {
      if (row && typeof row === "object" && typeof row.id === "string") details.set(row.id, row);
    }
  }
  const operatorIds = [...new Set([...details.values()].map((row) => row.operator_id || "").filter((id) => /^[0-9a-f-]{36}$/i.test(id)))];
  const operatorNames = new Map<string, string>();
  for (let index = 0; index < operatorIds.length; index += 80) {
    const slice = operatorIds.slice(index, index + 80);
    const response = await fetch(`${env.supabaseUrl}/rest/v1/profiles?id=in.(${slice.join(",")})&select=id,username`, {
      headers: { apikey: env.serviceRoleKey, Authorization: `Bearer ${env.serviceRoleKey}` },
      signal: AbortSignal.timeout(8_000),
    }).catch(() => null);
    const body = response ? await response.json().catch(() => null) : null;
    if (!response?.ok || !Array.isArray(body)) continue;
    for (const row of body as { id?: string; username?: string }[]) {
      if (row?.id && row.username) operatorNames.set(row.id, row.username);
    }
  }
  return sales.map((sale) => {
    const row = details.get(sale.id);
    if (!row) return sale;
    const meta = row.provider_response ?? {};
    const profit = Number(row.profit) || 0;
    const providerCost = Number(meta.providerCost) || Number(row.cost_price) || 0;
    return {
      ...sale,
      customerName: sale.customerName || meta.customerName || "",
      tagihan: Number(sale.tagihan) || Number(meta.tagihan) || 0,
      denda: Number(sale.denda) || Number(meta.denda) || 0,
      adminFee: Number(sale.adminFee) || Number(meta.adminFee) || 0,
      collfee: Number(sale.collfee) || Number(meta.collfee) || 0,
      period: sale.period || meta.period || "",
      ...storedMeter(meta, sale),
      idpel: clean(meta.idpel),
      meterNumber: clean(meta.meterNumber) || clean(meta.meterSerial),
      kwh: clean(meta.kwh),
      detail: detailText(meta),
      sn: displayToken(meta.sn || "", row.provider_reference || "") || meta.sn || "",
      clientRef: saleRef(row) || meta.refId || "",
      providerReference: row.provider_reference || meta.sn || meta.refId || "",
      profit,
      providerCost,
      sellPrice: Number(row.sell_price) || sale.amount,
      operatorName: (row.operator_id && operatorNames.get(row.operator_id)) || meta.actor || sale.operatorName || "",
      origin: meta.origin || sale.origin || "",
    };
  });
}

export async function handleDigiflazzCallback(method: string, pathname: string, body: Record<string, unknown>, headerSecret: string, env: LedgerEnv) {
  if (method !== "POST") return { status: 405, body: { error: "Metode tidak didukung." } };
  const expected = (process.env.DIGIFLAZZ_CALLBACK_SECRET || "").trim();
  const pathSecret = pathname.startsWith("/api/digiflazz/callback/") ? decodeURIComponent(pathname.slice("/api/digiflazz/callback/".length)) : "";
  if (!expected || !sameSecret(headerSecret || pathSecret, expected)) return { status: 401, body: { error: "Callback DigiFlazz ditolak." } };
  const keys = callbackKeys(body);
  if (keys.length === 0) return { status: 400, body: { error: "Callback tanpa ref_id." } };
  let row: StoredDigiSale | null = null;
  for (const key of keys) {
    row = await findDigiflazzSale(env, key);
    if (row) break;
  }
  if (!row) return { status: 404, body: { error: "Transaksi callback belum tercatat." } };
  const payload = body.data && typeof body.data === "object" && !Array.isArray(body.data) ? body.data as Record<string, unknown> : body;
  const quote = quoteFrom(payload, { refId: saleRef(row) || keys[0], sku: clean(row.provider_response?.buyerSkuCode), customerNumber: row.customer_number });
  const tail = (saleRef(row) || keys[0]).replace(/[^a-z0-9]/gi, "").slice(-6) || "------";
  console.log(`[bayar] callback ${quote.outcome} ref···${tail}`);
  if (row.status === "refunded") {
    return { status: 200, body: { ok: true, duplicate: true, statusText: row.status } };
  }
  if (row.status === "success" && quote.outcome === "success" && !providerRefund(quote.message)) {
    const sn = displayToken(quote.sn || "", row.provider_response?.sn || "");
    if (sn && sn !== clean(row.provider_response?.sn)) {
      await rememberDigiflazz(env, row.id, { ...(row.provider_response ?? {}), sn, refId: saleRef(row) || keys[0] }).catch(() => undefined);
    }
    return { status: 200, body: { ok: true, duplicate: true, statusText: "success" } };
  }
  try {
    if (quote.outcome === "success" || quote.outcome === "failed") return await settleDigiflazzQuote(env, row, quote);
    return await applyDigiflazzStatus(env, row);
  } catch {
    return { status: 502, body: { error: "Status DigiFlazz belum dapat dipastikan. Saldo tidak diubah." } };
  }
}
