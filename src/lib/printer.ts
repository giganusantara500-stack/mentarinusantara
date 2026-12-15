import { holdScreenLock } from "./auth";
import { receiptSheets } from "./billQueue";
import { keepMeter, meterReading } from "./meterReading";

export const PRINT_FORMATS = ["INKJET", "INKJET-SUMMARY", "TERMAL", "STRUK/4", "STRUK/3", "STRUK/3T-HALF", "STRUK/2", "STRUK/2T", "STRUK/2T-HALF"] as const;
export const PRINT_KINDS = [
  { id: "tinta", label: "Printer Tinta" },
  { id: "dotmatrix", label: "Dotmatrix / Termal" },
  { id: "pdf", label: "PDF" },
] as const;
export const PRINTER_PRESETS = ["EPSON LX-300+II ESC/P", "EPSON LX-310 ESC/P", "EPSON LQ-310 ESC/P", "Printer Windows"];

export type PrintFormat = (typeof PRINT_FORMATS)[number];
export type PrintKind = (typeof PRINT_KINDS)[number]["id"];

export interface PrinterSettings {
  printer: string;
  kind: PrintKind;
  format: PrintFormat;
}

export interface ReceiptBill {
  id: string;
  name: string;
  product: string;
  period: string;
  tagihan: number;
  admin: number;
  total: number;
  denda?: number;
  sn?: string;
  ref?: string;
  at?: string;
  tarif?: string;
  daya?: string;
  stand?: string;
  meter?: string;
  idpel?: string;
  kwh?: string;
  detail?: string;
  officer?: string;
}

const DEFAULTS: PrinterSettings = {
  printer: "EPSON LX-300+II ESC/P",
  kind: "dotmatrix",
  format: "STRUK/4",
};

const SEGI_W = 36;
const STRUK_W = 74;
const A4_QUARTER_MM = 74.25;

function storageKey(loketCode: string) {
  return `mentari-printer-setting:${loketCode || "loket"}`;
}

function parsePrinterSettings(raw: string | null): PrinterSettings {
  if (!raw) return { ...DEFAULTS };
  try {
    const parsed = JSON.parse(raw) as Partial<PrinterSettings>;
    const format = PRINT_FORMATS.includes(parsed.format as PrintFormat) ? parsed.format as PrintFormat : DEFAULTS.format;
    const kind = PRINT_KINDS.some((item) => item.id === parsed.kind) ? parsed.kind as PrintKind : DEFAULTS.kind;
    return { printer: parsed.printer?.trim() || DEFAULTS.printer, kind, format };
  } catch {
    return { ...DEFAULTS };
  }
}

export function loadPrinterSettings(loketCode: string): PrinterSettings {
  try {
    const code = loketCode || "loket";
    const key = storageKey(code);
    let raw = localStorage.getItem(key);
    if (!raw && code !== "loket") {
      raw = localStorage.getItem(storageKey("loket"));
      if (raw) localStorage.setItem(key, raw);
    }
    return parsePrinterSettings(raw);
  } catch {
    return { ...DEFAULTS };
  }
}

export function savePrinterSettings(loketCode: string, settings: PrinterSettings) {
  localStorage.setItem(storageKey(loketCode), JSON.stringify(settings));
}

export function printsDirect(settings: PrinterSettings) {
  return settings.kind === "dotmatrix";
}

export function formatForKind(kind: PrintKind, format: PrintFormat): PrintFormat {
  if (kind === "dotmatrix" && (format === "INKJET" || format === "INKJET-SUMMARY")) return "STRUK/4";
  return format;
}

export function settingsForPrint(settings: PrinterSettings): PrinterSettings {
  if (settings.kind === "dotmatrix") return { ...settings, format: "STRUK/4" };
  return settings;
}

interface SheetSpec {
  rows: number;
  lines: number;
  bandMm: number;
  formW: number;
  pair: boolean;
  width: number;
  segi: number;
  gap: number;
  summary: boolean;
  paper: string;
}

function sheetSpec(format: PrintFormat): SheetSpec {
  if (format === "STRUK/4") return { rows: 4, lines: 16, bandMm: A4_QUARTER_MM, formW: 210, pair: true, width: 50, segi: 24, gap: 1, summary: false, paper: "210mm 74.25mm" };
  if (format === "STRUK/3") return { rows: 3, lines: 18, bandMm: 99, formW: 210, pair: true, width: STRUK_W, segi: SEGI_W, gap: 2, summary: false, paper: "210mm 99mm" };
  if (format === "STRUK/3T-HALF") return { rows: 3, lines: 12, bandMm: 49.5, formW: 210, pair: true, width: STRUK_W, segi: SEGI_W, gap: 2, summary: false, paper: "210mm 49.5mm" };
  if (format === "STRUK/2") return { rows: 2, lines: 28, bandMm: 148.5, formW: 210, pair: true, width: STRUK_W, segi: SEGI_W, gap: 2, summary: false, paper: "210mm 148.5mm" };
  if (format === "STRUK/2T") return { rows: 2, lines: 24, bandMm: 148.5, formW: 210, pair: true, width: STRUK_W, segi: SEGI_W, gap: 2, summary: false, paper: "210mm 148.5mm" };
  if (format === "STRUK/2T-HALF") return { rows: 2, lines: 16, bandMm: A4_QUARTER_MM, formW: 210, pair: true, width: 50, segi: 24, gap: 1, summary: false, paper: "210mm 74.25mm" };
  if (format === "TERMAL") return { rows: 1, lines: 24, bandMm: 96, formW: 80, pair: false, width: 32, segi: 0, gap: 0, summary: false, paper: "80mm 96mm" };
  if (format === "INKJET-SUMMARY") return { rows: 1, lines: 48, bandMm: 270, formW: 210, pair: false, width: 72, segi: 0, gap: 0, summary: true, paper: "A4 portrait" };
  return { rows: 1, lines: 36, bandMm: 270, formW: 210, pair: false, width: 72, segi: 0, gap: 0, summary: false, paper: "A4 portrait" };
}

function plain(value: string) {
  return value.replace(/\u00a0/g, " ").replace(/\s+/g, " ").trim();
}

function clip(value: string, width: number) {
  const text = plain(value);
  return text.length > width ? text.slice(0, width) : text;
}

function rupiah(amount: number) {
  const value = Math.abs(Math.round(amount || 0));
  const body = String(value).replace(/\B(?=(\d{3})+(?!\d))/g, ".");
  return `${amount < 0 ? "-" : ""}Rp${body}`;
}

function clock(at?: string) {
  const date = at ? new Date(at) : new Date();
  if (Number.isNaN(date.getTime())) return clip(at || "", 20);
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone: "Asia/Jakarta",
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).formatToParts(date);
  const pick = (type: string) => parts.find((part) => part.type === type)?.value || "";
  return `${pick("day")}/${pick("month")}/${pick("year")} ${pick("hour")}:${pick("minute")}`;
}

function center(text: string, width: number) {
  const value = clip(text, width);
  const pad = Math.floor((width - value.length) / 2);
  return `${" ".repeat(pad)}${value}`.padEnd(width).slice(0, width);
}

function rule(width: number, char = "-") {
  return char.repeat(width);
}

function field(label: string, value: string, labelWidth: number, width: number) {
  const head = `${clip(label, labelWidth).padEnd(labelWidth)}: `;
  const room = Math.max(0, width - head.length);
  return `${head}${clip(value || "-", room)}`.padEnd(width).slice(0, width);
}

function fit(lines: string[], count: number, width: number) {
  const next = lines.map((line) => line.padEnd(width).slice(0, width));
  while (next.length < count) next.push(" ".repeat(width));
  return next.slice(0, count);
}

function squeeze(lines: string[], count: number, width: number) {
  const next = [...lines];
  while (next.length > count) {
    let blank = -1;
    for (let index = next.length - 3; index > 0; index -= 1) {
      if (!plain(next[index] || "")) {
        blank = index;
        break;
      }
    }
    if (blank < 0) break;
    next.splice(blank, 1);
  }
  return fit(next, count, width);
}

type SlipKind = "pln-post" | "pln-token" | "pln-nontaglis" | "pdam" | "prepaid" | "bill";

function tokenDigits(sn: string) {
  const text = plain(sn);
  const exact = text.match(/(?<!\d)\d{20}(?!\d)/);
  if (exact) return exact[0];
  const grouped = text.match(/(?<!\d)(?:\d{4}[\s-]?){4}\d{4}(?!\d)/);
  if (grouped) return grouped[0].replace(/\D/g, "");
  const block = text.match(/(?<!\d)\d{16,24}(?!\d)/);
  return block ? block[0] : "";
}

