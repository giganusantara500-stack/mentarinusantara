import { supabase } from "@/lib/supabase";
import { apiUrl } from "@/lib/apiBase";
import { PLATFORM_NAME } from "@/lib/brand";

export const DIRECT_SUB = "Langsung di bawah Mitra";
export const NO_MITRA = "Tanpa Mitra";

const INTERNAL_NOTE = /gagal tanpa potong|tanpa potong saldo/i;

export interface FeeLine {
  mitra: string;
  submitra: string;
  loket: string;
  code: string;
  product: string;
  sheets: number;
  feeEach: number;
  fee: number;
  gross: number;
  os: number;
  deducted: number;
  note: string;
}

export interface FeeTotals {
  sheets: number;
  gross: number;
  fee: number;
  os: number;
  deducted: number;
}

export interface FeeLoketNode {
  name: string;
  code: string;
  sheets: number;
  gross: number;
  fee: number;
  os: number;
  products: FeeLine[];
}

export interface FeeSubNode {
  name: string;
  sheets: number;
  gross: number;
  fee: number;
  os: number;
  lokets: FeeLoketNode[];
}

export interface FeeMitraNode {
  name: string;
  sheets: number;
  gross: number;
  fee: number;
  os: number;
  subs: FeeSubNode[];
}

interface FeeSheetRow {
  mitra_name?: string;
  submitra_name?: string;
  loket_name?: string;
  loket_code?: string;
  product?: string;
  sheets?: number;
  fee_each?: number;
  fee_total?: number;
  gross?: number;
  outstanding?: number;
  deducted?: number;
  note?: string;
}

export function currentBookMonth() {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Jakarta", year: "numeric", month: "2-digit" }).format(new Date());
}

export function monthBounds(month: string) {
  const match = /^(\d{4})-(0[1-9]|1[0-2])$/.exec(month);
  if (!match) throw new Error("Bulan pembukuan belum dipilih.");
  const year = Number(match[1]);
  const part = Number(match[2]);
  const last = new Date(Date.UTC(year, part, 0)).getUTCDate();
  return { from: `${match[1]}-${match[2]}-01`, to: `${match[1]}-${match[2]}-${String(last).padStart(2, "0")}` };
}

export function formatPeriod(from: string, to: string) {
  const fmt = (iso: string) => {
    const [year, month, day] = iso.split("-").map(Number);
    if (!year || !month || !day) return iso;
    return new Date(Date.UTC(year, month - 1, day)).toLocaleDateString("id-ID", {
      day: "numeric",
      month: "long",
      year: "numeric",
      timeZone: "UTC",
    });
  };
  return `${fmt(from)} s.d. ${fmt(to)}`;
}

export function publicFeeNote(note: string) {
  return note
    .split(/\s*·\s*/)
    .map((part) => part.trim())
    .filter((part) => part && !INTERNAL_NOTE.test(part))
    .join(" · ");
}

function textOr(value: string | undefined, fallback: string) {
  const trimmed = (value || "").trim();
  return trimmed || fallback;
}

export function toFeeLine(row: FeeSheetRow): FeeLine {
  return {
    mitra: textOr(row.mitra_name, NO_MITRA),
    submitra: textOr(row.submitra_name, DIRECT_SUB),
    loket: textOr(row.loket_name, "Loket tanpa nama"),
    code: (row.loket_code || "").trim(),
    product: textOr(row.product, "Tanpa produk"),
    sheets: Number(row.sheets) || 0,
    feeEach: Number(row.fee_each) || 0,
    fee: Number(row.fee_total) || 0,
    gross: Number(row.gross) || 0,
    os: Number(row.outstanding) || 0,
    deducted: Number(row.deducted) || 0,
    note: publicFeeNote(row.note || ""),
  };
}

export function sumFee(lines: Array<Pick<FeeLine, "sheets" | "gross" | "fee" | "os" | "deducted">>): FeeTotals {
  return lines.reduce<FeeTotals>((total, line) => ({
    sheets: total.sheets + line.sheets,
    gross: total.gross + line.gross,
    fee: total.fee + line.fee,
    os: total.os + line.os,
    deducted: total.deducted + line.deducted,
  }), { sheets: 0, gross: 0, fee: 0, os: 0, deducted: 0 });
}

