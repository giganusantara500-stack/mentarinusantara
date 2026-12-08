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
}

const DEFAULTS: PrinterSettings = {
  printer: "EPSON LX-300+II ESC/P",
  kind: "dotmatrix",
  format: "STRUK/4",
};

const SEGI_W = 36;
const STRUK_W = 74;

function storageKey(loketCode: string) {
  return `mentari-printer-setting:${loketCode || "loket"}`;
}

export function loadPrinterSettings(loketCode: string): PrinterSettings {
  try {
    const raw = localStorage.getItem(storageKey(loketCode));
    if (!raw) return { ...DEFAULTS };
    const parsed = JSON.parse(raw) as Partial<PrinterSettings>;
    const format = PRINT_FORMATS.includes(parsed.format as PrintFormat) ? parsed.format as PrintFormat : DEFAULTS.format;
    const kind = PRINT_KINDS.some((item) => item.id === parsed.kind) ? parsed.kind as PrintKind : DEFAULTS.kind;
    return { printer: parsed.printer?.trim() || DEFAULTS.printer, kind, format };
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
  if (kind === "dotmatrix") return format.startsWith("STRUK/") || format === "TERMAL" ? format : "STRUK/4";
  return format.startsWith("STRUK/") || format === "TERMAL" ? "INKJET" : format;
}

interface SheetSpec {
  rows: number;
  lines: number;
  pageMm: number;
  pair: boolean;
  width: number;
  summary: boolean;
  paper: string;
}

function sheetSpec(format: PrintFormat): SheetSpec {
  if (format === "STRUK/4") return { rows: 4, lines: 16, pageMm: 270, pair: true, width: STRUK_W, summary: false, paper: "241mm 279mm" };
  if (format === "STRUK/3") return { rows: 3, lines: 20, pageMm: 270, pair: true, width: STRUK_W, summary: false, paper: "241mm 279mm" };
  if (format === "STRUK/3T-HALF") return { rows: 3, lines: 14, pageMm: 186, pair: true, width: STRUK_W, summary: false, paper: "241mm 200mm" };
  if (format === "STRUK/2") return { rows: 2, lines: 28, pageMm: 270, pair: true, width: STRUK_W, summary: false, paper: "241mm 279mm" };
  if (format === "STRUK/2T") return { rows: 2, lines: 24, pageMm: 270, pair: true, width: STRUK_W, summary: false, paper: "241mm 279mm" };
  if (format === "STRUK/2T-HALF") return { rows: 2, lines: 16, pageMm: 150, pair: true, width: STRUK_W, summary: false, paper: "241mm 160mm" };
  if (format === "TERMAL") return { rows: 1, lines: 34, pageMm: 220, pair: false, width: 32, summary: false, paper: "80mm 200mm" };
  if (format === "INKJET-SUMMARY") return { rows: 1, lines: 48, pageMm: 270, pair: false, width: 72, summary: true, paper: "A4 portrait" };
  return { rows: 1, lines: 40, pageMm: 270, pair: false, width: 72, summary: false, paper: "A4 portrait" };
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

function pairLine(leftLabel: string, leftValue: string, rightLabel: string, rightValue: string, width: number) {
  const leftWidth = 38;
  const rightWidth = width - leftWidth;
  const left = field(leftLabel, leftValue, 11, leftWidth);
  const right = rightLabel ? field(rightLabel, rightValue, 12, rightWidth) : " ".repeat(rightWidth);
  return `${left}${right}`.slice(0, width);
}

function fit(lines: string[], count: number, width: number) {
  const next = lines.map((line) => line.padEnd(width).slice(0, width));
  while (next.length < count) next.push(" ".repeat(width));
  return next.slice(0, count);
}

function squeeze(lines: string[], count: number, width: number) {
  const next = [...lines];
  while (next.length > count) {
    const blank = next.findIndex((line, index) => index > 0 && index < next.length - 2 && !plain(line));
    if (blank < 0) break;
    next.splice(blank, 1);
  }
  return fit(next, count, width);
}

type SlipKind = "pln-post" | "pln-token" | "pln-nontaglis" | "pdam" | "prepaid" | "bill";

function slipKind(product: string): SlipKind {
  const name = product.toUpperCase();
  if (/NON\s?TAGLIS/.test(name)) return "pln-nontaglis";
  if (/TOKEN|PRABAYAR|PREPAID/.test(name) && /PLN|LISTRIK|TOKEN/.test(name) && !/PULSA|PDAM/.test(name)) return "pln-token";
  if (/PDAM|\bAIR\b/.test(name)) return "pdam";
  if (/PULSA|PAKET DATA|VOUCHER|E-?MONEY|E-?WALLET|GOPAY|DANA|OVO|SHOPEE|LINK.?AJA|\bGAME\b/.test(name)) return "prepaid";
  if (/PLN|LISTRIK/.test(name)) return "pln-post";
  return "bill";
}

function titleOf(kind: SlipKind, product: string) {
  if (kind === "pln-post") return "STRUK PEMBAYARAN TAGIHAN LISTRIK";
  if (kind === "pln-token") return "STRUK PEMBELIAN TOKEN LISTRIK";
  if (kind === "pln-nontaglis") return "STRUK PEMBAYARAN NONTAGLIS";
  if (kind === "pdam") return "STRUK PEMBAYARAN TAGIHAN PDAM";
  if (kind === "prepaid") return `STRUK PEMBELIAN ${product.toUpperCase()}`;
  return `STRUK PEMBAYARAN ${product.toUpperCase()}`.trim();
}

function tariffOf(bill: ReceiptBill) {
  const tarif = plain(bill.tarif || "");
  const daya = plain(bill.daya || "");
  if (tarif && daya) return `${tarif} / ${daya} VA`;
  return tarif || daya || "-";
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

function officialFooter(kind: SlipKind, width: number, when: string) {
  const lines = kind.startsWith("pln")
    ? [center("PLN menyatakan struk ini sebagai bukti", width), center("pembayaran yang sah.", width), center("Call Center 123", width)]
    : [center("Struk ini adalah bukti pembayaran yang sah.", width)];
  lines.push(center(`[CETAK ASLI] ${when}`, width));
  return lines;
}

function strukLines(bill: ReceiptBill, width: number) {
  const kind = slipKind(bill.product);
  const when = clock(bill.at);
  const title = titleOf(kind, bill.product);
  const head = [center(title, width), " ".repeat(width)];
  if (kind === "pln-token" || kind === "prepaid") {
    return [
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
    ];
  }
  if (kind === "pln-post" || kind === "pln-nontaglis") {
    const period = bill.period || "-";
    const rows = [
      ...head,
      pairLine("IDPEL", bill.id, "BL/TH", period, width),
      pairLine("NAMA", bill.name, "STAND METER", bill.stand || "-", width),
      pairLine("TARIF/DAYA", tariffOf(bill), "ADMIN BANK", rupiah(bill.admin), width),
      pairLine("RP TAG", rupiah(bill.tagihan), "TOTAL BAYAR", rupiah(bill.total), width),
      pairLine("SLS REF", bill.ref || "-", "", "", width),
    ];
    if (bill.denda) rows.push(field("DENDA", rupiah(bill.denda), 11, width));
    rows.push(" ".repeat(width), ...officialFooter(kind, width, when));
    return rows;
  }
  return [
    ...head,
    field("IDPEL", bill.id, 11, width),
    field("NAMA", bill.name, 11, width),
    field("BL/TH", bill.period || "-", 11, width),
    ...(bill.stand ? [field("STAND METER", bill.stand, 11, width)] : []),
    ...(bill.ref ? [field("SLS REF", bill.ref, 11, width)] : []),
    ...(bill.sn ? tokenLines(bill.sn, width) : []),
    field("TAGIHAN", rupiah(bill.tagihan), 11, width),
    field("ADM. BANK", rupiah(bill.admin), 11, width),
    ...(bill.denda ? [field("DENDA", rupiah(bill.denda), 11, width)] : []),
    field("TOTAL BYR", rupiah(bill.total), 11, width),
    " ".repeat(width),
    ...officialFooter(kind, width, when),
  ];
}

function segiLines(bill: ReceiptBill, width: number) {
  const kind = slipKind(bill.product);
  const when = clock(bill.at);
  const product = clip(bill.product.toUpperCase(), width);
  const rows = [
    (kind === "prepaid" || kind === "pln-token" ? "SEGI PEMBELIAN :" : "SEGI PELUNASAN :").padEnd(width).slice(0, width),
    product.padEnd(width).slice(0, width),
    " ".repeat(width),
    field("IDPEL", bill.id, 9, width),
    field("NAMA", bill.name, 9, width),
  ];
  if (kind === "pln-post" || kind === "pln-nontaglis" || kind === "pdam" || kind === "bill") {
    rows.push(
      field("TARIF", tariffOf(bill), 9, width),
      field("BL/TH", bill.period || "-", 9, width),
      field("STAND MTR", bill.stand || "-", 9, width),
      field("SLS REF", bill.ref || "-", 9, width),
      field("RPTAG", rupiah(bill.tagihan), 9, width),
    );
  } else {
    rows.push(field("NOMINAL", rupiah(bill.tagihan), 9, width));
    if (bill.sn) rows.push(field("TOKEN", clip(bill.sn, width - 12), 9, width));
  }
  rows.push(
    field("ADM. BANK", rupiah(bill.admin), 9, width),
    field("TOTAL BYR", rupiah(bill.total), 9, width),
    " ".repeat(width),
    center("TERIMA KASIH", width),
    center(when, width),
  );
  return rows;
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
    daya: "900",
    stand: "001234-001456",
    ref: "130705",
    at: new Date().toISOString(),
  };
}

export interface RenderedSlip { customer: string; loket: string }
export interface RenderedReceipts { pair: boolean; rows: number; pages: RenderedSlip[][] }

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
      pages: source.map((bill) => [{ customer: squeeze(strukLines(bill, spec.width), spec.lines, spec.width).join("\n"), loket: "" }]),
    };
  }
  const pages: RenderedSlip[][] = [];
  for (let index = 0; index < source.length; index += spec.rows) {
    const slice = source.slice(index, index + spec.rows);
    pages.push(Array.from({ length: spec.rows }, (_, slot) => {
      const bill = slice[slot];
      if (!bill) return { customer: "", loket: "" };
      return {
        loket: squeeze(segiLines(bill, SEGI_W), spec.lines, SEGI_W).join("\n"),
        customer: squeeze(strukLines(bill, spec.width), spec.lines, spec.width).join("\n"),
      };
    }));
  }
  return { pair: true, rows: spec.rows, pages };
}

