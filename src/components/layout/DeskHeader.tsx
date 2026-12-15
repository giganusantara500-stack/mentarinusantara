import { useEffect, useState, type CSSProperties } from "react";
import { BadgeAlert, Landmark, Lock, LogOut, Receipt, RefreshCw, RotateCw, Store, SunMedium, Wallet } from "lucide-react";
import { DesktopUpdateBanner, useDesktopUpdate } from "@/components/layout/DesktopUpdateNotice";
import { WindowCaptionButtons } from "@/components/layout/WindowCaption";
import { useAuth } from "@/lib/auth";
import { freshAccessToken, sessionHeaders, supabase } from "@/lib/supabase";
import { knownMoney, formatRupiah } from "@/lib/format";
import { cn } from "@/lib/utils";
import { apiUrl, readApiJson } from "@/lib/apiBase";

export function useDeskStats(tick: number) {
  const { profile } = useAuth();
  const [balance, setBalance] = useState<number | null>(null);
  const [todayCount, setTodayCount] = useState<number | null>(null);
  const [todayAmount, setTodayAmount] = useState<number | null>(null);
  const [outstanding, setOutstanding] = useState<number | null>(null);
  const [outstandingCount, setOutstandingCount] = useState<number | null>(null);
  const [stale, setStale] = useState(false);
  const [sessionError, setSessionError] = useState("");
  const [statsError, setStatsError] = useState("");
  const [attempt, setAttempt] = useState(0);
  const [loketCode, setLoketCode] = useState("");
  const [runText, setRunText] = useState("");

  useEffect(() => {
    if (!profile) return;
    let active = true;
    let flight = false;
    const pull = async () => {
      if (flight) return;
      flight = true;
      try {
        let token = await freshAccessToken();
        if (!token) {
          if (active) setSessionError("Sesi tidak valid. Silakan login ulang.");
          if (active) setStale(true);
          return;
        }
        const statsController = new AbortController();
        const statsTimer = window.setTimeout(() => statsController.abort(), 28_000);
        let statsRes = await fetch(apiUrl("/api/desk-stats"), { headers: sessionHeaders(token), signal: statsController.signal }).finally(() => window.clearTimeout(statsTimer));
        if (statsRes.status === 401) {
          const preview = await statsRes.clone().json().catch(() => null) as { error?: string; sessionExpired?: boolean } | null;
          const expired = preview?.sessionExpired === true && !/tidak terkirim/i.test(String(preview?.error || ""));
          if (expired) {
            const refreshed = await supabase.auth.refreshSession();
            token = refreshed.data.session?.access_token ?? token;
            if (refreshed.data.session?.access_token) {
              const retryController = new AbortController();
              const retryTimer = window.setTimeout(() => retryController.abort(), 28_000);
              statsRes = await fetch(apiUrl("/api/desk-stats"), { headers: sessionHeaders(token), signal: retryController.signal }).finally(() => window.clearTimeout(retryTimer));
            }
          }
        }
        if (!active) return;
        const parsed = await readApiJson<{ balance?: unknown; balanceUnavailable?: boolean; salesUnavailable?: boolean; todayCount?: unknown; todayAmount?: unknown; outstanding?: unknown; outstandingCount?: unknown; loketCode?: unknown; error?: string }>(statsRes);
        if (statsRes.status === 401 || statsRes.status === 403) {
          setSessionError(String(parsed.body?.error || "Sesi tidak valid. Silakan login ulang."));
          setStatsError("");
          setStale(true);
          return;
        }
        setSessionError("");
        if (!statsRes.ok || !parsed.body) {
          setStatsError(parsed.error || "Saldo dan OS belum terbaca dari server. Coba lagi.");
          setStale(true);
          return;
        }
        const body = parsed.body;
        let balanceSeen = false;
        let salesSeen = false;
        const money = body.balanceUnavailable ? null : knownMoney(body.balance);
        if (money != null) {
          setBalance(money);
          balanceSeen = true;
        }
        if (body.salesUnavailable !== true && knownMoney(body.todayCount) != null && knownMoney(body.todayAmount) != null && knownMoney(body.outstanding) != null) {
          setTodayCount(knownMoney(body.todayCount));
          setTodayAmount(knownMoney(body.todayAmount));
          setOutstanding(knownMoney(body.outstanding));
          setOutstandingCount(knownMoney(body.outstandingCount));
          salesSeen = true;
        }
        if (body.loketCode) setLoketCode(String(body.loketCode));
        setStale(!balanceSeen || !salesSeen);
        setStatsError("");
        try {
          const runController = new AbortController();
          const runTimer = window.setTimeout(() => runController.abort(), 8_000);
          const runRes = await fetch(apiUrl("/api/runtext"), { headers: sessionHeaders(token), signal: runController.signal }).finally(() => window.clearTimeout(runTimer));
          if (active && runRes.ok) {
            const runParsed = await readApiJson<{ text?: unknown }>(runRes);
            if (runParsed.body) setRunText(String(runParsed.body.text ?? ""));
          }
        } catch {
          /* Teks berjalan tidak mengubah angka saldo. */
        }
      } catch {
        if (active) {
          setStale(true);
          setStatsError("Saldo dan OS belum terbaca dari server. Periksa koneksi, lalu coba lagi.");
        }
      } finally {
        flight = false;
      }
    };
    void pull();
    const timer = window.setInterval(() => void pull(), 12_000);
    return () => {
      active = false;
      window.clearInterval(timer);
    };
  }, [profile, tick, attempt]);

  return { balance, todayCount, todayAmount, outstanding, outstandingCount, stale, sessionError, statsError, retry: () => setAttempt((value) => value + 1), loketCode, runText };
}