function byName(left: string, right: string, last: string) {
  if (left === last && right !== last) return 1;
  if (right === last && left !== last) return -1;
  return left.localeCompare(right, "id");
}

export function buildFeeTree(lines: FeeLine[]): FeeMitraNode[] {
  const mitras = new Map<string, FeeLine[]>();
  for (const line of lines) {
    const bucket = mitras.get(line.mitra) ?? [];
    bucket.push(line);
    mitras.set(line.mitra, bucket);
  }
  return [...mitras.entries()]
    .sort(([left], [right]) => byName(left, right, NO_MITRA))
    .map(([name, mitraLines]) => {
      const subs = new Map<string, FeeLine[]>();
      for (const line of mitraLines) {
        const bucket = subs.get(line.submitra) ?? [];
        bucket.push(line);
        subs.set(line.submitra, bucket);
      }
      const subNodes = [...subs.entries()]
        .sort(([left], [right]) => byName(left, right, DIRECT_SUB))
        .map(([subName, subLines]) => {
          const lokets = new Map<string, FeeLine[]>();
          for (const line of subLines) {
            const key = `${line.code}\0${line.loket}`;
            const bucket = lokets.get(key) ?? [];
            bucket.push(line);
            lokets.set(key, bucket);
          }
          const loketNodes = [...lokets.values()]
            .map((products) => {
              const first = products[0];
              const totals = sumFee(products);
              return {
                name: first.loket,
                code: first.code,
                ...totals,
                products: [...products].sort((left, right) => left.product.localeCompare(right.product, "id")),
              };
            })
            .sort((left, right) => (left.code || left.name).localeCompare(right.code || right.name, "id"));
          return { name: subName, ...sumFee(subLines), lokets: loketNodes };
        });
      return { name, ...sumFee(mitraLines), subs: subNodes };
    });
}

export function summarizeBySub(lines: FeeLine[]) {
  const groups = new Map<string, FeeLine[]>();
  for (const line of lines) {
    const key = `${line.mitra}\0${line.submitra}`;
    const bucket = groups.get(key) ?? [];
    bucket.push(line);
    groups.set(key, bucket);
  }
  return [...groups.entries()]
    .map(([, bucket]) => {
      const first = bucket[0];
      return { mitra: first.mitra, submitra: first.submitra, ...sumFee(bucket), note: first.submitra === DIRECT_SUB ? "Loket berada langsung di bawah Mitra" : "" };
    })
    .sort((left, right) => byName(left.mitra, right.mitra, NO_MITRA) || byName(left.submitra, right.submitra, DIRECT_SUB));
}

export async function loadFeeLines(from: string, to: string, q = "") {
  const session = await supabase.auth.getSession();
  const params = new URLSearchParams({ from, to });
  if (q.trim()) params.set("q", q.trim());
  const response = await fetch(apiUrl(`/api/fee-sheet?${params.toString()}`), {
    headers: { Authorization: `Bearer ${session.data.session?.access_token ?? ""}` },
  });
  const body = await response.json().catch(() => ({})) as { error?: string; notice?: string; complete?: boolean; rows?: FeeSheetRow[] };
  if (!response.ok) throw new Error(body.error || "Rekap fee belum dapat dibaca.");
  if (body.complete === false) throw new Error(body.notice || "Rekap terlalu besar. Persempit tanggal atau akun.");
  const lines = (Array.isArray(body.rows) ? body.rows : []).map(toFeeLine);
  return { lines, notice: body.notice || "" };
}

const MONEY = '"Rp"#,##0';
const COUNT = "#,##0";
const NOTE = "Fee dan bruto hanya dari transaksi Sukses. OS adalah transaksi Pending dan belum dihitung sebagai fee sampai status final Sukses. Refund tidak menambah fee.";

export async function downloadFeeSheet(from: string, to: string, q = "", filterLabel = "") {
  const { lines } = await loadFeeLines(from, to, q);
  const label = filterLabel.trim() || (q.trim() ? `Kata kunci: ${q.trim()}` : "Semua akun pada periode ini");
  await writeFeeWorkbook({ from, to, filterLabel: label, lines });
}

