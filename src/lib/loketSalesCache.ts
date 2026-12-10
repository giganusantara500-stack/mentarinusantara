const FRESH_MS = 12_000;

let cached: { at: number; sales: unknown[] } | null = null;

export function peekLoketSales<T>(): T[] | null {
  return cached ? (cached.sales as T[]) : null;
}

export function rememberLoketSales(sales: unknown[]) {
  cached = { at: Date.now(), sales };
}

export function loketSalesFresh(ms = FRESH_MS) {
  return Boolean(cached && Date.now() - cached.at < ms);
}
