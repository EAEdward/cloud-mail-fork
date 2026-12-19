/**
 * Read-only mail handlers: list, get, states, search, codes, wait, stats, attachment download.
 */

import { chunk, dayStartBJ, domainList, hoursAgoBJ, q1, qAll, qRun, sleep } from "../lib/db.js";
import { badRequest, corsHeaders, notFound, ApiError } from "../lib/http.js";
import { extractCodes, like, mapAttachment, mapMail, plain, toIdList } from "../lib/mail.js";

const MAIL_SELECT_COLS = `
  email.*,
  EXISTS (SELECT 1 FROM star s WHERE s.email_id = email.email_id) AS is_starred,
  (SELECT COUNT(*) FROM attachments a WHERE a.email_id = email.email_id) AS att_count
`;

export async function mailList(env, a = {}) {
  const size = Math.min(Math.max(Number(a.size) || 20, 1), 200);
  const page = Math.max(Number(a.page || a.num) || 1, 1);
  const off = (page - 1) * size;

  const where = [];
  const args = [];

  if (a.accountId) {
    where.push("email.account_id = ?");
    args.push(Number(a.accountId));
  } else if (a.email || a.toExact) {
    const exact = String(a.email || a.toExact).trim();
    where.push("(email.to_email COLLATE NOCASE = ? OR email.send_email COLLATE NOCASE = ?)");
    args.push(exact, exact);
  } else if (a.to) {
    where.push("email.to_email COLLATE NOCASE LIKE ?");
    args.push(like(a.to));
  }

  if (a.from) {
    where.push("email.send_email COLLATE NOCASE LIKE ?");
    args.push(like(a.from));
  }
  if (a.subject) {
    where.push("email.subject COLLATE NOCASE LIKE ?");
    args.push(like(a.subject));
  }

  if (a.type !== undefined && a.type !== "" && a.type !== "all") {
    where.push("email.type = ?");
    args.push(Number(a.type));
  }
  if (a.deleted === true || a.deleted === 1) where.push("email.is_del = 1");
  else if (!a.includeDeleted) where.push("email.is_del = 0");

  if (a.unread === true || a.unread === 1) where.push("email.unread = 1");
  if (a.codeOnly) where.push("COALESCE(email.code,'') <> ''");

  if (a.hours) {
    where.push("email.create_time >= ?");
    args.push(hoursAgoBJ(Number(a.hours)));
  } else if (a.days) {
    where.push("email.create_time >= ?");
    args.push(hoursAgoBJ(Number(a.days) * 24));
  }

  if (a.since !== undefined && a.since !== null && a.since !== "") {
    where.push("email.email_id > ?");
    args.push(Number(a.since));
  }
  if (a.starred) where.push("EXISTS (SELECT 1 FROM star s WHERE s.email_id = email.email_id)");

  const w = where.length ? `WHERE ${where.join(" AND ")}` : "";
  const order = a.order === "asc" ? "ASC" : "DESC";

  const totalRow = await q1(env, `SELECT COUNT(*) AS n FROM email ${w}`, ...args);
  const rows = await qAll(
    env,
    `SELECT ${MAIL_SELECT_COLS} FROM email ${w} ORDER BY email.email_id ${order} LIMIT ? OFFSET ?`,
    ...args,
    size,
    off
  );

  const full = a.full === true;
  const withBody = full || !!a.body;
  const bodyChars = Number(a.body_chars) || 0;
  const list = rows.map((r) => mapMail(r, { withBody, bodyChars, full }));

  if (a.withAttachments && rows.length) {
    const ids = rows.map((r) => r.email_id);
    const byEmail = new Map();
    for (const part of chunk(ids)) {
      const ph = part.map(() => "?").join(",");
      const atts = await qAll(
        env,
        `SELECT att_id, email_id, filename, mime_type, size, content_id, type
         FROM attachments WHERE email_id IN (${ph}) ORDER BY att_id ASC`,
        ...part
      );
      for (const att of atts) {
        if (!byEmail.has(att.email_id)) byEmail.set(att.email_id, []);
        byEmail.get(att.email_id).push(mapAttachment(att));
      }
    }
    for (const item of list) {
      item.attachments = byEmail.get(item.id) || [];
    }
  }

  return {
    total: totalRow ? totalRow.n : 0,
    page,
    size,
    list,
  };
}

