import assert from "node:assert/strict";
import { describe, it, beforeEach, afterEach } from "node:test";
import worker from "../src/index.js";

/**
 * Minimal in-memory SQLite-like D1 mock tailored for the SQL patterns used by mail-api.
 * Uses real `DatabaseSync` from `node:sqlite` when available (Node 22.5+), ensuring
 * genuine SQL execution for WHERE/JOIN/EXISTS/COLLATE NOCASE/LIMIT/OFFSET/IN.
 */
import { DatabaseSync } from "node:sqlite";

function createMockDb() {
  const sqlite = new DatabaseSync(":memory:");
  sqlite.exec(`
    CREATE TABLE user (
      user_id INTEGER PRIMARY KEY AUTOINCREMENT,
      email TEXT,
      password TEXT,
      salt TEXT,
      type INTEGER DEFAULT 1,
      os TEXT DEFAULT '',
      browser TEXT DEFAULT '',
      active_ip TEXT DEFAULT '',
      create_ip TEXT DEFAULT '',
      device TEXT DEFAULT '',
      active_time TEXT DEFAULT '',
      create_time TEXT DEFAULT '',
      send_count INTEGER DEFAULT 0,
      is_del INTEGER DEFAULT 0
    );
    CREATE TABLE account (
      account_id INTEGER PRIMARY KEY AUTOINCREMENT,
      email TEXT,
      name TEXT,
      user_id INTEGER,
      status INTEGER DEFAULT 0,
      is_del INTEGER DEFAULT 0,
      create_time TEXT DEFAULT '',
      latest_email_time TEXT DEFAULT ''
    );
    CREATE TABLE email (
      email_id INTEGER PRIMARY KEY AUTOINCREMENT,
      send_email TEXT,
      name TEXT DEFAULT '',
      account_id INTEGER,
      user_id INTEGER,
      subject TEXT,
      content TEXT,
      text TEXT,
      create_time TEXT,
      is_del INTEGER DEFAULT 0,
      type INTEGER DEFAULT 0,
      resend_email_id TEXT DEFAULT '',
      status INTEGER DEFAULT 0,
      recipient TEXT DEFAULT '[]',
      cc TEXT DEFAULT '[]',
      bcc TEXT DEFAULT '[]',
      to_email TEXT,
      to_name TEXT DEFAULT '',
      unread INTEGER DEFAULT 1,
      message_id TEXT DEFAULT '',
      in_reply_to TEXT DEFAULT '',
      code TEXT DEFAULT ''
    );
    CREATE TABLE attachments (
      att_id INTEGER PRIMARY KEY AUTOINCREMENT,
      email_id INTEGER,
      account_id INTEGER,
      key TEXT,
      filename TEXT,
      mime_type TEXT,
      size INTEGER,
      content_id TEXT DEFAULT '',
      type INTEGER DEFAULT 0
    );
    CREATE TABLE star (
      star_id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER,
      email_id INTEGER
    );
  `);

  const wrap = (sql, params = []) => ({
    bind(...args) {
      return wrap(sql, args);
    },
    async first() {
      const stmt = sqlite.prepare(sql);
      return stmt.get(...params) ?? null;
    },
    async all() {
      const stmt = sqlite.prepare(sql);
      return { results: stmt.all(...params) };
    },
    async run() {
      const stmt = sqlite.prepare(sql);
      const info = stmt.run(...params);
      return {
        success: true,
        meta: {
          changes: Number(info.changes),
          last_row_id: Number(info.lastInsertRowid),
        },
      };
    },
  });

  return {
    sqlite,
    prepare(sql) {
      return wrap(sql);
    },
  };
}

function createMockR2() {
  const store = new Map();
  const deleted = [];
  return {
    store,
    deleted,
    async get(key) {
      if (!store.has(key)) return null;
      return { body: store.get(key) };
    },
    async delete(key) {
      deleted.push(key);
      store.delete(key);
    },
  };
}

function createMockKV() {
  const store = new Map([
    ["setting:", JSON.stringify({ domain: ["example.com", "alt.example.com", "custom.example.com"] })],
  ]);
  return {
    store,
    async get(key, type) {
      const val = store.get(key) ?? null;
      if (val && type === "json") return JSON.parse(val);
      return val;
    },
    async put(key, val) {
      store.set(key, String(val));
    },
    async delete(key) {
      store.delete(key);
    },
    async list({ prefix = "" } = {}) {
      const keys = [...store.keys()].filter((k) => k.startsWith(prefix)).map((name) => ({ name }));
      return { keys };
    },
  };
}