function slipKind(product: string, sn = ""): SlipKind {
  const name = product.toUpperCase();
  const tokenSn = Boolean(tokenDigits(sn));
  const postpaid = /\bPOST\s?PAID\b|\bPASCABAYAR\b/.test(name) && !tokenSn;
  const otherPrepaid = /PULSA|PAKET\s*DATA|PDAM|\bAIR\b|\bGAME\b|GOPAY|SHOPEE|LINK.?AJA|\bOVO\b|\bDANA\b|E-?MONEY|E-?WALLET/.test(name);
  const pln = /PLN|LISTRIK|PLNPRAH/.test(name);
  const tokenWord = /TOKEN|PRABAYAR|PREPAID|VOUCHER|PLNPRAH/.test(name);
  if (/NON\s?TAGLIS/.test(name)) return "pln-nontaglis";
  if (!postpaid && pln && tokenWord && !otherPrepaid) return "pln-token";
  if (!postpaid && tokenSn && (pln || /\bTOKEN\b|PRABAYAR|PLNPRAH/.test(name)) && !otherPrepaid) return "pln-token";
  if (/PDAM|\bAIR\b/.test(name)) return "pdam";
  if (!postpaid && /PULSA|PAKET\s*DATA|VOUCHER|E-?MONEY|E-?WALLET|GOPAY|\bDANA\b|\bOVO\b|SHOPEE|LINK.?AJA|\bGAME\b/.test(name)) return "prepaid";
  if (pln || (postpaid && !/TELKOM|INDOSAT|\bXL\b|THREE|SMARTFREN|TELCO|HALO|BPJS|\bGAS\b|PBB|INTERNET|\bTV\b/.test(name))) return "pln-post";
  return "bill";
}

function digitId(value: string) {
  const raw = plain(value).replace(/\s+/g, "");
  return /^\d{10,16}$/.test(raw) ? raw : "";
}

function formatKwh(value: string) {
  const raw = plain(value).replace(/kwh/i, "").replace(/\s+/g, "");
  if (!raw || raw === "-") return "";
  const normalized = raw.replace(",", ".");
  if (!/^\d+(?:\.\d+)?$/.test(normalized)) return "";
  const amount = Number(normalized);
  if (!(amount > 0 && amount < 100000)) return "";
  return Number.isInteger(amount) ? String(amount) : amount.toFixed(2).replace(".", ",");
}

function enrichReceipt(bill: ReceiptBill): ReceiptBill {
  if (slipKind(bill.product, bill.sn) !== "pln-token") return bill;
  const text = [bill.detail, bill.product, bill.period, bill.stand, bill.tarif, bill.daya, bill.kwh, bill.meter, bill.idpel, bill.id].filter(Boolean).join("\n");
  const labeledId = digitId(/IDPEL\s*[:：]\s*(\d{10,13})/i.exec(text)?.[1] || "");
  const fieldId = digitId(bill.idpel || "");
  const labeledMeter = digitId(/NOMOR\s*METER\s*[:：]\s*(\d{10,13})/i.exec(text)?.[1] || /NO\.?\s*METER\s*[:：]\s*(\d{10,13})/i.exec(text)?.[1] || "");
  const pool = new Set<string>();
  for (const match of `${text}\n${bill.sn || ""}`.matchAll(/(?<!\d)(\d{10,13})(?!\d)/g)) pool.add(match[1]);
  let idpel = labeledId || (fieldId.length === 12 ? fieldId : "");
  let meter = labeledMeter || (digitId(bill.meter || "").length === 11 ? digitId(bill.meter || "") : "") || (digitId(bill.stand || "").length === 11 ? digitId(bill.stand || "") : "");
  if (!idpel) idpel = [...pool].find((item) => item.length === 12) || "";
  if (!meter || meter === idpel) meter = [...pool].find((item) => item.length === 11 && item !== idpel) || "";
  if (!idpel) {
    const typed = digitId(bill.id || "");
    if (typed.length === 12 && typed !== meter) idpel = typed;
    else if (!meter && typed.length === 11) meter = typed;
  }
  if (idpel && meter === idpel) meter = "";
  if (idpel === meter) meter = "";
  const labeledKwh = /(?:JML\.?\s*|JUMLAH\s+|TOTAL\s+)?KWH\s*[:：.=]?\s*([0-9]+(?:[.,][0-9]+)?)/i.exec(text)?.[1] || "";
  const labeledPower = /TARIF\s*\/?\s*DAYA\s*[:：]\s*([^\r\n]+)/i.exec(text)?.[1] || "";
  const kwh = formatKwh(bill.kwh || "") || formatKwh(labeledKwh) || formatKwh(kwhFromText(text, bill.sn || ""));
  const power = labeledPower ? formatTariff(labeledPower, "") : "";
  return {
    ...bill,
    id: idpel || bill.id,
    idpel: idpel || undefined,
    meter: meter || undefined,
    kwh: kwh || undefined,
    tarif: plain(bill.tarif || "") || (power.includes("/") ? power.split("/")[0] : bill.tarif),
    daya: plain(bill.daya || "") || (power.includes("/") ? power.split("/")[1]?.replace(/VA/i, "").trim() : bill.daya),
  };
}

function billForSlip(bill: ReceiptBill): ReceiptBill {
  const ready = enrichReceipt(bill);
  const kind = slipKind(ready.product, ready.sn);
  if (kind === "pln-token" || kind === "prepaid") return ready;
  return { ...ready, sn: "" };
}

function titleOf(kind: SlipKind, product: string) {
  if (kind === "pln-post") return "STRUK PEMBAYARAN TAGIHAN LISTRIK";
  if (kind === "pln-token") return "STRUK PEMBELIAN TOKEN LISTRIK";
  if (kind === "pln-nontaglis") return "STRUK PEMBAYARAN NONTAGLIS";
  if (kind === "pdam") return "STRUK PEMBAYARAN TAGIHAN PDAM";
  if (kind === "prepaid") return `STRUK PEMBELIAN ${product.toUpperCase()}`;
  return `STRUK PEMBAYARAN ${product.toUpperCase()}`.trim();
}

function formatTariff(tarif: string, daya: string) {
  const blob = [plain(tarif), plain(daya)].filter(Boolean).join(" ");
  const match = blob.match(/([A-Za-z]\d[A-Za-z0-9]{0,2})\s*[/\-]?\s*0*(\d{2,6})\s*(VA)?/i);
  if (match) return `${match[1].toUpperCase()}/${match[2]} VA`;
  return blob.toUpperCase();
}

function plnFacts(bill: ReceiptBill) {
  const read = keepMeter({ tarif: bill.tarif, daya: bill.daya, stand: bill.stand }, meterReading(bill));
  let tarif = plain(read.tarif);
  let daya = plain(read.daya);
  let stand = plain(read.stand).replace(/\s+/g, "");
  const chunks = (bill.period || "").split(/[·|]/).map((part) => plain(part)).filter(Boolean);
  for (const chunk of chunks) {
    if (!stand) {
      const found = chunk.match(/(\d{4,10})\s*-\s*(\d{4,10})/);
      if (found) stand = `${found[1]}-${found[2]}`;
    }
    if (!tarif || !daya) {
      const power = chunk.match(/([A-Za-z]\d[A-Za-z0-9]{0,2})\s*[/\-]\s*0*(\d{2,6})\s*(VA)?/i);
      if (power) {
        if (!tarif) tarif = power[1];
        if (!daya) daya = power[2];
      }
    }
  }
  const monthParts = chunks.filter((chunk) => {
    const tight = chunk.replace(/\s+/g, "");
    if (stand && tight === stand) return false;
    if (/VA\b/i.test(chunk) && /[A-Za-z]\d/.test(chunk)) return false;
    if (/lembar/i.test(chunk)) return false;
    return true;
  });
  return {
    tariff: formatTariff(tarif, daya) || "-",
    stand: stand || "-",
    month: monthParts.join(", ") || plain(bill.period || "") || "-",
  };
}

function pairFields(leftLabel: string, leftValue: string, rightLabel: string, rightValue: string, width: number) {
  const rightW = Math.min(22, Math.max(18, Math.floor(width * 0.44)));
  const leftW = width - rightW;
  const left = field(leftLabel, leftValue, Math.min(11, Math.max(1, leftW - 2)), leftW);
  const right = rightLabel ? field(rightLabel, rightValue, Math.min(10, Math.max(1, rightW - 2)), rightW) : "";
  return `${left}${right}`.slice(0, width);
}

