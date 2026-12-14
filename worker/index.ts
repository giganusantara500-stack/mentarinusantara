import { connect } from "cloudflare:sockets";

interface Env {
  ASSETS: {
    fetch(request: Request): Promise<Response>;
  };
}

const UPSTREAM_HOST = "139.190.102.196";
const UPSTREAM_PORT = 8787;

function isApiPath(pathname: string) {
  return pathname === "/api" || pathname.startsWith("/api/");
}

function headerValue(request: Request, name: string) {
  return (request.headers.get(name) ?? "").replace(/[\r\n]/g, "").trim();
}

function authorizationValue(request: Request) {
  const raw = headerValue(request, "authorization");
  if (!raw || raw.length > 100_000) return "";
  const bearer = raw.match(/^Bearer\s+(.+)$/i);
  if (!bearer) return raw;
  const token = bearer[1].replace(/\s+/g, "");
  if (!token) return "";
  return `Bearer ${token}`;
}

function mentariToken(request: Request) {
  const value = headerValue(request, "x-mentari-token").replace(/^Bearer\s+/i, "").replace(/\s+/g, "");
  if (!value || value.length > 100_000) return "";
  return value;
}

function encodeRequest(method: string, path: string, request: Request, body: Uint8Array | null) {
  const lines = [`${method} ${path} HTTP/1.1`, `Host: ${UPSTREAM_HOST}:${UPSTREAM_PORT}`, "Connection: close"];
  const token = mentariToken(request);
  const authorization = authorizationValue(request);
  if (token) lines.push(`X-Mentari-Token: ${token}`);
  else if (authorization) lines.push(`Authorization: ${authorization}`);
  const contentType = headerValue(request, "content-type");
  if (body && contentType && contentType.length <= 200) lines.push(`Content-Type: ${contentType}`);
  const callbackSecret = headerValue(request, "x-callback-secret");
  if (callbackSecret && callbackSecret.length <= 256) lines.push(`X-Callback-Secret: ${callbackSecret}`);
  if (body) lines.push(`Content-Length: ${body.byteLength}`);
  const head = new TextEncoder().encode(`${lines.join("\r\n")}\r\n\r\n`);
  if (!body || body.byteLength === 0) return head;
  const out = new Uint8Array(head.byteLength + body.byteLength);
  out.set(head, 0);
  out.set(body, head.byteLength);
  return out;
}

function concat(chunks: Uint8Array[], total: number) {
  const out = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return out;
}

function responseFraming(raw: Uint8Array) {
  const splitAt = headerEnd(raw);
  if (splitAt < 0) return { splitAt, chunked: false, contentLength: null as number | null, complete: false };
  const lines = new TextDecoder().decode(raw.subarray(0, splitAt)).split("\r\n").slice(1);
  let chunked = false;
  let contentLength: number | null = null;
  for (const line of lines) {
    const colon = line.indexOf(":");
    if (colon <= 0) continue;
    const name = line.slice(0, colon).trim().toLowerCase();
    const value = line.slice(colon + 1).trim().toLowerCase();
    if (name === "transfer-encoding" && value.includes("chunked")) chunked = true;
    if (name === "content-length") {
      const parsed = Number(value);
      if (Number.isFinite(parsed) && parsed >= 0) contentLength = parsed;
    }
  }
  const body = raw.subarray(splitAt + 4);
  const byLength = contentLength !== null && body.byteLength >= contentLength;
  const chunkDone = chunked && /(?:^|\r\n)0\r\n\r\n\s*$/.test(new TextDecoder().decode(body));
  return { splitAt, chunked, contentLength, complete: chunked ? chunkDone : byLength };
}

function responseReady(raw: Uint8Array) {
  const framed = responseFraming(raw);
  if (framed.complete) return true;
  if (framed.splitAt >= 0 && framed.contentLength === null && !framed.chunked) {
    return bodyIsJson(raw.subarray(framed.splitAt + 4));
  }
  return false;
}

