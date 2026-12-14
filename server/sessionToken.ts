import { createHmac, createPublicKey, timingSafeEqual, verify, type JsonWebKey, type KeyObject } from "node:crypto";
import { request as httpRequest } from "node:http";
import { request as httpsRequest } from "node:https";

export interface VerifiedUser {
  id: string;
  email: string;
  user_metadata: Record<string, unknown>;
}

export type TokenFailure = "" | "invalid" | "unread" | "mismatch";

interface TokenEnv {
  supabaseUrl: string;
  anonKey: string;
}

const FAT_TOKEN = 3_072;
const OVERFLOW = new Set([413, 431, 502, 503, 520, 524]);
const jwksCache = new Map<string, { at: number; keys: JsonWebKey[] }>();

const collectivesStored = new Set<string>();

export function markCollectivesStored(userId: string) {
  if (userId) collectivesStored.add(userId);
}

export function metadataForAuth(userId: string, metadata: Record<string, unknown> | null | undefined, extra: Record<string, unknown> = {}) {
  const next: Record<string, unknown> = { ...(metadata ?? {}), ...extra };
  if (collectivesStored.has(userId)) delete next.collectives;
  return next;
}

export async function ensureCollectivesOffToken(env: { supabaseUrl: string; serviceRoleKey: string }, userId: string) {
  if (!userId || collectivesStored.has(userId)) return;
  const loaded = await import("./ops");
  await loaded.releaseJwtCollectives(env, userId);
}

function requestJson(url: string, headers: Record<string, string>, timeoutMs: number): Promise<{ status: number; body: unknown }> {
  return new Promise((resolve, reject) => {
    const target = new URL(url);
    const transport = target.protocol === "http:" ? httpRequest : httpsRequest;
    const req = transport({
      protocol: target.protocol,
      hostname: target.hostname,
      port: target.port || undefined,
      path: `${target.pathname}${target.search}`,
      method: "GET",
      headers: { ...headers, Accept: "application/json", Connection: "close", Host: target.host },
      timeout: timeoutMs,
    }, (res) => {
      const chunks: Buffer[] = [];
      res.on("data", (chunk: Buffer) => chunks.push(chunk));
      res.on("end", () => {
        clearTimeout(killer);
        const text = Buffer.concat(chunks).toString("utf8");
        let body: unknown = null;
        if (text) {
          try {
            body = JSON.parse(text);
          } catch {
            body = { message: text.slice(0, 180) };
          }
        }
        resolve({ status: res.statusCode || 0, body });
      });
    });
    const killer = setTimeout(() => req.destroy(new Error("timeout")), timeoutMs);
    req.on("error", (error) => {
      clearTimeout(killer);
      reject(error);
    });
    req.on("timeout", () => req.destroy(new Error("timeout")));
    req.end();
  });
}

function authMessage(body: unknown) {
  if (!body || typeof body !== "object") return "";
  const record = body as Record<string, unknown>;
  return String(record.message || record.msg || record.error || record.error_description || "");
}

function userFromRemote(body: unknown): VerifiedUser | null {
  if (!body || typeof body !== "object") return null;
  const record = body as { id?: unknown; email?: unknown; user_metadata?: unknown; user?: { id?: unknown; email?: unknown; user_metadata?: unknown } };
  const id = String(record.id || record.user?.id || "");
  if (!id) return null;
  const metadata = record.user_metadata ?? record.user?.user_metadata;
  return {
    id,
    email: String(record.email || record.user?.email || ""),
    user_metadata: metadata && typeof metadata === "object" ? metadata as Record<string, unknown> : {},
  };
}

function decodeJson(part: string): Record<string, unknown> | null {
  try {
    const parsed = JSON.parse(Buffer.from(part, "base64url").toString("utf8"));
    return parsed && typeof parsed === "object" ? parsed as Record<string, unknown> : null;
  } catch {
    return null;
  }
}

function issMatches(iss: unknown, supabaseUrl: string) {
  if (typeof iss !== "string" || !iss || !supabaseUrl) return false;
  try {
    return new URL(iss).host === new URL(supabaseUrl).host;
  } catch {
    return false;
  }
}

function userFromPayload(payload: Record<string, unknown>): VerifiedUser | null {
  const id = typeof payload.sub === "string" ? payload.sub : "";
  if (!id) return null;
  const metadata = payload.user_metadata;
  return {
    id,
    email: typeof payload.email === "string" ? payload.email : "",
    user_metadata: metadata && typeof metadata === "object" ? metadata as Record<string, unknown> : {},
  };
}

function claimsAccepted(payload: Record<string, unknown>, env: TokenEnv) {
  const now = Math.floor(Date.now() / 1000);
  const exp = Number(payload.exp);
  const nbf = Number(payload.nbf ?? 0);
  if (!Number.isFinite(exp) || exp < now - 30) return false;
  if (Number.isFinite(nbf) && nbf > now + 30) return false;
  if (!issMatches(payload.iss, env.supabaseUrl)) return false;
  if (payload.role === "anon") return false;
  return true;
}

async function signingKeys(env: TokenEnv, force: boolean): Promise<JsonWebKey[] | null> {
  const cached = jwksCache.get(env.supabaseUrl);
  if (!force && cached && Date.now() - cached.at < 10 * 60 * 1000) return cached.keys;
  try {
    const response = await requestJson(`${env.supabaseUrl.replace(/\/$/, "")}/auth/v1/.well-known/jwks.json`, {
      apikey: env.anonKey,
    }, 5_000);
    const body = response.body as { keys?: unknown } | null;
    if (response.status < 200 || response.status >= 300 || !Array.isArray(body?.keys)) return null;
    const keys = body.keys.filter((key): key is JsonWebKey => Boolean(key) && typeof key === "object");
    jwksCache.set(env.supabaseUrl, { at: Date.now(), keys });
    return keys;
  } catch {
    return null;
  }
}

