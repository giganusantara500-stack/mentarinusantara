import { billIsPaid, digiflazzRateLimited, digiflazzReady, inquireDigiflazz, newRefId, paidBillMessage, payDigiflazz, productKind, resolveBuyerSku } from "../digiflazz";
import { applyPlnFees, plnFeeRules } from "./fees";
import { nominalFor, rajabillerCall, rajabillerReady, rajabillerStatus } from "./rajabiller";
import { extractKwh, splitPrepaidIdentity, plnProductOf, type PlnBill, type PlnProduct, type PlnProviderName } from "./schema";

export interface PlnRequest {
  category: string;
  product: string;
  customerNumber: string;
  adminFee: number;
  amount?: number;
  ref?: string;
  trxid?: string;
  tanggal?: string;
  sku?: string;
  provider?: string;
}

const inquiryCache = new Map<string, { at: number; bill: PlnBill }>();
const refOwners = new Map<string, { at: number; provider: PlnProviderName }>();
const payJobs = new Map<string, Promise<PlnBill>>();
let inquiryActive = 0;
const inquiryWaiters: Array<() => void> = [];

function intEnv(name: string, fallback: number, min: number, max: number) {
  const value = Number(process.env[name] || fallback);
  if (!Number.isFinite(value)) return fallback;
  return Math.min(max, Math.max(min, Math.round(value)));
}

function priority(): PlnProviderName[] {
  return ["rajabiller", "digiflazz"];
}

function cacheKey(input: PlnRequest, product: PlnProduct) {
  return `${product}|${input.customerNumber}|${nominalFor(product, input.product, input.amount)}|${input.adminFee}`;
}

function remember(key: string, bill: PlnBill) {
  if (bill.ref && (bill.phase === "found" || bill.phase === "paid")) refOwners.set(bill.ref, { at: Date.now(), provider: bill.billerUsed });
  if (bill.phase !== "found" && bill.phase !== "paid" && bill.phase !== "not_found") return;
  inquiryCache.set(key, { at: Date.now(), bill });
  if (refOwners.size > 8000) {
    const stale = [...refOwners.entries()].sort((a, b) => a[1].at - b[1].at).slice(0, 1000);
    for (const [ref] of stale) refOwners.delete(ref);
  }
  if (inquiryCache.size <= 5000) return;
  const oldest = [...inquiryCache.entries()].sort((a, b) => a[1].at - b[1].at)[0];
  if (oldest) inquiryCache.delete(oldest[0]);
}

function cached(key: string) {
  const hit = inquiryCache.get(key);
  const ttl = intEnv("PLN_INQUIRY_CACHE_MS", 20_000, 0, 60_000);
  if (!hit || ttl === 0 || Date.now() - hit.at > ttl) {
    if (hit) inquiryCache.delete(key);
    return null;
  }
  return hit.bill;
}

async function takeInquiry() {
  const limit = intEnv("PLN_INQUIRY_CONCURRENCY", 4, 1, 200);
  const queueCap = intEnv("PLN_INQUIRY_QUEUE", 80, 0, 2000);
  if (inquiryActive < limit) {
    inquiryActive += 1;
    return true;
  }
  if (inquiryWaiters.length >= queueCap) return false;
  return new Promise<boolean>((resolve) => {
    const timer = setTimeout(() => {
      const index = inquiryWaiters.indexOf(grant);
      if (index >= 0) inquiryWaiters.splice(index, 1);
      resolve(false);
    }, intEnv("PLN_INQUIRY_WAIT_MS", 3_000, 1000, 8_000));
    const grant = () => {
      clearTimeout(timer);
      inquiryActive += 1;
      resolve(true);
    };
    inquiryWaiters.push(grant);
  });
}

function freeInquiry() {
  inquiryActive = Math.max(0, inquiryActive - 1);
  const next = inquiryWaiters.shift();
  if (next) next();
}

function prepaidFacts(product: PlnProduct, quote: { customerNumber?: string; stand?: string; sn?: string; message?: string; period?: string }, typed: string) {
  if (product !== "prepaid") return { customerNumber: quote.customerNumber || typed, meterNumber: quote.stand || "" };
  const identity = splitPrepaidIdentity({
    idpel: quote.customerNumber,
    meter: quote.stand,
    typed,
    text: `${quote.sn || ""}\n${quote.message || ""}\n${quote.period || ""}`,
  });
  return { customerNumber: identity.idpel || quote.customerNumber || typed, meterNumber: identity.meter };
}

function unavailable(product: PlnProduct, customerNumber: string, message: string, provider: PlnProviderName): PlnBill {
  return {
    provider,
    billerUsed: provider,
    product,
    phase: "unavailable",
    customerNumber,
    meterNumber: "",
    customerName: "",
    tariff: "",
    power: "",
    period: "",
    token: "",
    kwh: "",
    amount: 0,
    denda: 0,
    adminFee: 0,
    providerAdmin: 0,
    providerFee: 0,
    total: 0,
    providerCost: 0,
    ref: "",
    serial: "",
    receipt: "",
    rc: "",
    message,
    sku: "",
  };
}