async function readHttpMessage(reader: ReadableStreamDefaultReader<Uint8Array>, waitMs: number) {
  const chunks: Uint8Array[] = [];
  let total = 0;
  const deadline = Date.now() + waitMs;
  while (Date.now() < deadline) {
    const remaining = Math.max(1, deadline - Date.now());
    let timer: ReturnType<typeof setTimeout> | undefined;
    const incoming = reader.read().then(
      (result) => ({ result, timeout: false as const, lost: "" }),
      (error: unknown) => ({ result: undefined, timeout: false as const, lost: error instanceof Error ? error.message : "Network connection lost." }),
    );
    const outcome = await Promise.race([
      incoming,
      new Promise<{ result?: undefined; timeout: true; lost?: undefined }>((resolve) => {
        timer = setTimeout(() => resolve({ timeout: true }), remaining);
      }),
    ]);
    if (timer) clearTimeout(timer);
    if (outcome.timeout) break;
    if (outcome.lost) {
      if (total > 0) {
        const raw = concat(chunks, total);
        if (responseReady(raw)) return raw;
      }
      throw new Error(outcome.lost);
    }
    const value = outcome.result?.value;
    if (value && value.byteLength > 0) {
      chunks.push(value);
      total += value.byteLength;
      const raw = concat(chunks, total);
      if (responseReady(raw)) return raw;
      continue;
    }
    if (outcome.result?.done) {
      if (total > 0) return concat(chunks, total);
      throw new Error("empty");
    }
  }
  if (total > 0) return concat(chunks, total);
  throw new Error("timeout");
}

function headerEnd(bytes: Uint8Array) {
  for (let i = 0; i + 3 < bytes.length; i++) {
    if (bytes[i] === 13 && bytes[i + 1] === 10 && bytes[i + 2] === 13 && bytes[i + 3] === 10) return i;
  }
  return -1;
}

function decodeChunks(body: Uint8Array) {
  const parts: Uint8Array[] = [];
  let offset = 0;
  const decoder = new TextDecoder();
  while (offset < body.length) {
    let lineEnd = offset;
    while (lineEnd + 1 < body.length && !(body[lineEnd] === 13 && body[lineEnd + 1] === 10)) lineEnd++;
    if (lineEnd + 1 >= body.length) break;
    const size = Number.parseInt(decoder.decode(body.subarray(offset, lineEnd)).split(";", 1)[0].trim(), 16);
    if (!Number.isFinite(size) || size < 0) break;
    offset = lineEnd + 2;
    if (size === 0) break;
    if (offset + size > body.length) break;
    parts.push(body.subarray(offset, offset + size));
    offset += size + 2;
  }
  const total = parts.reduce((sum, part) => sum + part.byteLength, 0);
  const out = new Uint8Array(total);
  let cursor = 0;
  for (const part of parts) {
    out.set(part, cursor);
    cursor += part.byteLength;
  }
  return out;
}

function bodyIsJson(bytes: Uint8Array) {
  const text = new TextDecoder().decode(bytes).replace(/^\uFEFF/, "").trim();
  if (!text.startsWith("{") && !text.startsWith("[")) return false;
  try {
    const parsed = JSON.parse(text) as unknown;
    return parsed !== null && typeof parsed === "object";
  } catch {
    return false;
  }
}

function incompleteAnswer(kind: ProxyKind, reason: string) {
  console.log(`[proxy] jawaban tidak utuh ${reason}`);
  const headers = { "x-mentari-proxy": "incomplete", "content-type": "application/json; charset=utf-8" };
  if (kind === "payment") {
    return Response.json({
      error: "Jawaban pembayaran terputus sebelum header HTTP. Cek status sebelum mengulang. Saldo hanya terpotong bila status Sukses.",
      statusText: "pending",
      uncertain: true,
      balanceUnavailable: true,
      detail: reason.slice(0, 160),
    }, { status: 504, headers });
  }
  return Response.json({
    error: kind === "inquiry"
      ? `Jawaban VPS belum lengkap (${reason}). Nominal tidak diubah.`
      : kind === "account"
        ? "Jawaban penyimpanan akun terputus. Cek daftar loket sebelum mencoba lagi. Saldo tidak berubah."
      : kind === "read"
        ? "Jawaban saldo terputus sebelum header HTTP. Angka di layar tidak diubah menjadi Rp0."
        : "Jawaban VPS terputus. Ulangi permintaan.",
    statusText: "failed",
    balanceUnavailable: true,
    salesUnavailable: kind === "read",
    retryable: kind === "read" || kind === "inquiry",
    detail: reason.slice(0, 160),
  }, { status: 504, headers });
}