export async function mailGet(env, a = {}) {
  const id = Number(a.id || a.emailId);
  if (!id) throw badRequest("id 必填");

  const row = await q1(env, "SELECT * FROM email WHERE email_id = ?", id);
  if (!row) throw notFound(`邮件 ${id} 不存在`);

  const atts = await qAll(
    env,
    "SELECT att_id, filename, mime_type, size, content_id, type FROM attachments WHERE email_id = ? ORDER BY att_id ASC",
    id
  );
  const starred = await q1(env, "SELECT star_id FROM star WHERE email_id = ? LIMIT 1", id);

  if (a.markRead !== false && row.unread === 1) {
    await qRun(env, "UPDATE email SET unread = 0 WHERE email_id = ?", id);
  }

  const full = a.full === true || a.chars === 0;
  const out = mapMail(row, {
    withBody: true,
    bodyChars: full ? 0 : Number(a.chars) || 20000,
    full,
  });
  out.attachments = atts.map(mapAttachment);
  out.attachmentCount = out.attachments.length;
  out.starred = !!starred;
  return out;
}

/**
 * Lightweight sync reconciliation endpoint for DaMail.
 * Returns state flags (unread/deleted/starred) without bodies or attachments.
 */
export async function mailStates(env, a = {}) {
  const limit = Math.min(Math.max(Number(a.limit) || 2000, 1), 5000);
  const includeDeleted = a.includeDeleted !== false;
  const where = [];
  const args = [];

  if (a.accountId) {
    where.push("email.account_id = ?");
    args.push(Number(a.accountId));
  } else if (a.email || a.toExact) {
    const exact = String(a.email || a.toExact).trim();
    where.push("(email.to_email COLLATE NOCASE = ? OR email.send_email COLLATE NOCASE = ?)");
    args.push(exact, exact);
  }

  if (a.type !== undefined && a.type !== "" && a.type !== "all") {
    where.push("email.type = ?");
    args.push(Number(a.type));
  }
  if (!includeDeleted) {
    where.push("email.is_del = 0");
  }
  if (a.sinceId !== undefined && a.sinceId !== null && a.sinceId !== "") {
    where.push("email.email_id > ?");
    args.push(Number(a.sinceId));
  }

  const ids = Array.isArray(a.ids)
    ? a.ids.map(Number).filter((n) => Number.isFinite(n) && n > 0)
    : [];

  let rows = [];
  if (ids.length) {
    for (const part of chunk(ids)) {
      const partWhere = [...where, `email.email_id IN (${part.map(() => "?").join(",")})`];
      const w = `WHERE ${partWhere.join(" AND ")}`;
      const partRows = await qAll(
        env,
        `SELECT email.email_id, email.account_id, email.type, email.unread, email.is_del,
                EXISTS (SELECT 1 FROM star s WHERE s.email_id = email.email_id) AS is_starred
         FROM email ${w} ORDER BY email.email_id ASC`,
        ...args,
        ...part
      );
      rows.push(...partRows);
    }
    rows.sort((x, y) => x.email_id - y.email_id);
    if (rows.length > limit) rows = rows.slice(0, limit);
  } else {
    const w = where.length ? `WHERE ${where.join(" AND ")}` : "";
    rows = await qAll(
      env,
      `SELECT email.email_id, email.account_id, email.type, email.unread, email.is_del,
              EXISTS (SELECT 1 FROM star s WHERE s.email_id = email.email_id) AS is_starred
       FROM email ${w} ORDER BY email.email_id ASC LIMIT ?`,
      ...args,
      limit
    );
  }

  const list = rows.map((r) => ({
    id: r.email_id,
    accountId: r.account_id,
    type: r.type,
    unread: r.unread === 1,
    deleted: r.is_del === 1,
    starred: Boolean(r.is_starred),
  }));
  const maxId = list.length ? list[list.length - 1].id : 0;

  return {
    total: list.length,
    maxId,
    list,
  };
}

