import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useAuth, dbRoleToAppRole } from "@/lib/auth";
import { useProfiles } from "@/lib/hooks";
import { networkOwners, profileLabel, profilesWithSelf } from "@/lib/network";
import type { Profile } from "@/lib/supabase";
import {
  currentMonth,
  detailLines,
  downloadCsv,
  groupLines,
  jakartaDay,
  recapLines,
  summarize,
  todayLocal,
  useReportLines,
  withDirectory,
  type DetailQuery,
  type RecapQuery,
  type ReportLine,
} from "@/lib/reporting";
import { PageContainer } from "@/components/PageContainer";
import { PageHeader } from "@/components/ui/Common";
import { Card } from "@/components/ui/Card";
import { Button } from "@/components/ui/Button";
import { Badge } from "@/components/ui/Badge";
import { Modal } from "@/components/ui/Modal";
import { Field, Input, Select } from "@/components/ui/Form";
import { formatRupiah, formatWaktu } from "@/lib/format";
import { apiUrl } from "@/lib/apiBase";
import { supabase } from "@/lib/supabase";

const statusLabel: Record<string, string> = {
  success: "Berhasil",
  pending: "Pending",
  failed: "Gagal",
  refunded: "Refund",
  simulated: "Simulasi",
};

const statusTone: Record<string, "success" | "warning" | "danger" | "info"> = {
  success: "success",
  pending: "warning",
  failed: "danger",
  refunded: "info",
  simulated: "info",
};

function blankRecap(): RecapQuery {
  return { mitraId: "semua", submitra: "", loketId: "semua", period: "bulan", month: currentMonth(), day: todayLocal(), from: "", to: "", product: "" };
}

function recapBounds(query: RecapQuery) {
  if (query.period === "hari" && query.day) return { from: query.day, to: query.day };
  if (query.period === "rentang") return { from: query.from, to: query.to };
  return monthBounds(query.month);
}

function monthBounds(month = currentMonth()) {
  const [year, mon] = month.split("-").map(Number);
  const last = new Date(year, mon, 0).getDate();
  return { from: `${month}-01`, to: `${month}-${String(last).padStart(2, "0")}` };
}

function blankDetail(status = "success"): DetailQuery {
  const { from, to } = monthBounds();
  return { from, to, mitraId: "semua", submitra: "", loketId: "semua", operatorId: "semua", product: "", status, search: "" };
}

function SummaryCards({ lines, compact = false }: { lines: ReportLine[]; compact?: boolean }) {
  const summary = summarize(lines);
  const cards = [
    ["Total Transaksi", formatRupiah(summary.nominal)],
    ["Jumlah Lembar", String(summary.lembar)],
    ["Jumlah Loket", String(summary.loket)],
    ["Tagihan", formatRupiah(summary.tagihan)],
    ["Admin", formatRupiah(summary.admin)],
    ["Denda", formatRupiah(summary.denda)],
    ["Fee", formatRupiah(summary.fee)],
  ];
  if (compact) {
    return (
      <div className="mb-2 overflow-x-auto">
        <div className="grid min-w-[760px] grid-cols-7 gap-1.5">
          {cards.map(([label, value]) => (
            <div key={label} title={label} className="rounded-md border border-slate-200 bg-white p-2.5">
              <div className="truncate text-[10px] font-medium uppercase tracking-wide text-slate-500">{label}</div>
              <div className="truncate text-sm font-bold text-slate-900">{value}</div>
            </div>
          ))}
        </div>
      </div>
    );
  }
  return (
    <div className="mb-4 grid grid-cols-2 gap-3 lg:grid-cols-4 xl:grid-cols-7">
      {cards.map(([label, value]) => (
        <Card key={label} className="p-3">
          <div className="text-[11px] uppercase tracking-wide text-slate-500">{label}</div>
          <div className="mt-1 text-lg font-bold text-slate-900">{value}</div>
        </Card>
      ))}
    </div>
  );
}

function loketsFor(directory: Profile[], mitraId: string) {
  return directory.filter((item) => {
    if (item.role !== "loket") return false;
    if (mitraId === "semua") return true;
    if (item.mitra_id === mitraId || item.parent_id === mitraId) return true;
    return networkOwners(item.id, directory).mitra?.id === mitraId;
  });
}