function shrinkStand(value: string, room: number) {
  let shown = value;
  const parts = shown.split("-");
  if (parts.length === 2) {
    let [left, right] = parts;
    const trimOne = () => {
      if (/^0\d/.test(left) && left.length >= right.length) left = left.slice(1);
      else if (/^0\d/.test(right)) right = right.slice(1);
      else if (/^0\d/.test(left)) left = left.slice(1);
      else return false;
      return true;
    };
    while (`${left}-${right}`.length > room && trimOne()) { /* angka stand tetap utuh */ }
    shown = `${left}-${right}`;
  }
  return clip(shown, Math.max(1, room));
}

function plnTopRows(width: number, idpel: string, month: string, tariff: string, stand: string, denda = "", name = "") {
  const id = (plain(idpel) || "-").toUpperCase();
  const bl = (plain(month) || "-").toUpperCase();
  let tf = (plain(tariff) || "-").toUpperCase().replace(/\s+/g, "");
  let st = (plain(stand) || "-").toUpperCase().replace(/\s+/g, "");
  const gutter = width >= 40 ? 1 : 0;
  const tfLabel = "TARIF/DAYA: ";
  const idLabel = "IDPEL: ";
  const standLabel = "STAND METER: ";
  const monthLabel = "BL/TH: ";
  const fixed = tfLabel.length + gutter + standLabel.length;
  if (fixed + 4 < width && tf.length > width - fixed - 4) tf = clip(tf, Math.max(4, width - fixed - 4));
  let leftW = tfLabel.length + tf.length + gutter;
  const idBody = `${idLabel}${id}`;
  const idNeed = idLabel.length + Math.min(id.length, 12);
  if (leftW < idNeed) leftW = idNeed + gutter;
  const tariffBody = `${tfLabel}${tf}`;
  const bare = st.split("-").map((part) => part.replace(/^0+(?=\d)/, "") || "0").join("-");
  const minStart = Math.max(tariffBody.length + 1, idBody.length + 1);
  const fitStart = Math.max(minStart, width - (standLabel.length + bare.length));
  const underB = leftW + "STAND ".length;
  const start = Math.min(Math.max(underB, minStart), fitStart, Math.max(minStart, width - monthLabel.length - 1));
  const tariffShown = tariffBody.length >= start ? tariffBody.slice(0, Math.max(1, start - 1)) : tariffBody;
  st = shrinkStand(st, Math.max(1, width - start - standLabel.length));
  const right = (label: string, value: string) => `${label}${clip(value, Math.max(1, width - start - label.length))}`;
  const idRow = `${idBody.padEnd(start).slice(0, start)}${right(monthLabel, bl)}`.padEnd(width).slice(0, width);
  const standRow = `${tariffShown.padEnd(start).slice(0, start)}${right(standLabel, st)}`.padEnd(width).slice(0, width);
  const rows = [idRow, standRow];
  const fine = plain(denda);
  if (fine && fine !== "0" && fine !== "-" && fine !== "Rp0") {
    const namaLine = field("NAMA", name, 11, width);
    const dendaText = right("DENDA: ", fine);
    rows.push(`${namaLine.slice(0, start)}${dendaText}`.padEnd(width).slice(0, width));
  }
  return rows;
}

function colonLines(label: string, value: string, width: number) {
  const head = `${clip(label.toUpperCase(), 11).padEnd(11)}: `;
  const room = Math.max(1, width - head.length);
  const shown = (plain(value) || "-").toUpperCase();
  if (shown.length <= room) return [`${head}${shown}`.padEnd(width).slice(0, width)];
  return [head.padEnd(width).slice(0, width), clip(shown, width).padEnd(width).slice(0, width)];
}

function sideBySide(left: string, right: string, start: number, width: number) {
  const room = Math.max(1, start - 1);
  const shown = left.length > room ? left.slice(0, room) : left;
  return `${shown.padEnd(start).slice(0, start)}${clip(right, Math.max(1, width - start))}`.padEnd(width).slice(0, width);
}

function kwhFromText(text: string, sn = "") {
  const blob = `${text}\n${sn}`;
  const labeled = /(?:JML\.?\s*|JUMLAH\s+|TOTAL\s+)?KWH\s*[:：.=]?\s*([0-9]+(?:[.,][0-9]+)?)/i.exec(blob);
  if (labeled) return labeled[1];
  const trail = /\b([0-9]+(?:[.,][0-9]+)?)\s*KWH\b/i.exec(blob);
  if (trail) return trail[1];
  const slash = /\d{16,24}\s*\/\s*([0-9]+(?:[.,][0-9]{1,2})?)\b/.exec(blob);
  if (!slash) return "";
  const amount = Number(slash[1].replace(",", "."));
  return amount > 0 && amount < 100000 ? slash[1] : "";
}

function prepaidMeter(bill: ReceiptBill) {
  const explicit = digitId(bill.meter || "");
  const idpel = digitId(bill.idpel || "");
  if (explicit && explicit !== idpel) return explicit;
  return "-";
}

function prepaidKwh(bill: ReceiptBill) {
  return formatKwh(bill.kwh || "") || formatKwh(kwhFromText(`${bill.detail || ""}\n${bill.period || ""}\n${bill.product || ""}`, bill.sn || "")) || "-";
}

function tokenDigitLine(sn: string, width: number) {
  const raw = tokenDigits(sn);
  const grouped = raw ? raw.replace(/(.{4})(?=.)/g, "$1 ").trim() : "";
  if (!grouped) return field("TOKEN", "-", 11, width);
  return grouped.padEnd(width).slice(0, width);
}

function tokenLines(sn: string, width: number) {
  const raw = plain(sn).replace(/\s+/g, "");
  if (!raw) return [field("TOKEN/SN", "-", 11, width)];
  const grouped = raw.replace(/(.{4})(?=.)/g, "$1 ").trim();
  const lines = [center("TOKEN/SN", width)];
  let rest = grouped;
  while (rest) {
    lines.push(center(rest.slice(0, width), width));
    rest = rest.slice(width).trim();
  }
  return lines;
}

function wrapCenter(text: string, width: number, maxLen: number) {
  const words = plain(text).toUpperCase().split(/\s+/).filter(Boolean);
  const rows: string[] = [];
  let current = "";
  for (const word of words) {
    const piece = word.length > maxLen ? word.slice(0, maxLen) : word;
    const next = current ? `${current} ${piece}` : piece;
    if (current && next.length > maxLen) {
      rows.push(center(current, width));
      current = piece;
    } else {
      current = next;
    }
  }
  if (current) rows.push(center(current, width));
  return rows.slice(0, 2);
}

function headLines(kind: SlipKind, product: string, width: number) {
  if (kind === "pln-post") return [center("STRUK PEMBAYARAN", width), " ".repeat(width), center("TAGIHAN LISTRIK", width)];
  if (kind === "pln-token") return [center("STRUK PEMBELIAN", width), center("TOKEN LISTRIK", width)];
  if (kind === "pln-nontaglis") return [center("STRUK PEMBAYARAN", width), " ".repeat(width), center("NONTAGLIS", width)];
  const rows = wrapCenter(titleOf(kind, product), width, 24);
  return rows.length > 1 ? rows : [rows[0] || center("STRUK", width), " ".repeat(width)];
}

function officialFooter(kind: SlipKind, width: number, when: string) {
  const lines = kind.startsWith("pln")
    ? [center("PLN menyatakan struk ini", width), center("bukti bayar yang sah.", width), center("Call Center 123", width)]
    : wrapCenter("Struk ini bukti pembayaran yang sah.", width, 24);
  lines.push(center(`[CETAK ASLI] ${when}`, width));
  return lines;
}

function plnAmounts(bill: ReceiptBill) {
  const admin = Math.max(0, Math.round(bill.admin) || 0);
  const denda = Math.max(0, Math.round(bill.denda ?? 0) || 0);
  let total = Math.max(0, Math.round(bill.total) || 0);
  let tagihan = Math.max(0, Math.round(bill.tagihan) || 0);
  if (total <= 0) total = tagihan + admin + denda;
  if (tagihan <= 0 && total > 0) tagihan = Math.max(0, total - admin - denda);
  if (admin > 0 && total > 0 && tagihan >= total) tagihan = Math.max(0, total - admin - denda);
  if (denda > 0 && total === tagihan + admin) total = tagihan + admin + denda;
  return { tagihan, admin, denda, total };
}