function httpStart(raw: Uint8Array) {
  for (let i = 0; i + 5 < raw.length; i += 1) {
    if (raw[i] === 72 && raw[i + 1] === 84 && raw[i + 2] === 84 && raw[i + 3] === 80 && raw[i + 4] === 47) return i;
  }
  return 0;
}

function parseHttpResponse(raw: Uint8Array, kind: ProxyKind): Response {
  const message = raw.subarray(httpStart(raw));
  const splitAt = headerEnd(message);
  if (splitAt < 0) {
    if (bodyIsJson(message)) return new Response(message, { status: 200, headers: { "content-type": "application/json; charset=utf-8" } });
    return incompleteAnswer(kind, `tanpa header HTTP, ${message.byteLength} byte`);
  }
  const head = new TextDecoder().decode(message.subarray(0, splitAt));
  const lines = head.split("\r\n");
  const match = /^HTTP\/1\.[01] (\d{3})(?: (.*))?$/.exec(lines[0] ?? "");
  if (!match) return incompleteAnswer(kind, `status tidak dikenali, ${message.byteLength} byte`);
  const status = Number(match[1]);
  const statusText = match[2] ?? "";
  const headers = new Headers();
  let chunked = false;
  let contentLength: number | null = null;
  for (const line of lines.slice(1)) {
    const colon = line.indexOf(":");
    if (colon <= 0) continue;
    const name = line.slice(0, colon).trim();
    const value = line.slice(colon + 1).trim();
    if (/[\r\n]/.test(value)) continue;
    const lower = name.toLowerCase();
    if (lower === "transfer-encoding") {
      chunked = value.toLowerCase().includes("chunked");
      continue;
    }
    if (lower === "connection" || lower === "keep-alive") continue;
    if (lower === "content-length") {
      const parsed = Number(value);
      if (Number.isFinite(parsed) && parsed >= 0) contentLength = parsed;
    }
    headers.append(name, value);
  }
  const framed = responseFraming(message);
  let body = message.subarray(splitAt + 4);
  if (chunked) body = decodeChunks(body);
  else if (contentLength !== null && body.byteLength >= contentLength) body = body.subarray(0, contentLength);
  if (!framed.complete && status !== 204 && status !== 304 && !bodyIsJson(body)) {
    const expected = framed.contentLength == null ? "tanpa panjang" : `panjang ${framed.contentLength}`;
    return incompleteAnswer(kind, `badan ${body.byteLength} byte, ${expected}, HTTP ${status}`);
  }
  if (status === 204 || status === 304) return new Response(null, { status, statusText, headers });
  if (status >= 400 && !bodyIsJson(body)) {
    const detail = new TextDecoder().decode(body).replace(/\s+/g, " ").trim().slice(0, 160);
    return Response.json({
      error: status === 404
        ? "Permintaan kolektif tidak ditemukan di server. Saldo tidak diubah."
        : "Server menolak permintaan. Saldo tidak diubah.",
      statusText: "failed",
      detail,
    }, { status });
  }
  headers.set("content-length", String(body.byteLength));
  return new Response(body, { status, statusText, headers });
}

type ProxyKind = "read" | "deposit" | "inquiry" | "payment" | "account" | "write";

function requestKind(method: string, pathname: string): ProxyKind {
  if (pathname === "/api/biller/inquiry" || pathname === "/api/biller/inquiry-batch") return "inquiry";
  if (pathname === "/api/accounts" || (method === "POST" && (pathname === "/api/create-account" || pathname === "/api/reset-password"))) return "account";
  if (method === "GET" || method === "HEAD") return "read";
  if (method === "POST" && pathname === "/api/deposits") return "deposit";
  if (method === "POST" && (pathname === "/api/loket-sales" || pathname.startsWith("/api/biller/"))) return "payment";
  return "write";
}

