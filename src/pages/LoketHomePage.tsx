import { useEffect, useMemo, useState } from "react";
import { Droplets, Gamepad2, Landmark, LayoutGrid, Smartphone, Tv, WalletCards, Wifi, Zap } from "lucide-react";
import { supabase } from "@/lib/supabase";
import { useAuth } from "@/lib/auth";
import { DepositInfo } from "@/components/layout/DepositInfo";
import { useLoketRefresh } from "@/components/layout/LoketShell";
import { CapaianChart } from "@/components/dashboard/CapaianChart";
import { WelcomeGreeting } from "@/components/dashboard/WelcomeGreeting";
import { BILLER_CATEGORIES } from "@/lib/billerCatalog";
import { buildThreeMonthSheets, buildThreeMonthSums, isCountedSale } from "@/lib/sheetChart";

const SERVICE_ICONS: Record<string, typeof Zap> = {
  PLN: Zap,
  Pulsa: Smartphone,
  "Paket Data": Wifi,
  PDAM: Droplets,
  Games: Gamepad2,
  "E-Money": WalletCards,
  "TV Postpaid": Tv,
  BPJS: Landmark,
};
const HOME_PRIMARY = ["PLN", "Pulsa", "PDAM", "BPJS"];

interface SalePoint { loketId?: string; createdAt: string; status?: string }

export function LoketHomePage() {
  const { tick, beginProcess, endProcess } = useLoketRefresh();
  const { profile } = useAuth();
  const [sales, setSales] = useState<SalePoint[]>([]);
  const [moreServices, setMoreServices] = useState(false);
  const [rolled, setRolled] = useState<{ day: string; count: number }[] | null>(null);

  useEffect(() => {
    let stop = false;
    const gen = beginProcess();
    const load = async () => {
      const session = await supabase.auth.getSession();
      const headers = { Authorization: `Bearer ${session.data.session?.access_token ?? ""}` };
      const curveRes = await fetch("/api/reporting/curve", { headers });
      const curveBody = await curveRes.json().catch(() => null);
      if (!stop && curveRes.ok && curveBody?.unavailable !== true && Array.isArray(curveBody?.days)) {
        setRolled(curveBody.days as { day: string; count: number }[]);
        return;
      }
      const response = await fetch("/api/loket-sales", { headers });
      if (!response.ok) return;
      const body = await response.json();
      if (stop || body?.salesUnavailable || !Array.isArray(body?.sales)) return;
      setSales(body.sales);
    };
    void load().finally(() => { if (!stop) endProcess(gen); });
    const timer = window.setInterval(load, 20_000);
    return () => { stop = true; window.clearInterval(timer); endProcess(gen); };
  }, [tick]);

  const curve = useMemo(
    () => rolled
      ? buildThreeMonthSums(rolled.map((row) => ({ at: row.day, amount: Number(row.count) || 0 })))
      : buildThreeMonthSheets(sales
        .filter((sale) => !sale.loketId || sale.loketId === profile?.id)
        .map((sale) => ({ at: sale.createdAt, ok: isCountedSale(sale.status) }))),
    [rolled, sales, profile?.id],
  );

  const openService = (category: string) => {
    sessionStorage.setItem("mentari-phone-category", category);
    window.location.hash = "/meja/beli";
  };

  return (
    <div>
      <div className="hidden space-y-3 py-3 handset:block">
        <section className="overflow-hidden rounded-3xl bg-gradient-to-br from-amber-400 via-orange-500 to-slate-950 p-4 text-white shadow-md">
          <p className="text-[11px] font-black tracking-[0.18em] text-amber-100">GIGA MENTARI NUSANTARA</p>
          <h2 className="mt-1 text-2xl font-black leading-7">Mentari Nusantara</h2>
          <p className="mt-2 max-w-[18rem] text-sm font-semibold leading-5 text-amber-50">Solusi transaksi PPOB cepat, aman, terpercaya</p>
        </section>
        <div className="grid grid-cols-4 gap-3">
          {HOME_PRIMARY.filter((category) => BILLER_CATEGORIES.includes(category)).map((category) => {
            const Icon = SERVICE_ICONS[category] || Landmark;
            const tone = category === "PLN" ? "bg-amber-100 text-amber-800" : category === "Pulsa" ? "bg-sky-100 text-sky-800" : category === "PDAM" ? "bg-cyan-100 text-cyan-800" : "bg-emerald-100 text-emerald-800";
            return (
              <button key={category} type="button" onClick={() => openService(category)} className="flex min-h-[5.5rem] flex-col items-center justify-center gap-2 rounded-2xl bg-white px-1 py-3 text-center shadow-sm ring-1 ring-slate-200">
                <span className={`flex h-11 w-11 items-center justify-center rounded-2xl ${tone}`}><Icon size={22} /></span>
                <span className="line-clamp-2 text-[11px] font-black leading-4 text-slate-800">{category}</span>
              </button>
            );
          })}
        </div>
        <button type="button" onClick={() => setMoreServices((open) => !open)} className="mb-3 flex h-12 w-full items-center justify-center gap-2 rounded-2xl bg-white text-sm font-black text-slate-800 shadow-sm ring-1 ring-slate-200">
          <LayoutGrid size={18} /> {moreServices ? "Tutup Lainnya" : "Lainnya"}
        </button>
        {moreServices && (
          <div className="grid grid-cols-3 gap-2 pb-3">
            {BILLER_CATEGORIES.filter((category) => !HOME_PRIMARY.includes(category)).map((category) => {
              const Icon = SERVICE_ICONS[category] || Landmark;
              return (
                <button key={category} type="button" onClick={() => openService(category)} className="flex min-h-16 items-center gap-2 rounded-2xl bg-slate-50 px-3 text-left ring-1 ring-slate-200">
                  <Icon size={18} className="shrink-0 text-amber-800" />
                  <span className="text-xs font-black leading-4 text-slate-800">{category}</span>
                </button>
              );
            })}
          </div>
        )}
        <div className="grid grid-cols-3 gap-2 pb-2">
          {["Cepat", "Aman", "Terpercaya"].map((point) => (
            <div key={point} className="rounded-2xl bg-slate-950 px-2 py-3 text-center text-xs font-black text-amber-300">{point}</div>
          ))}
        </div>
        <section className="rounded-3xl bg-white p-4 shadow-sm ring-1 ring-amber-100">
          <p className="text-sm font-black text-slate-950">Bayar tagihan dari HP</p>
          <p className="mt-1 text-sm leading-5 text-slate-600">PLN, pulsa, air, dan BPJS dicek dulu, lalu rincian tagihan tampil lengkap sebelum pembayaran. Struk bisa disimpan sebagai PDF.</p>
        </section>
      </div>
      <div className="handset:hidden">
      <DepositInfo />
      <div className="relative">
        <CapaianChart
          labels={curve.labels}
          series={curve.series}
          emptyText="Kurva menunggu transaksi."
          caption="Hanya transaksi loket ini"
          className="relative z-0 mr-auto mt-[4.5rem] w-[min(100%,calc(50vw+7.5rem))] overflow-visible rounded-lg border border-slate-200 bg-white p-3 text-left"
        />
        <WelcomeGreeting className="top-2" />
      </div>
      </div>
    </div>
  );
}