function seed(env) {
  const db = env.DB.sqlite;
  db.prepare(
    "INSERT INTO user (user_id, email, type) VALUES (1, 'admin@example.com', 0), (7, 'alice@example.com', 1)"
  ).run();
  db.prepare(
    `INSERT INTO account (account_id, email, name, user_id, create_time) VALUES
     (1, 'admin@example.com', 'Admin', 1, '2026-12-19 10:00:00'),
     (2, 'alice@example.com', 'Alice', 7, '2026-12-19 10:00:00')`
  ).run();

  const longText = "A".repeat(25000);
  db.prepare(
    `INSERT INTO email (email_id, send_email, name, account_id, user_id, subject, content, text, create_time, is_del, type, to_email, unread, message_id, in_reply_to, code)
     VALUES
     (10, 'sender@example.com', 'Sender', 1, 1, 'Long Mail', '<p>HTML body</p>', ?, '2026-12-19 12:00:00', 0, 0, 'admin@example.com', 1, '<m10@example.com>', '<m0@example.com>', ''),
     (11, 'otp@service.com', 'OTP', 2, 7, 'Your code is 482910', '<p>482910</p>', 'Your code is 482910', '2026-12-18 12:00:00', 0, 0, 'alice@example.com', 1, '<m11@service.com>', '', '482910'),
     (12, 'old@example.com', 'Old', 1, 1, 'Deleted Mail', '<p>Deleted</p>', 'Deleted', '2026-12-10 12:00:00', 1, 0, 'admin@example.com', 0, '<m12@example.com>', '', '')`
  ).run(longText);

  db.prepare(
    `INSERT INTO attachments (att_id, email_id, account_id, key, filename, mime_type, size, content_id, type)
     VALUES (100, 10, 1, 'att/10/hello.txt', 'hello.txt', 'text/plain', 5, '', 0)`
  ).run();
  env.R2.store.set("att/10/hello.txt", "hello");
  db.prepare("INSERT INTO star (user_id, email_id) VALUES (7, 11)").run();
}

async function req(env, method, path, body, headers = {}) {
  const init = { method, headers: { ...headers } };
  if (body !== undefined) {
    init.headers["Content-Type"] = "application/json";
    init.body = JSON.stringify(body);
  }
  return worker.fetch(new Request(`https://cloudmail.example.com${path}`, init), env);
}

