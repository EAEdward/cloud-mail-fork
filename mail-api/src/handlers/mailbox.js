/**
 * Mailbox account handlers: list, create, claim (oneshot), delete (with R2 cleanup), cleanup.
 */

import { deleteR2Keys, domainList, genSalt, hashPwd, nowBJ, q1, qAll, qRun, randPwd } from "../lib/db.js";
import { badRequest, conflict, notFound } from "../lib/http.js";
import { isEmail } from "../lib/mail.js";

const cloudmailBase = (env) =>
  String(env?.CLOUDMAIL_BASE || "https://cloudmail.example.com").replace(/\/+$/, "");

export async function mailboxList(env) {
  const rows = await qAll(
    env,
    `SELECT a.account_id, a.email, a.name, a.status, a.user_id, a.create_time, a.latest_email_time,
            (SELECT COUNT(*) FROM email e WHERE e.account_id = a.account_id AND e.is_del = 0 AND e.type = 0) AS total,
            (SELECT COUNT(*) FROM email e WHERE e.account_id = a.account_id AND e.is_del = 0 AND e.unread = 1) AS unread
     FROM account a WHERE a.is_del = 0 ORDER BY a.account_id`
  );
  const oneshotSet = new Set();
  try {
    const listed = await env.KV?.list({ prefix: "oneshot:" });
    for (const k of listed?.keys || []) {
      oneshotSet.add(k.name.slice("oneshot:".length).toLowerCase());
    }
  } catch {
    // Non-blocking
  }
  return {
    total: rows.length,
    domains: await domainList(env),
    list: rows.map((r) => ({
      accountId: r.account_id,
      email: r.email,
      name: r.name,
      userId: r.user_id,
      status: r.status,
      oneshot: oneshotSet.has(String(r.email || "").toLowerCase()),
      createTime: r.create_time,
      latestEmailTime: r.latest_email_time,
      total: r.total || 0,
      unread: r.unread || 0,
    })),
  };
}

export async function mailboxCreate(env, a = {}) {
  const domains = await domainList(env);
  let email = String(a.email || "").trim().toLowerCase();
  if (!email) {
    const prefix =
      String(a.prefix || "").trim().toLowerCase() ||
      `box${Math.random().toString(36).slice(2, 9)}`;
    const domain = String(a.domain || domains[0]).replace(/^@/, "").toLowerCase();
    email = `${prefix}@${domain}`;
  }
  if (!isEmail(email)) throw badRequest("邮箱格式非法");
  const domain = email.split("@")[1];
  if (!domains.includes(domain)) {
    throw badRequest(`域 ${domain} 不在托管列表：${domains.join(", ")}`);
  }

  const exists = await q1(env, "SELECT account_id FROM account WHERE email = ? COLLATE NOCASE", email);
  if (exists) throw conflict(`${email} 已存在（accountId=${exists.account_id}）`);

  const password = a.password || randPwd(12);
  const salt = genSalt();
  const hash = await hashPwd(password, salt);
  const t = nowBJ();

  const userIns = await qRun(
    env,
    `INSERT INTO user (email, password, salt, type, os, browser, active_ip, create_ip, device, active_time, create_time, send_count)
     VALUES (?, ?, ?, 1, '', '', '', '', '', ?, ?, 0)`,
    email,
    hash,
    salt,
    t,
    t
  );
  const userId = userIns.meta ? userIns.meta.last_row_id : null;

  const accIns = await qRun(
    env,
    "INSERT INTO account (email, name, user_id, status, create_time) VALUES (?, ?, ?, 0, ?)",
    email,
    String(a.name || email.split("@")[0]),
    userId,
    t
  );
  const accountId = accIns.meta ? accIns.meta.last_row_id : null;

  const out = {
    email,
    accountId,
    userId,
    password: a.password ? "（已设置）" : password,
    passwordGenerated: !a.password,
    webLogin: `${cloudmailBase(env)}  → ${email}`,
  };
  if (a.ttl) {
    await env.KV.put(
      `oneshot:${email}`,
      JSON.stringify({ created: t, ttl: Number(a.ttl) }),
      { expirationTtl: Math.max(600, Number(a.ttl) * 3600) }
    );
    out.ttlHours = Number(a.ttl);
  }
  return out;
}

