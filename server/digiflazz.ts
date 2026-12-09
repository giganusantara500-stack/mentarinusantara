import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { faceValue, findCatalogItem, foldLabel } from "../src/lib/billerCatalog";
import { meterReading } from "../src/lib/meterReading";

export type DigiKind = "prepaid" | "postpaid";
export type DigiOutcome = "pending" | "success" | "failed" | "not_found";

export interface BillMonth {
  period: string;
  amount: number | null;
  denda: number | null;
}

export interface DigiQuote {
  outcome: DigiOutcome;
  message: string;
  refId: string;
  sku: string;
  customerName: string;
  customerNumber: string;
  period: string;
  amount: number;
  denda: number;
  adminFee: number;
  total: number;
  providerCost: number;
  sn: string;
  stand?: string;
  tarif?: string;
  daya?: string;
  lines?: BillMonth[];
}

const DEFAULT_BASE = "https://api.digiflazz.com/v1";

export function digiflazzConfig() {
  return {
    username: (process.env.DIGIFLAZZ_USERNAME || "").trim(),
    apiKey: (process.env.DIGIFLAZZ_API_KEY || "").trim(),
    baseUrl: (process.env.DIGIFLAZZ_BASE_URL || DEFAULT_BASE).trim().replace(/\/$/, "") || DEFAULT_BASE,
    callbackSecret: (process.env.DIGIFLAZZ_CALLBACK_SECRET || "").trim(),
    testing: (process.env.DIGIFLAZZ_TESTING || "").trim().toLowerCase() === "true",
  };
}

export function digiflazzReady() {
  const config = digiflazzConfig();
  return Boolean(config.username && config.apiKey);
}

export function digiflazzSign(username: string, apiKey: string, refId: string) {
  return createHash("md5").update(`${username}${apiKey}${refId}`).digest("hex");
}

export function newRefId() {
  return `MN${randomBytes(12).toString("hex")}`;
}

export function billIsPaid(message: string, rc = "") {
  const note = message.toLowerCase();
  const code = rc.replace(/\D/g, "").replace(/^0+/, "");
  if (code === "88") return true;
  return /sudah\s+(di|ter)?bayar|sudah\s+lunas|telah\s+lunas|tagihan\s+lunas|tagihan\s+sudah/.test(note);
}

export function paidBillMessage(message: string, rc = "") {
  if (!billIsPaid(message, rc)) return "";
  const cleaned = message.replace(/\s+/g, " ").trim();
  if (cleaned && !/belum tersedia|tidak mengirim|harga digiflazz/i.test(cleaned)) return cleaned;
  const digits = rc.replace(/\D/g, "");
  const code = (digits || "88").padStart(4, "0").slice(-4);
  return `[${code}] TAGIHAN SUDAH TERBAYAR`;
}

export function sameSecret(given: string, expected: string) {
  const left = Buffer.from(given);
  const right = Buffer.from(expected);
  if (left.length === 0 || left.length !== right.length) return false;
  return timingSafeEqual(left, right);
}

export function productKind(category: string, product: string, explicit = ""): DigiKind {
  if (explicit === "prepaid" || explicit === "postpaid") return explicit;
  const listed = findCatalogItem(category, product);
  if (listed) return listed.kind;
  if (category.trim().toLowerCase() === "topup") return "prepaid";
  if (/prepaid|pulsa|token|e-money|e-wallet|voucher|masa aktif|\bdata\b/i.test(`${category} ${product}`)) return "prepaid";
  return "postpaid";
}

function money(value: unknown) {
  if (typeof value === "number" && Number.isFinite(value)) return Math.max(0, Math.round(value));
  let raw = String(value ?? "").trim().replace(/rp\.?/ig, "").replace(/\s/g, "");
  if (/^\d{1,3}(\.\d{3})+(,\d+)?$/.test(raw)) raw = raw.replace(/\./g, "").replace(",", ".");
  else if (/^\d{1,3}(,\d{3})+(\.\d+)?$/.test(raw)) raw = raw.replace(/,/g, "");
  const amount = Number(raw.replace(/[^\d.-]/g, ""));
  if (!Number.isFinite(amount)) return 0;
  return Math.max(0, Math.round(amount));
}

function text(value: unknown) {
  return typeof value === "string" ? value.trim() : "";
}

function scalar(value: unknown) {
  if (typeof value === "number" && Number.isFinite(value)) return String(Math.trunc(value));
  return text(value);
}

const MONTHS = ["Januari", "Februari", "Maret", "April", "Mei", "Juni", "Juli", "Agustus", "September", "Oktober", "November", "Desember"];

function monthLabel(raw: string) {
  const digits = raw.replace(/\D/g, "");
  const match = digits.match(/^(20\d{2})(0[1-9]|1[0-2])$/);
  if (!match) return raw.trim();
  return `${MONTHS[Number(match[2]) - 1]} ${match[1]}`;
}

function payloadOf(body: unknown) {
  if (!body || typeof body !== "object") return {} as Record<string, unknown>;
  const record = body as Record<string, unknown>;
  const data = record.data;
  if (data && typeof data === "object" && !Array.isArray(data)) return data as Record<string, unknown>;
  return record;
}

export function mapDigiOutcome(status: string, rc: string, message: string): DigiOutcome {
  const state = status.toLowerCase();
  const note = message.toLowerCase();
  const code = rc.replace(/\D/g, "").replace(/^0+/, "");
  if (state.includes("refund") || note.includes("refund") || note.includes("pengembalian")) return "failed";
  if (state.includes("gagal") || state === "failed" || note.includes("gagal") || note.includes("ditolak")) return "failed";
  if (state.includes("sukses") || state === "success" || state.includes("berhasil")) return "success";
  if (billIsPaid(message, rc)) return "not_found";
  if (note.includes("tidak ditemukan") || note.includes("tidak ada tagihan") || note.includes("tidak ada tunggakan") || rc === "54") return "not_found";
  if (code === "0" && !state.includes("pending") && !state.includes("proses") && !state.includes("process")) return "success";
  if (note.includes("sukses") || note.includes("berhasil")) return "success";
  if (state.includes("pending") || state.includes("proses") || state.includes("process") || note.includes("pending") || note.includes("diproses") || note.includes("sedang diproses") || rc === "03" || rc === "39") return "pending";
  return "failed";
}

