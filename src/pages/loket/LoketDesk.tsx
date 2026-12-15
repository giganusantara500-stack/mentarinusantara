import { memo, useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { Bluetooth, ChevronRight, Fingerprint, Info, KeyRound, LogOut, Moon, Printer, Trash2, UserRound } from "lucide-react";
import * as XLSX from "xlsx";
import { freshAccessToken, sessionHeaders, supabase } from "@/lib/supabase";
import { changeOwnPassword, holdScreenLock, saveOwnAccount, useAuth } from "@/lib/auth";
import { LOKET_VERSION_LABEL } from "@/lib/brand";
import { useLoketRefresh } from "@/components/layout/LoketShell";
import { Button } from "@/components/ui/Button";
import { Field, Input, Select } from "@/components/ui/Form";
import { formatRupiah, formatWaktu } from "@/lib/format";
import { ADMIN_BANK_EVENT, ADMIN_FEES, adminForProduct, loadPlnAdmin, savePlnAdmin } from "@/lib/adminBank";
import { BILLER_CATEGORIES, BILLER_CATALOG, collectiveProductChoices, collectiveTab, findCatalogItem, productsFor, resolveCollectiveProduct } from "@/lib/billerCatalog";
import { PDAM_AREAS } from "@/lib/pdam";
import { depositRequest } from "@/lib/depositApi";
import { apiUrl, operatorMessage, readApiJson } from "@/lib/apiBase";
import { PAY_CONNECT_MS, PENDING_HOLD_MS, STATUS_PROBE_MS } from "@/lib/pendingWindow";
import { isProductionSuccess } from "@/lib/saleWindow";
import { loketSalesFresh, peekLoketSales, rememberLoketSales } from "@/lib/loketSalesCache";
import { compactMonths } from "@/lib/billQueue";
import { jakartaDay, moneyParts, todayLocal } from "@/lib/reporting";
import { setoranDays, setoranLines } from "@/lib/setoranReport";
import { keepMeter, meterReading } from "@/lib/meterReading";
import { PRINT_FORMATS, PRINT_KINDS, PRINTER_PRESETS, bluetoothAvailability, fittedSlipLines, formatForKind, knownBluetoothPrinters, loadPrinterSettings, officerMark, officialSlipLines, printReceipts, printThermalTest, rememberThermalPrinter, renderReceipts, sampleBill, savedThermalPrinter, savePrinterSettings, scanBluetoothPrinters, shareReceiptJpg, type PrinterSettings, type SavedPrinter } from "@/lib/printer";
export { LoketTransaksiPage } from "./TransaksiPane";

const CATEGORIES = ["PLN", "Telkom", "PDAM", "BPJS", "Finance", "Gas", "Pajak PBB", "Internet & TV", "Topup", "Telco"];
const KOLEKTIF_CATEGORIES = ["PLN", "PDAM", "GAS", "TELKOM", "BPJS", "TELCO", "FINANCE", "INTERNET & TV", "PAJAK PBB", "CUSTID"] as const;
const PRODUCTS: Record<string, string[]> = {
  PLN: ["Postpaid", "Nontaglis", "Prepaid 20", "Prepaid 50", "Prepaid 100", "Prepaid 200", "Prepaid 500", "Prepaid 1000", "Prepaid 2000", "Prepaid 3000", "Prepaid 5000", "Token 10.000.000", "Token 50.000.000"],
  Telkom: ["Telkom PSTN", "Speedy/Indihome", "IndiHome", "Telepon"],
  PDAM: PDAM_AREAS,
  BPJS: ["BPJS Kesehatan", "BPJS Tenaga Kerja", "BPJS Tenaga Kerja Denda", "Asuransi Kendaraan", "Asuransi IFG"],
  Finance: ["BAF Finance", "WOM Finance", "BCA Multifinance Mobil", "BCA Multifinance Motor", "Adira", "Mandiri Utama Finance", "Mega Finance", "Clipan Finance"],
  Gas: ["PGN", "Pertagas", "PGN 3000"],
  "Pajak PBB": ["PBB Jawa Tengah", "Pajak Daerah DKI Jakarta", "PBB Depok", "PBB Aceh Utara", "PBB Banyuwangi", "PBB Bandung", "PBB Surabaya"],
  "Internet & TV": ["Indihome", "Firstmedia", "Indovision", "MyRepublic", "CBN", "Transvision", "Biznet Home", "Iconnet"],
  Topup: ["Pulsa HP", "Data/Internet", "E-Money", "E-Wallet"],
  Telco: ["Tagihan Halo", "XL Postpaid", "Indosat Postpaid", "Three Postpaid", "Smartfren Postpaid"],
};
const BANKS = ["BCA", "Mandiri", "BRI", "BNI", "BSI"];

interface Sale {
  id: string;
  category: string;
  product: string;
  customerNumber: string;
  customerName: string;
  amount: number;
  tagihan?: number;
  denda?: number;
  adminFee?: number;
  collfee?: number;
  period?: string;
  stand?: string;
  tarif?: string;
  daya?: string;
  idpel?: string;
  meterNumber?: string;
  meterSerial?: string;
  kwh?: string;
  detail?: string;
  rawResponse?: string;
  loketCode?: string;
  loketName?: string;
  operatorName?: string;
  origin?: string;
  status: string;
  sn?: string;
  clientRef?: string;
  createdAt: string;
}

interface Bill {
  name: string;
  period: string;
  amount: number;
  denda: number;
  admin: number;
  collfee: number;
  total: number;
}

interface Member { number: string; name: string; product?: string }
interface GroupBill { number: string; name: string; product?: string; period: string; total: number; status: "LUNAS" | "BL LNS" | "LAINNYA"; note?: string; sku?: string; providerRef?: string; provider?: string; menuCategory?: string; menuProduct?: string; tagihan?: number; denda?: number; adminFee?: number; providerCost?: number; stand?: string; tarif?: string; daya?: string; checkedAt?: number }
interface Group {
  id: string;
  name: string;
  collector: string;
  category: string;
  loketCode?: string;
  ownerName?: string;
  members: Member[];
  bills: GroupBill[];
  history: { at: string; count: number; total: number }[];
}

async function authHeader() {
  const token = await freshAccessToken();
  return sessionHeaders(token, { "Content-Type": "application/json" });
}

async function apiFetch(path: string, init: RequestInit = {}, ms = 20_000) {
  const controller = new AbortController();
  const timer = window.setTimeout(() => controller.abort(), ms);
  try {
    return await fetch(apiUrl(path), { ...init, signal: controller.signal });
  } catch (error) {
    throw new Error(operatorMessage(error));
  } finally {
    window.clearTimeout(timer);
  }
}

const HOSTING_KOLEKTIF = "Layanan kolektif di hosting tidak menjawab JSON. Pastikan fungsi API dan kunci Supabase aktif.";

interface KolektifApiBody {
  error?: string;
  rows?: Group[];
  row?: Partial<Group> & { id?: string };
}

async function readApi(response: Response): Promise<{ ok: boolean; json: boolean; body: KolektifApiBody }> {
  const text = await response.text();
  if (!text) return { ok: response.ok, json: true, body: {} };
  try {
    const body = JSON.parse(text) as KolektifApiBody;
    return { ok: response.ok && !body.error, json: true, body };
  } catch {
    return { ok: false, json: false, body: { error: HOSTING_KOLEKTIF } };
  }
}

function printBill(title: string, lines: string[]) {
  const popup = window.open("", "struk", "width=460,height=720");
  if (!popup) return;
  const body = `${title}\n${lines.join("\n")}`.replace(/</g, "&lt;");
  popup.document.write(`<pre style="font-family:ui-monospace,monospace;font-size:13px;white-space:pre">${body}</pre>`);
  popup.document.close();
  popup.focus();
  popup.print();
}

function identityLine(code: string, name: string) {
  return code ? `${code} - ${name}` : name;
}

function paidNotice(message: string) {
  const cleaned = message.replace(/\s+/g, " ").trim();
  if (!cleaned || /belum\s+(lunas|bayar|terbayar|dibayar)|tagihan\s+belum/i.test(cleaned)) return "";
  if (/\[0*88\]|sudah\s+(di|ter)?bayar|tagihan\s+sudah|sudah\s+lunas|tagihan\s+lunas/i.test(cleaned)) return cleaned;
  return "";
}

function alreadyPaid(message: string, statusText = "") {
  if (statusText === "paid") return true;
  return Boolean(paidNotice(message));
}

function billUnavailable(message: string) {
  const text = message.replace(/\s+/g, " ").trim();
  if (!text || alreadyPaid(text)) return false;
  if (/produk|harga digiflazz|kode produk/i.test(text)) return false;
  return /tagihan\s+belum|belum\s+tersedia|belum\s+terbit|tidak\s+ada\s+tagihan|tidak\s+ada\s+tunggakan|belum\s+ada\s+tagihan/i.test(text);
}

function hardInquiryFailure(message: string) {
  return /gagal|gangguan|invalid|salah|tidak ditemukan|cutoff|produk|terputus|tidak dapat dihubungi|belum terpetakan/i.test(message);
}

function transportInquiry(message: string) {
  return /backend vps|tidak lengkap|belum lengkap|membalas kosong|jawaban vps|belum mendapat jawaban|tidak terjangkau|terputus di tengah|nominal tidak diubah|tidak dikenali|waktu cek|limitasi transaksi|membatasi cek transaksi|coba\s+\d+\s*menit/i.test(message);
}

function loketWalletBlocked(error: string) {
  return /saldo utama tidak cukup|dompet dibekukan|fee internal tidak cukup|^saldo tidak cukup\.?$/i.test(error.trim());
}

function waitingBill(row: GroupBill) {
  if (row.status === "LUNAS" || alreadyPaid(row.note || "")) return false;
  if (row.period === "Memuat") return true;
  if ((row.tagihan || 0) >= 1000 || (row.total || 0) >= 1000) return false;
  return transportInquiry(row.note || "") || /limitasi transaksi|membatasi cek transaksi|coba\s+\d+\s*menit/i.test(row.note || "");
}

type BillKind = "loading" | "paid" | "due" | "unavailable" | "failed";

function settledBill(row: { tagihan?: number; total?: number }) {
  return (row.tagihan || 0) >= 1000 || (row.total || 0) >= 1000;
}

function sameCustomerId(left: string, right: string) {
  const a = left.replace(/\D/g, "");
  const b = right.replace(/\D/g, "");
  return a.length >= 5 && a === b;
}

function genericPeriod(value: string) {
  const text = value.trim().toLowerCase();
  return !text || text === "tagihan" || text === "lunas" || text === "-" || text === "memuat" || text === "belum dicek";
}

function periodAgrees(recorded: string, requested: string) {
  const left = recorded.trim().toLowerCase();
  const right = requested.trim().toLowerCase();
  if (genericPeriod(left) || genericPeriod(right)) return true;
  if (left.includes(right) || right.includes(left)) return true;
  const months = ["januari", "februari", "maret", "april", "mei", "juni", "juli", "agustus", "september", "oktober", "november", "desember"];
  const short = ["jan", "feb", "mar", "apr", "mei", "jun", "jul", "agu", "sep", "okt", "nov", "des"];
  const monthOf = (value: string) => short.findIndex((label, index) => value.includes(months[index]) || new RegExp(`\\b${label}\\b`).test(value));
  const found = monthOf(left);
  return found >= 0 && found === monthOf(right);
}

function collectivePayRef(groupId: string, row: GroupBill) {
  const stamp = `${row.period}|${row.tagihan || 0}|${row.total || 0}`;
  let hash = 2166136261;
  for (let index = 0; index < stamp.length; index += 1) hash = Math.imul(hash ^ stamp.charCodeAt(index), 16777619);
  const token = (hash >>> 0).toString(36);
  const id = groupId.replace(/[^a-z0-9]/gi, "").slice(0, 12);
  const number = row.number.replace(/\W/g, "").slice(-12);
  return `k${id}${number}${token}`.replace(/[^A-Za-z0-9._:-]/g, "").slice(0, 80);
}

function billKind(row: GroupBill): BillKind {
  if (row.period === "Memuat") return "loading";
  const note = row.note || "";
  if (row.status === "LUNAS") return settledBill(row) ? "paid" : "unavailable";
  if (billUnavailable(note)) return "unavailable";
  const principal = row.tagihan || 0;
  const payable = principal >= 1000 || ((row.total || 0) >= 1000 && principal >= 1000);
  if (row.status === "BL LNS") return payable ? "due" : "unavailable";
  return "failed";
}

function monthOf(period: string) {
  const parts = period.split("·").map((item) => item.trim()).filter((item) => item && !/VA\b/i.test(item) && !/^\d+\s+lembar$/i.test(item));
  return parts.join(", ") || period;
}

function compactPeriod(period: string) {
  const full = monthOf(period);
  if (!full || full === "Memuat" || full === "Belum dicek" || full === "-" || full === "Tagihan") return full;
  return compactMonths(full) || full;
}

function menuForMember(product: string, groupCategory: string) {
  const menu = resolveCollectiveProduct(product, product)
    || resolveCollectiveProduct(groupCategory, product)
    || resolveCollectiveProduct(canonicalCategory(product || groupCategory), product || groupCategory);
  if (menu) return menu;
  if (canonicalCategory(groupCategory || product) === "PLN") return { category: "PLN", product: "Postpaid" };
  return null;
}

function customerDigits(category: string, number: string) {
  const compact = number.replace(/\s+/g, "");
  const scientific = /^(\d+(\.\d+)?)e\+(\d+)$/i.exec(compact);
  const expanded = scientific && Number.isFinite(Number(compact)) ? Number(compact).toFixed(0) : number.trim();
  const digits = expanded.replace(/\D/g, "");
  if (category === "PLN" || category === "PDAM" || category === "BPJS" || category === "GAS" || category === "TELKOM") return digits;
  return expanded;
}

function inquiryFailure(message: string) {
  const text = message.replace(/\s+/g, " ").trim();
  if (/belum tersedia/i.test(text)) return "Tagihan belum tersedia";
  if (!text) return "Jawaban VPS kosong. Nominal tidak diubah.";
  if (/^sesi\b/i.test(text)) return text;
  const full = (transportInquiry(text) || /^gagal\b/i.test(text)) ? text : `Gagal: ${text}`;
  if (full.length <= 160) return full;
  const cut = full.slice(0, 157);
  const space = cut.lastIndexOf(" ");
  return `${(space > 80 ? cut.slice(0, space) : cut).trim()}...`;
}

function transientInquiry(status: number, message: string) {
  return status === 429 || status >= 500 || /antrean|terputus|tidak lengkap|belum lengkap|membalas kosong|jawaban vps|tidak terjangkau|waktu cek|belum mendapat jawaban|nominal tidak diubah/i.test(message);
}

async function readInquiryBody(response: Response) {
  const text = await response.text();
  const trimmed = text.replace(/^\uFEFF/, "").trim();
  if (!trimmed) {
    return { error: "VPS membalas kosong. Tagihan ID ini tidak diubah menjadi Rp0.", statusText: "failed" } as Record<string, unknown>;
  }
  try {
    const body = JSON.parse(trimmed) as Record<string, unknown>;
    return body && typeof body === "object" ? body : { error: "Jawaban VPS tidak dikenali. Tagihan ID ini tidak diubah menjadi Rp0.", statusText: "failed" };
  } catch {
    return { error: "Jawaban VPS terputus di tengah. Tagihan ID ini tidak diubah menjadi Rp0.", statusText: "failed" };
  }
}

function rupiahValue(value: unknown) {
  if (typeof value === "number" && Number.isFinite(value)) return Math.max(0, Math.round(value));
  let raw = String(value ?? "").trim().replace(/rp\.?/ig, "").replace(/\s/g, "");
  if (!raw) return 0;
  if (/^\d{1,3}(\.\d{3})+(,\d+)?$/.test(raw)) raw = raw.replace(/\./g, "").replace(",", ".");
  else if (/^\d{1,3}(,\d{3})+(\.\d+)?$/.test(raw)) raw = raw.replace(/,/g, "");
  const amount = Number(raw.replace(/[^\d.-]/g, ""));
  return Number.isFinite(amount) ? Math.max(0, Math.round(amount)) : 0;
}

function quotedBill(quote: Record<string, unknown>, fallbackAdmin: number) {
  const lines = Array.isArray(quote.lines) ? quote.lines : [];
  const fromLines = lines.reduce((sum, line) => {
    const row = line && typeof line === "object" ? line as Record<string, unknown> : {};
    return sum + rupiahValue(row.amount ?? row.nilai_tagihan ?? row.tagihan);
  }, 0);
  const lineFine = lines.reduce((sum, line) => {
    const row = line && typeof line === "object" ? line as Record<string, unknown> : {};
    return sum + rupiahValue(row.denda);
  }, 0);
  const tagihan = rupiahValue(quote.amount ?? quote.tagihan ?? quote.nilai_tagihan) || fromLines;
  const denda = rupiahValue(quote.denda) || lineFine;
  const admin = rupiahValue(quote.adminFee) || (tagihan >= 1000 || rupiahValue(quote.total) >= 1000 ? fallbackAdmin : 0);
  const total = rupiahValue(quote.total) || (tagihan >= 1000 ? tagihan + denda + admin : 0);
  return { tagihan, denda, admin, total };
}

function billStatusLabel(row: GroupBill) {
  const kind = billKind(row);
  if (kind === "loading") return "Memuat";
  if (kind === "paid") return "LUNAS";
  if (kind === "unavailable") return "BELUM TERSEDIA";
  if (kind === "due") return "BL LUNAS";
  if (/sesi tidak valid|sesi tidak terkirim|sesi habis|login ulang|akun loket tidak aktif/i.test(row.note || "")) return "SESI HABIS";
  if (transportInquiry(row.note || "")) return "CEK ULANG";
  return "GAGAL";
}

function billStatusDetail(row: GroupBill) {
  const label = billStatusLabel(row);
  const note = (row.note || "").replace(/\s+/g, " ").trim();
  return note && note !== label ? note : label;
}

function presentCollectiveBill(row: GroupBill): GroupBill {
  if (row.status === "LUNAS" && !settledBill(row)) {
    return { ...row, status: "LAINNYA", note: row.note && row.note !== "LUNAS" ? row.note : "Tagihan Rp0 tidak ditandai lunas." };
  }
  const kind = billKind(row);
  if (kind === "unavailable") {
    if (row.status === "LAINNYA" && row.note === "BELUM TERSEDIA" && !row.tagihan && !row.denda && !row.adminFee && !row.total) return row;
    return { ...row, status: "LAINNYA", note: "BELUM TERSEDIA", tagihan: 0, denda: 0, adminFee: 0, total: 0 };
  }
  return row;
}

function applyDeskAdmin(row: GroupBill, plnChoice: number): GroupBill {
  if (row.period === "Memuat" || row.status === "LUNAS" || row.status === "LAINNYA") return row;
  const admin = adminForProduct(row.menuCategory || row.product || "", row.menuProduct || row.product || "", plnChoice);
  const denda = row.denda || 0;
  const tagihan = row.tagihan && row.tagihan > 0 ? row.tagihan : Math.max(0, (row.total || 0) - (row.adminFee || 0) - denda);
  if (tagihan < 1000 && row.total < 1000) return row;
  const total = tagihan + denda + admin;
  if (row.tagihan === tagihan && row.denda === denda && row.adminFee === admin && row.total === total) return row;
  return { ...row, tagihan, adminFee: admin, total };
}

function priceBill(row: GroupBill, plnChoice: number) {
  return applyDeskAdmin(presentCollectiveBill(row), plnChoice);
}

function billFresh(bill: GroupBill | undefined, now = Date.now()) {
  if (!bill?.checkedAt) return false;
  if (bill.period === "Belum dicek" || bill.period === "Memuat") return false;
  const ttl = bill.status === "LUNAS" ? PAID_TTL_MS : CHECK_TTL_MS;
  return now - bill.checkedAt < ttl;
}

function displayBill(member: Member, bill: GroupBill | undefined, cache: Map<string, GroupBill>): GroupBill {
  const name = storedName(member.name) || storedName(bill?.name || "");
  const product = member.product || bill?.product || "";
  const key = memberKey({ number: member.number, product });
  if (bill && bill.period !== "Memuat" && quoteSettled(bill)) {
    if (bill.name === name && (bill.product || "") === product) return bill;
    const aligned = { ...bill, name, product };
    const cached = cache.get(key);
    if (
      cached
      && cached.name === aligned.name
      && (cached.product || "") === (aligned.product || "")
      && cached.total === aligned.total
      && cached.status === aligned.status
      && cached.note === aligned.note
      && cached.period === aligned.period
      && cached.checkedAt === aligned.checkedAt
      && cached.adminFee === aligned.adminFee
      && cached.tagihan === aligned.tagihan
    ) return cached;
    cache.set(key, aligned);
    return aligned;
  }
  const note = bill?.period === "Memuat" ? "" : (bill?.note || "");
  const cached = cache.get(key);
  if (cached && cached.period === "Belum dicek" && cached.name === name && (cached.product || "") === product && cached.note === note && cached.number === member.number && !cached.total) return cached;
  const created: GroupBill = { number: member.number, name, product, period: "Belum dicek", total: 0, status: "LAINNYA", providerRef: "", note };
  cache.set(key, created);
  return created;
}

const KOLEKTIF_ROW_HEIGHT = 40;
const KOLEKTIF_OVERSCAN = 8;
const KOLEKTIF_BATCH_SIZE = 4;

const CollectiveBillRow = memo(function CollectiveBillRow({
  row,
  index,
  selected,
  paying,
  busy,
  pending,
  plnAdmin,
  onToggle,
  onRecheck,
  onRelease,
}: {
  row: GroupBill;
  index: number;
  selected: boolean;
  paying: boolean;
  busy: boolean;
  pending: boolean;
  plnAdmin: number;
  onToggle: (key: string, checked: boolean) => void;
  onRecheck: (key: string) => void;
  onRelease: (key: string) => void;
}) {
  const priced = priceBill(row, plnAdmin);
  const key = memberKey(row);
  const kind = billKind(priced);
  const ready = !pending;
  const detail = !ready ? (busy ? "Memeriksa tagihan..." : "Menunggu giliran cek") : billStatusDetail(priced);
  const label = !ready ? (busy ? "Memeriksa" : "Menunggu") : billStatusLabel(priced);
  const loading = ready && priced.period === "Memuat";
  return (
    <tr style={{ height: KOLEKTIF_ROW_HEIGHT }} className="border-t border-slate-100 text-slate-700">
      <td className="h-10 max-h-10 overflow-hidden px-1 py-0.5"><input type="checkbox" checked={ready && selected} disabled={!ready || paying} onChange={(event) => { if (ready) onToggle(key, event.target.checked); }} /></td>
      <td className="h-10 max-h-10 overflow-hidden px-1 py-0.5 tabular-nums">{index + 1}</td>
      <td className="h-10 max-h-10 truncate px-1 py-0.5 font-mono" title={row.number}>{row.number}</td>
      <td className="h-10 max-h-10 truncate px-1 py-0.5" title={ready ? shownCustomer(priced.name) : ""}>{ready ? shownCustomer(priced.name) : "—"}</td>
      <td className="h-10 max-h-10 min-w-[7.5rem] truncate px-1 py-0.5" title={ready ? (priced.menuProduct || priced.product || "") : ""}>{ready ? (priced.menuProduct || priced.product || canonicalCategory(priced.product)) : "—"}</td>
      <td className="h-10 max-h-10 whitespace-normal px-1 py-0.5 leading-4" title={ready ? monthOf(priced.period) : ""}>{ready ? compactPeriod(priced.period) : "—"}</td>
      <td className="h-10 max-h-10 whitespace-nowrap px-1 py-0.5 text-right tabular-nums">{!ready || loading ? "—" : formatRupiah(priced.tagihan || 0)}</td>
      <td className="h-10 max-h-10 whitespace-nowrap px-1 py-0.5 text-right tabular-nums">{!ready || loading ? "—" : formatRupiah(priced.adminFee || 0)}</td>
      <td className="h-10 max-h-10 min-w-[11rem] whitespace-nowrap px-1 py-0.5 text-right font-semibold tabular-nums">{!ready || loading ? "—" : formatRupiah(priced.total)}</td>
      <td className="h-10 max-h-10 overflow-hidden px-1 py-0.5 align-middle" title={detail}>
        <div className="truncate text-[11px] font-semibold leading-4">{label}</div>
        {detail !== label && <div className="truncate text-[10px] leading-4 text-slate-500">{detail}</div>}
      </td>
      <td className="h-10 max-h-10 whitespace-nowrap px-1 py-0.5 text-right">
        {ready && (kind === "failed" || kind === "unavailable") && <button type="button" onClick={() => onRecheck(key)} disabled={paying} className="mr-1 text-[11px] font-semibold leading-4 text-sky-700 disabled:opacity-40">Cek</button>}
        <button type="button" onClick={() => onRelease(key)} className="text-[11px] font-semibold leading-4 text-rose-600">Keluarkan</button>
      </td>
    </tr>
  );
});

const SHEET_A4 = { css: "A4 portrait", widthMm: 210, heightMm: 297, label: "a4" as const };
const SHEET_F4 = { css: "215mm 330mm", widthMm: 215, heightMm: 330, label: "f4" as const };

function sheetCss(pageSize: string) {
  return `
.sheet{box-sizing:border-box;font-family:"Segoe UI",Arial,sans-serif;font-size:10pt;line-height:1.3;color:#0f172a}
.sheet h1{margin:0;padding-top:0;font-size:13pt;letter-spacing:.03em}
.sheet h2{margin:1px 0 6px;font-size:11pt}
.sheet .meta{margin:0 0 6px}
.sheet .meta p{margin:0}
.sheet table{width:100%;max-width:100%;border-collapse:collapse;table-layout:fixed}
.sheet th,.sheet td{border:1px solid #0f172a;vertical-align:top}
.sheet th{background:#e2e8f0;font-weight:700;text-align:center}
.sheet table.list{font-family:"Arial Narrow","Liberation Sans Narrow",Arial,"Segoe UI",sans-serif;font-size:8pt;line-height:1.25}
.sheet table.list th,.sheet table.list td{padding:2px 3px;white-space:normal;overflow:visible;text-overflow:clip;word-break:break-word;overflow-wrap:anywhere;hyphens:manual;line-height:1.25}
.sheet table.list tr{break-inside:avoid;page-break-inside:avoid}
.sheet table.list thead{display:table-header-group}
.sheet td.num,.sheet th.num{text-align:right;font-variant-numeric:tabular-nums;white-space:nowrap;word-break:keep-all;overflow-wrap:normal}
.sheet tr.total td{font-weight:700;background:#f8fafc}
.sheet .recap{width:100%;max-width:100%;margin-top:8px;font-size:9pt}
.sheet .recap th,.sheet .recap td{padding:2px 4px;white-space:normal;overflow:visible;text-overflow:clip;word-break:break-word;line-height:1.25}
@page{size:${pageSize};margin:0}
@media print{
  html,body{margin:0;padding:0;background:#fff}
  .kolektif-toolbar,.kolektif-preview{display:none !important}
  .kolektif-zoom{zoom:1 !important;width:auto !important}
  #kolektif-print{width:100% !important;max-width:100% !important;min-height:0 !important;margin:0 !important;padding:16mm 7mm 10mm !important;box-shadow:none !important;box-sizing:border-box !important}
}
`;
}

function sheetFileName(group: { collector?: string; name?: string }) {
  const safe = (group.collector || group.name || "kolektif").replace(/[^\w.-]+/g, "-").replace(/^-|-$/g, "") || "kolektif";
  return `daftar-tagihan-${safe}`;
}

function sheetDocument(inner: string, pageSize: string) {
  const fit = `html,body{margin:0;padding:0;background:#fff}#kolektif-print{width:100% !important;max-width:100% !important;min-height:0 !important;margin:0 !important;padding:16mm 7mm 10mm !important;box-sizing:border-box !important;box-shadow:none !important}@page{size:${pageSize};margin:0}`;
  return `<!doctype html><html lang="id"><head><meta charset="utf-8"><title>Daftar Tagihan Kolektif</title><style>${sheetCss(pageSize)}${fit}</style></head><body>${inner}</body></html>`;
}

function downloadSheetFile(name: string, html: string) {
  try {
    const url = URL.createObjectURL(new Blob([html], { type: "text/html;charset=utf-8" }));
    const link = document.createElement("a");
    link.href = url;
    link.download = `${name}.html`;
    document.body.appendChild(link);
    link.click();
    link.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 60_000);
    return true;
  } catch {
    return false;
  }
}

