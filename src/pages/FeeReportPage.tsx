import { Fragment, useEffect, useState } from "react";
import { supabase } from "@/lib/supabase";
import { useAuth } from "@/lib/auth";
import { apiUrl } from "@/lib/apiBase";
import { PageContainer } from "@/components/PageContainer";
import { PageHeader } from "@/components/ui/Common";
import { Card } from "@/components/ui/Card";
import { Button } from "@/components/ui/Button";
import { Field, Input } from "@/components/ui/Form";
import { formatRupiah } from "@/lib/format";
import {
  buildFeeTree,
  currentBookMonth,
  DIRECT_SUB,
  downloadFeeSheet,
  formatPeriod,
  loadFeeLines,
  monthBounds,
  sumFee,
  type FeeLine,
  type FeeMitraNode,
} from "@/lib/feeSheet";

interface FeeDay {
  date: string;
  month: string;
  h2h: number;
  mentari: number;
  total: number;
  count: number;
  h2hAccum: number;
  mentariAccum: number;
  totalAccum: number;
}

interface FeeMonth {
  month: string;
  h2h: number;
  mentari: number;
  total: number;
  count: number;
}

interface FeeLoket {
  id: string;
  name: string;
  code: string;
  h2h: number;
  mentari: number;
  total: number;
  count: number;
  months: Record<string, { h2h: number; mentari: number; count: number }>;
}

interface FeeReport {
  months: string[];
  days: FeeDay[];
  monthsSummary: FeeMonth[];
  lokets: FeeLoket[];
  totals: { h2h: number; mentari: number; total: number; count: number };
  notice?: string;
}

const STEPS = ["Super Admin", "Mitra", "Sub Mitra", "Loket", "Produk"];

function monthLabel(month: string) {
  const [year, part] = month.split("-").map(Number);
  if (!year || !part) return month;
  return new Date(Date.UTC(year, part - 1, 1)).toLocaleDateString("id-ID", { month: "long", year: "numeric", timeZone: "UTC" });
}

function dayLabel(date: string) {
  const [year, month, day] = date.split("-").map(Number);
  if (!year || !month || !day) return date;
  return new Date(Date.UTC(year, month - 1, day)).toLocaleDateString("id-ID", { day: "2-digit", month: "short", timeZone: "UTC" });
}

function Money({ value, tone = "ink" }: { value: number; tone?: "ink" | "fee" | "os" }) {
  const color = tone === "fee" ? "text-emerald-700" : tone === "os" ? "text-amber-700" : "text-slate-800";
  return <span className={`tabular-nums ${color}`}>{formatRupiah(value)}</span>;
}

function Totals({ sheets, gross, fee, os, onDark = false }: { sheets: number; gross: number; fee: number; os: number; onDark?: boolean }) {
  const muted = onDark ? "text-white/70" : "text-slate-500";
  const ink = onDark ? "text-white" : "";
  return (
    <div className={`flex flex-wrap gap-x-4 gap-y-1 text-xs ${ink}`}>
      <span className={muted}>{sheets} lembar</span>
      <span>Bruto {onDark ? formatRupiah(gross) : <Money value={gross} />}</span>
      <span>Fee {onDark ? <span className="text-emerald-300">{formatRupiah(fee)}</span> : <Money value={fee} tone="fee" />}</span>
      <span>OS {onDark ? <span className="text-amber-200">{formatRupiah(os)}</span> : <Money value={os} tone="os" />}</span>
    </div>
  );
}