function strukLines(bill: ReceiptBill, width: number) {
  bill = billForSlip(bill);
  const kind = slipKind(bill.product, bill.sn);
  const when = clock(bill.at);
  const head = headLines(kind, bill.product, width);
  if (kind === "pln-token") {
    const money = plnAmounts(bill);
    const facts = plnFacts(bill);
    const idpel = (plain(bill.idpel || "") || "-").toUpperCase();
    const meter = prepaidMeter(bill);
    const kwh = prepaidKwh(bill);
    const start = Math.min(29, Math.max(22, width - 21));
    const nominal = money.tagihan;
    const total = nominal + money.admin + money.denda;
    const ref = (plain(bill.ref || "") || "-").toUpperCase();
    return placeOfficer([
      ...head,
      field("IDPEL", idpel, 11, width),
      field("NOMOR METER", meter, 11, width),
      field("NAMA", bill.name, 11, width),
      sideBySide(field("TARIF/DAYA", facts.tariff, 11, start), `JML KWH: ${kwh}`, start, width),
      sideBySide(field("NOMOR REF", ref, 11, start), `ADMIN BANK: ${rupiah(money.admin)}`, start, width),
      sideBySide(field("NOMINAL", rupiah(nominal), 11, start), `TOTAL BAYAR: ${rupiah(total)}`, start, width),
      tokenDigitLine(bill.sn || "", width),
      ...officialFooter(kind, width, when),
    ], bill, width);
  }
  if (kind === "prepaid") {
    return placeOfficer([
      ...head,
      field("IDPEL", bill.id, 11, width),
      field("NAMA", bill.name, 11, width),
      field("PRODUK", bill.product, 11, width),
      field("NOMINAL", rupiah(bill.tagihan), 11, width),
      field("ADMIN", rupiah(bill.admin), 11, width),
      ...(bill.denda ? [field("DENDA", rupiah(bill.denda), 11, width)] : []),
      field("TOTAL BAYAR", rupiah(bill.total), 11, width),
      " ".repeat(width),
      ...tokenLines(bill.sn || "", width),
      " ".repeat(width),
      ...officialFooter(kind, width, when),
    ], bill, width);
  }
  if (kind === "pln-post" || kind === "pln-nontaglis") {
    const facts = plnFacts(bill);
    const money = plnAmounts(bill);
    const fineText = money.denda > 0 ? rupiah(money.denda) : "";
    const rows = [
      ...head,
      ...plnTopRows(width, bill.id, facts.month, facts.tariff, facts.stand, fineText, fineText ? bill.name : ""),
      ...(fineText ? [] : [field("NAMA", bill.name, 11, width)]),
      field("RP TAG", rupiah(money.tagihan), 11, width),
      field("ADMIN BANK", rupiah(money.admin), 11, width),
      field("TOTAL BAYAR", rupiah(money.total), 11, width),
    ];
    rows.push(field("SLS REF", (bill.ref || "-").toUpperCase(), 11, width));
    rows.push(...officialFooter(kind, width, when));
    return placeOfficer(rows, bill, width);
  }
  return placeOfficer([
    ...head,
    field("IDPEL", bill.id, 11, width),
    field("NAMA", bill.name, 11, width),
    field("BL/TH", bill.period || "-", 11, width),
    ...(bill.stand ? [field("STAND METER", bill.stand, 11, width)] : []),
    ...(bill.ref ? [field("SLS REF", bill.ref, 11, width)] : []),
    field("TAGIHAN", rupiah(bill.tagihan), 11, width),
    field("ADM. BANK", rupiah(bill.admin), 11, width),
    ...(bill.denda ? [field("DENDA", rupiah(bill.denda), 11, width)] : []),
    field("TOTAL BYR", rupiah(bill.total), 11, width),
    " ".repeat(width),
    ...officialFooter(kind, width, when),
  ], bill, width);
}

function segiLines(bill: ReceiptBill, width: number) {
  bill = billForSlip(bill);
  const kind = slipKind(bill.product, bill.sn);
  const when = clock(bill.at);
  const product = clip(bill.product.toUpperCase(), width);
  const rows = [
    (kind === "prepaid" || kind === "pln-token" ? "SEGI PEMBELIAN :" : "SEGI PELUNASAN :").padEnd(width).slice(0, width),
    " ".repeat(width),
    product.padEnd(width).slice(0, width),
    field("IDPEL", bill.id, 9, width),
    field("NAMA", bill.name, 9, width),
  ];
  if (kind === "pln-post" || kind === "pln-nontaglis") {
    const facts = plnFacts(bill);
    const money = plnAmounts(bill);
    rows.push(
      ...colonLines("TARIF/DAYA", facts.tariff, width),
      ...colonLines("BL/TH", facts.month, width),
      ...colonLines("STAND METER", facts.stand, width),
      field("SLS REF", (bill.ref || "-").toUpperCase(), 9, width),
      field("RPTAG", rupiah(money.tagihan), 9, width),
    );
  } else if (kind === "pdam" || kind === "bill") {
    rows.push(
      field("BL/TH", bill.period || "-", 9, width),
      ...(bill.stand ? colonLines("STAND METER", bill.stand, width) : []),
      field("SLS REF", bill.ref || "-", 9, width),
      field("RPTAG", rupiah(bill.tagihan), 9, width),
    );
  } else if (kind === "pln-token") {
    rows.push(field("NO METER", bill.meter || "-", 9, width));
    rows.push(field("KWH", bill.kwh || "-", 9, width));
    rows.push(field("NOMINAL", rupiah(bill.tagihan), 9, width));
  } else {
    rows.push(field("NOMINAL", rupiah(bill.tagihan), 9, width));
    if (bill.sn) rows.push(field("TOKEN", clip(bill.sn, width - 12), 9, width));
  }
  const segiMoney = (kind === "pln-post" || kind === "pln-nontaglis") ? plnAmounts(bill) : { admin: bill.admin, total: bill.total };
  rows.push(
    field("ADM. BANK", rupiah(segiMoney.admin), 9, width),
    field("TOTAL BYR", rupiah(segiMoney.total), 9, width),
    " ".repeat(width),
    center("TERIMA KASIH", width),
    center(when, width),
  );
  return placeOfficer(rows, bill, width);
}

let activeOfficer = "";

export function rememberSlipOfficer(profile?: { username?: string | null; full_name?: string | null; loket_code?: string | null } | null, loketCode = "") {
  const code = plain(profile?.loket_code || "") || plain(loketCode);
  activeOfficer = officerMark({
    username: profile?.username,
    full_name: profile?.full_name,
    loket_code: code,
  });
}

function stampOfficer(bill: ReceiptBill): ReceiptBill {
  if (plain(bill.officer || "") || !activeOfficer) return bill;
  return { ...bill, officer: activeOfficer };
}

function placeOfficer(lines: string[], bill: ReceiptBill, width: number) {
  const mark = plain(bill.officer || "");
  if (!mark) return lines;
  const row = center(clip(mark, width), width);
  const blank = lines.findIndex((line, index) => index > 0 && index < lines.length - 1 && !plain(line));
  if (blank >= 0) {
    const next = lines.slice();
    next[blank] = row;
    return next;
  }
  const at = Math.min(2, lines.length);
  return [...lines.slice(0, at), row, ...lines.slice(at)];
}

export function officerMark(profile?: { username?: string | null; full_name?: string | null; loket_code?: string | null } | null) {
  if (!profile) return "";
  const username = plain(profile.username || "");
  const code = plain(profile.loket_code || "");
  const name = plain(profile.full_name || username);
  const words = name.split(/\s+/).filter(Boolean);
  const initials = (words.length >= 2 ? `${words[0]?.[0] || ""}${words[words.length - 1]?.[0] || ""}` : name.replace(/[^A-Za-z]/g, "").slice(0, 2)).toUpperCase();
  const id = (username && !username.includes(" ") ? username : "") || code || username.split(/\s+/)[0] || "";
  return [id, initials].filter(Boolean).join(" / ");
}