function useScopedDirectory(query: RecapQuery | DetailQuery, status = "") {
  const { profile } = useAuth();
  const { profiles } = useProfiles();
  const bounds = "period" in query ? recapBounds(query) : { from: query.from, to: query.to };
  const { lines, loading, error, reload } = useReportLines({
    from: bounds.from,
    to: bounds.to,
    status: status || ("status" in query ? query.status : "success"),
    product: query.product,
    mitraId: query.mitraId,
    submitra: query.submitra,
    loketId: query.loketId,
    operatorId: "operatorId" in query ? query.operatorId : "",
    search: "search" in query ? query.search : "",
  });
  const role = profile ? dbRoleToAppRole(profile.role) : "pending";
  const directory = profilesWithSelf(profiles, profile);
  const ready = withDirectory(lines, directory);
  return { profile, role, directory, lines: ready, loading, error, reload };
}

export function TransactionRecap() {
  const [draft, setDraft] = useState<RecapQuery>(blankRecap);
  const [applied, setApplied] = useState<RecapQuery>(blankRecap);
  const { role, directory, lines, loading, error } = useScopedDirectory(applied, "success");
  const [mode, setMode] = useState<"tanggal" | "loket" | "layanan" | "petugas">("tanggal");
  const showMitra = role === "superadmin" || role === "mitra";
  const mitras = directory.filter((item) => item.role === "mitra");
  const lokets = loketsFor(directory, draft.mitraId);
  const filtered = useMemo(() => recapLines(lines, applied), [lines, applied]);
  const groups = useMemo(() => groupLines(filtered, mode), [filtered, mode]);
  const summary = summarize(filtered);
  const compact = role === "superadmin";

  const reset = () => {
    const next = blankRecap();
    setDraft(next);
    setApplied(next);
  };

  const exportRows = () => {
    downloadCsv(
      "rekap-transaksi.csv",
      ["Kelompok", "Lembar", "Tagihan", "Admin", "Denda", "Fee", "Total"],
      [
        ...groups.map((row) => [row.label, row.lembar, row.tagihan, row.admin, row.denda, row.fee, row.total]),
        ["Jumlah", summary.lembar, summary.tagihan, summary.admin, summary.denda, summary.fee, summary.nominal],
      ],
    );
  };

  return (
    <PageContainer>
      <PageHeader dense={compact} title="Rekap Transaksi" description={compact ? undefined : "Lembar, tagihan, admin, denda, dan total dihitung dari transaksi berhasil yang sama dengan Detail Transaksi."}>
        <Button variant="outline" size={compact ? "sm" : "md"} onClick={exportRows}>Export</Button>
      </PageHeader>
      {error && <p className={compact ? "mb-2 text-xs text-amber-700" : "mb-3 text-sm text-amber-700"}>{error}</p>}
      <Card className={compact ? "mb-2 p-2" : "mb-4 p-4"}>
        <div className={compact ? "grid grid-cols-2 gap-2 lg:grid-cols-3 xl:grid-cols-6" : "grid gap-3 md:grid-cols-2 xl:grid-cols-4"}>
          {showMitra && (
            <Field dense={compact} label="Mitra">
              <Select compact={compact} value={draft.mitraId} onChange={(event) => setDraft({ ...draft, mitraId: event.target.value, loketId: "semua" })}>
                <option value="semua">{role === "mitra" ? "Mitra beserta downline" : "Semua jaringan"}</option>
                {role === "superadmin" && mitras.map((item) => <option key={item.id} value={item.id}>{profileLabel(item)} beserta downline</option>)}
              </Select>
            </Field>
          )}
          <Field dense={compact} label="Sub Mitra">
            <Input compact={compact} value={draft.submitra} onChange={(event) => setDraft({ ...draft, submitra: event.target.value })} placeholder="Nama atau kode" />
          </Field>
          <Field dense={compact} label="Loket">
            <Input compact={compact} value={draft.loketId === "semua" ? "" : draft.loketId} onChange={(event) => setDraft({ ...draft, loketId: event.target.value || "semua" })} placeholder="Kode atau nama loket" list="rekap-loket" />
            <datalist id="rekap-loket">
              {lokets.slice(0, 30).map((item) => <option key={item.id} value={item.loket_code || profileLabel(item)} />)}
            </datalist>
          </Field>
          <Field dense={compact} label="Periode">
            <Select compact={compact} value={draft.period} onChange={(event) => setDraft({ ...draft, period: event.target.value as RecapQuery["period"] })}>
              <option value="bulan">Bulanan</option>
              <option value="hari">Harian</option>
              <option value="rentang">Rentang Tanggal</option>
            </Select>
          </Field>
          {draft.period === "bulan" && <Field dense={compact} label="Bulan"><Input compact={compact} type="month" value={draft.month} onChange={(event) => setDraft({ ...draft, month: event.target.value })} /></Field>}
          {draft.period === "hari" && <Field dense={compact} label="Tanggal"><Input compact={compact} type="date" value={draft.day} onChange={(event) => setDraft({ ...draft, day: event.target.value })} /></Field>}
          {draft.period === "rentang" && <Field dense={compact} label="Tanggal Mulai"><Input compact={compact} type="date" value={draft.from} onChange={(event) => setDraft({ ...draft, from: event.target.value })} /></Field>}
          {draft.period === "rentang" && <Field dense={compact} label="Tanggal Selesai"><Input compact={compact} type="date" value={draft.to} onChange={(event) => setDraft({ ...draft, to: event.target.value })} /></Field>}
          <Field dense={compact} label="Cari Produk"><Input compact={compact} value={draft.product} onChange={(event) => setDraft({ ...draft, product: event.target.value })} placeholder="Nama atau kode produk" /></Field>
        </div>
        <div className={compact ? "mt-2 flex gap-2" : "mt-3 flex gap-2"}>
          <Button variant="outline" size={compact ? "sm" : "md"} onClick={reset}>Reset</Button>
          <Button size={compact ? "sm" : "md"} onClick={() => setApplied(draft)}>Tampilkan</Button>
        </div>
      </Card>
      <SummaryCards lines={filtered} compact={compact} />
      {summary.gap > 0 && <p className={compact ? "mb-2 text-xs text-amber-700" : "mb-3 text-sm text-amber-700"}>{summary.gap} transaksi memiliki selisih komponen. Jejaknya ada di Detail Transaksi.</p>}
      <div className={compact ? "mb-2 flex flex-wrap gap-2" : "mb-3 flex flex-wrap gap-2"}>
        {(["tanggal", "loket", "petugas", "layanan"] as const).map((item) => (
          <Button key={item} size="sm" variant={mode === item ? "primary" : "outline"} onClick={() => setMode(item)}>
            {item === "tanggal" ? "Per Tanggal" : item === "loket" ? "Per Loket" : item === "petugas" ? "Per Petugas" : "Per Layanan"}
          </Button>
        ))}
      </div>
      <Card>
        <div className={compact ? "max-h-[calc(100vh-300px)] w-full overflow-auto" : "w-full overflow-x-auto"}>
          <table className="w-full min-w-[720px] text-sm">
            <thead className="sticky top-0 z-10 bg-slate-50 text-left text-xs uppercase text-slate-500">
              <tr>{["Kelompok", "Lembar", "Tagihan", "Admin", "Denda", "Fee", "Total"].map((head) => <th key={head} className="px-3 py-2">{head}</th>)}</tr>
            </thead>
            <tbody>
              {groups.length === 0 && <tr><td colSpan={7} className="px-3 py-8 text-center text-slate-500">{loading ? "Memuat..." : "Belum ada transaksi berhasil pada filter ini."}</td></tr>}
              {groups.map((row) => (
                <tr key={row.label} className="border-t border-slate-100">
                  <td className="px-3 py-2 font-medium">{row.label}</td>
                  <td className="px-3 py-2">{row.lembar}</td>
                  <td className="px-3 py-2">{formatRupiah(row.tagihan)}</td>
                  <td className="px-3 py-2">{formatRupiah(row.admin)}</td>
                  <td className="px-3 py-2">{formatRupiah(row.denda)}</td>
                  <td className="px-3 py-2">{formatRupiah(row.fee)}</td>
                  <td className="px-3 py-2 font-semibold">{formatRupiah(row.total)}</td>
                </tr>
              ))}
            </tbody>
            {groups.length > 0 && (
              <tfoot className="border-t border-slate-200 bg-slate-50 font-semibold">
                <tr>
                  <td className="px-3 py-2">Jumlah</td>
                  <td className="px-3 py-2">{summary.lembar}</td>
                  <td className="px-3 py-2">{formatRupiah(summary.tagihan)}</td>
                  <td className="px-3 py-2">{formatRupiah(summary.admin)}</td>
                  <td className="px-3 py-2">{formatRupiah(summary.denda)}</td>
                  <td className="px-3 py-2">{formatRupiah(summary.fee)}</td>
                  <td className="px-3 py-2">{formatRupiah(summary.nominal)}</td>
                </tr>
              </tfoot>
            )}
          </table>
        </div>
      </Card>
    </PageContainer>
  );
}