function providerReady(name: PlnProviderName) {
  return name === "rajabiller" ? rajabillerReady() : digiflazzReady();
}

async function askDigiflazz(input: PlnRequest, product: PlnProduct, ref: string): Promise<PlnBill> {
  if (!digiflazzReady()) return unavailable(product, input.customerNumber, "DigiFlazz belum dikonfigurasi.", "digiflazz");
  const kind = product === "prepaid" ? "prepaid" : "postpaid";
  const sku = await resolveBuyerSku(kind, input.category, input.product, input.sku || "");
  const quote = await inquireDigiflazz({ kind, sku, customerNumber: input.customerNumber, refId: ref, category: input.category, product: input.product });
  const paid = paidBillMessage(quote.message) || (billIsPaid(quote.message) ? quote.message : "");
  const pokok = quote.amount >= 1000 ? quote.amount : nominalFor(product, input.product, input.amount);
  const retryable = quote.outcome === "failed" && (digiflazzRateLimited(quote.message || "") || /coba lagi|tidak dapat dibaca|timeout|belum menjawab|nominal tidak diubah/i.test(quote.message || ""));
  const phase = paid
    ? "paid"
    : quote.outcome === "not_found"
      ? "not_found"
      : quote.outcome === "success" && (pokok >= 1000 || quote.customerName.trim().length > 1)
        ? "found"
        : quote.outcome === "failed" && !retryable
          ? "failed"
          : "unavailable";
  const money = applyPlnFees(product, {
    sellAdmin: input.adminFee,
    pokok,
    denda: quote.denda,
    providerAdmin: quote.adminFee,
    providerFee: 0,
    harga: quote.providerCost,
  });
  return {
    provider: "digiflazz",
    billerUsed: "digiflazz",
    product,
    phase,
    ...prepaidFacts(product, quote, input.customerNumber),
    customerName: quote.customerName,
    tariff: quote.tarif || "",
    power: quote.daya || "",
    period: quote.period,
    token: quote.sn,
    kwh: extractKwh(quote.sn, quote.message, quote.period),
    ...money,
    ref: quote.refId || ref,
    serial: quote.sn,
    receipt: "",
    rc: "",
    message: paid || quote.message || "Tagihan ditemukan.",
    sku: quote.sku || sku,
  };
}

async function askRajabiller(input: PlnRequest, product: PlnProduct, ref: string) {
  if (!rajabillerReady()) return unavailable(product, input.customerNumber, "Rajabiller belum dikonfigurasi.", "rajabiller");
  return rajabillerCall({
    action: "cek",
    product,
    customerNumber: input.customerNumber,
    ref,
    nominal: nominalFor(product, input.product, input.amount),
    sellAdmin: input.adminFee,
    paying: false,
  });
}

function canFallback(bill: PlnBill) {
  if (digiflazzRateLimited(bill.message) || /membatasi cek transaksi|nominal tidak diubah/i.test(bill.message)) return false;
  return bill.phase === "unavailable" || bill.phase === "pending";
}

function rejectedPrepaid(product: PlnProduct, input: PlnRequest): PlnBill | null {
  if (product !== "prepaid") return null;
  if (nominalFor(product, input.product, input.amount) > 0) return null;
  return unavailable(product, input.customerNumber, "Nominal token PLN tidak ada di daftar. Saldo tidak berubah.", "rajabiller");
}

export async function inquirePln(input: PlnRequest): Promise<PlnBill> {
  const product = plnProductOf(input.category, input.product);
  if (!product) return unavailable("postpaid", input.customerNumber, "Produk ini bukan PLN.", "digiflazz");
  const rejected = rejectedPrepaid(product, input);
  if (rejected) return rejected;
  const key = cacheKey(input, product);
  const hit = cached(key);
  if (hit) return { ...hit, message: hit.message || "Tagihan dari cache singkat." };
  const order = priority().filter(providerReady);
  const first = order[0] || "digiflazz";
  if (order.length === 0) return unavailable(product, input.customerNumber, "Biller PLN belum dikonfigurasi di server.", first);
  const slot = await takeInquiry();
  if (!slot) return unavailable(product, input.customerNumber, "Antrean cek PLN sedang penuh. ID ini belum dicek dan saldo tidak berubah.", first);
  try {
    const again = cached(key);
    if (again) return again;
    let last = unavailable(product, input.customerNumber, "Tidak ada biller PLN yang menjawab.", first);
    for (const name of order) {
      const ref = input.ref || newRefId();
      try {
        const bill = name === "rajabiller" ? await askRajabiller(input, product, ref) : await askDigiflazz(input, product, ref);
        last = bill;
        if (!canFallback(bill)) {
          remember(key, bill);
          return bill;
        }
        console.log(`[pln] fallback ${name} ${product} ${bill.phase}`);
      } catch (error) {
        const message = error instanceof Error ? error.message : "gangguan";
        console.log(`[pln] ${name} inquiry putus ${message.replace(/\s+/g, " ").slice(0, 140)}`);
        last = unavailable(product, input.customerNumber, /timeout|aborted/i.test(message) ? `${name} belum menjawab tepat waktu. Nominal tidak diubah.` : `${name} tidak dapat dihubungi. Saldo tidak berubah.`, name);
      }
    }
    return last;
  } finally {
    freeInquiry();
  }
}

