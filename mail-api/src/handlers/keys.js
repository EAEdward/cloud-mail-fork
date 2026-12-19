/**
 * Admin-only KV API key management handlers.
 */

import { nowBJ } from "../lib/db.js";
import { badRequest, notFound } from "../lib/http.js";
import { generateApiKey, listStoredKeys, saveStoredKeys, sha256Hex } from "../lib/keys.js";

export async function keysList(env) {
  const keys = await listStoredKeys(env);
  return {
    masterConfigured: !!env?.API_KEY,
    total: keys.length,
    list: keys.map(({ id, name, prefix, enabled, createdAt, lastUsedAt }) => ({
      id,
      name,
      prefix,
      enabled,
      createdAt,
      lastUsedAt: lastUsedAt || null,
    })),
  };
}

export async function keysCreate(env, a = {}) {
  const name = String(a.name || "").trim();
  if (!name || name.length > 60) {
    throw badRequest("name 必填（1~60 个字符）");
  }

  const key = generateApiKey();
  const id = crypto.randomUUID();
  const createdAt = nowBJ();
  const entry = {
    id,
    name,
    prefix: key.slice(0, 12),
    hash: await sha256Hex(key),
    enabled: true,
    createdAt,
    lastUsedAt: null,
  };

  const keys = await listStoredKeys(env);
  keys.unshift(entry);
  await saveStoredKeys(env, keys);

  return {
    id,
    name,
    prefix: entry.prefix,
    key,
    enabled: true,
    createdAt,
  };
}

export async function keysToggle(env, a = {}) {
  const id = String(a.id || "").trim();
  if (!id) throw badRequest("id 必填");
  if (typeof a.enabled !== "boolean") throw badRequest("enabled 必须是布尔值");

  const keys = await listStoredKeys(env);
  const item = keys.find((k) => k.id === id);
  if (!item) throw notFound("API Key 不存在");

  item.enabled = a.enabled;
  await saveStoredKeys(env, keys);

  return { id: item.id, enabled: item.enabled };
}

export async function keysDelete(env, a = {}) {
  const id = String(a.id || "").trim();
  if (!id) throw badRequest("id 必填");

  const keys = await listStoredKeys(env);
  const idx = keys.findIndex((k) => k.id === id);
  if (idx === -1) throw notFound("API Key 不存在");

  keys.splice(idx, 1);
  await saveStoredKeys(env, keys);

  return { id, deleted: true };
}