export async function mailSearch(env, a = {}) {
  const qstr = String(a.q || "").trim();
  if (!qstr) throw badRequest("q 必填");

  const size = Math.min(Math.max(Number(a.size) || 20, 1), 200);
  const page = Math.max(Number(a.page) || 1, 1);
  const off = (page - 1) * size;
  const allowed = new Set(["subject", "text", "content", "send_email", "to_email"]);
  const fields = a.fields
    ? String(a.fields)
        .split(",")
        .map((s) => s.trim())
        .filter((f) => allowed.has(f))
    : ["subject", "text", "content", "send_email", "to_email"];
  if (!fields.length) throw badRequest(`fields 只能取：${[...allowed].join(",")}`);

  const args = fields.map(() => like(qstr));
  const where = [
    `(${fields.map((c) => `email.${c} COLLATE NOCASE LIKE ?`).join(" OR ")})`,
    "email.is_del = 0",
  ];
  if (a.to) {
    where.push("email.to_email COLLATE NOCASE LIKE ?");
    args.push(like(a.to));
  }
  if (a.hours) {
    where.push("email.create_time >= ?");
    args.push(hoursAgoBJ(Number(a.hours)));
  }
  const w = `WHERE ${where.join(" AND ")}`;

  const totalRow = await q1(env, `SELECT COUNT(*) AS n FROM email ${w}`, ...args);
  const rows = await qAll(
    env,
    `SELECT ${MAIL_SELECT_COLS} FROM email ${w} ORDER BY email.email_id DESC LIMIT ? OFFSET ?`,
    ...args,
    size,
    off
  );
  return {
    q: qstr,
    fields,
    total: totalRow ? totalRow.n : 0,
    page,
    size,
    list: rows.map((r) => mapMail(r, { withBody: !!a.body, bodyChars: Number(a.body_chars) || 300 })),
  };
}

export async function mailCodes(env, a = {}) {
  const hours = Number(a.hours) || 2;
  const size = Math.min(Math.max(Number(a.size) || 20, 1), 100);
  const where = ["email.is_del = 0", "email.type = 0", "email.create_time >= ?"];
  const args = [hoursAgoBJ(hours)];
  if (a.to) {
    where.push("email.to_email COLLATE NOCASE LIKE ?");
    args.push(like(a.to));
  }
  if (a.from) {
    where.push("email.send_email COLLATE NOCASE LIKE ?");
    args.push(like(a.from));
  }

  const rows = await qAll(
    env,
    `SELECT email_id,to_email,send_email,subject,text,content,code,create_time
     FROM email WHERE ${where.join(" AND ")} ORDER BY email_id DESC LIMIT ?`,
    ...args,
    size
  );

  const list = [];
  for (const r of rows) {
    const stored = String(r.code || "").trim();
    const blob = `${r.subject || ""} ${r.text || plain(r.content)}`;
    const found = stored ? [stored] : extractCodes(blob);
    if (found.length) {
      list.push({
        id: r.email_id,
        time: r.create_time,
        to: r.to_email,
        from: r.send_email,
        subject: plain(r.subject).slice(0, 120),
        codes: found.slice(0, 3),
        source: stored ? "stored" : "extracted",
      });
    }
  }
  return { hours, total: list.length, list };
}