function wrapField(label: string, value: string, width: number) {
  const shown = plain(value);
  if (!shown || shown === "-") return [];
  const head = `${label}: `;
  if (head.length + shown.length <= width) return [`${head}${shown}`.padEnd(width).slice(0, width)];
  const rows = [head.trimEnd().padEnd(width).slice(0, width)];
  let rest = shown;
  while (rest) {
    rows.push(rest.slice(0, width).padEnd(width).slice(0, width));
    rest = rest.slice(width);
  }
  return rows;
}

export function officialSlipLines(bill: ReceiptBill) {
  const width = 32;
  const ready = billForSlip(bill);
  const kind = slipKind(ready.product, ready.sn);
  const facts = plnFacts(ready);
  const when = clock(ready.at);
  const lines = [...headLines(kind, ready.product, width)];
  const officer = plain(ready.officer || "");
  if (officer) lines.push(center(officer, width));
  lines.push(...wrapField("IDPEL", ready.idpel || ready.id, width));
  if (ready.meter && ready.meter !== (ready.idpel || ready.id)) lines.push(...wrapField("NO METER", ready.meter, width));
  lines.push(...wrapField("NAMA", ready.name, width));
  lines.push(...wrapField("PRODUK", ready.product, width));
  lines.push(...wrapField("PERIODE", facts.month !== "-" ? facts.month : ready.period, width));
  const stand = plain(ready.stand || "") || (facts.stand !== "-" ? facts.stand : "");
  lines.push(...wrapField("STAND", stand, width));
  const tariff = facts.tariff !== "-" ? facts.tariff : [plain(ready.tarif || ""), plain(ready.daya || "")].filter(Boolean).join("/");
  lines.push(...wrapField("TARIF", tariff, width));
  lines.push(...wrapField("KWH", ready.kwh || "", width));
  lines.push(...wrapField("REF", ready.ref || "", width));
  lines.push(...wrapField("TAGIHAN", rupiah(ready.tagihan), width));
  lines.push(...wrapField("ADMIN", rupiah(ready.admin), width));
  if (ready.denda) lines.push(...wrapField("DENDA", rupiah(ready.denda), width));
  lines.push(...wrapField("TOTAL", rupiah(ready.total), width));
  if (ready.sn) lines.push(...wrapField("TOKEN", ready.sn, width));
  const note = String(ready.detail || "").replace(/\u00a0/g, " ");
  if (note.trim() && !note.trim().startsWith("{") && !note.trim().startsWith("[")) {
    note.split(/\n/).map((line) => plain(line)).filter(Boolean).slice(0, 8).forEach((line) => lines.push(...wrapField("DETAIL", line, width)));
  }
  lines.push(...officialFooter(kind, width, when));
  while (lines.length > 0 && !lines[lines.length - 1].trim()) lines.pop();
  return lines.map((line) => line.padEnd(width).slice(0, width));
}

export function slipText(bill: ReceiptBill, width: number, _loket = "", copy: "STRUK" | "SEGI" = "STRUK") {
  const lines = copy === "SEGI" ? segiLines(bill, width) : strukLines(bill, width);
  return lines.map((line) => line.padEnd(width).slice(0, width)).join("\n");
}

export function summaryText(bills: ReceiptBill[], width: number) {
  const line = rule(width);
  const rows = bills.map((bill, index) => {
    const no = String(index + 1).padStart(2, "0");
    const id = clip(bill.id, 14).padEnd(14);
    const name = clip(bill.name, 18).padEnd(18);
    const money = rupiah(bill.total).padStart(Math.max(8, width - 38));
    return clip(`${no} ${id} ${name} ${money}`, width);
  });
  const total = bills.reduce((sum, bill) => sum + (bill.total || 0), 0);
  const when = clock(bills[0]?.at);
  return [
    center("RINGKASAN STRUK", width),
    center(when, width),
    line,
    ...rows,
    line,
    clip(`TOTAL ${bills.length} LEMBAR${rupiah(total).padStart(Math.max(8, width - 18))}`, width),
  ].map((row) => row.padEnd(width).slice(0, width)).join("\n");
}

export function sampleBill(): ReceiptBill {
  return {
    id: "520591307052",
    name: "PELANGGAN UJI",
    product: "PLN Pascabayar",
    period: "NOV 2026",
    tagihan: 93901,
    admin: 4800,
    total: 98701,
    tarif: "R1",
    daya: "450",
    stand: "00027659-00027766",
    ref: "130705",
    at: new Date().toISOString(),
  };
}

export interface RenderedSlip { customer: string; loket: string }
export interface RenderedReceipts { pair: boolean; rows: number; pages: RenderedSlip[][] }

function quarterBand(spec: SheetSpec) {
  return Math.abs(spec.bandMm - A4_QUARTER_MM) <= 0.3;
}

function fitSlip(lines: string[], spec: SheetSpec, width: number) {
  if (!quarterBand(spec)) return squeeze(lines, spec.lines, width);
  const body = Math.max(8, spec.lines - 2);
  return fit(squeeze(lines, body, width), spec.lines, width);
}

export function renderReceipts(settings: PrinterSettings, bills: ReceiptBill[], _loket = ""): RenderedReceipts {
  const spec = sheetSpec(settings.format);
  const source = bills.length ? bills : [sampleBill()];
  if (spec.summary) {
    return { pair: false, rows: 1, pages: [[{ customer: fit(summaryText(source, spec.width).split("\n"), spec.lines, spec.width).join("\n"), loket: "" }]] };
  }
  if (!spec.pair) {
    return {
      pair: false,
      rows: 1,
      pages: source.map((bill) => [{ customer: fitSlip(strukLines(bill, spec.width), spec, spec.width).join("\n"), loket: "" }]),
    };
  }
  const pages = source.map((bill) => [{
    loket: fitSlip(segiLines(bill, spec.segi), spec, spec.segi).join("\n"),
    customer: fitSlip(strukLines(bill, spec.width), spec, spec.width).join("\n"),
  }]);
  return { pair: true, rows: 1, pages };
}

function escapeHtml(value: string) {
  return value.replace(/&/g, "&amp;").replace(/</g, "&lt;");
}

const PRINT_STYLE_ID = "mentari-slip-style";
const PRINT_ROOT_ID = "mentari-slip-root";

function slipRows(text: string) {
  return text.split("\n").map((line) => `<div class="row">${escapeHtml(line) || " "}</div>`).join("");
}

function slipMarkup(rendered: RenderedReceipts) {
  return rendered.pages.map((page) => {
    const slip = page[0];
    if (!slip) return "";
    return rendered.pair
      ? `<section class="slip"><div class="col segi">${slipRows(slip.loket)}</div><div class="col struk">${slipRows(slip.customer)}</div></section>`
      : `<section class="slip"><div class="col single">${slipRows(slip.customer)}</div></section>`;
  }).join("");
}

