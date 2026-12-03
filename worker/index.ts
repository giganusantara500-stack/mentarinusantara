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
  const value = request.headers.get(name)?.trim() ?? "";
  if (!value || /[\r\n]/.test(value)) return "";
  return value;
}

function authorizationValue(request: Request) {
  const value = headerValue(request, "authorization");
  const bearer = /Bearer\s+\S+/i.exec(value);
  return bearer ? bearer[0] : value;
}

function encodeRequest(method: string, path: string, request: Request, body: Uint8Array | null) {
  const lines = [`${method} ${path} HTTP/1.1`, `Host: ${UPSTREAM_HOST}:${UPSTREAM_PORT}`, "Connection: close"];
  const authorization = authorizationValue(request);
  if (authorization) lines.push(`Authorization: ${authorization}`);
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

async function readHttpMessage(stream: ReadableStream<Uint8Array>) {
  const reader = stream.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (value && value.byteLength > 0) {
        chunks.push(value);
        total += value.byteLength;
      }
      const raw = concat(chunks, total);
      if (responseReady(raw) || done) return raw;
    }
  } finally {
    reader.releaseLock();
  }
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
  headers.set("content-length", String(body.byteLength));
  return new Response(body, { status, statusText, headers });
}

type ProxyKind = "read" | "deposit" | "inquiry" | "payment" | "write";

function requestKind(method: string, pathname: string): ProxyKind {
  if (pathname === "/api/biller/inquiry" || pathname === "/api/biller/inquiry-batch") return "inquiry";
  if (method === "GET" || method === "HEAD") return "read";
  if (method === "POST" && pathname === "/api/deposits") return "deposit";
  if (method === "POST" && (pathname === "/api/loket-sales" || pathname.startsWith("/api/biller/"))) return "payment";
  return "write";
}

function waitBudget(kind: ProxyKind) {
  // Harus lebih lama dari batas VPS supaya Worker menerima JSON, bukan soket yang sudah ditutup.
  if (kind === "payment") return 80_000;
  if (kind === "inquiry") return 42_000;
  if (kind === "deposit") return 30_000;
  return 18_000;
}

function transportFailure(kind: ProxyKind, timedOut: boolean, detail: string) {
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
    return Response.json({
      error: "Server belum mengonfirmasi tiket deposit. Daftar tiket dimuat ulang. Tiket yang sama tidak dibuat ganda dan saldo tidak berubah.",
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

async function fetchUpstream(method: string, path: string, request: Request, body: Uint8Array | null, waitMs: number) {
  const headers = new Headers();
  const authorization = authorizationValue(request);
  if (authorization) headers.set("authorization", authorization);
  const contentType = headerValue(request, "content-type");
  if (body && body.byteLength > 0 && contentType) headers.set("content-type", contentType);
  const callbackSecret = headerValue(request, "x-callback-secret");
  if (callbackSecret) headers.set("x-callback-secret", callbackSecret);
  headers.set("accept", "application/json");
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), waitMs);
  try {
    const response = await fetch(`http://${UPSTREAM_HOST}:${UPSTREAM_PORT}${path}`, {
      method,
      headers,
      body: body && body.byteLength > 0 ? body : undefined,
      signal: controller.signal,
      redirect: "manual",
      cache: "no-store",
    });
    const bytes = new Uint8Array(await response.arrayBuffer());
    const out = new Headers();
    out.set("content-type", response.headers.get("content-type") || "application/json; charset=utf-8");
    return new Response(bytes, { status: response.status, statusText: response.statusText, headers: out });
  } finally {
    clearTimeout(timer);
  }
}

async function exchange(method: string, path: string, request: Request, body: Uint8Array | null, waitMs: number) {
  const socket = connect({ hostname: UPSTREAM_HOST, port: UPSTREAM_PORT }, { secureTransport: "off", allowHalfOpen: true });
  let timer: ReturnType<typeof setTimeout> | undefined;
  let pending: Promise<Uint8Array> | undefined;
  try {
    await socket.opened;
    const writer = socket.writable.getWriter();
    await writer.write(encodeRequest(method, path, request, body));
    try {
      await writer.close();
    } catch {
      try { writer.releaseLock(); } catch { /* penulis sudah lepas */ }
    }
    pending = readHttpMessage(socket.readable);
    return await Promise.race([
      pending,
      new Promise<Uint8Array>((_resolve, reject) => {
        timer = setTimeout(() => reject(new Error("timeout")), waitMs);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
    pending?.catch(() => undefined);
    try {
      await socket.close();
    } catch {
      /* soket sudah tertutup */
    }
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
  try {
    const upstream = await fetchUpstream(method, path, request, body, waitMs);
    const type = upstream.headers.get("content-type") || "";
    if (upstream.status >= 500 && !type.includes("json")) {
      const text = await upstream.clone().text();
      if (!text.trim().startsWith("{") && !text.trim().startsWith("[")) {
        return transportFailure(kind, upstream.status === 522 || upstream.status === 524, `HTTP ${upstream.status}`);
      }
    }
    return upstream;
  } catch (error) {
    const timedOut = aborted(error);
    const detail = error instanceof Error ? error.message : "gangguan";
    console.log(`[proxy] fetch ${timedOut ? "waktu habis" : "gagal"} ${incoming.pathname} ${detail.slice(0, 120)}`);
    if (timedOut || kind === "payment") return transportFailure(kind, timedOut, detail);
    try {
      console.log(`[proxy] soket ${incoming.pathname}`);
      const raw = await exchange(method, path, request, body, waitMs);
      return parseHttpResponse(raw, kind);
    } catch (socketError) {
      const socketTimedOut = aborted(socketError);
      const socketDetail = socketError instanceof Error ? socketError.message : detail;
      console.log(`[proxy] soket ${socketTimedOut ? "waktu habis" : "putus"} ${incoming.pathname} ${socketDetail.slice(0, 120)}`);
      return transportFailure(kind, socketTimedOut, socketDetail);
    }
  }
}

const corsHeaders: Record<string, string> = {
  "access-control-allow-origin": "*",
  "access-control-allow-headers": "authorization, content-type, x-callback-secret, apikey, x-client-info",
  "access-control-allow-methods": "GET, POST, PUT, OPTIONS",
  "access-control-max-age": "86400",
};

function withCors(response: Response) {
  const headers = new Headers(response.headers);
  for (const [key, value] of Object.entries(corsHeaders)) headers.set(key, value);
  return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const { pathname } = new URL(request.url);
    if (!isApiPath(pathname)) return env.ASSETS.fetch(request);
    if (request.method.toUpperCase() === "OPTIONS") return new Response(null, { status: 204, headers: corsHeaders });
    return withCors(await proxyApi(request));
  },
};