async function payWith(name: PlnProviderName, input: PlnRequest, product: PlnProduct, ref: string): Promise<PlnBill> {
  if (name === "rajabiller") {
    if (!rajabillerReady()) return unavailable(product, input.customerNumber, "Rajabiller belum dikonfigurasi.", "rajabiller");
    const action = product === "prepaid" ? "beli" : "bayar";
    return rajabillerCall({
      action,
      product,
      customerNumber: input.customerNumber,
      ref,
      nominal: nominalFor(product, input.product, input.amount),
      sellAdmin: input.adminFee,
      paying: true,
    });
  }
  if (!digiflazzReady()) return unavailable(product, input.customerNumber, "DigiFlazz belum dikonfigurasi.", "digiflazz");
  const kind = productKind(input.category, input.product);
  const sku = await resolveBuyerSku(kind, input.category, input.product, input.sku || "");
  const quote = await payDigiflazz({ kind, sku, customerNumber: input.customerNumber, refId: ref });
  const phase = quote.outcome === "success" ? "success" : quote.outcome === "pending" ? "pending" : "failed";
  const money = applyPlnFees(product, {
    sellAdmin: input.adminFee,
    pokok: quote.amount,
    denda: quote.denda,
    providerAdmin: quote.adminFee,
    providerFee: 0,
    harga: quote.providerCost,
  });
  return {
    provider: "digiflazz",
    billerUsed: "digiflazz",
    product,
    phase,
    ...prepaidFacts(product, quote, input.customerNumber),
    customerName: quote.customerName,
    tariff: quote.tarif || "",
    power: quote.daya || "",
    period: quote.period,
    token: quote.sn,
    kwh: extractKwh(quote.sn, quote.message, quote.period),
    ...money,
    ref: quote.refId || ref,
    serial: quote.sn,
    receipt: "",
    rc: "",
    message: quote.message,
    sku: quote.sku || sku,
  };
}

export function payPln(input: PlnRequest): Promise<PlnBill> {
  const product = plnProductOf(input.category, input.product) || "postpaid";
  const rejected = rejectedPrepaid(product, input);
  if (rejected) return Promise.resolve(rejected);
  const ref = (input.ref || "").trim();
  if (!ref) return Promise.resolve(unavailable(product, input.customerNumber, "Pembayaran PLN tidak memiliki kunci unik.", priority()[0] || "digiflazz"));
  const existing = payJobs.get(ref);
  if (existing) return existing;
  const job = (async () => {
    const owned = refOwners.get(ref);
    const remembered = owned && Date.now() - owned.at < 30 * 60_000 ? owned.provider : "";
    const requested = input.provider === "rajabiller" || input.provider === "digiflazz" ? input.provider : remembered || priority()[0];
    try {
      return await payWith(requested, input, product, ref);
    } catch (error) {
      const message = error instanceof Error ? error.message : "gangguan";
      const pending = /timeout|aborted|bukan JSON|kosong/i.test(message);
      return {
        ...unavailable(product, input.customerNumber, pending ? "Jawaban biller tertunda. Cek status sebelum mengulang. Saldo hanya terpotong bila status Sukses." : message, requested),
        phase: pending ? "pending" as const : "failed" as const,
        ref,
      };
    }
  })().finally(() => payJobs.delete(ref));
  payJobs.set(ref, job);
  return job;
}

export async function statusPln(input: PlnRequest): Promise<PlnBill | null> {
  if (input.provider !== "rajabiller") return null;
  const product = plnProductOf(input.category, input.product) || "postpaid";
  const ref = (input.trxid || input.ref || "").trim();
  const tanggal = /^\d{4}-\d{2}-\d{2}$/.test(input.tanggal || "")
    ? input.tanggal || ""
    : new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Jakarta", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());
  if (!ref || !rajabillerReady()) return null;
  try {
    return await rajabillerStatus({
      product,
      customerNumber: input.customerNumber,
      ref,
      tanggal,
      sellAdmin: input.adminFee,
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : "gangguan";
    return { ...unavailable(product, input.customerNumber, message, "rajabiller"), phase: "pending", ref };
  }
}

export function plnPublicConfig() {
  return {
    priority: priority(),
    fees: plnFeeRules(),
    inquiryCacheMs: intEnv("PLN_INQUIRY_CACHE_MS", 20_000, 0, 60_000),
    inquiryConcurrency: intEnv("PLN_INQUIRY_CONCURRENCY", 4, 1, 200),
    providers: { digiflazz: digiflazzReady(), rajabiller: rajabillerReady() },
  };
}
