import { meterReading } from "../../src/lib/meterReading";
import { applyPlnFees } from "./fees";
import { extractKwh, formatKwh, mapRajabillerPhase, prepaidNominal, rupiah, splitPrepaidIdentity, type PlnBill, type PlnProduct } from "./schema";

export interface RajabillerConfig {
  baseUrl: string;
  uid: string;
  pin: string;
  inquiryTimeoutMs: number;
  payTimeoutMs: number;
  codes: Record<PlnProduct, string>;
}

export function rajabillerConfig(): RajabillerConfig {
  const timeout = (name: string, fallback: number) => {
    const value = Number(process.env[name] || fallback);
    return Number.isFinite(value) && value >= 3000 && value <= 45000 ? value : fallback;
  };
  return {
    baseUrl: (process.env.RAJABILLER_BASE_URL || "").trim().replace(/\/$/, ""),
    uid: (process.env.RAJABILLER_UID || "").trim(),
    pin: (process.env.RAJABILLER_PIN || "").trim(),
    inquiryTimeoutMs: timeout("RAJABILLER_INQUIRY_TIMEOUT_MS", 8_000),
    payTimeoutMs: timeout("RAJABILLER_PAY_TIMEOUT_MS", 40_000),
    codes: {
      postpaid: (process.env.PLN_RAJABILLER_POSTPAID_CODE || "PLNPASCH").trim() || "PLNPASCH",
      prepaid: (process.env.PLN_RAJABILLER_PREPAID_CODE || "PLNPRAH").trim() || "PLNPRAH",
      nontaglis: (process.env.PLN_RAJABILLER_NONTAGLIS_CODE || "PLNNONH").trim() || "PLNNONH",
    },
  };
}

export function rajabillerReady() {
  const config = rajabillerConfig();
  return Boolean(config.baseUrl && config.uid && config.pin);
}

const balanceCache: { at: number; balance: number | null; error: string } = { at: 0, balance: null, error: "" };

export async function rajabillerBalance(fresh = false) {
  if (!rajabillerReady()) return { balance: null as number | null, error: "RajaBiller belum dikonfigurasi." };
  if (!fresh && balanceCache.at > 0 && Date.now() - balanceCache.at < 60_000) {
    return { balance: balanceCache.balance, error: balanceCache.error };
  }
  try {
    const response = await postRajabiller("balance", {}, 8_000);
    const raw = pick(response.json, ["saldo", "balance", "deposit"]);
    const rc = text(pick(response.json, ["rc"]));
    const statusText = text(pick(response.json, ["status", "message"]));
    const balance = rupiah(raw);
    if (raw == null || raw === "" || (rc && rc !== "00" && rc !== "0") || (balance <= 0 && /gagal|invalid|salah/i.test(statusText))) {
      balanceCache.at = Date.now();
      balanceCache.balance = null;
      balanceCache.error = statusText || "Saldo RajaBiller tidak terbaca.";
      return { balance: null, error: balanceCache.error };
    }
    balanceCache.at = Date.now();
    balanceCache.balance = balance;
    balanceCache.error = "";
    return { balance, error: "" };
  } catch {
    return { balance: balanceCache.balance, error: "Saldo RajaBiller tidak dapat dihubungi." };
  }
}

function recordsOf(payload: unknown) {
  const root = payload && typeof payload === "object" && !Array.isArray(payload) ? payload as Record<string, unknown> : {};
  const nested = [root.data, root.result, root.detail, root.detail_transaksi].filter((item) => item && typeof item === "object" && !Array.isArray(item)) as Record<string, unknown>[];
  const slips = [root, ...nested].flatMap((source) => {
    const slip = source.template_struk ?? source.struk;
    return slip && typeof slip === "object" && !Array.isArray(slip) ? [slip as Record<string, unknown>] : [];
  });
  const lines = [root, ...nested].flatMap((source) => ["detail", "tagihan", "detil", "detail_transaksi"].flatMap((key) => {
    const list = source[key];
    return Array.isArray(list) ? list.filter((item) => item && typeof item === "object" && !Array.isArray(item)) as Record<string, unknown>[] : [];
  }));
  return [root, ...nested, ...slips, ...lines];
}