export async function mailboxClaim(env, a = {}) {
  const ttl = Number(a.ttl) || 2;
  const created = await mailboxCreate(env, { ...a, ttl });
  const r = await q1(env, "SELECT MAX(email_id) AS m FROM email");
  return {
    ...created,
    oneshot: true,
    address: created.email,
    sinceId: r && r.m ? r.m : 0,
    usage: `POST /api/mail/wait {"to":"${created.email}","wantCode":true,"timeout":180}`,
  };
}

async function purgeAccountData(env, accountId, email) {
  const attRows = await qAll(env, "SELECT key FROM attachments WHERE account_id = ?", accountId);
  const r2Result = await deleteR2Keys(
    env,
    attRows.map((row) => row.key)
  );
  await qRun(env, "DELETE FROM star WHERE email_id IN (SELECT email_id FROM email WHERE account_id = ?)", accountId);
  await qRun(env, "DELETE FROM email WHERE account_id = ?", accountId);
  await qRun(env, "DELETE FROM attachments WHERE account_id = ?", accountId);
  await qRun(env, "DELETE FROM account WHERE account_id = ?", accountId);
  await qRun(env, "DELETE FROM user WHERE email = ? COLLATE NOCASE", email);
  return r2Result;
}

export async function mailboxDelete(env, a = {}) {
  const email = String(a.email || "").trim();
  const accountId = Number(a.accountId) || 0;
  if (!email && !accountId) throw badRequest("email 或 accountId 必填");
  const acc = email
    ? await q1(env, "SELECT * FROM account WHERE email = ? COLLATE NOCASE", email)
    : await q1(env, "SELECT * FROM account WHERE account_id = ?", accountId);
  if (!acc) throw notFound("邮箱不存在");

  if (a.hard) {
    const r2Result = await purgeAccountData(env, acc.account_id, acc.email);
    await env.KV.delete(`oneshot:${acc.email}`);
    return {
      email: acc.email,
      accountId: acc.account_id,
      hard: true,
      purged: true,
      r2Deleted: r2Result.deleted,
    };
  }
  await qRun(env, "UPDATE account SET is_del = 1 WHERE account_id = ?", acc.account_id);
  await qRun(env, "UPDATE user SET is_del = 1 WHERE email = ? COLLATE NOCASE", acc.email);
  return { email: acc.email, accountId: acc.account_id, deleted: true };
}

export async function mailboxCleanup(env, a = {}) {
  const list = await env.KV.list({ prefix: "oneshot:" });
  let removed = 0;
  let r2Deleted = 0;
  const wiped = [];
  for (const k of list.keys) {
    const email = k.name.slice("oneshot:".length);
    const meta = await env.KV.get(k.name, "json");
    if (!meta) continue;
    const born = Date.parse(`${meta.created.replace(" ", "T")}+08:00`);
    const expired = Number.isNaN(born)
      ? true
      : Date.now() > born + Number(meta.ttl || 2) * 3600 * 1000;
    if (expired || a.all) {
      try {
        const acc = await q1(
          env,
          "SELECT account_id FROM account WHERE email = ? COLLATE NOCASE",
          email
        );
        if (acc) {
          const r2Result = await purgeAccountData(env, acc.account_id, email);
          r2Deleted += r2Result.deleted;
        } else {
          await qRun(env, "DELETE FROM user WHERE email = ? COLLATE NOCASE", email);
        }
        await env.KV.delete(k.name);
        removed++;
        wiped.push(email);
      } catch (e) {
        console.warn(
          JSON.stringify({
            level: "warn",
            scope: "mailboxCleanup",
            email,
            message: String(e?.message || e),
          })
        );
      }
    }
  }
  return { scanned: list.keys.length, removed, r2Deleted, emails: wiped };
}