function keyFor(keys: JsonWebKey[], kid: string, alg: string) {
  const sameAlg = keys.filter((key) => !key.alg || key.alg === alg);
  return sameAlg.find((key) => key.kid === kid) || (!kid && sameAlg.length === 1 ? sameAlg[0] : undefined);
}

function signatureMatches(alg: string, data: Buffer, signature: Buffer, jwk: JsonWebKey) {
  const key: KeyObject = createPublicKey({ key: jwk, format: "jwk" });
  if (alg === "ES256") return verify("sha256", data, { key, dsaEncoding: "ieee-p1363" }, signature);
  if (alg === "RS256") return verify("RSA-SHA256", data, key, signature);
  return false;
}

function hmacMatches(data: Buffer, signature: Buffer) {
  const secret = (process.env.SUPABASE_JWT_SECRET || "").trim();
  if (!secret) return false;
  const expected = createHmac("sha256", secret).update(data).digest();
  return expected.length === signature.length && timingSafeEqual(expected, signature);
}

async function userFromSignedToken(token: string, env: TokenEnv): Promise<{ user: VerifiedUser | null; failure: TokenFailure; detail: string }> {
  const parts = token.split(".");
  if (parts.length !== 3) return { user: null, failure: "invalid", detail: "token rusak" };
  const header = decodeJson(parts[0]);
  const payload = decodeJson(parts[1]);
  if (!header || !payload) return { user: null, failure: "invalid", detail: "token rusak" };
  const alg = typeof header.alg === "string" ? header.alg : "";
  const kid = typeof header.kid === "string" ? header.kid : "";
  const data = Buffer.from(`${parts[0]}.${parts[1]}`);
  const signature = Buffer.from(parts[2], "base64url");
  let trusted = false;
  if (alg === "HS256") {
    trusted = hmacMatches(data, signature);
    if (!trusted) return { user: null, failure: "unread", detail: "tanda tangan HS256 tidak bisa diperiksa" };
  } else if (alg === "ES256" || alg === "RS256") {
    let keys = await signingKeys(env, false);
    if (!keys) return { user: null, failure: "unread", detail: "kunci publik sesi belum terbaca" };
    let jwk = keyFor(keys, kid, alg);
    if (!jwk) {
      keys = await signingKeys(env, true);
      jwk = keys ? keyFor(keys, kid, alg) : undefined;
    }
    if (!keys) return { user: null, failure: "unread", detail: "kunci publik sesi belum terbaca" };
    if (!jwk) return { user: null, failure: "unread", detail: `kunci ${alg} tidak ada` };
    try {
      trusted = signatureMatches(alg, data, signature, jwk);
    } catch {
      return { user: null, failure: "unread", detail: "kunci publik sesi tidak bisa dipakai" };
    }
    if (!trusted) return { user: null, failure: "invalid", detail: "tanda tangan sesi ditolak" };
  } else {
    return { user: null, failure: "unread", detail: `algoritma ${alg || "kosong"} tidak didukung` };
  }
  if (!claimsAccepted(payload, env)) return { user: null, failure: "invalid", detail: "masa berlaku sesi ditolak" };
  const user = userFromPayload(payload);
  if (!user) return { user: null, failure: "invalid", detail: "pengguna sesi kosong" };
  return { user, failure: "", detail: "" };
}

export async function verifyAccessToken(token: string, env: TokenEnv): Promise<{ user: VerifiedUser | null; failure: TokenFailure; detail: string }> {
  const clean = token.replace(/\s+/g, "");
  if (!clean) return { user: null, failure: "invalid", detail: "token kosong" };
  const oversized = clean.length >= FAT_TOKEN;
  if (!oversized) {
    try {
      const response = await requestJson(`${env.supabaseUrl.replace(/\/$/, "")}/auth/v1/user`, {
        apikey: env.anonKey,
        Authorization: `Bearer ${clean}`,
      }, 8_000);
      const message = authMessage(response.body);
      if (/invalid api key|apikey/i.test(message)) return { user: null, failure: "mismatch", detail: message };
      const user = userFromRemote(response.body);
      if (response.status >= 200 && response.status < 300 && user) return { user, failure: "", detail: "" };
      if (response.status === 401 || response.status === 403) return { user: null, failure: "invalid", detail: message || `HTTP ${response.status}` };
      if (!OVERFLOW.has(response.status)) return { user: null, failure: "unread", detail: `HTTP ${response.status} ${message}`.trim() };
    } catch (error) {
      const detail = error instanceof Error ? error.message : "gangguan";
      const local = await userFromSignedToken(clean, env);
      if (local.user) return local;
      return local.failure === "invalid" ? local : { user: null, failure: "unread", detail };
    }
  }
  const local = await userFromSignedToken(clean, env);
  if (local.user || !oversized) return local;
  return { user: null, failure: local.failure, detail: local.detail || "HTTP 520" };
}

// Daftar loket tidak perlu mengunduh seluruh user auth. Tanda tangan JWT cukup,
// dan panggilan /auth/v1/user hanya dipakai bila tanda tangan tidak bisa diperiksa.
export async function verifyAccessTokenFast(token: string, env: TokenEnv) {
  const clean = token.replace(/\s+/g, "");
  if (!clean) return { user: null, failure: "invalid" as TokenFailure, detail: "token kosong" };
  const local = await userFromSignedToken(clean, env);
  if (local.user) return local;
  return verifyAccessToken(clean, env);
}
