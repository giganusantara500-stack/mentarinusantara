import type { IncomingMessage, ServerResponse } from "node:http";
import { createNetworkAccount, requestPasswordReset, resetAccountPassword, type CreateAccountInput } from "./createAccount";
import { digiflazzReady } from "./digiflazz";
import { handleBillerRequest, handleDigiflazzCallback } from "./biller";
import { explainCaller, handleDepositRequest, type CallerFailure } from "./deposits";
import { handleReporting } from "./reporting";
import { handleFeeAudit } from "./feeAudit";
import { importLegacyLedger } from "./ledgerSync";
import { handleOpsRequest } from "./ops";
import { allocateBalance, assignOwnRole, getUserDetail, listAccounts, sessionProfile, updateSelf, updateUserDetails } from "./accountAdmin";

export interface ApiEnv {
  supabaseUrl: string;
  anonKey: string;
  serviceRoleKey: string;
  resendApiKey?: string;
  emailFrom?: string;
  senderName?: string;
  senderEmail?: string;
  supportEmail?: string;
}

export function apiEnvFrom(source: Record<string, string | undefined>): ApiEnv {
  return {
    supabaseUrl: source.VITE_SUPABASE_URL || source.SUPABASE_URL || "",
    anonKey: source.VITE_SUPABASE_ANON_KEY || source.SUPABASE_ANON_KEY || "",
    serviceRoleKey: source.SUPABASE_SERVICE_ROLE_KEY || "",
    resendApiKey: source.RESEND_API_KEY,
    emailFrom: source.EMAIL_FROM_ADDRESS,
    senderName: source.SENDER_NAME,
    senderEmail: source.SENDER_EMAIL,
    supportEmail: source.SUPPORT_EMAIL,
  };
}

export async function handleApi(input: {
  method: string;
  pathname: string;
  search?: string;
  authorization: string;
  callbackSecret?: string;
  body: Record<string, unknown>;
  env: ApiEnv;
}) {
  const { env } = input;
  if (input.method === "POST" && input.pathname === "/api/loket-sales") {
    const product = typeof input.body.product === "string" ? input.body.product.trim() : "";
    const ref = typeof input.body.clientRef === "string" ? input.body.clientRef : "";
    const tail = ref.replace(/[^a-z0-9]/gi, "").slice(-6) || "------";
    console.log(`[bayar] diterima ${product || "transaksi"} ref···${tail}`);
  }
  if (!env.supabaseUrl || !env.anonKey || !env.serviceRoleKey) {
    return { status: 500, body: { error: "Konfigurasi Supabase di hosting belum lengkap." } };
  }
  const hotRead = input.method === "GET" && (input.pathname === "/api/desk-stats" || input.pathname === "/api/me" || input.pathname === "/api/accounts" || input.pathname === "/api/runtext" || input.pathname === "/api/runtime" || input.pathname === "/api/reporting/curve" || input.pathname === "/api/health");
  const selfWrite = input.method === "POST" && input.pathname === "/api/self";
  if (!hotRead && !selfWrite) await importLegacyLedger(env);
  return routeApi(input);
}

async function routeApi(input: {
  method: string;
  pathname: string;
  search?: string;
  authorization: string;
  callbackSecret?: string;
  body: Record<string, unknown>;
  env: ApiEnv;
}) {
  const { method, pathname, authorization, body, env } = input;
  if (pathname === "/api/health" && method === "GET") {
    return { status: 200, body: { ok: true, digiflazz: digiflazzReady(), testing: (process.env.DIGIFLAZZ_TESTING || "").trim().toLowerCase() === "true" } };
  }
  if (method === "POST" && (pathname === "/api/digiflazz/callback" || pathname.startsWith("/api/digiflazz/callback/"))) {
    return handleDigiflazzCallback(method, pathname, body, input.callbackSecret || "", env);
  }
  if (pathname === "/api/me" && method === "GET") return sessionProfile(authorization, env, input.search || "");
  if (pathname === "/api/self" && method === "POST") return updateSelf(authorization, body, env);
  if (pathname === "/api/assign-role" && method === "POST") return assignOwnRole(authorization, String(body.role ?? ""), env);
  if (pathname === "/api/create-account" && method === "POST") return createNetworkAccount(authorization, body as CreateAccountInput, env);
  if (pathname === "/api/forgot-password" && method === "POST") return requestPasswordReset(String(body.email ?? ""), env);
  if (pathname === "/api/accounts" && method === "GET") return listAccounts(authorization, env);
  if (pathname === "/api/user-detail" && method === "GET") {
    const id = new URLSearchParams(input.search ?? "").get("id") ?? "";
    return getUserDetail(authorization, id, env);
  }
  if (pathname === "/api/update-account" && method === "POST") return updateUserDetails(authorization, body, env);
  if (pathname === "/api/allocate" && method === "POST") return allocateBalance(authorization, String(body.userId ?? ""), Number(body.amount), env);
  if (pathname === "/api/reset-password" && method === "POST") return resetAccountPassword(authorization, String(body.userId ?? ""), env);
  const explained = await explainCaller(authorization, env);
  const caller = explained.caller;
    if (caller && (pathname === "/api/fee-audit" || pathname === "/api/fee-audit/sync" || pathname === "/api/fee-report" || pathname === "/api/fee-sheet")) {
    const audit = await handleFeeAudit(method, pathname, input.search || "", caller, env);
    if (audit) return audit;
  }
  if (caller && (pathname === "/api/reporting" || pathname === "/api/reporting/trail" || pathname === "/api/reporting/curve")) {
    const report = await handleReporting(method, pathname, input.search || "", caller, env);
    if (report) return report;
  }
  if (caller) {
    const biller = await handleBillerRequest(method, pathname, body, caller.id, env);
    if (biller) return biller;
    const ops = await handleOpsRequest(method, pathname, body, caller, authorization, env, input.search || "");
    if (ops) return ops;
  }
  if (!caller) return sessionFailure(explained.failure);
  const deposit = await handleDepositRequest(method, pathname, body, caller, env, authorization, input.search || "");
  if (!deposit) return { status: 404, body: { error: "Permintaan tidak dikenali." } };
  return deposit;
}