function slipCss(spec: SheetSpec) {
  const boxW = `${spec.formW}mm`;
  const boxH = `${spec.bandMm}mm`;
  const quarter = spec.paper === "210mm 74.25mm" || spec.paper === "210mm 74mm";
  const font = quarter ? 11 : spec.pair ? 8 : spec.width <= 32 ? 11 : 12;
  const charMm = (font * 0.6 * 25.4) / 72;
  const lineMm = spec.bandMm / spec.lines;
  const line = `${lineMm.toFixed(3)}mm`;
  const slack = quarter ? 0.1 : 0.3;
  const segiW = `${((spec.segi || SEGI_W) * charMm + slack).toFixed(2)}mm`;
  const gapW = `${(spec.gap * charMm).toFixed(2)}mm`;
  const textW = `${(spec.width * charMm + slack).toFixed(2)}mm`;
  const face = `Consolas,"Courier New",Courier,monospace`;
  const type = `margin:0;padding:0;border:0;color:#000;background:transparent;font-family:${face};font-style:normal;font-weight:400;font-synthesis:none;font-size:${font}pt;letter-spacing:0;word-spacing:0;text-shadow:none;text-rendering:optimizeSpeed;-webkit-font-smoothing:none;font-kerning:none;font-variant-ligatures:none;font-feature-settings:"liga" 0,"calt" 0,"kern" 0;transform:none`;
  return `@page{size:${spec.paper};margin:0}
@page :first{margin:0}
html,body{margin:0;padding:0;height:auto;min-height:0;background:#fff;color:#000;font-weight:400;font-synthesis:none;text-shadow:none;-webkit-font-smoothing:none;text-rendering:optimizeSpeed}
.slip{box-sizing:border-box;width:${boxW};height:${boxH};max-height:${boxH};margin:0;padding:0;overflow:hidden;display:flex;flex-wrap:nowrap;align-items:flex-start;break-inside:avoid;page-break-inside:avoid;break-after:page;page-break-after:always}
.slip:last-child{break-after:auto;page-break-after:auto;break-before:auto;page-break-before:auto}
.col{box-sizing:border-box;height:${boxH};max-height:${boxH};overflow:hidden;${type}}
.row{box-sizing:border-box;display:block;height:${line};max-height:${line};line-height:${line};overflow:hidden;white-space:pre;${type}}
.segi{width:${segiW};flex:0 0 ${segiW}}
.struk{width:${textW};flex:0 0 ${textW};margin-left:${gapW}}
.single{width:${textW};flex:0 0 ${textW}}
#${PRINT_ROOT_ID}{position:fixed;left:-3200px;top:0;margin:0;padding:0}
@media print{
  @page{size:${spec.paper};margin:0}
  html,html.loket-app,body,body.mentari-slip-print,#root{height:auto !important;min-height:0 !important;max-height:none !important;margin:0 !important;padding:0 !important;overflow:visible !important;background:#fff !important;font-weight:400 !important;text-shadow:none !important;-webkit-font-smoothing:none !important}
  body.mentari-slip-print > *:not(#${PRINT_ROOT_ID}){display:none !important}
  #${PRINT_ROOT_ID}{display:block !important;position:static !important;left:auto !important;top:auto !important;width:${boxW};height:auto !important;min-height:0 !important}
  .slip{box-sizing:border-box;width:${boxW};height:${boxH};max-height:${boxH};margin:0;padding:0;overflow:hidden;display:flex !important;flex-wrap:nowrap;align-items:flex-start;break-inside:avoid;page-break-inside:avoid;break-after:page;page-break-after:always}
  .slip:last-child{break-after:auto;page-break-after:auto}
  .col,.row{font-weight:400 !important;font-synthesis:none !important;text-shadow:none !important;letter-spacing:0 !important;transform:none !important}
  .row{height:${line} !important;max-height:${line} !important;line-height:${line} !important;overflow:hidden !important}
}`;
}

function receiptDocument(spec: SheetSpec, markup: string) {
  return `<!doctype html><html><head><meta charset="utf-8"><title> </title><style>${slipCss(spec)}</style></head><body>${markup}</body></html>`;
}

function printInPage(spec: SheetSpec, markup: string) {
  if (window.loketDesktop) {
    notifyPrint("Aplikasi desktop tidak mencetak lewat window.print. Struk dotmatrix hanya lewat pengirim RAW.");
    return false;
  }
  document.getElementById(PRINT_STYLE_ID)?.remove();
  document.getElementById(PRINT_ROOT_ID)?.remove();
  const style = document.createElement("style");
  style.id = PRINT_STYLE_ID;
  style.textContent = slipCss(spec);
  const root = document.createElement("div");
  root.id = PRINT_ROOT_ID;
  root.innerHTML = markup;
  const previousTitle = document.title;
  document.title = " ";
  document.head.append(style);
  document.body.classList.add("mentari-slip-print");
  document.body.append(root);
  let closed = false;
  const release = holdScreenLock();
  const cleanup = () => {
    if (closed) return;
    closed = true;
    style.remove();
    root.remove();
    document.body.classList.remove("mentari-slip-print");
    document.title = previousTitle;
    release();
  };
  window.addEventListener("afterprint", cleanup, { once: true });
  root.getBoundingClientRect();
  window.print();
  window.setTimeout(cleanup, 60_000);
  return true;
}

function notifyPrint(detail: string | { message?: string; ok?: boolean }) {
  window.dispatchEvent(new CustomEvent("mentari-print-failed", { detail }));
}

function explainPrintFailure(result: { reason?: string; printer?: string } | void) {
  const reason = result?.reason?.trim() || "job tidak terkirim";
  if (/print job canceled/i.test(reason)) return "Cetak grafik Electron dibatalkan (failureReason: Print job canceled). Tes Print dotmatrix hanya boleh lewat pengirim RAW. Pasang installer terbaru, lalu buka lagi.";
  if (/printer|spooler|struk|pengirim|tidak ditemukan|kosong|failureReason|dibatalkan|Cetak gagal/i.test(reason)) return reason;
  if (/tidak ada printer/i.test(reason)) return "Tidak ada printer yang terpasang di Windows.";
  const printer = result?.printer?.trim();
  return printer
    ? `Printer tidak menerima struk (${reason}). Dicoba ke ${printer}.`
    : `Printer tidak menerima struk (${reason}).`;
}

function draftText(rendered: RenderedReceipts, spec: SheetSpec) {
  const gap = rendered.pair ? spec.gap : 0;
  return rendered.pages.map((page) => {
    const slip = page[0];
    if (!slip) return "";
    if (!rendered.pair) return (slip.customer || "").split("\n").slice(0, spec.lines).join("\n");
    const left = (slip.loket || "").split("\n");
    const right = (slip.customer || "").split("\n");
    const rows = [];
    for (let index = 0; index < spec.lines; index += 1) {
      const segi = (left[index] || "").padEnd(spec.segi).slice(0, spec.segi);
      const struk = (right[index] || "").padEnd(spec.width).slice(0, spec.width);
      const wide = spec.segi + gap + spec.width;
      const tokenRow = /^\d{4}(?: \d{4}){3,5}\s*$/.test(struk.trim());
      rows.push(tokenRow ? struk.trimEnd().padEnd(wide).slice(0, wide) : `${segi}${" ".repeat(gap)}${struk}`.slice(0, wide));
    }
    return rows.join("\n");
  }).filter(Boolean).join("\f");
}

const DRAFT_STUB_HTML = "<!doctype html><html><head><meta charset=\"utf-8\"><title> </title></head><body><p>struk</p></body></html>";

function reportRawResult(result: { ok?: boolean; reason?: string; printer?: string } | void) {
  if (result?.ok) return;
  notifyPrint(explainPrintFailure(result));
}

function reportPrintProblem(quiet: boolean, detail: string | { message?: string; ok?: boolean }) {
  if (quiet) return;
  notifyPrint(detail);
}

function printOnDesktop(spec: SheetSpec, markup: string, printerName: string, silent: boolean, plain = "", lazyMarkup?: () => string, quiet = false) {
  const desktop = window.loketDesktop;
  if (!desktop) return false;
  if (!printerName.trim()) {
    reportPrintProblem(quiet, "Printer belum dipilih. Buka menu Setting, pilih printer, lalu ulangi Cetak Ulang.");
    return false;
  }
  const payload = {
    text: plain,
    lines: spec.lines,
    deviceName: printerName,
    widthMm: spec.formW,
    heightMm: spec.bandMm,
  };
  const fail = (result: { ok?: boolean; reason?: string; printer?: string } | void, error?: unknown) => {
    if (quiet) return;
    if (error) {
      notifyPrint(`Printer tidak menerima struk (${error instanceof Error ? error.message : "gagal kirim"}).`);
      return;
    }
    reportRawResult(result);
  };
  void (async () => {
    const release = holdScreenLock();
    try {
      if (silent && plain.trim() && desktop.printRaw) {
        try {
          const raw = await desktop.printRaw(payload);
          if (raw?.ok || printerName.trim()) {
            if (!raw?.ok) fail(raw);
            return;
          }
        } catch (error) {
          if (printerName.trim()) {
            fail(undefined, error);
            return;
          }
        }
      }
      const printSlip = desktop.printSlip;
      if (!printSlip) {
        reportPrintProblem(quiet, "Aplikasi desktop belum memuat jalur cetak. Pasang ulang aplikasi, lalu buka lagi.");
        return;
      }
      if (silent) {
        if (!plain.trim()) {
          reportPrintProblem(quiet, "Data struk kosong, tidak dikirim ke printer.");
          return;
        }
        const sent = await printSlip({ html: DRAFT_STUB_HTML, ...payload, silent: true });
        if (!sent?.ok) fail(sent);
        return;
      }
      const sent = await printSlip({
        html: receiptDocument(spec, lazyMarkup ? lazyMarkup() : markup),
        text: "",
        lines: spec.lines,
        deviceName: printerName,
        widthMm: spec.formW,
        heightMm: spec.bandMm,
        silent: false,
      });
      if (!sent?.ok) fail(sent);
    } catch (error) {
      fail(undefined, error);
    } finally {
      release();
    }
  })();
  return true;
}