export async function mailWait(env, a = {}) {
  const started = Date.now();
  const timeout = Math.min(Math.max(Number(a.timeout) || 60, 1), 300);
  const interval = Math.min(Math.max(Number(a.interval) || 2, 1), 10);
  const deadline = started + timeout * 1000;

  let since = Number(a.sinceId) || 0;
  if (!since) {
    const r = await q1(env, "SELECT MAX(email_id) AS m FROM email");
    since = r && r.m ? r.m : 0;
  }

  const where = ["email.email_id > ?", "email.is_del = 0", "email.type = 0"];
  const base = [since];
  if (a.to) {
    where.push("email.to_email COLLATE NOCASE LIKE ?");
    base.push(like(a.to));
  }
  if (a.from) {
    where.push("email.send_email COLLATE NOCASE LIKE ?");
    base.push(like(a.from));
  }
  if (a.subject) {
    where.push("email.subject COLLATE NOCASE LIKE ?");
    base.push(like(a.subject));
  }
  const sql = `SELECT * FROM email WHERE ${where.join(" AND ")} ORDER BY email.email_id ASC LIMIT 10`;

  let polls = 0;
  while (Date.now() < deadline) {
    polls++;
    const rows = await qAll(env, sql, ...base);
    for (const r of rows) {
      const blob = `${r.subject || ""} ${r.text || plain(r.content)}`;
      const codes = extractCodes(blob);
      const code = String(r.code || "").trim() || codes[0] || null;
      if (a.wantCode && !code) continue;
      await qRun(env, "UPDATE email SET unread = 0 WHERE email_id = ?", r.email_id);
      return {
        found: true,
        code,
        codes,
        waitedMs: Date.now() - started,
        polls,
        mail: {
          ...mapMail(r, { withBody: true, bodyChars: Number(a.chars) || 5000 }),
          codes,
        },
      };
    }
    if (Date.now() + interval * 1000 > deadline) break;
    await sleep(interval * 1000);
  }
  return { found: false, waitedMs: Date.now() - started, polls, sinceId: since };
}

export async function mailStats(env) {
  const all = await q1(env, "SELECT COUNT(*) AS n FROM email WHERE is_del = 0");
  const today = await q1(
    env,
    "SELECT COUNT(*) AS n FROM email WHERE is_del = 0 AND create_time >= ?",
    dayStartBJ()
  );
  const unread = await q1(
    env,
    "SELECT COUNT(*) AS n FROM email WHERE is_del = 0 AND unread = 1"
  );
  const deleted = await q1(env, "SELECT COUNT(*) AS n FROM email WHERE is_del = 1");
  const byAcct = await qAll(
    env,
    `SELECT a.email, a.account_id,
            (SELECT COUNT(*) FROM email e WHERE e.account_id = a.account_id AND e.is_del = 0 AND e.type = 0) AS total,
            (SELECT COUNT(*) FROM email e WHERE e.account_id = a.account_id AND e.is_del = 0 AND e.unread = 1) AS unread
     FROM account a WHERE a.is_del = 0 ORDER BY total DESC`
  );
  let atts = null;
  try {
    atts = await q1(env, "SELECT COUNT(*) AS n, COALESCE(SUM(size),0) AS bytes FROM attachments");
  } catch {
    atts = null;
  }
  return {
    total: all ? all.n : 0,
    today: today ? today.n : 0,
    unread: unread ? unread.n : 0,
    deleted: deleted ? deleted.n : 0,
    attachments: atts ? { count: atts.n, bytes: atts.bytes } : null,
    domains: await domainList(env),
    accounts: byAcct.map((r) => ({
      accountId: r.account_id,
      email: r.email,
      total: r.total || 0,
      unread: r.unread || 0,
    })),
  };
}

export async function attachmentGet(env, id) {
  const attId = Number(id);
  if (!attId) throw badRequest("附件 id 非法");
  const att = await q1(env, "SELECT * FROM attachments WHERE att_id = ?", attId);
  if (!att) throw notFound(`附件 ${attId} 不存在`);
  if (!env.R2) throw new ApiError(500, "R2 未绑定", 500);
  const obj = await env.R2.get(att.key);
  if (!obj) throw notFound(`R2 对象缺失: ${att.key}`);
  return new Response(obj.body, {
    status: 200,
    headers: {
      "Content-Type": att.mime_type || "application/octet-stream",
      "Content-Disposition": `attachment; filename*=UTF-8''${encodeURIComponent(att.filename || "file")}`,
      "Content-Length": String(att.size || ""),
      ...corsHeaders(env),
    },
  });
}

// Re-export for convenience if callers import from mail-read
export { toIdList };