describe("cloudmail-api v3", () => {
  let env;
  let originalFetch;

  beforeEach(() => {
    env = {
      ALLOW_ORIGIN: "*",
      API_KEY: "test-secret-key-12345",
      CLOUDMAIL_BASE: "https://cloudmail.example.com",
      DEFAULT_FROM: "agents@example.com",
      RESEND_KEY: "re_test_key",
      DB: createMockDb(),
      R2: createMockR2(),
      KV: createMockKV(),
    };
    seed(env);
    originalFetch = globalThis.fetch;
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
  });

  it("enforces constant-time API key authentication across header formats", async () => {
    assert.equal((await req(env, "POST", "/api/mail/states", {})).status, 401);
    assert.equal(
      (await req(env, "POST", "/api/mail/states", {}, { Authorization: "wrong" })).status,
      401
    );
    assert.equal(
      (await req(env, "POST", "/api/mail/states", {}, { Authorization: env.API_KEY })).status,
      200
    );
    assert.equal(
      (await req(env, "POST", "/api/mail/states", {}, { Authorization: `Bearer ${env.API_KEY}` }))
        .status,
      200
    );
    assert.equal(
      (await req(env, "POST", "/api/mail/states", {}, { "X-API-Key": env.API_KEY })).status,
      200
    );
  });

  it("serves health v3.0.0 and OpenAPI pointing at CLOUDMAIL_BASE", async () => {
    const hRes = await req(env, "GET", "/api/mail/health");
    assert.equal(hRes.status, 200);
    const h = await hRes.json();
    assert.equal(h.code, 200);
    assert.equal(h.data.version, "3.1.0");
    assert.equal(h.data.d1.ok, true);
    assert.equal(h.data.r2, true);
    assert.equal(h.data.kv, true);
    assert.equal(h.data.resend, true);
    assert.ok(h.data.endpoints.includes("/api/mail/states"));
    assert.ok(h.data.endpoints.includes("/api/mail/keys/list"));

    const oaRes = await req(env, "GET", "/api/mail/openapi.json");
    assert.equal(oaRes.status, 200);
    const oa = await oaRes.json();
    assert.equal(oa.info.version, "3.1.0");
    assert.equal(oa.servers[0].url, "https://cloudmail.example.com");
    assert.ok(oa.paths["/api/mail/states"]);
  });

  it("supports list with since, full untruncated body, withAttachments, days, exact email, starred and attachmentCount", async () => {
    const res = await req(
      env,
      "POST",
      "/api/mail/list",
      { full: true, withAttachments: true, order: "asc" },
      { Authorization: env.API_KEY }
    );
    assert.equal(res.status, 200);
    const { data } = await res.json();
    assert.equal(data.total, 2);
    assert.equal(data.list[0].id, 10);
    assert.equal(data.list[0].text.length, 25000);
    assert.equal(data.list[0].html, "<p>HTML body</p>");
    assert.equal(data.list[0].starred, false);
    assert.equal(data.list[0].attachmentCount, 1);
    assert.equal(data.list[0].attachments.length, 1);
    assert.equal(data.list[0].attachments[0].filename, "hello.txt");
    assert.equal(data.list[1].starred, true);
    assert.equal(data.list[1].attachmentCount, 0);

    const sinceRes = await req(
      env,
      "POST",
      "/api/mail/list",
      { since: 10 },
      { Authorization: env.API_KEY }
    );
    const sinceData = (await sinceRes.json()).data;
    assert.equal(sinceData.total, 1);
    assert.equal(sinceData.list[0].id, 11);

    const exactRes = await req(
      env,
      "POST",
      "/api/mail/list",
      { email: "ALICE@example.com" },
      { Authorization: env.API_KEY }
    );
    const exactData = (await exactRes.json()).data;
    assert.equal(exactData.total, 1);
    assert.equal(exactData.list[0].id, 11);

    const daysRes = await req(
      env,
      "POST",
      "/api/mail/list",
      { days: 30, includeDeleted: true },
      { Authorization: env.API_KEY }
    );
    const daysData = (await daysRes.json()).data;
    assert.equal(daysData.total, 3);
  });

  it("returns lightweight state reconciliation from /api/mail/states", async () => {
    const res = await req(
      env,
      "POST",
      "/api/mail/states",
      { limit: 10 },
      { Authorization: env.API_KEY }
    );
    assert.equal(res.status, 200);
    const { data } = await res.json();
    assert.equal(data.total, 3);
    assert.equal(data.maxId, 12);
    assert.deepEqual(data.list[0], {
      id: 10,
      accountId: 1,
      type: 0,
      unread: true,
      deleted: false,
      starred: false,
    });
    assert.deepEqual(data.list[1], {
      id: 11,
      accountId: 2,
      type: 0,
      unread: true,
      deleted: false,
      starred: true,
    });
    assert.deepEqual(data.list[2], {
      id: 12,
      accountId: 1,
      type: 0,
      unread: false,
      deleted: true,
      starred: false,
    });
  });

  it("handles /api/mail/get validation (400/404), full body, and markRead:false", async () => {
    assert.equal(
      (await req(env, "POST", "/api/mail/get", {}, { Authorization: env.API_KEY })).status,
      400
    );
    assert.equal(
      (await req(env, "POST", "/api/mail/get", { id: 999999 }, { Authorization: env.API_KEY }))
        .status,
      404
    );
    const res = await req(
      env,
      "POST",
      "/api/mail/get",
      { id: 10, full: true, markRead: false },
      { Authorization: env.API_KEY }
    );
    assert.equal(res.status, 200);
    const { data } = await res.json();
    assert.equal(data.text.length, 25000);
    assert.equal(data.html, "<p>HTML body</p>");
    assert.equal(data.attachments.length, 1);

    const row = env.DB.sqlite.prepare("SELECT unread FROM email WHERE email_id = 10").get();
    assert.equal(row.unread, 1);
  });

  it("sends both html+text, attachments, threading headers, and parses From display name; replies cleanly; maps Resend errors to 502", async () => {
    let capturedPayload = null;
    globalThis.fetch = async (url, init) => {
      assert.equal(url, "https://api.resend.com/emails");
      capturedPayload = JSON.parse(init.body);
      return new Response(JSON.stringify({ id: "re_msg_1" }), { status: 200 });
    };

    const badRes = await req(
      env,
      "POST",
      "/api/mail/send",
      { to: "bob@example.com" },
      { Authorization: env.API_KEY }
    );
    assert.equal(badRes.status, 400);

    const sendRes = await req(
      env,
      "POST",
      "/api/mail/send",
      {
        from: "Example Admin <admin@example.com>",
        to: "bob@example.com",
        subject: "Hello",
        text: "Plain body",
        html: "<p>HTML body</p>",
        inReplyTo: "<prev@example.com>",
        references: "<root@example.com> <prev@example.com>",
        headers: { "X-Custom": "1" },
        attachments: [
          { filename: "note.txt", content: "aGVsbG8=", contentType: "text/plain" },
        ],
      },
      { Authorization: env.API_KEY }
    );
    assert.equal(sendRes.status, 200);
    const sendData = (await sendRes.json()).data;
    assert.equal(sendData.id, "re_msg_1");
    assert.equal(sendData.attachmentCount, 1);
    assert.equal(capturedPayload.text, "Plain body");
    assert.equal(capturedPayload.html, "<p>HTML body</p>");
    assert.deepEqual(capturedPayload.headers, {
      "X-Custom": "1",
      "In-Reply-To": "<prev@example.com>",
      References: "<root@example.com> <prev@example.com>",
    });
    assert.deepEqual(capturedPayload.attachments, [
      { filename: "note.txt", content: "aGVsbG8=", content_type: "text/plain" },
    ]);

    const saved = env.DB.sqlite
      .prepare("SELECT send_email, name, in_reply_to FROM email WHERE email_id = ?")
      .get(sendData.savedEmailId);
    assert.equal(saved.send_email, "admin@example.com");
    assert.equal(saved.name, "Example Admin");
    assert.equal(saved.in_reply_to, "<prev@example.com>");

    // Reply auto-wires Re:, In-Reply-To, References
    const replyRes = await req(
      env,
      "POST",
      "/api/mail/reply",
      { id: 10, text: "Got it", html: "<p>Got it</p>" },
      { Authorization: env.API_KEY }
    );
    assert.equal(replyRes.status, 200);
    assert.equal(capturedPayload.subject, "Re: Long Mail");
    assert.equal(capturedPayload.headers["In-Reply-To"], "<m10@example.com>");
    assert.equal(capturedPayload.headers.References, "<m0@example.com> <m10@example.com>");

    // Resend rejection maps to 502
    globalThis.fetch = async () =>
      new Response(JSON.stringify({ message: "rate limited" }), { status: 429 });
    const errRes = await req(
      env,
      "POST",
      "/api/mail/send",
      { to: "bob@example.com", subject: "Hi", text: "Test" },
      { Authorization: env.API_KEY }
    );
    assert.equal(errRes.status, 502);
  });

  it("deletes R2 attachment objects on hard delete and restores soft-deleted mail", async () => {
    const restoreRes = await req(
      env,
      "POST",
      "/api/mail/delete",
      { id: 12, restore: true },
      { Authorization: env.API_KEY }
    );
    assert.equal(restoreRes.status, 200);
    assert.equal(
      env.DB.sqlite.prepare("SELECT is_del FROM email WHERE email_id = 12").get().is_del,
      0
    );

    const purgeRes = await req(
      env,
      "POST",
      "/api/mail/delete",
      { id: 10, hard: true },
      { Authorization: env.API_KEY }
    );
    assert.equal(purgeRes.status, 200);
    const { data } = await purgeRes.json();
    assert.equal(data.r2Deleted, 1);
    assert.deepEqual(env.R2.deleted, ["att/10/hello.txt"]);
    assert.equal(
      env.DB.sqlite.prepare("SELECT COUNT(*) AS n FROM email WHERE email_id = 10").get().n,
      0
    );
  });

  it("resolves email owner user_id when starring without explicit userId", async () => {
    const res = await req(
      env,
      "POST",
      "/api/mail/star",
      { id: 10 },
      { Authorization: env.API_KEY }
    );
    assert.equal(res.status, 200);
    const star = env.DB.sqlite
      .prepare("SELECT user_id FROM star WHERE email_id = 10")
      .get();
    assert.equal(star.user_id, 1);
  });

  it("returns 409 on duplicate mailbox and uses CLOUDMAIL_BASE in webLogin", async () => {
    const dup = await req(
      env,
      "POST",
      "/api/mailbox/create",
      { email: "admin@example.com" },
      { Authorization: env.API_KEY }
    );
    assert.equal(dup.status, 409);

    const created = await req(
      env,
      "POST",
      "/api/mailbox/create",
      { email: "newbox@example.com" },
      { Authorization: env.API_KEY }
    );
    assert.equal(created.status, 200);
    const { data } = await created.json();
    assert.ok(data.webLogin.startsWith("https://cloudmail.example.com"));
  });

  it("supports CloudMail Admin JWT auth and rejects non-admin JWT", async () => {
    const b64url = (obj) =>
      Buffer.from(JSON.stringify(obj))
        .toString("base64")
        .replace(/=/g, "")
        .replace(/\+/g, "-")
        .replace(/\//g, "_");
    const makeJwt = (payload) => `${b64url({ alg: "HS256", typ: "JWT" })}.${b64url(payload)}.sig`;

    env.KV.store.set(
      "auth-uid:1",
      JSON.stringify({
        user: { userId: 1, email: "admin@example.com" },
        tokens: ["tok-admin"],
      })
    );
    env.KV.store.set(
      "auth-uid:7",
      JSON.stringify({
        user: { userId: 7, email: "alice@example.com" },
        tokens: ["tok-alice"],
      })
    );

    const adminJwt = makeJwt({ userId: 1, token: "tok-admin" });
    const aliceJwt = makeJwt({ userId: 7, token: "tok-alice" });

    assert.equal(
      (await req(env, "POST", "/api/mail/keys/list", {}, { Authorization: adminJwt })).status,
      200
    );
    assert.equal(
      (await req(env, "POST", "/api/mail/stats", {}, { Authorization: adminJwt })).status,
      200
    );
    assert.equal(
      (await req(env, "POST", "/api/mail/stats", {}, { Authorization: aliceJwt })).status,
      401
    );
  });

  it("manages KV sub-keys with admin-only guards, toggle, and delete", async () => {
    const createRes = await req(
      env,
      "POST",
      "/api/mail/keys/create",
      { name: "DaMail" },
      { Authorization: env.API_KEY }
    );
    assert.equal(createRes.status, 200);
    const created = (await createRes.json()).data;
    assert.ok(created.key.startsWith("cmk_"));
    assert.equal(created.name, "DaMail");

    // Sub-key can access mail endpoints
    assert.equal(
      (await req(env, "POST", "/api/mail/states", {}, { Authorization: `Bearer ${created.key}` }))
        .status,
      200
    );
    // Sub-key cannot access admin key management endpoints (403)
    assert.equal(
      (await req(env, "POST", "/api/mail/keys/list", {}, { Authorization: created.key })).status,
      403
    );

    // List does not expose hash
    const listRes = await req(
      env,
      "POST",
      "/api/mail/keys/list",
      {},
      { Authorization: env.API_KEY }
    );
    const listData = (await listRes.json()).data;
    assert.equal(listData.masterConfigured, true);
    assert.equal(listData.total, 1);
    assert.equal("hash" in listData.list[0], false);
    assert.ok(listData.list[0].lastUsedAt);

    // Disable key -> 401
    const toggleRes = await req(
      env,
      "POST",
      "/api/mail/keys/toggle",
      { id: created.id, enabled: false },
      { Authorization: env.API_KEY }
    );
    assert.equal(toggleRes.status, 200);
    assert.equal(
      (await req(env, "POST", "/api/mail/states", {}, { Authorization: created.key })).status,
      401
    );

    // Delete key
    const delRes = await req(
      env,
      "POST",
      "/api/mail/keys/delete",
      { id: created.id },
      { Authorization: env.API_KEY }
    );
    assert.equal(delRes.status, 200);
    const afterList = (
      await (
        await req(env, "POST", "/api/mail/keys/list", {}, { Authorization: env.API_KEY })
      ).json()
    ).data;
    assert.equal(afterList.total, 0);
  });

  it("marks oneshot mailboxes in /api/mailbox/list", async () => {
    const claimRes = await req(
      env,
      "POST",
      "/api/mailbox/claim",
      { prefix: "temp1", domain: "example.com", ttl: 2 },
      { Authorization: env.API_KEY }
    );
    assert.equal(claimRes.status, 200);
    const mbRes = await req(
      env,
      "POST",
      "/api/mailbox/list",
      {},
      { Authorization: env.API_KEY }
    );
    const mbData = (await mbRes.json()).data;
    const temp = mbData.list.find((m) => m.email === "temp1@example.com");
    const admin = mbData.list.find((m) => m.email === "admin@example.com");
    assert.equal(temp.oneshot, true);
    assert.equal(admin.oneshot, false);
  });
});