function escapeHtml(value: string) {
  return value.replace(/&/g, "&amp;").replace(/</g, "&lt;");
}

function receiptHtml(settings: PrinterSettings, rendered: RenderedReceipts) {
  const spec = sheetSpec(settings.format);
  const font = spec.pair ? 8.5 : spec.width <= 32 ? 11 : 12;
  const pages = rendered.pages.map((page) => {
    const bands = page.map((slip) => rendered.pair
      ? `<div class="band"><pre class="segi">${escapeHtml(slip.loket)}</pre><pre class="struk">${escapeHtml(slip.customer)}</pre></div>`
      : `<pre class="single">${escapeHtml(slip.customer)}</pre>`).join("");
    return `<section class="page">${bands}</section>`;
  }).join("");
  const auto = printsDirect(settings)
    ? "<script>function go(){setTimeout(function(){window.focus();window.print();},60);}if(document.readyState==='complete')go();else window.addEventListener('load',go);</script>"
    : "";
  return `<!doctype html><html><head><meta charset="utf-8"><title>${escapeHtml(settings.printer)} ${escapeHtml(settings.format)}</title><style>
    @page{size:${spec.paper};margin:4mm 5mm}
    html,body{margin:0;color:#000;background:#fff}
    .page{height:${spec.pageMm}mm;page-break-after:always;overflow:hidden}
    .band{height:${(spec.pageMm / spec.rows).toFixed(2)}mm;display:flex;align-items:stretch;overflow:hidden}
    .segi,.struk,.single{margin:0;font-family:"Courier New",Courier,monospace;font-weight:500;white-space:pre;overflow:hidden}
    .segi{width:${SEGI_W}ch;flex:0 0 ${SEGI_W}ch;font-size:${font}pt;line-height:calc(${(spec.pageMm / spec.rows).toFixed(2)}mm / ${spec.lines})}
    .struk{width:${spec.width}ch;flex:0 0 ${spec.width}ch;margin-left:2ch;font-size:${font}pt;line-height:calc(${(spec.pageMm / spec.rows).toFixed(2)}mm / ${spec.lines})}
    .single{width:${spec.width}ch;font-size:${font}pt;line-height:${spec.width <= 32 ? 13 : 15}pt}
  </style></head><body>${pages}${auto}</body></html>`;
}

