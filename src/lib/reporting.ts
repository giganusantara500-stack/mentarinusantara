import { useEffect, useState } from "react";
import { apiUrl } from "@/lib/apiBase";
import { supabase } from "@/lib/supabase";
import { networkOwners, profileLabel } from "@/lib/network";
import { sheetCount } from "@/lib/billQueue";
import type { Profile } from "@/lib/supabase";

export interface ReportLine {
  id: string;
  at: string;
  status: string;
  picId: string;
  picName: string;
  loketId: string;
  loketCode: string;
  loketName: string;
  operatorId: string;
  operatorCode: string;
  origin: string;
  submitraName: string;
  submitraId: string | null;
  mitraId: string | null;
  superAdminId: string | null;
  referenceNo: string;
  switcherRef: string;
  qrisReference: string;
  productCode: string;
  productName: string;
  category: string;
  customerNumber: string;
  customerName: string;
  period: string;
  token: string;
  fee: number;
  lembar: number;
  tagihan: number;
  harga: number;
  admin: number;
  denda: number;
  total: number;
  gap: number;
}

export interface ReportSummary {
  lembar: number;
  nominal: number;
  loket: number;
  tagihan: number;
  admin: number;
  denda: number;
  fee: number;
  gap: number;
}

export interface RecapQuery {
  mitraId: string;
  submitra: string;
  loketId: string;
  period: "bulan" | "hari" | "rentang";
  month: string;
  day: string;
  from: string;
  to: string;
  product: string;
}

export interface DetailQuery {
  from: string;
  to: string;
  mitraId: string;
  submitra: string;
  loketId: string;
  operatorId: string;
  product: string;
  status: string;
  search: string;
}

export interface ReportFetch {
  from?: string;
  to?: string;
  status?: string;
  product?: string;
  mitraId?: string;
  submitra?: string;
  loketId?: string;
  operatorId?: string;
  search?: string;
}

export interface RecapGroup {
  label: string;
  lembar: number;
  tagihan: number;
  admin: number;
  denda: number;
  fee: number;
  total: number;
}

export function moneyParts(input: { amount?: number; total?: number; tagihan?: number; admin?: number; denda?: number; period?: string; status?: string }) {
  const total = Math.round(Number(input.total ?? input.amount) || 0);
  const admin = Math.max(0, Math.round(Number(input.admin) || 0));
  const denda = Math.max(0, Math.round(Number(input.denda) || 0));
  const given = Math.round(Number(input.tagihan) || 0);
  const tagihan = given > 0 ? given : Math.max(0, total - admin - denda);
  const lembar = sheetCount(input.period || "", total, input.status || "success");
  return { lembar, tagihan, harga: tagihan, admin, denda, total, gap: tagihan + admin + denda - total };
}

export function jakartaDay(iso: string) {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return String(iso || "").slice(0, 10);
  return new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Jakarta", year: "numeric", month: "2-digit", day: "2-digit" }).format(date);
}