function waitBudget(kind: ProxyKind) {
  // Di bawah batas putus browser, dan di atas batas VPS, supaya JSON sempat sampai.
  if (kind === "payment") return 80_000;
  if (kind === "account") return 45_000;
  if (kind === "inquiry") return 26_000;
  if (kind === "deposit") return 26_000;
  return 16_000;
}

function transportFailure(kind: ProxyKind, timedOut: boolean, detail: string, path = "") {
  const clipped = detail.slice(0, 160);
  if (kind === "inquiry") {
    return Response.json({
      error: timedOut
        ? "Cek tagihan belum mendapat jawaban dari VPS. Nominal tidak diubah menjadi Rp0."
        : "Jawaban VPS belum lengkap. Nominal tidak diubah.",
      statusText: "failed",
      balanceUnavailable: true,
      detail: clipped,
    }, { status: 504 });
  }
  if (kind === "read") {
    return Response.json({
      error: timedOut
        ? "Saldo dan transaksi belum terbaca tepat waktu. Angka di layar tidak diubah menjadi Rp0."
        : "Sambungan ke server terputus saat membaca saldo. Angka di layar tidak diubah menjadi Rp0.",
      statusText: "failed",
      balanceUnavailable: true,
      salesUnavailable: true,
      retryable: !timedOut,
      detail: clipped,
    }, { status: 504 });
  }
  if (kind === "deposit") {
    const deciding = path.includes("/deposits/decide");
    return Response.json({
      error: deciding
        ? (timedOut
          ? "Persetujuan deposit belum dijawab tepat waktu. Cek status tiket dan saldo sebelum menyetujui lagi. Saldo tidak berubah bila status masih menunggu."
          : "Server menolak jawaban persetujuan deposit. Status tiket dan saldo tidak diubah. Coba lagi setelah daftar dimuat ulang.")
        : "Server belum mengonfirmasi tiket deposit. Daftar tiket dimuat ulang. Tiket yang sama tidak dibuat ganda dan saldo tidak berubah.",
      statusText: "failed",
      balanceUnavailable: true,
      uncertain: true,
      retryable: false,
      detail: clipped,
    }, { status: 504 });
  }
  if (kind === "payment") {
    return Response.json({
      error: timedOut
        ? "Pembayaran belum mendapat jawaban tepat waktu. Cek status sebelum mengulang. Saldo hanya terpotong bila status Sukses."
        : "Jawaban pembayaran terputus. Cek status sebelum mengulang. Saldo tidak diubah menjadi Rp0.",
      statusText: timedOut ? "pending" : "failed",
      balanceUnavailable: true,
      uncertain: true,
      detail: clipped,
    }, { status: 504 });
  }
  if (kind === "account") {
    const listing = path.startsWith("/api/accounts");
    return Response.json({
      error: listing
        ? (timedOut
          ? "Daftar loket belum terbaca tepat waktu. Muat ulang halaman. Data loket yang sudah ada tidak dihapus."
          : "Sambungan terputus saat membaca daftar loket. Muat ulang halaman.")
        : (timedOut
          ? "Penyimpanan akun belum selesai dijawab. Cek daftar loket sebelum mencoba lagi. Saldo tidak berubah."
          : "Sambungan terputus saat menyimpan akun. Cek daftar loket sebelum mencoba lagi. Saldo tidak berubah."),
      statusText: "failed",
      uncertain: true,
      detail: clipped,
    }, { status: 504 });
  }
  return Response.json({
    error: timedOut
      ? "Server belum selesai menjawab. Data saldo tidak diubah menjadi Rp0."
      : "Sambungan ke server terputus. Data saldo tidak diubah menjadi Rp0.",
    statusText: "failed",
    balanceUnavailable: true,
    uncertain: true,
    detail: clipped,
  }, { status: 504 });
}

function aborted(error: unknown) {
  return error instanceof Error && (error.name === "AbortError" || error.name === "TimeoutError" || error.message === "timeout");
}

