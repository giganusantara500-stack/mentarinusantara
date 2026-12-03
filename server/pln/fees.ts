import type { PlnProduct } from "./schema";

export interface PlnFeeRule {
  providerAdmin: number | null;
  providerFee: number | null;
  sellAdmin: number | null;
}

const EMPTY: PlnFeeRule = { providerAdmin: null, providerFee: null, sellAdmin: null };
let warned = false;

function ruleOf(value: unknown): PlnFeeRule {
  if (!value || typeof value !== "object") return { ...EMPTY };
  const row = value as Record<string, unknown>;
  const read = (key: string) => {
    if (!(key in row) || row[key] == null || row[key] === "") return null;
    const number = Number(row[key]);
    return Number.isFinite(number) && number >= 0 ? Math.round(number) : null;
  };
  return {
    providerAdmin: read("providerAdmin") ?? read("admin"),
    providerFee: read("providerFee") ?? read("fee"),
    sellAdmin: read("sellAdmin"),
  };
}

export function plnFeeRules(): Record<PlnProduct, PlnFeeRule> {
  const raw = (process.env.PLN_FEE_JSON || "").trim();
  if (!raw) return { postpaid: { ...EMPTY }, prepaid: { ...EMPTY }, nontaglis: { ...EMPTY } };
  try {
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    return {
      postpaid: ruleOf(parsed.postpaid),
      prepaid: ruleOf(parsed.prepaid),
      nontaglis: ruleOf(parsed.nontaglis),
    };
  } catch {
    if (!warned) {
      warned = true;
      console.error("[pln] PLN_FEE_JSON bukan JSON. Admin mengikuti jawaban biller dan pilihan loket.");
    }
    return { postpaid: { ...EMPTY }, prepaid: { ...EMPTY }, nontaglis: { ...EMPTY } };
  }
}

export function applyPlnFees(product: PlnProduct, input: {
  sellAdmin: number;
  pokok: number;
  denda: number;
  providerAdmin: number;
  providerFee: number;
  harga: number;
}) {
  const rule = plnFeeRules()[product];
  const providerAdmin = input.providerAdmin > 0 ? input.providerAdmin : (rule.providerAdmin ?? 0);
  const providerFee = input.providerFee > 0 ? input.providerFee : (rule.providerFee ?? 0);
  const sellAdmin = input.sellAdmin > 0 ? input.sellAdmin : (rule.sellAdmin ?? providerAdmin);
  const pokok = Math.max(0, input.pokok);
  const denda = Math.max(0, input.denda);
  const harga = input.harga > 0 ? input.harga : Math.max(0, pokok + denda + providerAdmin - providerFee);
  return {
    amount: pokok,
    denda,
    adminFee: sellAdmin,
    providerAdmin,
    providerFee,
    providerCost: harga,
    total: pokok + denda + sellAdmin,
  };
}