function printDirect(html: string) {
  const frame = document.createElement("iframe");
  frame.setAttribute("aria-hidden", "true");
  frame.style.cssText = "position:fixed;left:-12000px;top:0;width:241mm;height:279mm;border:0;";
  document.body.appendChild(frame);
  const doc = frame.contentDocument;
  const win = frame.contentWindow;
  if (!doc || !win) {
    frame.remove();
    return false;
  }
  const cleanup = () => window.setTimeout(() => frame.remove(), 400);
  win.onafterprint = cleanup;
  doc.open();
  doc.write(html);
  doc.close();
  window.setTimeout(cleanup, 60_000);
  return true;
}

function printDialog(html: string, title: string) {
  const popup = window.open("", "struk-printer", "width=980,height=760");
  if (!popup) return false;
  popup.document.write(html);
  popup.document.close();
  popup.document.title = title;
  popup.focus();
  popup.print();
  return true;
}

export function printReceipts(settings: PrinterSettings, bills: ReceiptBill[], loket = "") {
  if (bills.length === 0) return false;
  const stored = settings;
  const rendered = renderReceipts(stored, bills, loket);
  if (rendered.pages.length === 0) return false;
  const html = receiptHtml(stored, rendered);
  if (printsDirect(stored)) return printDirect(html);
  return printDialog(html, `${stored.printer} · ${stored.format}`);
}