function pick(payload: unknown, keys: string[]) {
  for (const source of recordsOf(payload)) {
    for (const key of keys) {
      const found = Object.keys(source).find((name) => name.toLowerCase() === key.toLowerCase());
      if (found == null || source[found] == null || source[found] === "") continue;
      return source[found];
    }
  }
  return undefined;
}

function text(value: unknown) {
  if (typeof value === "string" || typeof value === "number") return String(value).trim();
  if (Array.isArray(value)) return value.map((item) => text(item)).filter(Boolean).join("\n");
  return "";
}

function blobText(value: unknown): string {
  if (typeof value === "string" || typeof value === "number") return String(value).trim();
  if (Array.isArray(value)) return value.map((item) => blobText(item)).filter(Boolean).join("\n");
  if (!value || typeof value !== "object") return "";
  return Object.entries(value as Record<string, unknown>)
    .filter(([key]) => !/^(uid|pin|password|saldo_akhir|harga|nominal|adm|admin|total_bayar)$/i.test(key))
    .map(([, item]) => blobText(item))
    .filter(Boolean)
    .join("\n");
}

function tokenIn(blob: string) {
  const grouped = blob.match(/\d{4}(?:[-\s/]\d{4}){3,5}/);
  const plain = blob.match(/(?<!\d)\d{16,24}(?!\d)/);
  const digits = (grouped?.[0] || plain?.[0] || "").replace(/\D/g, "");
  if (digits.length < 16 || digits.length > 24) return "";
  return digits.replace(/(\d{4})(?=\d)/g, "$1-").replace(/-$/, "");
}

const TOKEN_KEYS = ["token", "token_pln", "tokenpln", "kode_token", "notoken", "no_token", "nomor_token", "token_number", "stroom", "stroom_token", "voucher", "sn"];

function tokenFields(payload: unknown) {
  const found: string[] = [];
  for (const source of recordsOf(payload)) {
    for (const key of TOKEN_KEYS) {
      const name = Object.keys(source).find((item) => item.toLowerCase() === key);
      if (!name || source[name] == null || source[name] === "") continue;
      const value = text(source[name]);
      if (!value || value === "-" || value.toLowerCase() === "null") continue;
      found.push(value);
    }
  }
  return found;
}

function plnTokenText(...parts: string[]) {
  for (const part of parts) {
    const found = tokenIn(part);
    if (found) return found;
  }
  return "";
}

function emptyBill(product: PlnProduct, customerNumber: string, phase: PlnBill["phase"], message: string, rc = ""): PlnBill {
  return {
    provider: "rajabiller",
    billerUsed: "rajabiller",
    product,
    phase,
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
    rc,
    message,
    sku: rajabillerConfig().codes[product],
  };
}