function sessionFailure(failure: CallerFailure) {
  if (failure === "mismatch") {
    return { status: 503, body: { error: "Kunci server tidak cocok dengan proyek login. Login tidak perlu diulang.", balanceUnavailable: true, salesUnavailable: true, retryable: false } };
  }
  if (failure === "unread") {
    return { status: 503, body: { error: "Sesi belum terverifikasi. Ulangi sebentar lagi. Login tidak perlu diulang.", balanceUnavailable: true, salesUnavailable: true, retryable: true } };
  }
  if (failure === "inactive") {
    return { status: 403, body: { error: "Akun loket tidak aktif.", sessionExpired: true, balanceUnavailable: true, salesUnavailable: true } };
  }
  if (failure === "missing") {
    return { status: 401, body: { error: "Sesi tidak terkirim. Muat ulang halaman loket.", sessionExpired: false, balanceUnavailable: true, salesUnavailable: true } };
  }
  return { status: 401, body: { error: "Sesi tidak valid. Silakan login ulang.", sessionExpired: true, balanceUnavailable: true, salesUnavailable: true } };
}

export function sendJson(res: ServerResponse, status: number, body: unknown) {
  let payload: string;
  try {
    payload = JSON.stringify(body ?? { error: "VPS tidak selesai membalas.", statusText: "failed" });
  } catch (error) {
    console.error(`[api] JSON gagal disusun ${error instanceof Error ? error.message : "gangguan"}`);
    payload = JSON.stringify({ error: "VPS tidak selesai membalas. Coba lagi. Nominal tidak diubah.", statusText: "failed" });
    status = 500;
  }
  if (!payload) payload = JSON.stringify({ error: "VPS membalas kosong. Nominal tidak diubah.", statusText: "failed" });
  try {
    if (res.writableEnded || res.destroyed) return;
    if (res.headersSent) {
      res.end(payload);
      return;
    }
    res.statusCode = status;
    res.setHeader("Content-Type", "application/json; charset=utf-8");
    res.setHeader("Connection", "close");
    res.setHeader("Content-Length", Buffer.byteLength(payload));
    res.socket?.setNoDelay(true);
    res.flushHeaders();
    res.end(payload);
  } catch (error) {
    console.error(`[api] jawaban tidak terkirim ${error instanceof Error ? error.message : "gangguan"}`);
  }
}

function readRequestBody(req: IncomingMessage): Promise<Buffer> {
  if (req.method === "GET" || req.method === "HEAD") return Promise.resolve(Buffer.alloc(0));
  const parsed = Number(req.headers["content-length"]);
  const expected = Number.isFinite(parsed) && parsed >= 0 ? parsed : null;
  if (expected === 0) return Promise.resolve(Buffer.alloc(0));
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let total = 0;
    let settled = false;
    const finish = (error?: Error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      req.removeListener("data", onData);
      req.removeListener("end", onEnd);
      req.removeListener("error", onError);
      if (error) reject(error);
      else resolve(total > 0 ? Buffer.concat(chunks, total) : Buffer.alloc(0));
    };
    const timer = setTimeout(() => finish(new Error("Badan permintaan belum lengkap.")), 8_000);
    const onData = (chunk: Buffer) => {
      chunks.push(chunk);
      total += chunk.length;
      if (expected !== null && total >= expected) finish();
    };
    const onEnd = () => finish();
    const onError = (error: Error) => finish(error);
    req.on("data", onData);
    req.on("end", onEnd);
    req.on("error", onError);
  });
}

export async function handleNodeApi(req: IncomingMessage, res: ServerResponse, env: ApiEnv) {
  const url = new URL(req.url ?? "", "http://localhost");
  const raw = await readRequestBody(req);
  let body: Record<string, unknown> = {};
  if (raw.length > 0) {
    try {
      body = JSON.parse(raw.toString("utf8")) as Record<string, unknown>;
    } catch (error) {
      const detail = error instanceof Error ? error.message : "bukan JSON";
      console.error(`[api] permintaan bukan JSON ${url.pathname} ${detail.slice(0, 160)}`);
      sendJson(res, 400, { error: "Format data tidak valid.", statusText: "failed", detail: detail.slice(0, 160) });
      return;
    }
  }
  const secretHeader = req.headers["x-callback-secret"];
  const mentariHeader = req.headers["x-mentari-token"];
  const mentariToken = (Array.isArray(mentariHeader) ? mentariHeader[0] : mentariHeader || "").replace(/^Bearer\s+/i, "").replace(/\s+/g, "");
  const authorizationHeader = req.headers.authorization;
  const authorization = mentariToken
    ? `Bearer ${mentariToken}`
    : (Array.isArray(authorizationHeader) ? authorizationHeader[0] : authorizationHeader || "");
  const result = await handleApi({
    method: req.method ?? "GET",
    pathname: url.pathname,
    search: url.search,
    authorization,
    callbackSecret: Array.isArray(secretHeader) ? secretHeader[0] : secretHeader ?? "",
    body,
    env,
  });
  sendJson(res, result.status, result.body ?? { error: "VPS membalas kosong. Nominal tidak diubah.", statusText: "failed" });
}
