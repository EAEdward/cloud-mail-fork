/**
 * Write mail handlers: read/unread, star/unstar, delete/restore/purge (with R2 cleanup),
 * send (with text+html, attachments, threading headers), and reply.
 */

import { chunk, deleteR2Keys, nowBJ, q1, qAll, qRun } from "../lib/db.js";
import { ApiError, badRequest, notFound, upstreamError } from "../lib/http.js";
import { isEmail, parseFromHeader, plain, splitAddrs, toIdList } from "../lib/mail.js";

const MAX_ATTACHMENTS = 20;

export async function mailRead(env, a = {}) {
  const unread = a.unread === true || a.unread === 1 ? 1 : 0;
  if (a.all) {
    const r = await qRun(
      env,
      "UPDATE email SET unread = ? WHERE is_del = 0 AND unread <> ?",
      unread,
      unread
    );
    return { updated: r.meta ? r.meta.changes : null, scope: "all", unread: !!unread };
  }
  const ids = toIdList(a);
  if (!ids.length) throw badRequest("ids 或 id 必填（或用 all:true）");

  let updated = 0;
  let hasChanges = false;
  for (const part of chunk(ids)) {
    const ph = part.map(() => "?").join(",");
    const r = await qRun(env, `UPDATE email SET unread = ? WHERE email_id IN (${ph})`, unread, ...part);
    if (r.meta && typeof r.meta.changes === "number") {
      hasChanges = true;
      updated += r.meta.changes;
    }
  }
  return { updated: hasChanges ? updated : null, ids, unread: !!unread };
}

export async function mailStar(env, a = {}) {
  const ids = toIdList(a);
  if (!ids.length) throw badRequest("ids 或 id 必填");

  if (a.remove) {
    let removed = 0;
    let hasChanges = false;
    for (const part of chunk(ids)) {
      const ph = part.map(() => "?").join(",");
      const r = await qRun(env, `DELETE FROM star WHERE email_id IN (${ph})`, ...part);
      if (r.meta && typeof r.meta.changes === "number") {
        hasChanges = true;
        removed += r.meta.changes;
      }
    }
    return { removed: hasChanges ? removed : null, ids };
  }

  const explicitUserId = Number(a.userId) || 0;
  let fallbackUserId = 0;
  const resolveFallbackUserId = async () => {
    if (fallbackUserId) return fallbackUserId;
    const admin = await q1(env, "SELECT user_id FROM user WHERE type = 0 LIMIT 1");
    fallbackUserId = admin?.user_id || 3;
    return fallbackUserId;
  };

  // Resolve each email's own user_id when userId is not explicitly supplied.
  const ownerByEmail = new Map();
  if (!explicitUserId) {
    for (const part of chunk(ids)) {
      const ph = part.map(() => "?").join(",");
      const rows = await qAll(
        env,
        `SELECT email_id, user_id FROM email WHERE email_id IN (${ph})`,
        ...part
      );
      for (const row of rows) {
        if (row.user_id) ownerByEmail.set(row.email_id, row.user_id);
      }
    }
  }

  let added = 0;
  for (const id of ids) {
    const userId = explicitUserId || ownerByEmail.get(id) || (await resolveFallbackUserId());
    const ex = await q1(
      env,
      "SELECT star_id FROM star WHERE email_id = ? AND user_id = ? LIMIT 1",
      id,
      userId
    );
    if (!ex) {
      await qRun(env, "INSERT INTO star (user_id, email_id) VALUES (?, ?)", userId, id);
      added++;
    }
  }
  return { added, ids };
}