interface HeaderProps {
  brand: string;
  stats: ReturnType<typeof useDeskStats>;
  onDeposit: () => void;
  onRefresh: () => void;
  onLogout: () => void;
  showStats?: boolean;
  phoneHome?: boolean;
  version?: string;
}

export function DeskHeader({ brand, stats, onDeposit, onRefresh, onLogout, showStats = true, phoneHome = false, version }: HeaderProps) {
  const { profile, user, lockScreen } = useAuth();
  const [hideStatsError, setHideStatsError] = useState(false);
  useEffect(() => {
    if (!stats.statsError) setHideStatsError(false);
  }, [stats.statsError]);
  const update = useDesktopUpdate(false);
  const updating = update.phase === "check" || update.phase === "download" || update.phase === "install";
  const installUpdate = () => {
    const desktop = window.loketDesktop;
    if (!desktop?.updateApp) {
      window.location.reload();
      return;
    }
    void desktop.updateApp(true);
  };
  if (!profile) return null;
  const sessionDead = Boolean(stats.sessionError) && !/tidak terkirim/i.test(stats.sessionError);
  const mfaOn = profile.role === "mitra" || user?.user_metadata?.mfa_enabled === true || user?.user_metadata?.mfa_status === true || user?.user_metadata?.mfa_status === "active";
  const code = stats.loketCode || profile.loket_code || "";
  const deskName = profile.business_name || profile.full_name || profile.username || "Loket";
  const sharedDesk = typeof user?.user_metadata?.wallet_owner_username === "string" ? user.user_metadata.wallet_owner_username : "";
  const identity = sharedDesk ? `${profile.username || deskName} · saldo ${sharedDesk}` : (code ? `${code} - ${deskName}` : deskName);

  return (
    <header className="shrink-0 handset:pt-[env(safe-area-inset-top,0px)]">
      <div className="flex h-12 items-stretch bg-neutral-950 text-white" data-loket-caption="desk">
        <div className="flex min-w-0 items-center gap-2 px-3" style={{ WebkitAppRegion: "drag" } as CSSProperties} onDoubleClick={() => window.loketDesktop?.maximizeToggle()}>
          <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-md bg-white text-neutral-950">
            <SunMedium size={22} strokeWidth={2.6} />
          </span>
          <span className="truncate text-base font-black tracking-tight">{brand}</span>
          {version && <span className="shrink-0 text-[11px] font-semibold text-amber-200 handset:hidden">{version}</span>}
        </div>
        <div className="ml-auto flex min-w-0 items-center">
          <div className="flex items-center gap-1.5 overflow-x-auto px-2" style={{ WebkitAppRegion: "no-drag" } as CSSProperties}>
            <button onClick={onDeposit} className="inline-flex shrink-0 items-center gap-1.5 rounded-full bg-amber-400 px-2.5 py-1 text-sm font-black text-slate-900 handset:hidden">
              <Landmark size={18} strokeWidth={2.6} /> Deposit
            </button>
            <button type="button" onClick={() => void installUpdate()} disabled={updating} title="Pasang pembaruan aplikasi" className="inline-flex shrink-0 items-center gap-1.5 rounded-full bg-white/15 px-2.5 py-1 text-sm font-black disabled:opacity-60 handset:hidden">
              <RefreshCw size={18} strokeWidth={2.6} /> {update.phase === "download" ? "Mengunduh..." : update.phase === "install" ? "Memasang..." : updating ? "Memeriksa..." : "Perbarui"}
            </button>
            <button onClick={onRefresh} className="inline-flex shrink-0 items-center gap-1.5 rounded-full bg-white/15 px-2.5 py-1 text-sm font-black handset:hidden">
              <RotateCw size={18} strokeWidth={2.6} /> Refresh
            </button>
            {mfaOn && profile.role === "mitra" && (
              <span className="inline-flex shrink-0 items-center rounded-full bg-emerald-400 px-2.5 py-1 text-sm font-black text-slate-950">2FA Aktif</span>
            )}
            <button type="button" onClick={lockScreen} className="inline-flex shrink-0 items-center gap-1.5 rounded-full border border-white/30 px-2.5 py-1 text-sm font-black" aria-label="Kunci layar" title="Kunci layar">
              <Lock size={18} strokeWidth={2.6} /> Kunci
            </button>
            <button onClick={onLogout} className="inline-flex shrink-0 items-center gap-1.5 rounded-full border border-white/30 px-2.5 py-1 text-sm font-black" aria-label="Logout">
              <LogOut size={18} strokeWidth={2.6} /> Logout
            </button>
          </div>
          <WindowCaptionButtons />
        </div>
      </div>
      <DesktopUpdateBanner />
      {showStats && stats.statsError && !hideStatsError && (
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-900">
          <span>{stats.statsError}</span>
          <span className="flex gap-2">
            <button type="button" className="font-bold underline" onClick={() => setHideStatsError(true)}>Tutup</button>
            <button type="button" className="font-bold underline" onClick={() => { setHideStatsError(false); stats.retry(); }}>Coba lagi</button>
          </span>
        </div>
      )}
      {showStats && phoneHome && (
        <div className="hidden space-y-3 border-b border-slate-200 bg-slate-50 px-3 py-3 handset:block">
          <div className="flex items-center justify-between gap-3">
            <div className="min-w-0">
              <p className="text-xs font-bold uppercase tracking-wide text-slate-500">Saldo</p>
              <p className="truncate text-2xl font-black tabular-nums text-slate-950">{stats.balance == null ? "Belum terbaca" : formatRupiah(stats.balance)}</p>
              <p className="truncate text-xs font-semibold text-slate-500">{identity}</p>
            </div>
            <button type="button" onClick={onDeposit} className="h-12 shrink-0 rounded-2xl bg-amber-400 px-4 text-sm font-black text-slate-950">Topup</button>
          </div>
          <div className="grid grid-cols-2 gap-2">
            <div className="rounded-2xl bg-white p-3 shadow-sm">
              <p className="text-[11px] font-black uppercase text-slate-500">{stats.outstanding != null && stats.outstanding > 0 ? "OS · belum sukses" : "OS"}</p>
              <p className="mt-1 text-sm font-black leading-5 text-slate-950">{stats.outstanding == null ? "Belum terbaca" : formatRupiah(stats.outstanding)}</p>
              <p className="mt-1 text-[11px] font-semibold leading-4 text-slate-500">{stats.outstanding == null ? "Menunggu data server" : stats.outstanding > 0 ? `${stats.outstandingCount ? `${stats.outstandingCount} pending. ` : ""}Tidak masuk Trx Hari Ini.` : "Tidak ada yang menggantung."}</p>
            </div>
            <div className="rounded-2xl bg-white p-3 shadow-sm">
              <p className="text-[11px] font-black uppercase text-slate-500">Trx Hari Ini</p>
              <p className="mt-1 text-sm font-black leading-5 text-slate-950">{stats.todayCount == null || stats.todayAmount == null ? "Belum terbaca" : `${stats.todayCount} · ${formatRupiah(stats.todayAmount)}`}</p>
              <p className="mt-1 text-[11px] font-semibold leading-4 text-slate-500">Hanya transaksi sukses.</p>
            </div>
          </div>
        </div>
      )}
      {showStats && (
        <div className="flex w-full items-stretch justify-start gap-2 overflow-x-auto border-b border-slate-200 bg-white px-3 py-2 text-slate-900 handset:hidden">
          <Stat icon={Wallet} tone="bg-cyan-400 text-sky-950" label={stats.sessionError ? "Saldo · sesi" : stats.stale && stats.balance != null ? "Saldo · data lama" : "Saldo"} value={stats.sessionError || (stats.balance == null ? "Belum terbaca" : formatRupiah(stats.balance))} wrap={Boolean(stats.sessionError)} className="w-[220px]" />
          <Stat icon={BadgeAlert} tone="bg-yellow-300 text-amber-950" label={sessionDead ? "OS · sesi" : stats.outstanding != null && stats.outstanding > 0 ? "OS · belum sukses" : stats.stale && stats.outstanding != null ? "OS · data lama" : "OS"} value={sessionDead ? "Sesi habis" : stats.outstanding == null ? "Belum terbaca" : formatRupiah(stats.outstanding)} hint={sessionDead || stats.outstanding == null ? undefined : stats.outstanding > 0 ? `${stats.outstandingCount ? `${stats.outstandingCount} pending. ` : ""}Bukan trx sukses` : "Tidak ada yang menggantung"} wrap className="w-[230px]" />
          <Stat icon={Receipt} tone="bg-lime-400 text-green-950" label={sessionDead ? "Trx Hari Ini · sesi" : stats.stale && stats.todayCount != null ? "Trx Hari Ini · data lama" : "Trx Hari Ini"} value={sessionDead ? "Sesi habis" : stats.todayCount == null || stats.todayAmount == null ? "Belum terbaca" : `${stats.todayCount} · ${formatRupiah(stats.todayAmount)}`} hint={sessionDead ? undefined : "Hanya transaksi sukses"} className="w-[220px]" />
          <Stat icon={Store} tone="bg-sky-950 text-white" label="Loket" value={identity} hint={profile.username || deskName} wrap className="min-w-[300px] max-w-[380px]" />
        </div>
      )}
      {stats.runText && (
        <div className="h-7 overflow-hidden bg-orange-500 text-sm font-black text-white">
          <div className="animate-ticker flex h-full items-center whitespace-nowrap px-4">
            {stats.runText}
          </div>
        </div>
      )}
    </header>
  );
}

function Stat({ icon: Icon, tone, label, value, hint, wrap, className }: { icon: typeof Wallet; tone: string; label: string; value: string; hint?: string; wrap?: boolean; className?: string }) {
  return (
    <div className={cn("flex shrink-0 items-center gap-1.5 rounded-md border border-slate-200 px-2 py-1.5", className)}>
      <span className={cn("flex h-8 w-8 shrink-0 items-center justify-center rounded-md", tone)}>
        <Icon size={18} strokeWidth={2.6} />
      </span>
      <span className="min-w-0 flex-1">
        <span className="block text-[11px] font-black uppercase tracking-wide text-slate-600">{label}</span>
        <span className={cn("block text-sm font-black leading-tight tabular-nums", wrap ? "whitespace-normal break-words" : "truncate")}>{value}</span>
        {hint && <span className={cn("mt-0.5 block text-xs font-bold text-slate-600", wrap ? "whitespace-normal break-words" : "truncate")}>{hint}</span>}
      </span>
    </div>
  );
}