async function writeAll(writer: WritableStreamDefaultWriter<Uint8Array>, bytes: Uint8Array) {
  const limit = 16 * 1024;
  for (let offset = 0; offset < bytes.byteLength; offset += limit) {
    const chunk = bytes.subarray(offset, Math.min(bytes.byteLength, offset + limit));
    let timer: ReturnType<typeof setTimeout> | undefined;
    await Promise.race([
      writer.write(chunk),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error("timeout")), 8_000);
      }),
    ]).finally(() => {
      if (timer) clearTimeout(timer);
    });
  }
  await writer.ready;
}

async function exchange(method: string, path: string, request: Request, body: Uint8Array | null, waitMs: number) {
  const socket = connect({ hostname: UPSTREAM_HOST, port: UPSTREAM_PORT }, { secureTransport: "off", allowHalfOpen: true });
  socket.closed.catch(() => undefined);
  const kill = () => { try { socket.close(); } catch { /* soket sudah tertutup */ } };
  const killTimer = setTimeout(kill, waitMs + 1_000);
  let reader: ReadableStreamDefaultReader<Uint8Array> | undefined;
  let writer: WritableStreamDefaultWriter<Uint8Array> | undefined;
  try {
    let openedTimer: ReturnType<typeof setTimeout> | undefined;
    await Promise.race([
      socket.opened,
      new Promise<never>((_, reject) => {
        openedTimer = setTimeout(() => reject(new Error("timeout")), Math.min(5_000, waitMs));
      }),
    ]).finally(() => {
      if (openedTimer) clearTimeout(openedTimer);
    });
    writer = socket.writable.getWriter();
    const payload = encodeRequest(method, path, request, body);
    // Tulis sampai selesai, baru baca. Menulis dan melepas kunci bersamaan
    // membuat jawaban tidak pernah menjadi HTTP response di browser.
    let writeTimer: ReturnType<typeof setTimeout> | undefined;
    await Promise.race([
      payload.byteLength <= 60_000 ? writer.write(payload) : writeAll(writer, payload),
      new Promise<never>((_, reject) => {
        writeTimer = setTimeout(() => {
          kill();
          reject(new Error("timeout"));
        }, Math.min(8_000, waitMs));
      }),
    ]).finally(() => {
      if (writeTimer) clearTimeout(writeTimer);
    });
    reader = socket.readable.getReader();
    return await readHttpMessage(reader, waitMs);
  } finally {
    clearTimeout(killTimer);
    try { reader?.releaseLock(); } catch { /* pembaca sudah lepas */ }
    try { writer?.releaseLock(); } catch { /* penulis sudah lepas */ }
    kill();
  }
}

async function proxyApi(request: Request): Promise<Response> {
  const incoming = new URL(request.url);
  const method = request.method.toUpperCase();
  const path = `${incoming.pathname}${incoming.search}` || "/";
  if (/[\r\n\s]/.test(method) || /[\r\n]/.test(path)) {
    return Response.json({ error: "Permintaan tidak valid." }, { status: 400 });
  }

  const hasBody = method !== "GET" && method !== "HEAD";
  const body = hasBody ? new Uint8Array(await request.arrayBuffer()) : null;
  const kind = requestKind(method, incoming.pathname);
  const waitMs = waitBudget(kind);
  const started = Date.now();
  try {
    return parseHttpResponse(await exchange(method, path, request, body, waitMs), kind);
  } catch (error) {
    const detail = error instanceof Error ? error.message : "gangguan";
    const timedOut = aborted(error);
    const immediateEmpty = detail === "empty" && kind === "read" && Date.now() - started < 800;
    console.log(`[proxy] ${timedOut ? "waktu habis" : "sambungan putus"} ${incoming.pathname} ${detail.slice(0, 120)}`);
    if (!immediateEmpty) return transportFailure(kind, timedOut, detail === "empty" ? "tanpa header HTTP, 0 byte" : detail, incoming.pathname);
  }
  try {
    return parseHttpResponse(await exchange(method, path, request, body, waitMs), kind);
  } catch (error) {
    const detail = error instanceof Error ? error.message : "gangguan";
    console.log(`[proxy] ulang gagal ${incoming.pathname} ${detail.slice(0, 120)}`);
    return transportFailure(kind, aborted(error), detail === "empty" ? "tanpa header HTTP, 0 byte" : detail, incoming.pathname);
  }
}

