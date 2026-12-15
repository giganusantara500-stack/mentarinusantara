import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import { useAuth, dbRoleToAppRole } from "@/lib/auth";
import { cn } from "@/lib/utils";
import { LOKET_VERSION_LABEL } from "@/lib/brand";
import { DepositModal } from "@/pages/DepositPage";
import { DeskHeader, useDeskStats } from "./DeskHeader";
import { rememberSlipOfficer } from "@/lib/printer";
import {
  Home, Receipt, Layers, Banknote, ClipboardList, FileBarChart, Settings,
} from "lucide-react";

interface RefreshValue {
  tick: number;
  requestRefresh: () => void;
  loketCode: string;
  openDeposit: () => void;
  beginProcess: (label?: string) => number;
  endProcess: (gen?: number) => void;
}

const LoketRefreshContext = createContext<RefreshValue>({
  tick: 0,
  requestRefresh: () => {},
  loketCode: "",
  openDeposit: () => {},
  beginProcess: () => 0,
  endProcess: () => {},
});

export function useLoketRefresh() {
  return useContext(LoketRefreshContext);
}

const MENU = [
  { path: "/meja", label: "Beranda", icon: Home },
  { path: "/meja/beli", label: "Transaksi", icon: Receipt },
  { path: "/meja/kolektif", label: "Kolektif", icon: Layers },
  { path: "/meja/transfer", label: "Transfer Uang", icon: Banknote },
  { path: "/meja/riwayat", label: "Status Transaksi", icon: ClipboardList },
  { path: "/meja/laporan", label: "Laporan", icon: FileBarChart },
  { path: "/meja/pengaturan", label: "Setting", icon: Settings },
];

const PHONE_MENU = [
  { path: "/meja", label: "Beranda", icon: Home },
  { path: "/meja/riwayat", label: "Status", icon: ClipboardList },
  { path: "/meja/pengaturan", label: "Setting", icon: Settings },
];

export const LOKET_BRAND = "Mentari Nusantara";

interface Props {
  current: string;
  onNavigate: (path: string) => void;
  onLogout: () => void;
  children: ReactNode;
}

