import { createServer } from "node:http";
import { readFileSync } from "node:fs";
import { apiEnvFrom, handleNodeApi, sendJson } from "./handleApi";

function loadDotEnv(file = ".env") {
  try {
    const text = readFileSync(file, "utf8");
    for (const line of text.split(/\r?\n/)) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith("#")) continue;
      const eq = trimmed.indexOf("=");
      if (eq < 1) continue;
      const key = trimmed.slice(0, eq).trim();
      let value = trimmed.slice(eq + 1).trim();
      if ((value.startsWith("\"") && value.endsWith("\"")) || (value.startsWith("'") && value.endsWith("'"))) value = value.slice(1, -1);
      if (process.env[key] === undefined) process.env[key] = value;
    }
  } catch {
    // Environment dari systemd tetap dipakai bila file .env tidak ada.
  }
}

loadDotEnv();

const port = Number(process.env.API_PORT || 8787);
const host = process.env.API_HOST || "0.0.0.0";
const origin = process.env.API_CORS_ORIGIN || "*";
const maxActive = Number(process.env.API_MAX_ACTIVE || 512);
const maxMoney = Number(process.env.API_MAX_MONEY || 256);
const maxInquiry = Number(process.env.API_MAX_INQUIRY || 48);
const maxDesk = Number(process.env.API_MAX_DESK || 64);
const env = apiEnvFrom(process.env);
let moneyActive = 0;
let inquiryActive = 0;
let deskActive = 0;
let otherActive = 0;

function requestLane(pathname: string) {
  if (pathname === "/api/desk-stats" || pathname === "/api/me" || pathname === "/api/self" || pathname === "/api/runtext" || pathname === "/api/runtime" || pathname === "/api/reporting/curve" || pathname === "/api/wallet" || pathname.startsWith("/api/wallet/") || pathname === "/api/deposits" || pathname.startsWith("/api/deposits/")) return "money" as const;
  if (pathname === "/api/kolektif" || pathname.startsWith("/api/kolektif/")) return "desk" as const;
  if (pathname === "/api/biller/inquiry" || pathname === "/api/biller/inquiry-batch") return "inquiry" as const;
  return "other" as const;
}

function bounded(name: string, fallback: number, min: number, max: number) {
  const value = Number(process.env[name] || fallback);
  if (!Number.isFinite(value)) return fallback;
  return Math.min(max, Math.max(min, Math.round(value)));
}

function responseBudget(lane: ReturnType<typeof requestLane>, method: string, pathname: string) {
  if (lane === "money") return bounded("API_MONEY_TIMEOUT_MS", 12_000, 2_000, 20_000);
  if (lane === "desk") return bounded("API_DESK_TIMEOUT_MS", 12_000, 2_000, 20_000);
  if (lane === "inquiry") return bounded("API_INQUIRY_TIMEOUT_MS", 22_000, 5_000, 28_000);
  if (method === "POST" && pathname === "/api/deposits") return bounded("API_DEPOSIT_TIMEOUT_MS", 20_000, 5_000, 30_000);
  if (method === "POST" && (pathname === "/api/loket-sales" || pathname === "/api/biller/pay")) return bounded("API_PAYMENT_TIMEOUT_MS", 65_000, 15_000, 75_000);
  if (method === "POST" && (pathname === "/api/biller/sync" || pathname === "/api/biller/status" || pathname === "/api/biller/reconcile")) return bounded("API_SYNC_TIMEOUT_MS", 50_000, 20_000, 70_000);
  return bounded("API_REQUEST_TIMEOUT_MS", 15_000, 3_000, 30_000);
}