export function currentMonth() {
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}`;
}

export function todayLocal() {
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
}

function text(value: unknown) {
  return typeof value === "string" ? value.trim() : "";
}

export function normalizeLine(raw: Record<string, unknown>): ReportLine {
  const money = moneyParts({
    amount: Number(raw.total ?? raw.amount) || 0,
    tagihan: Number(raw.tagihan) || 0,
    admin: Number(raw.admin ?? raw.adminFee) || 0,
    denda: Number(raw.denda) || 0,
    period: text(raw.period),
    status: text(raw.status) || "success",
  });
  const productName = text(raw.productName || raw.product);
  const category = text(raw.category);
  const referenceNo = text(raw.referenceNo || raw.clientRef || raw.id);
  const switcherRef = text(raw.switcherRef || raw.providerReference || raw.sn);
  const qris = /qris/i.test(`${productName} ${category}`);
  return {
    id: text(raw.id),
    at: text(raw.at || raw.createdAt),
    status: text(raw.status) || "pending",
    picId: text(raw.picId),
    picName: text(raw.picName),
    loketId: text(raw.loketId),
    loketCode: text(raw.loketCode),
    loketName: text(raw.loketName),
    operatorId: text(raw.operatorId || raw.loketId),
    operatorCode: text(raw.operatorCode),
    origin: text(raw.origin),
    submitraName: text(raw.submitraName),
    submitraId: text(raw.submitraId) || null,
    mitraId: text(raw.mitraId) || null,
    superAdminId: text(raw.superAdminId) || null,
    referenceNo,
    switcherRef,
    qrisReference: text(raw.qrisReference) || (qris ? switcherRef || referenceNo : ""),
    productCode: text(raw.productCode) || category,
    productName,
    category,
    customerNumber: text(raw.customerNumber),
    customerName: text(raw.customerName),
    period: text(raw.period),
    token: text(raw.token),
    fee: Math.max(0, Math.round(Number(raw.fee) || 0)),
    ...money,
  };
}

export function withDirectory(lines: ReportLine[], profiles: Profile[]) {
  return lines.map((line) => {
    const owners = networkOwners(line.loketId || line.operatorId, profiles);
    const loket = owners.account;
    const pic = owners.mitra || owners.submitra;
    return {
      ...line,
      picId: line.picId || pic?.username || (pic ? pic.id.slice(0, 8) : ""),
      picName: line.picName || (pic ? profileLabel(pic) : ""),
      loketCode: line.loketCode || loket?.loket_code || "",
      loketName: line.loketName || (loket ? profileLabel(loket) : line.loketName),
      operatorCode: line.operatorCode || loket?.username || loket?.loket_code || "",
      origin: line.origin,
      submitraName: line.submitraName || (owners.submitra ? profileLabel(owners.submitra) : ""),
      mitraId: line.mitraId || owners.mitra?.id || null,
      submitraId: line.submitraId || owners.submitra?.id || null,
    };
  });
}

function named(line: ReportLine, value: string) {
  if (!value || value === "semua") return true;
  if (/^[0-9a-f-]{36}$/i.test(value)) return line.mitraId === value || line.submitraId === value || line.loketId === value || line.operatorId === value;
  const blob = `${line.picName} ${line.loketName} ${line.loketCode} ${line.operatorCode}`.toLowerCase();
  return blob.includes(value.toLowerCase());
}

function inScope(line: ReportLine, mitraId: string, loketId: string, operatorId = "semua", submitra = "semua") {
  if (mitraId !== "semua" && line.mitraId !== mitraId && line.loketId !== mitraId) return false;
  if (!named(line, submitra)) return false;
  if (loketId !== "semua" && line.loketId !== loketId && !named(line, loketId)) return false;
  if (operatorId !== "semua" && line.operatorId !== operatorId && line.loketId !== operatorId && !named(line, operatorId)) return false;
  return true;
}

function inPeriod(line: ReportLine, query: RecapQuery) {
  const day = jakartaDay(line.at);
  if (query.period === "bulan") return !query.month || day.startsWith(query.month);
  if (query.period === "hari") return !query.day || day === query.day;
  if (query.from && day < query.from) return false;
  if (query.to && day > query.to) return false;
  return true;
}

export function recapLines(lines: ReportLine[], query: RecapQuery) {
  const product = query.product.trim().toLowerCase();
  return lines.filter((line) => {
    if (line.status !== "success") return false;
    if (!inScope(line, query.mitraId, query.loketId, "semua", query.submitra)) return false;
    if (!inPeriod(line, query)) return false;
    if (product && !`${line.productName} ${line.productCode} ${line.category}`.toLowerCase().includes(product)) return false;
    return true;
  });
}

export function detailLines(lines: ReportLine[], query: DetailQuery) {
  const product = query.product.trim().toLowerCase();
  const search = query.search.trim().toLowerCase();
  return lines.filter((line) => {
    if (query.status !== "semua" && line.status !== query.status) return false;
    if (!inScope(line, query.mitraId, query.loketId, query.operatorId, query.submitra)) return false;
    const day = jakartaDay(line.at);
    if (query.from && day < query.from) return false;
    if (query.to && day > query.to) return false;
    if (product && !`${line.productName} ${line.productCode}`.toLowerCase().includes(product)) return false;
    if (!search) return true;
    const blob = [
      line.picId, line.picName, line.loketCode, line.loketName, line.operatorCode, line.origin,
      line.referenceNo, line.switcherRef, line.qrisReference, line.productCode, line.productName,
      line.customerNumber, line.customerName, line.period, line.token, line.status,
    ].join(" ").toLowerCase();
    return blob.includes(search);
  });
}

export function summarize(lines: ReportLine[]): ReportSummary {
  const loket = new Set<string>();
  const summary: ReportSummary = { lembar: 0, nominal: 0, loket: 0, tagihan: 0, admin: 0, denda: 0, fee: 0, gap: 0 };
  for (const line of lines) {
    summary.lembar += line.lembar;
    summary.nominal += line.total;
    summary.tagihan += line.tagihan;
    summary.admin += line.admin;
    summary.denda += line.denda;
    summary.fee += line.fee;
    if (line.gap !== 0) summary.gap += 1;
    if (line.loketId) loket.add(line.loketId);
  }
  summary.loket = loket.size;
  return summary;
}

export function groupLines(lines: ReportLine[], mode: "tanggal" | "loket" | "layanan" | "petugas"): RecapGroup[] {
  const grouped = new Map<string, RecapGroup>();
  for (const line of lines) {
    const key = mode === "tanggal"
      ? jakartaDay(line.at)
      : mode === "loket"
        ? line.loketId || line.loketName
        : mode === "petugas"
          ? line.operatorId || line.operatorCode || line.loketId
          : line.category || "lainnya";
    const label = mode === "tanggal"
      ? key
      : mode === "loket"
        ? [line.loketCode, line.loketName, line.submitraName, line.picName].filter(Boolean).join(" · ") || "Loket"
        : mode === "petugas"
          ? [line.operatorCode, line.origin, line.loketCode || line.loketName, line.submitraName, line.picName].filter(Boolean).join(" · ") || "Petugas"
          : line.category || "Lainnya";
    const current = grouped.get(key) ?? { label, lembar: 0, tagihan: 0, admin: 0, denda: 0, fee: 0, total: 0 };
    current.lembar += line.lembar;
    current.tagihan += line.tagihan;
    current.admin += line.admin;
    current.denda += line.denda;
    current.fee += line.fee;
    current.total += line.total;
    grouped.set(key, current);
  }
  return [...grouped.values()].sort((a, b) => a.label.localeCompare(b.label, "id"));
}

export function downloadCsv(filename: string, headers: string[], rows: Array<Array<string | number>>) {
  const escape = (value: string | number) => `"${String(value).replace(/"/g, "\"\"")}"`;
  const body = [headers, ...rows].map((row) => row.map(escape).join(",")).join("\r\n");
  const blob = new Blob([`\uFEFF${body}`], { type: "text/csv;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  link.click();
  URL.revokeObjectURL(url);
}

export function useReportLines(fetchQuery?: ReportFetch) {
  const [lines, setLines] = useState<ReportLine[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [attempt, setAttempt] = useState(0);
  const key = JSON.stringify(fetchQuery ?? {});

  useEffect(() => {
    let stop = false;
    const load = async () => {
      try {
        const query = JSON.parse(key) as ReportFetch;
        const params = new URLSearchParams();
        if (query.from) params.set("from", query.from);
        if (query.to) params.set("to", query.to);
        if (query.status) params.set("status", query.status);
        if (query.product) params.set("product", query.product);
        if (query.mitraId && query.mitraId !== "semua") params.set("mitraId", query.mitraId);
        if (query.submitra && query.submitra !== "semua") params.set("submitra", query.submitra);
        if (query.loketId && query.loketId !== "semua") params.set("loketId", query.loketId);
        if (query.operatorId && query.operatorId !== "semua") params.set("operatorId", query.operatorId);
        if (query.search) params.set("search", query.search);
        const session = await supabase.auth.getSession();
        const headers = { Authorization: `Bearer ${session.data.session?.access_token ?? ""}` };
        const response = await fetch(apiUrl(`/api/reporting?${params.toString()}`), { headers });
        const body = response.ok ? await response.json().catch(() => null) : await response.json().catch(() => null);
        if (stop) return;
        if (response.ok && Array.isArray(body?.lines)) {
          setLines((body.lines as Record<string, unknown>[]).map(normalizeLine));
          setError(typeof body?.notice === "string" ? body.notice : "");
          setLoading(false);
          return;
        }
        setLines([]);
        setError(typeof body?.error === "string" ? body.error : "Laporan transaksi belum dapat dibaca.");
        setLoading(false);
      } catch {
        if (stop) return;
        setError("Server transaksi tidak dapat dihubungi. Periksa koneksi, lalu coba lagi.");
        setLoading(false);
      }
    };
    load();
    const timer = window.setInterval(load, 20_000);
    return () => {
      stop = true;
      window.clearInterval(timer);
    };
  }, [key, attempt]);

  return { lines, loading, error, reload: () => setAttempt((value) => value + 1) };
}