function named(value: unknown) {
  const raw = text(value);
  if (!raw || /^pelanggan(\s+\d+)?$/i.test(raw)) return "";
  return raw;
}

function objectOf(value: unknown): Record<string, unknown> | null {
  if (typeof value === "string") {
    const trimmed = value.trim();
    if (!trimmed.startsWith("{") && !trimmed.startsWith("[")) return null;
    try { return objectOf(JSON.parse(trimmed)); } catch { return null; }
  }
  if (value && typeof value === "object" && !Array.isArray(value)) return value as Record<string, unknown>;
  return null;
}

function rowList(value: unknown): Record<string, unknown>[] {
  if (typeof value === "string") {
    try { return rowList(JSON.parse(value)); } catch { return []; }
  }
  if (Array.isArray(value)) {
    return value.flatMap((item) => (item && typeof item === "object" && !Array.isArray(item) ? [item as Record<string, unknown>] : []));
  }
  const record = objectOf(value);
  if (!record) return [];
  if ("detail" in record) return rowList(record.detail);
  const values = Object.values(record);
  if (values.length > 0 && values.every((item) => item && typeof item === "object" && !Array.isArray(item))) return rowList(values);
  return [];
}

const NAME_KEYS = new Set(["customer_name", "tr_name", "nama", "nama_pelanggan", "name", "subscriber_name", "nama_subscriber"]);

interface NameHit {
  path: string;
  value: string;
  masked: boolean;
}

function rememberName(hits: NameHit[], seen: Set<string>, path: string, value: unknown) {
  const name = named(value);
  if (!name) return;
  const key = `${path}=${name}`;
  if (seen.has(key)) return;
  seen.add(key);
  hits.push({ path, value: name, masked: name.includes("*") });
}

function collectNameHits(value: unknown, path: string, hits: NameHit[], seen: Set<string>, depth: number) {
  if (depth > 6) return;
  if (typeof value === "string") {
    const key = path.slice(path.lastIndexOf(".") + 1).replace(/\[\d+\]$/, "").toLowerCase();
    if (NAME_KEYS.has(key)) rememberName(hits, seen, path || key, value);
    if (key === "sn") {
      const matched = value.match(/(?:^|[/\s])nama=([^/]+)/i);
      if (matched) rememberName(hits, seen, `${path}.Nama`, matched[1]);
    }
    return;
  }
  if (Array.isArray(value)) {
    value.forEach((item, index) => collectNameHits(item, `${path}[${index}]`, hits, seen, depth + 1));
    return;
  }
  const record = objectOf(value);
  if (!record) return;
  for (const [key, child] of Object.entries(record)) {
    collectNameHits(child, path ? `${path}.${key}` : key, hits, seen, depth + 1);
  }
}

function officialName(hit: NameHit) {
  return /(?:^|\.)(?:customer_name|tr_name|name)$/.test(hit.path);
}

export function customerNameFrom(data: Record<string, unknown>) {
  const hits: NameHit[] = [];
  collectNameHits(data, "", hits, new Set<string>(), 0);
  const official = hits.find((hit) => officialName(hit));
  const plain = hits.find((hit) => !hit.masked);
  let chosen = "";
  let reason = "";
  if (official && !official.masked) {
    chosen = official.value;
    reason = `Dipakai ${official.path} karena field resmi provider berisi nama tanpa bintang.`;
  } else if (plain) {
    chosen = plain.value;
    reason = official
      ? `${official.path} bertanda bintang. Dipakai ${plain.path} persis seperti dikirim provider, tanpa mengubah karakter.`
      : `Dipakai ${plain.path} persis seperti dikirim provider.`;
  } else if (official) {
    chosen = official.value;
    reason = `Nama di ${official.path} bertanda bintang dan tidak ada field nama lain tanpa bintang. Dipakai apa adanya, karakter * tidak diubah.`;
  } else if (hits[0]) {
    chosen = hits[0].value;
    reason = `Dipakai ${hits[0].path} apa adanya, karakter * tidak diubah.`;
  } else {
    reason = "Response provider tidak mengirim field nama.";
  }
  const found = hits.length === 0
    ? "tidak ada field nama"
    : hits.map((hit) => `${hit.path}="${hit.value}" [${hit.masked ? "bertanda bintang dari provider" : "tanpa bintang"}]`).join("; ");
  console.log(`[nama-inquiry] ${found}. ${reason}${chosen ? ` Hasil="${chosen}".` : ""} Pemecahan periode tidak diubah.`);
  return chosen;
}

function summaryRow(record: Record<string, unknown>) {
  const amount = record.nilai_tagihan ?? record.bill_amount ?? record.amount ?? (typeof record.tagihan === "object" ? undefined : record.tagihan);
  const denda = record.denda ?? record.penalty;
  const period = scalar(record.periode) || scalar(record.period) || scalar(record.blth);
  if (!period && !present(amount) && !present(denda)) return null;
  return { periode: period, nilai_tagihan: amount, denda };
}

function detailRows(data: Record<string, unknown>) {
  const desc = objectOf(data.desc) ?? {};
  const nested = objectOf(desc.tagihan) ?? objectOf(desc.bill) ?? objectOf(data.tagihan) ?? objectOf(data.bill);
  for (const source of [desc.detail, nested?.detail, data.detail, desc.tagihan, data.tagihan, nested]) {
    const rows = rowList(source);
    if (rows.length > 0) return rows;
  }
  const summary = summaryRow(desc) || summaryRow(data);
  return summary ? [summary] : [];
}

