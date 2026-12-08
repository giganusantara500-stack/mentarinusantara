import { useEffect, useState } from "react";

export interface DesktopUpdateStatus {
  phase: string;
  message: string;
  percent: number;
  required: boolean;
}

const idle: DesktopUpdateStatus = { phase: "idle", message: "", percent: 0, required: false };
let current: DesktopUpdateStatus = idle;
let autoStarted = false;
const listeners = new Set<(status: DesktopUpdateStatus) => void>();

function applyStatus(status: DesktopUpdateStatus) {
  current = status;
  listeners.forEach((listener) => listener(status));
}

function beginAutoUpdate() {
  const desktop = window.loketDesktop;
  if (autoStarted || !desktop?.updateApp) return;
  autoStarted = true;
  void desktop.updateApp(false).then((result) => {
    if (!result?.message) return;
    applyStatus({
      phase: result.updating ? "install" : result.ok ? "done" : "error",
      message: result.message,
      percent: result.updating ? 100 : 0,
      required: Boolean(result.required),
    });
  });
}

export function useDesktopUpdate(auto = false) {
  const [status, setStatus] = useState(current);
  useEffect(() => {
    listeners.add(setStatus);
    setStatus(current);
    const stop = window.loketDesktop?.onUpdateStatus?.((next) => {
      applyStatus({
        phase: next?.phase || "done",
        message: next?.message || "",
        percent: Number(next?.percent) || 0,
        required: Boolean(next?.required),
      });
    });
    if (auto) beginAutoUpdate();
    return () => {
      listeners.delete(setStatus);
      if (typeof stop === "function") stop();
    };
  }, [auto]);
  return status;
}

export function DesktopUpdateBanner({ auto = false, prominent = false }: { auto?: boolean; prominent?: boolean }) {
  const status = useDesktopUpdate(auto);
  if (!status.message) return null;
  const percent = status.phase === "download" ? Math.max(0, Math.min(100, status.percent)) : 0;
  const loud = status.required || prominent;
  return (
    <div className={loud ? "bg-amber-200 text-slate-950" : "bg-sky-50 text-sky-950"}>
      <p className={`px-4 py-3 font-semibold leading-6 ${loud ? "text-lg" : "text-sm"}`}>{status.message}</p>
      {status.phase === "download" && (
        <div className="mx-4 mb-3 h-3 overflow-hidden rounded-full bg-white">
          <div className="h-full bg-amber-500 transition-[width]" style={{ width: percent > 0 ? `${percent}%` : "12%" }} />
        </div>
      )}
    </div>
  );
}
