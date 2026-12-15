import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { supabase } from "@/lib/supabase";
import { holdScreenLock, useAuth } from "@/lib/auth";
import { useLoketRefresh } from "@/components/layout/LoketShell";
import { Button } from "@/components/ui/Button";
import { Field, Input, Select } from "@/components/ui/Form";
import { finiteNumber, formatRupiah, formatWaktu } from "@/lib/format";
import { ADMIN_BANK_EVENT, ADMIN_FEES, BILLER_ADMIN, loadPlnAdmin, lockedPrepaidAdmin, savePlnAdmin } from "@/lib/adminBank";
import { BILLER_CATEGORIES, faceValue, findCatalogItem, productsFor } from "@/lib/billerCatalog";
import { applyGroupAdmin, expandBillRows, payGroups } from "@/lib/billQueue";
import { keepMeter, meterReading } from "@/lib/meterReading";
import { fittedSlipLines, loadPrinterSettings, officerMark, officialSlipLines, printReceipts, printsDirect, savedThermalPrinter, shareReceiptJpg, type ReceiptBill } from "@/lib/printer";
import { apiUrl, NETWORK_HINT, operatorMessage } from "@/lib/apiBase";
import { peekLoketSales, rememberLoketSales } from "@/lib/loketSalesCache";
import { PAY_CONNECT_MS, PENDING_HOLD_MS, STATUS_PROBE_MS } from "@/lib/pendingWindow";

const CATEGORIES = BILLER_CATEGORIES;
const BPJS_MONTHS = Array.from({ length: 12 }, (_, index) => String(index + 1).padStart(2, "0"));
const TAX_YEARS = Array.from({ length: new Date().getFullYear() - 2017 }, (_, index) => String(2019 + index));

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
  sn?: string;
  clientRef?: string;
  profit?: number;
  providerCost?: number;
  loketCode?: string;
  loketName?: string;
  operatorName?: string;
  origin?: string;
  status: string;
  createdAt: string;
}

interface BillMonth {
  period: string;
  amount: number | null;
  denda: number | null;
}

interface CartRow {
  key: string;
  payKey: string;
  category: string;
  product: string;
  customerId: string;
  name: string;
  period: string;
  meter: string;
  meterNumber?: string;
  idpel?: string;
  kwh?: string;
  detail?: string;
  stand?: string;
  tarif?: string;
  daya?: string;
  amount: number;
  denda: number;
  collfee: number;
  providerCost: number;
  providerRef?: string;
  provider?: string;
  sku?: string;
}

async function authHeader() {
  const session = await supabase.auth.getSession();
  return { Authorization: `Bearer ${session.data.session?.access_token ?? ""}`, "Content-Type": "application/json" };
}

async function postJson(path: string, payload: unknown, ms: number) {
  const controller = new AbortController();
  const timer = window.setTimeout(() => controller.abort(), ms);
  try {
    return await fetch(apiUrl(path), {
      method: "POST",
      headers: await authHeader(),
      body: JSON.stringify(payload),
      signal: controller.signal,
    });
  } catch (error) {
    throw new Error(operatorMessage(error));
  } finally {
    window.clearTimeout(timer);
  }
}

function shownName(value: unknown) {
  const name = String(value ?? "").trim();
  if (!name || /^pelanggan(\s+\d+)?$/i.test(name)) return "";
  return name;
}

function plainName(value: string) {
  const name = shownName(value);
  return name && !name.includes("*") ? name : "";
}

function idKey(value: string) {
  return value.toLowerCase().replace(/[^a-z0-9]/g, "");
}

function sameCustomer(left: string, right: string) {
  const a = idKey(left);
  const b = idKey(right);
  return a.length >= 4 && a === b;
}

function firstPlain(names: string[]) {
  return names.map(plainName).find(Boolean) || "";
}

function entryNumber(entry: object) {
  const record = entry as Record<string, unknown>;
  return String(record.number || record.customerNumber || record.customer_number || record.customerId || record.custId || record.idpel || record.no || "");
}

function entryName(entry: object) {
  const record = entry as Record<string, unknown>;
  return String(record.name || record.customerName || record.customer_name || record.nama || "");
}

function namesFromGroups(customerId: string, groups: unknown) {
  if (!Array.isArray(groups)) return "";
  const found: string[] = [];
  for (const group of groups) {
    if (!group || typeof group !== "object") continue;
    const record = group as { members?: object[]; bills?: object[] };
    for (const member of record.members ?? []) if (sameCustomer(entryNumber(member), customerId)) found.push(entryName(member));
    for (const bill of record.bills ?? []) if (sameCustomer(entryNumber(bill), customerId)) found.push(entryName(bill));
  }
  return firstPlain(found);
}

function kolektifName(userId: string, customerId: string) {
  if (!customerId) return "";
  const keys = userId ? [`mentari-kolektif:${userId}`] : [];
  for (let index = 0; index < localStorage.length; index += 1) {
    const key = localStorage.key(index) || "";
    if (key.startsWith("mentari-kolektif:") && !keys.includes(key)) keys.push(key);
  }
  for (const key of keys) {
    try {
      const raw = localStorage.getItem(key);
      if (!raw) continue;
      const parsed = JSON.parse(raw) as { rows?: unknown };
      const name = namesFromGroups(customerId, parsed.rows);
      if (name) return name;
    } catch {
      continue;
    }
  }
  return "";
}

async function savedCustomerName(customerId: string) {
  const session = await supabase.auth.getSession();
  return namesFromGroups(customerId, session.data.session?.user?.user_metadata?.collectives);
}

function loketWalletBlocked(error: string) {
  return /saldo utama tidak cukup|dompet dibekukan|fee internal tidak cukup|^saldo tidak cukup\.?$/i.test(error.trim());
}

function customerLabel(customerId: string, digiName: string, history: Sale[], userId: string, saved = "") {
  const provider = shownName(digiName);
  if (provider) return provider;
  const past = history.find((sale) => sameCustomer(sale.customerNumber, customerId) && plainName(sale.customerName));
  return plainName(past?.customerName || "") || kolektifName(userId, customerId) || plainName(saved) || "—";
}

function prepaidAmount(category: string, product: string, quoted: number) {
  const listed = findCatalogItem(category, product);
  if (listed?.kind !== "prepaid") return quoted;
  const face = faceValue(listed.label) || faceValue(product);
  return face > 0 ? face : quoted;
}

