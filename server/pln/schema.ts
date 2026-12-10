export type PlnProduct = "postpaid" | "prepaid" | "nontaglis";
export type PlnProviderName = "digiflazz" | "rajabiller";
export type PlnPhase = "found" | "not_found" | "paid" | "unavailable" | "pending" | "success" | "failed";

export interface PlnBill {
  provider: PlnProviderName;
  billerUsed: PlnProviderName;
  product: PlnProduct;
  phase: PlnPhase;
  customerNumber: string;
  meterNumber: string;
  customerName: string;
  tariff: string;
  power: string;
  period: string;
  token: string;
  kwh: string;
  amount: number;
  denda: number;
  adminFee: number;
  providerAdmin: number;
  providerFee: number;
  total: number;
  providerCost: number;
  ref: string;
  serial: string;
  receipt: string;
  rc: string;
  message: string;
  sku: string;
}

export function isPlnLabel(category: string, product = "") {
  return /\bpln\b|token listrik|nontaglis/i.test(`${category} ${product}`);
}

export function plnProductOf(category: string, product = ""): PlnProduct | null {
  if (!isPlnLabel(category, product)) return null;
  const blob = `${category} ${product}`.toLowerCase();
  if (blob.includes("nontaglis")) return "nontaglis";
  if (/prepaid|token|prabayar/.test(blob)) return "prepaid";
  return "postpaid";
}

export function prepaidNominal(product: string) {
  const match = product.match(/(\d[\d.]*)/);
  if (!match) return 0;
  const digits = match[1].replace(/\./g, "");
  const value = Number(digits);
  if (!Number.isFinite(value) || value <= 0) return 0;
  return value >= 10000 ? value : value * 1000;
}

const FAIL_RC = new Set(["01", "03", "04", "05", "06", "08", "16", "77", "87", "97"]);

export function mapRajabillerPhase(rc: string, statusText: string, httpStatus: number, paying: boolean): PlnPhase {
  const digits = rc.replace(/\D/g, "");
  const code = digits ? digits.padStart(2, "0").slice(-2) : "";
  const text = statusText.toLowerCase();
  const pendingWords = /sedang diproses|pending/.test(text);
  if (code === "08" || /sudah (ter)?bayar|sudah lunas/.test(text)) return "paid";
  if (code === "03" || /tidak terdaftar|tidak ditemukan/.test(text)) return "not_found";
  if (code === "97" && /sukses|berhasil/.test(text)) return paying ? "success" : "failed";
  if (code === "00" && !pendingWords) return paying ? "success" : "found";
  if (code === "68" || pendingWords) return "pending";
  if (code && FAIL_RC.has(code)) return "failed";
  if (!paying && (httpStatus === 429 || httpStatus === 401 || httpStatus === 403)) return "unavailable";
  if (paying && httpStatus === 429) return "pending";
  if (paying && (httpStatus === 401 || httpStatus === 403)) return "failed";
  if (httpStatus !== 200 || !code) return paying ? "pending" : "unavailable";
  return paying ? "pending" : "unavailable";
}

export function extractKwh(...parts: unknown[]) {
  const text = parts.map((part) => String(part ?? "")).join("\n");
  const labeled = /(?:JML\.?\s*|JUMLAH\s+|TOTAL\s+)?KWH\s*[:：.]?\s*([0-9]+(?:[.,][0-9]+)?)/i.exec(text);
  if (labeled) return labeled[1];
  const trail = /\b([0-9]+(?:[.,][0-9]+)?)\s*KWH\b/i.exec(text);
  if (trail) return trail[1];
  const slash = /\d{16,24}\s*\/\s*([0-9]+(?:[.,][0-9]{1,2})?)\b/.exec(text);
  if (!slash) return "";
  const amount = Number(slash[1].replace(",", "."));
  return amount > 0 && amount < 100000 ? slash[1] : "";
}

export function rupiah(value: unknown) {
  if (typeof value === "number" && Number.isFinite(value)) return Math.round(value);
  const raw = String(value ?? "").trim();
  if (!raw) return 0;
  if (/^-?\d{1,3}(\.\d{3})+$/.test(raw)) return Number(raw.replace(/\./g, ""));
  const digits = raw.replace(/[^\d-]/g, "");
  const parsed = Number(digits);
  return Number.isFinite(parsed) ? parsed : 0;
}
