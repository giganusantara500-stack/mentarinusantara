export interface QueueLine {
  period: string;
  amount: number | null;
  denda: number | null;
}

export interface QueueSlice {
  period: string;
  amount: number;
  denda: number;
  collfee: number;
}

const MONTH_NAMES = ["Januari", "Februari", "Maret", "April", "Mei", "Juni", "Juli", "Agustus", "September", "Oktober", "November", "Desember"];
const SHORT_LABELS = ["JAN", "FEB", "MAR", "APR", "MEI", "JUN", "JUL", "AGU", "SEP", "OKT", "NOV", "DES"];
const MONTH_INDEX: Record<string, string> = {
  januari: "01", februari: "02", maret: "03", april: "04", mei: "05", juni: "06",
  juli: "07", agustus: "08", september: "09", oktober: "10", november: "11", desember: "12",
};
const SHORT_INDEX: Record<string, string> = {
  jan: "01", feb: "02", mar: "03", apr: "04", mei: "05", jun: "06",
  jul: "07", agu: "08", ags: "08", sep: "09", okt: "10", nov: "11", des: "12",
};

export function allocateExact(total: number, count: number): number[] {
  const size = Math.max(1, count);
  const safe = Math.max(0, Math.round(Number.isFinite(total) ? total : 0));
  const base = Math.floor(safe / size);
  const rest = safe - base * size;
  return Array.from({ length: size }, (_, index) => base + (index === size - 1 ? rest : 0));
}

export function scaleTo(values: number[], target: number): number[] {
  const safe = Math.max(0, Math.round(Number.isFinite(target) ? target : 0));
  if (values.length === 0) return [];
  const sum = values.reduce((total, value) => total + value, 0);
  if (sum === safe) return values.slice();
  if (sum <= 0) return allocateExact(safe, values.length);
  const raw = values.map((value) => Math.floor((safe * value) / sum));
  const drift = safe - raw.reduce((total, value) => total + value, 0);
  raw[raw.length - 1] += drift;
  return raw;
}

function pushMonth(found: string[], token: string) {
  if (/^20\d{2}(?:0[1-9]|1[0-2])$/.test(token) && !found.includes(token)) found.push(token);
}

function monthTokens(text: string): string[] {
  const found: string[] = [];
  const full = /(januari|februari|maret|april|mei|juni|juli|agustus|september|oktober|november|desember)\s+(20\d{2})/gi;
  for (const match of text.matchAll(full)) {
    const month = MONTH_INDEX[match[1].toLowerCase()];
    if (month) pushMonth(found, `${match[2]}${month}`);
  }
  const short = /(?<![a-z])(jan|feb|mar|apr|mei|jun|jul|agu|ags|sep|okt|nov|des)\.?\s*'?(\d{2})(?!\d)/gi;
  for (const match of text.matchAll(short)) {
    const month = SHORT_INDEX[match[1].toLowerCase()];
    if (!month) continue;
    const year = Number(match[2]) >= 70 ? 1900 + Number(match[2]) : 2000 + Number(match[2]);
    pushMonth(found, `${year}${month}`);
  }
  for (const match of text.matchAll(/\b(20\d{2})(0[1-9]|1[0-2])\b/g)) pushMonth(found, `${match[1]}${match[2]}`);
  return found;
}

function shortPeriod(token: string) {
  const match = /^(20\d{2})(\d{2})$/.exec(token);
  if (!match) return titledMonth(token);
  const label = SHORT_LABELS[Number(match[2]) - 1] || match[2];
  return `${label} ${match[1].slice(2)}`;
}

export const FEE_PER_SHEET_CAP = 15_800;

export function saneMentariFee(input: { amount: number; profit: number; providerCost: number; adminFee: number; sheets?: number }) {
  const sheets = Math.max(1, Math.round(input.sheets || 1) || 1);
  const ceiling = FEE_PER_SHEET_CAP * sheets;
  const amount = Math.max(0, Math.round(input.amount) || 0);
  const profit = Math.max(0, Math.round(input.profit) || 0);
  const cost = Math.max(0, Math.round(input.providerCost) || 0);
  const admin = Math.max(0, Math.round(input.adminFee) || 0);
  const charged = admin > 0 && admin <= ceiling ? admin : 0;
  let spread = cost > 0 && cost < amount ? amount - cost : 0;
  if (spread > ceiling) spread = 0;
  if (charged > 0 && spread > charged) spread = charged;
  if (spread > 0) return spread;
  if (profit > 0 && profit <= ceiling && (charged === 0 || profit <= charged)) return profit;
  if (charged > 0 && profit > ceiling) return charged;
  return 0;
}

export function sheetCount(period: string, amount = 1000, status = "success") {
  if (status !== "success") return 0;
  const total = Math.round(Number(amount) || 0);
  if (total < 1000) return 0;
  const labeled = lembarCount(period || "");
  const months = monthTokens(period || "").length;
  if (months === 0 && labeled === 0) return 1;
  return Math.max(months, labeled > 24 ? months : labeled, 1);
}

export function compactMonths(period: string) {
  const tokens = monthTokens(period || "");
  if (tokens.length === 0) return (period || "").replace(/\s+/g, " ").trim();
  return tokens.map(shortPeriod).join(", ");
}