function billDetail(data: Record<string, unknown>) {
  return { desc: objectOf(data.desc) ?? {}, rows: detailRows(data) };
}

function standOf(data: Record<string, unknown>, desc: Record<string, unknown>) {
  const pools = [desc, data, ...rowList(desc.detail), ...rowList(data.detail), ...rowList(desc.tagihan), ...rowList(data.tagihan)];
  const first = (keys: string[]) => {
    for (const row of pools) {
      for (const key of keys) {
        const value = scalar(row[key]);
        if (value) return value;
      }
    }
    return "";
  };
  const last = (keys: string[]) => {
    let found = "";
    for (const row of pools) {
      for (const key of keys) {
        const value = scalar(row[key]);
        if (value) found = value;
      }
    }
    return found;
  };
  const awal = first(["meter_awal", "meterawal", "stand_awal", "standawal", "stan_awal", "slalwbp"]);
  const akhir = last(["meter_akhir", "meterakhir", "stand_akhir", "standakhir", "stan_akhir", "sahlwbp"]);
  if (awal && akhir) return `${awal}-${akhir}`.replace(/\s+/g, "");
  return text(desc.stand_meter) || text(desc.standmeter) || text(data.stand_meter) || text(data.standmeter) || text(desc.stand) || text(data.stand) || "";
}

function powerPair(value: string) {
  const match = value.match(/([A-Za-z]\d[A-Za-z0-9]{0,2})\s*[/\-]\s*0*(\d{2,6})\s*(?:VA)?/i);
  return match ? { tarif: match[1], daya: match[2] } : null;
}

function firstPoolText(pools: Record<string, unknown>[], keys: string[]) {
  for (const row of pools) {
    for (const key of keys) {
      const value = text(row[key]) || scalar(row[key]);
      if (value) return value;
    }
  }
  return "";
}

function tariffParts(data: Record<string, unknown>, desc: Record<string, unknown>) {
  const pools = [desc, data, ...rowList(desc.detail), ...rowList(data.detail), ...rowList(desc.tagihan), ...rowList(data.tagihan), ...detailRows(data)];
  let tarif = firstPoolText(pools, ["tarif", "tariff", "golongan", "gol", "kode_tarif", "kd_tarif", "tarip", "kd_gol", "subscriber_segmentation", "segment", "kodegol"]);
  let daya = firstPoolText(pools, ["daya", "power", "va", "daya_listrik", "volt_ampere", "voltampere"]);
  const packed = firstPoolText(pools, ["tarif_daya", "tarifdaya", "tarifDaya", "segment_power", "daya_tarif", "gol_daya"]) || plnPower(text(data.segment_power) || text(desc.segment_power));
  const fromPacked = powerPair(packed) || powerPair(tarif);
  if (fromPacked) {
    if (!tarif || powerPair(tarif)) tarif = fromPacked.tarif;
    if (!daya) daya = fromPacked.daya;
  }
  if (!tarif || !daya) {
    const blob = pools.flatMap((row) => Object.values(row).map((item) => text(item) || scalar(item))).filter(Boolean).join(" ");
    const found = powerPair(blob);
    if (found) {
      if (!tarif) tarif = found.tarif;
      if (!daya) daya = found.daya;
    }
  }
  return { tarif, daya };
}

function present(value: unknown) {
  return value !== undefined && value !== null && String(value).trim() !== "";
}