export function printReceipts(settings: PrinterSettings, bills: ReceiptBill[], loket = "", options?: { quiet?: boolean }) {
  const sheets = bills.map((bill) => enrichReceipt(stampOfficer(bill))).flatMap((bill) => receiptSheets({ ...bill, ...plnAmounts(bill) }));
  if (sheets.length === 0) return false;
  const stored = settingsForPrint(settings);
  const rendered = renderReceipts(stored, sheets, loket);
  if (rendered.pages.length === 0) return false;
  const spec = sheetSpec(stored.format);
  const silent = printsDirect(stored);
  const plain = silent ? draftText(rendered, spec) : "";
  const markup = silent ? "" : slipMarkup(rendered);
  if (window.loketDesktop) return printOnDesktop(spec, markup, stored.printer, silent, plain, plain ? () => slipMarkup(rendered) : undefined, options?.quiet === true);
  if (document.documentElement.classList.contains("handset")) {
    const lines = sheets.flatMap((bill, index) => {
      const rows = officialSlipLines(bill);
      return index ? ["", ...rows] : rows;
    });
    const phoneText = fittedSlipLines(lines).join("\n");
    const sent = queueThermalPrint(phoneText, (ok, message) => {
      if (ok || options?.quiet) return;
      notifyPrint({ ok: false, message });
    });
    if (sent) return true;
    notifyPrint({ ok: false, message: "Printer belum dipilih. Buka Setting, pilih printer, lalu cetak lagi." });
    return false;
  }
  return printInPage(spec, markup);
}

const BT_STORAGE_KEY = "mentari-bt-printer";
const BT_SERVICES = [
  "000018f0-0000-1000-8000-00805f9b34fb",
  "49535343-fe7d-4ae5-8fa9-9fafd205e455",
  "e7810a71-73ae-499d-8c15-faa9aef0c3f2",
];

export interface SavedPrinter {
  id: string;
  name: string;
}

interface BtCharacteristic {
  properties: { write?: boolean; writeWithoutResponse?: boolean };
  writeValue: (value: BufferSource) => Promise<void>;
  writeValueWithoutResponse?: (value: BufferSource) => Promise<void>;
}

interface BtService {
  getCharacteristics: () => Promise<BtCharacteristic[]>;
}

interface BtServer {
  connected: boolean;
  getPrimaryServices: () => Promise<BtService[]>;
}

interface BtDevice {
  id: string;
  name?: string;
  gatt?: { connected: boolean; connect: () => Promise<BtServer> };
}

interface BtNavigator {
  bluetooth?: {
    getAvailability?: () => Promise<boolean>;
    getDevices?: () => Promise<BtDevice[]>;
    requestDevice: (options: { acceptAllDevices: boolean; optionalServices: string[] }) => Promise<BtDevice>;
  };
}

let activeThermal: BtDevice | null = null;

function bluetoothApi() {
  return (navigator as BtNavigator).bluetooth;
}

export function savedThermalPrinter(): SavedPrinter | null {
  try {
    const parsed = JSON.parse(localStorage.getItem(BT_STORAGE_KEY) || "") as SavedPrinter;
    if (!parsed?.id) return null;
    return { id: parsed.id, name: parsed.name || "Printer Bluetooth" };
  } catch {
    return null;
  }
}

export function rememberThermalPrinter(printer: SavedPrinter | null) {
  if (!printer) localStorage.removeItem(BT_STORAGE_KEY);
  else localStorage.setItem(BT_STORAGE_KEY, JSON.stringify(printer));
}

export async function bluetoothAvailability() {
  const native = nativeAndroid();
  if (native?.bluetoothReady) {
    const state = native.bluetoothReady();
    if (state === "izin") return "Izinkan Bluetooth pada dialog HP, lalu ketuk Cari Printer lagi.";
    if (state === "mati") return "Nyalakan Bluetooth di HP, lalu cari printer.";
    if (state === "tidak-ada") return "HP ini tidak memiliki Bluetooth.";
    return "";
  }
  const api = bluetoothApi();
  if (!api?.requestDevice) return "Browser ini belum menyediakan Bluetooth. Gunakan Chrome di Android dan izinkan perangkat terdekat.";
  if (!api.getAvailability) return "";
  const ready = await api.getAvailability().catch(() => false);
  return ready ? "" : "Bluetooth belum aktif atau izin perangkat terdekat belum diberikan.";
}

export async function scanBluetoothPrinters(): Promise<SavedPrinter[]> {
  const native = nativeAndroid();
  if (native?.startScan && native.printerList) {
    const ready = native.bluetoothReady?.() || "ok";
    if (ready === "izin") throw new Error("Izinkan Bluetooth pada dialog HP, lalu cari lagi.");
    if (ready === "mati") throw new Error("Nyalakan Bluetooth di HP, lalu cari printer.");
    if (ready === "tidak-ada") throw new Error("HP ini tidak memiliki Bluetooth.");
    const started = native.startScan();
    if (started === "izin") throw new Error("Izinkan Bluetooth pada dialog HP, lalu cari lagi.");
    await new Promise((resolve) => window.setTimeout(resolve, 4500));
    const list = readNativePrinters();
    const saved = savedThermalPrinter();
    return saved && !list.some((item) => item.id === saved.id) ? [saved, ...list] : list;
  }
  const picked = await pickBluetoothPrinter();
  return [picked];
}

export function printThermalTest() {
  const saved = savedThermalPrinter();
  if (!saved) return false;
  const width = 32;
  const centerLine = (value: string) => `${" ".repeat(Math.max(0, Math.floor((width - value.length) / 2)))}${value}`.slice(0, width);
  const text = [centerLine("TES CETAK"), centerLine(saved.name.slice(0, width)), centerLine("57 mm"), ""].join("\n");
  return queueThermalPrint(text);
}

export async function knownBluetoothPrinters() {
  const native = nativeAndroid();
  if (native?.printerList) {
    const list = readNativePrinters();
    const saved = savedThermalPrinter();
    return saved && !list.some((item) => item.id === saved.id) ? [saved, ...list] : list;
  }
  const api = bluetoothApi();
  if (!api?.getDevices) return savedThermalPrinter() ? [savedThermalPrinter() as SavedPrinter] : [];
  const devices = await api.getDevices().catch(() => []);
  return devices.map((device) => ({ id: device.id, name: device.name || "Printer Bluetooth" }));
}

export async function pickBluetoothPrinter(): Promise<SavedPrinter> {
  const api = bluetoothApi();
  if (!api?.requestDevice) throw new Error("Pencarian Bluetooth belum tersedia di browser ini.");
  const device = await api.requestDevice({ acceptAllDevices: true, optionalServices: BT_SERVICES });
  const saved = { id: device.id, name: device.name || "Printer Bluetooth" };
  activeThermal = device;
  rememberThermalPrinter(saved);
  return saved;
}

function encodeSlip(text: string) {
  const body = text.replace(/[^\x0A\x0D\x20-\x7E]/g, " ");
  const bytes = [0x1b, 0x40, 0x1b, 0x20, 0x00, 0x1d, 0x4c, 0x00, 0x00, ...new TextEncoder().encode(body), 0x1b, 0x64, 0x01];
  return new Uint8Array(bytes);
}

function nativeAndroid() {
  return (window as Window & {
    MentariAndroid?: {
      bluetoothReady?: () => string;
      printerList?: () => string;
      startScan?: () => string;
      printText?: (address: string, text: string) => string;
    };
  }).MentariAndroid;
}

function readNativePrinters() {
  const raw = nativeAndroid()?.printerList?.() || "[]";
  try {
    const list = JSON.parse(raw) as { id?: string; name?: string }[];
    return Array.isArray(list) ? list.filter((item) => item.id).map((item) => ({ id: String(item.id), name: item.name || "Printer Bluetooth" })) : [];
  } catch {
    return [];
  }
}

async function writableCharacteristic(server: BtServer) {
  const services = await server.getPrimaryServices();
  for (const service of services) {
    const characteristics = await service.getCharacteristics().catch(() => []);
    const match = characteristics.find((item) => item.properties.writeWithoutResponse || item.properties.write);
    if (match) return match;
  }
  return null;
}

async function deliverThermal(device: BtDevice, text: string) {
  if (!device.gatt) throw new Error("Printer tidak membuka saluran data.");
  const server = await device.gatt.connect();
  const characteristic = await writableCharacteristic(server);
  if (!characteristic) throw new Error("Printer terhubung, tetapi tidak menerima data struk.");
  const bytes = encodeSlip(text);
  const step = 160;
  for (let index = 0; index < bytes.length; index += step) {
    const chunk = bytes.slice(index, index + step);
    if (characteristic.properties.writeWithoutResponse && characteristic.writeValueWithoutResponse) {
      await characteristic.writeValueWithoutResponse(chunk);
    } else {
      await characteristic.writeValue(chunk);
    }
  }
}

