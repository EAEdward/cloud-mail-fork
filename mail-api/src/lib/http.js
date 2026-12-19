/**
 * HTTP helpers, structured errors, CORS, and multi-mode authentication
 * (Master API_KEY, KV-managed sub-keys, and CloudMail Admin Session JWT).
 */

import { constantTimeEqualBytes, verifyCloudMailAdminJwt, verifySubKey } from "./keys.js";

export class ApiError extends Error {
  constructor(status, message, code) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.code = code ?? status;
  }
}

export const badRequest = (message) => new ApiError(400, message, 400);
export const forbidden = (message) => new ApiError(403, message, 403);
export const notFound = (message) => new ApiError(404, message, 404);
export const conflict = (message) => new ApiError(409, message, 409);
export const upstreamError = (message) => new ApiError(502, message, 502);

export const corsHeaders = (env) => ({
  "Access-Control-Allow-Origin": env?.ALLOW_ORIGIN || "*",
  "Access-Control-Allow-Headers": "Authorization, X-API-Key, Content-Type",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
  "Access-Control-Max-Age": "86400",
});

export const jsonHeaders = (env) => ({
  "Content-Type": "application/json; charset=utf-8",
  ...corsHeaders(env),
});

export const ok = (data, env, extra) =>
  new Response(
    JSON.stringify({ code: 200, message: "success", data, ...(extra || {}) }),
    { status: 200, headers: jsonHeaders(env) }
  );

export const bad = (code, message, env, http) =>
  new Response(
    JSON.stringify({ code, message }),
    { status: http || code, headers: jsonHeaders(env) }
  );

export function extractAuthToken(request) {
  const h = request.headers;
  return (
    h.get("X-API-Key") ||
    (h.get("Authorization") || "").trim().replace(/^Bearer\s+/i, "").trim()
  ).trim();
}

export async function timingSafeAuth(request, env) {
  if (!env?.API_KEY) return false;
  const raw = extractAuthToken(request);
  if (!raw) return false;

  const enc = new TextEncoder();
  const [aHash, bHash] = await Promise.all([
    crypto.subtle.digest("SHA-256", enc.encode(raw)),
    crypto.subtle.digest("SHA-256", enc.encode(String(env.API_KEY))),
  ]);
  return constantTimeEqualBytes(new Uint8Array(aHash), new Uint8Array(bHash));
}

export async function authenticateRequest(request, env) {
  const raw = extractAuthToken(request);
  if (!raw) return null;

  if (await timingSafeAuth(request, env)) {
    return { kind: "master", admin: true };
  }

  const sub = await verifySubKey(env, raw);
  if (sub) return sub;

  const jwt = await verifyCloudMailAdminJwt(env, raw);
  if (jwt) return jwt;

  return null;
}
