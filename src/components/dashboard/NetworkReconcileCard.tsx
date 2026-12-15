import { useEffect, useState } from "react";
import { supabase } from "@/lib/supabase";
import { apiUrl } from "@/lib/apiBase";
import { formatRupiah } from "@/lib/format";
import { Card } from "@/components/ui/Card";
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

  const providerBox = (name: string) => {
    const found = data?.providers?.find((item) => item.name.toLowerCase().includes(name.toLowerCase()));
    if (!data) return { value: "—", hint: `Saldo ${name}. Saldo nyata penyedia, bukan angka simulasi.` };
    if (!found) return { value: "Belum terbaca", hint: `Saldo ${name} belum terbaca.` };
    return { value: money(found.balance), hint: found.error || `${found.name}${found.role ? ` · ${found.role}` : ""}. Saldo nyata penyedia.` };
  };
  const raja = providerBox("raja");
  const digi = providerBox("digi");
  const boxes = [
    { label: "Total Saldo Beredar", value: data ? formatRupiah(data.network) : "—", hint: "Saldo aktif Mitra + Sub Mitra + Loket. Bukan Saldo Utama." },
    { label: "Saldo Utama", value: data ? formatRupiah(data.utama) : "—", hint: "Saldo platform. Fee hanya bertambah dari transaksi sukses." },
    { label: "Total Saldo H2H", value: money(data?.h2h ?? null), hint: data?.h2hError || "RajaBiller (Jalur Utama) + DigiFlazz (Cadangan)." },
    { label: "Saldo Loket", value: data ? formatRupiah(data.loket) : "—", hint: "Jumlah saldo operasional seluruh loket." },
    { label: "Saldo Sub Mitra", value: data ? formatRupiah(data.submitra) : "—", hint: "Jumlah saldo operasional seluruh sub mitra." },
    { label: "Saldo Mitra", value: data ? formatRupiah(data.mitra) : "—", hint: "Jumlah saldo operasional seluruh mitra." },
    { label: "Outstanding Aktif", value: data ? (data.outstandingReady ? formatRupiah(data.outstanding) : "Belum terbaca") : "—", hint: data?.outstandingReady ? `OS ${data.outstandingCount} pending. Bukan transaksi sukses. Hilang dari OS saat sukses atau gagal.` : "Transaksi pending belum terbaca." },
    { label: "RajaBiller", value: raja.value, hint: raja.hint },
    { label: "DigiFlazz", value: digi.value, hint: digi.hint },
  ];
  const safetyHelp = shortfall != null
    ? `Perlu Top-Up H2H sebesar ${formatRupiah(shortfall)}. Status Aman bila saldo RajaBiller ditambah DigiFlazz menutup saldo beredar. Saldo Utama tidak dijumlahkan ke saldo beredar.`
    : "Status Aman bila saldo RajaBiller ditambah DigiFlazz menutup saldo beredar. Saldo Utama tidak dijumlahkan ke saldo beredar dan tidak berkurang saat deposit disetujui.";

  return (
    <Card className="mb-2">
      <div className="flex h-9 items-center gap-2 border-b border-slate-100 px-2.5">
        <h3 className="shrink-0 text-sm font-semibold text-slate-800">Rekonsiliasi saldo jaringan</h3>
        <div className="flex min-w-0 flex-1 items-center gap-2 overflow-hidden text-xs text-slate-600" title={error || safetyHelp}>
          {error ? <span className="truncate font-medium text-rose-600">{error}</span> : (
            <>
              <span className="truncate">H2H <b className="text-slate-900">{money(data?.h2h ?? null)}</b></span>
              <span className="text-slate-300">·</span>
              <span className="truncate">Beredar <b className="text-slate-900">{data ? formatRupiah(data.users) : "—"}</b></span>
              <span className="text-slate-300">·</span>
              <span className="truncate">Selisih <b className="text-slate-900">{money(data?.gap ?? null)}</b></span>
              <span className={`shrink-0 rounded px-1.5 py-0.5 text-[10px] font-bold ${safetyTone}`}>{safetyLabel}</span>
            </>
          )}
        </div>
        <Button variant="outline" size="sm" className="shrink-0" onClick={() => void load(true)} disabled={loading}>{loading ? "Memuat..." : "Muat ulang"}</Button>
      </div>
      <div className="overflow-x-auto">
        <div className="grid min-w-[980px] grid-cols-9 gap-1 px-1.5 py-1.5">
          {boxes.map((box) => (
            <div key={box.label} title={box.hint} className="min-w-0 rounded-md border border-slate-200 px-2 py-1.5">
              <div className="truncate text-[10px] font-medium uppercase tracking-wide text-slate-500">{box.label}</div>
              <div className="truncate text-sm font-bold text-slate-950">{box.value}</div>
            </div>
          ))}
        </div>
      </div>
    </Card>
  );
}
