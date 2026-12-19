/**
 * mail-api v3 — Modular Cloudflare Worker REST API for CloudMail.
 */

import { domainList, q1 } from "./lib/db.js";
import { ApiError, authenticateRequest, bad, corsHeaders, jsonHeaders, ok } from "./lib/http.js";
import {
  attachmentGet,
  mailCodes,
  mailGet,
  mailList,
  mailSearch,
  mailStates,
  mailStats,
  mailWait,
} from "./handlers/mail-read.js";
import { mailDelete, mailRead, mailStar, replyMail, sendMail } from "./handlers/mail-write.js";
import { keysCreate, keysDelete, keysList, keysToggle } from "./handlers/keys.js";
import {
  mailboxClaim,
  mailboxCleanup,
  mailboxCreate,
  mailboxDelete,
  mailboxList,
} from "./handlers/mailbox.js";
import { API_VERSION, buildOpenApi } from "./openapi.js";

const ROUTES = {
  "/api/mail/list": mailList,
  "/api/mail/get": mailGet,
  "/api/mail/states": mailStates,
  "/api/mail/search": mailSearch,
  "/api/mail/codes": mailCodes,
  "/api/mail/wait": mailWait,
  "/api/mail/stats": mailStats,
  "/api/mail/read": mailRead,
  "/api/mail/star": mailStar,
  "/api/mail/delete": mailDelete,
  "/api/mail/keys/list": keysList,
  "/api/mail/keys/create": keysCreate,
  "/api/mail/keys/toggle": keysToggle,
  "/api/mail/keys/delete": keysDelete,
  "/api/mailbox/list": mailboxList,
  "/api/mailbox/create": mailboxCreate,
  "/api/mailbox/claim": mailboxClaim,
  "/api/mailbox/delete": mailboxDelete,
  "/api/mailbox/cleanup": mailboxCleanup,
  "/api/send": sendMail,
  "/api/reply": replyMail,
};

const ADMIN_ONLY_ROUTES = new Set([
  "/api/mail/keys/list",
  "/api/mail/keys/create",
  "/api/mail/keys/toggle",
  "/api/mail/keys/delete",
]);

// Allow mounting under <domain>/api/mail*
const ALIAS = {
  "/api/mail/health": "/health",
  "/api/mail/healthz": "/health",
  "/api/mail/openapi.json": "/openapi.json",
  "/api/mail/send": "/api/send",
  "/api/mail/reply": "/api/reply",
  "/api/mail/stats": "/api/mail/stats",
};

async function handleHealth(env) {
  const out = {
    server: "mail-api",
    version: API_VERSION,
    edge: true,
    resend: !!env.RESEND_KEY,
    defaultFrom: env.DEFAULT_FROM || null,
  };
  try {
    const r = await q1(env, "SELECT COUNT(*) AS n, MAX(email_id) AS m FROM email");
    out.d1 = { ok: true, emails: r ? r.n : 0, newestId: r ? r.m : null };
  } catch (e) {
    out.d1 = { ok: false, error: String(e?.message || e).slice(0, 150) };
  }
  out.r2 = !!env.R2;
  try {
    out.kv = !!(await env.KV.get("setting:"));
  } catch {
    out.kv = false;
  }
  try {
    out.domains = await domainList(env);
  } catch {
    out.domains = [];
  }
  out.endpoints = Object.keys(ROUTES).concat([
    "/api/mail/attachment/{id}",
    "/api/mail/openapi.json",
    "/api/mail/health",
  ]);
  return ok(out, env);
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const raw = url.pathname.replace(/\/+$/, "") || "/";
    const path = ALIAS[raw] || raw;

    if (request.method === "OPTIONS") {
      return new Response(null, { status: 204, headers: corsHeaders(env) });
    }

    if (request.method === "GET") {
      const m = path.match(/^\/api\/mail\/attachment\/(\d+)$/);
      if (m) {
        if (!(await authenticateRequest(request, env))) return bad(401, "invalid api key", env);
        try {
          return await attachmentGet(env, m[1]);
        } catch (e) {
          const status = e instanceof ApiError ? e.status : 500;
          const code = e instanceof ApiError ? e.code : 500;
          if (status >= 500) {
            console.error(
              JSON.stringify({ level: "error", path, status, message: String(e?.message || e) })
            );
          }
          return bad(code, String(e?.message || e), env, status);
        }
      }
      if (path === "/openapi.json") {
        return new Response(JSON.stringify(buildOpenApi(env)), { headers: jsonHeaders(env) });
      }
      if (path === "/health" || path === "/healthz") {
        return handleHealth(env);
      }
      if (path === "/" || path === "/routes") {
        return ok(
          {
            server: `mail-api v${API_VERSION}`,
            auth: "Authorization: <API_KEY>",
            endpoints: Object.keys(ROUTES),
            openapi: "/openapi.json",
          },
          env
        );
      }
      return bad(404, "not found", env, 404);
    }

    if (request.method !== "POST") return bad(405, "use POST", env, 405);
    const auth = await authenticateRequest(request, env);
    if (!auth) return bad(401, "invalid api key", env);

    const fn = ROUTES[path];
    if (!fn) return bad(404, `unknown endpoint: ${path}`, env, 404);
    if (ADMIN_ONLY_ROUTES.has(path) && !auth.admin) {
      return bad(403, "admin permission required", env, 403);
    }

    let args = {};
    try {
      const txt = await request.text();
      args = txt ? JSON.parse(txt) : {};
    } catch {
      return bad(400, "invalid JSON body", env, 400);
    }

    try {
      return ok(await fn(env, args), env);
    } catch (e) {
      const status = e instanceof ApiError ? e.status : 500;
      const code = e instanceof ApiError ? e.code : 500;
      if (status >= 500) {
        console.error(
          JSON.stringify({ level: "error", path, status, message: String(e?.message || e) })
        );
      }
      return bad(code, String(e?.message || e), env, status);
    }
  },
};