async function writeFeeWorkbook(input: { from: string; to: string; filterLabel: string; lines: FeeLine[] }) {
  const excel = await import("exceljs");
  const Workbook = excel.Workbook ?? (excel as { default?: { Workbook?: typeof excel.Workbook } }).default?.Workbook;
  if (!Workbook) throw new Error("Berkas Excel belum siap.");
  const book = new Workbook();
  book.creator = PLATFORM_NAME;
  book.created = new Date();
  const totals = sumFee(input.lines);
  const period = formatPeriod(input.from, input.to);
  writeSummary(book, input.filterLabel, period, totals, summarizeBySub(input.lines));
  writeDetail(book, input.filterLabel, period, totals, input.lines);
  const raw = await book.xlsx.writeBuffer();
  const blob = new Blob([raw], { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" });
  const link = document.createElement("a");
  link.href = URL.createObjectURL(blob);
  link.download = `rekap-fee-${input.from}-${input.to}.xlsx`;
  link.click();
  URL.revokeObjectURL(link.href);
}

type Book = import("exceljs").Workbook;
type Sheet = import("exceljs").Worksheet;
type Cell = import("exceljs").Cell;

function edge() {
  const line = { style: "thin" as const, color: { argb: "FFE2E8F0" } };
  return { top: line, left: line, bottom: line, right: line };
}

function paint(cell: Cell, value: string | number, options: {
  bold?: boolean;
  size?: number;
  color?: string;
  fill?: string;
  align?: "left" | "center" | "right";
  format?: string;
  wrap?: boolean;
}) {
  cell.value = value;
  cell.font = { name: "Calibri", size: options.size ?? 11, bold: options.bold ?? false, color: { argb: options.color ?? "FF0F172A" } };
  cell.alignment = { vertical: "middle", horizontal: options.align ?? "left", wrapText: options.wrap ?? false };
  cell.border = edge();
  if (options.fill) cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: options.fill } };
  if (options.format) cell.numFmt = options.format;
}

function writeTitle(sheet: Sheet, lastCol: number, subtitle: string, period: string, filterLabel: string, totals: FeeTotals) {
  sheet.mergeCells(1, 1, 1, lastCol);
  sheet.mergeCells(2, 1, 2, lastCol);
  sheet.mergeCells(3, 1, 3, lastCol);
  sheet.mergeCells(4, 1, 4, lastCol);
  sheet.mergeCells(8, 1, 8, lastCol);
  const title = sheet.getCell(1, 1);
  title.value = `${PLATFORM_NAME} - Super Admin`;
  title.font = { name: "Calibri", size: 16, bold: true, color: { argb: "FF1E293B" } };
  title.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FFFBBF24" } };
  title.alignment = { vertical: "middle", horizontal: "left" };
  sheet.getRow(1).height = 28;
  const heading = sheet.getCell(2, 1);
  heading.value = subtitle;
  heading.font = { name: "Calibri", size: 13, bold: true, color: { argb: "FF0F172A" } };
  heading.alignment = { vertical: "middle" };
  sheet.getRow(2).height = 20;
  const periodCell = sheet.getCell(3, 1);
  periodCell.value = `Periode: ${period} (waktu Jakarta, dari awal hari s.d. akhir hari)`;
  periodCell.font = { name: "Calibri", size: 11, color: { argb: "FF334155" } };
  const filterCell = sheet.getCell(4, 1);
  filterCell.value = `Filter aktif: ${filterLabel}`;
  filterCell.font = { name: "Calibri", size: 11, color: { argb: "FF334155" } };
  const labels = ["Total Lembar", "Total Bruto", "Total Fee", "Total OS"];
  const values = [totals.sheets, totals.gross, totals.fee, totals.os];
  const formats = [COUNT, MONEY, MONEY, MONEY];
  labels.forEach((label, index) => {
    paint(sheet.getCell(6, index + 1), label, { bold: true, size: 10, color: "FF475569", fill: "FFFFFBEB", align: "center" });
    paint(sheet.getCell(7, index + 1), values[index], { bold: true, size: 14, fill: "FFFFFBEB", align: "right", format: formats[index] });
  });
  for (let column = 5; column <= lastCol; column += 1) {
    paint(sheet.getCell(6, column), "", { fill: "FFFFFBEB" });
    paint(sheet.getCell(7, column), "", { fill: "FFFFFBEB" });
  }
  const note = sheet.getCell(8, 1);
  note.value = NOTE;
  note.font = { name: "Calibri", size: 10, italic: true, color: { argb: "FF475569" } };
  note.alignment = { vertical: "middle", wrapText: true };
  sheet.getRow(8).height = 32;
  sheet.pageSetup = {
    paperSize: 9,
    orientation: "landscape",
    fitToPage: true,
    fitToWidth: 1,
    fitToHeight: 0,
    horizontalCentered: true,
  };
  sheet.headerFooter = {
    oddHeader: `&L${PLATFORM_NAME} - Super Admin&R${period}`,
    oddFooter: "&LFee dari transaksi Sukses. OS belum menjadi fee.&RHalaman &P dari &N",
  };
  sheet.properties.tabColor = { argb: "FFF59E0B" };
}