export function billFromRajabiller(payload: unknown, product: PlnProduct, customerNumber: string, sellAdmin: number, httpStatus: number, paying: boolean): PlnBill {
  const rc = text(pick(payload, ["rc", "response_code", "responsecode"]));
  const statusText = text(pick(payload, ["status", "keterangan", "message", "ket"]));
  const phase = mapRajabillerPhase(rc, statusText, httpStatus, paying);
  const pokok = rupiah(pick(payload, ["nominal", "nominal_pokok", "tagihan", "rptoken", "rp_token"]));
  const denda = rupiah(pick(payload, ["denda"]));
  const providerAdmin = rupiah(pick(payload, ["admin", "adm"]));
  const providerFee = rupiah(pick(payload, ["komisi", "fee", "profit"]));
  const harga = rupiah(pick(payload, ["harga"]));
  const money = applyPlnFees(product, { sellAdmin, pokok, denda, providerAdmin, providerFee, harga });
  const tariff = text(pick(payload, ["tarif", "tariff", "tarif_daya", "tarifDaya"]));
  const power = text(pick(payload, ["daya", "power"]));
  const receipt = blobText(pick(payload, ["template_struk", "struk", "receipt"]));
  const receiptTariff = /TARIF\s*\/?\s*DAYA\s*[:：]\s*([^\r\n]+)/i.exec(receipt)?.[1]?.trim() || "";
  const awal = text(pick(payload, ["meter_awal", "meterawal", "stand_awal", "standawal", "stan_awal"]));
  const akhir = text(pick(payload, ["meter_akhir", "meterakhir", "stand_akhir", "standakhir", "stan_akhir"]));
  const standJoined = awal && akhir ? `${awal}-${akhir}`.replace(/\s+/g, "") : "";
  const standField = standJoined || text(pick(payload, ["stand", "st_meter", "standmeter", "stand_meter"]));
  const receiptStand = /STAND\s*METER\s*[:：]\s*([0-9][0-9\s-]*[0-9])/i.exec(receipt)?.[1]?.replace(/\s+/g, "") || "";
  const tokenParts = tokenFields(payload);
  const meter = meterReading(payload);
  const nomorMeter = text(pick(payload, ["nomor_meter", "no_meter", "nometer", "msn", "no_msn", "meterid", "meter_id", "idmeter", "meter_number"]))
    || /NOMOR\s*METER\s*[:：]\s*(\d{6,16})/i.exec(receipt)?.[1]
    || "";
  const rawIdpel = text(pick(payload, ["idpel", "id_pel", "idpelanggan", "customer_number"]));
  const identity = product === "prepaid"
    ? splitPrepaidIdentity({ idpel: rawIdpel, meter: nomorMeter || meter.stand, typed: customerNumber, text: `${receipt}\n${statusText}` })
    : { idpel: rawIdpel || customerNumber, meter: nomorMeter || standField || meter.stand || receiptStand };
  const rawKwh = text(pick(payload, ["kwh", "jumlah_kwh", "jmlkwh", "jml_kwh", "jumlahkwh", "total_kwh", "totalkwh", "kwh_total", "kwhjual", "kwh_jual", "beli_kwh", "kwhbeli", "rp_kwh", "power_purchase", "purchased_kwh", "purchasedkwh"]));
  const kwhText = formatKwh(rawKwh) || extractKwh(rawKwh, receipt, statusText, ...tokenParts);
  return {
    ...emptyBill(product, identity.idpel || customerNumber, phase, statusText || "Rajabiller tidak mengirim keterangan.", rc),
    meterNumber: identity.meter || (product === "prepaid" ? "" : (nomorMeter || standField || meter.stand || receiptStand)),
    customerName: text(pick(payload, ["nama", "name"])),
    tariff: tariff || meter.tarif || receiptTariff,
    power: power || meter.daya,
    period: text(pick(payload, ["blth", "periode", "period"])) || [tariff, power].filter(Boolean).join(" "),
    token: plnTokenText(...tokenParts, receipt, statusText),
    kwh: kwhText,
    ...money,
    ref: text(pick(payload, ["ref1", "ref", "refid", "trxid"])) || "",
    serial: text(pick(payload, ["trxid", "refid", "ref"])),
    receipt,
    sku: text(pick(payload, ["produk"])) || rajabillerConfig().codes[product],
  };
}

async function postRajabiller(method: string, body: Record<string, string>, timeoutMs: number) {
  const config = rajabillerConfig();
  if (!rajabillerReady()) throw new Error("Rajabiller belum dikonfigurasi.");
  const response = await fetch(config.baseUrl, {
    method: "POST",
    headers: { "Content-Type": "application/json", Accept: "application/json" },
    body: JSON.stringify({ method, uid: config.uid, pin: config.pin, ...body }),
    signal: AbortSignal.timeout(timeoutMs),
  });
  const raw = await response.text();
  let json: unknown = {};
  if (raw.trim()) {
    try {
      json = JSON.parse(raw) as unknown;
    } catch {
      throw new Error(`Rajabiller membalas bukan JSON (HTTP ${response.status}).`);
    }
  }
  return { httpStatus: response.status, json };
}

