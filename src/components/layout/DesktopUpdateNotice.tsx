import { useEffect, useState } from "react";

export interface DesktopUpdateStatus {
  phase: string;
  message: string;
  percent: number;
  required: boolean;
  version: string;
}

const idle: DesktopUpdateStatus = { phase: "idle", message: "", percent: 0, required: false, version: "" };
let current: DesktopUpdateStatus = idle;
let autoStarted = false;
const listeners = new Set<(status: DesktopUpdateStatus) => void>();

function applyStatus(status: DesktopUpdateStatus) {
  current = status;
  listeners.forEach((listener) => listener(status));
}

function quietUpdateMessage(message: string) {
  return /sudah yang terbaru|tidak perlu dihapus|sedang disiapkan|memeriksa pembaruan/i.test(message);
}

function readStatus(status: Partial<DesktopUpdateStatus> | null | undefined): DesktopUpdateStatus {
  const incoming = status?.message || "";
  const phase = status?.phase || "done";
  if (phase === "check" || phase === "idle" || quietUpdateMessage(incoming)) return { ...idle, version: status?.version || "" };
  return {
    phase,
    message: incoming,
    percent: Number(status?.percent) || 0,
    required: Boolean(status?.required),
    version: status?.version || "",
  };
}

function beginAutoUpdate() {
  const desktop = window.loketDesktop;
  if (autoStarted || !desktop?.updateApp) return;
  autoStarted = true;
  void desktop.updateApp(false).then((result) => {
    if (!result?.message) return;
    applyStatus(readStatus({
      phase: result.available ? "available" : result.updating ? "install" : result.ok ? "done" : "error",
      message: result.message,
      percent: result.updating ? 100 : 0,
      required: Boolean(result.required),
      version: result.version || "",
    }));
  });
}

export function useDesktopUpdate(auto = false) {
  const [status, setStatus] = useState(current);
  useEffect(() => {
    listeners.add(setStatus);
    setStatus(current);
    const stop = window.loketDesktop?.onUpdateStatus?.((next) => {
      applyStatus(readStatus(next));
    });
    if (auto) beginAutoUpdate();
    return () => {
      listeners.delete(setStatus);
      if (typeof stop === "function") stop();
    };
  }, [auto]);
  return status;
}

export function DesktopUpdateBanner({ auto = false }: { auto?: boolean; prominent?: boolean }) {
  const status = useDesktopUpdate(auto);
  const [later, setLater] = useState(false);
  const [closedNote, setClosedNote] = useState("");
  const busy = status.phase === "download" || status.phase === "install";
  const offer = status.phase === "available" && !later;
  const percent = Math.max(0, Math.min(100, status.percent));
  const note = !offer && !busy ? status.message : "";
  const start = () => {
    setLater(false);
    void window.loketDesktop?.updateApp?.(true);
  };
  const heading = status.phase === "install"
    ? "Memasang pembaruan, aplikasi akan memuat ulang..."
    : status.phase === "download"
      ? "Mengunduh pembaruan..."
      : "Ada pembaruan aplikasi";
  return (
    <>
      {(offer || busy) && (
        <div className="fixed inset-0 z-[200000] grid place-items-center bg-slate-950/70 p-6">
          <div className="w-full max-w-xl rounded-3xl bg-white p-8 text-slate-950 shadow-2xl" role="dialog" aria-modal="true" aria-labelledby="loket-update-title">
            <p className="text-sm font-black uppercase tracking-[0.28em] text-amber-600">Mentari Nusantara</p>
            <h2 id="loket-update-title" className="mt-3 text-3xl font-black leading-tight">{heading}</h2>
            {offer && (
              <p className="mt-4 text-lg leading-8 text-slate-700">
                {status.version ? `Versi ${status.version} sudah siap. ` : ""}
                Aplikasi mengunduh dan memasang sendiri, lalu terbuka kembali di layar masuk. Tombol di bawah memulai pemasangan sekarang.
              </p>
            )}
            {busy ? (
              <div className="mt-6 h-4 overflow-hidden rounded-full bg-slate-200">
                <div className="h-full bg-amber-400 transition-[width]" style={{ width: percent > 0 ? `${percent}%` : "12%" }} />
              </div>
            ) : (
              <button type="button" onClick={start} className="mt-8 w-full rounded-2xl bg-amber-400 px-6 py-5 text-2xl font-black text-slate-950">
                Perbarui Sekarang
              </button>
            )}
            {status.phase === "download" && percent > 0 && <p className="mt-3 text-center text-lg font-black text-slate-700">{percent}%</p>}
            {offer && !status.required && (
              <button type="button" onClick={() => setLater(true)} className="mt-4 w-full py-2 text-base font-semibold text-slate-500">
                Nanti
              </button>
            )}
          </div>
        </div>
      )}
      {note && note !== closedNote && (
        <div className="flex items-center gap-3 bg-amber-50 px-4 py-3 text-slate-900">
          <p className="min-w-0 flex-1 text-base font-semibold leading-6">{note}</p>
          <button type="button" onClick={() => setClosedNote(note)} className="shrink-0 rounded-lg px-3 py-2 text-sm font-black text-slate-600">
            Tutup
          </button>
        </div>
      )}
    </>
  );
}