function queueThermalPrint(text: string, onDone?: (ok: boolean, message: string) => void) {
  const saved = savedThermalPrinter();
  if (!saved || !text.trim()) return false;
  const native = nativeAndroid();
  if (native?.printText) {
    notifyPrint({ ok: true, message: `Mengirim struk ke ${saved.name}...` });
    const release = holdScreenLock();
    void Promise.resolve().then(() => {
      const result = native.printText?.(saved.id, text) || "gagal";
      if (result === "ok") {
        const message = `Struk terkirim ke ${saved.name}.`;
        onDone?.(true, message);
        notifyPrint({ ok: true, message });
        return;
      }
      const message = result === "izin" ? "Izinkan Bluetooth, lalu cetak lagi." : result;
      onDone?.(false, message);
      notifyPrint({ ok: false, message });
    }).finally(release);
    return true;
  }
  const api = bluetoothApi();
  if (!api?.requestDevice) {
    onDone?.(false, "Bluetooth printer belum tersedia di HP ini.");
    return Boolean(onDone);
  }
  notifyPrint({ ok: true, message: `Mengirim struk ke ${saved.name}...` });
  const release = holdScreenLock();
  void (async () => {
    let device = activeThermal && activeThermal.id === saved.id ? activeThermal : null;
    if (!device && api.getDevices) {
      const devices = await api.getDevices().catch(() => []);
      device = devices.find((item) => item.id === saved.id) || null;
    }
    if (!device) throw new Error("Pilih printer Bluetooth sekali lagi, lalu cetak.");
    activeThermal = device;
    await deliverThermal(device, text);
    const message = `Struk terkirim ke ${saved.name}.`;
    onDone?.(true, message);
    notifyPrint({ ok: true, message });
  })().catch((error: unknown) => {
    const message = error instanceof Error ? error.message : "Printer Bluetooth belum menerima struk.";
    onDone?.(false, message);
    if (!onDone) notifyPrint({ ok: false, message });
  }).finally(release);
  return true;
}

function pdfEscape(value: string) {
  return value.replace(/[^\x20-\x7E]/g, " ").replace(/\\/g, "\\\\").replace(/\(/g, "\\(").replace(/\)/g, "\\)");
}

function pdfBytes(lines: string[]) {
  const pageW = Math.round((57 * 72) / 25.4);
  const font = pageW / 32 / 0.6;
  const leading = 9.2;
  const count = Math.max(1, lines.length);
  const pageH = Math.ceil(font + (count - 1) * leading + 3);
  const commands = ["BT", `/F1 ${font.toFixed(2)} Tf`];
  lines.forEach((line, index) => {
    const y = pageH - font - index * leading;
    commands.push(`1 0 0 1 0 ${y.toFixed(2)} Tm`, `(${pdfEscape(line)}) Tj`);
  });
  commands.push("ET");
  const stream = commands.join("\n");
  const objects = [
    "1 0 obj<< /Type /Catalog /Pages 2 0 R >>endobj\n",
    "2 0 obj<< /Type /Pages /Kids [3 0 R] /Count 1 >>endobj\n",
    `3 0 obj<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${pageW} ${pageH}] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>endobj\n`,
    `4 0 obj<< /Length ${stream.length} >>stream\n${stream}\nendstream\nendobj\n`,
    "5 0 obj<< /Type /Font /Subtype /Type1 /BaseFont /Courier >>endobj\n",
  ];
  let body = "%PDF-1.4\n";
  const offsets = [0];
  for (const object of objects) {
    offsets.push(body.length);
    body += object;
  }
  const xref = body.length;
  body += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (let index = 1; index < offsets.length; index += 1) body += `${String(offsets[index]).padStart(10, "0")} 00000 n \n`;
  body += `trailer<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF`;
  return new TextEncoder().encode(body);
}

function bytesToBase64(bytes: Uint8Array) {
  let raw = "";
  for (let index = 0; index < bytes.length; index += 1) raw += String.fromCharCode(bytes[index]);
  return btoa(raw);
}

function pdfNotice(ok: boolean, message: string) {
  window.dispatchEvent(new CustomEvent("mentari-print-failed", { detail: { ok, message } }));
}

export function fittedSlipLines(lines: string[]) {
  const rows = lines.map((line) => line.replace(/\s+$/g, ""));
  while (rows.length > 0 && !rows[rows.length - 1].trim()) rows.pop();
  let end = -1;
  for (let index = rows.length - 1; index >= 0; index -= 1) {
    if (rows[index].includes("[CETAK ASLI]")) {
      end = index;
      break;
    }
  }
  return end >= 0 ? rows.slice(0, end + 1) : rows;
}

function receiptCanvas(lines: string[]) {
  const sheet = fittedSlipLines(lines);
  const width = 240;
  const padX = 8;
  const padTop = 6;
  const padBottom = 4;
  const canvas = document.createElement("canvas");
  const measure = canvas.getContext("2d");
  if (!measure) throw new Error("Gambar struk gagal dibuat.");
  const inner = width - padX * 2;
  let fontPx = 11;
  measure.font = `${fontPx}px Courier, monospace`;
  const longest = Math.max(1, ...sheet.map((line) => measure.measureText(line || " ").width));
  if (longest > inner) fontPx = Math.max(7, fontPx * (inner / longest));
  const lineH = Math.ceil(fontPx * 1.15);
  const height = padTop + Math.max(1, sheet.length) * lineH + padBottom;
  const scale = 2;
  canvas.width = width * scale;
  canvas.height = height * scale;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("Gambar struk gagal dibuat.");
  ctx.setTransform(scale, 0, 0, scale, 0, 0);
  ctx.fillStyle = "#ffffff";
  ctx.fillRect(0, 0, width, height);
  ctx.fillStyle = "#000000";
  ctx.font = `${fontPx}px Courier, monospace`;
  ctx.textBaseline = "top";
  sheet.forEach((line, index) => ctx.fillText(line, padX, padTop + index * lineH));
  return canvas;
}

function jpgName(name: string) {
  const stem = name.replace(/\.(pdf|jpe?g)$/i, "") || "struk";
  return `${stem}.jpg`;
}

export async function shareReceiptJpg(name: string, lines: string[]) {
  const canvas = receiptCanvas(lines);
  const blob = await new Promise<Blob>((resolve, reject) => {
    canvas.toBlob((file) => (file ? resolve(file) : reject(new Error("Gambar struk gagal dibuat."))), "image/jpeg", 0.92);
  });
  const fileName = jpgName(name);
  const bytes = new Uint8Array(await blob.arrayBuffer());
  const android = (window as Window & { MentariAndroid?: { shareJpg?: (fileName: string, data: string) => string } }).MentariAndroid;
  if (android?.shareJpg) {
    const saved = android.shareJpg(fileName, bytesToBase64(bytes));
    const message = saved === "ok"
      ? "WhatsApp terbuka. Pilih kontak atau nomor tujuan."
      : "Gambar struk belum terkirim ke WhatsApp.";
    pdfNotice(saved === "ok", message);
    if (saved !== "ok") throw new Error(message);
    return message;
  }
  const file = new File([blob], fileName, { type: "image/jpeg" });
  if (navigator.share && navigator.canShare?.({ files: [file] })) {
    try {
      await navigator.share({ files: [file], title: "Struk Mentari Nusantara" });
      pdfNotice(true, "Struk JPG siap dikirim.");
      return "Struk JPG siap dikirim.";
    } catch (error) {
      if (error instanceof DOMException && error.name === "AbortError") {
        pdfNotice(false, "Pengiriman struk dibatalkan.");
        return "Pengiriman struk dibatalkan.";
      }
    }
  }
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = fileName;
  link.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 1500);
  pdfNotice(true, "Struk JPG tersimpan. Kirim file itu lewat WhatsApp.");
  return "Struk JPG tersimpan. Kirim file itu lewat WhatsApp.";
}

export async function downloadReceiptPdf(name: string, lines: [string, string][] | string[]) {
  const text = lines.map((line) => (Array.isArray(line) ? `${line[0]}  ${line[1]}` : line));
  return shareReceiptJpg(name, text);
}