function meterOf(period: string) {
  const part = period.split("·").map((item) => item.trim()).find((item) => /VA\b|\//.test(item)) || "";
  return part;
}

function periodLine(meter: string, period: string) {
  const months = period.split("·").map((item) => item.trim()).filter((item) => item && item !== meter && !/^\d+\s+lembar$/i.test(item));
  const month = months.join(", ");
  if (meter && month) return `${meter} - ${month}`;
  return meter || month || period;
}

const MONTH_INDEX: Record<string, string> = {
  januari: "01", februari: "02", maret: "03", april: "04", mei: "05", juni: "06",
  juli: "07", agustus: "08", september: "09", oktober: "10", november: "11", desember: "12",
};

function queueTokens(period: string): string[] {
  const tokens = canonicalPeriods(period);
  return tokens.length > 0 ? tokens : ["tanpa-periode"];
}

function paymentLabel(status: string) {
  if (status === "success") return "Sukses";
  if (status === "failed" || status === "refunded" || status === "simulated") return "Gagal";
  return "Pending";
}

function isSettled(status: string) {
  return status === "success" || status === "failed" || status === "refunded";
}

function isPaid(status: string) {
  return status === "success";
}

function officerOf(profile: { username?: string | null; full_name?: string | null; loket_code?: string | null } | null | undefined) {
  return officerMark(profile);
}

function tokenReadyBill(bill: ReceiptBill) {
  const prepaid = /\bpln\b/i.test(bill.product) && /token|prabayar|prepaid/i.test(bill.product);
  if (!prepaid) return true;
  const digits = (bill.sn || "").replace(/\D/g, "");
  return digits.length >= 16 && digits.length <= 24;
}

function groupMoney(group: { amount: number; denda: number; admin: number; collfee: number; total: number }[]) {
  const amount = group.reduce((sum, row) => sum + finiteNumber(row.total), 0);
  const tagihan = group.reduce((sum, row) => sum + finiteNumber(row.amount), 0);
  const denda = group.reduce((sum, row) => sum + finiteNumber(row.denda), 0);
  const collfee = group.reduce((sum, row) => sum + finiteNumber(row.collfee), 0);
  return {
    amount,
    tagihan,
    denda,
    admin: Math.max(0, amount - tagihan - denda),
    collfee,
  };
}

function asSale(value: unknown, fallback: { category: string; product: string; customerId: string; name: string; period: string; amount: number; tagihan: number; denda: number; admin: number; collfee: number; payKey: string; stand?: string; tarif?: string; daya?: string }, status: string): Sale | null {
  if (!value || typeof value !== "object") return null;
  const row = value as Partial<Sale>;
  const id = String(row.id || row.clientRef || fallback.payKey || "");
  if (!id) return null;
  return {
    id,
    category: String(row.category || fallback.category),
    product: String(row.product || `${fallback.category} ${fallback.product}`),
    customerNumber: String(row.customerNumber || fallback.customerId),
    customerName: String(row.customerName || fallback.name || ""),
    amount: finiteNumber(row.amount, fallback.amount),
    tagihan: finiteNumber(row.tagihan, fallback.tagihan),
    denda: finiteNumber(row.denda, fallback.denda),
    adminFee: finiteNumber(row.adminFee, fallback.admin),
    collfee: finiteNumber(row.collfee, fallback.collfee),
    period: String(row.period || fallback.period || ""),
    ...keepMeter(meterReading(row), { tarif: fallback.tarif, daya: fallback.daya, stand: fallback.stand }),
    idpel: String(row.idpel || ""),
    meterNumber: String(row.meterNumber || row.meterSerial || ""),
    meterSerial: String(row.meterSerial || ""),
    kwh: String(row.kwh || ""),
    detail: String(row.detail || row.rawResponse || ""),
    sn: String(row.sn || ""),
    clientRef: String(row.clientRef || fallback.payKey),
    profit: finiteNumber(row.profit, 0),
    providerCost: finiteNumber(row.providerCost, 0),
    status: String(row.status || status),
    createdAt: String(row.createdAt || new Date().toISOString()),
  };
}

function receiptOf(sale: Sale, name: string): ReceiptBill {
  const admin = finiteNumber(sale.adminFee, 0);
  const denda = finiteNumber(sale.denda, 0);
  const amount = finiteNumber(sale.amount, 0);
  const meter = keepMeter({ tarif: sale.tarif, daya: sale.daya, stand: sale.stand }, meterReading(sale));
  return {
    id: sale.customerNumber,
    idpel: sale.idpel || "",
    meter: sale.meterNumber || sale.meterSerial || "",
    kwh: sale.kwh || "",
    detail: [sale.detail, sale.rawResponse].filter(Boolean).join("\n"),
    name: name && name !== "—" ? name : (sale.customerName || "—"),
    product: sale.product,
    period: sale.period || "",
    tarif: meter.tarif,
    daya: meter.daya,
    stand: meter.stand,
    tagihan: finiteNumber(sale.tagihan, Math.max(0, amount - admin - denda)),
    admin,
    denda,
    total: amount,
    sn: sale.sn || "",
    ref: sale.clientRef || "",
    at: sale.createdAt,
  };
}

function canonicalPeriods(period: string): string[] {
  const packed = period.replace(/\D/g, "").match(/20\d{2}(?:0[1-9]|1[0-2])/g);
  if (packed && packed.length > 0) return packed;
  const found: string[] = [];
  const pattern = /(januari|februari|maret|april|mei|juni|juli|agustus|september|oktober|november|desember)\s+(20\d{2})/gi;
  for (const match of period.matchAll(pattern)) {
    const month = MONTH_INDEX[match[1].toLowerCase()];
    if (month) found.push(`${match[2]}${month}`);
  }
  if (found.length > 0) return found;
  const raw = period.trim().toLowerCase();
  return raw ? [raw] : [];
}

function mergeInquiry(current: CartRow[], built: CartRow[], category: string, customer: string) {
  const same = (row: CartRow) => row.category === category && sameCustomer(row.customerId, customer);
  const existing = current.filter(same);
  if (built.length === 0) return { next: current, added: [] as CartRow[] };
  if (existing.length === 0) return { next: [...current, ...built], added: built };
  const incoming = [...new Set(built.flatMap((row) => queueTokens(row.period)))];
  const queued = [...new Set(existing.flatMap((row) => queueTokens(row.period)))];
  const missing = incoming.filter((token) => !queued.includes(token));
  const combined = existing.some((row) => queueTokens(row.period).length > 1);
  const incomingSplit = built.length > 1;
  if (missing.length === 0 && (!combined || !incomingSplit)) return { next: current, added: [] as CartRow[] };
  const covered = new Set(incoming);
  const kept = current.filter((row) => !same(row) || !queueTokens(row.period).some((token) => covered.has(token)));
  return { next: [...kept, ...built], added: built };
}

function billMonths(value: unknown): BillMonth[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((row) => {
    if (!row || typeof row !== "object") return [];
    const record = row as Record<string, unknown>;
    const period = String(record.period ?? "").trim();
    const amount = record.amount === null || record.amount === undefined || record.amount === "" ? null : Number(record.amount);
    const denda = record.denda === null || record.denda === undefined || record.denda === "" ? null : Number(record.denda);
    if (!period && amount === null && denda === null) return [];
    return [{ period, amount: typeof amount === "number" && Number.isFinite(amount) ? amount : null, denda: typeof denda === "number" && Number.isFinite(denda) ? denda : null }];
  });
}

function columnWidth(head: string) {
  if (head === "No") return "2.5rem";
  if (head === "Produk") return "13.5rem";
  if (head === "Cust.ID") return "9.75rem";
  if (head === "Nama") return "16%";
  if (head === "Periode") return "15.5rem";
  if (head === "Tagihan" || head === "Tot. Tagihan") return "8.5rem";
  if (head === "Denda") return "5.25rem";
  if (head === "Admin Bank") return "6rem";
  if (head === "Collfee") return "5rem";
  return undefined;
}

function headClass(head: string) {
  if (head === "No") return "px-1 text-center";
  if (head === "Tot. Tagihan" || head === "Tagihan" || head === "Denda" || head === "Admin Bank" || head === "Collfee") return "px-3 text-right";
  return "px-2";
}

function priceRows(rows: CartRow[], admin: number) {
  return applyGroupAdmin(rows, admin);
}

function AreaPicker({ value, options, onChange }: { value: string; options: string[]; onChange: (value: string) => void }) {
  const box = useRef<HTMLDivElement>(null);
  const [query, setQuery] = useState(value);
  const [open, setOpen] = useState(false);
  const [place, setPlace] = useState({ top: 0, left: 0, width: 280 });
  useEffect(() => setQuery(value), [value]);
  useEffect(() => {
    if (!open) return;
    const placeMenu = () => {
      const rect = box.current?.getBoundingClientRect();
      if (!rect) return;
      const width = Math.max(rect.width, 280);
      const left = Math.min(rect.left, window.innerWidth - width - 12);
      setPlace({ top: rect.bottom + 4, left: Math.max(8, left), width });
    };
    placeMenu();
    window.addEventListener("resize", placeMenu);
    window.addEventListener("scroll", placeMenu, true);
    return () => {
      window.removeEventListener("resize", placeMenu);
      window.removeEventListener("scroll", placeMenu, true);
    };
  }, [open]);
  const needle = query.trim().toLowerCase();
  const showAll = needle.length === 0 || query === value;
  const matches = showAll ? options : options.filter((area) => area.toLowerCase().includes(needle));
  return (
    <div ref={box} className="relative">
      <Input
        value={query}
        onChange={(event) => {
          const next = event.target.value;
          setQuery(next);
          setOpen(true);
          const exact = options.find((area) => area.toLowerCase() === next.trim().toLowerCase());
          if (exact) onChange(exact);
        }}
        onFocus={() => setOpen(true)}
        onBlur={() => {
          const exact = options.find((area) => area.toLowerCase() === query.trim().toLowerCase());
          if (exact) onChange(exact);
          else setQuery(value);
          window.setTimeout(() => setOpen(false), 160);
        }}
        placeholder="Ketik kota, contoh Sragen"
        aria-expanded={open}
      />
      {open && createPortal(
        <ul
          className="fixed z-50 max-h-72 overflow-auto rounded-lg border border-slate-200 bg-white py-1 shadow-lg"
          style={{ top: place.top, left: place.left, width: place.width }}
        >
          {matches.map((area) => (
            <li key={area}>
              <button type="button" className="block w-full whitespace-normal break-words px-3 py-2 text-left text-sm leading-5 text-slate-800 hover:bg-amber-50" onMouseDown={(event) => { event.preventDefault(); onChange(area); setQuery(area); setOpen(false); }}>{area}</button>
            </li>
          ))}
          {matches.length === 0 && <li className="px-3 py-2 text-sm text-slate-400">Wilayah tidak ditemukan.</li>}
        </ul>,
        document.body,
      )}
    </div>
  );
}

export function LoketTransaksiPage() {
  const { profile } = useAuth();
  const { tick, requestRefresh, loketCode, beginProcess, endProcess } = useLoketRefresh();
  const [category, setCategory] = useState(CATEGORIES[0]);
  const [mode, setMode] = useState<"bayar" | "cetak">("bayar");
  const [product, setProduct] = useState(productsFor(CATEGORIES[0])[0]);
  const [adminFee, setAdminFee] = useState(loadPlnAdmin);
  const [months, setMonths] = useState("01");
  const [taxYear, setTaxYear] = useState(String(new Date().getFullYear()));
  const [number, setNumber] = useState("");
  const [cart, setCart] = useState<CartRow[]>([]);
  const [paidPhone, setPaidPhone] = useState<ReceiptBill[]>([]);
  const [phoneOutcome, setPhoneOutcome] = useState<{ tone: "ok" | "wait" | "bad"; title: string; detail: string } | null>(null);
  const [sales, setSales] = useState<Sale[]>([]);
  const [storedGroups, setStoredGroups] = useState<unknown[]>([]);
  const [reprintId, setReprintId] = useState("");
  const [reprintDate, setReprintDate] = useState("");
  const [reprintProduct, setReprintProduct] = useState("");
  const [reprintHits, setReprintHits] = useState<Sale[]>([]);
  const [error, setError] = useState("");
  const [loadError, setLoadError] = useState("");
  const [salesAttempt, setSalesAttempt] = useState(0);
  const [busy, setBusy] = useState(false);
  const [checking, setChecking] = useState(false);
  const [syncingUi, setSyncingUi] = useState(false);
  const [statusUi, setStatusUi] = useState(false);
  const [pendingRef, setPendingRef] = useState("");
  const [payLeft, setPayLeft] = useState(0);
  const payUntil = useRef(0);
  useEffect(() => {
    if (!busy) {
      setPayLeft(0);
      return;
    }
    const tickWait = () => setPayLeft(Math.max(0, Math.ceil((payUntil.current - Date.now()) / 1000)));
    tickWait();
    const timer = window.setInterval(tickWait, 500);
    return () => window.clearInterval(timer);
  }, [busy]);
  const draftRef = useRef(0);
  const inquiring = useRef(false);
  const paying = useRef(false);
  const statusBusy = useRef(false);
  const syncing = useRef(false);
  const printedRefs = useRef(new Set<string>());
  const salesRef = useRef<Sale[]>([]);
  const loketName = profile?.full_name || profile?.username || "Loket";
  const productLabel = category === "PDAM" || category === "Pajak PBB" ? "Wilayah" : "Produk";
  const idLabel = category === "BPJS" ? "Nomor VA" : category === "Pulsa" || category === "Paket Data" || category === "SMS & Telpon" || category === "Masa Aktif" || category === "by.U" ? "Nomor HP" : category === "Games" ? "User ID" : category === "E-Money" ? "Nomor Akun" : "Customer ID";
  const choices = productsFor(category);
  const choiceKey = choices.join("|");
  useEffect(() => {
    if (choices.length > 0 && !choices.includes(product)) setProduct(choices[0]);
  }, [choiceKey]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    const saved = sessionStorage.getItem("mentari-phone-category");
    if (!saved || !CATEGORIES.includes(saved)) return;
    sessionStorage.removeItem("mentari-phone-category");
    setCategory(saved);
    setProduct(productsFor(saved)[0] ?? "");
  }, []);
  useEffect(() => {
    const sync = () => setAdminFee(loadPlnAdmin());
    window.addEventListener(ADMIN_BANK_EVENT, sync);
    window.addEventListener("storage", sync);
    return () => {
      window.removeEventListener(ADMIN_BANK_EVENT, sync);
      window.removeEventListener("storage", sync);
    };
  }, []);
  const lockedAdmin = category === "PLN" ? lockedPrepaidAdmin(product) : null;
  const appliedAdmin = lockedAdmin ?? (category === "PLN" ? adminFee : (BILLER_ADMIN[category] ?? 0));
  const columns = ["No", "Produk", "Cust.ID", "Nama", "Periode", "Tot. Tagihan", "Tagihan", "Denda", "Admin Bank", "Collfee"];

  const clearDraft = () => {
    draftRef.current += 1;
    setCart([]);
    setNumber("");
    setError("");
    setReprintId("");
    setReprintDate("");
    setReprintHits([]);
    setMonths("01");
    setTaxYear(String(new Date().getFullYear()));
    setPendingRef("");
    setBusy(false);
  };

  const openCategory = (item: string) => {
    if (item === category) return;
    clearDraft();
    setCategory(item);
    setProduct(productsFor(item)[0] ?? "");
    setMode("bayar");
  };

  const changeProduct = (next: string) => {
    if (next === product) return;
    clearDraft();
    setProduct(next);
  };

  const openMode = (next: "bayar" | "cetak") => {
    if (next === mode) return;
    clearDraft();
    setMode(next);
  };

  useEffect(() => {
    let active = true;
    const cached = peekLoketSales<Sale>();
    if (cached?.length && salesRef.current.length === 0) {
      setSales(cached);
      salesRef.current = cached;
    }
    const gen = beginProcess();
    (async () => {
      try {
        const response = await fetch(apiUrl("/api/loket-sales"), { headers: await authHeader() });
        const body = response.ok ? await response.json() : { sales: [] };
        if (!active) return;
        const loaded = (body.sales ?? []) as Sale[];
        const merged = loaded.map((row) => {
          const local = salesRef.current.find((sale) => sale.id === row.id || (sale.clientRef && sale.clientRef === row.clientRef));
          if (!local || !isPaid(local.status) || isPaid(row.status)) return { ...row, sn: row.sn || local?.sn || "" };
          return { ...row, ...local, status: local.status, sn: local.sn || row.sn || "" };
        });
        setSales(merged);
        salesRef.current = merged;
        rememberLoketSales(merged);
        setLoadError("");
        if (loaded.some((sale) => sale.status === "pending" || sale.status === "failed")) void syncStatus(false);
        setPendingRef((current) => {
          const match = loaded.find((sale) => sale.clientRef === current);
          if (match) return match.status === "pending" ? current : "";
          const open = loaded.find((sale) => sale.status === "pending" && sale.clientRef);
          return open?.clientRef || "";
        });
      } catch {
        if (active) setLoadError(NETWORK_HINT);
      } finally {
        if (active) endProcess(gen);
      }
    })();
    return () => { active = false; endProcess(gen); };
  }, [tick, salesAttempt]);

  useEffect(() => {
    let active = true;
    void supabase.auth.getSession().then(({ data }) => {
      const groups = data.session?.user?.user_metadata?.collectives;
      if (active) setStoredGroups(Array.isArray(groups) ? groups : []);
    }).catch(() => undefined);
    return () => { active = false; };
  }, [profile?.id, tick]);

  const rows = priceRows(cart.filter((row) => row.category === category), appliedAdmin);
  const total = rows.reduce((sum, row) => sum + row.total, 0);
  const checkReprint = () => {
    if (!reprintId.trim() && !reprintDate && !reprintProduct.trim()) {
      setError("Isi Customer ID, tanggal, atau produk.");
      setReprintHits([]);
      return;
    }
    setError("");
    setReprintHits(sales.filter((sale) => {
      if (sale.status !== "success") return false;
      if (reprintId.trim() && !`${sale.customerNumber} ${sale.clientRef || ""}`.toLowerCase().includes(reprintId.trim().toLowerCase())) return false;
      if (reprintDate && !sale.createdAt.slice(0, 10).startsWith(reprintDate)) return false;
      if (reprintProduct.trim() && !`${sale.category} ${sale.product}`.toLowerCase().includes(reprintProduct.trim().toLowerCase())) return false;
      return true;
    }));
  };
  const printSale = (sale: Sale) => {
    const printer = loadPrinterSettings(loketCode);
    printReceipts(printer, [{ ...receiptOf(sale, customerLabel(sale.customerNumber, sale.customerName, sales, profile?.id || "", namesFromGroups(sale.customerNumber, storedGroups))), officer: officerOf(profile) }], `${loketCode} - ${loketName}`);
  };

  const lookup = async () => {
    if (inquiring.current || paying.current) return;
    const generation = draftRef.current;
    const activeCategory = category;
    const activeProduct = product;
    const customer = number.trim();
    if (customer.length < 4) {
      setError("Nomor pelanggan terlalu pendek.");
      return;
    }
    inquiring.current = true;
    setChecking(true);
    setError("");
    const releaseIdle = holdScreenLock();
    try {
    let response: Response;
    try {
      response = await fetch(apiUrl("/api/biller/inquiry"), {
      method: "POST",
      headers: await authHeader(),
      body: JSON.stringify({ mode: "h2h", channel: "h2h", category: activeCategory, product: activeProduct, customerNumber: customer, adminFee: appliedAdmin, months, taxYear }),
    });
    } catch {
      if (draftRef.current === generation) setError(NETWORK_HINT);
      inquiring.current = false;
      setChecking(false);
      return;
    }
    if (draftRef.current !== generation) {
      inquiring.current = false;
      setChecking(false);
      return;
    }
    const body = await response.json().catch(() => ({}));
    const bill = body.bill as { customerName?: string; period?: string; amount?: number; denda?: number; adminFee?: number; collfee?: number; total?: number; lines?: unknown; stand?: string; tarif?: string; daya?: string; meterNumber?: string; idpel?: string; kwh?: string; receipt?: string; serial?: string; provider?: string } | undefined;
    if (body.statusText === "paid") {
      setError(body.message || "Tagihan sudah lunas.");
      inquiring.current = false;
      setChecking(false);
      return;
    }
    if (!response.ok || !bill) {
      setError(body.error || body.message || "Tagihan tidak ditemukan.");
      inquiring.current = false;
      setChecking(false);
      return;
    }
    const saved = await savedCustomerName(customer);
    if (draftRef.current !== generation) {
      inquiring.current = false;
      setChecking(false);
      return;
    }
    const name = customerLabel(customer, String(bill.customerName || ""), sales, profile?.id || "", saved || namesFromGroups(customer, storedGroups));
    const refId = typeof body.providerRef === "string" && body.providerRef ? body.providerRef : crypto.randomUUID();
    const sku = typeof body.buyerSkuCode === "string" ? body.buyerSkuCode : "";
    const providerCost = Number((bill as { providerCost?: number }).providerCost) || 0;
    const monthLines = billMonths(bill.lines);
    const meter = meterOf(bill.period || "");
    const baseAmount = prepaidAmount(activeCategory, activeProduct, Number(bill.amount) || 0);
    const slices = expandBillRows({
      period: [bill.period || "", ...monthLines.map((line) => line.period)].filter(Boolean).join(" · "),
      lines: monthLines,
      amount: baseAmount,
      denda: Number(bill.denda) || 0,
      collfee: Number(bill.collfee) || 0,
    });
    const read = keepMeter({ tarif: bill.tarif, daya: bill.daya, stand: bill.stand }, meterReading(bill));
    const lineText = monthLines.map((line) => [line.period, line.amount != null ? formatRupiah(line.amount) : ""].filter(Boolean).join(" ")).join(" · ");
    const shared = { payKey: refId, providerRef: refId, provider: String(body.provider || body.billerUsed || bill.provider || ""), sku, category: activeCategory, product: activeProduct, customerId: customer, name, meter, meterNumber: String(bill.meterNumber || ""), idpel: String(bill.idpel || ""), kwh: String(bill.kwh || ""), detail: [bill.receipt, bill.serial, lineText].filter(Boolean).join("\n"), stand: read.stand, tarif: read.tarif, daya: read.daya, providerCost };
    const built: CartRow[] = slices.map((slice, index) => ({
      ...shared,
      key: `${refId}:${canonicalPeriods(slice.period).join("-") || index}`,
      period: slice.period,
      amount: slice.amount,
      denda: slice.denda,
      collfee: slice.collfee,
      providerCost: index === 0 ? providerCost : 0,
    }));
    const merged = mergeInquiry(cart, built, activeCategory, customer);
    const added = merged.added;
    if (added.length > 0) setCart(merged.next);
    if (draftRef.current !== generation) {
      inquiring.current = false;
      setChecking(false);
      return;
    }
    if (added.length === 0) {
      const periodLabel = built.map((row) => row.period).filter(Boolean).join(", ") || "ini";
      setError(`Tagihan ${customer} periode ${periodLabel} sudah ada di antrean ${activeCategory}.`);
    } else {
      setError("");
      setNumber("");
    }
    inquiring.current = false;
    setChecking(false);
    } finally {
      releaseIdle();
    }
  };

  salesRef.current = sales;

  const rememberSale = (sale: Sale) => {
    salesRef.current = [sale, ...salesRef.current.filter((row) => row.id !== sale.id && (!sale.clientRef || row.clientRef !== sale.clientRef))];
    setSales(salesRef.current);
  };

  const tokenReady = (sale: Sale) => {
    const prepaid = /\bpln\b/i.test(`${sale.category} ${sale.product}`) && /token|prabayar|prepaid/i.test(`${sale.category} ${sale.product}`);
    if (!prepaid) return true;
    const digits = (sale.sn || "").replace(/\D/g, "");
    return digits.length >= 16 && digits.length <= 24;
  };

  const printPaid = (items: Sale[]) => {
    const fresh = items.filter((sale) => {
      const key = sale.clientRef || sale.id;
      if (!key || printedRefs.current.has(key) || !tokenReady(sale)) return false;
      printedRefs.current.add(key);
      return true;
    });
    if (fresh.length === 0) return true;
    const slips = fresh.map((sale) => receiptOf(sale, customerLabel(sale.customerNumber, sale.customerName, salesRef.current, profile?.id || "", namesFromGroups(sale.customerNumber, storedGroups))));
    const printer = loadPrinterSettings(loketCode);
    const opened = printReceipts(printer, slips, `${loketCode} - ${loketName}`);
    if (printsDirect(printer)) return opened;
    if (!opened) fresh.forEach((sale) => printedRefs.current.delete(sale.clientRef || sale.id));
    return opened;
  };

  const rememberPaid = (items: Sale[]) => {
    const bills = items.map((sale) => ({
      ...receiptOf(sale, customerLabel(sale.customerNumber, sale.customerName, salesRef.current, profile?.id || "", namesFromGroups(sale.customerNumber, storedGroups))),
      officer: officerOf(profile),
    }));
    setPaidPhone((current) => {
      const ids = new Set(bills.map((bill) => bill.ref || bill.id));
      return [...bills, ...current.filter((bill) => !ids.has(bill.ref || bill.id))];
    });
    setPhoneOutcome({ tone: "ok", title: "BERHASIL", detail: items.map((sale) => `${sale.product} · ${sale.customerNumber} · ${formatRupiah(sale.amount)}`).join("\n") });
    if (!document.documentElement.classList.contains("handset")) printPaid(items);
  };

  const syncStatus = async (announce: boolean) => {
    if (syncing.current || paying.current) return;
    syncing.current = true;
    if (announce) {
      setSyncingUi(true);
      setError("");
    }
    try {
      const openSale = salesRef.current.find((sale) => (sale.status === "pending" || sale.status === "failed") && sale.clientRef && (!pendingRef || sale.clientRef === pendingRef));
      const response = await postJson("/api/biller/sync", {
        clientRef: openSale?.clientRef || "",
        customerNumber: openSale?.customerNumber || "",
      }, 70_000);
      const body = await response.json().catch(() => ({})) as { error?: string; sales?: Sale[] };
      const incoming = Array.isArray(body.sales) ? body.sales : [];
      const queueMiss = /antrean sinkron/i.test(String(body.error || ""));
      if (incoming.length > 0) {
        const before = new Map(salesRef.current.map((sale) => [sale.id, sale.status]));
        const next = [
          ...incoming.filter((sale) => sale.status !== "simulated"),
          ...salesRef.current.filter((sale) => sale.status !== "simulated" && !incoming.some((row) => row.id === sale.id)),
        ];
        salesRef.current = next;
        setSales(next);
        const fresh = next.filter((sale) => sale.status === "success" && (before.get(sale.id) === "pending" || before.get(sale.id) === "failed"));
        const settledNow = next.some((sale) => {
          const previous = before.get(sale.id);
          return previous && previous !== sale.status && (sale.status === "success" || sale.status === "failed" || sale.status === "refunded");
        });
        if (fresh.length > 0) rememberPaid(fresh);
        else if (paying.current || queueMiss || !announce) {
          /* sinkron latar belakang tidak menghentikan pembayaran di antrean */
        } else if (!response.ok) setError(body.error || "Sinkron gagal. Saldo loket tidak berubah.");
        else if (!settledNow) setError("Tidak ada status yang berubah. Saldo loket tidak dipotong.");
        else setError("");
        if (!paying.current) setPendingRef(next.find((sale) => sale.status === "pending" && sale.clientRef)?.clientRef || "");
        if (announce || fresh.length > 0 || settledNow) requestRefresh();
        return;
      }
      if (announce && !paying.current && !queueMiss && !response.ok) setError(body.error || "Status belum tersinkron. Saldo loket tidak berubah.");
    } catch {
      if (announce && !paying.current) setError("Sinkronisasi status belum mendapat jawaban. Coba lagi.");
    } finally {
      syncing.current = false;
      if (announce) setSyncingUi(false);
    }
  };

  const syncStatusRef = useRef(syncStatus);
  syncStatusRef.current = syncStatus;
  useEffect(() => {
    const timer = window.setInterval(() => {
      if (paying.current || inquiring.current) return;
      void syncStatusRef.current(false);
    }, 25_000);
    return () => window.clearInterval(timer);
  }, []);

  const readStatus = async (clientRef: string, ms = STATUS_PROBE_MS) => {
    const response = await postJson("/api/biller/status", { clientRef }, ms);
    const body = await response.json().catch(() => ({})) as { error?: string; message?: string; statusText?: string; sale?: Partial<Sale> };
    return { response, body };
  };

  const pay = async () => {
    const generation = draftRef.current;
    if (rows.length === 0 || busy || paying.current || inquiring.current) return;
    paying.current = true;
    setBusy(true);
    setError("");
    let releaseIdle = () => {};
    const groups = payGroups(rows);
    const paid: Sale[] = [];
    const doneKeys = new Set<string>();
    let pendingKey = "";
    let stopped = "";
    let linkDown = false;
    const dropDone = () => {
      if (doneKeys.size === 0) return;
      setCart((current) => current.filter((row) => !doneKeys.has(row.payKey || row.providerRef || row.key)));
    };
    try {
    releaseIdle = holdScreenLock();
    for (const [payKey, group] of groups) {
      const first = group[0];
      const money = groupMoney(group);
      const period = group.map((row) => row.period).filter(Boolean).join(", ");
      const shown = customerLabel(first.customerId, first.name, salesRef.current, profile?.id || "", namesFromGroups(first.customerId, storedGroups));
      const fallback = {
        category: first.category,
        product: first.product,
        customerId: first.customerId,
        name: shown === "—" ? first.name : shown,
        period,
        stand: first.stand || "",
        tarif: first.tarif || "",
        daya: first.daya || "",
        amount: money.amount,
        tagihan: money.tagihan,
        denda: money.denda,
        admin: money.admin,
        collfee: money.collfee,
        payKey,
      };
      let response: Response | null = null;
      let body: { error?: string; statusText?: string; sale?: Partial<Sale> } = {};
      let heard = false;
      try {
        setPendingRef(payKey);
        payUntil.current = Date.now() + PAY_CONNECT_MS;
        response = await postJson("/api/loket-sales", {
          channel: "digiflazz",
          clientRef: payKey,
          providerRef: first.providerRef || payKey,
          provider: first.provider || "",
          billerUsed: first.provider || "",
          buyerSkuCode: first.sku,
          kind: findCatalogItem(first.category, first.product)?.kind || "",
          category: first.category,
          product: `${first.category} ${first.product}`,
          customerNumber: first.customerId,
          customerName: shown === "—" ? "" : shown,
          amount: money.amount,
          tagihan: money.tagihan,
          denda: money.denda,
          adminFee: money.admin,
          collfee: money.collfee,
          providerCost: Math.max(...group.map((row) => finiteNumber(row.providerCost))),
          period,
          stand: first.stand || "",
          tarif: first.tarif || "",
          daya: first.daya || "",
          loketName,
          origin: document.documentElement.classList.contains("handset") ? "HP" : window.loketDesktop ? "Desktop" : "Web",
        }, PAY_CONNECT_MS);
        body = await response.json().catch(() => ({}));
        heard = true;
      } catch {
        response = null;
      }
      if (!response || response.status === 504) {
        try {
          const checked = await readStatus(payKey, STATUS_PROBE_MS);
          if (checked.response.ok || checked.body.sale || checked.body.statusText) {
            response = checked.response;
            body = checked.body;
            heard = true;
          }
        } catch {
          if (!response) response = null;
        }
      }
      if (draftRef.current !== generation) return;
      if (!response) {
        body = { statusText: "pending" };
        response = new Response(null, { status: 504 });
      }
      let statusText = String(body.statusText || body.sale?.status || (response.ok ? "pending" : "failed"));
      if (body.sale?.status === "success") statusText = "success";
      if (body.error && loketWalletBlocked(body.error) && !isPaid(statusText)) {
        stopped = body.error;
        break;
      }
      let depositNotice = /deposit DigiFlazz/i.test(body.error || "") ? body.error || "" : "";
      if (!response.ok && !body.sale && response.status !== 504 && statusText !== "pending") {
        stopped = body.error || "Pembayaran berhenti karena saldo atau data tidak cukup.";
        break;
      }
      if (statusText === "pending" && heard) {
        const deadline = Date.now() + PENDING_HOLD_MS;
        payUntil.current = deadline;
        while (Date.now() < deadline && statusText === "pending") {
          if (draftRef.current !== generation) return;
          await new Promise((resolve) => window.setTimeout(resolve, 1500));
          if (draftRef.current !== generation) return;
          try {
            const checked = await readStatus(payKey, STATUS_PROBE_MS);
            if (checked.response.ok || checked.body.sale || checked.body.statusText) heard = true;
            if (checked.body.sale) body.sale = { ...body.sale, ...checked.body.sale, sn: checked.body.sale.sn || body.sale?.sn || "" };
            statusText = String(checked.body.statusText || checked.body.sale?.status || statusText);
            if (checked.body.sale?.status === "success") statusText = "success";
            if (statusText === "failed" || statusText === "refunded") break;
            if (statusText !== "success" && checked.body.error && loketWalletBlocked(checked.body.error)) {
              stopped = checked.body.error;
              break;
            }
            const providerNote = checked.body.message || checked.body.error || "";
            if (/deposit DigiFlazz/i.test(providerNote)) depositNotice = providerNote;
          } catch {
            /* jawaban provider berikutnya tetap ditunggu sampai batas waktu */
          }
        }
      }
      if (isPaid(statusText) && !body.sale?.sn) {
        try {
          const checked = await readStatus(payKey, STATUS_PROBE_MS);
          if (checked.body.sale) body.sale = { ...body.sale, ...checked.body.sale, sn: checked.body.sale.sn || body.sale?.sn || "" };
          if (checked.body.sale?.status === "success" || checked.body.statusText === "success") statusText = "success";
        } catch {
          /* struk tetap dicetak; token bisa dilengkapi dari Cetak Ulang */
        }
      }
      const sale = asSale(body.sale, fallback, statusText);
      if (isPaid(statusText) && sale) {
        paid.push({ ...sale, status: statusText });
        doneKeys.add(payKey);
        rememberSale({ ...sale, status: statusText });
        continue;
      }
      if (statusText === "failed" || statusText === "refunded") {
        doneKeys.add(payKey);
        if (sale) rememberSale({ ...sale, status: statusText });
        stopped = depositNotice || body.error || (statusText === "refunded" ? "Pembayaran dikembalikan. Saldo dikembalikan bila sempat terpotong." : "Pembayaran gagal. Saldo tidak dipotong.");
        setPendingRef("");
        break;
      }
      if (!heard) {
        stopped = "Gagal terhubung ke VPS/biller. Transaksi belum terbaca. Jangan bayar ulang dulu. Tekan Cek status. Saldo hanya berubah bila status Sukses.";
        linkDown = true;
        pendingKey = payKey;
        break;
      }
      if (depositNotice) stopped = depositNotice;
      pendingKey = payKey;
      doneKeys.add(payKey);
      if (sale) rememberSale({ ...sale, status: "pending" });
    }
    if (draftRef.current !== generation) return;
    dropDone();
    if (paid.length > 0) rememberPaid(paid);
    if (pendingKey && !stopped) stopped = "VPS belum memastikan transaksi sukses (PENDING). Belum masuk transaksi sukses dan masih dihitung di OS. Saldo belum dicatat lunas. Tekan Cek status.";
    if (paid.length === 0 && pendingKey && linkDown) setPhoneOutcome({ tone: "bad", title: "GAGAL TERHUBUNG", detail: stopped });
    else if (paid.length === 0 && pendingKey) setPhoneOutcome({ tone: "wait", title: "PENDING", detail: stopped });
    else if (paid.length === 0 && stopped) setPhoneOutcome({ tone: "bad", title: "GAGAL", detail: stopped });
    setError(stopped || "");
    if (pendingKey) setPendingRef(pendingKey);
    requestRefresh();
    } catch {
      const detail = "Koneksi terputus saat memproses. Tekan Cek status sebelum bayar ulang. Saldo hanya berubah bila status Sukses.";
      setPhoneOutcome({ tone: "bad", title: "GAGAL TERHUBUNG", detail });
      setError(detail);
    } finally {
      paying.current = false;
      setBusy(false);
      releaseIdle();
    }
  };

  const checkStatus = async () => {
    const generation = draftRef.current;
    if (!pendingRef || statusBusy.current) return;
    statusBusy.current = true;
    setStatusUi(true);
    setError("");
    const releaseIdle = holdScreenLock();
    try {
      let response: Response | null = null;
      let body: { error?: string; statusText?: string; sale?: Partial<Sale> } = {};
      let statusText = "pending";
      const checked = await readStatus(pendingRef, 20_000);
      response = checked.response;
      body = checked.body;
      statusText = String(body.statusText || body.sale?.status || "pending");
      if (body.sale?.status === "success") statusText = "success";
      if (draftRef.current !== generation) return;
      if (!response) return;
      if (draftRef.current !== generation) return;
      if (!response.ok && !body.sale) {
        const detail = operatorMessage(body.error, "Status pembayaran belum terbaca. Transaksi tetap PENDING. Tekan Cek status lagi.");
        setError(detail);
        setPhoneOutcome({ tone: "wait", title: "PENDING", detail });
        requestRefresh();
        return;
      }
      const known = salesRef.current.find((sale) => sale.clientRef === pendingRef);
      const sale = asSale(body.sale, {
        category: known?.category || "",
        product: known?.product || "",
        customerId: known?.customerNumber || "",
        name: known?.customerName || "",
        period: known?.period || "",
        amount: finiteNumber(known?.amount),
        tagihan: finiteNumber(known?.tagihan),
        denda: finiteNumber(known?.denda),
        admin: finiteNumber(known?.adminFee),
        collfee: finiteNumber(known?.collfee),
        payKey: pendingRef,
      }, statusText);
      if (isPaid(statusText)) {
        if (sale) rememberSale({ ...sale, status: statusText });
        if (sale) rememberPaid([{ ...sale, status: statusText }]);
        setPendingRef("");
        setError("");
        setPhoneOutcome({ tone: "ok", title: "BERHASIL", detail: "Status sukses. Saldo, OS, dan transaksi hari ini ikut diperbarui." });
      } else if (statusText === "failed" || statusText === "refunded") {
        if (sale) rememberSale({ ...sale, status: statusText });
        setPendingRef("");
        setPhoneOutcome({ tone: "bad", title: "GAGAL", detail: body.error || "Pembayaran gagal. Transaksi keluar dari OS. Saldo tidak dipotong." });
        setError(body.error || "Pembayaran gagal. Transaksi keluar dari OS. Saldo tidak dipotong.");
      } else {
        const waiting = "Masih PENDING. VPS belum memastikan sukses, jadi belum masuk transaksi sukses. OS tetap menghitungnya. Tekan Cek status lagi.";
        setPhoneOutcome({ tone: "wait", title: "PENDING", detail: waiting });
        setError(waiting);
      }
      requestRefresh();
    } catch {
      if (draftRef.current === generation) {
        setError(`${NETWORK_HINT} Tekan Cek status lagi.`);
        setPhoneOutcome({ tone: "bad", title: "GAGAL TERHUBUNG", detail: `${NETWORK_HINT} Jangan bayar ulang sebelum status terbaca.` });
      }
    } finally {
      statusBusy.current = false;
      setStatusUi(false);
      releaseIdle();
    }
  };

  useEffect(() => {
    if (!pendingRef) return;
    let stopped = false;
    const probe = async () => {
      if (stopped || paying.current) return;
      try {
        const response = await postJson("/api/biller/status", { clientRef: pendingRef }, 28_000);
        const body = await response.json().catch(() => ({})) as { error?: string; statusText?: string; sale?: Partial<Sale> };
        if (stopped || (!response.ok && !body.sale)) return;
        const statusText = String(body.statusText || body.sale?.status || "pending");
        if (!isSettled(statusText)) return;
        stopped = true;
        setPendingRef("");
        const current = salesRef.current.find((sale) => sale.clientRef === pendingRef);
        const sale = asSale(body.sale, {
          category: current?.category || "",
          product: current?.product || "",
          customerId: current?.customerNumber || "",
          name: current?.customerName || "",
          period: current?.period || "",
          amount: finiteNumber(current?.amount),
          tagihan: finiteNumber(current?.tagihan),
          denda: finiteNumber(current?.denda),
          admin: finiteNumber(current?.adminFee),
          collfee: finiteNumber(current?.collfee),
          payKey: pendingRef,
        }, statusText);
        if (sale) rememberSale({ ...sale, status: statusText });
        if (isPaid(statusText) && sale) {
          rememberPaid([{ ...sale, status: statusText }]);
          setError("");
          setPhoneOutcome({ tone: "ok", title: "BERHASIL", detail: "Status sukses. Saldo, OS, dan transaksi hari ini ikut diperbarui." });
        }
        if (statusText === "failed" || statusText === "refunded") {
          setPhoneOutcome({ tone: "bad", title: "GAGAL", detail: body.error || "Pembayaran gagal. Saldo tidak dipotong." });
          setError(body.error || "Pembayaran gagal. Saldo tidak dipotong.");
        }
        requestRefresh();
      } catch {
        /* cek berikutnya tetap berjalan sampai batas 1 menit */
      }
    };
    const pulse = window.setInterval(() => { void probe(); }, 8000);
    return () => {
      stopped = true;
      window.clearInterval(pulse);
    };
  }, [pendingRef]);

  return (
    <div className="flex h-full min-h-0 flex-col gap-1 overflow-hidden pb-6 handset:block handset:h-auto handset:overflow-visible">
      <div className="hidden py-2 handset:block">
        <p className="text-xs font-bold uppercase tracking-wide text-slate-500">Pembayaran</p>
        <h1 className="truncate text-lg font-black text-slate-950">{category}</h1>
      </div>
      <div className="flex gap-1 overflow-x-auto rounded-md border border-slate-300 bg-white p-0.5 handset:hidden">
        {CATEGORIES.map((item) => (
          <button
            key={item}
            onClick={() => openCategory(item)}
            className={`shrink-0 rounded px-2.5 py-1 text-sm font-black uppercase ${category === item ? "bg-amber-500 text-white" : "text-slate-700 hover:bg-slate-100"}`}
          >
            {item}
          </button>
        ))}
      </div>
      <div className="flex gap-2 border-b border-slate-200 handset:hidden">
        <button onClick={() => openMode("bayar")} className={`px-3 py-1.5 text-sm font-black ${mode === "bayar" ? "border-b-2 border-amber-500 text-amber-700" : "text-slate-500"}`}>TRANSAKSI</button>
        <button onClick={() => openMode("cetak")} className={`px-3 py-1.5 text-sm font-black ${mode === "cetak" ? "border-b-2 border-amber-500 text-amber-700" : "text-slate-500"}`}>CETAK ULANG</button>
      </div>
      <section className="flex min-h-0 flex-1 flex-col overflow-hidden rounded-md border border-slate-300 bg-white handset:block handset:h-auto handset:overflow-visible">
        {mode === "bayar" ? (
          <div className="grid h-[78px] shrink-0 grid-cols-4 items-end gap-2 overflow-visible px-2 py-1.5 handset:h-auto handset:grid-cols-1 handset:gap-3 handset:p-3">
            <Field label={productLabel}>
              {category === "PDAM" ? (
                <AreaPicker value={product} options={choices} onChange={changeProduct} />
              ) : (
                <Select value={product} onChange={(event) => changeProduct(event.target.value)}>
                  {choices.map((item) => <option key={item}>{item}</option>)}
                </Select>
              )}
            </Field>
            {category === "PLN" ? (
              <Field label="Pilihan Admin Bank">
                {lockedAdmin != null ? (
                  <Select value={String(lockedAdmin)} disabled>
                    <option value={lockedAdmin}>{formatRupiah(lockedAdmin)}</option>
                  </Select>
                ) : (
                  <Select value={String(adminFee)} onChange={(event) => { const fee = Number(event.target.value); setAdminFee(fee); savePlnAdmin(fee); }}>
                    {ADMIN_FEES.map((fee) => <option key={fee} value={fee}>{formatRupiah(fee)}</option>)}
                  </Select>
                )}
              </Field>
            ) : category === "BPJS" ? (
              <Field label="Jumlah Bulan">
                <Select value={months} onChange={(event) => setMonths(event.target.value)}>
                  {BPJS_MONTHS.map((item) => <option key={item} value={item}>{item} Bulan</option>)}
                </Select>
              </Field>
            ) : category === "Pajak PBB" ? (
              <Field label="Tahun Pajak">
                <Select value={taxYear} onChange={(event) => setTaxYear(event.target.value)}>
                  {TAX_YEARS.map((item) => <option key={item}>{item}</option>)}
                </Select>
              </Field>
            ) : BILLER_ADMIN[category] ? (
              <>
                <div className="handset:hidden" />
                <div className="hidden handset:block">
                  <Field label="Admin"><Input value={formatRupiah(BILLER_ADMIN[category])} disabled /></Field>
                </div>
              </>
            ) : <div className="handset:hidden" />}
            <Field label={idLabel}>
              <Input value={number} disabled={checking} onChange={(event) => setNumber(event.target.value)} onKeyDown={(event) => { if (event.key === "Enter") { event.preventDefault(); void lookup(); } }} placeholder={idLabel} />
            </Field>
            <label className="hidden items-center gap-2 text-sm font-semibold text-slate-700 handset:flex">
              <input type="checkbox" className="h-4 w-4" onChange={(event) => {
                const key = "mentari-favorites";
                const current = (() => { try { return JSON.parse(localStorage.getItem(key) || "[]") as { category: string; product: string; number: string }[]; } catch { return []; } })();
                const rest = current.filter((item) => !(item.category === category && item.number === number.trim()));
                const next = event.target.checked && number.trim() ? [...rest, { category, product, number: number.trim() }] : rest;
                localStorage.setItem(key, JSON.stringify(next.slice(-30)));
              }} />
              Simpan favorit di HP ini
            </label>
            <button type="button" onClick={() => void lookup()} disabled={checking} className="h-9 rounded-md bg-amber-500 px-3 text-sm font-black text-slate-950 disabled:opacity-50 handset:h-12 handset:rounded-2xl">{checking ? "Mengecek..." : "Inquiry"}</button>
          </div>
        ) : (
          <div className="grid h-[78px] shrink-0 grid-cols-4 items-end gap-2 overflow-hidden px-2 py-1.5 handset:h-auto handset:grid-cols-1 handset:gap-3 handset:overflow-visible handset:p-3">
            <Field label="Customer ID"><Input value={reprintId} onChange={(event) => setReprintId(event.target.value)} onKeyDown={(event) => { if (event.key === "Enter") { event.preventDefault(); checkReprint(); } }} /></Field>
            <Field label="Tanggal Transaksi"><Input type="date" value={reprintDate} onChange={(event) => setReprintDate(event.target.value)} /></Field>
            <Field label="Produk"><Input value={reprintProduct} onChange={(event) => setReprintProduct(event.target.value)} onKeyDown={(event) => { if (event.key === "Enter") { event.preventDefault(); checkReprint(); } }} placeholder="PLN, PDAM, pulsa" /></Field>
            <button type="button" onClick={checkReprint} className="h-10 rounded-lg bg-amber-500 px-4 text-sm font-bold text-white">CEK</button>
          </div>
        )}
        {loadError ? (
          <div className="flex h-8 shrink-0 items-center justify-between gap-2 px-4 text-sm text-rose-600">
            <span className="truncate">{loadError}</span>
            <span className="flex shrink-0 gap-2">
              <button type="button" className="font-bold underline" onClick={() => setLoadError("")}>Tutup</button>
              <button type="button" className="font-bold underline" onClick={() => setSalesAttempt((value) => value + 1)}>Coba lagi</button>
            </span>
          </div>
        ) : (
          <div className="flex min-h-6 shrink-0 flex-wrap items-center gap-2 px-4 py-1 text-sm text-rose-600 handset:px-3 handset:py-2">
            <span className="min-w-0 flex-1 whitespace-normal">{error}</span>
            {pendingRef && !busy && (
              <button type="button" onClick={() => void checkStatus()} disabled={statusUi} className="inline-flex h-8 shrink-0 items-center rounded-md bg-slate-950 px-3 text-xs font-black text-white handset:h-11">{statusUi ? "Mengecek..." : "Cek status"}</button>
            )}
          </div>
        )}
        <div className="min-h-0 flex-1 overflow-auto handset:h-auto handset:overflow-visible">
          {mode === "bayar" ? (
            <div className="hidden space-y-3 p-3 handset:block">
              {phoneOutcome && (
                <article className={`rounded-2xl px-4 py-3 ${phoneOutcome.tone === "ok" ? "bg-emerald-50 text-emerald-950" : phoneOutcome.tone === "wait" ? "bg-amber-50 text-amber-950" : "bg-rose-50 text-rose-950"}`}>
                  <p className="text-lg font-black tracking-wide">{phoneOutcome.title}</p>
                  <p className="mt-1 whitespace-pre-line text-sm font-semibold">{phoneOutcome.detail}</p>
                  {phoneOutcome.tone === "ok" && <p className="mt-2 text-xs">Status di atas sudah pasti. Struk bisa dikirim sebagai JPG ke WhatsApp atau dicetak ke printer.</p>}
                  {phoneOutcome.tone !== "ok" && pendingRef && (
                    <button type="button" onClick={() => void checkStatus()} disabled={statusUi || busy} className="mt-3 h-12 w-full rounded-2xl bg-slate-950 text-sm font-black text-white disabled:opacity-50">{statusUi ? "Mengecek..." : "Cek status"}</button>
                  )}
                </article>
              )}
              {paidPhone.map((bill) => (
                <PhoneSlip key={`paid-${bill.ref || bill.id}`} title="Transaksi sukses" lines={slipLines(bill)} paper={officialSlipLines(bill)} canPrint={Boolean(savedThermalPrinter())} ready={tokenReadyBill(bill)} onShare={() => shareReceiptJpg(`struk-${bill.id || "mentari"}`, officialSlipLines(bill))} onPrint={() => printReceipts(loadPrinterSettings(loketCode), [bill])} />
              ))}
              {rows.length === 0 && paidPhone.length === 0 && <p className="rounded-2xl bg-slate-50 px-4 py-8 text-center text-sm text-slate-500">Belum ada tagihan. Lakukan Inquiry.</p>}
              {rows.map((row) => {
                const name = customerLabel(row.customerId, row.name, sales, profile?.id || "", namesFromGroups(row.customerId, storedGroups));
                const bill: ReceiptBill = { id: row.customerId, idpel: row.idpel, meter: row.meterNumber || row.meter, kwh: row.kwh, detail: row.detail, name, product: `${row.category} ${row.product}`, period: row.period, tagihan: row.amount, admin: row.admin, denda: row.denda, total: row.total, tarif: row.tarif, daya: row.daya, stand: row.stand, ref: row.providerRef, officer: officerOf(profile), at: new Date().toISOString() };
                return <PhoneSlip key={row.key} title="Informasi tagihan" lines={slipLines(bill)} />;
              })}
            </div>
          ) : (
            <div className="hidden space-y-3 p-3 handset:block">
              {reprintHits.length === 0 && <p className="rounded-2xl bg-slate-50 px-4 py-8 text-center text-sm text-slate-500">Isi nomor, tanggal, atau produk, lalu tekan CEK.</p>}
              {reprintHits.map((sale) => {
                const who = [sale.operatorName, sale.origin].filter(Boolean).join(" · ");
                const bill = receiptOf(sale, customerLabel(sale.customerNumber, sale.customerName, sales, profile?.id || "", namesFromGroups(sale.customerNumber, storedGroups)));
                const proof = sale.status === "success" ? { ...bill, officer: officerOf(profile) } : null;
                return <PhoneSlip key={sale.id} title={`${paymentLabel(sale.status)}${who ? ` · ${who}` : ""}`} lines={slipLines({ ...bill, officer: officerOf(profile) })} paper={proof ? officialSlipLines(proof) : undefined} canPrint={Boolean(proof && savedThermalPrinter())} ready={Boolean(proof && tokenReadyBill(proof))} onShare={proof ? () => shareReceiptJpg(`struk-${sale.customerNumber}`, officialSlipLines(proof)) : undefined} onPrint={proof ? () => printSale(sale) : undefined} />;
              })}
            </div>
          )}
          {mode === "bayar" ? (
            <table className="w-full table-fixed text-left text-xs handset:hidden">
              <colgroup>
                {columns.map((head) => <col key={head} style={{ width: columnWidth(head) }} />)}
              </colgroup>
              <thead className="sticky top-0 z-10 bg-slate-100 text-slate-500">
                <tr>{columns.map((head) => <th key={head} className={`py-2 font-semibold ${headClass(head)}`}>{head}</th>)}</tr>
              </thead>
              <tbody>
                {rows.length === 0 && <tr><td colSpan={columns.length} className="px-3 py-8 text-center text-slate-400">Belum ada tagihan. Lakukan Inquiry.</td></tr>}
                {rows.map((row, index) => {
                  const name = customerLabel(row.customerId, row.name, sales, profile?.id || "", namesFromGroups(row.customerId, storedGroups));
                  return (
                  <tr key={row.key} className="border-t border-slate-100 text-slate-700">
                    <td className="px-1 py-2 text-center tabular-nums">{index + 1}</td>
                    <td className="whitespace-nowrap px-2 py-2">{row.category} {row.product}</td>
                    <td className="whitespace-nowrap px-2 py-2 font-mono tracking-tight">{row.customerId}</td>
                    <td className={`whitespace-normal break-words px-3 py-2 leading-5 ${name.includes("*") ? "text-sm font-semibold tracking-wide text-slate-900" : ""}`} title={name}>{name}</td>
                    <td className="whitespace-nowrap px-2 py-2" title={periodLine(row.meter, row.period)}>{periodLine(row.meter, row.period)}</td>
                    <td className="px-3 py-2 text-right font-semibold tabular-nums">{formatRupiah(row.total)}</td>
                    <td className="px-3 py-2 text-right tabular-nums">{formatRupiah(row.amount)}</td>
                    <td className="px-1.5 py-2 text-right tabular-nums">{formatRupiah(row.denda)}</td>
                    <td className="px-1.5 py-2 text-right tabular-nums">{formatRupiah(row.admin)}</td>
                    <td className="px-1.5 py-2 text-right tabular-nums">{formatRupiah(row.collfee)}</td>
                  </tr>
                  );
                })}
              </tbody>
            </table>
          ) : (
            <table className="w-full table-fixed text-left text-xs handset:hidden">
              <thead className="sticky top-0 z-10 bg-slate-100 text-slate-500">
                <tr>{["No", "Produk", "Cust.ID", "Nama", "Tanggal", "Total", "Status", "Petugas", "SN/Ref", "Aksi"].map((head) => <th key={head} className="px-3 py-2 font-semibold">{head}</th>)}</tr>
              </thead>
              <tbody>
                {reprintHits.length === 0 && <tr><td colSpan={10} className="px-3 py-8 text-center text-slate-400">Isi Customer ID, tanggal, atau produk, lalu tekan CEK. Token dan struk muncul di baris yang cocok.</td></tr>}
                {reprintHits.map((sale, index) => (
                  <tr key={sale.id} className="border-t border-slate-100 text-slate-700">
                    <td className="px-3 py-2">{index + 1}</td>
                    <td className="px-3 py-2">{sale.product}</td>
                    <td className="px-3 py-2 font-mono">{sale.customerNumber}</td>
                    <td className="whitespace-normal break-words px-3 py-2 leading-4">{customerLabel(sale.customerNumber, sale.customerName, sales, profile?.id || "", namesFromGroups(sale.customerNumber, storedGroups))}</td>
                    <td className="px-3 py-2">{formatWaktu(sale.createdAt)}</td>
                    <td className="px-3 py-2 font-semibold">{formatRupiah(sale.amount)}</td>
                    <td className="px-3 py-2">{paymentLabel(sale.status)}</td>
                    <td className="px-3 py-2 font-semibold text-sky-800">{[sale.operatorName, sale.origin].filter(Boolean).join(" · ") || "—"}</td>
                    <td className="break-all px-3 py-2 font-mono text-[11px]">{sale.sn || "—"}</td>
                    <td className="px-3 py-2">
                      <button type="button" onClick={() => printSale(sale)} className="rounded-md bg-sky-700 px-2 py-1 text-[11px] font-bold text-white">Cetak Ulang</button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
        <div className="flex h-[60px] shrink-0 items-center justify-between gap-3 bg-slate-800 px-4 text-white handset:h-auto handset:flex-col handset:items-stretch handset:py-3">
          <div className="shrink-0 text-sm font-black">{mode === "bayar" ? `${rows.length} tagihan` : `${reprintHits.length} list`}</div>
          {mode === "bayar" ? (
            <div className="flex min-w-0 flex-nowrap items-center justify-end gap-2 overflow-x-auto handset:w-full handset:flex-col handset:items-stretch handset:overflow-visible">
              <Button variant="outline" size="sm" className="h-10 shrink-0 whitespace-nowrap px-3 font-black handset:hidden" disabled={rows.length === 0} onClick={() => printReceipts(loadPrinterSettings(loketCode), rows.map((row): ReceiptBill => ({ id: row.customerId, name: row.name, product: `${row.category} ${row.product}`, period: row.period, tagihan: row.amount, admin: row.admin, denda: row.denda, total: row.total, tarif: row.tarif, daya: row.daya, stand: row.stand, at: new Date().toISOString() })), `${loketCode} - ${loketName}`)}>Cetak Info Tagihan</Button>
              <Button variant="outline" size="sm" className="h-10 shrink-0 whitespace-nowrap px-4 font-black" onClick={() => { setCart([]); setNumber(""); setError(""); }}>Hapus</Button>
              <button type="button" onClick={() => void syncStatus(true)} disabled={syncingUi} className="h-10 shrink-0 whitespace-nowrap rounded-md border border-white/40 px-3 text-sm font-black text-white disabled:opacity-50">{syncingUi ? "Menyinkronkan..." : "Sinkronkan"}</button>
              {(pendingRef || busy) && <button type="button" onClick={() => void checkStatus()} disabled={statusUi || busy || !pendingRef} className="order-1 h-10 shrink-0 whitespace-nowrap rounded-md border border-amber-300 bg-amber-400/20 px-3 text-sm font-black text-white disabled:opacity-50 handset:h-12 handset:w-full handset:rounded-2xl">{statusUi ? "Mengecek..." : "Cek status"}</button>}
              <button type="button" onClick={() => void pay()} disabled={busy || checking || rows.length === 0} className="order-2 h-10 shrink-0 whitespace-nowrap rounded-md bg-amber-500 px-4 text-sm font-black text-slate-950 disabled:opacity-50 handset:h-12 handset:w-full handset:rounded-2xl">
                {busy ? (payLeft > 0 ? `Memproses... ${payLeft} dtk` : "Memproses...") : `BAYAR ${formatRupiah(total)}`}
              </button>
            </div>
          ) : (
            <button type="button" onClick={() => setReprintHits([])} className="h-10 shrink-0 whitespace-nowrap rounded-md border border-white/30 px-4 text-sm font-black text-white">Hapus Semua List</button>
          )}
        </div>
      </section>
    </div>
  );
}

function filled(value: string | number | undefined) {
  const text = String(value ?? "").trim();
  return text && text !== "—" && text !== "undefined" ? text : "";
}

function slipLines(bill: ReceiptBill) {
  const meter = filled(bill.meter);
  const idpel = filled(bill.idpel);
  const power = [filled(bill.tarif), filled(bill.daya)].filter(Boolean).join(" / ");
  const when = bill.at ? formatWaktu(bill.at) : "";
  const rows: [string, string][] = [
    ["Petugas", filled(bill.officer)],
    ["Waktu", filled(when)],
    ["Produk", filled(bill.product)],
    ["Referensi", filled(bill.ref)],
    ["ID Pelanggan", filled(bill.id)],
    ["IDPEL", idpel && idpel !== filled(bill.id) ? idpel : ""],
    ["Nomor Meter", meter && meter !== filled(bill.id) && meter !== idpel ? meter : ""],
    ["Nama Pelanggan", filled(bill.name)],
    ["Tarif / Daya", power],
    ["Stand", filled(bill.stand)],
    ["Periode", filled(bill.period)],
    ["Pemakaian", filled(bill.kwh) ? `${filled(bill.kwh)} kWh` : ""],
    ["Detail", filled(bill.detail)],
    ["Tagihan", formatRupiah(bill.tagihan)],
    ["Admin Bank", formatRupiah(bill.admin)],
    ["Denda", bill.denda ? formatRupiah(bill.denda) : ""],
    ["Token / SN", filled(bill.sn)],
    ["Total Bayar", formatRupiah(bill.total)],
  ];
  return rows.filter((pair): pair is [string, string] => Boolean(pair[1]));
}

function PhoneSlip({ title, lines, paper, onShare, onPrint, canPrint = false, ready = false }: { title: string; lines: [string, string][]; paper?: string[]; onShare?: () => void | boolean | Promise<unknown>; onPrint?: () => void | boolean | Promise<unknown>; canPrint?: boolean; ready?: boolean }) {
  const [note, setNote] = useState("");
  const [ok, setOk] = useState(true);
  const [open, setOpen] = useState(true);
  const run = (label: string, action: () => void | boolean | Promise<unknown>) => {
    setOk(true);
    setNote(label);
    void Promise.resolve()
      .then(action)
      .then((message) => { if (typeof message === "string" && message) setNote(message); })
      .catch((error: unknown) => { setOk(false); setNote(operatorMessage(error, "Gagal diproses. Coba sekali lagi.")); });
  };
  if (!open) return null;
  const sheet = paper?.length ? fittedSlipLines(paper) : [];
  const send = () => {
    if (!onShare) return;
    if (!ready) {
      setOk(false);
      setNote("Token belum lengkap. Tekan Cek status sebelum memberikan struk.");
      return;
    }
    run("Menyiapkan JPG struk lunas...", onShare);
  };
  const print = () => {
    if (!onPrint) return;
    if (!ready) {
      setOk(false);
      setNote("Token belum lengkap. Tekan Cek status sebelum mencetak.");
      return;
    }
    if (!canPrint) {
      setOk(false);
      setNote("Printer belum dipilih. Buka Setting, pilih printer, lalu cetak lagi.");
      return;
    }
    run("Mengirim ke printer...", onPrint);
  };
  return (
    <article className="rounded-2xl border border-slate-200 bg-white p-3 shadow-sm">
      <p className="text-xs font-black uppercase tracking-wide text-amber-700">{title}</p>
      {sheet.length > 0 ? (
        <pre className="mx-auto mt-2 box-border w-[30mm] max-w-[30mm] overflow-hidden whitespace-pre rounded-md bg-white pb-1 pt-1 font-mono text-black ring-1 ring-slate-200" style={{ fontSize: "5.4px", lineHeight: "7px", paddingLeft: "1px", paddingRight: "1px" }}>{sheet.join("\n")}</pre>
      ) : lines.map(([label, value]) => (
        <div key={`${label}-${value}`} className="grid grid-cols-[7.5rem_minmax(0,1fr)] items-start gap-3 border-b border-slate-100 py-2 text-sm last:border-0">
          <span className="text-slate-500">{label}</span>
          <span className="whitespace-pre-line break-words text-right font-bold tabular-nums text-slate-950">{value}</span>
        </div>
      ))}
      {onShare && !ready && <p className="mt-3 text-xs font-semibold text-amber-800">Token belum lengkap. Tekan Cek status sebelum memberikan struk.</p>}
      {onShare && (
        <div className="mt-3 grid grid-cols-3 gap-2">
          <button type="button" onClick={send} className="h-11 rounded-xl bg-emerald-600 text-xs font-black text-white">Kirim WA</button>
          <button type="button" onClick={print} className="h-11 rounded-xl bg-amber-400 text-xs font-black text-slate-950">Cetak</button>
          <button type="button" onClick={() => setOpen(false)} className="h-11 rounded-xl bg-slate-200 text-xs font-black text-slate-900">Tutup</button>
        </div>
      )}
      {note && <p className={`mt-2 text-xs font-semibold ${ok ? "text-emerald-700" : "text-rose-600"}`}>{note}</p>}
    </article>
  );
}