export async function rajabillerStatus(input: {
  product: PlnProduct;
  customerNumber: string;
  ref: string;
  tanggal: string;
  sellAdmin: number;
}) {
  const ref = input.ref.trim().slice(0, 100);
  const tanggal = /^\d{4}-\d{2}-\d{2}$/.test(input.tanggal) ? input.tanggal : "";
  if (!ref || !tanggal) throw new Error("Status RajaBiller butuh ref dan tanggal.");
  const timeout = Math.min(rajabillerConfig().payTimeoutMs, 20_000);
  const response = await postRajabiller("status", { ref, tanggal }, timeout);
  const bill = billFromRajabiller(response.json, input.product, input.customerNumber, input.sellAdmin, response.httpStatus, true);
  bill.sku = rajabillerConfig().codes[input.product];
  if (!bill.ref) bill.ref = ref;
  const tail = ref.replace(/[^a-z0-9]/gi, "").slice(-6) || "------";
  console.log(`[h2h] rajabiller status ${bill.sku} id···${bill.customerNumber.slice(-4)} ref···${tail} tanggal=${tanggal} trxid=${bill.serial || "-"} rc=${bill.rc || "-"} ${bill.phase} token=${bill.token ? "ada" : "kosong"}`);
  return bill;
}

export async function rajabillerCall(input: {
  action: "cek" | "bayar" | "beli" | "cek_status";
  product: PlnProduct;
  customerNumber: string;
  ref: string;
  nominal?: number;
  sellAdmin: number;
  paying: boolean;
}) {
  return rajabillerSkuCall({ ...input, produk: rajabillerConfig().codes[input.product] });
}

export async function rajabillerSkuCall(input: {
  action: "cek" | "bayar" | "beli" | "cek_status";
  produk: string;
  product: PlnProduct;
  customerNumber: string;
  ref: string;
  nominal?: number;
  tahun?: string;
  sellAdmin: number;
  paying: boolean;
}) {
  const nominal = input.nominal && input.nominal > 0 ? String(input.nominal) : "";
  const body: Record<string, string> = {
    produk: input.produk,
    idpel: input.customerNumber,
    ref1: input.ref.slice(0, 100),
  };
  if (nominal) body.nominal = nominal;
  if (input.tahun && /^\d{4}$/.test(input.tahun)) body.tahun = input.tahun;
  const timeout = input.paying ? rajabillerConfig().payTimeoutMs : rajabillerConfig().inquiryTimeoutMs;
  const response = await postRajabiller(input.action, body, timeout);
  const bill = billFromRajabiller(response.json, input.product, input.customerNumber, input.sellAdmin, response.httpStatus, input.paying);
  bill.sku = input.produk;
  if (input.ref) bill.ref = input.ref;
  else if (!bill.ref) bill.ref = input.ref;
  const tail = input.ref.replace(/[^a-z0-9]/gi, "").slice(-6) || "------";
  console.log(`[h2h] rajabiller ${input.action} ${input.produk} id···${input.customerNumber.slice(-4)} ref···${tail} trxid=${bill.serial || "-"} rc=${bill.rc || "-"} ${bill.phase} token=${bill.token ? "ada" : "kosong"}`);
  return bill;
}

const PREPAID_FACES = new Set([20_000, 50_000, 100_000, 200_000, 500_000, 1_000_000, 5_000_000, 10_000_000, 50_000_000]);

export function nominalFor(product: PlnProduct, productLabel: string, amount = 0) {
  if (product !== "prepaid") return 0;
  const fromLabel = prepaidNominal(productLabel);
  const face = fromLabel >= 10_000 ? fromLabel : (amount >= 10_000 ? Math.round(amount) : 0);
  return PREPAID_FACES.has(face) ? face : 0;
}