function openSheetWindow(html: string, print: boolean) {
  const popup = window.open("about:blank", "mentari-kolektif-sheet", "width=980,height=760");
  if (!popup) return false;
  try {
    popup.document.open();
    popup.document.write(html);
    popup.document.close();
  } catch {
    popup.close();
    return false;
  }
  if (print) window.setTimeout(() => { try { popup.focus(); popup.print(); } catch { /* dialog cetak jendela baru */ } }, 300);
  return true;
}

function sheetCanceled(result: { canceled?: boolean; reason?: string } | void) {
  if (!result) return false;
  if (result.canceled) return true;
  return /cancel|dibatalkan|ditutup/i.test(result.reason || "");
}

function printHooked() {
  return (window as Window & { __mentariPrintHook?: string }).__mentariPrintHook === "raw-only";
}

function sheetMoney(rows: GroupBill[]) {
  return {
    count: rows.length,
    tagihan: rows.reduce((sum, row) => sum + (row.tagihan || 0), 0),
    admin: rows.reduce((sum, row) => sum + (row.adminFee || 0), 0),
    total: rows.reduce((sum, row) => sum + (row.total || 0), 0),
  };
}

function CollectiveSheetPreview({ group, code, loketName, onClose }: { group: Group; code: string; loketName: string; onClose: () => void }) {
  const [zoom, setZoom] = useState(1);
  const [notice, setNotice] = useState("");
  const [sheetTask, setSheetTask] = useState<"" | "print" | "save">("");
  const sheetLock = useRef(false);
  const sheet = loadPrinterSettings(code).kind === "tinta" ? SHEET_F4 : SHEET_A4;
  const period = group.bills.map((bill) => monthOf(bill.period)).find((item) => item && item !== "Memuat" && item !== "-" && item !== "Tagihan" && item !== "Lunas") || new Date().toLocaleDateString("id-ID", { month: "long", year: "numeric" });
  const due = sheetMoney(group.bills.filter((bill) => billKind(bill) === "due"));
  const paid = sheetMoney(group.bills.filter((bill) => billKind(bill) === "paid"));
  const missing = sheetMoney(group.bills.filter((bill) => billKind(bill) === "unavailable"));
  const failed = sheetMoney(group.bills.filter((bill) => billKind(bill) === "failed"));
  const all = sheetMoney(group.bills);
  const recap = [
    ["BELUM LUNAS", due],
    ["LUNAS", paid],
    ["BELUM TERSEDIA", missing],
    ["GAGAL", failed],
    ["TOTAL", all],
  ] as const;
  const paperHtml = () => {
    const paper = document.getElementById("kolektif-print");
    return paper ? sheetDocument(paper.outerHTML, sheet.css) : "";
  };
  const runPrint = async () => {
    const html = paperHtml();
    if (!html) return "Daftar tagihan belum siap dicetak.";
    const desktop = window.loketDesktop;
    const stored = loadPrinterSettings(code);
    const deviceName = stored.printer.trim();
    const fileName = sheetFileName(group);
    if (!deviceName) return "Printer belum dipilih. Buka Setting Printer, pilih printer, lalu simpan.";
    let blocked = "";
    if (desktop?.printPage) {
      try {
        const result = await desktop.printPage({ html, deviceName, silent: true, fileName, paper: sheet.label, widthMm: sheet.widthMm, heightMm: sheet.heightMm });
        if (result?.ok) return `Daftar dikirim ke ${deviceName}.`;
        if (sheetCanceled(result)) return "Cetak dibatalkan.";
        return result?.reason || "Printer tidak menerima daftar tagihan.";
      } catch (error) {
        return operatorMessage(error, "Printer tidak menerima daftar tagihan.");
      }
    }
    if (desktop?.printSlip) {
      try {
        const result = await desktop.printSlip({ html, text: "", lines: 36, deviceName, widthMm: sheet.widthMm, heightMm: sheet.heightMm, silent: false });
        if (result?.ok) return `Daftar dikirim ke ${deviceName}.`;
        if (sheetCanceled(result)) return "Cetak dibatalkan.";
        blocked = result?.reason || blocked;
      } catch (error) {
        blocked = operatorMessage(error, blocked);
      }
    }
    if (!desktop && !printHooked()) {
      window.print();
      return "Dialog cetak browser terbuka.";
    }
    if (openSheetWindow(html, true)) return "Jendela cetak terbuka. Pilih printer atau Microsoft Print to PDF.";
    return blocked ? `Cetak gagal: ${blocked}` : "Cetak diblokir. Izinkan jendela baru, lalu tekan Cetak lagi.";
  };
  const runSave = async () => {
    const html = paperHtml();
    if (!html) return "Daftar tagihan belum siap disimpan.";
    const name = sheetFileName(group);
    const save = window.loketDesktop?.savePage;
    let blocked = "";
    if (save) {
      try {
        const result = await save({ html, fileName: name, paper: sheet.label, widthMm: sheet.widthMm, heightMm: sheet.heightMm });
        if (result?.ok) return "PDF daftar tagihan disimpan.";
        if (sheetCanceled(result)) return "Penyimpanan dibatalkan.";
        blocked = result?.reason || blocked;
      } catch (error) {
        blocked = operatorMessage(error, blocked);
      }
    }
    const downloaded = downloadSheetFile(name, html);
    if (window.loketDesktop || printHooked()) {
      if (openSheetWindow(html, true)) return downloaded ? "Dialog PDF terbuka. File HTML juga diunduh." : "Dialog PDF terbuka. Pilih Microsoft Print to PDF.";
      if (downloaded) return "File HTML diunduh.";
      return blocked ? `Simpan gagal: ${blocked}` : "Simpan diblokir. Izinkan unduhan atau jendela baru, lalu tekan Simpan lagi.";
    }
    if (downloaded) return "File daftar tagihan diunduh.";
    if (openSheetWindow(html, false)) return "Jendela daftar terbuka. Simpan dari menu browser.";
    return "Simpan diblokir. Izinkan unduhan, lalu tekan Simpan lagi.";
  };
  const pressSheet = (task: "print" | "save") => (event: { preventDefault: () => void; stopPropagation: () => void }) => {
    event.preventDefault();
    event.stopPropagation();
    if (sheetLock.current) return;
    sheetLock.current = true;
    setSheetTask(task);
    setNotice(task === "print" ? "Mencetak daftar tagihan..." : "Menyimpan daftar tagihan...");
    const releaseIdle = holdScreenLock();
    void (task === "print" ? runPrint() : runSave()).then((message) => {
      setNotice(message);
    }).catch((error: unknown) => {
      setNotice(operatorMessage(error, "Daftar tagihan gagal diproses."));
    }).finally(() => {
      releaseIdle();
      sheetLock.current = false;
      setSheetTask("");
    });
  };
  useEffect(() => {
    const style = document.createElement("style");
    style.textContent = `@media print{body.printing-kolektif > *:not(#kolektif-print-host){display:none !important}#kolektif-print-host{display:block !important}.kolektif-toolbar{display:none !important}}`;
    document.head.appendChild(style);
    let host: HTMLDivElement | null = null;
    const prepare = () => {
      if (host) return;
      const paper = document.getElementById("kolektif-print");
      if (!paper) return;
      host = document.createElement("div");
      host.id = "kolektif-print-host";
      host.innerHTML = `<style>${sheetCss(sheet.css)}</style>${paper.outerHTML}`;
      document.body.appendChild(host);
      document.body.classList.add("printing-kolektif");
    };
    const finish = () => {
      document.body.classList.remove("printing-kolektif");
      host?.remove();
      host = null;
    };
    window.addEventListener("beforeprint", prepare);
    window.addEventListener("afterprint", finish);
    return () => {
      window.removeEventListener("beforeprint", prepare);
      window.removeEventListener("afterprint", finish);
      finish();
      style.remove();
    };
  }, [sheet.css]);
  return createPortal(
    <div className="kolektif-preview loket-no-drag fixed inset-0 z-[200000] flex flex-col bg-slate-300" style={{ pointerEvents: "auto" }}>
      <style>{`${sheetCss(sheet.css)}
@media print{
  body.printing-kolektif > *:not(#kolektif-print-host){display:none !important}
  #kolektif-print-host,#kolektif-print-host *{visibility:visible}
}`}</style>
      <div className="kolektif-toolbar flex shrink-0 flex-wrap items-center gap-2 border-b border-slate-300 bg-white px-3 py-2 shadow-sm">
        <button type="button" onClick={pressSheet("print")} disabled={sheetTask !== ""} className="loket-no-drag rounded-md bg-amber-500 px-3 py-1.5 text-sm font-bold text-slate-950 disabled:opacity-60">{sheetTask === "print" ? "Mencetak..." : "Cetak"}</button>
        <button type="button" onClick={pressSheet("save")} disabled={sheetTask !== ""} className="loket-no-drag rounded-md border border-slate-300 bg-white px-3 py-1.5 text-sm font-semibold text-slate-800 disabled:opacity-60">{sheetTask === "save" ? "Menyimpan..." : "Simpan"}</button>
        <div className="ml-1 flex items-center gap-1">
          <button type="button" onClick={() => setZoom((value) => Math.max(0.6, Math.round((value - 0.1) * 10) / 10))} className="rounded-md border border-slate-300 px-2 py-1.5 text-sm font-bold text-slate-800">−</button>
          <button type="button" onClick={() => setZoom(1)} className="min-w-16 rounded-md border border-slate-300 px-2 py-1.5 text-sm font-semibold text-slate-800">{Math.round(zoom * 100)}%</button>
          <button type="button" onClick={() => setZoom((value) => Math.min(1.6, Math.round((value + 0.1) * 10) / 10))} className="rounded-md border border-slate-300 px-2 py-1.5 text-sm font-bold text-slate-800">+</button>
        </div>
        <button type="button" onClick={onClose} className="loket-no-drag ml-auto rounded-md border border-slate-300 px-3 py-1.5 text-sm font-semibold text-slate-800">Tutup</button>
        {notice && <p className="basis-full truncate text-xs font-semibold text-slate-800" role="status">{notice}</p>}
      </div>
      <div className="min-h-0 flex-1 overflow-auto px-4 py-6">
        <div className="kolektif-zoom mx-auto" style={{ width: sheet.widthMm === 215 ? "215mm" : "210mm", zoom }}>
          <article id="kolektif-print" className="sheet bg-white shadow-xl" style={{ width: sheet.widthMm === 215 ? "215mm" : "210mm", minHeight: sheet.heightMm === 330 ? "330mm" : "297mm", padding: "16mm 7mm 10mm", boxSizing: "border-box" }}>
            <h1>MENTARI NUSANTARA</h1>
            <h2>DAFTAR TAGIHAN PELANGGAN</h2>
            <div className="meta">
              <p>Bulan Tagihan : {period}</p>
              <p>IDPP : {identityLine(group.loketCode || code, loketName)}</p>
              <p>Nama Daftar : {group.collector || group.name}</p>
              <p>Tanggal Cetak : {new Date().toLocaleString("id-ID")}</p>
            </div>
            <table className="list">
              <colgroup>
                <col style={{ width: "4%" }} />
                <col style={{ width: "12%" }} />
                <col style={{ width: "16%" }} />
                <col style={{ width: "10%" }} />
                <col style={{ width: "15%" }} />
                <col style={{ width: "11%" }} />
                <col style={{ width: "11%" }} />
                <col style={{ width: "11%" }} />
                <col style={{ width: "10%" }} />
              </colgroup>
              <thead>
                <tr>
                  <th>NO</th>
                  <th>ID PELANGGAN</th>
                  <th>NAMA PELANGGAN</th>
                  <th>PERIODE</th>
                  <th>STAND METER</th>
                  <th className="num">TAGIHAN</th>
                  <th className="num">ADMIN BANK</th>
                  <th className="num">RP.TOTAL</th>
                  <th>STATUS</th>
                </tr>
              </thead>
              <tbody>
                {group.bills.map((bill, index) => (
                  <tr key={`${bill.number}-${index}`}>
                    <td className="num">{index + 1}</td>
                    <td title={bill.number}>{bill.number}</td>
                    <td title={bill.name || "—"}>{bill.name || "—"}</td>
                    <td title={compactPeriod(bill.period)}>{compactPeriod(bill.period)}</td>
                    <td title={bill.stand || "-"}>{bill.stand || "-"}</td>
                    <td className="num">{formatRupiah(bill.tagihan || 0)}</td>
                    <td className="num">{formatRupiah(bill.adminFee || 0)}</td>
                    <td className="num">{formatRupiah(bill.total)}</td>
                    <td title={billStatusDetail(bill)}>{billStatusLabel(bill)}</td>
                  </tr>
                ))}
                <tr className="total">
                  <td colSpan={5}>TOTAL SELURUHNYA</td>
                  <td className="num">{formatRupiah(all.tagihan)}</td>
                  <td className="num">{formatRupiah(all.admin)}</td>
                  <td className="num">{formatRupiah(all.total)}</td>
                  <td>{all.count} pelanggan</td>
                </tr>
              </tbody>
            </table>
            <table className="recap">
              <thead>
                <tr>
                  <th>REKAP</th>
                  <th className="num">LEMBAR</th>
                  <th className="num">RP TAGIHAN</th>
                  <th className="num">RP ADMIN</th>
                  <th className="num">RP TOTAL</th>
                </tr>
              </thead>
              <tbody>
                {recap.map(([label, row]) => (
                  <tr key={label} className={label === "TOTAL" ? "total" : undefined}>
                    <td>{label}</td>
                    <td className="num">{row.count}</td>
                    <td className="num">{formatRupiah(row.tagihan)}</td>
                    <td className="num">{formatRupiah(row.admin)}</td>
                    <td className="num">{formatRupiah(row.total)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </article>
        </div>
      </div>
    </div>,
    document.body,
  );
}

function cacheKey(userId: string) {
  return `mentari-kolektif:${userId}`;
}

function storedName(name: string) {
  const value = name.trim();
  return /^pelanggan(\s+\d+)?$/i.test(value) ? "" : value;
}

function preferShownName(incoming: string, stored: string) {
  return storedName(incoming) || storedName(stored);
}

function shownCustomer(name: string) {
  return storedName(name) || "—";
}

function normalizeBill(bill: Partial<GroupBill>): GroupBill {
  const tagihan = Number(bill.tagihan) || 0;
  const total = Number(bill.total) || 0;
  let status: GroupBill["status"] = bill.status === "LUNAS" || bill.status === "LAINNYA" || bill.status === "BL LNS" ? bill.status : "BL LNS";
  let note = bill.note ? String(bill.note) : "";
  if (status === "LUNAS" && tagihan < 1000 && total < 1000) {
    status = "LAINNYA";
    note = note && note !== "LUNAS" ? note : "Tagihan Rp0 tidak ditandai lunas.";
  }
  return {
    number: String(bill.number ?? "").trim(),
    name: storedName(String(bill.name ?? "")),
    product: bill.product ? String(bill.product) : "",
    period: String(bill.period ?? ""),
    total,
    status,
    note,
    sku: bill.sku ? String(bill.sku) : "",
    providerRef: bill.providerRef ? String(bill.providerRef) : "",
    menuCategory: bill.menuCategory ? String(bill.menuCategory) : "",
    menuProduct: bill.menuProduct ? String(bill.menuProduct) : "",
    tagihan: Number(bill.tagihan) || 0,
    denda: Number(bill.denda) || 0,
    adminFee: Number(bill.adminFee) || 0,
    providerCost: Number(bill.providerCost) || 0,
    stand: bill.stand ? String(bill.stand) : "",
    tarif: bill.tarif ? String(bill.tarif) : "",
    daya: bill.daya ? String(bill.daya) : "",
    checkedAt: Number(bill.checkedAt) || 0,
  };
}

function normalizeGroup(row: Partial<Group> & { members?: Member[]; bills?: GroupBill[] }): Group {
  const members = Array.isArray(row.members)
    ? row.members.filter((member) => member?.number).map((member) => ({
      number: String(member.number).trim(),
      name: storedName(String(member.name || "")),
      product: member.product ? String(member.product) : "",
    }))
    : [];
  return {
    id: row.id || crypto.randomUUID(),
    name: row.name || row.collector || "Kolektor",
    collector: row.collector || row.name || "Kolektor",
    category: typeof row.category === "string" ? row.category.trim() : "",
    loketCode: row.loketCode,
    ownerName: row.ownerName,
    members,
    bills: Array.isArray(row.bills) ? row.bills.map((bill) => normalizeBill(bill)).filter((bill) => bill.number) : [],
    history: Array.isArray(row.history) ? row.history : [],
  };
}

function readCollectiveCache(userId: string) {
  if (!userId) return null;
  try {
    const parsed = JSON.parse(localStorage.getItem(cacheKey(userId)) || "") as { dirty?: boolean; rows?: Group[] };
    if (!Array.isArray(parsed?.rows)) return null;
    return { dirty: Boolean(parsed.dirty), rows: adoptGroups(parsed.rows) };
  } catch {
    return null;
  }
}

function writeCollectiveCache(userId: string, rows: Group[], dirty: boolean) {
  if (!userId) return;
  try {
    localStorage.setItem(cacheKey(userId), JSON.stringify({ dirty, rows }));
  } catch {
    // Perangkat penuh. Daftar di layar tetap dipakai.
  }
}

function cleanCell(value: unknown) {
  if (value == null) return "";
  if (typeof value === "number" && Number.isFinite(value)) return value.toFixed(0);
  const text = String(value).trim().replace(/^\uFEFF/, "").replace(/^["']|["']$/g, "");
  if (/^\d+(\.\d+)?e\+\d+$/i.test(text)) {
    const num = Number(text);
    if (Number.isFinite(num)) return num.toFixed(0);
  }
  return text.replace(/\.0+$/, "");
}

function normalizeId(value: string) {
  const compact = value.replace(/\s+/g, "");
  return /\d/.test(compact) && compact.replace(/[\d.]/g, "").length <= 2 ? compact : value.trim();
}

function isCustomerId(value: string) {
  const text = normalizeId(value);
  if (text.length < 5 || text.length > 32) return false;
  if (/^(id|nama|produk|product|nomor|pelanggan|no)$/i.test(text)) return false;
  return /\d/.test(text);
}

function canonicalCategory(product?: string): string {
  const raw = (product || "").trim();
  if (!raw) return "CUSTID";
  const tab = collectiveTab(raw, raw);
  if (tab) return tab;
  const key = raw.toUpperCase().replace(/\s+/g, " ").replace(/PASCABAYAR/g, "POSTPAID");
  if ((KOLEKTIF_CATEGORIES as readonly string[]).includes(key)) return key;
  for (const [category, names] of Object.entries(PRODUCTS)) {
    const canon = category.toUpperCase().replace(/\s+/g, " ");
    if (!(KOLEKTIF_CATEGORIES as readonly string[]).includes(canon)) continue;
    if (key === canon || names.some((name) => name.toUpperCase() === key)) return canon;
  }
  const prefixed = KOLEKTIF_CATEGORIES.find((item) => key === item || key.startsWith(`${item} `) || key.startsWith(`${item}-`));
  if (prefixed) return prefixed;
  const token = key.split(" ")[0];
  if (token !== key) {
    const fromToken = canonicalCategory(token);
    if ((KOLEKTIF_CATEGORIES as readonly string[]).includes(fromToken)) return fromToken;
  }
  return key;
}

function sameCategory(product: string | undefined, category: string) {
  return canonicalCategory(product) === canonicalCategory(category);
}

function memberKey(member: { number: string; product?: string }) {
  return `${canonicalCategory(member.product)}:${member.number}`;
}

function storedGroupId(id: string) {
  const cut = id.indexOf(":");
  if (cut <= 0) return id;
  const base = id.slice(0, cut);
  return /^[0-9a-f-]{36}$/i.test(base) ? base : id;
}

function expandGroup(row: Group): Group[] {
  const buckets = new Map<string, { members: Member[]; bills: GroupBill[] }>();
  const put = (category: string) => {
    const key = canonicalCategory(category);
    const found = buckets.get(key);
    if (found) return found;
    const created = { members: [] as Member[], bills: [] as GroupBill[] };
    buckets.set(key, created);
    return created;
  };
  const explicit = row.category.trim();
  if (explicit) put(explicit);
  row.members.forEach((member) => {
    put((member.product || "").trim() || explicit || "CUSTID").members.push(member);
  });
  row.bills.forEach((bill) => {
    const category = (bill.product || "").trim();
    if (category) put(category).bills.push(bill);
  });
  const looseBills = row.bills.filter((bill) => !(bill.product || "").trim());
  if (looseBills.length > 0 && (explicit || buckets.size === 1)) {
    const bucket = put(explicit || [...buckets.keys()][0]);
    looseBills.forEach((bill) => {
      if (!bucket.bills.some((item) => item.number === bill.number)) bucket.bills.push(bill);
    });
  }
  if (buckets.size === 0) return [{ ...row, category: canonicalCategory(explicit || "CUSTID") }];
  return [...buckets.entries()].map(([category, bucket], index) => ({
    ...row,
    id: index === 0 ? row.id : `${row.id}:${category}`,
    category,
    members: bucket.members,
    bills: bucket.bills,
    history: index === 0 ? row.history : [],
  }));
}

function adoptGroups(rows: Array<Partial<Group> & { members?: Member[]; bills?: GroupBill[] }>) {
  return rows.flatMap((row) => expandGroup(normalizeGroup(row)));
}

function sameCollectorCategory(group: Group, category: string) {
  return sameCategory(group.category, category);
}

function findBill(bills: GroupBill[], member: Member, peers: Member[]) {
  const exact = bills.find((bill) => bill.number === member.number && sameCategory(bill.product, member.product || "") && Boolean((bill.product || "").trim() || (member.product || "").trim()));
  if (exact) return exact;
  const siblings = peers.filter((item) => item.number === member.number);
  if (siblings.length !== 1) return undefined;
  return bills.find((bill) => bill.number === member.number && !(bill.product || "").trim());
}

const CHECK_TTL_MS = 2 * 60 * 1000;
const PAID_TTL_MS = 10 * 60 * 1000;

function releaseLoading(bill: GroupBill): GroupBill {
  if (bill.period !== "Memuat") return bill;
  if (bill.status === "LUNAS") return { ...bill, period: "Lunas" };
  if ((bill.total || 0) >= 1000 || (bill.tagihan || 0) >= 1000) return { ...bill, period: "Tagihan" };
  return { ...bill, period: "Belum dicek", status: "LAINNYA", note: bill.note || "" };
}

function quoteSettled(bill: GroupBill | undefined) {
  if (!bill) return false;
  if (bill.status === "LUNAS" || bill.status === "LAINNYA") return true;
  return (bill.total || 0) >= 1000 || (bill.tagihan || 0) >= 1000;
}

function reopenEmptyBills(rows: Group[]) {
  return rows.map((group) => ({
    ...group,
    bills: group.bills.map((bill) => bill.period === "Memuat"
      ? { ...bill, period: "Belum dicek", status: "LAINNYA" as const }
      : bill),
  }));
}

function buildBills(group: Group): GroupBill[] {
  return group.members.map((member) => {
    const existing = findBill(group.bills, member, group.members);
    const name = storedName(existing?.name || member.name || "");
    if (existing && (existing.period === "Memuat" || quoteSettled(existing))) {
      return { ...existing, name, product: member.product || existing.product };
    }
    return { number: member.number, name, product: member.product || "", period: "Belum dicek", total: 0, status: "LAINNYA" as const, note: "" };
  });
}

function withBills(group: Group) {
  return { ...group, bills: buildBills(group) };
}

function mergeMembers(current: Member[], incoming: Member[]) {
  const merged = current.map((member) => ({ ...member }));
  incoming.forEach((member) => {
    const index = merged.findIndex((item) => item.number === member.number && sameCategory(item.product, member.product || ""));
    if (index >= 0) {
      merged[index] = { ...merged[index], name: member.name || merged[index].name, product: member.product || merged[index].product };
      return;
    }
    const blank = canonicalCategory(member.product) !== "CUSTID"
      ? merged.findIndex((item) => item.number === member.number && !(item.product || "").trim())
      : -1;
    if (blank >= 0) {
      merged[blank] = { ...merged[blank], name: member.name || merged[blank].name, product: member.product };
      return;
    }
    merged.push(member);
  });
  return merged;
}

function splitLoose(line: string) {
  const clean = line.replace(/^\uFEFF/, "").trim();
  if (!clean) return [];
  const delimiter = clean.includes(";") ? ";" : clean.includes("\t") ? "\t" : clean.includes("|") ? "|" : clean.includes(",") ? "," : "";
  if (!delimiter) {
    const match = clean.match(/^(\S+)\s+(.+)$/);
    return match ? [match[1], match[2].trim()] : [clean];
  }
  return clean.split(delimiter).map((part) => part.trim().replace(/^["']|["']$/g, ""));
}

function rowsFromText(text: string) {
  return text.replace(/^\uFEFF/, "").split(/\r?\n/).map((line) => splitLoose(line)).filter((row) => row.some((cell) => cell.trim()));
}

function headerColumn(header: string[], patterns: RegExp[]) {
  for (const pattern of patterns) {
    const index = header.findIndex((cell) => pattern.test(cell.trim().toLowerCase()));
    if (index >= 0) return index;
  }
  return -1;
}

function membersFromTable(rows: string[][], fallbackProduct: string): Member[] {
  const table = rows.map((row) => row.map((cell) => cleanCell(cell)));
  let headerAt = -1;
  for (let index = 0; index < Math.min(table.length, 8); index += 1) {
    const cells = table[index];
    const hasLabel = cells.some((cell) => /idpel|id pelanggan|^id\b|nomor|^no\b|nama|produk|product/i.test(cell));
    const hasId = cells.some((cell) => isCustomerId(cell));
    if (hasLabel && !hasId) {
      headerAt = index;
      break;
    }
  }
  const header = headerAt >= 0 ? table[headerAt] : [];
  const sample = table.find((row, index) => index !== headerAt && row.some((cell) => isCustomerId(cell))) ?? [];
  const guessedId = Math.max(0, sample.findIndex((cell) => isCustomerId(cell)));
  const pick = (found: number, fallback: number) => found >= 0 ? found : fallback;
  const idCol = pick(headerAt >= 0 ? headerColumn(header, [/idpel/i, /id pelanggan/i, /^id\b/i, /nomor/i, /\bid\b/i, /^no\b/i]) : guessedId, guessedId);
  const nameCol = pick(headerAt >= 0 ? headerColumn(header, [/nama|name/i]) : guessedId + 1, idCol + 1);
  const productCol = pick(headerAt >= 0 ? headerColumn(header, [/produk|product|biller|kategori/i]) : guessedId + 2, idCol + 2);
  return table.filter((_, index) => index !== headerAt).map((row) => ({
    number: normalizeId(row[idCol] ?? ""),
    name: storedName(row[nameCol] ?? ""),
    product: (row[productCol] ?? "").trim() || fallbackProduct,
  })).filter((row) => isCustomerId(row.number));
}

function sheetRows(book: XLSX.WorkBook) {
  for (const name of book.SheetNames) {
    const rows = XLSX.utils.sheet_to_json<unknown[]>(book.Sheets[name], { header: 1, raw: false, defval: "" });
    const table = rows.map((row) => (Array.isArray(row) ? row : []).map((cell) => cleanCell(cell)));
    if (table.some((row) => row.some(Boolean))) return table;
  }
  return [];
}

export function LoketKolektifPage() {
  const { profile } = useAuth();
  const { tick, requestRefresh, loketCode, beginProcess, endProcess } = useLoketRefresh();
  const [groups, setGroups] = useState<Group[]>([]);
  const [activeId, setActiveId] = useState("");
  const [sheetOpen, setSheetOpen] = useState(false);
  const [manageOpen, setManageOpen] = useState(false);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [historyMonth, setHistoryMonth] = useState(String(new Date().getMonth() + 1));
  const [historyYear, setHistoryYear] = useState(String(new Date().getFullYear()));
  const [historyApplied, setHistoryApplied] = useState({ month: String(new Date().getMonth() + 1), year: String(new Date().getFullYear()) });
  const [historyQuery, setHistoryQuery] = useState("");
  const [historySales, setHistorySales] = useState<Sale[]>([]);
  const [historyPicked, setHistoryPicked] = useState<string[]>([]);
  const [historyPage, setHistoryPage] = useState(1);
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [filter, setFilter] = useState<"semua" | "BL LNS" | "LUNAS" | "BELUM" | "LAINNYA">("semua");
  const [productFilter, setProductFilter] = useState<string>("semua");
  const [query, setQuery] = useState("");
  const [picked, setPicked] = useState<string[]>([]);
  const [sessionOmit, setSessionOmit] = useState<string[]>([]);
  const [collectorName, setCollectorName] = useState("");
  const [biller, setBiller] = useState("PLN");
  const [plnAdmin, setPlnAdmin] = useState(loadPlnAdmin);
  const [detailProduct, setDetailProduct] = useState("Postpaid");
  const [custNo, setCustNo] = useState("");
  const [notice, setNotice] = useState("");
  const [noticeTone, setNoticeTone] = useState<"error" | "ok">("error");
  const [paying, setPaying] = useState(false);
  const [payLeft, setPayLeft] = useState(0);
  const payUntil = useRef(0);
  const [busyKeys, setBusyKeys] = useState<ReadonlySet<string>>(() => new Set());
  const [pendingKeys, setPendingKeys] = useState<ReadonlySet<string>>(() => new Set());
  const [probe, setProbe] = useState({ id: "", total: 0, done: 0 });
  const [windowStart, setWindowStart] = useState(0);
  const [viewport, setViewport] = useState(640);
  const payingLock = useRef(false);
  useEffect(() => {
    if (!paying) {
      setPayLeft(0);
      return;
    }
    const tickWait = () => setPayLeft(Math.max(0, Math.ceil((payUntil.current - Date.now()) / 1000)));
    tickWait();
    const timer = window.setInterval(tickWait, 500);
    return () => window.clearInterval(timer);
  }, [paying]);
  const inquiryFlight = useRef(new Set<string>());
  const inquiryPauseUntil = useRef(0);
  const workerOn = useRef(false);
  const alive = useRef(true);
  const cacheDirty = useRef(false);
  const probeDirty = useRef(false);
  const cacheTimer = useRef(0);
  const jobRef = useRef<{ groupId: string; keys: string[]; force: boolean; gen: number } | null>(null);
  const runGen = useRef(0);
  const probeRef = useRef(probe);
  probeRef.current = probe;
  const placeholderBills = useRef(new Map<string, GroupBill>());
  const scrollerRef = useRef<HTMLDivElement>(null);
  const windowStartRef = useRef(0);
  const loketName = profile?.full_name || profile?.username || "Loket";
  const userId = profile?.id ?? "";
  const fileRef = useRef<HTMLInputElement>(null);
  const groupsRef = useRef<Group[]>([]);
  const activeIdRef = useRef("");
  const productFilterRef = useRef("semua");
  const billerRef = useRef("PLN");
  const manageOpenRef = useRef(false);
  const revision = useRef(0);
  const custNoRef = useRef<HTMLInputElement>(null);
  const removedIds = useRef<string[]>([]);
  groupsRef.current = groups;
  activeIdRef.current = activeId;
  productFilterRef.current = productFilter;
  billerRef.current = biller;
  manageOpenRef.current = manageOpen;

  const tell = (text: string, tone: "error" | "ok" = "error") => {
    setNoticeTone(tone);
    setNotice(text);
  };

  const groupsFromSession = async () => {
    const { data } = await supabase.auth.getUser();
    const uid = data.user?.id ?? "";
    const raw = data.user?.user_metadata?.collectives as Array<Group & { ownerId?: string }> | undefined;
    if (!uid || !Array.isArray(raw)) return null;
    return adoptGroups(raw.filter((row) => !row?.ownerId || row.ownerId === uid));
  };

  const applyGroups = (rows: Group[]) => {
    const ready = adoptGroups(reopenEmptyBills(rows));
    groupsRef.current = ready;
    setGroups(ready);
    setActiveId((current) => {
      const filter = manageOpenRef.current ? billerRef.current : productFilterRef.current;
      const pool = filter === "semua" ? ready : ready.filter((group) => sameCollectorCategory(group, filter));
      if (current && pool.some((group) => group.id === current)) return current;
      return "";
    });
    setSessionOmit([]);
    setNotice("");
  };

  const load = async () => {
    const revAtStart = revision.current;
    let parsed: Awaited<ReturnType<typeof readApi>> = { ok: false, json: false, body: { error: HOSTING_KOLEKTIF } };
    try {
      const response = await apiFetch("/api/kolektif", { headers: await authHeader() });
      parsed = await readApi(response);
    } catch (error) {
      parsed = { ok: false, json: false, body: { error: operatorMessage(error, HOSTING_KOLEKTIF) } };
    }
    if (revision.current !== revAtStart) return;
    if (workerOn.current || jobRef.current || cacheDirty.current) return;
    const cached = readCollectiveCache(userId);
    if (cached?.dirty) {
      if (groupsRef.current.some((group) => group.bills.some((bill) => bill.period === "Memuat"))) return;
      applyGroups(cached.rows);
      return;
    }
    if (parsed.ok && parsed.json && Array.isArray(parsed.body.rows)) {
      const plain = parsed.body.rows.map((row) => normalizeGroup(row));
      const remote = plain.flatMap((row) => expandGroup(row));
      const migrated = remote.length !== plain.length || remote.some((group, index) => group.id !== plain[index]?.id || canonicalCategory(group.category) !== canonicalCategory(plain[index]?.category || ""));
      if (migrated) {
        commitLocal(remote);
        return;
      }
      applyGroups(remote);
      writeCollectiveCache(userId, remote, false);
      return;
    }
    if (groupsRef.current.length > 0) return;
    if (cached?.rows.length) {
      applyGroups(cached.rows);
      return;
    }
    const own = await groupsFromSession();
    if (revision.current !== revAtStart) return;
    if (own?.length) {
      applyGroups(own);
      writeCollectiveCache(userId, own, false);
      return;
    }
    tell(parsed.body.error || "Daftar kolektif gagal dimuat.");
  };
  useEffect(() => {
    const gen = beginProcess();
    void load().finally(() => endProcess(gen));
  }, [tick, userId]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    const sync = () => setPlnAdmin(loadPlnAdmin());
    window.addEventListener(ADMIN_BANK_EVENT, sync);
    window.addEventListener("storage", sync);
    return () => {
      window.removeEventListener(ADMIN_BANK_EVENT, sync);
      window.removeEventListener("storage", sync);
    };
  }, []);
  useEffect(() => {
    if (productFilter === "semua") return;
    const group = groups.find((item) => item.id === activeId);
    if (activeId && (!group || !sameCollectorCategory(group, productFilter))) {
      setActiveId("");
      setPicked([]);
      setSessionOmit([]);
    }
  }, [activeId, groups, productFilter]);
  const selectedGroup = groups.find((group) => group.id === activeId) ?? null;
  const active = selectedGroup && (productFilter === "semua" || sameCollectorCategory(selectedGroup, productFilter)) ? selectedGroup : null;
  const modalActive = selectedGroup && sameCollectorCategory(selectedGroup, biller) ? selectedGroup : null;
  const activeLabel = active?.collector || active?.name || "";
  const modalLabel = modalActive?.collector || modalActive?.name || "";
  const sidebarGroups = groups.filter((group) => productFilter === "semua" || sameCollectorCategory(group, productFilter));
  const modalGroups = groups.filter((group) => sameCollectorCategory(group, biller));
  const modalMembers = modalActive?.members ?? [];
  const omitted = useMemo(() => new Set(sessionOmit), [sessionOmit]);
  const tableRows = useMemo(() => {
    const members = (active?.members ?? []).filter((member) => productFilter === "semua" || sameCategory(member.product, productFilter));
    return members.filter((member) => !omitted.has(memberKey(member))).map((member) => displayBill(member, active ? findBill(active.bills, member, active.members) : undefined, placeholderBills.current));
  }, [active, omitted, productFilter]);
  const summary = useMemo(() => {
    let due = 0;
    let paid = 0;
    let unavailable = 0;
    let failed = 0;
    let listTotal = 0;
    const visible: GroupBill[] = [];
    const q = query.trim().toLowerCase();
    for (const row of tableRows) {
      const waiting = pendingKeys.has(memberKey(row));
      if (q && !row.number.toLowerCase().includes(q) && !row.name.toLowerCase().includes(q)) continue;
      if (waiting) {
        if (filter === "semua") visible.push(row);
        continue;
      }
      const priced = priceBill(row, plnAdmin);
      const kind = billKind(priced);
      if (kind === "due") due += 1;
      else if (kind === "paid") paid += 1;
      else if (kind === "unavailable") unavailable += 1;
      else if (kind === "failed") failed += 1;
      if (priced.status !== "LUNAS") listTotal += priced.total;
      if (filter === "BL LNS" && kind !== "due") continue;
      if (filter === "LUNAS" && kind !== "paid") continue;
      if (filter === "BELUM" && kind !== "unavailable") continue;
      if (filter === "LAINNYA" && kind !== "failed") continue;
      visible.push(row);
    }
    return {
      counts: { semua: tableRows.length, "BL LNS": due, LUNAS: paid, BELUM: unavailable, LAINNYA: failed },
      visible,
      listTotal,
    };
  }, [tableRows, plnAdmin, filter, query, pendingKeys]);
  const counts = summary.counts;
  const visible = summary.visible;
  const listTotal = summary.listTotal;
  const pickedLookup = useMemo(() => new Set(picked), [picked]);
  const payable = useMemo(() => {
    const source = pickedLookup.size ? tableRows.filter((row) => pickedLookup.has(memberKey(row))) : tableRows;
    return source.map((row) => priceBill(row, plnAdmin)).filter((row) => !pendingKeys.has(memberKey(row)) && row.status !== "LUNAS" && row.total >= 1000);
  }, [tableRows, pickedLookup, plnAdmin, pendingKeys]);
  const windowCount = Math.ceil(viewport / KOLEKTIF_ROW_HEIGHT) + KOLEKTIF_OVERSCAN * 2;
  const rowStart = Math.min(windowStart, Math.max(0, visible.length - 1));
  const visibleSlice = visible.slice(rowStart, rowStart + windowCount);
  const topPad = rowStart * KOLEKTIF_ROW_HEIGHT;
  const bottomPad = Math.max(0, (visible.length - rowStart - visibleSlice.length) * KOLEKTIF_ROW_HEIGHT);
  const nextBatch = payable.slice(0, 10);
  const nextBatchTotal = nextBatch.reduce((sum, row) => sum + row.total, 0);
  const remainder = payable.slice(10);
  const remainderTotal = remainder.reduce((sum, row) => sum + row.total, 0);

  const publish = async (rows: Group[], rev: number) => {
    const keepLocal = async () => {
      if (revision.current !== rev) return;
      writeCollectiveCache(userId, groupsRef.current, true);
    };
    try {
      const listed = await readApi(await apiFetch("/api/kolektif", { headers: await authHeader() }));
      if (revision.current !== rev) return;
      if (!listed.json || !listed.ok || !Array.isArray(listed.body.rows)) {
        await keepLocal();
        return;
      }
      for (const id of removedIds.current) {
        const removed = await readApi(await apiFetch("/api/kolektif", { method: "POST", headers: await authHeader(), body: JSON.stringify({ id, action: "delete" }) }));
        if (revision.current !== rev) return;
        if (!removed.json) {
          await keepLocal();
          return;
        }
        if (!removed.ok && !String(removed.body.error || "").includes("tidak ditemukan")) {
          await keepLocal();
          return;
        }
      }
      let latest = rows;
      let changed = false;
      const packed = new Map<string, Group>();
      for (const group of rows) {
        const id = storedGroupId(group.id);
        const current = packed.get(id);
        if (!current) {
          packed.set(id, { ...group, id, members: [...group.members], bills: [...group.bills] });
          continue;
        }
        current.members = mergeMembers(current.members, group.members);
        const seen = new Set(current.bills.map((bill) => memberKey(bill)));
        current.bills = [...current.bills, ...group.bills.filter((bill) => !seen.has(memberKey(bill)))];
      }
      for (const group of packed.values()) {
        const saved = await readApi(await apiFetch("/api/kolektif", {
          method: "POST",
          headers: await authHeader(),
          body: JSON.stringify({ id: group.id, name: group.name, collector: group.collector, category: group.category, members: group.members }),
        }));
        if (revision.current !== rev) return;
        if (!saved.json || !saved.ok) {
          tell(saved.body.error || "Daftar kolektif gagal disimpan. Saldo dan status pembayaran tidak diubah.");
          await keepLocal();
          return;
        }
        const savedId = String(saved.body.row?.id ?? group.id);
        if (savedId !== group.id) {
          changed = true;
          latest = latest.map((item) => item.id === group.id ? { ...item, id: savedId } : item);
          if (activeIdRef.current === group.id) setActiveId(savedId);
        }
        const current = latest.find((item) => item.id === savedId);
        if (current?.bills.length) {
          await apiFetch("/api/kolektif/bills", { method: "POST", headers: await authHeader(), body: JSON.stringify({ id: savedId, bills: current.bills }) }).catch(() => undefined);
        }
      }
      if (revision.current !== rev) return;
      if (changed) {
        groupsRef.current = latest;
        setGroups(latest);
      }
      removedIds.current = [];
      writeCollectiveCache(userId, latest, false);
    } catch {
      await keepLocal();
    }
  };

  const commitLocal = (rows: Group[], message?: string, nextActive?: string, quiet = false) => {
    revision.current += 1;
    const rev = revision.current;
    const ready = rows.map((row) => withBills(row));
    groupsRef.current = ready;
    setGroups(ready);
    if (nextActive !== undefined) setActiveId(nextActive);
    writeCollectiveCache(userId, ready, true);
    if (message) tell(message, "ok");
    if (!quiet) void publish(ready, rev);
  };

  const storeMembers = (incoming: Member[], seedName: string) => {
    if (incoming.length === 0) {
      tell("Tidak ada pelanggan yang terbaca. Gunakan ID dan nama, satu pelanggan tiap baris.");
      return;
    }
    const current = groupsRef.current;
    const categoryLabel = canonicalCategory(incoming[0]?.product || biller);
    const selected = current.find((group) => group.id === activeIdRef.current) ?? null;
    const sameName = (group: Group, name: string) => (group.collector || group.name).trim().toLowerCase() === name.trim().toLowerCase();
    const target = selected && sameCollectorCategory(selected, categoryLabel)
      ? selected
      : current.find((group) => selected && sameName(group, selected.collector || selected.name) && sameCollectorCategory(group, categoryLabel)) ?? null;
    if (target) {
      const members = mergeMembers(target.members, incoming);
      const next = current.map((group) => group.id === target.id ? { ...group, category: categoryLabel, members } : group);
      setProductFilter(categoryLabel);
      commitLocal(next, `${incoming.length} pelanggan ${categoryLabel} masuk ke daftar.`, target.id);
      return;
    }
    const name = selected ? (selected.collector || selected.name) : (collectorName.trim() || seedName || "Kolektor");
    const row: Group = { id: crypto.randomUUID(), name, collector: name, category: categoryLabel, members: mergeMembers([], incoming), bills: [], history: [] };
    setCollectorName("");
    setProductFilter(categoryLabel);
    commitLocal([row, ...current], `${incoming.length} pelanggan ${categoryLabel} masuk ke ${name}.`, row.id);
  };

  const importFile = async (file: File) => {
    const category = biller;
    const chosen = selectedProduct();
    if (manageOpen) setProductFilter(category);
    const stamp = (rows: Member[]) => rows.map((row) => {
      const fromFile = (row.product || "").trim();
      const resolved = fromFile ? resolveCollectiveProduct(fromFile, fromFile) : null;
      return { ...row, product: resolved?.product || chosen || fromFile || category };
    });
    const lower = file.name.toLowerCase();
    const seed = file.name.replace(/\.[^.]+$/, "") || "Kolektor";
    const fromText = async () => stamp(membersFromTable(rowsFromText(await file.text()), category));
    if (lower.endsWith(".txt") || lower.endsWith(".csv")) {
      const parsed = await fromText();
      if (parsed.length > 0 || lower.endsWith(".txt")) {
        storeMembers(parsed, seed);
        return;
      }
    }
    let members: Member[] = [];
    try {
      const book = XLSX.read(await file.arrayBuffer(), { type: "array" });
      members = stamp(membersFromTable(sheetRows(book), category));
    } catch {
      members = [];
    }
    if (members.length === 0) members = await fromText();
    storeMembers(members, seed);
  };

  const payBatch = async () => {
    if (!active || payable.length === 0 || paying || payingLock.current) return;
    payingLock.current = true;
    setPaying(true);
    payUntil.current = Date.now() + PAY_CONNECT_MS;
    setNotice("");
    try {
    const next = active.bills.map((row) => ({ ...row }));
    const queue = nextBatch.map((row) => ({ ...row }));
    const slips: { id: string; name: string; product: string; period: string; tagihan: number; admin: number; total: number; sn: string; ref: string; at: string; stand?: string; tarif?: string; daya?: string; denda?: number }[] = [];
    const justPaid: GroupBill[] = [];
    let stopped = "";
    let failedCount = 0;
    while (queue.length > 0) {
      const chunk = queue.splice(0, 10);
      let paidCount = 0;
      let paidTotal = 0;
      for (const row of chunk) {
        const ref = collectivePayRef(active.id, row);
        const admin = row.adminFee || 0;
        const denda = row.denda || 0;
        const tagihan = row.tagihan && row.tagihan > 0 ? row.tagihan : Math.max(0, row.total - admin - denda);
        const total = tagihan + denda + admin;
        if (total < 1000) continue;
        let response: Response | null = null;
        let heard = false;
        try {
          payUntil.current = Date.now() + PAY_CONNECT_MS;
          response = await apiFetch("/api/loket-sales", {
            method: "POST",
            headers: await authHeader(),
            body: JSON.stringify({
              channel: "digiflazz",
              clientRef: ref,
              providerRef: row.providerRef || "",
              provider: row.provider || "",
              billerUsed: row.provider || "",
              buyerSkuCode: row.sku,
              category: row.menuCategory || canonicalCategory(row.product),
              product: row.menuProduct || row.product || canonicalCategory(row.product),
              customerNumber: row.number,
              customerName: storedName(row.name),
              amount: total,
              tagihan,
              denda,
              adminFee: admin,
              providerCost: row.providerCost || 0,
              period: row.period,
              stand: row.stand || "",
              tarif: row.tarif || "",
              daya: row.daya || "",
              loketName,
              origin: deskOrigin(),
            }),
          }, PAY_CONNECT_MS);
          heard = true;
        } catch {
          response = null;
        }
        const parsed = response ? await readApi(response) : { ok: false, json: true, body: { error: "" } };
        let sale = (parsed.body as { sale?: Sale }).sale;
        let statusText = String((parsed.body as { statusText?: string }).statusText || (sale?.status && sale.status !== "success" ? sale.status : "") || (response ? "" : "pending"));
        const statusKeys = [...new Set([ref, row.providerRef || ""].filter((key) => key.length >= 6))];
        const deadline = Date.now() + (heard ? PENDING_HOLD_MS : STATUS_PROBE_MS);
        if (heard) payUntil.current = deadline;
        while ((statusText === "pending" || !response) && Date.now() < deadline) {
          await new Promise((resolve) => window.setTimeout(resolve, 2000));
          let advanced = false;
          for (const key of statusKeys) {
            try {
              const checked = await apiFetch("/api/biller/status", {
                method: "POST",
                headers: await authHeader(),
                body: JSON.stringify({ clientRef: key }),
              }, STATUS_PROBE_MS);
              const body = await checked.json().catch(() => ({})) as { statusText?: string; error?: string; sale?: Sale };
              if (body.sale || body.statusText) heard = true;
              if (body.sale && (!body.sale.customerNumber || sameCustomerId(body.sale.customerNumber, row.number))) {
                sale = { ...sale, ...body.sale, sn: body.sale.sn || sale?.sn || "" };
              }
              const reported = String(body.statusText || "");
              if (reported) statusText = reported;
              if (body.error && loketWalletBlocked(body.error) && statusText !== "success") {
                stopped = body.error;
                advanced = true;
                break;
              }
              if (statusText === "success" || statusText === "failed" || statusText === "refunded") {
                advanced = true;
                break;
              }
            } catch {
              /* status berikutnya tetap ditunggu sampai batas waktu */
            }
          }
          if (stopped || advanced) break;
        }
        if (stopped && loketWalletBlocked(stopped)) break;
        const customerOk = !sale?.customerNumber || sameCustomerId(sale.customerNumber, row.number);
        const paidSale = statusText === "success" && sale?.status === "success" && Number(sale.amount) >= 1000 && total >= 1000 && customerOk
          ? sale
          : undefined;
        if (!paidSale) {
          const mismatch = statusText === "success";
          stopped = mismatch
            ? `${shownCustomer(row.name)} tidak ditandai lunas karena jawaban pembayaran bukan milik pelanggan ini.`
            : !heard
              ? `${shownCustomer(row.name)} gagal terhubung ke VPS/biller. Jangan bayar ulang dulu. Cek menu Status. Saldo hanya berubah bila Sukses.`
              : parsed.body.error || (statusText === "pending"
              ? `${shownCustomer(row.name)} menunggu konfirmasi VPS (PENDING). Belum masuk transaksi sukses. Saldo hanya terpotong bila status Sukses.`
              : parsed.body.error || `${shownCustomer(row.name)} gagal dibayar. Saldo tidak berubah.`);
          failedCount += 1;
          if (loketWalletBlocked(stopped)) break;
          continue;
        }
        const numbered = next.filter((item) => item.number === row.number);
        const target = numbered.find((item) => sameCategory(item.product, row.product || ""))
          ?? (numbered.length === 1 && !(numbered[0].product || "").trim() ? numbered[0] : undefined);
        if (!target) {
          stopped = "Pembayaran pelanggan ini berhasil, tetapi barisnya tidak ada di daftar. Struk tidak dicetak agar tidak salah sasaran.";
          break;
        }
        target.status = "LUNAS";
        target.total = Number(paidSale.amount) || total;
        target.adminFee = Number(paidSale.adminFee) || admin;
        target.tagihan = Number(paidSale.tagihan) || tagihan || target.tagihan || 0;
        target.denda = Number(paidSale.denda) || target.denda || denda;
        target.note = "";
        target.period = row.period || paidSale.period || target.period;
        if (!(target.product || "").trim()) target.product = row.product || "";
        justPaid.push(target);
        slips.push({
          id: row.number,
          name: storedName(row.name) || storedName(paidSale.customerName) || shownCustomer(row.name),
          product: row.menuProduct || row.product || paidSale.product || "",
          period: row.period || paidSale.period || "",
          tagihan: Number(paidSale.tagihan) || tagihan,
          admin: Number(paidSale.adminFee) || admin,
          denda: Number(paidSale.denda) || denda,
          total: Number(paidSale.amount) || total,
          sn: paidSale.sn || "",
          ref: paidSale.clientRef || ref,
          stand: paidSale.stand || row.stand || "",
          tarif: paidSale.tarif || row.tarif || "",
          daya: paidSale.daya || row.daya || "",
          at: paidSale.createdAt || new Date().toISOString(),
        });
        paidCount += 1;
        paidTotal += Number(paidSale.amount) || total;
      }
      if (paidCount > 0) {
        const paidRows = justPaid.splice(0, justPaid.length);
        const updated = groupsRef.current.map((group) => {
          if (group.id !== active.id) return group;
          const bills = group.bills.map((bill) => {
            const numbered = paidRows.filter((item) => item.number === bill.number);
            const target = numbered.find((item) => sameCategory(item.product, bill.product || ""))
              ?? (numbered.length === 1 && !(bill.product || "").trim() ? numbered[0] : undefined);
            if (!target) return bill;
            return {
              ...bill,
              status: "LUNAS" as const,
              total: target.total,
              adminFee: target.adminFee,
              tagihan: target.tagihan,
              denda: target.denda,
              note: "",
              product: bill.product || target.product,
              period: target.period || (bill.period === "Memuat" ? "Lunas" : bill.period),
              checkedAt: Date.now(),
            };
          });
          return { ...group, bills };
        });
        revision.current += 1;
        groupsRef.current = updated;
        setGroups(updated);
        writeCollectiveCache(userId, updated, true);
        const job = jobRef.current;
        if (job?.groupId === active.id) {
          const paidKeys = new Set(paidRows.map((bill) => memberKey(bill)));
          job.keys = job.keys.filter((key) => !paidKeys.has(key));
        }
        const savedBills = updated.find((group) => group.id === active.id)?.bills ?? next;
        cacheDirty.current = true;
        const listed = await apiFetch("/api/kolektif/bills", { method: "POST", headers: await authHeader(), body: JSON.stringify({ id: storedGroupId(active.id), bills: savedBills, paid: true, paidCount, paidTotal }) }).catch(() => null);
        if (listed && !listed.ok) {
          const body = await listed.json().catch(() => ({})) as { error?: string };
          stopped = stopped || body.error || "Daftar kolektif gagal diperbarui. Status lunas di layar tetap dan saldo tidak diubah oleh penyimpanan ini.";
          failedCount += 1;
        }
      }
      if (stopped && loketWalletBlocked(stopped)) break;
    }
    if (slips.length > 0) {
      printReceipts(loadPrinterSettings(loketCode), slips, identityLine(loketCode, loketName));
    }
    await apiFetch("/api/biller/sync", { method: "POST", headers: await authHeader(), body: "{}" }, 60_000).catch(() => undefined);
    setConfirmOpen(false);
    setPicked([]);
    requestRefresh();
    await load();
    if (stopped && loketWalletBlocked(stopped)) tell(stopped);
    else if (failedCount > 0) tell(slips.length > 0 ? `${slips.length} pelanggan lunas. ${stopped}` : stopped);
    } catch {
      tell("Koneksi terputus saat memproses. Cek menu Status sebelum mengulang. Saldo hanya berubah bila Sukses.");
    } finally {
      payingLock.current = false;
      setPaying(false);
    }
  };

  const productChoices = collectiveProductChoices(biller);
  const productChoiceKey = productChoices.join("|");
  useEffect(() => {
    setDetailProduct((current) => {
      if (productChoices.includes(current)) return current;
      if (biller === "PDAM" || biller === "TELCO" || biller === "INTERNET & TV") return "";
      return productChoices[0] || "";
    });
  }, [biller, productChoiceKey]); // eslint-disable-line react-hooks/exhaustive-deps
  const selectedProduct = () => {
    if (productChoices.length === 0) return biller;
    if (productChoices.includes(detailProduct)) return detailProduct;
    if (biller === "PDAM" || biller === "TELCO" || biller === "INTERNET & TV") return "";
    return productChoices[0] || biller;
  };

  const applyProduct = () => {
    const product = selectedProduct();
    if (!product) {
      tell(biller === "PDAM" ? "Pilih wilayah PDAM terlebih dahulu." : "Pilih produk terlebih dahulu.");
      return;
    }
    const group = groupsRef.current.find((item) => item.id === activeIdRef.current && sameCollectorCategory(item, biller));
    if (!group) {
      tell(`Pilih kolektor ${biller} terlebih dahulu.`);
      return;
    }
    let changed = 0;
    const members = group.members.map((member) => {
      if (canonicalCategory(member.product || biller) !== canonicalCategory(biller)) return member;
      const bare = (KOLEKTIF_CATEGORIES as readonly string[]).includes((member.product || "").trim().toUpperCase());
      if (!bare && resolveCollectiveProduct(member.product || "", member.product || "")) return member;
      changed += 1;
      return { ...member, product };
    });
    if (changed === 0) {
      tell("Semua pelanggan pada kategori ini sudah punya produk.", "ok");
      return;
    }
    const bills = group.bills.map((bill) => {
      if (bill.status === "LUNAS") return bill;
      const bare = (KOLEKTIF_CATEGORIES as readonly string[]).includes((bill.product || "").trim().toUpperCase());
      if (!bare && resolveCollectiveProduct(bill.product || "", bill.product || "")) return bill;
      return { ...bill, product, period: "Belum dicek", total: 0, status: "LAINNYA" as const, providerRef: "", sku: "", note: "" };
    });
    commitLocal(groupsRef.current.map((item) => item.id === group.id ? { ...item, members, bills } : item), `${changed} pelanggan memakai ${product}. Tekan Cek untuk membaca tagihan.`, group.id);
  };

  const userIdRef = useRef(userId);
  const plnAdminRef = useRef(plnAdmin);
  userIdRef.current = userId;
  plnAdminRef.current = plnAdmin;

  const scheduleCache = () => {
    cacheDirty.current = true;
    window.clearTimeout(cacheTimer.current);
    cacheTimer.current = window.setTimeout(() => {
      cacheTimer.current = 0;
      writeCollectiveCache(userIdRef.current, groupsRef.current, true);
    }, 1500);
  };

  const patchBills = (groupId: string, updates: GroupBill[]) => {
    if (updates.length === 0) return;
    probeDirty.current = true;
    revision.current += 1;
    setGroups((current) => {
      const next = current.map((group) => {
        if (group.id !== groupId) return group;
        const bills = group.bills.slice();
        let members = group.members;
        const nextMembers = group.members.slice();
        let renamed = false;
        for (const hit of updates) {
          const exact = bills.findIndex((bill) => bill.number === hit.number && sameCategory(bill.product, hit.product || "") && Boolean((bill.product || "").trim() || (hit.product || "").trim()));
          let index = exact;
          if (index < 0) {
            const loose = bills.filter((bill) => bill.number === hit.number && !(bill.product || "").trim());
            if (loose.length === 1) index = bills.indexOf(loose[0]);
          }
          if (index >= 0) bills[index] = hit;
          else bills.push(hit);
          const name = storedName(hit.name);
          const memberIndex = nextMembers.findIndex((member) => member.number === hit.number && sameCategory(member.product, hit.product || ""));
          if (name && memberIndex >= 0 && nextMembers[memberIndex].name !== name) {
            nextMembers[memberIndex] = { ...nextMembers[memberIndex], name };
            renamed = true;
          }
        }
        if (renamed) members = nextMembers;
        return { ...group, members, bills };
      });
      groupsRef.current = next;
      return next;
    });
    scheduleCache();
  };

  const acceptAnswer = (previous: GroupBill | undefined, next: GroupBill, startedAt: number, force: boolean) => {
    if (previous?.status === "LUNAS" && settledBill(previous) && next.status !== "LUNAS" && (previous.checkedAt || 0) >= startedAt) return { bill: null as GroupBill | null, retry: false };
    if (next.period === "Memuat") return { bill: null as GroupBill | null, retry: true };
    const soft = next.status !== "LUNAS" && (next.total || 0) < 1000 && transportInquiry(next.note || "");
    if (!force && soft && previous && previous.period !== "Memuat" && previous.period !== "Belum dicek" && ((previous.total || 0) >= 1000 || previous.status === "LUNAS" || (previous.tagihan || 0) >= 1000)) {
      return { bill: { ...previous, note: next.note, checkedAt: Date.now() }, retry: false };
    }
    return { bill: next, retry: false };
  };

  const inquireOne = async (row: GroupBill, groupCategory: string): Promise<GroupBill> => {
    const menu = menuForMember(row.product || "", groupCategory);
    const catalog = menu ? findCatalogItem(menu.category, menu.product) : undefined;
    const category = catalog?.category || menu?.category || canonicalCategory(row.product || groupCategory);
    const product = catalog?.label || menu?.product || row.product || "";
    let bill: GroupBill = {
      number: row.number,
      name: storedName(row.name),
      product: row.product || "",
      period: "-",
      total: 0,
      status: "LAINNYA",
      note: menu ? "Gagal menghubungi biller." : "Produk kolektif belum terpetakan ke DigiFlazz.",
      checkedAt: Date.now(),
    };
    if (!menu) return bill;
    const ask = async () => {
      const chosenAdmin = adminForProduct(category, product, plnAdminRef.current);
      const payload = JSON.stringify({
        mode: "digiflazz",
        category,
        product,
        customerNumber: customerDigits(category, row.number),
        adminFee: chosenAdmin,
        buyerSkuCode: catalog?.sku || "",
        kind: catalog?.kind || "",
      });
      let response = await apiFetch("/api/biller/inquiry", {
        method: "POST",
        headers: await authHeader(),
        body: payload,
      }, 40_000);
      if (response.status === 401) {
        const preview = await response.clone().json().catch(() => null) as { error?: string; sessionExpired?: boolean } | null;
        const expired = preview?.sessionExpired === true && !/tidak terkirim/i.test(String(preview?.error || ""));
        if (expired) {
          const refreshed = await supabase.auth.refreshSession();
          if (refreshed.data.session?.access_token) {
            response = await apiFetch("/api/biller/inquiry", {
              method: "POST",
              headers: await authHeader(),
              body: payload,
            }, 40_000);
          }
        }
      }
      const body = await readInquiryBody(response);
      return { response, body, chosenAdmin };
    };
    try {
      const { response, body, chosenAdmin } = await ask();
      const quote = body.bill && typeof body.bill === "object" ? body.bill as Record<string, unknown> : {};
      const detail = String(body.detail || "").trim();
      const reported = String(body.message || body.error || "");
      const message = detail && !reported.includes(detail) ? `${reported} (${detail})`.trim() : reported;
      const httpStatus = Number(body.httpStatus) || response.status;
      const ok = httpStatus < 300 && !body.error;
      const statusText = String(body.statusText || (ok ? "found" : "failed"));
      const money = quotedBill(quote, chosenAdmin);
      const tagihan = money.tagihan;
      const denda = money.denda;
      const admin = money.admin || (money.total >= 1000 ? chosenAdmin : 0);
      const principal = tagihan >= 1000 ? tagihan : 0;
      const remotePaid = alreadyPaid(message, statusText);
      const limited = /limitasi transaksi|membatasi cek transaksi|coba\s+\d+\s*menit/i.test(message);
      if (limited && inquiryPauseUntil.current < Date.now() + 20_000) inquiryPauseUntil.current = Date.now() + 60_000;
      const transport = transportInquiry(message) || (!ok && principal < 1000 && !message);
      const retry = limited || transport;
      const unavailable = !transport && !remotePaid && (billUnavailable(message) || (principal < 1000 && ok && !hardInquiryFailure(message)));
      const due = !remotePaid && !unavailable && principal >= 1000;
      const dueAdmin = due ? (admin || chosenAdmin) : 0;
      const dueTotal = due ? principal + denda + dueAdmin : 0;
      bill = {
        number: row.number,
        name: preferShownName(storedName(String(quote.customerName || "")), row.name),
        product: row.product || "",
        period: retry ? "Memuat" : String(quote.period || (due ? "Tagihan" : "-")),
        ...keepMeter({ tarif: String(quote.tarif || ""), daya: String(quote.daya || ""), stand: String(quote.stand || "") }, meterReading(quote)),
        total: dueTotal,
        status: due ? "BL LNS" : "LAINNYA",
        note: retry ? message : remotePaid ? "Sudah terbayar di biller. Saldo loket tidak dipotong." : due ? "" : unavailable ? "BELUM TERSEDIA" : inquiryFailure(message),
        sku: String(body.buyerSkuCode || catalog?.sku || ""),
        providerRef: String(body.providerRef || ""),
        provider: String(body.provider || body.billerUsed || ""),
        menuCategory: category,
        menuProduct: product,
        tagihan: due ? principal : 0,
        denda: due ? denda : 0,
        adminFee: dueAdmin,
        providerCost: due ? rupiahValue(quote.providerCost) : 0,
        checkedAt: Date.now(),
      };
    } catch {
      bill = { ...bill, note: "Waktu cek tagihan habis. ID ini belum berubah menjadi Rp0.", checkedAt: Date.now() };
    }
    return bill;
  };

  const pump = async () => {
    if (workerOn.current) return;
    workerOn.current = true;
    try {
      while (alive.current) {
        const now = Date.now();
        if (now < inquiryPauseUntil.current) {
          await new Promise((resolve) => window.setTimeout(resolve, inquiryPauseUntil.current - now));
          continue;
        }
        const job = jobRef.current;
        if (!job || job.keys.length === 0) {
          if (jobRef.current === job) jobRef.current = null;
          break;
        }
        const group = groupsRef.current.find((item) => item.id === job.groupId);
        if (!group) {
          jobRef.current = null;
          break;
        }
        const slice: GroupBill[] = [];
        while (job.keys.length > 0 && slice.length < KOLEKTIF_BATCH_SIZE) {
          const key = job.keys.shift();
          if (!key || inquiryFlight.current.has(`${job.groupId}:${key}`)) continue;
          const member = group.members.find((item) => memberKey(item) === key);
          if (!member) continue;
          const bill = findBill(group.bills, member, group.members);
          if (!job.force && billFresh(bill)) continue;
          slice.push({ number: member.number, name: storedName(member.name), product: member.product || bill?.product || "", period: "Belum dicek", total: 0, status: "LAINNYA", note: "" });
        }
        if (slice.length === 0) {
          if (job.keys.length === 0) {
            if (jobRef.current === job) jobRef.current = null;
            break;
          }
          await new Promise((resolve) => window.setTimeout(resolve, 300));
          continue;
        }
        const groupId = job.groupId;
        const sliceGen = job.gen;
        const sliceForce = job.force;
        const startedAt = Date.now();
        slice.forEach((row) => inquiryFlight.current.add(`${groupId}:${memberKey(row)}`));
        setBusyKeys((current) => {
          const next = new Set(current);
          slice.forEach((row) => next.add(memberKey(row)));
          return next;
        });
        const answers = await Promise.all(slice.map((row) => inquireOne(row, group.category)));
        slice.forEach((row) => inquiryFlight.current.delete(`${groupId}:${memberKey(row)}`));
        if (!alive.current) break;
        if (runGen.current !== sliceGen) continue;
        setBusyKeys((current) => {
          const next = new Set(current);
          slice.forEach((row) => next.delete(memberKey(row)));
          return next;
        });
        const currentGroup = groupsRef.current.find((item) => item.id === groupId);
        const settled: GroupBill[] = [];
        const retry: string[] = [];
        answers.forEach((nextBill, index) => {
          const key = memberKey(slice[index]);
          const member = currentGroup?.members.find((item) => memberKey(item) === key);
          const previous = currentGroup && member ? findBill(currentGroup.bills, member, currentGroup.members) : undefined;
          const accepted = acceptAnswer(previous, nextBill, startedAt, sliceForce);
          if (accepted.retry) retry.push(key);
          if (accepted.bill) settled.push(accepted.bill);
        });
        if (settled.length) patchBills(groupId, settled);
        const liveJob = jobRef.current;
        if (retry.length && liveJob?.groupId === groupId) {
          const seen = new Set(liveJob.keys);
          retry.forEach((key) => {
            if (!seen.has(key)) liveJob.keys.push(key);
          });
        }
        if (probeRef.current.id === groupId && settled.length) {
          const finished = new Set(settled.map((bill) => memberKey(bill)));
          setPendingKeys((current) => {
            const next = new Set(current);
            finished.forEach((key) => next.delete(key));
            return next;
          });
          setProbe((current) => current.id !== groupId ? current : {
            ...current,
            done: Math.min(current.total, current.done + settled.length),
          });
        }
        if (activeIdRef.current === groupId && inquiryPauseUntil.current > Date.now()) {
          tell("DigiFlazz membatasi cek transaksi. Antrean kolektif menunggu sekitar 1 menit, lalu dilanjutkan.", "error");
        }
        if (retry.length && settled.length === 0 && inquiryPauseUntil.current <= Date.now()) {
          await new Promise((resolve) => window.setTimeout(resolve, 1200));
        }
      }
    } finally {
      workerOn.current = false;
      if (alive.current && jobRef.current && jobRef.current.keys.length > 0) {
        void pump();
        return;
      }
      if (!alive.current) return;
      setBusyKeys(new Set());
      if (!jobRef.current) {
        setPendingKeys(new Set());
        setProbe((current) => current.total > 0 && current.done !== current.total ? { ...current, done: current.total } : current);
        if (activeIdRef.current && probeRef.current.id === activeIdRef.current && probeRef.current.done < probeRef.current.total) {
          tell("Pengecekan selesai. Data kolektor siap.", "ok");
        }
      }
      window.clearTimeout(cacheTimer.current);
      cacheTimer.current = 0;
      if (cacheDirty.current || probeDirty.current) writeCollectiveCache(userIdRef.current, groupsRef.current, true);
      if (probeDirty.current) {
        probeDirty.current = false;
        const rev = revision.current;
        void publish(groupsRef.current, rev);
      }
    }
  };

  const enqueueInquiry = (groupId: string, keys: string[], force: boolean, replace = false) => {
    const unique = [...new Set(keys)];
    const current = jobRef.current;
    if (!replace && current && current.groupId === groupId && current.gen === runGen.current) {
      const seen = new Set(current.keys);
      unique.forEach((key) => {
        if (!seen.has(key)) current.keys.push(key);
      });
      if (force) current.force = true;
    } else {
      runGen.current += 1;
      jobRef.current = { groupId, keys: unique, force, gen: runGen.current };
    }
    void pump();
  };

  const openCollector = (id: string) => {
    const same = activeIdRef.current === id;
    const group = groupsRef.current.find((item) => item.id === id);
    setActiveId(id);
    setPicked([]);
    if (!same) {
      setSessionOmit([]);
      setFilter("semua");
    }
    if (!group) {
      setPendingKeys(new Set());
      setProbe({ id, total: 0, done: 0 });
      return;
    }
    const keys = group.members.map((member) => memberKey(member));
    setPendingKeys(new Set(keys));
    setProbe({ id, total: keys.length, done: 0 });
    window.setTimeout(() => enqueueInquiry(id, keys, true, true), 0);
  };

  const queueRecheck = (keys: Set<string> | null, message: string) => {
    if (!active || paying) return;
    const targets: string[] = [];
    for (const member of active.members) {
      const key = memberKey(member);
      if (keys && !keys.has(key)) continue;
      const bill = findBill(active.bills, member, active.members);
      if (bill?.status === "LUNAS" && settledBill(bill)) continue;
      if (bill && billKind(priceBill(bill, plnAdmin)) === "due") continue;
      targets.push(key);
    }
    if (targets.length === 0) {
      tell("Tidak ada tagihan gagal untuk dicek ulang. Tagihan yang sudah terbaca tidak diubah.");
      return;
    }
    const total = active.members.length;
    setPendingKeys(new Set(targets));
    setProbe({ id: active.id, total, done: Math.max(0, total - targets.length) });
    tell(message, "ok");
    enqueueInquiry(active.id, targets, true);
  };

  const recheckBills = () => {
    queueRecheck(null, "Tagihan yang belum dicek atau gagal dibaca ulang. Tagihan yang sudah terbaca tidak diubah.");
  };

  const recheckOne = (key: string) => {
    queueRecheck(new Set([key]), "ID ini dicek ulang. Baris lain tidak diubah.");
  };

  const addCollector = () => {
    const name = collectorName.trim();
    if (!name) return;
    const category = canonicalCategory(biller);
    const existing = groupsRef.current.find((group) => (group.collector || group.name).trim().toLowerCase() === name.toLowerCase() && sameCollectorCategory(group, category));
    setProductFilter(category);
    if (existing) {
      setActiveId(existing.id);
      setCollectorName("");
      tell(`Kolektor ${existing.collector || existing.name} dipilih untuk ${category}.`, "ok");
      requestAnimationFrame(() => custNoRef.current?.focus());
      return;
    }
    const row: Group = { id: crypto.randomUUID(), name, collector: name, category, members: [], bills: [], history: [] };
    setCollectorName("");
    commitLocal([row, ...groupsRef.current], `Kolektor ${name} ditambahkan untuk ${category}.`, row.id);
    requestAnimationFrame(() => custNoRef.current?.focus());
  };

  const addCustomer = () => {
    const number = normalizeId(custNo);
    const group = groupsRef.current.find((item) => item.id === activeIdRef.current && sameCollectorCategory(item, biller));
    if (!group) {
      tell(`Tambah kolektor ${biller} terlebih dahulu, lalu masukkan pelanggan.`);
      return;
    }
    if (!isCustomerId(number)) {
      tell("ID pelanggan minimal 5 karakter.");
      custNoRef.current?.focus();
      return;
    }
    if (group.members.some((member) => member.number === number && sameCategory(member.product, biller))) {
      tell(`ID ${number} sudah ada di daftar ${biller}. Tidak ditambahkan lagi.`);
      custNoRef.current?.focus();
      return;
    }
    const product = selectedProduct();
    if (!product) {
      tell(biller === "PDAM" ? "Pilih wilayah PDAM terlebih dahulu." : "Pilih produk terlebih dahulu.");
      return;
    }
    const members = mergeMembers(group.members, [{ number, name: "", product }]);
    const next = groupsRef.current.map((item) => item.id === group.id ? { ...item, category: canonicalCategory(product), members } : item);
    setCustNo("");
    setProductFilter(canonicalCategory(product));
    commitLocal(next, `${number} masuk ke ${group.collector || group.name} sebagai ${product}.`, group.id);
    requestAnimationFrame(() => custNoRef.current?.focus());
  };

  const removeGroup = (id: string) => {
    removedIds.current = [...removedIds.current, id];
    const removed = groupsRef.current.find((group) => group.id === id);
    const next = groupsRef.current.filter((group) => group.id !== id);
    const nextActive = activeIdRef.current === id ? "" : activeIdRef.current;
    commitLocal(next, removed ? `Kolektor ${removed.collector || removed.name} pada ${removed.category} dihapus.` : "Kolektor dihapus.", nextActive);
  };

  const exportCustomers = () => {
    const source = groupsRef.current.find((group) => group.id === activeIdRef.current && sameCollectorCategory(group, biller)) ?? null;
    const rows = (source?.members ?? []).filter((member) => sameCategory(member.product, biller));
    if (!source || rows.length === 0) {
      tell(source ? `Belum ada data pelanggan ${biller} untuk kolektor ini.` : `Pilih kolektor ${biller} terlebih dahulu.`);
      return;
    }
    const sheet = XLSX.utils.aoa_to_sheet([
      ["ID Pelanggan", "Nama Pelanggan", "Produk"],
      ...rows.map((member) => [member.number, member.name, member.product || canonicalCategory(member.product)]),
    ]);
    const book = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(book, sheet, "Pelanggan");
    const safeName = (source.collector || source.name || "kolektif").replace(/[\\/:*?"<>|]/g, "-");
    XLSX.writeFile(book, `${safeName}-${biller}.xlsx`);
  };

  const removeCustomer = (number: string, product?: string) => {
    const group = groupsRef.current.find((item) => item.id === activeIdRef.current);
    if (!group) return;
    const key = memberKey({ number, product });
    const members = group.members.filter((member) => memberKey(member) !== key);
    const next = groupsRef.current.map((item) => item.id === group.id ? { ...item, members, bills: item.bills.filter((bill) => memberKey(bill) !== key) } : item);
    setPicked((rows) => rows.filter((item) => item !== key));
    setSessionOmit((rows) => rows.filter((item) => item !== key));
    commitLocal(next, "Pelanggan dihapus.", group.id);
  };

  const releaseCustomer = (key: string) => {
    setSessionOmit((rows) => rows.includes(key) ? rows : [...rows, key]);
    setPicked((rows) => rows.filter((item) => item !== key));
    tell("Pelanggan dikeluarkan dari daftar transaksi ini.", "ok");
  };

  useEffect(() => {
    if (!historyOpen) return;
    let stop = false;
    (async () => {
      const response = await apiFetch("/api/loket-sales", { headers: await authHeader() });
      const body = response.ok ? await response.json() : { sales: [] };
      if (!stop) setHistorySales((body.sales ?? []) as Sale[]);
    })();
    return () => { stop = true; };
  }, [historyOpen, tick]);

  const historyRows = useMemo(() => {
    if (!active) return [];
    const members = new Set(active.members.filter((member) => productFilter === "semua" || sameCategory(member.product, productFilter)).map((member) => member.number));
    const needle = historyQuery.trim().toLowerCase();
    return historySales.filter((sale) => {
      if (!isProductionSuccess(sale.status)) return false;
      const inGroup = members.has(sale.customerNumber);
      if (!inGroup) return false;
      if (productFilter !== "semua" && canonicalCategory(sale.product) !== canonicalCategory(productFilter) && canonicalCategory(sale.category) !== canonicalCategory(productFilter)) return false;
      const date = new Date(sale.createdAt);
      if (date.getMonth() + 1 !== Number(historyApplied.month) || date.getFullYear() !== Number(historyApplied.year)) return false;
      if (!needle) return true;
      return sale.customerNumber.toLowerCase().includes(needle) || sale.customerName.toLowerCase().includes(needle);
    });
  }, [active, historySales, historyApplied, historyQuery, productFilter]);
  const historyPageCount = Math.max(1, Math.ceil(historyRows.length / 8));
  const historySlice = historyRows.slice((historyPage - 1) * 8, historyPage * 8);
  const historySelected = historyRows.filter((sale) => historyPicked.includes(sale.id));
  const historySelectedTotal = historySelected.reduce((sum, sale) => sum + Number(sale.amount), 0);
  const historyPageIds = historySlice.map((sale) => sale.id);
  const historyPageChecked = historyPageIds.length > 0 && historyPageIds.every((id) => historyPicked.includes(id));

  const printHistory = () => {
    if (!active || historySelected.length === 0) return;
    const period = new Date(Number(historyApplied.year), Number(historyApplied.month) - 1, 1).toLocaleDateString("id-ID", { month: "long", year: "numeric" });
    printReceipts(loadPrinterSettings(loketCode), historySelected.map((sale) => ({
      id: sale.customerNumber,
      idpel: sale.idpel || "",
      meter: sale.meterNumber || sale.meterSerial || "",
      kwh: sale.kwh || "",
      detail: [sale.detail, sale.rawResponse].filter(Boolean).join("\n"),
      name: sale.customerName,
      product: `${sale.category ? `${sale.category} ` : ""}${sale.product}`.trim(),
      period: sale.period || period,
      ...keepMeter({ tarif: sale.tarif, daya: sale.daya, stand: sale.stand }, meterReading(sale)),
      tagihan: Number(sale.tagihan) || Math.max(0, Number(sale.amount) - Number(sale.adminFee ?? 0) - Number(sale.denda ?? 0)),
      admin: Number(sale.adminFee ?? 0),
      total: Number(sale.amount),
      sn: sale.sn || "",
      ref: sale.clientRef || "",
      at: sale.createdAt,
    })), identityLine(loketCode, loketName));
  };

  const toggleRow = useCallback((key: string, checked: boolean) => {
    setPicked((rows) => checked ? (rows.includes(key) ? rows : [...rows, key]) : rows.filter((item) => item !== key));
  }, []);
  const recheckRef = useRef<(key: string) => void>(() => {});
  const releaseRef = useRef<(key: string) => void>(() => {});
  recheckRef.current = recheckOne;
  releaseRef.current = releaseCustomer;
  const recheckRow = useCallback((key: string) => recheckRef.current(key), []);
  const releaseRow = useCallback((key: string) => releaseRef.current(key), []);
  const onTableScroll = () => {
    const node = scrollerRef.current;
    if (!node) return;
    const next = Math.max(0, Math.floor(node.scrollTop / KOLEKTIF_ROW_HEIGHT) - KOLEKTIF_OVERSCAN);
    if (next === windowStartRef.current) return;
    windowStartRef.current = next;
    setWindowStart(next);
  };
  useEffect(() => {
    const node = scrollerRef.current;
    if (!node) return;
    const measure = () => setViewport(node.clientHeight || 640);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    return () => observer.disconnect();
  }, [activeId]);
  useEffect(() => {
    const node = scrollerRef.current;
    if (node) node.scrollTop = 0;
    windowStartRef.current = 0;
    setWindowStart(0);
  }, [activeId, filter, query, productFilter]);
  useEffect(() => {
    alive.current = true;
    const flush = () => {
      if (!cacheDirty.current && !cacheTimer.current) return;
      window.clearTimeout(cacheTimer.current);
      cacheTimer.current = 0;
      writeCollectiveCache(userIdRef.current, groupsRef.current, true);
    };
    window.addEventListener("pagehide", flush);
    return () => {
      alive.current = false;
      window.removeEventListener("pagehide", flush);
      flush();
    };
  }, []);

  return (
    <div className="flex h-full min-h-0 flex-col overflow-hidden">
    <div className="grid min-h-0 w-full flex-1 grid-cols-1 gap-1 lg:grid-cols-[200px_minmax(0,1fr)]">
      <aside className="flex h-full min-h-0 flex-col overflow-hidden rounded-md border border-slate-300 bg-white">
        <div className="shrink-0 px-2 py-1 text-[11px] font-bold uppercase text-slate-500">Kolektor</div>
        <div className="min-h-0 flex-1 space-y-0.5 overflow-y-auto px-1.5">
          {sidebarGroups.length === 0 && <p className="text-xs text-slate-400">{productFilter === "semua" ? "Belum ada kolektor." : `Belum ada kolektor ${productFilter}.`}</p>}
          {sidebarGroups.map((group) => (
            <button key={group.id} onClick={() => openCollector(group.id)} className={`block w-full rounded-md border px-2 py-1 text-left text-xs leading-4 ${activeId === group.id ? "border-amber-600 bg-amber-500 font-semibold text-white shadow-sm ring-2 ring-amber-300" : "border-transparent text-slate-700 hover:bg-slate-50"}`}>
              {group.collector || group.name}
              <div className={`text-[11px] leading-4 ${activeId === group.id ? "text-amber-100" : "text-slate-400"}`}>{group.members.length} pelanggan{productFilter === "semua" && group.category ? ` ${group.category}` : ""}</div>
            </button>
          ))}
        </div>
        <div className="shrink-0 border-t border-slate-200 p-1.5">
          <button type="button" onClick={() => setManageOpen(true)} className="h-10 w-full rounded-md border border-slate-300 bg-slate-50 px-2 text-xs font-black text-slate-800">Kelola Kolektif</button>
        </div>
      </aside>
      <section className="flex h-full min-h-0 w-full min-w-0 flex-col overflow-hidden rounded-md border border-slate-300 bg-white">
        <div className="shrink-0 border-b border-slate-100 px-2 py-1 text-xs font-semibold leading-4 text-slate-900">
          {activeLabel ? `Kelola Pelanggan - ${activeLabel}${productFilter === "semua" ? "" : ` · ${productFilter}`}` : "Kelola Pelanggan"}
        </div>
        <div className="flex shrink-0 gap-1 overflow-x-auto border-b border-slate-100 px-2 py-1">
          {(["semua", ...KOLEKTIF_CATEGORIES] as const).map((key) => (
            <button key={key} type="button" onClick={() => { setProductFilter(key); if (key !== "semua") setBiller(key); setPicked([]); }} className={`shrink-0 rounded-full px-2 py-0.5 text-[11px] font-semibold leading-4 ${productFilter === key ? "bg-amber-500 text-white" : "bg-slate-100 text-slate-600"}`}>{key === "semua" ? "Semua" : key}</button>
          ))}
        </div>
        <div className="flex shrink-0 flex-wrap gap-1 border-b border-slate-100 px-2 py-1">
          <input ref={fileRef} type="file" accept=".csv,.txt,.xlsx,.xls" className="hidden" onChange={(event) => { const file = event.target.files?.[0]; if (file) importFile(file); event.target.value = ""; }} />
          <button onClick={() => fileRef.current?.click()} className="rounded-md bg-slate-100 px-2 py-1 text-[11px] font-semibold leading-4 text-slate-700">Impor Excel/CSV</button>
          <button onClick={() => setSheetOpen(true)} disabled={!active || tableRows.length === 0} className="rounded-md bg-slate-100 px-2 py-1 text-[11px] font-semibold leading-4 text-slate-700 disabled:opacity-40">Preview List</button>
          <button onClick={() => setHistoryOpen(true)} className="rounded-md bg-slate-100 px-2 py-1 text-[11px] font-semibold leading-4 text-slate-700">Riwayat Pembayaran</button>
          <button type="button" onClick={recheckBills} disabled={!active || paying} className="rounded-md bg-slate-100 px-2 py-1 text-[11px] font-semibold leading-4 text-slate-700 disabled:opacity-40">Cek Ulang</button>
        </div>
        <div className="shrink-0 space-y-1 px-2 py-1">
          <div className="flex min-h-6 items-center justify-between gap-3">
            <div className="flex min-w-0 flex-1 flex-wrap gap-1">
              {([
                ["semua", `Semua (${counts.semua})`],
                ["BL LNS", `BL LUNAS (${counts["BL LNS"]})`],
                ["LUNAS", `LUNAS (${counts.LUNAS})`],
                ["BELUM", `BELUM TERSEDIA (${counts.BELUM})`],
                ["LAINNYA", `Perlu Diperiksa (${counts.LAINNYA})`],
              ] as const).map(([key, label]) => (
                <button key={key} onClick={() => setFilter(key)} className={`rounded-full px-2 py-0.5 text-[11px] font-semibold leading-4 ${filter === key ? "bg-amber-500 text-white" : "bg-slate-100 text-slate-600"}`}>{label}</button>
              ))}
            </div>
            <div className="w-60 shrink-0">
              {probe.id === active?.id && probe.total > 0 && (
                <>
                  <div className="flex items-center justify-between gap-2 text-[10px] font-semibold leading-3 text-slate-700">
                    <span className="truncate">{probe.done} / {probe.total} pelanggan</span>
                    <span className="tabular-nums">{Math.min(100, Math.round((probe.done / probe.total) * 100))}%</span>
                  </div>
                  <div className="mt-0.5 h-1.5 overflow-hidden rounded-full bg-slate-200" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.min(100, Math.round((probe.done / probe.total) * 100))}>
                    <div className="h-full rounded-full bg-amber-500" style={{ width: `${Math.min(100, Math.round((probe.done / probe.total) * 100))}%` }} />
                  </div>
                </>
              )}
            </div>
          </div>
          <div className="grid grid-cols-[auto_12rem_minmax(8rem,10rem)] items-center justify-end gap-2">
            <span className="whitespace-nowrap text-[11px] font-semibold leading-4 text-slate-600">Admin Bank</span>
            <select
              value={String(plnAdmin)}
              onChange={(event) => { const fee = Number(event.target.value); setPlnAdmin(fee); savePlnAdmin(fee); }}
              className="box-border w-full rounded-md border border-slate-300 bg-white text-[13px] font-semibold text-slate-800"
              style={{ width: "12rem", minWidth: "12rem", height: "2.25rem", padding: "0.3rem 1.85rem 0.3rem 0.7rem", lineHeight: "1.25rem" }}
            >
              {ADMIN_FEES.map((fee) => <option key={fee} value={fee}>{formatRupiah(fee)}</option>)}
            </select>
            <input value={query} onChange={(event) => setQuery(event.target.value)} onKeyDown={(event) => { if (event.key === "Enter") event.preventDefault(); }} placeholder="Cari ID atau nama" className="box-border h-8 w-full min-w-0 rounded-md border border-slate-200 px-2 text-xs" />
          </div>
        </div>
        <div className={`h-4 shrink-0 truncate px-2 text-[11px] leading-4 ${noticeTone === "ok" ? "text-emerald-700" : "text-rose-600"}`}>{notice}</div>
        <div ref={scrollerRef} onScroll={onTableScroll} className="min-h-0 flex-1 overflow-auto">
          <table className="w-full min-w-[70rem] table-fixed text-left text-xs leading-4">
            <colgroup>
              <col className="w-8" />
              <col className="w-7" />
              <col className="w-[7.25rem]" />
              <col />
              <col className="w-[7.5rem]" />
              <col className="w-[9.5rem]" />
              <col className="w-[6.5rem]" />
              <col className="w-[5.75rem]" />
              <col className="w-[7.5rem]" />
              <col className="w-[11rem]" />
              <col className="w-28" />
            </colgroup>
            <thead className="sticky top-0 z-10 bg-slate-100 text-slate-500">
              <tr>
                <th className="px-1 py-1"><input type="checkbox" checked={visible.some((row) => !pendingKeys.has(memberKey(row))) && visible.every((row) => pendingKeys.has(memberKey(row)) || pickedLookup.has(memberKey(row)))} onChange={(event) => setPicked(event.target.checked ? visible.filter((row) => !pendingKeys.has(memberKey(row))).map((row) => memberKey(row)) : [])} /></th>
                {["No", "ID Pelanggan", "Nama Pelanggan", "Produk", "Periode", "Tagihan", "Admin Bank", "Total Bayar", "Status", ""].map((head) => <th key={head || "aksi"} className={`whitespace-nowrap px-1 py-1 font-semibold ${head === "Tagihan" || head === "Admin Bank" || head === "Total Bayar" ? "text-right" : ""}`}>{head}</th>)}
              </tr>
            </thead>
            <tbody>
              {visible.length === 0 && active && <tr><td colSpan={11} className="px-2 py-4 text-center text-slate-500">{tableRows.length === 0 ? (productFilter === "semua" ? "Belum ada pelanggan pada kolektor ini." : `Belum ada data pelanggan ${productFilter} untuk kolektor ini.`) : "Tidak ada pelanggan pada filter ini."}</td></tr>}
              {topPad > 0 && <tr aria-hidden="true"><td colSpan={11} style={{ height: topPad, padding: 0, border: 0 }} /></tr>}
              {visibleSlice.map((row, index) => (
                <CollectiveBillRow
                  key={memberKey(row)}
                  row={row}
                  index={rowStart + index}
                  selected={pickedLookup.has(memberKey(row))}
                  paying={paying}
                  busy={busyKeys.has(memberKey(row))}
                  pending={pendingKeys.has(memberKey(row))}
                  plnAdmin={plnAdmin}
                  onToggle={toggleRow}
                  onRecheck={recheckRow}
                  onRelease={releaseRow}
                />
              ))}
              {bottomPad > 0 && <tr aria-hidden="true"><td colSpan={11} style={{ height: bottomPad, padding: 0, border: 0 }} /></tr>}
            </tbody>
          </table>
        </div>
        <div className="flex h-[60px] shrink-0 items-center justify-between gap-3 bg-slate-800 px-4 text-white">
          <div className="min-w-0 truncate text-sm font-black">{tableRows.length} pelanggan · Total tagihan {formatRupiah(listTotal)}</div>
          <button type="button" onClick={() => nextBatch.length && setConfirmOpen(true)} disabled={nextBatch.length === 0 || paying} className="h-10 shrink-0 whitespace-nowrap rounded-md bg-amber-500 px-4 text-sm font-black text-slate-950 disabled:opacity-50">{paying ? (payLeft > 0 ? `Memproses... ${payLeft} dtk` : "Memproses...") : `BAYAR ${formatRupiah(nextBatchTotal)}`}</button>
        </div>
      </section>
    </div>
      {sheetOpen && active && (
        <CollectiveSheetPreview group={{ ...active, bills: tableRows.map((row) => priceBill(row, plnAdmin)) }} code={loketCode} loketName={loketName} onClose={() => setSheetOpen(false)} />
      )}
      {historyOpen && (
        <div className="fixed inset-0 z-40 flex items-center justify-center bg-slate-900/50 p-4" onClick={() => setHistoryOpen(false)}>
          <div className="flex h-[min(720px,85vh)] w-full max-w-4xl flex-col overflow-hidden rounded-2xl bg-white shadow-xl" onClick={(event) => event.stopPropagation()}>
            <div className="shrink-0 border-b border-slate-100 px-4 py-3">
              <h2 className="font-semibold text-slate-900">Riwayat Pembayaran {active ? `· ${active.collector || active.name}` : ""}</h2>
              <div className="mt-3 grid grid-cols-[1fr_8rem_auto_1.4fr] items-end gap-2">
                <Select value={historyMonth} onChange={(event) => setHistoryMonth(event.target.value)}>
                  {Array.from({ length: 12 }, (_, index) => <option key={index + 1} value={index + 1}>{new Date(2026, index, 1).toLocaleDateString("id-ID", { month: "long" })}</option>)}
                </Select>
                <Select value={historyYear} onChange={(event) => setHistoryYear(event.target.value)}>
                  {[new Date().getFullYear() - 1, new Date().getFullYear(), new Date().getFullYear() + 1].map((item) => <option key={item}>{item}</option>)}
                </Select>
                <button type="button" onClick={() => { setHistoryApplied({ month: historyMonth, year: historyYear }); setHistoryPage(1); setHistoryPicked([]); }} className="h-10 rounded-lg bg-amber-500 px-4 text-sm font-bold text-white">Tampilkan</button>
                <Input value={historyQuery} onChange={(event) => { setHistoryQuery(event.target.value); setHistoryPage(1); }} placeholder="Cari ID atau nama pelanggan" />
              </div>
            </div>
            <div className="min-h-[320px] flex-1 overflow-auto">
              <table className="w-full table-fixed text-left text-xs">
                <colgroup>
                  <col className="w-8" />
                  <col className="w-10" />
                  <col className="w-32" />
                  <col />
                  <col className="w-28" />
                  <col className="w-36" />
                  <col className="w-28" />
                </colgroup>
                <thead className="sticky top-0 z-10 bg-slate-100 text-slate-500">
                  <tr>
                    <th className="px-2 py-2"><input type="checkbox" checked={historyPageChecked} onChange={(event) => setHistoryPicked((rows) => event.target.checked ? [...new Set([...rows, ...historyPageIds])] : rows.filter((id) => !historyPageIds.includes(id)))} /></th>
                    {["No", "ID Pelanggan", "Nama Pelanggan", "Produk", "Tanggal", "Nominal"].map((head) => <th key={head} className="px-2 py-2 font-semibold">{head}</th>)}
                  </tr>
                </thead>
                <tbody>
                  {historySlice.length === 0 && <tr><td colSpan={7} className="px-3 py-8 text-center text-slate-400">Belum ada pembayaran pada periode ini.</td></tr>}
                  {historySlice.map((sale, index) => (
                    <tr key={sale.id} className="border-t border-slate-100 text-slate-700">
                      <td className="px-3 py-2"><input type="checkbox" checked={historyPicked.includes(sale.id)} onChange={(event) => setHistoryPicked((rows) => event.target.checked ? [...rows, sale.id] : rows.filter((id) => id !== sale.id))} /></td>
                      <td className="px-3 py-2">{(historyPage - 1) * 8 + index + 1}</td>
                      <td className="px-3 py-2 font-mono">{sale.customerNumber}</td>
                      <td className="break-words px-2 py-2">{sale.customerName}</td>
                      <td className="px-3 py-2">{sale.product}</td>
                      <td className="px-3 py-2">{formatWaktu(sale.createdAt)}</td>
                      <td className="px-3 py-2 font-semibold">{formatRupiah(sale.amount)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <div className="flex shrink-0 items-center justify-between border-t border-slate-100 px-4 py-2 text-xs text-slate-500">
              <span>Halaman {Math.min(historyPage, historyPageCount)} dari {historyPageCount}</span>
              <div className="flex gap-1">
                {Array.from({ length: historyPageCount }, (_, index) => (
                  <button key={index + 1} onClick={() => setHistoryPage(index + 1)} className={`h-7 min-w-7 rounded-md px-2 font-semibold ${historyPage === index + 1 ? "bg-amber-500 text-white" : "bg-slate-100 text-slate-600"}`}>{index + 1}</button>
                ))}
              </div>
            </div>
            <div className="sticky bottom-0 flex shrink-0 items-center justify-between gap-2 bg-slate-800 px-4 py-3 text-white">
              <div className="text-sm text-slate-200">{historySelected.length} transaksi dipilih · Total {formatRupiah(historySelectedTotal)}</div>
              <div className="flex gap-2">
                <button type="button" onClick={() => setHistoryOpen(false)} className="rounded-lg border border-white/30 px-4 py-2 text-sm font-semibold">Tutup</button>
                <button type="button" onClick={printHistory} disabled={historySelected.length === 0} className="rounded-lg bg-amber-500 px-4 py-2 text-sm font-bold text-slate-900 disabled:opacity-40">Cetak Ulang ({historySelected.length})</button>
              </div>
            </div>
          </div>
        </div>
      )}
      {confirmOpen && (
        <div className="fixed inset-0 z-40 flex items-center justify-center bg-slate-900/50 p-4" onKeyDown={(event) => { if (event.key === "Escape" && !paying) setConfirmOpen(false); if (event.key === "Enter" && !paying) { event.preventDefault(); void payBatch(); } }}>
          <div className="w-full max-w-md rounded-2xl bg-white p-5 shadow-xl" tabIndex={-1} ref={(node) => node?.focus()}>
            <h2 className="font-semibold text-slate-900">Pembayaran batch</h2>
            <p className="mt-2 text-sm text-slate-600">Batch ini {nextBatch.length} lembar senilai {formatRupiah(nextBatchTotal)}. Setiap batch paling banyak 10 lembar.</p>
            {remainder.length > 0 && <p className="mt-2 text-sm text-slate-600">Sisa {remainder.length} lembar senilai {formatRupiah(remainderTotal)} dibayar pada batch berikutnya sampai seluruh tagihan selesai.</p>}
            <div className="mt-4 flex justify-end gap-2">
              <Button variant="outline" onClick={() => !paying && setConfirmOpen(false)}>Batal</Button>
              <button type="button" onClick={payBatch} disabled={paying} className="rounded-lg bg-amber-500 px-4 py-2 text-sm font-bold text-white disabled:opacity-40">{paying ? (payLeft > 0 ? `Memproses... ${payLeft} dtk` : "Memproses...") : "Lanjutkan"}</button>
            </div>
          </div>
        </div>
      )}
      {manageOpen && (
        <div className="fixed inset-0 z-40 flex items-center justify-center bg-slate-900/50 p-4" onClick={() => setManageOpen(false)}>
          <div className="grid max-h-[85vh] w-full max-w-4xl gap-4 overflow-auto rounded-2xl bg-white p-4 shadow-xl md:grid-cols-2" onClick={(event) => event.stopPropagation()}>
            <div>
              <h2 className="font-semibold text-slate-900">Kolektor</h2>
              <div className="mt-3 flex gap-2">
                <Input value={collectorName} onChange={(event) => setCollectorName(event.target.value)} onKeyDown={(event) => { if (event.key === "Enter") { event.preventDefault(); addCollector(); } }} placeholder="Nama kolektor, lalu Enter" />
                <button type="button" onClick={addCollector} className="rounded-lg bg-amber-500 px-3 text-sm font-semibold text-white">Tambah</button>
              </div>
              <div className="mt-3 space-y-1">
                {modalGroups.length === 0 && <p className="px-2 py-3 text-sm text-slate-400">Belum ada kolektor {biller}.</p>}
                {modalGroups.map((group) => {
                  const selected = activeId === group.id;
                  return (
                    <div key={group.id} className={`flex items-center justify-between rounded-lg border px-2 py-2 text-sm ${selected ? "border-amber-600 bg-amber-500 text-white shadow-sm ring-2 ring-amber-300" : "border-transparent text-slate-700 hover:bg-slate-50"}`}>
                      <button type="button" onClick={() => openCollector(group.id)} className="min-w-0 flex-1 truncate text-left font-semibold">{group.collector || group.name}</button>
                      <button type="button" onClick={() => removeGroup(group.id)} className={`shrink-0 text-xs font-semibold ${selected ? "text-white" : "text-rose-600"}`}>Hapus</button>
                    </div>
                  );
                })}
              </div>
            </div>
            <div className="flex min-h-0 flex-col">
              <h2 className="font-semibold text-slate-900">{modalLabel ? `Kelola Pelanggan - ${modalLabel} · ${biller}` : `Kelola Pelanggan · ${biller}`}</h2>
              <div className="mt-3 grid gap-2">
                <Select value={biller} onChange={(event) => { const next = event.target.value; setBiller(next); setProductFilter(next); setPicked([]); }}>
                  {KOLEKTIF_CATEGORIES.map((item) => <option key={item}>{item}</option>)}
                </Select>
                {productChoices.length > 0 && (
                  <Select value={detailProduct} onChange={(event) => setDetailProduct(event.target.value)}>
                    {(biller === "PDAM" || biller === "TELCO" || biller === "INTERNET & TV") && <option value="">Pilih produk</option>}
                    {productChoices.map((item) => <option key={item} value={item}>{item}</option>)}
                  </Select>
                )}
                <Input ref={custNoRef} value={custNo} onChange={(event) => setCustNo(event.target.value)} onKeyDown={(event) => { if (event.key === "Enter") { event.preventDefault(); addCustomer(); } }} placeholder="Nomor pelanggan, lalu Enter" />
                <div className="flex flex-wrap gap-2">
                  <button type="button" onClick={addCustomer} className="rounded-lg bg-amber-500 px-3 py-2 text-xs font-semibold text-white">Tambah</button>
                  <button type="button" onClick={applyProduct} className="rounded-lg border border-slate-200 px-3 py-2 text-xs font-semibold">Terapkan Produk</button>
                  <button type="button" onClick={() => fileRef.current?.click()} className="rounded-lg border border-slate-200 px-3 py-2 text-xs font-semibold">Import Excel/CSV/Notepad</button>
                  <button type="button" onClick={exportCustomers} className="rounded-lg border border-slate-200 px-3 py-2 text-xs font-semibold">Ekspor Excel</button>
                </div>
              </div>
              <div className="mt-3 max-h-80 min-h-48 overflow-auto text-sm">
                {!modalActive && modalGroups.length === 0 && <p className="py-6 text-center text-sm text-slate-400">Belum ada kolektor {biller}.</p>}
                {modalActive && modalMembers.length === 0 && <p className="py-6 text-center text-sm text-slate-400">Belum ada data pelanggan {biller} untuk kolektor ini.</p>}
                {modalMembers.map((member) => (
                  <div key={memberKey(member)} className="flex items-center justify-between border-b border-slate-100 py-1.5">
                    <span>{canonicalCategory(member.product)} · {member.number} · {member.name}</span>
                    <button type="button" onClick={() => removeCustomer(member.number, member.product)} className="text-xs text-rose-600">Hapus</button>
                  </div>
                ))}
              </div>
            </div>
            <div className="md:col-span-2 text-right"><Button variant="outline" onClick={() => setManageOpen(false)}>Tutup</Button></div>
          </div>
        </div>
      )}
    </div>
  );
}

export function LoketTransferPage() {
  const [bank, setBank] = useState(BANKS[0]);
  const [account, setAccount] = useState("");
  const [holder, setHolder] = useState("");
  const [amount, setAmount] = useState("");
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");

  const send = () => {
    setError("Transfer antar rekening dan pemindahan saldo antar Loket, Sub Mitra, atau Mitra tidak diizinkan. Saldo tidak berubah.");
    setMessage("");
  };

  return (
    <section className="space-y-2 rounded-md border border-slate-300 bg-white p-3">
      <h1 className="text-lg font-black">Transfer Uang</h1>
      <div className="flex flex-wrap gap-2">
        {BANKS.map((item) => (
          <button key={item} onClick={() => setBank(item)} className={`rounded-full px-3 py-1.5 text-sm font-semibold ${bank === item ? "bg-sky-700 text-white" : "bg-slate-100"}`}>{item}</button>
        ))}
      </div>
      <div className="max-w-xl space-y-3">
        <Field label="Nomor rekening tujuan"><Input className="h-9 text-base font-black" value={account} onChange={(event) => setAccount(event.target.value)} /></Field>
        <Field label="Nama pemilik"><Input className="h-9 font-black" value={holder} onChange={(event) => setHolder(event.target.value)} /></Field>
        <Field label="Nominal"><Input className="h-9 text-base font-black" inputMode="numeric" value={amount} onChange={(event) => setAmount(event.target.value.replace(/\D/g, ""))} /></Field>
      </div>
      <Button onClick={send} disabled={account.trim().length < 6 || Number(amount) < 10000}>Kirim Transfer</Button>
      {error && <p className="text-sm text-rose-600">{error}</p>}
      {message && <p className="text-sm text-emerald-700">{message}</p>}
    </section>
  );
}

function statusLabel(status: string) {
  const key = status.toLowerCase();
  if (key === "success") return "Sukses";
  if (key === "pending") return "Pending · belum sukses";
  if (key === "simulated" || key === "simulasi") return "Simulasi";
  if (key === "refunded" || key === "refund") return "Refund";
  if (key === "gagal" || key === "failed" || key === "cancelled") return "Gagal";
  return status;
}

function isPrepaidSale(sale: Sale) {
  return /prepaid|token|pulsa|voucher|e-money|e-wallet|gopay|dana|ovo|shopee|linkaja/i.test(`${sale.category} ${sale.product}`);
}

function receiptOf(sale: Sale) {
  const admin = Number(sale.adminFee ?? 0);
  const denda = Number(sale.denda ?? 0);
  const collfee = Number(sale.collfee ?? 0);
  const tagihan = Number(sale.tagihan) || Math.max(0, Number(sale.amount) - admin - denda - collfee);
  const meter = keepMeter({ tarif: sale.tarif, daya: sale.daya, stand: sale.stand }, meterReading(sale));
  return {
    id: sale.customerNumber,
    idpel: sale.idpel || "",
    meter: sale.meterNumber || sale.meterSerial || "",
    kwh: sale.kwh || "",
    detail: [sale.detail, sale.rawResponse].filter(Boolean).join("\n"),
    name: sale.customerName || "Pelanggan",
    product: `${sale.category ? `${sale.category} ` : ""}${sale.product}`.trim(),
    period: sale.period || formatWaktu(sale.createdAt),
    tarif: meter.tarif,
    daya: meter.daya,
    stand: meter.stand,
    tagihan,
    admin,
    denda,
    total: Number(sale.amount),
    sn: sale.sn || "",
    ref: sale.clientRef || sale.id,
    at: sale.createdAt,
  };
}

const STATUS_PAGE_SIZE = 20;

function canReprint(status?: string | null) {
  return isProductionSuccess(status) || /^sukses$/i.test(String(status || ""));
}

function actorLine(sale: { operatorName?: string; origin?: string }) {
  return [sale.operatorName, sale.origin].filter(Boolean).join(" · ");
}

function deskOrigin() {
  if (document.documentElement.classList.contains("handset")) return "HP";
  if (window.loketDesktop) return "Desktop";
  return "Web";
}

export function LoketStatusPage() {
  const { profile } = useAuth();
  const { tick, requestRefresh, loketCode, beginProcess, endProcess } = useLoketRefresh();
  const [tab, setTab] = useState<"list" | "manual">("list");
  const [sales, setSales] = useState<Sale[]>(() => peekLoketSales<Sale>() ?? []);
  const [query, setQuery] = useState("");
  const [appliedQuery, setAppliedQuery] = useState("");
  const [status, setStatus] = useState("success");
  const [appliedStatus, setAppliedStatus] = useState("success");
  const [kind, setKind] = useState("semua");
  const [appliedKind, setAppliedKind] = useState("semua");
  const [manualId, setManualId] = useState("");
  const [manualDate, setManualDate] = useState("");
  const [manualProduct, setManualProduct] = useState("");
  const [manualApplied, setManualApplied] = useState({ id: "", date: "", product: "" });
  const [cleanupNote, setCleanupNote] = useState("");
  const [page, setPage] = useState(1);
  const [picked, setPicked] = useState<string[]>([]);
  const [loadError, setLoadError] = useState("");
  const [openId, setOpenId] = useState("");
  const [shareNote, setShareNote] = useState<{ id: string; text: string; ok: boolean } | null>(null);
  const [statusBusyId, setStatusBusyId] = useState("");
  const [statusNote, setStatusNote] = useState<{ id: string; text: string } | null>(null);
  const reconciled = useRef(false);
  const errorMuted = useRef(false);

  const load = async () => {
    try {
      const response = await fetch(apiUrl("/api/loket-sales"), { headers: await authHeader() });
      const body = response.ok ? await response.json() : { sales: [] };
      const rows = (body.sales ?? []) as Sale[];
      setSales(rows);
      rememberLoketSales(rows);
      if (!errorMuted.current) setLoadError("");
    } catch (error) {
      if (!errorMuted.current) setLoadError(operatorMessage(error));
    }
  };

  const cleanupTrials = async () => {
    setCleanupNote("");
    try {
      const response = await fetch(apiUrl("/api/loket-sales/cleanup"), { method: "POST", headers: await authHeader(), body: "{}" });
      const body = await response.json().catch(() => ({})) as { error?: string; message?: string };
      setCleanupNote(response.ok ? (body.message || "Percobaan lama dibersihkan.") : operatorMessage(body.error, "Pembersihan belum selesai."));
    } catch (error) {
      setCleanupNote(operatorMessage(error, "Pembersihan belum selesai."));
    }
    const gen = beginProcess();
    try {
      await load();
    } finally {
      endProcess(gen);
    }
  };

  useEffect(() => {
    let stop = false;
    const cached = peekLoketSales<Sale>();
    if (cached) setSales(cached);
    const gen = cached && loketSalesFresh() ? 0 : beginProcess();
    const refresh = async () => {
      await load();
      if (!stop && gen) endProcess(gen);
      if (stop || reconciled.current) return;
      reconciled.current = true;
      void fetch(apiUrl("/api/biller/sync"), { method: "POST", headers: await authHeader(), body: "{}" })
        .catch(() => undefined)
        .then(() => { if (!stop) return load(); });
    };
    void refresh();
    const timer = window.setInterval(() => { if (!stop) void load(); }, 20_000);
    return () => {
      stop = true;
      window.clearInterval(timer);
      if (gen) endProcess(gen);
    };
  }, [tick]);

  const rows = useMemo(() => sales.filter((sale) => {
    if (sale.status === "simulated") return false;
    if (tab === "manual") {
      if (!isProductionSuccess(sale.status)) return false;
      const id = manualApplied.id.trim().toLowerCase();
      const product = manualApplied.product.trim().toLowerCase();
      if (!id && !manualApplied.date && !product) return false;
      if (id && !`${sale.customerNumber} ${sale.clientRef || ""} ${sale.id}`.toLowerCase().includes(id)) return false;
      if (manualApplied.date && jakartaDay(sale.createdAt) !== manualApplied.date) return false;
      if (product && !`${sale.category} ${sale.product}`.toLowerCase().includes(product)) return false;
      return true;
    }
    if (appliedKind === "prepaid" && !isPrepaidSale(sale)) return false;
    if (appliedKind === "postpaid" && isPrepaidSale(sale)) return false;
    if (appliedStatus === "success" && !isProductionSuccess(sale.status)) return false;
    if (appliedStatus === "pending" && sale.status !== "pending") return false;
    if (appliedStatus === "gagal" && !/fail|gagal|cancel/i.test(sale.status)) return false;
    if (appliedStatus === "refund" && !/refund/i.test(sale.status)) return false;
    const needle = appliedQuery.trim().toLowerCase();
    if (needle && !`${sale.customerNumber} ${sale.customerName}`.toLowerCase().includes(needle)) return false;
    return true;
  }), [sales, appliedQuery, appliedStatus, appliedKind, tab, manualApplied]);
  const pageCount = Math.max(1, Math.ceil(rows.length / STATUS_PAGE_SIZE));
  const safePage = Math.min(page, pageCount);
  const slice = rows.slice((safePage - 1) * STATUS_PAGE_SIZE, safePage * STATUS_PAGE_SIZE);
  const selected = rows.filter((sale) => picked.includes(sale.id));
  const selectedTotal = selected.reduce((sum, sale) => sum + Number(sale.amount), 0);

  const search = () => {
    if (tab === "manual") {
      setManualApplied({ id: manualId.trim(), date: manualDate, product: manualProduct.trim() });
    } else {
      setAppliedQuery(query);
      setAppliedStatus(status);
      setAppliedKind(kind);
    }
    setPage(1);
    const gen = beginProcess();
    void load().finally(() => endProcess(gen));
  };

  const phoneBill = (sale: Sale) => ({ ...receiptOf(sale), officer: officerMark(profile) });

  const sendReprint = (ready: Sale[]) => {
    if (ready.length === 0) return;
    const settings = loadPrinterSettings(loketCode);
    const bills = ready.map(phoneBill);
    if (document.documentElement.classList.contains("handset")) {
      printReceipts(settings, bills);
      return;
    }
    if (!settings.printer.trim()) return;
    try {
      printReceipts(settings, bills, identityLine(loketCode, profile?.username || loketCode || "Loket"), { quiet: true });
    } catch {
      /* Gagal menyiapkan struk tidak ditampilkan di layar petugas. */
    }
  };

  const reprintOne = (sale: Sale) => {
    if (!canReprint(sale.status)) return;
    sendReprint([sale]);
  };

  const checkPending = async (sale: Sale) => {
    const ref = sale.clientRef || "";
    if (!ref || statusBusyId) return;
    setStatusBusyId(sale.id);
    setStatusNote(null);
    try {
      const response = await fetch(apiUrl("/api/biller/status"), {
        method: "POST",
        headers: await authHeader(),
        body: JSON.stringify({ clientRef: ref }),
        signal: AbortSignal.timeout(20_000),
      });
      const body = await response.json().catch(() => ({})) as { statusText?: string; error?: string; sale?: { status?: string } };
      const statusText = String(body.statusText || body.sale?.status || "pending");
      await load();
      requestRefresh();
      if (statusText === "success") setStatusNote({ id: sale.id, text: "Status sukses. Saldo, OS, dan Trx Hari Ini diperbarui. Transaksi ini keluar dari OS." });
      else if (statusText === "failed" || statusText === "refunded") setStatusNote({ id: sale.id, text: "Status gagal. Transaksi keluar dari OS dan tidak masuk Trx Hari Ini." });
      else setStatusNote({ id: sale.id, text: "Masih PENDING. Belum masuk transaksi sukses. OS tetap menghitungnya sampai sukses atau gagal." });
    } catch (error) {
      setStatusNote({ id: sale.id, text: operatorMessage(error, "Status belum terbaca. Tekan Cek status lagi.") });
    } finally {
      setStatusBusyId("");
    }
  };

  const shareOne = async (sale: Sale) => {
    if (!canReprint(sale.status)) return;
    try {
      const message = await shareReceiptJpg(`struk-${sale.customerNumber || sale.id}`, officialSlipLines(phoneBill(sale)));
      setShareNote({ id: sale.id, text: typeof message === "string" && message ? message : "WhatsApp terbuka. Pilih kontak atau nomor tujuan.", ok: true });
    } catch (error) {
      setShareNote({ id: sale.id, text: operatorMessage(error, "Gambar struk belum terkirim ke WhatsApp."), ok: false });
    }
  };

  const reprint = () => {
    sendReprint(selected.filter((sale) => canReprint(sale.status)));
  };

  return (
    <section className="flex h-full min-h-0 flex-col overflow-hidden rounded-md border border-slate-300 bg-white">
      <div className="flex shrink-0 gap-2 border-b border-slate-200 px-4 handset:hidden">
        <button onClick={() => setTab("list")} className={`px-3 py-3 text-xs font-bold ${tab === "list" ? "border-b-2 border-amber-500 text-amber-600" : "text-slate-400"}`}>List Transaksi</button>
        <button onClick={() => setTab("manual")} className={`px-3 py-3 text-xs font-bold ${tab === "manual" ? "border-b-2 border-amber-500 text-amber-600" : "text-slate-400"}`}>Cetak Ulang Manual</button>
      </div>
      {tab === "list" ? (
        <>
        <div className="hidden space-y-3 px-3 py-3 handset:block">
          <div className="flex items-center gap-2">
            <Input value={query} onChange={(event) => setQuery(event.target.value)} onKeyDown={(event) => { if (event.key === "Enter") search(); }} placeholder="Cari nomor pelanggan" className="h-12 flex-1 rounded-2xl" />
            <button type="button" onClick={search} aria-label="Refresh" className="flex h-12 w-12 shrink-0 items-center justify-center rounded-2xl bg-slate-950 text-lg font-black text-white">↻</button>
          </div>
          <div className="flex gap-2 overflow-x-auto">
            {[["semua", "Semua"], ["success", "Sukses"], ["pending", "Pending"], ["gagal", "Gagal"]].map(([value, label]) => (
              <button key={value} type="button" onClick={() => { setStatus(value); setAppliedStatus(value); setAppliedQuery(query); setPage(1); }} className={`h-9 shrink-0 rounded-full px-4 text-sm font-black ${status === value ? "bg-amber-400 text-slate-950" : "bg-slate-100 text-slate-600"}`}>{label}</button>
            ))}
          </div>
        </div>
        <div className="grid h-[68px] shrink-0 grid-cols-[1.2fr_9rem_9rem_auto] items-end gap-2 overflow-hidden px-2 py-1.5 handset:hidden">
          <Field label="Cari nomor pelanggan"><Input value={query} onChange={(event) => setQuery(event.target.value)} onKeyDown={(event) => { if (event.key === "Enter") search(); }} placeholder="Nomor pelanggan" /></Field>
          <Field label="Jenis">
            <Select value={kind} onChange={(event) => setKind(event.target.value)}>
              <option value="semua">Semua</option>
              <option value="prepaid">Prepaid</option>
              <option value="postpaid">Postpaid</option>
            </Select>
          </Field>
          <Field label="Status">
            <Select value={status} onChange={(event) => setStatus(event.target.value)}>
              <option value="success">Sukses</option>
              <option value="pending">Pending</option>
              <option value="gagal">Gagal</option>
              <option value="refund">Refund</option>
              <option value="semua">Semua</option>
            </Select>
          </Field>
          <div className="flex gap-2">
            <button type="button" onClick={search} className="h-10 rounded-lg bg-amber-500 px-4 text-sm font-bold text-white">Cari / Refresh</button>
            <button type="button" onClick={() => void cleanupTrials()} className="h-10 rounded-lg border border-slate-300 px-3 text-sm font-bold text-slate-700">Bersihkan percobaan</button>
          </div>
        </div>
        </>
      ) : (
        <div className="grid h-[68px] shrink-0 grid-cols-[1fr_10rem_1fr_auto] items-end gap-2 overflow-hidden px-2 py-1.5 handset:h-auto handset:grid-cols-1 handset:overflow-visible handset:p-3">
          <Field label="ID / nomor pelanggan"><Input value={manualId} onChange={(event) => setManualId(event.target.value)} onKeyDown={(event) => { if (event.key === "Enter") search(); }} placeholder="ID pelanggan atau referensi" /></Field>
          <Field label="Tanggal"><Input type="date" value={manualDate} onChange={(event) => setManualDate(event.target.value)} /></Field>
          <Field label="Produk"><Input value={manualProduct} onChange={(event) => setManualProduct(event.target.value)} onKeyDown={(event) => { if (event.key === "Enter") search(); }} placeholder="PLN, PDAM, pulsa" /></Field>
          <button type="button" onClick={search} className="h-10 rounded-lg bg-amber-500 px-4 text-sm font-bold text-white">Cari struk</button>
        </div>
      )}
      {sales.some((sale) => sale.status === "pending") && (
        <div className="flex flex-wrap items-center justify-between gap-2 bg-amber-50 px-3 py-2 text-xs font-semibold text-amber-950">
          <span>{sales.filter((sale) => sale.status === "pending").length} transaksi PENDING belum sukses. Angka OS menghitungnya. Trx Hari Ini hanya transaksi sukses.</span>
          {appliedStatus !== "pending" && <button type="button" className="h-9 rounded-lg bg-slate-950 px-3 text-xs font-black text-white" onClick={() => { setStatus("pending"); setAppliedStatus("pending"); setPage(1); }}>Lihat PENDING</button>}
        </div>
      )}
      {loadError && (
        <div className="flex items-center justify-between gap-2 bg-rose-50 px-3 py-2 text-xs text-rose-700">
          <span>{loadError}</span>
          <span className="flex shrink-0 gap-2">
            <button type="button" className="font-bold underline" onClick={() => { errorMuted.current = true; setLoadError(""); }}>Tutup</button>
            <button type="button" className="font-bold underline" onClick={() => { errorMuted.current = false; void load(); }}>Coba lagi</button>
          </span>
        </div>
      )}
      {cleanupNote && <p className="px-3 text-xs font-semibold text-slate-600">{cleanupNote}</p>}
      <div className="min-h-0 flex-1 overflow-auto">
        <div className="hidden space-y-3 p-3 handset:block">
          {slice.length === 0 && <p className="rounded-2xl bg-slate-50 px-4 py-10 text-center text-sm font-semibold text-slate-500">Belum ada transaksi.</p>}
          {slice.map((sale) => {
            const slip = phoneBill(sale);
            const open = openId === sale.id;
            const tone = sale.status === "success" ? "bg-emerald-100 text-emerald-800" : sale.status === "pending" ? "bg-amber-100 text-amber-800" : "bg-rose-100 text-rose-800";
            return (
              <article key={sale.id} onClick={() => setOpenId(open ? "" : sale.id)} className="cursor-pointer rounded-2xl bg-white p-3 shadow-sm ring-1 ring-slate-200">
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0">
                    <p className="truncate text-sm font-black text-slate-950">{slip.product}</p>
                    <p className="truncate font-mono text-sm text-slate-700">{sale.customerNumber}</p>
                    <p className="truncate text-sm text-slate-500">{sale.customerName || "—"}</p>
                    {actorLine(sale) && <p className="truncate text-xs font-bold text-sky-800">{actorLine(sale)}</p>}
                  </div>
                  <p className="shrink-0 text-sm font-black text-slate-950">{formatRupiah(sale.amount)}</p>
                </div>
                {open && (
                  <pre className="mx-auto mt-3 box-border w-[30mm] max-w-[30mm] overflow-hidden whitespace-pre rounded-md bg-white pb-1 pt-1 font-mono text-black ring-1 ring-slate-200" style={{ fontSize: "5.4px", lineHeight: "7px", paddingLeft: "1px", paddingRight: "1px" }}>{fittedSlipLines(officialSlipLines(slip)).join("\n")}</pre>
                )}
                <div className="mt-3 flex items-center justify-between gap-2">
                  <span className={`rounded-full px-2.5 py-1 text-[11px] font-black ${tone}`}>{statusLabel(sale.status)}</span>
                  <span className="text-xs font-semibold text-slate-400">{formatWaktu(sale.createdAt)}</span>
                </div>
                {sale.status === "pending" && sale.clientRef && (
                  <div className="mt-2" onClick={(event) => event.stopPropagation()}>
                    <button type="button" onClick={() => void checkPending(sale)} disabled={statusBusyId === sale.id} className="h-11 w-full rounded-xl bg-slate-950 text-xs font-black text-white disabled:opacity-50">{statusBusyId === sale.id ? "Mengecek..." : "Cek status"}</button>
                  </div>
                )}
                {canReprint(sale.status) && (
                  <div className="mt-2 grid grid-cols-2 gap-2" onClick={(event) => event.stopPropagation()}>
                    <button type="button" onClick={() => void shareOne(sale)} className="h-11 rounded-xl bg-emerald-600 text-xs font-black text-white">Kirim WA</button>
                    <button type="button" onClick={() => reprintOne(sale)} className="h-11 rounded-xl bg-amber-400 text-xs font-black text-slate-950">Cetak</button>
                  </div>
                )}
                {statusNote?.id === sale.id && <p className="mt-2 text-xs font-semibold text-amber-800">{statusNote.text}</p>}
                {shareNote?.id === sale.id && <p className={`mt-2 text-xs font-semibold ${shareNote.ok ? "text-emerald-700" : "text-rose-600"}`}>{shareNote.text}</p>}
              </article>
            );
          })}
        </div>
        <table className="w-full table-fixed text-left text-xs handset:hidden">
          <thead className="sticky top-0 z-10 bg-slate-100 text-slate-500">
            <tr>{(tab === "manual" ? ["Aksi", "Produk", "ID Pelanggan", "Token/SN", "Ref", "Total", "Petugas", "Tanggal/Jam"] : ["Aksi", "Produk", "ID Pelanggan", "Nama Pelanggan", "Nominal", "Status", "Petugas", "Tanggal/Jam"]).map((head) => <th key={head} className="px-3 py-2 font-semibold">{head}</th>)}</tr>
          </thead>
          <tbody>
            {slice.length === 0 && <tr><td colSpan={8} className="px-3 py-8 text-center text-slate-400">{tab === "manual" ? "Isi ID, tanggal, atau produk, lalu tekan Cari struk." : "Belum ada transaksi pada filter ini."}</td></tr>}
            {slice.map((sale) => {
              const on = picked.includes(sale.id);
              const slip = receiptOf(sale);
              return (
                <tr key={sale.id} className={`border-t border-slate-100 text-slate-700 ${on ? "bg-amber-50" : ""}`}>
                  <td className="px-3 py-2">
                    <div className="flex flex-wrap gap-1">
                      {tab === "manual" && <button type="button" onClick={() => setPicked((rows) => rows.includes(sale.id) ? rows.filter((id) => id !== sale.id) : [...rows, sale.id])} className={`rounded-md px-2 py-1 text-[11px] font-bold ${on ? "bg-amber-500 text-white" : "bg-slate-800 text-white"}`}>{on ? "DIPILIH" : "PILIH"}</button>}
                      <button type="button" onClick={() => reprintOne(sale)} disabled={!canReprint(sale.status)} className="rounded-md bg-sky-700 px-2 py-1 text-[11px] font-bold text-white disabled:opacity-40">Cetak Ulang</button>
                      {sale.status === "pending" && sale.clientRef && <button type="button" onClick={() => void checkPending(sale)} disabled={statusBusyId === sale.id} className="rounded-md bg-slate-950 px-2 py-1 text-[11px] font-bold text-white disabled:opacity-40">{statusBusyId === sale.id ? "Mengecek..." : "Cek status"}</button>}
                    </div>
                  </td>
                  <td className="px-3 py-2">{slip.product}</td>
                  <td className="px-3 py-2 font-mono">{sale.customerNumber}</td>
                  {tab === "manual" ? (
                    <>
                      <td className="break-all px-3 py-2 font-mono text-[11px]">{slip.sn || "—"}</td>
                      <td className="break-all px-3 py-2 font-mono text-[11px]">{slip.ref}</td>
                      <td className="px-3 py-2 font-semibold">{formatRupiah(slip.total)}<div className="text-[11px] font-normal text-slate-500">Tagihan {formatRupiah(slip.tagihan)} · Admin {formatRupiah(slip.admin)}</div></td>
                    </>
                  ) : (
                    <>
                      <td className="px-3 py-2">{sale.customerName}</td>
                      <td className="px-3 py-2 font-semibold">{formatRupiah(sale.amount)}{Number(sale.adminFee) > 0 ? <div className="text-[11px] font-normal text-slate-500">Admin {formatRupiah(Number(sale.adminFee))}</div> : null}</td>
                      <td className="px-3 py-2">{statusLabel(sale.status)}{isPrepaidSale(sale) && sale.sn ? <div className="font-mono text-[11px] text-slate-500">SN ····{sale.sn.replace(/\D/g, "").slice(-4)}</div> : null}{statusNote?.id === sale.id ? <div className="mt-1 text-[11px] font-semibold text-amber-800">{statusNote.text}</div> : null}</td>
                    </>
                  )}
                  <td className="px-3 py-2 font-semibold text-sky-800">{actorLine(sale) || "—"}</td>
                  <td className="px-3 py-2">{formatWaktu(sale.createdAt)}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      <div className="flex shrink-0 items-center justify-between border-t border-slate-100 px-4 py-2 text-xs text-slate-500">
        <span>Halaman {safePage} dari {pageCount}</span>
        <div className="flex gap-1">
          <button type="button" onClick={() => setPage(Math.max(1, safePage - 1))} disabled={safePage <= 1} className="h-7 rounded-md bg-slate-100 px-2 font-semibold text-slate-600 disabled:opacity-40">Sebelumnya</button>
          <button type="button" onClick={() => setPage(Math.min(pageCount, safePage + 1))} disabled={safePage >= pageCount} className="h-7 rounded-md bg-slate-100 px-2 font-semibold text-slate-600 disabled:opacity-40">Berikutnya</button>
        </div>
      </div>
      <div className="flex h-12 shrink-0 items-center justify-between gap-2 bg-slate-800 px-3 text-white handset:hidden">
        <div className="text-base font-black">{tab === "manual" ? `${selected.length} transaksi dipilih · Total ${formatRupiah(selectedTotal)}` : `${rows.length} transaksi`}</div>
        {tab === "manual" ? (
          <button type="button" onClick={reprint} disabled={selected.length === 0} className="rounded-lg bg-amber-500 px-4 py-2 text-sm font-bold text-slate-900 disabled:opacity-40">Cetak Ulang ({selected.length})</button>
        ) : <span className="text-xs text-slate-300">Cetak Ulang langsung membuka printer sesuai format loket</span>}
      </div>
    </section>
  );
}

function saleFromReportLine(raw: Record<string, unknown>): Sale | null {
  const status = String(raw.status || "");
  const id = String(raw.id || "");
  const createdAt = String(raw.at || raw.createdAt || "");
  if (!id || !createdAt || !isProductionSuccess(status)) return null;
  return {
    id,
    category: String(raw.category || ""),
    product: String(raw.productName || raw.product || ""),
    customerNumber: String(raw.customerNumber || ""),
    customerName: String(raw.customerName || ""),
    amount: Number(raw.total ?? raw.amount) || 0,
    tagihan: Number(raw.tagihan) || 0,
    denda: Number(raw.denda) || 0,
    adminFee: Number(raw.admin ?? raw.adminFee) || 0,
    period: String(raw.period || ""),
    status,
    sn: String(raw.token || ""),
    clientRef: String(raw.referenceNo || ""),
    loketCode: String(raw.loketCode || ""),
    loketName: String(raw.loketName || ""),
    operatorName: String(raw.operatorCode || raw.operatorName || ""),
    origin: String(raw.origin || ""),
    createdAt,
  };
}

export function LoketReportPage() {
  const { profile } = useAuth();
  const { tick, loketCode, beginProcess, endProcess } = useLoketRefresh();
  const [menu, setMenu] = useState<"rekap" | "setoran">("rekap");
  const [sales, setSales] = useState<Sale[]>(() => (peekLoketSales<Sale>() ?? []).filter((sale) => isProductionSuccess(sale.status)));
  const [tickets, setTickets] = useState<{ id: string; amount: number; bank: string; status: string; transferAt: string; uniqueCode?: string; transferAmount?: number }[]>([]);
  const [biller, setBiller] = useState("semua");
  const [product, setProduct] = useState("semua");
  const [from, setFrom] = useState(todayLocal);
  const [to, setTo] = useState(todayLocal);
  const [kind, setKind] = useState<"rekap" | "detil">("rekap");
  const [preview, setPreview] = useState("");
  const [loadError, setLoadError] = useState("");
  const [hideLoadError, setHideLoadError] = useState(false);
  const [reportAttempt, setReportAttempt] = useState(0);
  const now = new Date();
  const [month, setMonth] = useState(String(now.getMonth() + 1));
  const [year, setYear] = useState(String(now.getFullYear()));
  const loketName = profile?.full_name || profile?.username || "Loket";

  useEffect(() => {
    let active = true;
    const gen = beginProcess();
    (async () => {
      try {
        const session = await supabase.auth.getSession();
        const token = session.data.session?.access_token ?? "";
        const reportParams = new URLSearchParams({ status: "success" });
        if (from) reportParams.set("from", from);
        if (to) reportParams.set("to", to);
        const [salesRes, reportRes, depositRes] = await Promise.all([
          fetch(apiUrl("/api/loket-sales"), { headers: { Authorization: `Bearer ${token}` } }),
          fetch(apiUrl(`/api/reporting?${reportParams.toString()}`), { headers: { Authorization: `Bearer ${token}` } }),
          depositRequest("/api/deposits", "GET", token),
        ]);
        if (!active) return;
        const merged = new Map<string, Sale>();
        const salesParsed = await readApiJson<{ sales?: Sale[]; salesUnavailable?: boolean; error?: string }>(salesRes);
        if (salesParsed.ok && salesParsed.body && salesParsed.body.salesUnavailable !== true && Array.isArray(salesParsed.body.sales)) {
          for (const sale of salesParsed.body.sales) {
            if (sale?.id && isProductionSuccess(sale.status)) merged.set(sale.id, sale);
          }
          rememberLoketSales(salesParsed.body.sales);
        }
        const reportBody = await reportRes.json().catch(() => null) as { lines?: Record<string, unknown>[]; error?: string } | null;
        if (reportRes.ok && Array.isArray(reportBody?.lines)) {
          for (const raw of reportBody.lines) {
            const sale = saleFromReportLine(raw);
            if (!sale) continue;
            const previous = merged.get(sale.id);
            merged.set(sale.id, previous ? {
              ...previous,
              ...sale,
              sn: sale.sn || previous.sn,
              customerName: sale.customerName || previous.customerName,
              clientRef: sale.clientRef || previous.clientRef,
              period: sale.period || previous.period,
              product: sale.product || previous.product,
              category: sale.category || previous.category,
              operatorName: sale.operatorName || previous.operatorName,
              origin: sale.origin || previous.origin,
            } : sale);
          }
        }
        if (depositRes.ok && Array.isArray(depositRes.body.tickets)) setTickets(depositRes.body.tickets as typeof tickets);
        setSales([...merged.values()]);
        const salesReady = merged.size > 0 || (salesParsed.ok && salesParsed.body?.salesUnavailable !== true) || (reportRes.ok && Array.isArray(reportBody?.lines));
        if (!salesReady) {
          setLoadError(salesParsed.error || reportBody?.error || "Laporan belum terbaca dari server. Coba lagi.");
          return;
        }
        if (!depositRes.ok) {
          setLoadError(String(depositRes.body.error || "Setoran belum terbaca dari server. Coba lagi."));
          return;
        }
        setLoadError("");
        setHideLoadError(false);
      } catch {
        if (active) setLoadError("Laporan belum terbaca dari server. Periksa koneksi, lalu coba lagi.");
      } finally {
        if (active) endProcess(gen);
      }
    })();
    return () => { active = false; endProcess(gen); };
  }, [tick, reportAttempt, from, to]);

  const reportCategories = [...new Set([...CATEGORIES, ...BILLER_CATEGORIES])];
  const products = biller === "semua"
    ? [...new Set([...Object.values(PRODUCTS).flat(), ...BILLER_CATALOG.map((entry) => entry.label)])]
    : (PRODUCTS[biller] ?? productsFor(biller));
  const filtered = useMemo(() => sales.filter((sale) => {
    if (!isProductionSuccess(sale.status)) return false;
    const label = `${sale.category} ${sale.product}`.toLowerCase();
    if (biller !== "semua" && !label.includes(biller.toLowerCase())) return false;
    if (product !== "semua" && !label.includes(product.toLowerCase())) return false;
    const day = jakartaDay(sale.createdAt || "");
    if (from && day < from) return false;
    if (to && day > to) return false;
    return true;
  }), [sales, biller, product, from, to]);

  const buildPreview = () => {
    const header = ["MENTARI NUSANTARA", kind === "rekap" ? "REKAP LAPORAN" : "DETIL LAPORAN", identityLine(loketCode, loketName), `Periode ${from || "awal"} s/d ${to || "akhir"}`];
    if (kind === "rekap") {
      const map = new Map<string, { count: number; tagihan: number; admin: number; denda: number; total: number }>();
      filtered.forEach((sale) => {
        const money = moneyParts({ amount: Number(sale.amount), tagihan: sale.tagihan, admin: sale.adminFee, denda: sale.denda, period: sale.period, status: sale.status });
        const current = map.get(sale.category) ?? { count: 0, tagihan: 0, admin: 0, denda: 0, total: 0 };
        current.count += money.lembar;
        current.tagihan += money.tagihan;
        current.admin += money.admin;
        current.denda += money.denda;
        current.total += money.total;
        map.set(sale.category, current);
      });
      const lines = [...header, ""];
      map.forEach((value, name) => lines.push(`${name}  ${value.count} lembar  tagihan ${formatRupiah(value.tagihan)}  admin ${formatRupiah(value.admin)}  denda ${formatRupiah(value.denda)}  total ${formatRupiah(value.total)}`));
      lines.push("", `TOTAL ${formatRupiah(filtered.reduce((sum, sale) => sum + moneyParts({ amount: Number(sale.amount), tagihan: sale.tagihan, admin: sale.adminFee, denda: sale.denda, period: sale.period, status: sale.status }).total, 0))}`);
      setPreview(lines.join("\n"));
      return;
    }
    const lines = [...header, "", "Waktu                Produk                 ID Pelanggan       Total"];
    filtered.forEach((sale) => {
      const money = moneyParts({ amount: Number(sale.amount), tagihan: sale.tagihan, admin: sale.adminFee, denda: sale.denda });
      lines.push(`${formatWaktu(sale.createdAt).padEnd(20)}${sale.product.padEnd(23)}${sale.customerNumber.padEnd(18)} petugas ${actorLine(sale) || "—"} tagihan ${formatRupiah(money.tagihan)} admin ${formatRupiah(money.admin)} denda ${formatRupiah(money.denda)} total ${formatRupiah(money.total)}`);
    });
    setPreview(lines.join("\n"));
  };

  return (
    <div className="space-y-2">
      {loadError && !hideLoadError && (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-900">
          <span>{loadError}</span>
          <span className="flex gap-2">
            <button type="button" className="font-bold underline" onClick={() => setHideLoadError(true)}>Tutup</button>
            <button type="button" className="font-bold underline" onClick={() => { setHideLoadError(false); setReportAttempt((value) => value + 1); }}>Coba lagi</button>
          </span>
        </div>
      )}
      <div className="flex gap-2">
        <button onClick={() => { setMenu("rekap"); setPreview(""); }} className={`rounded-full px-3 py-1.5 text-xs font-semibold ${menu === "rekap" ? "bg-sky-700 text-white" : "bg-white"}`}>Rekap / Detil Laporan</button>
        <button onClick={() => { setMenu("setoran"); setPreview(""); }} className={`rounded-full px-3 py-1.5 text-xs font-semibold ${menu === "setoran" ? "bg-sky-700 text-white" : "bg-white"}`}>Pantauan Setoran</button>
      </div>
      {menu === "rekap" && (
        <section className="space-y-2 rounded-md border border-slate-300 bg-white p-3">
          <h1 className="text-lg font-black">Rekap / Detil Laporan</h1>
          <div className="flex w-full min-w-0 flex-wrap items-end gap-2">
            <Field label="Biller" className="min-w-[8.75rem] max-w-full flex-1 basis-[9rem] handset:w-full handset:min-w-0 handset:basis-full">
              <Select value={biller} onChange={(event) => { setBiller(event.target.value); setProduct("semua"); }} className="box-border h-10 py-0 text-sm">
                <option value="semua">Semua biller</option>
                {reportCategories.map((item) => <option key={item}>{item}</option>)}
              </Select>
            </Field>
            <Field label="Produk" className="min-w-[8.75rem] max-w-full flex-1 basis-[10rem] handset:w-full handset:min-w-0 handset:basis-full">
              <Select value={product} onChange={(event) => setProduct(event.target.value)} className="box-border h-10 py-0 text-sm">
                <option value="semua">Semua produk</option>
                {products.map((item) => <option key={item}>{item}</option>)}
              </Select>
            </Field>
            <Field label="Tanggal dari" className="min-w-[9.25rem] max-w-full flex-1 basis-[9.5rem] handset:w-full handset:min-w-0 handset:basis-full"><Input type="date" value={from} onChange={(event) => setFrom(event.target.value)} className="box-border h-10 py-0 text-sm" /></Field>
            <Field label="Tanggal sampai" className="min-w-[9.25rem] max-w-full flex-1 basis-[9.5rem] handset:w-full handset:min-w-0 handset:basis-full"><Input type="date" value={to} onChange={(event) => setTo(event.target.value)} className="box-border h-10 py-0 text-sm" /></Field>
            <Field label="Jenis laporan" className="min-w-[8.5rem] max-w-full flex-1 basis-[9rem] handset:w-full handset:min-w-0 handset:basis-full">
              <Select value={kind} onChange={(event) => setKind(event.target.value as "rekap" | "detil")} className="box-border h-10 py-0 text-sm">
                <option value="rekap">Rekap</option>
                <option value="detil">Detil</option>
              </Select>
            </Field>
            <div className="min-w-[9.75rem] max-w-full shrink-0 basis-[9.75rem] handset:w-full handset:min-w-0 handset:basis-full">
              <Button onClick={buildPreview} className="box-border h-10 w-full justify-center whitespace-nowrap px-3 py-0 text-sm font-semibold">Preview Laporan</Button>
            </div>
          </div>
          <div className="max-h-80 overflow-auto rounded-md border border-slate-200">
            <table className="w-full text-left text-xs">
              <thead className="sticky top-0 bg-slate-100 text-slate-500">
                <tr>{["Waktu", "Produk", "ID Pelanggan", "Petugas", "Tagihan", "Admin", "Total"].map((head) => <th key={head} className="px-2 py-1.5 font-semibold">{head}</th>)}</tr>
              </thead>
              <tbody>
                {filtered.length === 0 && <tr><td colSpan={7} className="px-2 py-6 text-center text-slate-500">Belum ada transaksi sukses pada tanggal ini.</td></tr>}
                {filtered.map((sale) => {
                  const money = moneyParts({ amount: Number(sale.amount), tagihan: sale.tagihan, admin: sale.adminFee, denda: sale.denda, period: sale.period, status: sale.status });
                  return (
                    <tr key={sale.id} className="border-t border-slate-100">
                      <td className="whitespace-nowrap px-2 py-1.5">{formatWaktu(sale.createdAt)}</td>
                      <td className="px-2 py-1.5">{sale.product}</td>
                      <td className="px-2 py-1.5 font-mono">{sale.customerNumber}</td>
                      <td className="px-2 py-1.5 font-semibold text-sky-800">{actorLine(sale) || "—"}</td>
                      <td className="px-2 py-1.5">{formatRupiah(money.tagihan)}</td>
                      <td className="px-2 py-1.5">{formatRupiah(money.admin)}</td>
                      <td className="px-2 py-1.5 font-semibold">{formatRupiah(money.total)}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          {preview && (
            <div>
              <pre className="overflow-auto rounded-xl bg-slate-50 p-3 font-mono text-xs">{preview}</pre>
              <Button className="mt-3" variant="outline" onClick={() => printBill("MENTARI NUSANTARA", preview.split("\n"))}>CETAK</Button>
            </div>
          )}
        </section>
      )}
      {menu === "setoran" && (
        <section className="rounded-md border border-slate-300 bg-white p-3">
          <h1 className="text-lg font-black">Pantauan Setoran</h1>
          <div className="mt-2 grid gap-2 sm:grid-cols-2">
            <Field label="Bulan">
              <Select value={month} onChange={(event) => setMonth(event.target.value)}>
                {Array.from({ length: 12 }, (_, index) => <option key={index + 1} value={index + 1}>{new Date(2026, index, 1).toLocaleDateString("id-ID", { month: "long" })}</option>)}
              </Select>
            </Field>
            <Field label="Tahun">
              <Select value={year} onChange={(event) => setYear(event.target.value)}>
                {[now.getFullYear() - 1, now.getFullYear(), now.getFullYear() + 1].map((item) => <option key={item}>{item}</option>)}
              </Select>
            </Field>
          </div>
          <div className="mt-3 flex gap-2">
            <Button onClick={() => {
              const rows = setoranDays(Number(year), Number(month), sales.map((sale) => ({ amount: sale.amount, at: sale.createdAt })), tickets.map((ticket) => ({ amount: ticket.amount, at: ticket.transferAt, status: ticket.status })));
              const period = new Date(Number(year), Number(month) - 1, 1).toLocaleDateString("id-ID", { month: "long", year: "numeric" });
              setPreview(setoranLines(identityLine(loketCode, loketName), period, rows, formatRupiah).join("\n"));
            }}>Preview Laporan</Button>
          </div>
          {preview && menu === "setoran" && (
            <div className="mt-3">
              <pre className="overflow-auto rounded-xl bg-slate-50 p-3 font-mono text-xs">{preview}</pre>
              <Button className="mt-3" variant="outline" onClick={() => printBill("MENTARI NUSANTARA", preview.split("\n"))}>CETAK</Button>
            </div>
          )}
        </section>
      )}
    </div>
  );
}

export function LoketSettingPage() {
  const { profile, signOut } = useAuth();
  const { loketCode } = useLoketRefresh();
  const [panel, setPanel] = useState<"password" | "printer" | "kasir">("password");
  const [phonePanel, setPhonePanel] = useState<"list" | "password" | "printer" | "kasir">("list");
  const deskUser = !profile?.wallet_owner_id;
  const [cashiers, setCashiers] = useState<{ id: string; username: string | null }[]>([]);
  const [cashierNote, setCashierNote] = useState("");
  const [cashierBusy, setCashierBusy] = useState(false);
  useEffect(() => {
    const onPop = () => {
      setPhonePanel("list");
      const path = window.location.hash.replace(/^#/, "").split("?")[0];
      if (path !== "/meja") window.location.hash = "/meja";
    };
    window.addEventListener("popstate", onPop);
    return () => window.removeEventListener("popstate", onPop);
  }, []);
  const [oldPassword, setOldPassword] = useState("");
  const [nextPassword, setNextPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [printerForm, setPrinterForm] = useState<PrinterSettings>(() => loadPrinterSettings(loketCode));
  const [savedPrinter, setSavedPrinter] = useState<PrinterSettings>(() => loadPrinterSettings(loketCode));
  const [systemPrinters, setSystemPrinters] = useState<string[]>([]);
  const [printerHint, setPrinterHint] = useState("");
  useEffect(() => {
    const next = loadPrinterSettings(loketCode);
    setPrinterForm(next);
    setSavedPrinter(next);
  }, [loketCode]);
  const readInstalledPrinters = async () => {
    const load = window.loketDesktop?.listPrinters;
    if (!load) {
      setSystemPrinters([]);
      setPrinterHint("Mode web memakai preset. Pilih nama printer, lalu simpan.");
      return;
    }
    try {
      const names = await load();
      const list = Array.isArray(names) ? names.map((name) => String(name || "").trim()).filter(Boolean) : [];
      setSystemPrinters(list);
      setPrinterHint(list.length ? "Cetak langsung memakai printer yang disimpan, tanpa dialog pilihan printer." : "Printer terpasang belum terbaca. Preset tetap bisa dipilih.");
    } catch {
      setSystemPrinters([]);
      setPrinterHint("Printer terpasang belum terbaca. Preset tetap bisa dipilih.");
    }
  };
  useEffect(() => {
    if (panel !== "printer") return;
    let stop = false;
    void readInstalledPrinters().catch(() => {
      if (!stop) setPrinterHint("Printer terpasang belum terbaca. Preset tetap bisa dipilih.");
    });
    return () => { stop = true; };
  }, [panel]);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");

  const loadCashiers = async () => {
    try {
      const token = await freshAccessToken();
      if (!token) return;
      const response = await fetch(apiUrl("/api/accounts"), { headers: sessionHeaders(token) });
      const body = await response.json().catch(() => null) as { rows?: { id?: string; username?: string | null }[] } | null;
      if (!response.ok || !Array.isArray(body?.rows)) { setError("Daftar kasir belum terbaca."); return; }
      setCashiers(body.rows.flatMap((row) => row.id ? [{ id: row.id, username: row.username ?? null }] : []));
    } catch (error) {
      setError(operatorMessage(error, "Daftar kasir belum terbaca."));
    }
  };
  const addCashier = async () => {
    if (cashierBusy || !profile) return;
    setCashierBusy(true);
    setError("");
    setMessage("");
    setCashierNote("");
    try {
      const token = await freshAccessToken();
      if (!token) { setError("Sesi tidak ada."); return; }
      const response = await fetch(apiUrl("/api/create-account"), {
        method: "POST",
        headers: sessionHeaders(token, { "Content-Type": "application/json" }),
        body: JSON.stringify({ role: "loket", sourceLoketId: profile.id }),
      });
      const body = await response.json().catch(() => null) as { error?: string; username?: string; temp_password?: string } | null;
      if (!response.ok || !body?.username) { setError(operatorMessage(body?.error, "Kasir belum dibuat.")); return; }
      setCashierNote(`${body.username} · password ${body.temp_password || "—"} · saldo dan kode loket sama dengan akun utama.`);
      await loadCashiers();
    } catch (error) {
      setError(operatorMessage(error, "Kasir belum dibuat."));
    } finally {
      setCashierBusy(false);
    }
  };
  const resetCashier = async (userId: string) => {
    if (cashierBusy) return;
    setCashierBusy(true);
    setError("");
    setCashierNote("");
    try {
      const token = await freshAccessToken();
      if (!token) { setError("Sesi tidak ada."); return; }
      const response = await fetch(apiUrl("/api/reset-password"), {
        method: "POST",
        headers: sessionHeaders(token, { "Content-Type": "application/json" }),
        body: JSON.stringify({ userId }),
      });
      const body = await response.json().catch(() => null) as { error?: string; temp_password?: string } | null;
      if (!response.ok || !body?.temp_password) { setError(operatorMessage(body?.error, "Password kasir belum diganti.")); return; }
      setCashierNote(`Password baru ${body.temp_password}. Sesi perangkat lain tidak ditutup.`);
    } catch (error) {
      setError(operatorMessage(error, "Password kasir belum diganti."));
    } finally {
      setCashierBusy(false);
    }
  };

  const changePassword = async () => {
    setError("");
    setMessage("");
    if (!profile?.username) { setError("Akun loket belum terbaca. Password tidak diubah."); return; }
    if (nextPassword.length < 6 || nextPassword !== confirm) { setError("Password baru minimal 6 karakter dan harus sama dengan konfirmasi."); return; }
    const email = `${profile.username.trim().toLowerCase()}@gigamentarinusantara.id`;
    const updated = await changeOwnPassword(email, oldPassword, nextPassword);
    if (updated.error) { setError(updated.error); return; }
    sessionStorage.setItem("mentari-password-changed", "1");
    setOldPassword("");
    setNextPassword("");
    setConfirm("");
    await signOut();
    window.location.hash = "/loket-login";
  };

  const savePrinter = () => {
    savePrinterSettings(loketCode, printerForm);
    const stored = loadPrinterSettings(loketCode);
    setPrinterForm(stored);
    setSavedPrinter(stored);
    setError("");
    const label = PRINT_KINDS.find((item) => item.id === stored.kind)?.label || "Printer Tinta";
    setMessage(stored.kind === "dotmatrix"
      ? `Tersimpan: Dotmatrix / Termal · ${stored.printer} · ${stored.format}.`
      : `Tersimpan: ${label} · ${stored.printer} · ${stored.format}.`);
  };
  const refreshPrinter = () => {
    const stored = loadPrinterSettings(loketCode);
    setPrinterForm(stored);
    setSavedPrinter(stored);
    setError("");
    setMessage("Pengaturan printer dimuat ulang.");
    void readInstalledPrinters();
  };
  const testPrint = () => {
    const draft: PrinterSettings = {
      printer: printerForm.printer.trim() || "EPSON LX-300+II ESC/P",
      kind: printerForm.kind,
      format: formatForKind(printerForm.kind, printerForm.format),
    };
    setPrinterForm(draft);
    setError("");
    setMessage("");
    const started = printReceipts(draft, [sampleBill()], identityLine(loketCode, profile?.full_name || profile?.username || "Loket"));
    if (!started) {
      setMessage("");
      setError("Tes Print berhenti sebelum data dikirim ke spooler.");
    }
  };
  const printerChoices = [
    ...systemPrinters,
    ...PRINTER_PRESETS.filter((name) => !systemPrinters.some((item) => item.toLowerCase() === name.toLowerCase())),
  ];
  const previewPage = renderReceipts(printerForm, [sampleBill()], identityLine(loketCode, profile?.full_name || profile?.username || "Loket"));
  const previewSlip = previewPage.pages[0]?.[0];

  return (
    <div className="w-full min-w-0 rounded-md border border-slate-300 bg-white handset:border-0 handset:bg-transparent">
      {phonePanel === "list" && <PhoneSettings onOpenPrinter={() => { history.pushState({ mentariSetting: "printer" }, ""); setPanel("printer"); setPhonePanel("printer"); }} onOpenPassword={() => { history.pushState({ mentariSetting: "password" }, ""); setPanel("password"); setPhonePanel("password"); }} onOpenCashiers={deskUser ? () => { history.pushState({ mentariSetting: "kasir" }, ""); setPanel("kasir"); setPhonePanel("kasir"); void loadCashiers(); } : undefined} />}
      <div className={phonePanel === "list" ? "handset:hidden" : ""}>
      <div className="flex flex-wrap gap-2 border-b border-slate-200 p-3 handset:hidden">
        <button onClick={() => setPanel("password")} className={`rounded-md px-3 py-2 text-left text-sm font-black ${panel === "password" ? "bg-sky-700 text-white" : "bg-slate-100 text-slate-700"}`}>Ubah Password</button>
        <button onClick={() => setPanel("printer")} className={`rounded-md px-3 py-2 text-left text-sm font-black ${panel === "printer" ? "bg-sky-700 text-white" : "bg-slate-100 text-slate-700"}`}>Setting Printer</button>
        {deskUser && <button onClick={() => { setPanel("kasir"); void loadCashiers(); }} className={`rounded-md px-3 py-2 text-left text-sm font-black ${panel === "kasir" ? "bg-sky-700 text-white" : "bg-slate-100 text-slate-700"}`}>Kasir HP</button>}
      </div>
      <section className="w-full min-w-0 space-y-4 p-4">
        {panel === "password" && (
          <>
            <h1 className="text-lg font-black">Ubah Password</h1>
            <div className="max-w-lg space-y-3">
              <Field label="Password Lama"><Input className="h-10" type="password" value={oldPassword} onChange={(event) => setOldPassword(event.target.value)} /></Field>
              <Field label="Password Baru"><Input className="h-10" type="password" value={nextPassword} onChange={(event) => setNextPassword(event.target.value)} /></Field>
              <Field label="Konfirmasi Password"><Input className="h-10" type="password" value={confirm} onChange={(event) => setConfirm(event.target.value)} /></Field>
              <Button onClick={changePassword}>Simpan</Button>
            </div>
          </>
        )}
        {panel === "printer" && (
          <>
            <h1 className="text-lg font-black">Setting Printer</h1>
            <PhonePrinter preview={previewSlip?.customer || ""} onTest={testPrint} onSave={savePrinter} />
            <div className="handset:hidden">
            <p className="max-w-2xl text-sm text-slate-600">Mode tersimpan: <span className="font-bold text-slate-900">{PRINT_KINDS.find((item) => item.id === savedPrinter.kind)?.label}</span> · {savedPrinter.printer} · {savedPrinter.format}. Pengaturan ini yang dipakai Tes Print, struk, dan cetak daftar kolektif.</p>
            <Field label="Nama printer" className="max-w-lg" hint={printerHint || "Pilih printer yang terpasang, atau preset bila daftar komputer kosong. Cetak memakai nama yang disimpan."}>
              <Select className="h-10" value={printerForm.printer} onChange={(event) => setPrinterForm((form) => ({ ...form, printer: event.target.value }))}>
                {printerForm.printer && !printerChoices.includes(printerForm.printer) && <option value={printerForm.printer}>{printerForm.printer}</option>}
                {systemPrinters.map((name) => <option key={`win-${name}`} value={name}>{name}</option>)}
                {PRINTER_PRESETS.filter((name) => !systemPrinters.some((item) => item.toLowerCase() === name.toLowerCase())).map((name) => <option key={name} value={name}>{name}</option>)}
              </Select>
            </Field>
            <Field label="Jenis cetak">
              <div className="flex w-full max-w-2xl flex-wrap gap-2">
                {PRINT_KINDS.map((item) => (
                  <button key={item.id} type="button" aria-pressed={printerForm.kind === item.id} onClick={() => setPrinterForm((form) => ({ ...form, kind: item.id, format: formatForKind(item.id, form.format) }))} className={`rounded-full px-3 py-1.5 text-xs font-semibold ${printerForm.kind === item.id ? "bg-amber-500 text-white" : "bg-slate-100 text-slate-600"}`}>{item.label}</button>
                ))}
              </div>
            </Field>
            <Field label="Format struk" className="max-w-xl" hint="Printer dot matrix memakai A4/4: 210mm × 74,25mm, seperempat lembar A4.">
              <Select value={printerForm.format} onChange={(event) => setPrinterForm((form) => ({ ...form, format: event.target.value as PrinterSettings["format"] }))}>
                {PRINT_FORMATS.map((item) => <option key={item}>{item}</option>)}
              </Select>
            </Field>
            {previewSlip && previewPage.pair ? (
              <div className="max-w-full overflow-x-auto rounded-md border border-slate-300 bg-white p-3 text-black">
                <div className="flex w-max items-start text-[15px] text-black" style={{ fontFamily: "Consolas, 'Courier New', Courier, monospace", fontWeight: 400, lineHeight: "18px", letterSpacing: 0, textShadow: "none" }}>
                  <pre className="m-0 whitespace-pre" style={{ fontWeight: 400 }}>{previewSlip.loket}</pre>
                  <pre className="m-0 whitespace-pre" style={{ marginLeft: "1ch", fontWeight: 400 }}>{previewSlip.customer}</pre>
                </div>
              </div>
            ) : (
              <pre className="max-w-full overflow-x-auto rounded-md border border-slate-300 bg-white p-3 text-[12px] leading-4 whitespace-pre text-black" style={{ fontFamily: "Consolas, 'Courier New', Courier, monospace", fontWeight: 400, letterSpacing: 0, textShadow: "none" }}>{previewSlip?.customer}</pre>
            )}
            <div className="flex flex-wrap gap-2">
              <Button onClick={savePrinter}>Simpan</Button>
              <Button variant="outline" onClick={refreshPrinter}>Refresh</Button>
              <button type="button" onClick={testPrint} className="rounded-lg bg-slate-800 px-4 py-2 text-sm font-semibold text-white">TES PRINT</button>
            </div>
            </div>
            {error && <p className="max-w-2xl truncate text-sm text-rose-700">{error}</p>}
            {message && !error && <p className="max-w-2xl truncate text-sm text-slate-600">{message}</p>}
          </>
        )}
        {panel === "kasir" && deskUser && (
          <>
            <h1 className="text-lg font-black">Kasir HP</h1>
            <p className="max-w-2xl text-sm text-slate-600">Satu saldo dan satu kode loket. Desktop tetap masuk saat kasir masuk dari HP. Maksimal 6 kasir.</p>
            <Button onClick={() => void addCashier()} disabled={cashierBusy}>{cashierBusy ? "Memproses..." : "Tambah kasir"}</Button>
            {cashierNote && <p className="max-w-2xl text-sm font-semibold text-slate-900">{cashierNote}</p>}
            <ul className="max-w-lg divide-y divide-slate-200 rounded-md border border-slate-200">
              {cashiers.length === 0 && <li className="px-3 py-2 text-sm text-slate-500">Belum ada kasir.</li>}
              {cashiers.map((row) => (
                <li key={row.id} className="flex items-center justify-between gap-2 px-3 py-2 text-sm">
                  <span className="font-black text-slate-900">{row.username || "Kasir"}</span>
                  <button type="button" className="font-bold text-sky-800" onClick={() => void resetCashier(row.id)} disabled={cashierBusy}>Reset password</button>
                </li>
              ))}
            </ul>
          </>
        )}
        {panel !== "printer" && error && <p className="text-sm text-rose-600">{error}</p>}
        {panel !== "printer" && message && <p className="text-sm text-emerald-700">{message}</p>}
      </section>
      </div>
    </div>
  );
}

const PHONE_DARK_KEY = "mentari-dark";
const PHONE_BIO_KEY = "mentari-biometric";

function phoneFlag(key: string) {
  return localStorage.getItem(key) === "1";
}

function PhoneSettings({ onOpenPrinter, onOpenPassword, onOpenCashiers }: { onOpenPrinter: () => void; onOpenPassword: () => void; onOpenCashiers?: () => void }) {
  const { profile, signOut } = useAuth();
  const { loketCode } = useLoketRefresh();
  const [dark, setDark] = useState(() => phoneFlag(PHONE_DARK_KEY));
  const [biometric, setBiometric] = useState(() => phoneFlag(PHONE_BIO_KEY));
  const [about, setAbout] = useState(false);
  const [removeOpen, setRemoveOpen] = useState(false);
  const code = loketCode || profile?.loket_code || "";
  const name = profile?.business_name || profile?.full_name || profile?.username || "Loket";

  useEffect(() => {
    const on = dark && document.documentElement.classList.contains("handset");
    document.documentElement.classList.toggle("mentari-dark", on);
  }, [dark]);

  const toggle = (key: string, value: boolean, apply: (next: boolean) => void) => {
    localStorage.setItem(key, value ? "1" : "0");
    apply(value);
  };

  return (
    <div className="hidden space-y-3 py-3 handset:block">
      <section className="rounded-3xl bg-white p-4 shadow-sm ring-1 ring-slate-200">
        <div className="flex items-center gap-3">
          <span className="flex h-12 w-12 items-center justify-center rounded-2xl bg-amber-100 text-amber-800"><UserRound size={22} /></span>
          <div className="min-w-0">
            <p className="truncate text-base font-black text-slate-950">{name}</p>
            <p className="truncate text-sm font-semibold text-slate-500">{code ? `ID Loket ${code}` : profile?.username}</p>
          </div>
        </div>
      </section>
      <section className="overflow-hidden rounded-3xl bg-white shadow-sm ring-1 ring-slate-200">
        <PhoneRow icon={Printer} label="Setup Printer" onClick={onOpenPrinter} />
        <PhoneRow icon={KeyRound} label="Ubah Password" onClick={onOpenPassword} />
        {onOpenCashiers && <PhoneRow icon={UserRound} label="Kasir HP" onClick={onOpenCashiers} />}
        <PhoneSwitch icon={Fingerprint} label="Login dengan Biometrik" checked={biometric} onChange={(value) => toggle(PHONE_BIO_KEY, value, setBiometric)} />
        <PhoneSwitch icon={Moon} label="Dark Mode" checked={dark} onChange={(value) => toggle(PHONE_DARK_KEY, value, setDark)} />
        <PhoneRow icon={Info} label="Tentang Aplikasi" onClick={() => setAbout(true)} />
        <PhoneRow icon={Trash2} label="Hapus Akun" danger onClick={() => setRemoveOpen(true)} />
      </section>
      <button type="button" onClick={() => void signOut()} className="flex h-14 w-full items-center justify-center gap-2 rounded-2xl bg-rose-50 text-base font-black text-rose-700">
        <LogOut size={18} /> Logout
      </button>
      <p className="px-1 text-center text-xs leading-5 text-slate-500">Biometrik dan tampilan gelap hanya tersimpan di HP ini. Saldo, sesi, dan printer tidak diubah.</p>
      {about && (
        <PhoneSheet title="Tentang Aplikasi" onClose={() => setAbout(false)}>
          <p className="text-sm leading-6 text-slate-700">Mentari Nusantara untuk loket. Android 1.0.12 (build 10). {LOKET_VERSION_LABEL}.</p>
        </PhoneSheet>
      )}
      {removeOpen && (
        <PhoneSheet title="Hapus Akun" onClose={() => setRemoveOpen(false)}>
          <p className="text-sm leading-6 text-slate-700">Akun, saldo, riwayat, dan pengaturan printer tetap ada. Penghapusan akun loket dilakukan admin supaya data transaksi tidak hilang.</p>
          <button type="button" onClick={() => setRemoveOpen(false)} className="mt-4 h-12 w-full rounded-2xl bg-slate-950 text-sm font-black text-white">Mengerti</button>
        </PhoneSheet>
      )}
    </div>
  );
}

function PhoneRow({ icon: Icon, label, onClick, danger = false }: { icon: typeof Printer; label: string; onClick: () => void; danger?: boolean }) {
  return (
    <button type="button" onClick={onClick} className="flex h-14 w-full items-center gap-3 border-b border-slate-100 px-4 text-left last:border-0">
      <Icon size={18} className={danger ? "text-rose-600" : "text-slate-700"} />
      <span className={`flex-1 text-sm font-bold ${danger ? "text-rose-700" : "text-slate-900"}`}>{label}</span>
      <ChevronRight size={16} className="text-slate-400" />
    </button>
  );
}

function PhoneSwitch({ icon: Icon, label, checked, onChange }: { icon: typeof Printer; label: string; checked: boolean; onChange: (value: boolean) => void }) {
  return (
    <div className="flex h-14 w-full items-center gap-3 border-b border-slate-100 px-4">
      <Icon size={18} className="text-slate-700" />
      <span className="flex-1 text-sm font-bold text-slate-900">{label}</span>
      <button type="button" role="switch" aria-checked={checked} onClick={() => onChange(!checked)} className={`h-7 w-12 rounded-full p-1 ${checked ? "bg-amber-400" : "bg-slate-200"}`}>
        <span className={`block h-5 w-5 rounded-full bg-white shadow ${checked ? "translate-x-5" : ""}`} />
      </button>
    </div>
  );
}

function PhoneSheet({ title, onClose, children }: { title: string; onClose: () => void; children: ReactNode }) {
  return (
    <div className="fixed inset-0 z-50 flex items-end bg-slate-950/50" onClick={onClose}>
      <div className="w-full rounded-t-3xl bg-white p-5 pb-[calc(1.25rem+env(safe-area-inset-bottom))]" onClick={(event) => event.stopPropagation()}>
        <h2 className="text-lg font-black text-slate-950">{title}</h2>
        <div className="mt-3">{children}</div>
      </div>
    </div>
  );
}

function PhonePrinter({ preview, onTest, onSave }: { preview: string; onTest: () => void; onSave: () => void }) {
  const [devices, setDevices] = useState<SavedPrinter[]>([]);
  const [picked, setPicked] = useState<SavedPrinter | null>(() => savedThermalPrinter());
  const [status, setStatus] = useState("Ketuk Cari Printer untuk meminta izin Bluetooth.");
  const [busy, setBusy] = useState(false);

  const refresh = async () => {
    const note = await bluetoothAvailability();
    const list = await knownBluetoothPrinters();
    setDevices(list);
    setStatus(note || (list.length ? `${list.length} printer pernah diizinkan.` : "Belum ada printer yang dipilih."));
  };

  useEffect(() => { void refresh(); }, []);

  const search = async () => {
    setBusy(true);
    setStatus("Meminta izin Bluetooth dan mencari printer di sekitar...");
    try {
      const list = await scanBluetoothPrinters();
      setDevices(list);
      setStatus(list.length ? `${list.length} printer ditemukan. Ketuk nama untuk menyimpan, lalu Print Test.` : "Printer tidak muncul. Pasangkan dulu di pengaturan Bluetooth HP, nyalakan printer, lalu cari lagi.");
    } catch (error) {
      const message = error instanceof Error ? error.message : "";
      setStatus(/cancel|batal/i.test(message) ? "Pencarian dibatalkan. Izin Bluetooth tetap bisa diminta lagi." : (message || "Printer tidak ditemukan. Nyalakan Bluetooth, lalu coba lagi."));
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="hidden space-y-3 handset:block">
      <div className="rounded-2xl border border-amber-200 bg-amber-50 p-3">
        <div className="mb-2 flex items-center gap-2 text-sm font-black text-slate-900"><Printer size={18} /> Contoh uji printer</div>
        <p className="mb-2 text-xs text-slate-600">Data PELANGGAN UJI hanya untuk melihat bentuk cetak. Struk pembayaran lunas dikirim dari transaksi yang sukses.</p>
        <pre className="mx-auto box-border w-[30mm] max-w-[30mm] overflow-hidden whitespace-pre rounded-md bg-white pb-1 pt-1 font-mono text-black" style={{ fontSize: "5.4px", lineHeight: "7px", paddingLeft: "1px", paddingRight: "1px" }}>{fittedSlipLines((preview || "Pratinjau belum tersedia.").split("\n")).join("\n")}</pre>
      </div>
      <div className="rounded-2xl border border-slate-200 p-3">
        <div className="mb-2 flex items-center gap-2 text-sm font-black text-slate-900"><Bluetooth size={18} /> Printer Bluetooth</div>
        <p className="text-sm leading-6 text-slate-600">{status}</p>
        <p className="mt-1 text-xs text-slate-500">Kertas printer mini 57 mm. Cetak berhenti setelah isi struk.</p>
        <div className="mt-3 space-y-2">
          {devices.length === 0 && <p className="rounded-xl bg-slate-50 px-3 py-3 text-sm text-slate-500">Daftar printer kosong. Cari perangkat yang sudah menyala.</p>}
          {devices.map((device) => (
            <button key={device.id} type="button" onClick={() => { setPicked(device); rememberThermalPrinter(device); setStatus(`${device.name} dipilih untuk cetak.`); }} className={`flex w-full items-center justify-between rounded-xl border px-3 py-3 text-left ${picked?.id === device.id ? "border-amber-400 bg-amber-50" : "border-slate-200 bg-white"}`}>
              <span>
                <span className="block text-sm font-black text-slate-900">{device.name}</span>
                <span className="block text-xs text-slate-500">{picked?.id === device.id ? "Dipakai untuk cetak" : "Ketuk untuk memakai printer ini"}</span>
              </span>
            </button>
          ))}
        </div>
        <div className="mt-3 grid grid-cols-1 gap-2">
          <button type="button" onClick={() => void search()} disabled={busy} className="h-12 rounded-xl bg-slate-950 text-sm font-black text-white disabled:opacity-50">{busy ? "Mencari..." : "Cari Printer"}</button>
          <button type="button" onClick={() => { const sent = printThermalTest(); setStatus(sent ? `Tes cetak dikirim ke ${picked?.name || "printer"}.` : "Pilih printer terlebih dahulu, lalu tes lagi."); }} className="h-12 rounded-xl bg-amber-400 text-sm font-black text-slate-950">Print Test</button>
          <button type="button" onClick={onSave} className="h-12 rounded-xl border border-slate-300 text-sm font-black text-slate-800">Simpan</button>
        </div>
      </div>
    </section>
  );
}