const corsHeaders: Record<string, string> = {
  "access-control-allow-origin": "*",
  "access-control-allow-headers": "authorization, content-type, x-callback-secret, x-mentari-token, apikey, x-client-info",
  "access-control-allow-methods": "GET, POST, PUT, OPTIONS",
  "access-control-max-age": "86400",
};

function withCors(response: Response) {
  const headers = new Headers(response.headers);
  for (const [key, value] of Object.entries(corsHeaders)) headers.set(key, value);
  return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
}

function isHtml(response: Response) {
  return (response.headers.get("content-type") || "").includes("text/html");
}

function rolloutBucket(request: Request) {
  const ip = request.headers.get("cf-connecting-ip") || "0";
  const day = new Date().toISOString().slice(0, 10);
  let hash = 0;
  const text = `${ip}|${day}`;
  for (let index = 0; index < text.length; index += 1) hash = (Math.imul(hash, 33) + text.charCodeAt(index)) >>> 0;
  return hash % 100;
}

function rolloutPercent(pathname: string, text: string) {
  if (pathname.endsWith(".json")) {
    try {
      const value = Number((JSON.parse(text) as { rollout?: unknown }).rollout);
      if (Number.isFinite(value)) return Math.max(0, Math.min(100, Math.round(value)));
    } catch {
      return 100;
    }
  }
  const match = text.match(/^rollout:\s*(\d+)/m);
  if (!match) return 100;
  return Math.max(0, Math.min(100, Number(match[1]) || 0));
}

function neuterFeed(pathname: string, text: string) {
  if (pathname.endsWith(".json")) {
    try {
      const data = JSON.parse(text) as Record<string, unknown>;
      data.version = "0.0.0";
      data.url = "";
      data.minVersion = "";
      return JSON.stringify(data);
    } catch {
      return text;
    }
  }
  return text
    .replace(/^version:\s*.+$/m, "version: 0.0.0")
    .replace(/^minVersion:\s*.+$/m, "minVersion: 0.0.0");
}

function desktopFeedPath(pathname: string) {
  return pathname === "/desktop-print.json" || pathname === "/desktop-release.json" || pathname === "/desktop/latest.yml";
}

async function serveDesktopFeed(request: Request, env: Env, pathname: string): Promise<Response> {
  const asset = await env.ASSETS.fetch(request);
  const headers = new Headers(asset.headers);
  headers.set("cache-control", "no-store");
  headers.set("access-control-allow-origin", "*");
  if (!asset.ok) return new Response(asset.body, { status: asset.status, headers });
  const text = await asset.text();
  const release = pathname !== "/desktop-print.json";
  const admitted = !release || rolloutBucket(request) < rolloutPercent(pathname, text);
  const body = admitted ? text : neuterFeed(pathname, text);
  headers.set("content-type", pathname.endsWith(".yml") ? "text/yaml; charset=utf-8" : "application/json; charset=utf-8");
  return new Response(body, { status: 200, headers });
}

async function serveAsset(request: Request, env: Env): Promise<Response> {
  const { pathname } = new URL(request.url);
  if (desktopFeedPath(pathname)) return serveDesktopFeed(request, env, pathname);
  const asset = await env.ASSETS.fetch(request);
  if (pathname.startsWith("/assets/")) {
    if (isHtml(asset)) {
      return new Response("Aset tidak ditemukan.", {
        status: 404,
        headers: {
          "content-type": "text/plain; charset=utf-8",
          "cache-control": "no-store",
        },
      });
    }
    const headers = new Headers(asset.headers);
    headers.set("access-control-allow-origin", "*");
    return new Response(asset.body, { status: asset.status, statusText: asset.statusText, headers });
  }
  if (isHtml(asset)) {
    const headers = new Headers(asset.headers);
    headers.set("cache-control", "no-cache");
    return new Response(asset.body, { status: asset.status, statusText: asset.statusText, headers });
  }
  return asset;
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const { pathname } = new URL(request.url);
    if (!isApiPath(pathname)) return serveAsset(request, env);
    if (request.method.toUpperCase() === "OPTIONS") return new Response(null, { status: 204, headers: corsHeaders });
    return withCors(await proxyApi(request));
  },
};