export async function mailDelete(env, a = {}) {
  const ids = toIdList(a);
  const hard = a.hard === true || a.hard === 1;
  const restore = a.restore === true || a.restore === 1;
  if (!ids.length) throw badRequest("ids 或 id 必填");

  if (restore) {
    let restored = 0;
    let hasChanges = false;
    for (const part of chunk(ids)) {
      const ph = part.map(() => "?").join(",");
      const r = await qRun(env, `UPDATE email SET is_del = 0 WHERE email_id IN (${ph})`, ...part);
      if (r.meta && typeof r.meta.changes === "number") {
        hasChanges = true;
        restored += r.meta.changes;
      }
    }
    return { restored: hasChanges ? restored : null, ids };
  }

  if (hard) {
    const r2Keys = [];
    for (const part of chunk(ids)) {
      const ph = part.map(() => "?").join(",");
      const attRows = await qAll(
        env,
        `SELECT key FROM attachments WHERE email_id IN (${ph})`,
        ...part
      );
      for (const row of attRows) {
        if (row.key) r2Keys.push(row.key);
      }
    }
    const r2Result = await deleteR2Keys(env, r2Keys);

    let purged = 0;
    let hasChanges = false;
    for (const part of chunk(ids)) {
      const ph = part.map(() => "?").join(",");
      await qRun(env, `DELETE FROM star WHERE email_id IN (${ph})`, ...part);
      await qRun(env, `DELETE FROM attachments WHERE email_id IN (${ph})`, ...part);
      const r = await qRun(env, `DELETE FROM email WHERE email_id IN (${ph})`, ...part);
      if (r.meta && typeof r.meta.changes === "number") {
        hasChanges = true;
        purged += r.meta.changes;
      }
    }
    return {
      purged: hasChanges ? purged : null,
      ids,
      hard: true,
      r2Deleted: r2Result.deleted,
    };
  }

  let deleted = 0;
  let hasChanges = false;
  for (const part of chunk(ids)) {
    const ph = part.map(() => "?").join(",");
    const r = await qRun(env, `UPDATE email SET is_del = 1 WHERE email_id IN (${ph})`, ...part);
    if (r.meta && typeof r.meta.changes === "number") {
      hasChanges = true;
      deleted += r.meta.changes;
    }
  }
  return { deleted: hasChanges ? deleted : null, ids };
}

function normalizeAttachments(raw) {
  if (raw === undefined || raw === null) return [];
  if (!Array.isArray(raw)) throw badRequest("attachments 必须是数组");
  if (raw.length > MAX_ATTACHMENTS) {
    throw badRequest(`单次最多支持 ${MAX_ATTACHMENTS} 个附件`);
  }
  return raw.map((att, idx) => {
    if (!att || typeof att !== "object") throw badRequest(`attachments[${idx}] 格式非法`);
    const filename = String(att.filename || "").trim();
    const content = typeof att.content === "string" ? att.content.trim() : "";
    if (!filename) throw badRequest(`attachments[${idx}].filename 必填`);
    if (!content) throw badRequest(`attachments[${idx}].content (base64) 必填`);
    const out = { filename, content };
    if (att.contentType) out.content_type = String(att.contentType).trim();
    if (att.contentId) out.content_id = String(att.contentId).trim();
    return out;
  });
}

function buildHeaders(a) {
  const headers = {};
  if (a.headers && typeof a.headers === "object" && !Array.isArray(a.headers)) {
    for (const [k, v] of Object.entries(a.headers)) {
      const key = String(k || "").trim();
      if (key && v !== undefined && v !== null && String(v).trim() !== "") {
        headers[key] = String(v).trim();
      }
    }
  }
  if (a.inReplyTo && !headers["In-Reply-To"]) {
    headers["In-Reply-To"] = String(a.inReplyTo).trim();
  }
  if (a.references && !headers["References"]) {
    headers["References"] = String(a.references).trim();
  }
  if (a.messageId && !headers["Message-ID"]) {
    headers["Message-ID"] = String(a.messageId).trim();
  }
  return headers;
}

