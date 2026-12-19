/**
 * D1, KV, R2, Beijing timestamp, and CloudMail-compatible password helpers.
 */

export const BJ_OFFSET_MS = 8 * 3600 * 1000;

export const nowBJ = () =>
  new Date(Date.now() + BJ_OFFSET_MS).toISOString().replace("T", " ").slice(0, 19);

export const dayStartBJ = () =>
  `${new Date(Date.now() + BJ_OFFSET_MS).toISOString().slice(0, 10)} 00:00:00`;

export const hoursAgoBJ = (h) =>
  new Date(Date.now() + BJ_OFFSET_MS - h * 3600 * 1000)
    .toISOString()
    .replace("T", " ")
    .slice(0, 19);

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ---------- D1 helpers ----------
export const q1 = (env, sql, ...args) => env.DB.prepare(sql).bind(...args).first();

export const qAll = async (env, sql, ...args) =>
  (await env.DB.prepare(sql).bind(...args).all()).results || [];

export const qRun = (env, sql, ...args) => env.DB.prepare(sql).bind(...args).run();

export function chunk(arr, size = 80) {
  const out = [];
  for (let i = 0; i < arr.length; i += size) {
    out.push(arr.slice(i, i + size));
  }
  return out;
}

// ---------- KV domain list ----------
export const FALLBACK_DOMAINS = [];

export async function domainList(env) {
  try {
    const s = await env.KV?.get("setting:");
    if (s) {
      const j = JSON.parse(s);
      if (Array.isArray(j.domain) && j.domain.length) return j.domain;
    }
  } catch (e) {
    console.warn(JSON.stringify({ level: "warn", scope: "domainList", message: String(e?.message || e) }));
  }
  return [...FALLBACK_DOMAINS];
}

// ---------- R2 cleanup ----------
export async function deleteR2Keys(env, keys) {
  if (!env?.R2) return { deleted: 0, errors: 0 };
  const unique = [...new Set((keys || []).map((k) => String(k || "").trim()).filter(Boolean))];
  if (!unique.length) return { deleted: 0, errors: 0 };

  let deleted = 0;
  let errors = 0;
  for (const part of chunk(unique, 50)) {
    const results = await Promise.allSettled(part.map((k) => env.R2.delete(k)));
    for (let i = 0; i < results.length; i++) {
      if (results[i].status === "fulfilled") {
        deleted++;
      } else {
        errors++;
        console.warn(
          JSON.stringify({
            level: "warn",
            scope: "r2.delete",
            key: part[i],
            message: String(results[i].reason?.message || results[i].reason),
          })
        );
      }
    }
  }
  return { deleted, errors };
}

// ---------- Password (matches cloud-mail: salt + SHA256(salt + password) -> base64) ----------
export function genSalt(len = 16) {
  const a = new Uint8Array(len);
  crypto.getRandomValues(a);
  return btoa(String.fromCharCode(...a));
}

export async function hashPwd(password, salt) {
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(salt + password));
  return btoa(String.fromCharCode(...new Uint8Array(buf)));
}

export function randPwd(len = 12) {
  const cs = "ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789";
  const r = new Uint8Array(len);
  crypto.getRandomValues(r);
  let s = "";
  for (let i = 0; i < len; i++) s += cs[r[i] % cs.length];
  return s;
}
