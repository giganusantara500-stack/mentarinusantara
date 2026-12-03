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
const env = apiEnvFrom(process.env);
let moneyActive = 0;
let inquiryActive = 0;
let otherActive = 0;

function requestLane(pathname: string) {
  if (pathname === "/api/desk-stats" || pathname === "/api/wallet" || pathname.startsWith("/api/wallet/") || pathname === "/api/deposits" || pathname.startsWith("/api/deposits/")) return "money" as const;
  if (pathname === "/api/biller/inquiry" || pathname === "/api/biller/inquiry-batch") return "inquiry" as const;
  return "other" as const;
}

const server = createServer({ maxHeaderSize: 131072 }, async (req, res) => {
  req.socket?.setKeepAlive(true, 10_000);
  req.socket?.setTimeout(0);
  res.setHeader("Access-Control-Allow-Origin", origin);
  res.setHeader("Access-Control-Allow-Headers", "authorization, content-type, x-callback-secret");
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
  const busy = moneyActive + inquiryActive + otherActive;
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
  if (lane !== "money" && busy >= maxActive) {
    sendJson(res, 503, {
      error: "Server sedang melayani banyak loket. Saldo dan tiket tidak diubah menjadi Rp0. Ulangi sesaat lagi.",
      balanceUnavailable: true,
      salesUnavailable: true,
      retryable: true,
      statusText: "failed",
    });
    return;
  }
  const streamInquiry = req.method === "POST" && (pathname === "/api/biller/inquiry" || pathname === "/api/biller/inquiry-batch");
  let pulse: ReturnType<typeof setInterval> | undefined;
  if (streamInquiry) {
    res.writeHead(200, {
      "Content-Type": "application/json; charset=utf-8",
      "Transfer-Encoding": "chunked",
      Connection: "close",
    });
    res.write("\n");
    pulse = setInterval(() => {
      if (!res.writableEnded) res.write("\n");
    }, 3000);
    pulse.unref?.();
  }
  if (lane === "money") moneyActive += 1;
  else if (lane === "inquiry") inquiryActive += 1;
  else otherActive += 1;
  const started = Date.now();
  try {
    await handleNodeApi(req, res, env);
  } catch (error) {
    const detail = error instanceof Error ? error.message : "gangguan";
    console.error(`[api] ${req.url || "/"} ${detail}`);
    if (res.writableEnded) return;
    sendJson(res, 500, { error: "VPS tidak selesai membalas. Coba lagi. Nominal tidak diubah.", statusText: "failed", detail: detail.slice(0, 160) });
  } finally {
    if (lane === "money") moneyActive = Math.max(0, moneyActive - 1);
    else if (lane === "inquiry") inquiryActive = Math.max(0, inquiryActive - 1);
    else otherActive = Math.max(0, otherActive - 1);
    if (pulse) clearInterval(pulse);
    if (streamInquiry) console.log(`[inquiry-http] ${pathname} ${Date.now() - started}ms`);
  }
});

server.requestTimeout = 0;
server.headersTimeout = 65_000;
server.timeout = 0;
server.keepAliveTimeout = 5_000;

server.listen(port, host, () => {
  console.log(`API Mentari berjalan di http://${host}:${port}`);
});