export async function sendMail(env, a = {}) {
  if (!env.RESEND_KEY) throw new ApiError(500, "RESEND_KEY 未配置", 500);

  const to = splitAddrs(a.to || a.toEmail);
  if (!to.length) throw badRequest("to 必填（至少一个合法地址）");
  if (to.length > 50) throw badRequest("单次最多 50 个收件人");
  if (!a.subject || !String(a.subject).trim()) throw badRequest("subject 必填");
  if (!a.text && !a.html) throw badRequest("text 或 html 至少一个");

  const parsedFrom = parseFromHeader(a.from || env.DEFAULT_FROM || "");
  if (!isEmail(parsedFrom.addr)) throw badRequest("from 非法或未配置 DEFAULT_FROM");
  const senderName = String(a.name || parsedFrom.name || "");
  const fromHeader =
    !a.from && env.DEFAULT_FROM
      ? String(env.DEFAULT_FROM).trim()
      : parsedFrom.raw;

  const cc = splitAddrs(a.cc);
  const bcc = splitAddrs(a.bcc);
  const attachments = normalizeAttachments(a.attachments);
  const headers = buildHeaders(a);

  const payload = { from: fromHeader, to, subject: String(a.subject) };
  if (a.html) payload.html = String(a.html);
  if (a.text) payload.text = String(a.text);
  if (a.replyTo) payload.reply_to = String(a.replyTo);
  if (cc.length) payload.cc = cc;
  if (bcc.length) payload.bcc = bcc;
  if (attachments.length) payload.attachments = attachments;
  if (Object.keys(headers).length) payload.headers = headers;

  const r = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${env.RESEND_KEY}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify(payload),
  });
  const body = await r.json().catch(() => ({}));
  if (!r.ok) {
    throw upstreamError(`Resend ${r.status}: ${body.message || body.error || "rejected"}`);
  }

  let savedEmailId = null;
  try {
    const acc = await q1(
      env,
      "SELECT account_id, user_id FROM account WHERE email = ? COLLATE NOCASE",
      parsedFrom.addr
    );
    if (acc) {
      const ins = await qRun(
        env,
        `INSERT INTO email (send_email, name, account_id, user_id, subject, content, text, create_time,
                            is_del, type, resend_email_id, status, recipient, cc, bcc, to_email, to_name, unread,
                            message_id, in_reply_to)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0, 1, ?, 0, ?, ?, ?, ?, '', 0, ?, ?)`,
        parsedFrom.addr,
        senderName,
        acc.account_id,
        acc.user_id,
        String(a.subject),
        String(a.html || a.text || ""),
        String(a.text || plain(a.html) || ""),
        nowBJ(),
        body.id || "",
        JSON.stringify(to),
        JSON.stringify(cc),
        JSON.stringify(bcc),
        to[0],
        String(a.messageId || headers["Message-ID"] || body.id || ""),
        String(a.inReplyTo || headers["In-Reply-To"] || "")
      );
      savedEmailId = ins.meta ? ins.meta.last_row_id : null;
    }
  } catch (e) {
    console.warn(
      JSON.stringify({
        level: "warn",
        scope: "sendMail.saveD1",
        message: String(e?.message || e),
      })
    );
  }

  return {
    id: body.id || null,
    savedEmailId,
    from: fromHeader,
    to,
    cc,
    bcc,
    subject: payload.subject,
    attachmentCount: attachments.length,
  };
}

export async function replyMail(env, a = {}) {
  const srcId = Number(a.id || a.inReplyToId);
  if (!srcId) throw badRequest("id 必填");

  const src = await q1(env, "SELECT * FROM email WHERE email_id = ?", srcId);
  if (!src) throw notFound("被回复的邮件不存在");

  const to = a.to || src.send_email;
  const subject =
    a.subject || (/^re:/i.test(src.subject || "") ? src.subject : `Re: ${src.subject || ""}`);

  const refParts = [src.in_reply_to, src.message_id]
    .map((s) => String(s || "").trim())
    .filter(Boolean);
  const autoReferences = refParts.join(" ");

  const out = await sendMail(env, {
    ...a,
    to,
    subject,
    from: a.from || (src.to_email ? src.to_email : undefined),
    inReplyTo: a.inReplyTo || src.message_id || "",
    references: a.references || autoReferences || "",
  });
  return { ...out, repliedToId: src.email_id };
}