const server = createServer({ maxHeaderSize: 131072, allowHalfOpen: true }, async (req, res) => {
  req.socket?.setKeepAlive(true, 10_000);
  req.socket?.setTimeout(0);
  req.socket?.setNoDelay(true);
  res.setHeader("Access-Control-Allow-Origin", origin);
  res.setHeader("Access-Control-Allow-Headers", "authorization, content-type, x-callback-secret, x-mentari-token");
  res.setHeader("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
  res.setHeader("Vary", "Origin");
  if (req.method === "OPTIONS") {
    res.statusCode = 204;
    res.setHeader("Content-Length", "0");
    res.setHeader("Connection", "close");
    res.end();
    return;
  }
  const pathname = new URL(req.url ?? "/", "http://localhost").pathname;
  const lane = requestLane(pathname);
  const busy = moneyActive + inquiryActive + deskActive + otherActive;
  if (lane === "inquiry" && inquiryActive >= maxInquiry) {
    sendJson(res, 503, {
      error: "Antrean cek tagihan sedang penuh. Saldo tidak dicek ulang dan tidak diubah menjadi Rp0.",
      statusText: "failed",
      retryable: true,
      balanceUnavailable: true,
    });
    return;
  }
  if (lane === "money" && moneyActive >= maxMoney) {
    sendJson(res, 503, {
      error: "Server sedang melayani banyak loket. Saldo dan tiket tidak diubah menjadi Rp0. Ulangi sesaat lagi.",
      balanceUnavailable: true,
      salesUnavailable: true,
      retryable: true,
      statusText: "failed",
    });
    return;
  }
  if (lane === "desk" && deskActive >= maxDesk) {
    sendJson(res, 503, {
      error: "Penyimpanan kolektif sedang ramai. Data pelanggan tidak diubah dan tagihan tidak dicek.",
      statusText: "failed",
      retryable: true,
    });
    return;
  }
  if (lane !== "money" && lane !== "desk" && busy >= maxActive) {
    sendJson(res, 503, {
      error: "Server sedang melayani banyak loket. Saldo dan tiket tidak diubah menjadi Rp0. Ulangi sesaat lagi.",
      balanceUnavailable: true,
      salesUnavailable: true,
      retryable: true,
      statusText: "failed",
    });
    return;
  }
  if (lane === "money") moneyActive += 1;
  else if (lane === "inquiry") inquiryActive += 1;
  else if (lane === "desk") deskActive += 1;
  else otherActive += 1;
  const started = Date.now();
  const budget = responseBudget(lane, req.method || "GET", pathname);
  const paying = req.method === "POST" && (pathname === "/api/loket-sales" || pathname === "/api/biller/pay");
  const syncing = req.method === "POST" && (pathname === "/api/biller/sync" || pathname === "/api/biller/status" || pathname === "/api/biller/reconcile");
  let timer: ReturnType<typeof setTimeout> | undefined;
  timer = setTimeout(() => {
    if (res.writableEnded || res.destroyed) return;
    console.error(`[api] batas ${budget}ms ${pathname}`);
    sendJson(res, paying ? 202 : 503, paying
      ? { error: "Pembayaran melewati batas waktu VPS. Cek status sebelum mengulang. Saldo hanya terpotong bila status Sukses.", statusText: "pending", uncertain: true, balanceUnavailable: true }
      : {
          error: lane === "money"
            ? "Saldo belum terbaca tepat waktu. Angka di layar tidak diubah menjadi Rp0."
            : syncing
              ? "Sinkronisasi belum selesai di VPS. Tekan Sinkronkan lagi. Saldo hanya terpotong bila status Sukses."
              : "VPS menghentikan permintaan yang terlalu lama. Nominal tidak diubah.",
          statusText: "failed",
          balanceUnavailable: true,
          salesUnavailable: lane === "money",
          retryable: !paying,
        });
  }, budget);
  timer.unref?.();
  try {
    await handleNodeApi(req, res, env);
  } catch (error) {
    const detail = error instanceof Error ? error.message : "gangguan";
    console.error(`[api] ${req.url || "/"} ${detail}`);
    sendJson(res, 500, { error: "VPS tidak selesai membalas. Coba lagi. Nominal tidak diubah.", statusText: "failed", balanceUnavailable: true, detail: detail.slice(0, 160) });
  } finally {
    if (timer) clearTimeout(timer);
    if (lane === "money") moneyActive = Math.max(0, moneyActive - 1);
    else if (lane === "inquiry") inquiryActive = Math.max(0, inquiryActive - 1);
    else if (lane === "desk") deskActive = Math.max(0, deskActive - 1);
    else otherActive = Math.max(0, otherActive - 1);
    if (!res.writableEnded && !res.destroyed) {
      sendJson(res, 500, { error: "VPS menutup permintaan tanpa jawaban. Nominal tidak diubah.", statusText: "failed", balanceUnavailable: true });
    }
    const elapsed = Date.now() - started;
    if (elapsed >= 800 || lane === "inquiry") console.log(`[api] ${req.method || "GET"} ${pathname} ${elapsed}ms`);
  }
});

server.requestTimeout = 0;
server.headersTimeout = 80_000;
server.timeout = 0;
server.keepAliveTimeout = 70_000;

process.on("unhandledRejection", (error) => {
  const detail = error instanceof Error ? error.message : "gangguan";
  console.error(`[api] promise tidak tertangani ${detail.slice(0, 180)}`);
});
process.on("uncaughtException", (error) => {
  const detail = error instanceof Error ? error.message : "gangguan";
  console.error(`[api] pengecualian tidak tertangani ${detail.slice(0, 180)}`);
});

server.listen(port, host, () => {
  console.log(`API Mentari berjalan di http://${host}:${port}`);
});