function amountParts(value: unknown): number[] | null {
  if (!present(value)) return null;
  if (typeof value === "number" && Number.isFinite(value)) return [Math.max(0, Math.round(value))];
  const raw = String(value).trim();
  if (!raw) return null;
  if (/[#|]/.test(raw)) return raw.split(/[#|]/).map((part) => money(part));
  const commas = raw.split(",");
  if (commas.length > 1 && commas.every((part) => /^\s*\d[\d.\s]*$/.test(part) && part.replace(/\D/g, "").length >= 4)) {
    return commas.map((part) => money(part));
  }
  return [money(raw)];
}

function partSum(value: unknown) {
  const parts = amountParts(value);
  return parts ? parts.reduce((sum, item) => sum + item, 0) : 0;
}

function allocateExact(total: number, count: number): number[] {
  const size = Math.max(1, count);
  const safe = Math.max(0, Math.round(total));
  const base = Math.floor(safe / size);
  const rest = safe - base * size;
  return Array.from({ length: size }, (_, index) => base + (index === size - 1 ? rest : 0));
}

function periodParts(raw: string): string[] {
  const trimmed = raw.trim();
  if (!trimmed) return [];
  if (/[#|,;/]/.test(trimmed)) {
    const pieces = trimmed.split(/[#|,;/]+/).map((part) => part.trim()).filter(Boolean);
    if (pieces.length > 1) return pieces;
  }
  const packed = trimmed.replace(/\D/g, "").match(/20\d{2}(?:0[1-9]|1[0-2])/g);
  if (packed && packed.length > 1) return packed;
  return [trimmed];
}

function monthLines(rows: Record<string, unknown>[]): BillMonth[] {
  return rows.flatMap((row) => {
    const periods = periodParts(scalar(row.periode) || scalar(row.period) || scalar(row.blth));
    const amounts = amountParts(row.nilai_tagihan ?? row.tagihan ?? row.bill_amount ?? row.amount);
    const dendas = amountParts(row.denda ?? row.penalty);
    if (periods.length === 0 && !amounts && !dendas) return [];
    if (periods.length > 1) {
      const amountTotal = amounts ? amounts.reduce((sum, item) => sum + item, 0) : 0;
      const dendaTotal = dendas ? dendas.reduce((sum, item) => sum + item, 0) : 0;
      const amountShares = amounts && amounts.length === periods.length ? amounts : allocateExact(amountTotal, periods.length);
      const dendaShares = dendas && dendas.length === periods.length ? dendas : allocateExact(dendaTotal, periods.length);
      return periods.map((period, index) => ({
        period: monthLabel(period),
        amount: amountShares[index] ?? 0,
        denda: dendaShares[index] ?? 0,
      }));
    }
    const period = monthLabel(periods[0] || "");
    return [{ period, amount: amounts ? amounts[0] : null, denda: dendas ? dendas[0] : null }];
  });
}

export function quoteFrom(data: Record<string, unknown>, fallback: { refId: string; sku: string; customerNumber: string }): DigiQuote {
  const { desc, rows } = billDetail(data);
  const lines = monthLines(rows);
  const denda = rows.reduce((sum, row) => sum + partSum(row.denda ?? row.penalty), 0);
  const tagihan = rows.reduce((sum, row) => sum + partSum(row.nilai_tagihan ?? row.tagihan ?? row.bill_amount ?? row.amount), 0);
  const adminFee = money(data.admin) || rows.reduce((sum, row) => sum + partSum(row.admin), 0);
  const price = money(data.price);
  const selling = money(data.selling_price);
  const amount = tagihan || Math.max(0, (selling || price) - adminFee - denda) || price;
  const parts = amount + denda + adminFee;
  const total = parts > 0 ? parts : (selling || price || amount);
  const providerCost = price > 0 ? price : Math.max(0, amount + denda);
  const periods = lines.map((line) => line.period).filter(Boolean);
  const topPeriod = monthLabel(scalar(data.period) || scalar(data.periode));
  const power = meterReading(data);
  const legacy = tariffParts(data, desc);
  const tarif = power.tarif || legacy.tarif;
  const daya = power.daya || legacy.daya;
  const readStand = power.stand;
  if ((!tarif || !readStand) && /tarif|daya|stand|meter_awal|segment/i.test(JSON.stringify(data).slice(0, 4000))) {
    console.log(`[struk] tarif=${tarif || "-"} daya=${daya || "-"} stand=${readStand || "-"}`);
  }
  const meter = [tarif, daya ? `${String(daya).replace(/\D/g, "") || daya} VA` : ""].filter(Boolean).join(" / ");
  const lembar = money(desc.lembar_tagihan) || periods.length;
  const periodCore = periods.length > 0 ? [...new Set(periods)].join(", ") : topPeriod;
  const period = [meter, lembar > 1 ? `${lembar} lembar` : "", periodCore].filter(Boolean).join(" · ");
  const rawMessage = text(data.message);
  const state = text(data.status).toLowerCase();
  const rc = scalar(data.rc);
  const paidNote = paidBillMessage(rawMessage, rc);
  const message = paidNote || rawMessage;
  const sn = displayToken(serialBlob(data));
  const refundNote = /refund|pengembalian/.test(state) || /refund|pengembalian/.test(rawMessage.toLowerCase());
  let outcome = mapDigiOutcome(text(data.status), rc, message);
  const statusFail = state.includes("gagal") || state === "failed" || refundNote;
  const stillPending = /pending|proses|process/.test(state);
  const rcOk = rc.replace(/\D/g, "").replace(/^0+/, "") === "0" && !stillPending && !refundNote;
  const statusOk = !refundNote && (state.includes("sukses") || state === "success" || state.includes("berhasil") || rcOk);
  if (refundNote) outcome = "failed";
  else if (statusFail && !sn) outcome = "failed";
  else if (sn || (statusOk && outcome !== "not_found")) outcome = "success";
  else if (outcome === "failed" && total >= 1000 && !statusFail && !/gagal|tidak ditemukan|tidak ada tagihan|invalid|salah|cutoff|gangguan|pending|proses|diproses|saldo\s+tidak\s+cukup|deposit\s+tidak\s+cukup|refund|pengembalian/.test(message.toLowerCase())) {
    outcome = "success";
  }
  return {
    outcome,
    message: refundNote ? (message || "Refund dari penyedia.") : (message || (outcome === "success" ? "Tagihan ditemukan." : "DigiFlazz tidak mengirim keterangan.")),
    refId: scalar(data.ref_id) || scalar(data.buyer_tx_id) || fallback.refId,
    sku: text(data.buyer_sku_code) || fallback.sku,
    customerName: customerNameFrom(data),
    customerNumber: text(data.customer_no) || fallback.customerNumber,
    period,
    amount,
    denda,
    adminFee,
    total: total || amount,
    providerCost,
    sn,
    stand: readStand || standOf(data, desc),
    tarif,
    daya,
    lines,
  };
}

let nextInquiryAt = 0;
let inquiryChain: Promise<void> = Promise.resolve();
let transactionCooldownUntil = 0;

export function digiflazzRateLimited(message: string) {
  return /limitasi transaksi|rate limit|too many|terlalu banyak|coba\s+\d+\s*menit/i.test(message);
}

export function providerDepositShort(message: string) {
  return /saldo\s+(deposit\s+)?tidak\s+cukup|deposit\s+(anda\s+)?tidak\s+cukup/i.test(message);
}

export function providerDepositExplanation(pending: boolean) {
  return pending
    ? "Saldo deposit DigiFlazz tidak cukup untuk harga beli. Transaksi masih Pending di DigiFlazz. Saldo loket tidak dipotong. Isi deposit, lalu tekan Sinkronkan."
    : "Saldo deposit DigiFlazz tidak cukup untuk harga beli. Transaksi tidak jadi. Saldo loket tidak dipotong.";
}

function rememberTransactionLimit(message: string) {
  if (!digiflazzRateLimited(message)) return;
  transactionCooldownUntil = Math.max(transactionCooldownUntil, Date.now() + 60_000);
}

function transactionCooldownMessage() {
  const seconds = Math.max(1, Math.ceil((transactionCooldownUntil - Date.now()) / 1000));
  return `DigiFlazz membatasi cek transaksi. Coba lagi sekitar ${seconds} detik. Nominal tidak diubah.`;
}

async function paceInquiryTransaction() {
  let release: () => void = () => undefined;
  const previous = inquiryChain;
  inquiryChain = new Promise<void>((resolve) => {
    release = resolve;
  });
  await previous;
  const wait = Math.max(0, nextInquiryAt - Date.now());
  nextInquiryAt = Date.now() + wait + 800;
  if (wait > 0) await new Promise((resolve) => setTimeout(resolve, wait));
  release();
}

async function postDigi(path: string, body: Record<string, unknown>, timeoutMs = 20000) {
  const command = String(body.commands || "");
  if (path === "/transaction" && command === "inq-pasca") {
    if (Date.now() < transactionCooldownUntil) return { message: transactionCooldownMessage(), status: "Gagal", rc: "" };
    await paceInquiryTransaction();
  }
  const config = digiflazzConfig();
  const response = await fetch(`${config.baseUrl}${path}`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Accept: "application/json" },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(timeoutMs),
  });
  const raw = await response.text();
  let json: unknown = null;
  if (raw.trim()) {
    try {
      json = JSON.parse(raw) as unknown;
    } catch {
      console.error(`[digiflazz] ${path} HTTP ${response.status} bukan JSON ${raw.replace(/\s+/g, " ").slice(0, 160)}`);
      throw new Error(`DigiFlazz membalas bukan JSON (HTTP ${response.status}).`);
    }
  } else if (!response.ok) {
    console.error(`[digiflazz] ${path} HTTP ${response.status} balasan kosong`);
    throw new Error(`DigiFlazz membalas kosong (HTTP ${response.status}).`);
  } else {
    console.error(`[digiflazz] ${path} HTTP ${response.status} balasan kosong`);
  }
  const payload = payloadOf(json);
  rememberTransactionLimit(text(payload.message));
  return payload;
}

const depositCache: { at: number; balance: number | null; error: string } = { at: 0, balance: null, error: "" };

export async function digiflazzDeposit(fresh = false) {
  if (!digiflazzReady()) return { balance: null as number | null, error: "Username atau API key DigiFlazz belum diisi." };
  if (!fresh && depositCache.at > 0 && Date.now() - depositCache.at < 60_000) {
    return { balance: depositCache.balance, error: depositCache.error };
  }
  try {
    const config = digiflazzConfig();
    const data = await postDigi("/cek-saldo", {
      cmd: "deposit",
      username: config.username,
      sign: digiflazzSign(config.username, config.apiKey, "depo"),
    });
    const reported = data.deposit !== undefined && data.deposit !== null && String(data.deposit).trim() !== "";
    const balance = money(data.deposit);
    const message = text(data.message);
    const rc = scalar(data.rc);
    if (!reported || (rc && rc !== "00" && rc !== "0") || (balance <= 0 && /gagal|invalid|salah|tidak/.test(message.toLowerCase()))) {
      depositCache.at = Date.now();
      depositCache.balance = null;
      depositCache.error = message || "Saldo DigiFlazz tidak terbaca.";
      return { balance: null, error: depositCache.error };
    }
    depositCache.at = Date.now();
    depositCache.balance = balance;
    depositCache.error = "";
    return { balance, error: "" };
  } catch {
    return { balance: depositCache.balance, error: "Saldo DigiFlazz tidak dapat dihubungi." };
  }
}

function transactionAuth(live: boolean) {
  const config = digiflazzConfig();
  const devKey = (process.env.DIGIFLAZZ_DEV_KEY || "").trim();
  // testing:true is checked against the Development Key. Prepaid price-list and
  // inquiry-pln succeed with DIGIFLAZZ_API_KEY and never send testing, so that
  // value is the Production Key. Pairing it with testing:true returns "Signature Anda salah".
  if (!live && config.testing && devKey) return { username: config.username, apiKey: devKey, testing: true };
  return { username: config.username, apiKey: config.apiKey, testing: false };
}

function signedTransaction(refId: string, sku: string, customerNumber: string, commands?: string, live = false) {
  const auth = transactionAuth(live);
  return {
    ...(commands ? { commands } : {}),
    username: auth.username,
    buyer_sku_code: sku,
    customer_no: customerNumber.trim(),
    ref_id: refId,
    sign: digiflazzSign(auth.username, auth.apiKey, refId),
    ...(auth.testing ? { testing: true } : {}),
  };
}

const PRICE_TTL_MS = 15 * 60 * 1000;
const PRICE_COOLDOWN_MS = 3 * 60 * 1000;

type PriceBucket = { at: number; rows: Record<string, unknown>[]; message: string; cooldownUntil: number };

const priceBuckets: Record<DigiKind, PriceBucket> = {
  prepaid: { at: 0, rows: [], message: "", cooldownUntil: 0 },
  postpaid: { at: 0, rows: [], message: "", cooldownUntil: 0 },
};
const priceFlights = new Map<DigiKind, Promise<{ rows: Record<string, unknown>[]; message: string }>>();

function rowSku(row: Record<string, unknown>) {
  return text(row.buyer_sku_code) || text(row.buyerSkuCode);
}

function rowActive(row: Record<string, unknown>) {
  const closed = (value: unknown) => value === false || value === 0 || value === "0" || String(value).trim().toLowerCase() === "false";
  return !closed(row.buyer_product_status) && !closed(row.seller_product_status);
}

function extractRows(body: unknown): Record<string, unknown>[] {
  if (Array.isArray(body)) return body.filter((row): row is Record<string, unknown> => Boolean(row) && typeof row === "object" && !Array.isArray(row) && Boolean(rowSku(row as Record<string, unknown>) || text((row as Record<string, unknown>).product_name)));
  if (!body || typeof body !== "object") return [];
  const record = body as Record<string, unknown>;
  for (const key of ["data", "pricelist", "price_list", "list"]) {
    const nested = extractRows(record[key]);
    if (nested.length > 0) return nested;
  }
  return [];
}

function listMessage(body: unknown) {
  if (!body || typeof body !== "object") return "";
  const record = body as Record<string, unknown>;
  const inner = record.data && typeof record.data === "object" && !Array.isArray(record.data) ? record.data as Record<string, unknown> : {};
  return text(record.message) || text(inner.message);
}

async function loadPriceList(kind: DigiKind) {
  const config = digiflazzConfig();
  const sign = digiflazzSign(config.username, config.apiKey, "pricelist");
  const payload = await postDigi("/price-list", { cmd: kind === "prepaid" ? "prepaid" : "pasca", username: config.username, sign });
  return { rows: extractRows(payload), message: listMessage(payload) };
}

function priceLimited(message: string) {
  return /limitasi|rate limit|too many|terlalu banyak/i.test(message);
}

async function priceRows(kind: DigiKind) {
  const bucket = priceBuckets[kind];
  if (bucket.rows.length > 0 && Date.now() - bucket.at < PRICE_TTL_MS) {
    return { rows: bucket.rows, message: bucket.message };
  }
  if (Date.now() < bucket.cooldownUntil) {
    return { rows: bucket.rows, message: bucket.message || "Daftar harga DigiFlazz sedang dibatasi. Coba lagi beberapa saat." };
  }
  const current = priceFlights.get(kind);
  if (current) return current;
  const flight = (async () => {
    try {
      console.log(`[pricelist] ambil ${kind}`);
      const loaded = await loadPriceList(kind);
      if (loaded.rows.length > 0) {
        bucket.at = Date.now();
        bucket.rows = loaded.rows;
        bucket.message = loaded.message;
        bucket.cooldownUntil = 0;
        return { rows: bucket.rows, message: bucket.message };
      }
      bucket.cooldownUntil = Date.now() + PRICE_COOLDOWN_MS;
      bucket.message = loaded.message || bucket.message || "Daftar harga DigiFlazz tidak dapat dibaca.";
      if (priceLimited(bucket.message)) console.log(`[pricelist] ${kind} dibatasi, permintaan berikut memakai cache`);
      return { rows: bucket.rows, message: bucket.message };
    } catch (error) {
      bucket.cooldownUntil = Date.now() + PRICE_COOLDOWN_MS;
      if (!bucket.message) bucket.message = "Daftar harga DigiFlazz tidak dapat dihubungi.";
      const detail = error instanceof Error ? error.message : "gagal";
      console.log(`[pricelist] ${kind} gagal ${detail.replace(/\s+/g, " ").slice(0, 120)}`);
      return { rows: bucket.rows, message: bucket.message };
    }
  })();
  priceFlights.set(kind, flight);
  try {
    return await flight;
  } finally {
    if (priceFlights.get(kind) === flight) priceFlights.delete(kind);
  }
}

function plnAmount(sku: string) {
  const match = sku.toLowerCase().match(/^pln(\d+)(b)?$/);
  return match ? Number(match[1]) * 1000 : 0;
}

function mentionsAmount(row: Record<string, unknown>, amount: number) {
  const raw = `${text(row.product_name)} ${text(row.desc)} ${rowSku(row)}`.toLowerCase();
  const full = String(amount);
  const grouped = full.replace(/\B(?=(\d{3})+(?!\d))/g, ".");
  if (raw.includes(full) || raw.includes(grouped) || foldLabel(raw).includes(foldLabel(grouped))) return true;
  const price = money(row.price);
  return price > 0 && Math.abs(price - amount) <= Math.max(2500, Math.round(amount * 0.08));
}

function postpaidPlnRequest(sku: string, category: string, product: string) {
  const blob = foldLabel(`${category} ${product} ${sku}`);
  if (blob.includes("token") || /^pln\d/.test(sku.trim().toLowerCase())) return false;
  if (!blob.includes("pln") && !sku.trim().toLowerCase().startsWith("pln")) return false;
  return blob.includes("pasca") || blob.includes("postpaid") || blob.includes("nontaglis") || sku.trim().toLowerCase() === "pln";
}

function postpaidPlnRow(row: Record<string, unknown>, nontaglis: boolean) {
  const code = rowSku(row).toLowerCase();
  const blob = foldLabel(`${text(row.brand)} ${text(row.category)} ${text(row.product_name)} ${code} ${text(row.desc)} ${text(row.seller_name)} ${text(row.seller)}`);
  if (/token|prepaid/.test(blob) || /^pln\d/.test(code) || code.endsWith("b")) return false;
  if (!blob.includes("pln") && code !== "pln" && code !== "bplndy") return false;
  if (nontaglis) return blob.includes("nontaglis") || code.includes("nontaglis");
  return blob.includes("pasca") || blob.includes("postpaid") || blob.includes("tagihan") || code === "pln" || code === "bplndy";
}

function sellerText(row: Record<string, unknown>) {
  return foldLabel(`${text(row.seller_name)} ${text(row.seller)} ${text(row.desc)} ${rowSku(row)} ${text(row.product_name)}`).replace(/\s+/g, "");
}

function plnPostpaidHints() {
  const sellers = (process.env.DIGIFLAZZ_PLN_POSTPAID_SELLER || "")
    .split(/[,;]+/)
    .map((item) => foldLabel(item).replace(/\s+/g, ""))
    .filter(Boolean);
  const codes = (process.env.DIGIFLAZZ_PLN_POSTPAID_CODE || "")
    .split(/[,;\s]+/)
    .map((item) => item.trim().toLowerCase())
    .filter(Boolean);
  return { sellers, codes };
}

function preferredPlnPostpaid(rows: Record<string, unknown>[]) {
  const hints = plnPostpaidHints();
  if (hints.sellers.length === 0 && hints.codes.length === 0) return undefined;
  const ranked = rows.flatMap((row) => {
    const seller = sellerText(row);
    const code = rowSku(row).toLowerCase();
    const sellerRank = hints.sellers.findIndex((item) => seller.includes(item));
    const hinted = hints.codes.findIndex((item) => code === item || (item.length > 4 && seller.includes(item)));
    let score = 0;
    if (sellerRank >= 0) score += (hints.sellers.length - sellerRank) * 100;
    if (hinted >= 0) score += 40 - hinted;
    return score > 0 ? [{ row, score }] : [];
  }).sort((left, right) => right.score - left.score);
  return ranked[0]?.row;
}

export function selectPriceRow(rows: Record<string, unknown>[], sku: string, category: string, product: string) {
  const wanted = sku.trim().toLowerCase();
  const active = rows.filter(rowActive);
  const pool = active.length > 0 ? active : [];
  if (postpaidPlnRequest(wanted, category, product)) {
    const nontaglis = foldLabel(`${category} ${product} ${wanted}`).includes("nontaglis");
    const pascaRows = pool.filter((row) => postpaidPlnRow(row, nontaglis));
    const preferred = preferredPlnPostpaid(pascaRows) || pascaRows.find((row) => rowSku(row).toLowerCase() === wanted) || pascaRows[0];
    if (preferred) return preferred;
  }
  const exact = pool.find((row) => rowSku(row).toLowerCase() === wanted);
  if (exact) return exact;
  const amount = plnAmount(wanted);
  if (amount > 0) {
    const variantB = wanted.endsWith("b");
    const candidates = pool.filter((row) => {
      const code = rowSku(row).toLowerCase();
      const parsed = code.match(/^pln(\d+)(b)?$/);
      if (parsed && Number(parsed[1]) * 1000 === amount) return true;
      const brand = foldLabel(`${text(row.brand)} ${text(row.category)} ${text(row.product_name)}`);
      return brand.includes("pln") && mentionsAmount(row, amount);
    });
    const sameVariant = candidates.find((row) => rowSku(row).toLowerCase().endsWith("b") === variantB);
    if (sameVariant) return sameVariant;
    if (!variantB) return candidates.find((row) => !rowSku(row).toLowerCase().endsWith("b")) ?? null;
    return candidates[0] ?? null;
  }
  let best: { row: Record<string, unknown>; score: number } | null = null;
  for (const row of pool) {
    if (!wanted.endsWith("b") && rowSku(row).toLowerCase().endsWith("b")) continue;
    const score = priceScore(row, product || sku, category);
    if (score >= 60 && (!best || score > best.score)) best = { row, score };
  }
  return best?.row ?? null;
}

function compact(value: string) {
  return foldLabel(value).replace(/[^a-z0-9]+/g, "");
}

function priceScore(row: Record<string, unknown>, product: string, category: string) {
  const sku = compact(text(row.buyer_sku_code));
  const name = foldLabel(text(row.product_name));
  const brand = foldLabel(text(row.brand));
  const rowCategory = foldLabel(text(row.category));
  const productKey = foldLabel(product);
  const categoryKey = foldLabel(category);
  const productCode = compact(product);
  if (!productKey && !productCode) return 0;
  if (productCode && sku === productCode) return 100;
  if (productKey && (name === productKey || foldLabel(`${brand} ${name}`) === productKey)) return 90;
  let score = 0;
  if (productKey && name.includes(productKey)) score += 60;
  if (productCode && sku && (sku.includes(productCode) || productCode.includes(sku))) score += 25;
  if (brand && productKey.includes(brand)) score += 15;
  if (categoryKey && (rowCategory.includes(categoryKey) || brand.includes(categoryKey) || name.includes(categoryKey))) score += 10;
  return score;
}

export async function resolveBuyerSku(kind: DigiKind, category: string, product: string, explicit = "") {
  const given = explicit.trim();
  const mapped = findCatalogItem(category, product);
  const preferred = /^[A-Za-z0-9._-]{1,64}$/.test(given) ? given : mapped?.sku || "";
  if (preferred || !digiflazzReady()) return preferred;
  try {
    const primary = await priceRows(kind);
    const live = selectPriceRow(primary.rows, preferred, category, product);
    if (live) return rowSku(live);
    if (primary.rows.length === 0) return preferred;
    const alternate = await priceRows(kind === "prepaid" ? "postpaid" : "prepaid");
    const other = selectPriceRow(alternate.rows, preferred, category, product);
    return other ? rowSku(other) : preferred;
  } catch {
    return preferred;
  }
}

function isPlnPrepaid(input: { kind: DigiKind; sku: string; category?: string; product?: string }) {
  if (input.kind !== "prepaid") return false;
  if ((input.category || "").trim().toLowerCase() === "pln") return true;
  return /^pln\d/i.test(input.sku.trim());
}

function plnPower(value: string) {
  const match = value.match(/^([A-Za-z0-9]+)\s*\/\s*0*(\d+)$/);
  return match ? `${match[1]} / ${match[2]} VA` : value;
}

async function plnSubscriber(customerNumber: string) {
  const config = digiflazzConfig();
  const customerNo = customerNumber.replace(/\D/g, "") || customerNumber.trim();
  const data = await postDigi("/inquiry-pln", {
    username: config.username,
    customer_no: customerNo,
    sign: digiflazzSign(config.username, config.apiKey, customerNo),
  }, 8_000);
  const message = text(data.message);
  const status = text(data.status);
  const rc = text(data.rc);
  return {
    name: customerNameFrom(data),
    period: plnPower(text(data.segment_power)),
    outcome: status || rc || message ? mapDigiOutcome(status, rc, message) : "failed" as DigiOutcome,
    message,
    rc,
  };
}

export async function inquireDigiflazz(input: { kind: DigiKind; sku: string; customerNumber: string; refId: string; category?: string; product?: string }): Promise<DigiQuote> {
  if (input.kind === "prepaid") {
    const listed = await priceRows("prepaid");
    const match = selectPriceRow(listed.rows, input.sku, input.category || "", input.product || "");
    if (!match) {
      const message = listed.rows.length === 0
        ? (listed.message || "Daftar harga DigiFlazz tidak dapat dibaca. Coba lagi beberapa saat.")
        : `Produk ${input.sku || input.product || "ini"} belum aktif di daftar harga DigiFlazz.`;
      return { outcome: "failed", message, refId: input.refId, sku: input.sku, customerName: "", customerNumber: input.customerNumber, period: "", amount: 0, denda: 0, adminFee: 0, total: 0, providerCost: 0, sn: "" };
    }
    const sku = rowSku(match) || input.sku;
    const price = money(match.price);
    const face = faceValue(input.product || "") || faceValue(text(match.product_name));
    const amount = face > 0 ? face : price;
    let customerName = "";
    let period = "";
    if (isPlnPrepaid(input)) {
      try {
        const subscriber = await plnSubscriber(input.customerNumber);
        customerName = subscriber.name;
        period = subscriber.period;
        if (!customerName && subscriber.rc !== "86" && subscriber.outcome !== "success" && subscriber.outcome !== "pending") {
          return { outcome: subscriber.outcome === "not_found" ? "not_found" : "failed", message: subscriber.message || "Nomor meter PLN tidak ditemukan.", refId: input.refId, sku, customerName: "", customerNumber: input.customerNumber, period: "", amount: 0, denda: 0, adminFee: 0, total: 0, providerCost: 0, sn: "" };
        }
      } catch {
        customerName = "";
      }
    }
    return {
      outcome: "success",
      message: text(match.product_name) || "Produk siap dibayar.",
      refId: input.refId,
      sku,
      customerName,
      customerNumber: input.customerNumber,
      period,
      amount,
      denda: 0,
      adminFee: 0,
      total: amount,
      providerCost: price,
      sn: "",
    };
  }
  const data = await postDigi("/transaction", signedTransaction(input.refId, input.sku, input.customerNumber, "inq-pasca", true), 8_000);
  return quoteFrom(data, input);
}

export async function payDigiflazz(input: { kind: DigiKind; sku: string; customerNumber: string; refId: string }) {
  const commands = input.kind === "postpaid" ? "pay-pasca" : undefined;
  const data = await postDigi("/transaction", signedTransaction(input.refId, input.sku, input.customerNumber, commands), 35_000);
  return quoteFrom(data, input);
}

export async function statusDigiflazz(input: { kind: DigiKind; sku: string; customerNumber: string; refId: string }) {
  const commands = input.kind === "postpaid" ? "status-pasca" : undefined;
  const data = await postDigi("/transaction", signedTransaction(input.refId, input.sku, input.customerNumber, commands), 25_000);
  return quoteFrom(data, input);
}

const SERIAL_KEYS = ["sn", "serial_number", "token", "pin", "voucher", "nomor_token", "kode_token", "stroom", "no_token", "token_number"];
const STATUS_WORD = /^(sukses|success|pending|proses|process|gagal|failed|ok|berhasil)$/i;

function serialBlob(data: Record<string, unknown>) {
  const desc = objectOf(data.desc) ?? {};
  const values = [data, desc].flatMap((row) => SERIAL_KEYS.map((key) => scalar(row[key])));
  values.push(scalar(data.message));
  return values.filter(Boolean).join(" / ");
}

function tokenSources(value: string) {
  const trimmed = value.trim();
  if (!trimmed) return [] as string[];
  const parts = trimmed.split("/").map((part) => part.trim()).filter(Boolean);
  return parts.length > 1 ? parts : [trimmed];
}

function formatGroupedToken(digits: string) {
  if (digits.length < 16 || digits.length > 24) return "";
  return digits.replace(/(\d{4})(?=\d)/g, "$1-").replace(/-$/, "");
}

function formatSerial(value: string) {
  const compact = value.replace(/\s+/g, "").trim();
  if (!compact || STATUS_WORD.test(compact) || /^MN[a-f0-9]{16,}$/i.test(compact)) return "";
  const digits = compact.replace(/\D/g, "");
  const grouped = formatGroupedToken(digits);
  const extra = compact.replace(/-/g, "").length - digits.length;
  if (grouped && extra <= 8) return grouped;
  if (digits.length < 4) return "";
  if (compact.length >= 4 && compact.length <= 48 && /^[A-Za-z0-9][A-Za-z0-9._:-]*$/.test(compact)) return compact;
  return "";
}

function isPlnToken(value: string) {
  const digits = value.replace(/\D/g, "");
  return digits.length >= 16 && digits.length <= 24;
}

export function displayToken(...parts: string[]) {
  const sources = parts.flatMap(tokenSources);
  if (sources.length === 0) return "";
  const found: string[] = [];
  const push = (value: string) => {
    const serial = formatSerial(value);
    if (!serial) return;
    const digits = serial.replace(/\D/g, "");
    if (found.some((item) => item === serial || (digits.length >= 16 && item.replace(/\D/g, "") === digits))) return;
    found.push(serial);
  };
  for (const source of sources) {
    for (const match of source.match(/\d{4}(?:[-\s]\d{4}){3,5}/g) || []) push(match);
    for (const match of source.match(/\d{16,24}/g) || []) push(match);
    const labeled = source.match(/(?:token|sn|serial(?:\s*number)?|voucher|pin|stroom)\s*[:/#=-]?\s*([A-Za-z0-9][A-Za-z0-9 ._-]{3,64})/i);
    if (labeled) push(labeled[1]);
    push(source);
  }
  const tokens = found.filter(isPlnToken);
  return (tokens.length > 0 ? tokens : found).slice(0, 2).join(" / ");
}

export function callbackRef(body: Record<string, unknown>) {
  return callbackKeys(body)[0] || "";
}

export function callbackKeys(body: Record<string, unknown>) {
  const data = payloadOf(body);
  const keys = [data.ref_id, data.buyer_tx_id, data.trx_id, body.ref_id, body.buyer_tx_id, body.trx_id].map(scalar).filter(Boolean);
  return [...new Set(keys)];
}