function writeHeader(sheet: Sheet, row: number, headers: string[]) {
  headers.forEach((header, index) => {
    paint(sheet.getCell(row, index + 1), header, { bold: true, color: "FFFFFFFF", fill: "FF1E3A5F", align: "center", wrap: true });
  });
  sheet.getRow(row).height = 24;
  sheet.views = [{ state: "frozen", ySplit: row, showGridLines: false }];
  sheet.autoFilter = { from: { row, column: 1 }, to: { row, column: headers.length } };
}

function writeTotal(sheet: Sheet, row: number, labelColumn: number, formulas: Array<{ column: number; format: string; formula: string }>, lastCol: number) {
  for (let column = 1; column <= lastCol; column += 1) {
    paint(sheet.getCell(row, column), column === labelColumn ? "TOTAL" : "", { bold: true, fill: "FFF1F5F9", align: column === labelColumn ? "left" : "right" });
  }
  formulas.forEach((item) => {
    const cell = sheet.getCell(row, item.column);
    cell.value = { formula: item.formula };
    cell.numFmt = item.format;
    cell.font = { name: "Calibri", size: 11, bold: true, color: { argb: "FF0F172A" } };
  });
  sheet.getRow(row).height = 22;
}

function writeSummary(book: Book, filterLabel: string, period: string, totals: FeeTotals, rows: ReturnType<typeof summarizeBySub>) {
  const sheet = book.addWorksheet("Ringkasan", { properties: { defaultRowHeight: 18 } });
  const headers = ["Mitra", "Sub Mitra", "Lembar Sukses", "Bruto (Rp)", "Fee (Rp)", "OS (Rp)", "Arah pembagian"];
  writeTitle(sheet, headers.length, "Rekap Fee — Ringkasan per Mitra", period, filterLabel, totals);
  writeHeader(sheet, 10, headers);
  const start = 11;
  rows.forEach((row, index) => {
    const line = start + index;
    const fill = index % 2 === 0 ? "FFFFFFFF" : "FFF8FAFC";
    const direction = row.submitra === DIRECT_SUB
      ? "Super Admin → Mitra → Loket"
      : "Super Admin → Mitra → Sub Mitra → Loket";
    paint(sheet.getCell(line, 1), row.mitra, { bold: true, fill });
    paint(sheet.getCell(line, 2), row.submitra, { fill });
    paint(sheet.getCell(line, 3), row.sheets, { fill, align: "right", format: COUNT });
    paint(sheet.getCell(line, 4), row.gross, { fill, align: "right", format: MONEY });
    paint(sheet.getCell(line, 5), row.fee, { fill, align: "right", format: MONEY, bold: true, color: "FF047857" });
    paint(sheet.getCell(line, 6), row.os, { fill, align: "right", format: MONEY, color: row.os > 0 ? "FFB45309" : "FF0F172A" });
    paint(sheet.getCell(line, 7), direction, { fill, color: "FF475569" });
  });
  const end = start + Math.max(rows.length, 1) - 1;
  const totalRow = end + 1;
  if (rows.length === 0) {
    sheet.mergeCells(start, 1, start, headers.length);
    paint(sheet.getCell(start, 1), "Tidak ada transaksi Sukses atau OS pada periode ini.", { color: "FF64748B" });
  }
  writeTotal(sheet, totalRow, 1, rows.length === 0 ? [] : [
    { column: 3, format: COUNT, formula: `SUBTOTAL(109,C${start}:C${end})` },
    { column: 4, format: MONEY, formula: `SUBTOTAL(109,D${start}:D${end})` },
    { column: 5, format: MONEY, formula: `SUBTOTAL(109,E${start}:E${end})` },
    { column: 6, format: MONEY, formula: `SUBTOTAL(109,F${start}:F${end})` },
  ], headers.length);
  sheet.columns = [
    { width: 28 }, { width: 30 }, { width: 16 }, { width: 20 }, { width: 20 }, { width: 20 }, { width: 42 },
  ];
  sheet.autoFilter = { from: { row: 10, column: 1 }, to: { row: Math.max(10, end), column: headers.length } };
}