function Hierarchy({ tree, openLokets }: { tree: FeeMitraNode[]; openLokets: boolean }) {
  if (tree.length === 0) {
    return <div className="px-4 py-8 text-center text-sm text-slate-500">Belum ada transaksi Sukses atau OS pada bulan pembukuan ini.</div>;
  }
  return (
    <div className="space-y-4">
      {tree.map((mitra) => (
        <Card key={mitra.name} className="overflow-hidden">
          <div className="flex flex-col gap-2 border-b border-slate-200 bg-slate-900 px-4 py-3 text-white sm:flex-row sm:items-center sm:justify-between">
            <div>
              <div className="text-[11px] font-semibold uppercase tracking-wide text-amber-300">Mitra</div>
              <div className="text-base font-bold">{mitra.name}</div>
            </div>
            <Totals sheets={mitra.sheets} gross={mitra.gross} fee={mitra.fee} os={mitra.os} onDark />
          </div>
          {mitra.subs.map((sub) => (
            <div key={sub.name} className="border-t border-slate-100">
              <div className="flex flex-col gap-1 bg-amber-50 px-4 py-2 sm:flex-row sm:items-center sm:justify-between">
                <div>
                  <div className="text-[11px] font-semibold uppercase tracking-wide text-amber-800">Sub Mitra</div>
                  <div className="text-sm font-bold text-slate-900">{sub.name}</div>
                </div>
                <Totals sheets={sub.sheets} gross={sub.gross} fee={sub.fee} os={sub.os} />
              </div>
              {sub.lokets.map((loket) => (
                <details key={`${loket.code}-${loket.name}`} open={openLokets} className="border-t border-slate-100">
                  <summary className="cursor-pointer list-none px-4 py-2 hover:bg-slate-50">
                    <div className="flex flex-col gap-1 sm:flex-row sm:items-center sm:justify-between">
                      <div>
                        <div className="text-[11px] font-semibold uppercase tracking-wide text-slate-400">Loket</div>
                        <div className="text-sm font-semibold text-slate-900">{loket.code ? `${loket.code} · ` : ""}{loket.name}</div>
                      </div>
                      <Totals sheets={loket.sheets} gross={loket.gross} fee={loket.fee} os={loket.os} />
                    </div>
                  </summary>
                  <div className="overflow-x-auto px-4 pb-3">
                    <table className="min-w-full text-left text-xs">
                      <thead className="text-[11px] uppercase tracking-wide text-slate-500">
                        <tr>
                          <th className="px-2 py-1.5">Produk</th>
                          <th className="px-2 py-1.5 text-right">Lembar</th>
                          <th className="px-2 py-1.5 text-right">Fee / lembar</th>
                          <th className="px-2 py-1.5 text-right">Fee</th>
                          <th className="px-2 py-1.5 text-right">Bruto</th>
                          <th className="px-2 py-1.5 text-right">OS</th>
                          <th className="px-2 py-1.5">Catatan</th>
                        </tr>
                      </thead>
                      <tbody>
                        {loket.products.map((product) => (
                          <tr key={product.product} className="border-t border-slate-100">
                            <td className="px-2 py-1.5 font-semibold text-slate-800">{product.product}</td>
                            <td className="px-2 py-1.5 text-right tabular-nums">{product.sheets}</td>
                            <td className="px-2 py-1.5 text-right"><Money value={product.feeEach} /></td>
                            <td className="px-2 py-1.5 text-right font-semibold"><Money value={product.fee} tone="fee" /></td>
                            <td className="px-2 py-1.5 text-right"><Money value={product.gross} /></td>
                            <td className="px-2 py-1.5 text-right"><Money value={product.os} tone="os" /></td>
                            <td className="px-2 py-1.5 text-slate-500">{product.note || "—"}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </details>
              ))}
            </div>
          ))}
        </Card>
      ))}
    </div>
  );
}

export function FeeReportPage() {
  const { isSuperAdmin } = useAuth();
  const [report, setReport] = useState<FeeReport | null>(null);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);
  const [month, setMonth] = useState(currentBookMonth);
  const [draft, setDraft] = useState("");
  const [akun, setAkun] = useState("");
  const [lines, setLines] = useState<FeeLine[]>([]);
  const [sheetError, setSheetError] = useState("");
  const [sheetLoading, setSheetLoading] = useState(false);
  const [exporting, setExporting] = useState(false);

  useEffect(() => {
    if (!isSuperAdmin) return;
    let stop = false;
    (async () => {
      setLoading(true);
      setError("");
      const session = await supabase.auth.getSession();
      const response = await fetch(apiUrl("/api/fee-report"), {
        headers: { Authorization: `Bearer ${session.data.session?.access_token ?? ""}` },
      });
      const body = await response.json().catch(() => null);
      if (stop) return;
      setLoading(false);
      if (!response.ok) {
        setError(String(body?.error || "Laporan fee belum dapat dibaca."));
        return;
      }
      setReport(body as FeeReport);
    })();
    return () => { stop = true; };
  }, [isSuperAdmin]);

  useEffect(() => {
    if (!isSuperAdmin) return;
    let stop = false;
    (async () => {
      setSheetLoading(true);
      setSheetError("");
      try {
        const bounds = monthBounds(month);
        const loaded = await loadFeeLines(bounds.from, bounds.to, akun);
        if (!stop) setLines(loaded.lines);
      } catch (err) {
        if (!stop) {
          setLines([]);
          setSheetError(err instanceof Error ? err.message : "Rekap periode belum dapat dibaca.");
        }
      } finally {
        if (!stop) setSheetLoading(false);
      }
    })();
    return () => { stop = true; };
  }, [isSuperAdmin, month, akun]);

  if (!isSuperAdmin) return null;
  let bounds = { from: "", to: "" };
  let period = "Pilih bulan pembukuan.";
  try {
    bounds = monthBounds(month);
    period = formatPeriod(bounds.from, bounds.to);
  } catch {
    bounds = { from: "", to: "" };
  }
  const book = lines;
  const totals = sumFee(book);
  const tree = buildFeeTree(book);
  const mitraShares = tree.map((mitra) => ({ name: mitra.name, sheets: mitra.sheets, fee: mitra.fee }));
  const subShares = tree.flatMap((mitra) => mitra.subs.map((sub) => ({
    mitra: mitra.name,
    name: sub.name,
    sheets: sub.sheets,
    fee: sub.fee,
  })));
  const origins = tree
    .flatMap((mitra) => mitra.subs.flatMap((sub) => sub.lokets.map((loket) => ({
      mitra: mitra.name,
      sub: sub.name,
      loket: loket.name,
      code: loket.code,
      sheets: loket.sheets,
      fee: loket.fee,
    }))))
    .sort((left, right) => right.fee - left.fee || right.sheets - left.sheets);
  const loketCount = tree.reduce((count, mitra) => count + mitra.subs.reduce((subCount, sub) => subCount + sub.lokets.length, 0), 0);
  const curve = report?.totals ?? { h2h: 0, mentari: 0, total: 0, count: 0 };
  const cards = [
    ["Total Lembar", String(totals.sheets), "Transaksi Sukses"],
    ["Total Bruto", formatRupiah(totals.gross), "Nilai jual Sukses"],
    ["Total Fee", formatRupiah(totals.fee), "Selisih admin dan H2H, untuk dibagikan"],
    ["Total OS", formatRupiah(totals.os), "Pending, belum fee"],
  ];

  return (
    <PageContainer>
      <PageHeader
        title="Laporan Fee"
        description="Buku Super Admin untuk satu periode. Ganti bulan untuk membuka pembukuan bulan itu. Angka lama tidak ikut terbawa."
      >
        <Button
          disabled={exporting || sheetLoading || !bounds.from}
          onClick={() => {
            setExporting(true);
            setSheetError("");
            const filter = akun.trim() ? `Akun: ${akun.trim()}` : "Semua akun pada periode ini";
            void downloadFeeSheet(bounds.from, bounds.to, akun, filter)
              .catch((err: unknown) => setSheetError(err instanceof Error ? err.message : "Excel belum terunduh."))
              .finally(() => setExporting(false));
          }}
        >
          {exporting ? "Menyiapkan..." : "Export Excel"}
        </Button>
      </PageHeader>

      <Card className="mb-4 p-4">
        <div className="mb-3 flex flex-wrap items-center gap-2 text-xs font-semibold">
          {STEPS.map((step, index) => (
            <span key={step} className="flex items-center gap-2">
              {index > 0 && <span className="text-slate-300">→</span>}
              <span className={index === 0 ? "rounded-full bg-amber-100 px-2.5 py-1 text-amber-900" : "rounded-full bg-slate-100 px-2.5 py-1 text-slate-700"}>{step}</span>
            </span>
          ))}
        </div>
        <div className="grid gap-3 md:grid-cols-[180px_1fr]">
          <Field label="Bulan pembukuan">
            <Input type="month" value={month} onChange={(event) => setMonth(event.target.value)} />
          </Field>
          <Field label="Akun" hint="Kosongkan untuk seluruh jaringan pada bulan ini, lalu tekan Tampilkan.">
            <div className="flex gap-2">
              <Input
                value={draft}
                placeholder="Mitra, Sub Mitra, Loket, atau produk"
                onChange={(event) => setDraft(event.target.value)}
                onKeyDown={(event) => { if (event.key === "Enter") setAkun(draft); }}
              />
              <Button variant="outline" onClick={() => setAkun(draft)} disabled={sheetLoading}>Tampilkan</Button>
            </div>
          </Field>
        </div>
        <p className="mt-3 text-xs leading-5 text-slate-600">
          Periode aktif: <span className="font-semibold text-slate-900">{period}</span>.
          Fee dan bruto dihitung dari transaksi Sukses pada rentang itu.
          OS tetap terlihat, tetapi belum menjadi fee sampai statusnya Sukses.
          Sub Mitra yang kosong ditulis "{DIRECT_SUB}".
        </p>
        {sheetError && <p className="mt-2 text-sm font-medium text-rose-600">{sheetError}</p>}
        {sheetLoading && <p className="mt-2 text-sm text-slate-500">Membaca pembukuan {monthLabel(month)}...</p>}
      </Card>

      <div className="mb-4 grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        {cards.map(([label, value, hint]) => (
          <Card key={label} className={label === "Total Fee" ? "border-amber-300 bg-amber-50 p-4" : "p-4"}>
            <div className="text-[11px] font-semibold uppercase tracking-wide text-stone-500">{label}</div>
            <div className="mt-1 text-lg font-black text-stone-950">{value}</div>
            <div className="mt-1 text-xs text-slate-500">{hint}</div>
          </Card>
        ))}
      </div>

      <Card className="mb-4 p-4">
        <h2 className="text-sm font-bold text-stone-950">Bagian jenjang {monthLabel(month)}</h2>
        <p className="mt-1 text-xs leading-5 text-stone-600">
          Fee terbentuk dari selisih admin yang dipilih loket dan biaya H2H, dihitung pada lembar sukses.
          Angka Mitra dan Sub Mitra adalah jumlah jaringan di bawahnya, bukan potongan tambahan.
          Total yang dibagikan di awal bulan adalah satu angka: {formatRupiah(totals.fee)}. Kas fee ada di Super Admin.
        </p>
        <div className="mt-3 grid gap-3 lg:grid-cols-2">
          <div className="overflow-hidden rounded-lg border border-amber-100">
            <div className="bg-stone-950 px-3 py-2 text-[11px] font-semibold uppercase tracking-wide text-amber-100">Mitra</div>
            <table className="w-full text-left text-sm">
              <tbody>
                {mitraShares.length === 0 && <tr><td className="px-3 py-4 text-slate-500">Belum ada fee sukses.</td></tr>}
                {mitraShares.map((row) => (
                  <tr key={row.name} className="border-t border-amber-100">
                    <td className="px-3 py-2 font-semibold text-stone-950">{row.name}</td>
                    <td className="px-3 py-2 text-right tabular-nums">{row.sheets} lembar</td>
                    <td className="px-3 py-2 text-right font-semibold tabular-nums text-amber-800">{formatRupiah(row.fee)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <div className="overflow-hidden rounded-lg border border-amber-100">
            <div className="bg-stone-950 px-3 py-2 text-[11px] font-semibold uppercase tracking-wide text-amber-100">Sub Mitra</div>
            <table className="w-full text-left text-sm">
              <tbody>
                {subShares.length === 0 && <tr><td className="px-3 py-4 text-slate-500">Belum ada fee sukses.</td></tr>}
                {subShares.map((row) => (
                  <tr key={`${row.mitra}-${row.name}`} className="border-t border-amber-100">
                    <td className="px-3 py-2 text-stone-950"><span className="font-semibold">{row.name}</span><div className="text-[11px] text-stone-500">{row.mitra}</div></td>
                    <td className="px-3 py-2 text-right tabular-nums">{row.sheets} lembar</td>
                    <td className="px-3 py-2 text-right font-semibold tabular-nums text-amber-800">{formatRupiah(row.fee)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      </Card>

      <Card className="mb-4 overflow-hidden">
        <div className="border-b border-amber-100 bg-amber-50 px-4 py-3">
          <h2 className="text-sm font-bold text-stone-950">Asal fee per loket {monthLabel(month)}</h2>
          <p className="text-xs text-stone-600">Total fee masuk {formatRupiah(totals.fee)} dari {totals.sheets} lembar sukses. Tiap baris adalah satu loket beserta mitra dan sub mitranya.</p>
        </div>
        <div className="max-h-80 overflow-auto">
          <table className="w-full text-left text-sm">
            <thead className="sticky top-0 bg-stone-950 text-[11px] uppercase tracking-wide text-amber-100">
              <tr>
                <th className="px-3 py-2 font-semibold">Mitra</th>
                <th className="px-3 py-2 font-semibold">Sub Mitra</th>
                <th className="px-3 py-2 font-semibold">Loket</th>
                <th className="px-3 py-2 text-right font-semibold">Lembar</th>
                <th className="px-3 py-2 text-right font-semibold">Fee</th>
              </tr>
            </thead>
            <tbody>
              {origins.length === 0 && (
                <tr><td colSpan={5} className="px-3 py-6 text-center text-sm text-slate-500">Belum ada fee sukses pada bulan ini.</td></tr>
              )}
              {origins.map((row) => (
                <tr key={`${row.mitra}-${row.sub}-${row.code}-${row.loket}`} className="border-t border-amber-100">
                  <td className="px-3 py-2 text-stone-800">{row.mitra}</td>
                  <td className="px-3 py-2 text-stone-700">{row.sub}</td>
                  <td className="px-3 py-2 font-semibold text-stone-950">{row.code ? `${row.code} · ${row.loket}` : row.loket}</td>
                  <td className="px-3 py-2 text-right tabular-nums">{row.sheets}</td>
                  <td className="px-3 py-2 text-right font-semibold tabular-nums text-amber-800">{formatRupiah(row.fee)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Card>

      <div className="mb-6">
        <div className="mb-2 flex items-end justify-between gap-3">
          <div>
            <h2 className="text-sm font-bold text-slate-900">Rincian produk {monthLabel(month)}</h2>
            <p className="text-xs text-slate-500">{loketCount} loket. Buka loket bila perlu melihat produk.</p>
          </div>
        </div>
        <Hierarchy tree={tree} openLokets={false} />
      </div>

      <Card className="mb-4 p-4">
        <div className="text-sm font-bold text-slate-900">Kurva 3 bulan, masing-masing buku terpisah</div>
        <p className="mt-1 text-xs leading-5 text-slate-500">
          Bagian ini memecah fee DigiFlazz dan fee Mentari. Akumulasi direset setiap tanggal 1 dan tidak mencampur sisa bulan sebelumnya.
          Angka jenjang di atas memakai laba transaksi Sukses pada bulan yang dipilih.
        </p>
        {error && <p className="mt-2 text-sm text-rose-600">{error}</p>}
        {report?.notice && <p className="mt-2 text-sm text-amber-700">{report.notice}</p>}
        {loading && <p className="mt-2 text-sm text-slate-500">Membaca kurva...</p>}
        <div className="mt-3 text-xs text-slate-600">
          Jumlah 3 bulan: fee DigiFlazz {formatRupiah(curve.h2h)} · fee Mentari {formatRupiah(curve.mentari)} · {curve.count} transaksi sukses.
        </div>
      </Card>

      <div className="mb-4 grid gap-3 md:grid-cols-3">
        {(report?.monthsSummary ?? []).map((item) => (
          <Card key={item.month} className="p-4">
            <div className="text-sm font-bold text-slate-900">{monthLabel(item.month)}</div>
            <div className="mt-2 text-xs leading-5 text-slate-600">Fee DigiFlazz {formatRupiah(item.h2h)}</div>
            <div className="text-xs leading-5 text-slate-600">Fee Mentari {formatRupiah(item.mentari)}</div>
            <div className="text-xs font-semibold leading-5 text-slate-800">Jumlah {formatRupiah(item.total)} · {item.count} transaksi</div>
          </Card>
        ))}
      </div>

      <Card className="mb-4 overflow-hidden">
        <div className="border-b border-slate-200 px-4 py-3">
          <div className="text-sm font-bold text-slate-900">Rincian harian per bulan</div>
          <div className="text-xs text-slate-500">Setiap bulan mulai lagi dari tanggal 1. Hari tanpa transaksi tetap 0.</div>
        </div>
        <div className="max-h-[28rem] overflow-auto">
          <table className="min-w-full text-left text-xs">
            <thead className="sticky top-0 bg-slate-50 text-[11px] uppercase tracking-wide text-slate-500">
              <tr>
                <th className="px-3 py-2">Tanggal</th>
                <th className="px-3 py-2">Fee DigiFlazz</th>
                <th className="px-3 py-2">Akumulasi</th>
                <th className="px-3 py-2">Fee Mentari</th>
                <th className="px-3 py-2">Akumulasi</th>
                <th className="px-3 py-2">Jumlah</th>
                <th className="px-3 py-2">Akumulasi</th>
              </tr>
            </thead>
            <tbody>
              {(report?.days ?? []).map((day, index, days) => {
                const opened = index === 0 || days[index - 1]?.month !== day.month;
                return (
                  <Fragment key={day.date}>
                    {opened && (
                      <tr className="bg-amber-50">
                        <td colSpan={7} className="px-3 py-2 text-xs font-bold text-amber-900">
                          Pembukuan {monthLabel(day.month)} — akumulasi mulai tanggal 1, tanpa sisa bulan sebelumnya
                        </td>
                      </tr>
                    )}
                    <tr className="border-t border-slate-100">
                      <td className="px-3 py-1.5 font-semibold text-slate-800">{dayLabel(day.date)}</td>
                      <td className="px-3 py-1.5">{formatRupiah(day.h2h)}</td>
                      <td className="px-3 py-1.5 text-slate-500">{formatRupiah(day.h2hAccum)}</td>
                      <td className="px-3 py-1.5">{formatRupiah(day.mentari)}</td>
                      <td className="px-3 py-1.5 text-slate-500">{formatRupiah(day.mentariAccum)}</td>
                      <td className="px-3 py-1.5 font-semibold">{formatRupiah(day.total)}</td>
                      <td className="px-3 py-1.5 text-slate-500">{formatRupiah(day.totalAccum)}</td>
                    </tr>
                  </Fragment>
                );
              })}
            </tbody>
          </table>
        </div>
      </Card>

      <Card className="overflow-hidden">
        <div className="border-b border-slate-200 px-4 py-3">
          <div className="text-sm font-bold text-slate-900">Loket pada kurva 3 bulan</div>
          <div className="text-xs text-slate-500">Kolom bulan hanya berisi fee Mentari bulan itu. Untuk jenjang Mitra sampai Produk, pakai breakdown periode di atas.</div>
        </div>
        <div className="overflow-auto">
          <table className="min-w-full text-left text-xs">
            <thead className="bg-slate-50 text-[11px] uppercase tracking-wide text-slate-500">
              <tr>
                <th className="px-3 py-2">Loket</th>
                <th className="px-3 py-2">Transaksi</th>
                <th className="px-3 py-2">Fee DigiFlazz</th>
                <th className="px-3 py-2">Fee Mentari</th>
                <th className="px-3 py-2">Jumlah</th>
                {(report?.months ?? []).map((item) => (
                  <th key={item} className="px-3 py-2">{monthLabel(item)}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {(report?.lokets ?? []).map((loket) => (
                <tr key={loket.id} className="border-t border-slate-100">
                  <td className="px-3 py-1.5 font-semibold text-slate-800">{loket.code ? `${loket.code} · ` : ""}{loket.name}</td>
                  <td className="px-3 py-1.5">{loket.count}</td>
                  <td className="px-3 py-1.5">{formatRupiah(loket.h2h)}</td>
                  <td className="px-3 py-1.5">{formatRupiah(loket.mentari)}</td>
                  <td className="px-3 py-1.5 font-semibold">{formatRupiah(loket.total)}</td>
                  {(report?.months ?? []).map((item) => {
                    const part = loket.months?.[item];
                    return <td key={item} className="px-3 py-1.5 text-slate-600">{part ? formatRupiah(part.mentari) : formatRupiah(0)}</td>;
                  })}
                </tr>
              ))}
              {(report?.lokets ?? []).length === 0 && (
                <tr><td className="px-3 py-4 text-slate-500" colSpan={5 + (report?.months.length ?? 0)}>Belum ada transaksi sukses pada jendela 3 bulan ini.</td></tr>
              )}
            </tbody>
          </table>
        </div>
      </Card>
    </PageContainer>
  );
}
