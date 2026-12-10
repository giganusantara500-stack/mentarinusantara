import { useEffect, useState } from "react";
import { supabase } from "@/lib/supabase";
import { apiUrl } from "@/lib/apiBase";
import { formatRupiah } from "@/lib/format";
import { Card, CardHeader } from "@/components/ui/Card";
import { Button } from "@/components/ui/Button";

interface ProviderBalance {
  name: string;
  role?: string;
  balance: number | null;
  error?: string;
}

interface Reconcile {
  loket: number;
  submitra: number;
  mitra: number;
  utama: number;
  users: number;
  network: number;
  outstanding: number;
  outstandingCount: number;
  outstandingReady: boolean;
  h2h: number | null;
  h2hError: string;
  providers?: ProviderBalance[];
  gap: number | null;
  safety: "aman" | "topup" | "unknown";
}

async function authHeader() {
  const session = await supabase.auth.getSession();
  return { Authorization: `Bearer ${session.data.session?.access_token ?? ""}` };
}

function money(value: number | null) {
  return value == null ? "Belum terbaca" : formatRupiah(value);
}

export function NetworkReconcileCard() {
  const [data, setData] = useState<Reconcile | null>(null);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);

  const load = async (fresh: boolean) => {
    setLoading(true);
    setError("");
    try {
      const response = await fetch(apiUrl(`/api/wallet/reconcile${fresh ? "?fresh=1" : ""}`), { headers: await authHeader() });
      const body = await response.json().catch(() => null) as (Reconcile & { error?: string }) | null;
      if (!response.ok || !body) {
        setError(body?.error || "Rekonsiliasi saldo belum terbaca.");
        return;
      }
      setData(body);
    } catch {
      setError("Rekonsiliasi saldo belum terbaca.");
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => { void load(false); }, []);

  const safety = data?.safety ?? "unknown";
  const safetyTone = safety === "aman"
    ? "bg-emerald-100 text-emerald-800"
    : safety === "topup"
      ? "bg-amber-100 text-amber-900"
      : "bg-slate-100 text-slate-600";
  const safetyLabel = safety === "aman" ? "Aman" : safety === "topup" ? "Perlu Top-Up H2H" : "Belum terbaca";
  const shortfall = data?.safety === "topup" && data.gap != null ? Math.abs(data.gap) : null;

  return (
    <Card className="mb-4">
      <CardHeader
        title="Rekonsiliasi saldo jaringan"
        subtitle="Ringkasan saldo aktif. Kartu ini hanya membaca angka dan tidak mengubah deposit atau potongan saldo."
        action={<Button variant="outline" onClick={() => void load(true)} disabled={loading}>{loading ? "Memuat..." : "Muat ulang"}</Button>}
      />
      <div className="space-y-4 p-4">
        {error && <p className="text-sm text-rose-600">{error}</p>}
        <div className="grid gap-3 lg:grid-cols-3">
          <div className="rounded-xl border border-slate-200 px-3 py-3">
            <div className="text-xs text-slate-500">Total Saldo Beredar di Jaringan</div>
            <div className="text-2xl font-black text-slate-950">{data ? formatRupiah(data.network) : "—"}</div>
            <p className="mt-1 text-xs text-slate-500">Saldo aktif Mitra + Sub Mitra + Loket. Bukan Saldo Utama.</p>
          </div>
          <div className="rounded-xl border border-slate-200 px-3 py-3">
            <div className="text-xs text-slate-500">Saldo Utama Super Admin</div>
            <div className="text-2xl font-black text-slate-950">{data ? formatRupiah(data.utama) : "—"}</div>
            <p className="mt-1 text-xs text-slate-500">Saldo platform. Fee hanya bertambah dari transaksi sukses.</p>
          </div>
          <div className="rounded-xl border border-slate-200 px-3 py-3">
            <div className="text-xs text-slate-500">Total Saldo Penyedia H2H</div>
            <div className="text-2xl font-black text-slate-950">{money(data?.h2h ?? null)}</div>
            <p className="mt-1 text-xs text-slate-500">{data?.h2hError || "RajaBiller (Jalur Utama) + DigiFlazz (Cadangan)."}</p>
          </div>
        </div>
        <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
          <Metric label="Saldo Loket" value={data ? formatRupiah(data.loket) : "—"} />
          <Metric label="Saldo Sub Mitra" value={data ? formatRupiah(data.submitra) : "—"} />
          <Metric label="Saldo Mitra" value={data ? formatRupiah(data.mitra) : "—"} />
          <Metric
            label="Outstanding aktif"
            value={data ? (data.outstandingReady ? formatRupiah(data.outstanding) : "Belum terbaca") : "—"}
            hint={data?.outstandingReady ? `${data.outstandingCount} transaksi pending. Hilang dari OS saat sukses atau gagal.` : "Transaksi pending belum terbaca"}
          />
        </div>
        {data?.providers && data.providers.length > 0 && (
          <div className="grid gap-3 sm:grid-cols-2">
            {data.providers.map((provider) => (
              <Metric key={provider.name} label={`${provider.name}${provider.role ? ` · ${provider.role}` : ""}`} value={money(provider.balance)} hint={provider.error || "Saldo nyata penyedia. Bukan angka simulasi."} />
            ))}
          </div>
        )}
        <div className="rounded-xl border border-slate-200 bg-slate-50 p-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="text-sm font-semibold text-slate-800">Posisi rekonsiliasi</div>
            <span className={`rounded-full px-2.5 py-1 text-xs font-bold ${safetyTone}`}>{safetyLabel}</span>
          </div>
          <p className="mt-2 text-sm leading-6 text-slate-700">
            Saldo penyedia H2H {money(data?.h2h ?? null)}. Saldo beredar {data ? formatRupiah(data.users) : "—"}. Selisih {money(data?.gap ?? null)}.
          </p>
          {shortfall != null && (
            <p className="mt-1 text-sm font-semibold text-amber-900">Perlu Top-Up H2H sebesar {formatRupiah(shortfall)}.</p>
          )}
          <p className="mt-1 text-xs leading-5 text-slate-500">
            Status Aman bila saldo RajaBiller ditambah DigiFlazz menutup saldo beredar. Saldo Utama tidak dijumlahkan ke saldo beredar dan tidak berkurang saat deposit disetujui.
          </p>
        </div>
      </div>
    </Card>
  );
}

function Metric({ label, value, hint }: { label: string; value: string; hint?: string }) {
  return (
    <div className="rounded-xl border border-slate-200 px-3 py-2">
      <div className="text-xs text-slate-500">{label}</div>
      <div className="text-lg font-bold text-slate-900">{value}</div>
      {hint && <div className="mt-0.5 text-xs leading-5 text-slate-500">{hint}</div>}
    </div>
  );
}