interface TrailEvent {
  at: string;
  actorId: string;
  actorName: string;
  kind: string;
  detail: string;
  originId: string;
}

export function TransactionDetailPage({ riwayat = false }: { riwayat?: boolean }) {
  const initial = blankDetail(riwayat ? "semua" : "success");
  const [draft, setDraft] = useState<DetailQuery>(initial);
  const [applied, setApplied] = useState<DetailQuery>(initial);
  const { role, directory, lines, loading, error, reload } = useScopedDirectory(applied);
  const [hideLoadError, setHideLoadError] = useState(false);
  useEffect(() => {
    if (!error) setHideLoadError(false);
  }, [error]);
  const [pageSize, setPageSize] = useState(25);
  const [page, setPage] = useState(1);
  const [trailId, setTrailId] = useState<string | null>(null);
  const [trail, setTrail] = useState<TrailEvent[]>([]);
  const [trailLine, setTrailLine] = useState<ReportLine | null>(null);
  const [trailError, setTrailError] = useState("");
  const openedTrail = useRef(false);
  const showMitra = role === "superadmin" || role === "mitra";
  const compact = role === "superadmin";
  const mitras = directory.filter((item) => item.role === "mitra");
  const filtered = useMemo(() => detailLines(lines, applied), [lines, applied]);
  const pageCount = Math.max(1, Math.ceil(filtered.length / pageSize));
  const safePage = Math.min(page, pageCount);
  const slice = filtered.slice((safePage - 1) * pageSize, safePage * pageSize);
  const linesRef = useRef(lines);
  linesRef.current = lines;

  const openTrail = useCallback(async (id: string) => {
    setTrailId(id);
    setTrailError("");
    setTrail([]);
    const known = linesRef.current.find((line) => line.id === id) ?? null;
    try {
      const session = await supabase.auth.getSession();
      const response = await fetch(apiUrl(`/api/reporting/trail?id=${encodeURIComponent(id)}`), {
        headers: { Authorization: `Bearer ${session.data.session?.access_token ?? ""}` },
      });
      const body = await response.json().catch(() => null);
      if (!response.ok) {
        setTrailError(body?.error || "Jejak transaksi belum tersedia.");
        setTrailLine(known);
        return;
      }
      setTrailLine(body?.line ?? known);
      setTrail(Array.isArray(body?.events) ? body.events : []);
    } catch {
      setTrailError("Server transaksi tidak dapat dihubungi. Periksa koneksi, lalu coba lagi.");
      setTrailLine(known);
    }
  }, []);

  useEffect(() => {
    if (openedTrail.current) return;
    const id = new URLSearchParams(window.location.hash.split("?")[1] || "").get("jejak");
    if (!id) return;
    openedTrail.current = true;
    void openTrail(id);
  }, [openTrail]);

  const reset = () => {
    const next = blankDetail(riwayat ? "semua" : "success");
    setDraft(next);
    setApplied(next);
    setPage(1);
  };

  const exportRows = () => {
    downloadCsv(
      "detail-transaksi.csv",
      ["ID PIC", "Nama PIC", "Sub Mitra", "Kode Loket", "Loket Induk", "Petugas", "Asal", "Reference No", "Switcher Ref", "Token", "QRIS Reference", "Kode Produk", "Nama Produk", "Status", "Nomor Pelanggan", "Nama Pelanggan", "Periode", "Jumlah Tagihan", "Harga", "Admin Bank", "Denda", "Fee", "Total", "Waktu Transaksi"],
      filtered.map((row) => [
        row.picId, row.picName, row.submitraName, row.loketCode, row.loketName, row.operatorCode, row.origin, row.referenceNo, row.switcherRef, row.token, row.qrisReference,
        row.productCode, row.productName, statusLabel[row.status] || row.status, row.customerNumber, row.customerName, row.period,
        row.tagihan, row.harga, row.admin, row.denda, row.fee, row.total, formatWaktu(row.at),
      ]),
    );
  };

  const heads = ["ID PIC", "Nama PIC", "Sub Mitra", "Kode Loket", "Loket Induk", "Petugas", "Asal", "Reference No", "Switcher Ref", "Token", "QRIS Reference", "Kode Produk", "Nama Produk", "Status", "Nomor Pelanggan", "Nama Pelanggan", "Periode", "Jumlah Tagihan", "Harga", "Admin Bank", "Denda", "Fee", "Total", "Waktu Transaksi", "Action"];

  return (
    <PageContainer>
      <PageHeader dense={compact} title={riwayat ? "Riwayat Transaksi" : "Detail Transaksi"} description={compact ? undefined : "Setiap baris adalah transaksi asal. Filter peran hanya mempersempit jangkauan, tanpa mengubah angka."}>
        <Button variant="outline" size={compact ? "sm" : "md"} onClick={exportRows}>Export</Button>
      </PageHeader>
      {error && !hideLoadError && (
        <div className={compact ? "mb-2 flex flex-wrap items-center justify-between gap-2 rounded-md border border-amber-200 bg-amber-50 px-2 py-1 text-xs text-amber-800" : "mb-3 flex flex-wrap items-center justify-between gap-2 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-800"}>
          <span>{error}</span>
          <span className="flex gap-2">
            <button type="button" className="font-bold underline" onClick={() => setHideLoadError(true)}>Tutup</button>
            <button type="button" className="font-bold underline" onClick={() => { setHideLoadError(false); reload(); }}>Coba lagi</button>
          </span>
        </div>
      )}
      {!compact && <SummaryCards lines={filtered} />}
      <Card className={compact ? "mb-2 p-2" : "mb-4 p-4"}>
        <div className={compact ? "grid grid-cols-2 gap-2 lg:grid-cols-4 xl:grid-cols-5" : "grid gap-3 md:grid-cols-2 xl:grid-cols-4"}>
          <Field dense={compact} label="Tanggal Mulai"><Input compact={compact} type="date" value={draft.from} onChange={(event) => setDraft({ ...draft, from: event.target.value })} /></Field>
          <Field dense={compact} label="Tanggal Selesai"><Input compact={compact} type="date" value={draft.to} onChange={(event) => setDraft({ ...draft, to: event.target.value })} /></Field>
          {showMitra && (
            <Field dense={compact} label="Mitra">
              <Select compact={compact} value={draft.mitraId} onChange={(event) => setDraft({ ...draft, mitraId: event.target.value, loketId: "semua", operatorId: "semua" })}>
                <option value="semua">{role === "mitra" ? "Mitra beserta downline" : "Semua jaringan"}</option>
                {role === "superadmin" && mitras.map((item) => <option key={item.id} value={item.id}>{profileLabel(item)} beserta downline</option>)}
              </Select>
            </Field>
          )}
          <Field dense={compact} label="Sub Mitra">
            <Input compact={compact} value={draft.submitra} onChange={(event) => setDraft({ ...draft, submitra: event.target.value })} placeholder="Nama atau kode" />
          </Field>
          <Field dense={compact} label="Loket">
            <Input compact={compact} value={draft.loketId === "semua" ? "" : draft.loketId} onChange={(event) => setDraft({ ...draft, loketId: event.target.value || "semua" })} placeholder="Kode atau nama loket" />
          </Field>
          <Field dense={compact} label="Operator">
            <Input compact={compact} value={draft.operatorId === "semua" ? "" : draft.operatorId} onChange={(event) => setDraft({ ...draft, operatorId: event.target.value || "semua" })} placeholder="Nama atau kode operator" />
          </Field>
          <Field dense={compact} label="Produk"><Input compact={compact} value={draft.product} onChange={(event) => setDraft({ ...draft, product: event.target.value })} placeholder="Nama atau kode produk" /></Field>
          <Field dense={compact} label="Status">
            <Select compact={compact} value={draft.status} onChange={(event) => setDraft({ ...draft, status: event.target.value })}>
              <option value="semua">Semua status</option>
              <option value="success">Berhasil</option>
              <option value="pending">Pending</option>
              <option value="failed">Gagal</option>
              <option value="refunded">Refund</option>
            </Select>
          </Field>
          <Field dense={compact} label="Pencarian Umum"><Input compact={compact} value={draft.search} onChange={(event) => setDraft({ ...draft, search: event.target.value })} placeholder="Referensi, pelanggan, loket..." /></Field>
        </div>
        <div className={compact ? "mt-2 flex gap-2" : "mt-3 flex gap-2"}>
          <Button variant="outline" size={compact ? "sm" : "md"} onClick={reset}>Reset</Button>
          <Button size={compact ? "sm" : "md"} onClick={() => { setApplied(draft); setPage(1); }}>Terapkan</Button>
        </div>
      </Card>
      {compact && <SummaryCards lines={filtered} compact />}
      <Card>
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 px-3 py-2 text-sm">
          <div className="text-slate-500">{loading ? "Memuat..." : `${filtered.length} transaksi · halaman ${safePage}/${pageCount}`}</div>
          <label className="flex items-center gap-2 text-slate-600">
            Baris
            <select className="rounded-lg border border-slate-200 px-2 py-1" value={pageSize} onChange={(event) => { setPageSize(Number(event.target.value)); setPage(1); }}>
              {[10, 25, 50, 100].map((size) => <option key={size} value={size}>{size}</option>)}
            </select>
          </label>
        </div>
        <div className={compact ? "max-h-[calc(100vh-320px)] w-full overflow-auto" : "w-full overflow-x-auto"}>
          <table className="w-max min-w-full text-xs">
            <thead className="sticky top-0 z-10 bg-slate-50 text-left uppercase text-slate-500">
              <tr>{heads.map((head) => <th key={head} className="whitespace-nowrap px-2 py-2">{head}</th>)}</tr>
            </thead>
            <tbody>
              {slice.length === 0 && <tr><td colSpan={heads.length} className="px-3 py-8 text-center text-sm text-slate-500">{loading ? "Memuat..." : "Tidak ada transaksi pada filter ini."}</td></tr>}
              {slice.map((row) => (
                <tr key={row.id} className="border-t border-slate-100">
                  <td className="whitespace-nowrap px-2 py-2 font-mono">{row.picId || "—"}</td>
                  <td className="whitespace-nowrap px-2 py-2">{row.picName || "—"}</td>
                  <td className="whitespace-nowrap px-2 py-2">{row.submitraName || "—"}</td>
                  <td className="whitespace-nowrap px-2 py-2 font-mono">{row.loketCode || "—"}</td>
                  <td className="whitespace-nowrap px-2 py-2">{row.loketName || "—"}</td>
                  <td className="whitespace-nowrap px-2 py-2 font-mono font-semibold">{row.operatorCode || "—"}</td>
                  <td className="whitespace-nowrap px-2 py-2">{row.origin || "—"}</td>
                  <td className="whitespace-nowrap px-2 py-2 font-mono">{row.referenceNo || "—"}</td>
                  <td className="whitespace-nowrap px-2 py-2 font-mono">{row.switcherRef || "—"}</td>
                  <td className="whitespace-nowrap px-2 py-2 font-mono">{row.token || "—"}</td>
                  <td className="whitespace-nowrap px-2 py-2 font-mono">{row.qrisReference || "—"}</td>
                  <td className="whitespace-nowrap px-2 py-2">{row.productCode || "—"}</td>
                  <td className="whitespace-nowrap px-2 py-2">{row.productName || "—"}</td>
                  <td className="whitespace-nowrap px-2 py-2"><Badge tone={statusTone[row.status] || "info"}>{statusLabel[row.status] || row.status}</Badge></td>
                  <td className="whitespace-nowrap px-2 py-2 font-mono">{row.customerNumber || "—"}</td>
                  <td className="whitespace-nowrap px-2 py-2">{row.customerName || "—"}</td>
                  <td className="whitespace-nowrap px-2 py-2">{row.period || jakartaDay(row.at)}</td>
                  <td className="whitespace-nowrap px-2 py-2">{formatRupiah(row.tagihan)}</td>
                  <td className="whitespace-nowrap px-2 py-2">{formatRupiah(row.harga)}</td>
                  <td className="whitespace-nowrap px-2 py-2">{formatRupiah(row.admin)}</td>
                  <td className="whitespace-nowrap px-2 py-2">{formatRupiah(row.denda)}</td>
                  <td className="whitespace-nowrap px-2 py-2">{formatRupiah(row.fee)}</td>
                  <td className="whitespace-nowrap px-2 py-2 font-semibold">{formatRupiah(row.total)}</td>
                  <td className="whitespace-nowrap px-2 py-2">{formatWaktu(row.at)}</td>
                  <td className="whitespace-nowrap px-2 py-2"><Button size="sm" variant="outline" onClick={() => void openTrail(row.id)}>Jejak</Button></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <div className="flex items-center justify-end gap-2 border-t border-slate-100 px-3 py-2">
          <Button size="sm" variant="outline" disabled={safePage <= 1} onClick={() => setPage(safePage - 1)}>Sebelumnya</Button>
          <Button size="sm" variant="outline" disabled={safePage >= pageCount} onClick={() => setPage(safePage + 1)}>Berikutnya</Button>
        </div>
      </Card>
      <Modal open={trailId !== null} onClose={() => setTrailId(null)} title="Jejak transaksi" subtitle={trailLine ? `${trailLine.referenceNo || trailLine.id} · ${trailLine.loketName || "Loket"}` : "Menelusuri transaksi asal"} size="lg">
        {trailError && (
          <div className="mb-3 flex flex-wrap items-center justify-between gap-2 text-sm text-rose-600">
            <span>{trailError}</span>
            {trailId && <button type="button" className="font-bold underline" onClick={() => void openTrail(trailId)}>Coba lagi</button>}
          </div>
        )}
        {trailLine && (
          <p className="mb-3 text-xs text-slate-500">
            {statusLabel[trailLine.status] || trailLine.status || "—"} · Loket induk {trailLine.loketCode || "—"} {trailLine.loketName || ""} · Sub Mitra {trailLine.submitraName || "—"} · Petugas {trailLine.operatorCode || "—"}{trailLine.origin ? ` · ${trailLine.origin}` : ""} · Mitra {trailLine.picName || "—"} · {formatRupiah(trailLine.total)} · Fee {formatRupiah(trailLine.fee)}{trailLine.token ? ` · Token ${trailLine.token}` : ""}
          </p>
        )}
        <div className="max-h-80 overflow-auto">
          <table className="w-full text-sm">
            <thead className="bg-slate-50 text-left text-xs uppercase text-slate-500">
              <tr>{["Waktu", "Aktor", "Jenis", "Catatan", "Asal"].map((head) => <th key={head} className="px-2 py-2">{head}</th>)}</tr>
            </thead>
            <tbody>
              {trail.length === 0 && <tr><td colSpan={5} className="px-2 py-6 text-center text-slate-500">{trailError ? "Jejak tidak dapat dimuat." : "Memuat jejak..."}</td></tr>}
              {trail.map((event, index) => (
                <tr key={`${event.at}-${event.kind}-${index}`} className="border-t border-slate-100">
                  <td className="whitespace-nowrap px-2 py-2">{event.at ? formatWaktu(event.at) : "—"}</td>
                  <td className="px-2 py-2">{event.actorName || "Sistem"}</td>
                  <td className="px-2 py-2">{event.kind}</td>
                  <td className="px-2 py-2">{event.detail}</td>
                  <td className="px-2 py-2 font-mono text-xs">{event.originId ? event.originId.slice(0, 8) : "—"}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Modal>
    </PageContainer>
  );
}