export function LoketShell({ current, onNavigate, onLogout, children }: Props) {
  const { profile } = useAuth();
  const [tick, setTick] = useState(0);
  const [depositOpen, setDepositOpen] = useState(false);
  const overlayRef = useRef({ open: false, path: current });
  overlayRef.current = { open: depositOpen, path: current };
  useEffect(() => {
    const win = window as Window & { mentariCloseOverlay?: () => boolean; mentariDepositOpen?: boolean };
    win.mentariCloseOverlay = () => {
      const state = overlayRef.current;
      if (!state.open && state.path !== "/meja/deposit") return false;
      win.mentariDepositOpen = false;
      setDepositOpen(false);
      if (state.path !== "/meja") onNavigate("/meja");
      return true;
    };
    const onPop = () => {
      if (!win.mentariCloseOverlay?.()) return;
    };
    window.addEventListener("popstate", onPop);
    return () => {
      window.removeEventListener("popstate", onPop);
      delete win.mentariCloseOverlay;
    };
  }, [onNavigate]);
  useEffect(() => {
    const win = window as Window & { mentariDepositOpen?: boolean };
    const open = depositOpen || current === "/meja/deposit";
    win.mentariDepositOpen = open;
    if (!open) return;
    const state = history.state as { mentariDeposit?: number } | null;
    if (state?.mentariDeposit) return;
    history.pushState({ mentariDeposit: 1 }, "");
  }, [depositOpen, current]);
  const [printNote, setPrintNote] = useState({ text: "", ok: false });
  const [processLabel, setProcessLabel] = useState("");
  const processGen = useRef(0);
  const stats = useDeskStats(tick);
  const loketCode = stats.loketCode;
  useEffect(() => {
    rememberSlipOfficer(profile, loketCode);
  }, [profile, loketCode]);

  const requestRefresh = () => {
    setTick((value) => value + 1);
  };
  const beginProcess = (label = "Sedang proses ...") => {
    const gen = processGen.current + 1;
    processGen.current = gen;
    setProcessLabel(label);
    return gen;
  };
  const endProcess = (gen?: number) => {
    if (gen != null && gen !== processGen.current) return;
    setProcessLabel("");
  };

  useEffect(() => {
    const previous = document.title;
    document.title = LOKET_BRAND;
    return () => { document.title = previous; };
  }, []);

  useEffect(() => {
    const onPrint = (event: Event) => {
      const detail = (event as CustomEvent<string | { message?: string; ok?: boolean }>).detail;
      if (detail && typeof detail === "object") {
        if (detail.ok) {
          setPrintNote({ text: "", ok: false });
          return;
        }
        setPrintNote({ text: detail.message || "", ok: false });
        return;
      }
      setPrintNote({ text: String(detail || ""), ok: false });
    };
    window.addEventListener("mentari-print-failed", onPrint);
    return () => window.removeEventListener("mentari-print-failed", onPrint);
  }, []);

  if (!profile) return null;
  const role = dbRoleToAppRole(profile.role);
  if (role !== "loket") return null;
  return (
    <LoketRefreshContext.Provider value={{ tick, requestRefresh, loketCode, openDeposit: () => setDepositOpen(true), beginProcess, endProcess }}>
      <div className="flex h-dvh min-h-0 w-full flex-col overflow-hidden bg-white">
        <DeskHeader brand={LOKET_BRAND} version={LOKET_VERSION_LABEL} stats={stats} phoneHome={current === "/meja"} onDeposit={() => setDepositOpen(true)} onRefresh={requestRefresh} onLogout={onLogout} />
        {processLabel && (
          <div className="flex h-9 shrink-0 items-center gap-2 bg-neutral-950 px-3 text-sm font-bold text-amber-300" role="status">
            <span className="inline-block h-3.5 w-3.5 animate-spin rounded-full border-2 border-amber-300 border-t-transparent" />
            {processLabel}
          </div>
        )}
        {printNote.text && <p className={cn("shrink-0 px-3 py-1.5 text-xs font-semibold", printNote.ok ? "bg-emerald-50 text-emerald-800" : "bg-rose-50 text-rose-700")}>{printNote.text}</p>}
        <main className="loket-desk flex min-h-0 w-full min-w-0 flex-1 flex-col overflow-hidden px-3 pt-0">
          <div className="min-h-0 flex-1 overflow-y-auto">{children}</div>
          <div className="h-[calc(4rem+env(safe-area-inset-bottom))] shrink-0 handset:h-[calc(5rem+env(safe-area-inset-bottom))]" />
        </main>
        <DepositModal open={depositOpen || current === "/meja/deposit"} tick={tick} requestRefresh={requestRefresh} onClose={() => { setDepositOpen(false); if (current !== "/meja") onNavigate("/meja"); }} />
        <nav className="fixed bottom-0 inset-x-0 z-30 hidden border-t border-slate-200 bg-white pb-[env(safe-area-inset-bottom)] handset:block">
          <div className="grid grid-cols-3">
            {PHONE_MENU.map((item) => {
              const active = current === item.path || (item.path === "/meja/riwayat" && current === "/meja/transaksi");
              const Icon = item.icon;
              return (
                <button key={item.path} type="button" onClick={() => onNavigate(item.path)} className={cn("flex min-h-16 flex-col items-center justify-center gap-1 px-1 py-2 text-[11px] font-black leading-none", active ? "text-amber-700" : "text-slate-500")}>
                  <Icon size={22} strokeWidth={2.4} />
                  <span>{item.label}</span>
                </button>
              );
            })}
          </div>
        </nav>
        <nav className="fixed bottom-0 inset-x-0 z-30 border-t border-slate-200 bg-white pb-[env(safe-area-inset-bottom)] handset:hidden">
          <div className="flex w-full items-center justify-center gap-2 overflow-x-auto sm:gap-4">
            {MENU.map((item) => {
              const active = current === item.path || (item.path === "/meja/beli" && current.startsWith("/meja/beli"));
              const Icon = item.icon;
              return (
                <button
                  key={item.path}
                  onClick={() => {
                    if (current !== item.path) {
                      const gen = beginProcess();
                      window.setTimeout(() => endProcess(gen), 800);
                    }
                    onNavigate(item.path);
                  }}
                  className={cn(
                    "relative flex w-16 shrink-0 flex-col items-center gap-0.5 px-0.5 pb-1 pt-1 text-xs font-black leading-none sm:w-[4.5rem]",
                    active ? "text-slate-950" : "text-slate-700",
                  )}
                >
                  <span className={cn("flex h-9 w-9 items-center justify-center rounded-md", active ? "bg-amber-400 text-neutral-950" : "bg-neutral-950 text-amber-400")}>
                    <Icon size={22} strokeWidth={2.6} />
                  </span>
                  <span className="max-w-full text-center">{item.label}</span>
                  {active && <span className="absolute inset-x-3 bottom-0 h-1 rounded-full bg-amber-400" />}
                </button>
              );
            })}
          </div>
        </nav>
      </div>
    </LoketRefreshContext.Provider>
  );
}

