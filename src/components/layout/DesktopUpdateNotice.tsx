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
  const [closedNote, setClosedNote] = useState("");
  const busy = status.phase === "download" || status.phase === "install";
  const offer = status.phase === "available";
  const percent = Math.max(0, Math.min(100, status.percent));
  const note = !offer && !busy ? status.message : "";
  const text = status.phase === "install"
    ? "Memasang pembaruan, aplikasi akan memuat ulang..."
    : status.phase === "download"
      ? `Mengunduh pembaruan${percent > 0 ? ` ${percent}%` : "..."}`
      : offer
        ? (status.version ? `Pembaruan ${status.version} sedang disiapkan.` : "Pembaruan sedang disiapkan.")
        : note;
  if (!text || (note && note === closedNote)) return null;
  return (
    <div className="flex items-center gap-3 bg-amber-50 px-4 py-2 text-slate-900" role="status">
      <p className="min-w-0 flex-1 truncate text-sm font-semibold">{text}</p>
      {busy && (
        <div className="h-1.5 w-24 shrink-0 overflow-hidden rounded-full bg-amber-200">
          <div className="h-full bg-amber-500 transition-[width]" style={{ width: percent > 0 ? `${percent}%` : "12%" }} />
        </div>
      )}
      {!busy && note && (
        <button type="button" onClick={() => setClosedNote(note)} className="shrink-0 rounded-lg px-2 py-1 text-xs font-black text-slate-600">
          Tutup
        </button>
      )}
    </div>
  );
}
