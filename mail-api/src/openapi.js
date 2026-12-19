/**
 * OpenAPI 3.0.3 self-description document for mail-api v3.0.0.
 */

export const API_VERSION = "3.1.0";

export function buildOpenApi(env) {
  const baseUrl = String(env?.CLOUDMAIL_BASE || "https://cloudmail.example.com").replace(/\/+$/, "");
  const B = (t, d) => ({ type: t, description: d });
  const arr = (d) => ({ type: "array", items: { type: "integer" }, description: d });
  const P = (desc, props, required) => ({
    post: {
      summary: desc,
      requestBody: {
        required: true,
        content: {
          "application/json": {
            schema: { type: "object", properties: props, required: required || [] },
          },
        },
      },
      responses: { 200: { description: "ok" } },
    },
  });

  const attachmentSchema = {
    type: "array",
    description: "附件数组（最多 20 个）",
    items: {
      type: "object",
      required: ["filename", "content"],
      properties: {
        filename: B("string", "文件名"),
        content: B("string", "Base64 编码内容"),
        contentType: B("string", "MIME 类型（可选）"),
        contentId: B("string", "内嵌图片 Content-ID（可选）"),
      },
    },
  };

  return {
    openapi: "3.0.3",
    info: {
      title: "EAEdward Mail API",
      version: API_VERSION,
      description:
        "自建邮箱的边缘 API v3：读信、状态对账、搜索、等验证码、建一次性邮箱、发信（支持附件与线程头）。鉴权用 Authorization: <API_KEY> 或 X-API-Key: <API_KEY>。",
    },
    servers: [{ url: baseUrl }],
    components: {
      securitySchemes: {
        apiKey: { type: "apiKey", in: "header", name: "Authorization" },
      },
    },
    security: [{ apiKey: [] }],
    paths: {
      "/api/mail/health": {
        get: { summary: "健康检查：D1/R2/KV/Resend", responses: { 200: { description: "ok" } } },
      },
      "/api/mail/openapi.json": {
        get: { summary: "本自描述文档", responses: { 200: { description: "ok" } } },
      },
      "/api/mail/list": P("列邮件（过滤 + 分页 + 增量 + 附件批量）", {
        to: B("string", "收件人模糊"),
        email: B("string", "按邮箱地址精确匹配（收件人或发件人）"),
        toExact: B("string", "email 的别名"),
        from: B("string", "发件人模糊"),
        subject: B("string", "主题模糊"),
        accountId: B("integer", "按账号 ID"),
        type: B("integer", "0=收到 1=发出"),
        deleted: B("boolean", "只看已删除"),
        includeDeleted: B("boolean", "包含已删除"),
        unread: B("boolean", "只看未读"),
        starred: B("boolean", "只看星标"),
        codeOnly: B("boolean", "只看含验证码"),
        days: B("number", "近 N 天（未传 hours 时生效）"),
        hours: B("number", "近 N 小时"),
        since: B("integer", "email_id 大于该值（增量）"),
        page: B("integer"),
        size: B("integer", "≤200"),
        order: B("string", "asc|desc"),
        body: B("boolean", "附带正文"),
        body_chars: B("integer", "正文截断长度"),
        full: B("boolean", "返回完整未截断 text 与 html"),
        withAttachments: B("boolean", "批量附带每封邮件的附件元数据列表"),
      }),
      "/api/mail/get": P(
        "取单封全文 + 附件列表（默认标已读）",
        {
          id: B("integer", "邮件 ID"),
          chars: B("integer", "正文截断（0 表示不截断）"),
          full: B("boolean", "返回完整未截断 text 与 html"),
          markRead: B("boolean", "默认 true"),
        },
        ["id"]
      ),
      "/api/mail/states": P("轻量状态对账接口（不含正文与附件）", {
        accountId: B("integer", "按账号 ID"),
        email: B("string", "按邮箱地址精确匹配"),
        toExact: B("string", "email 的别名"),
        type: B("integer", "0=收到 1=发出"),
        includeDeleted: B("boolean", "默认 true"),
        sinceId: B("integer", "email_id 大于该值"),
        ids: arr("按指定 ID 列表查询"),
        limit: B("integer", "默认 2000，上限 5000"),
      }),
      "/api/mail/search": P(
        "多字段模糊搜索",
        {
          q: B("string", "关键词"),
          to: B("string"),
          fields: B("string", "subject,text,content,send_email,to_email 的子集"),
          hours: B("number"),
          size: B("integer"),
          page: B("integer"),
          body: B("boolean"),
          body_chars: B("integer"),
        },
        ["q"]
      ),
      "/api/mail/codes": P("取验证码（优先落库 code 字段）", {
        to: B("string"),
        from: B("string"),
        hours: B("number", "默认 2"),
        size: B("integer"),
      }),
      "/api/mail/wait": P("长轮询等新邮件/验证码 —— AI 自动化首选", {
        to: B("string"),
        from: B("string"),
        subject: B("string"),
        sinceId: B("integer", "只看比它新的"),
        wantCode: B("boolean", "只要带验证码的"),
        timeout: B("number", "秒，默认 60，上限 300"),
        interval: B("number", "秒，默认 2"),
        chars: B("integer", "正文截断"),
      }),
      "/api/mail/stats": P("统计：总量/今日/未读/附件/按邮箱", {}),
      "/api/mail/read": P("标已读/未读（单条、批量或全部）", {
        id: B("integer"),
        ids: arr("批量 ID"),
        all: B("boolean", "全部"),
        unread: B("boolean"),
      }),
      "/api/mail/star": P("加/取消星标", {
        id: B("integer"),
        ids: arr("批量"),
        remove: B("boolean"),
        userId: B("integer", "可选；不传则自动取邮件归属 user_id"),
      }),
      "/api/mail/delete": P("软删 / 恢复 / 硬删（硬删同步清理 R2 附件）", {
        id: B("integer"),
        ids: arr("批量"),
        hard: B("boolean", "连 R2 附件与星标一起清"),
        restore: B("boolean"),
      }),
      "/api/mail/attachment/{id}": {
        get: {
          summary: "下载附件（R2 直出）",
          parameters: [{ name: "id", in: "path", required: true, schema: { type: "integer" } }],
          responses: { 200: { description: "二进制流" } },
        },
      },
      "/api/mail/keys/list": P("列 KV 管理的子 API Key（仅管理员）", {}),
      "/api/mail/keys/create": P("创建新的子 API Key（仅管理员，明文仅返回一次）", {
        name: B("string", "Key 名称（1~60 字符，例如 DaMail / Hermes）"),
      }, ["name"]),
      "/api/mail/keys/toggle": P("启用或禁用指定 API Key（仅管理员）", {
        id: B("string", "Key ID"),
        enabled: B("boolean", "是否启用"),
      }, ["id", "enabled"]),
      "/api/mail/keys/delete": P("删除指定 API Key（仅管理员）", {
        id: B("string", "Key ID"),
      }, ["id"]),
      "/api/mailbox/list": P("列所有邮箱账号 + 未读数（含 oneshot 标记）", {}),
      "/api/mailbox/create": P("建号（可设密码，能用网页登录）", {
        email: B("string", "完整地址"),
        prefix: B("string"),
        domain: B("string"),
        password: B("string", "不传则随机并返回"),
        name: B("string"),
        ttl: B("number", "小时，设了就标记一次性"),
      }),
      "/api/mailbox/claim": P("一次性邮箱：即建即用", {
        prefix: B("string"),
        domain: B("string"),
        ttl: B("number", "默认 2 小时"),
        password: B("string"),
      }),
      "/api/mailbox/delete": P("删号（默认软删；硬删同步清理 R2 附件）", {
        email: B("string"),
        accountId: B("integer"),
        hard: B("boolean"),
      }),
      "/api/mailbox/cleanup": P("清理过期一次性邮箱（同步清理 R2 附件）", {
        all: B("boolean", "true=全清"),
      }),
      "/api/mail/send": P(
        "发信（Resend 直达 + 落库发件箱，支持 text+html/附件/线程头）",
        {
          to: B("string", "逗号分隔或数组"),
          subject: B("string"),
          text: B("string"),
          html: B("string"),
          from: B("string", "支持 Name <addr>"),
          name: B("string", "发件人显示名"),
          replyTo: B("string"),
          cc: B("string"),
          bcc: B("string"),
          messageId: B("string"),
          inReplyTo: B("string"),
          references: B("string"),
          headers: { type: "object", additionalProperties: { type: "string" }, description: "自定义邮件头" },
          attachments: attachmentSchema,
        },
        ["to", "subject"]
      ),
      "/api/mail/reply": P(
        "回复某封邮件（自动 Re: / In-Reply-To / References，支持附件）",
        {
          id: B("integer", "被回复邮件 ID"),
          text: B("string"),
          html: B("string"),
          to: B("string"),
          from: B("string"),
          cc: B("string"),
          bcc: B("string"),
          attachments: attachmentSchema,
        },
        ["id"]
      ),
    },
    "x-agent-recipes": {
      注册账号拿验证码: [
        "POST /api/mailbox/claim {ttl:1} → address / sinceId",
        "POST /api/mail/wait {to:address, wantCode:true, timeout:180} → code",
        "POST /api/mailbox/cleanup {}",
      ],
      增量拉新邮件: "POST /api/mail/list {since:<上次最大 id>, full:true, withAttachments:true}",
      状态对账: "POST /api/mail/states {limit:2000}",
      发信: "POST /api/mail/send {to,subject,text}",
      网页登录: `${baseUrl} 用 created.email + password`,
    },
  };
}