export function receiptSheets<T extends { period: string; tagihan: number; denda: number; admin: number; total: number }>(bill: T): T[] {
  const admin = Math.max(0, Math.round(bill.admin) || 0);
  const slices = expandBillRows({
    period: bill.period,
    lines: [],
    amount: Math.round(bill.tagihan) || 0,
    denda: Math.round(bill.denda) || 0,
    collfee: 0,
  });
  const labelOf = (period: string) => {
    const token = monthTokens(period)[0];
    return token ? shortPeriod(token) : period;
  };
  if (slices.length <= 1) {
    const token = monthTokens(bill.period || "")[0];
    return token ? [{ ...bill, admin, period: shortPeriod(token) }] : [{ ...bill, admin }];
  }
  const totals = allocateExact(Math.round(bill.total) || 0, slices.length);
  const sheets = slices.map((slice, index) => ({
    ...bill,
    period: labelOf(slice.period),
    tagihan: slice.amount,
    denda: slice.denda,
    admin,
    total: totals[index],
  }));
  const live = sheets.filter((sheet) => sheet.total > 0 || sheet.tagihan > 0);
  return live.length > 0 ? live : sheets;
}

function lembarCount(text: string): number {
  const match = text.match(/(\d+)\s+lembar/i);
  const count = match ? Number(match[1]) : 0;
  return Number.isFinite(count) && count > 0 ? count : 0;
}

function titledMonth(token: string): string {
  const match = token.match(/^(20\d{2})(0[1-9]|1[0-2])$/);
  if (!match) return token.startsWith("lembar-") ? `Lembar ${token.slice(7)}` : token;
  return `${MONTH_NAMES[Number(match[2]) - 1]} ${match[1]}`;
}

function detectedTokens(period: string, lines: QueueLine[]): string[] {
  const seen = new Set<string>();
  const named: string[] = [];
  for (const text of [period, ...lines.map((line) => line.period)]) {
    for (const token of monthTokens(text)) {
      if (seen.has(token)) continue;
      seen.add(token);
      named.push(token);
    }
  }
  const lembar = Math.max(lembarCount(period), ...lines.map((line) => lembarCount(line.period)), 0);
  const count = Math.max(named.length, lembar);
  if (count <= 1) return named;
  const tokens = named.slice();
  while (tokens.length < count) tokens.push(`lembar-${tokens.length + 1}`);
  return tokens;
}

function matchedShares(lines: QueueLine[], tokens: string[]) {
  const singles = lines.flatMap((line) => {
    const tokensInLine = monthTokens(line.period);
    if (tokensInLine.length !== 1 || line.amount == null) return [];
    return [{ token: tokensInLine[0], amount: line.amount, denda: line.denda ?? 0 }];
  });
  if (singles.length !== tokens.length || tokens.some((token) => token.startsWith("lembar-"))) return null;
  const byToken = new Map(singles.map((line) => [line.token, line]));
  if (!tokens.every((token) => byToken.has(token))) return null;
  return tokens.map((token) => byToken.get(token)!);
}

export function expandBillRows(input: { period: string; lines: QueueLine[]; amount: number; denda: number; collfee: number }): QueueSlice[] {
  const tokens = detectedTokens(input.period, input.lines);
  if (tokens.length <= 1) {
    return [{
      period: tokens.length === 1 ? titledMonth(tokens[0]) : input.period,
      amount: Math.max(0, Math.round(input.amount) || 0),
      denda: Math.max(0, Math.round(input.denda) || 0),
      collfee: Math.max(0, Math.round(input.collfee) || 0),
    }];
  }
  const matched = matchedShares(input.lines, tokens);
  const amountTarget = input.amount > 0 ? input.amount : matched?.reduce((sum, line) => sum + line.amount, 0) ?? 0;
  const dendaTarget = input.denda > 0 ? input.denda : matched?.reduce((sum, line) => sum + line.denda, 0) ?? 0;
  const amounts = matched ? scaleTo(matched.map((line) => line.amount), amountTarget) : allocateExact(amountTarget, tokens.length);
  const dendas = matched ? scaleTo(matched.map((line) => line.denda), dendaTarget) : allocateExact(dendaTarget, tokens.length);
  const fees = allocateExact(input.collfee, tokens.length);
  return tokens.map((token, index) => ({
    period: titledMonth(token),
    amount: amounts[index] ?? 0,
    denda: dendas[index] ?? 0,
    collfee: fees[index] ?? 0,
  }));
}

export function payGroups<T extends { key: string; payKey?: string; providerRef?: string }>(rows: T[]) {
  const groups = new Map<string, T[]>();
  for (const row of rows) {
    const key = row.payKey || row.providerRef || row.key;
    const bucket = groups.get(key) ?? [];
    bucket.push(row);
    groups.set(key, bucket);
  }
  return groups;
}

export function applyGroupAdmin<T extends { key: string; payKey?: string; providerRef?: string; amount: number; denda: number }>(rows: T[], admin: number) {
  const groups = new Map<string, T[]>();
  for (const row of rows) {
    const key = row.payKey || row.providerRef || row.key;
    groups.set(key, [...(groups.get(key) ?? []), row]);
  }
  const share = new Map<string, number>();
  for (const group of groups.values()) {
    const parts = allocateExact(admin, group.length);
    group.forEach((row, index) => share.set(row.key, parts[index] ?? 0));
  }
  return rows.map((row) => {
    const adminShare = share.get(row.key) ?? admin;
    return { ...row, admin, total: row.amount + row.denda + adminShare };
  });
}
