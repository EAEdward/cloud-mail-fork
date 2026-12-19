/**
 * Email parsing, formatting, code extraction, and row mapping helpers.
 */

export function plain(html) {
  return String(html || "")
    .replace(/<(script|style)[^>]*>[\s\S]*?<\/\1>/gi, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&#39;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/\s+/g, " ")
    .trim();
}

export const isEmail = (s) =>
  typeof s === "string" && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(s.trim());

/** Automatically wrap with % unless already provided. */
export function like(v) {
  const s = String(v == null ? "" : v).trim();
  if (!s) return "";
  const left = s.startsWith("%") ? "" : "%";
  const right = s.endsWith("%") ? "" : "%";
  return left + s + right;
}

export function parseJsonArr(v) {
  try {
    const x = JSON.parse(v || "[]");
    return Array.isArray(x) ? x : [];
  } catch {
    return [];
  }
}

export function splitAddrs(v) {
  if (Array.isArray(v)) return v.map((s) => String(s).trim()).filter(isEmail);
  if (typeof v === "string") return v.split(",").map((s) => s.trim()).filter(isEmail);
  return [];
}

/**
 * Parse `"Display Name <user@domain>"` or `"user@domain"` into `{ addr, name, raw }`.
 */
export function parseFromHeader(raw) {
  const trimmed = String(raw || "").trim();
  const match = trimmed.match(/^(.*)<([^>]+)>\s*$/);
  if (match) {
    const name = match[1].trim().replace(/^["']|["']$/g, "");
    const addr = match[2].trim();
    return { addr, name, raw: trimmed };
  }
  return { addr: trimmed, name: "", raw: trimmed };
}

export function toIdList(a) {
  return (Array.isArray(a?.ids) ? a.ids : [a?.id || a?.emailId])
    .map(Number)
    .filter((n) => Number.isFinite(n) && n > 0);
}

const CODE_SRC = "(?<!\\d)\\d{6,8}(?!\\d)";
const CODE_SRC_LENIENT = "(?<!\\d)\\d{4,5}(?!\\d)";
const CODE_HINT = /(code|otp|pin|verif|验证码|动态码|校验码)/i;

/**
 * Extract verification codes: 6-8 digit numbers directly; 4-5 digit numbers
 * only when contextual hint words are present (avoids years/prices).
 */
export function extractCodes(blob) {
  const s = String(blob || "");
  const strong = [...new Set(s.match(new RegExp(CODE_SRC, "g")) || [])];
  if (strong.length) return strong;
  if (CODE_HINT.test(s)) {
    return [...new Set(s.match(new RegExp(CODE_SRC_LENIENT, "g")) || [])];
  }
  return [];
}

export function mapAttachment(x) {
  return {
    id: x.att_id,
    filename: x.filename,
    mimeType: x.mime_type,
    size: x.size,
    contentId: x.content_id,
    inline: x.type === 1,
    url: `/api/mail/attachment/${x.att_id}`,
  };
}

/**
 * Map a D1 `email` row into the public API response object.
 * Supports legacy signature `mapMail(r, withBody, bodyChars)` and object form
 * `mapMail(r, { withBody, bodyChars, full })`.
 */
export function mapMail(r, optsOrWithBody = false, legacyBodyChars = 0) {
  const opts =
    typeof optsOrWithBody === "object" && optsOrWithBody !== null
      ? optsOrWithBody
      : { withBody: !!optsOrWithBody, bodyChars: Number(legacyBodyChars) || 0, full: false };

  const m = {
    id: r.email_id,
    accountId: r.account_id,
    type: r.type,
    from: r.send_email,
    fromName: r.name,
    to: r.to_email,
    toName: r.to_name,
    subject: r.subject,
    time: r.create_time,
    unread: r.unread === 1,
    deleted: r.is_del === 1,
    status: r.status,
    code: r.code || null,
    messageId: r.message_id || null,
    inReplyTo: r.in_reply_to || null,
    recipient: parseJsonArr(r.recipient),
    cc: parseJsonArr(r.cc),
    bcc: parseJsonArr(r.bcc),
  };

  if (r.is_starred !== undefined) {
    m.starred = Boolean(r.is_starred);
  }
  if (r.att_count !== undefined) {
    m.attachmentCount = Number(r.att_count) || 0;
  }

  const fullBody = opts.full === true || (opts.withBody && opts.bodyChars === 0 && opts.explicitZero);
  if (opts.full === true) {
    m.text = String(r.text || plain(r.content) || "");
    m.html = r.content || null;
  } else if (opts.withBody) {
    const bc = Number(opts.bodyChars) || 0;
    if (fullBody) {
      m.text = String(r.text || plain(r.content) || "");
      m.html = r.content || null;
    } else {
      m.text = String(r.text || plain(r.content) || "").slice(0, bc || 20000);
      if (!bc || bc >= 20000) m.html = r.content || null;
    }
  }

  return m;
}