function writeDetail(book: Book, filterLabel: string, period: string, totals: FeeTotals, lines: FeeLine[]) {
  const sheet = book.addWorksheet("Rincian", { properties: { defaultRowHeight: 18 } });
  const headers = ["Mitra", "Sub Mitra", "Kode Loket", "Loket", "Produk", "Lembar Sukses", "Fee per lembar (Rp)", "Total Fee (Rp)", "Bruto (Rp)", "OS (Rp)", "Refund (Rp)", "Catatan"];
  writeTitle(sheet, headers.length, "Rekap Fee — Rincian per Loket dan Produk", period, filterLabel, totals);
  writeHeader(sheet, 10, headers);
  const ordered = [...lines].sort((left, right) => (
    byName(left.mitra, right.mitra, NO_MITRA)
    || byName(left.submitra, right.submitra, DIRECT_SUB)
    || (left.code || left.loket).localeCompare(right.code || right.loket, "id")
    || left.product.localeCompare(right.product, "id")
  ));
  const start = 11;
  ordered.forEach((line, index) => {
    const row = start + index;
    const fill = index % 2 === 0 ? "FFFFFFFF" : "FFF8FAFC";
    const values: Array<{ value: string | number; align?: "left" | "right"; format?: string; bold?: boolean; color?: string }> = [
      { value: line.mitra, bold: true },
      { value: line.submitra },
      { value: line.code },
      { value: line.loket },
      { value: line.product },
      { value: line.sheets, align: "right", format: COUNT },
      { value: line.feeEach, align: "right", format: MONEY },
      { value: line.fee, align: "right", format: MONEY, bold: true, color: "FF047857" },
      { value: line.gross, align: "right", format: MONEY },
      { value: line.os, align: "right", format: MONEY, color: line.os > 0 ? "FFB45309" : "FF0F172A" },
      { value: line.deducted, align: "right", format: MONEY },
      { value: line.note, color: "FF475569" },
    ];
    values.forEach((item, column) => {
      paint(sheet.getCell(row, column + 1), item.value, { fill, align: item.align, format: item.format, bold: item.bold, color: item.color });
    });
  });
  const end = start + Math.max(ordered.length, 1) - 1;
  const totalRow = end + 1;
  if (ordered.length === 0) {
    sheet.mergeCells(start, 1, start, headers.length);
    paint(sheet.getCell(start, 1), "Tidak ada transaksi Sukses atau OS pada periode ini.", { color: "FF64748B" });
  }
  writeTotal(sheet, totalRow, 1, ordered.length === 0 ? [] : [
    { column: 6, format: COUNT, formula: `SUBTOTAL(109,F${start}:F${end})` },
    { column: 8, format: MONEY, formula: `SUBTOTAL(109,H${start}:H${end})` },
    { column: 9, format: MONEY, formula: `SUBTOTAL(109,I${start}:I${end})` },
    { column: 10, format: MONEY, formula: `SUBTOTAL(109,J${start}:J${end})` },
    { column: 11, format: MONEY, formula: `SUBTOTAL(109,K${start}:K${end})` },
  ], headers.length);
  sheet.columns = [
    { width: 24 }, { width: 26 }, { width: 16 }, { width: 24 }, { width: 28 },
    { width: 15 }, { width: 20 }, { width: 18 }, { width: 18 }, { width: 18 }, { width: 16 }, { width: 36 },
  ];
  sheet.autoFilter = { from: { row: 10, column: 1 }, to: { row: Math.max(10, end), column: headers.length } };
}
