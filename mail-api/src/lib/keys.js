/**
 * KV-backed API key management & CloudMail Admin Session JWT verification.
 */

import { q1 } from "./db.js";

const KEYS_KV_KEY = "mailapi:keys";
const LAST_USED_THROTTLE_MS = 5 * 60 * 1000;

export async function sha256Hex(str) {
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(String(str)));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

export function constantTimeEqualBytes(a, b) {
  if (a.length !== b.length) return false;
  if (typeof crypto.subtle.timingSafeEqual === "function") {
    return crypto.subtle.timingSafeEqual(a, b);
  }
  let diff = 0;
  for (let i = 0; i < a.length; i++) {
    diff |= a[i] ^ b[i];
  }
  return diff === 0;
}

export function generateApiKey() {
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  const hex = [...bytes].map((b) => b.toString(16).padStart(2, "0")).join("");
  return `cmk_${hex}`;
}

export async function listStoredKeys(env) {
  try {
    const val = await env.KV?.get(KEYS_KV_KEY, "json");
    return Array.isArray(val) ? val : [];
  } catch (e) {
    console.warn(
      JSON.stringify({ level: "warn", scope: "keys.list", message: String(e?.message || e) })
    );
    return [];
  }
}

export async function saveStoredKeys(env, list) {
  await env.KV.put(KEYS_KV_KEY, JSON.stringify(list));
}

export async function verifySubKey(env, rawKey) {
  if (!rawKey || !env?.KV) return null;
  const keys = await listStoredKeys(env);
  if (!keys.length) return null;

  const enc = new TextEncoder();
  const candidateHashBytes = enc.encode(await sha256Hex(rawKey));

  let matched = null;
  for (const k of keys) {
    if (!k || !k.enabled || !k.hash) continue;
    const storedHashBytes = enc.encode(String(k.hash));
    if (constantTimeEqualBytes(candidateHashBytes, storedHashBytes)) {
      matched = k;
      break;
    }
  }
  if (!matched) return null;

  // Throttle lastUsedAt updates to at most once every 5 minutes.
  try {
    const nowMs = Date.now();
    const prevMs = matched.lastUsedAt
      ? Date.parse(`${String(matched.lastUsedAt).replace(" ", "T")}+08:00`)
      : 0;
    if (!prevMs || Number.isNaN(prevMs) || nowMs - prevMs >= LAST_USED_THROTTLE_MS) {
      const bjIso = new Date(nowMs + 8 * 3600 * 1000).toISOString().replace("T", " ").slice(0, 19);
      matched.lastUsedAt = bjIso;
      await saveStoredKeys(env, keys);
    }
  } catch {
    // Non-blocking
  }

  return { kind: "subkey", admin: false, keyId: matched.id, keyName: matched.name };
}

function base64urlDecodeToText(str) {
  let s = String(str || "").replace(/-/g, "+").replace(/_/g, "/");
  while (s.length % 4) s += "=";
  const bytes = Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
  return new TextDecoder().decode(bytes);
}

/**
 * Verify a CloudMail web session JWT by checking the KV session store (`auth-uid:<userId>`)
 * and confirming admin privilege (matching ADMIN_EMAIL or D1 `user.type === 0`).
 */
export async function verifyCloudMailAdminJwt(env, rawToken) {
  if (!rawToken || !env?.KV) return null;
  const parts = String(rawToken).split(".");
  if (parts.length !== 3) return null;

  let payload;
  try {
    payload = JSON.parse(base64urlDecodeToText(parts[1]));
  } catch {
    return null;
  }
  if (!payload || !payload.userId || !payload.token) return null;
  if (payload.exp && Number(payload.exp) < Math.floor(Date.now() / 1000)) {
    return null;
  }

  let authInfo;
  try {
    authInfo = await env.KV.get(`auth-uid:${payload.userId}`, "json");
  } catch {
    return null;
  }
  if (!authInfo || !Array.isArray(authInfo.tokens) || !authInfo.tokens.includes(payload.token)) {
    return null;
  }

  const email = String(authInfo.user?.email || "");
  const adminEmail = String(env.ADMIN_EMAIL || "").trim().toLowerCase();
  let isAdmin = !!email && email.toLowerCase() === adminEmail;

  if (!isAdmin && env.DB) {
    try {
      const row = await q1(env, "SELECT type FROM user WHERE user_id = ?", Number(payload.userId));
      isAdmin = row?.type === 0;
    } catch {
      isAdmin = false;
    }
  }
  if (!isAdmin) return null;

  return { kind: "admin_jwt", admin: true, userId: payload.userId, email };
}
