import { useEffect, useMemo, useState } from "react";
import { supabase } from "@/lib/supabase";
import { useAuth } from "@/lib/auth";
import { DepositInfo } from "@/components/layout/DepositInfo";
import { useLoketRefresh } from "@/components/layout/LoketShell";
import { CapaianChart } from "@/components/dashboard/CapaianChart";
import { WelcomeGreeting } from "@/components/dashboard/WelcomeGreeting";
import { buildThreeMonthSheets, buildThreeMonthSums, isCountedSale } from "@/lib/sheetChart";

interface SalePoint { loketId?: string; createdAt: string; status?: string }

export function LoketHomePage() {
  const { tick, beginProcess, endProcess } = useLoketRefresh();
  const { profile } = useAuth();
  const [sales, setSales] = useState<SalePoint[]>([]);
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

  return (
    <div>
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
  );
}
