import { DurableObject } from "cloudflare:workers";
import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { getCookie, setCookie } from "hono/cookie";
import { z } from "zod";
import { randomBytes } from "node:crypto";
import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import { createMcpServer } from "../server/mcp-tools";
import { AppError, QianjiClient, md5 } from "../server/client";
import { createAccountService, filterSchema } from "../server/account-service";
import { AccountLocks } from "../server/sync";
import { demoSnapshot } from "../server/demo";
import { filterBills, exportCsv, publicBill } from "../server/domain";
import type { Session } from "../server/sql-store";
import type { Env } from "./env";
import { WorkerStore } from "./store";
import { consent, server, read, write } from "./oauth";

const metadata = "/.well-known/oauth-protected-resource/mcp";
const edge = new Hono<{ Bindings: Env }>();
edge.use("*", async (c, next) => {
  if (new URL(c.req.url).origin !== c.env.APP_ORIGIN)
    return c.text("Invalid origin", 403);
  await next();
});
edge.use("*", bodyLimit({ maxSize: 32768 }));
edge.use("*", async (c, next) => {
  if (
    [
      "/oauth/token",
      "/oauth/register",
      "/authorize",
      "/api/auth/login",
      "/api/auth/demo",
    ].includes(c.req.path)
  ) {
    const result = await c.env.AUTH_LIMIT.limit({
      key: c.req.path + ":" + (c.req.header("CF-Connecting-IP") ?? "local"),
    });
    if (!result.success) return c.json({ message: "请求过于频繁" }, 429);
  }
  await next();
});
edge.on("GET", [metadata, "/.well-known/oauth-protected-resource"], (c) =>
  c.json({
    resource: c.env.APP_ORIGIN + "/mcp",
    authorization_servers: [c.env.APP_ORIGIN],
    scopes_supported: [read, write],
    bearer_methods_supported: ["header"],
  }),
);
edge.all("/oauth/token", async (c) => {
  let credential: string | undefined;
  if (c.req.method === "POST") {
    if (
      c.req.header("Content-Type")?.split(";")[0] !==
      "application/x-www-form-urlencoded"
    )
      return c.json({ error: "invalid_request" }, 400);
    const form = await c.req.raw.clone().formData();
    credential = String(
      form.get(
        form.get("grant_type") === "refresh_token" ? "refresh_token" : "code",
      ) ?? "",
    );
  }
  return server(c.env, credential).fetch(
    c.req.raw,
    c.env,
    c.executionCtx as ExecutionContext,
  );
});
edge.on(
  ["GET", "HEAD", "POST", "OPTIONS"],
  ["/oauth/register", "/.well-known/oauth-authorization-server"],
  (c) =>
    server(c.env).fetch(c.req.raw, c.env, c.executionCtx as ExecutionContext),
);
edge.on(
  ["POST", "GET", "HEAD", "DELETE", "OPTIONS"],
  ["/api/*", "/mcp", "/authorize"],
  (c) => c.env.LEDGER.getByName("owner").fetch(c.req.raw),
);
edge.get("*", (c) => c.env.ASSETS.fetch(c.req.raw));
export default {
  fetch: edge.fetch,
  async scheduled(_event: ScheduledController, env: Env) {
    await env.LEDGER.getByName("owner").syncScheduled();
  },
};
export class Ledger extends DurableObject<Env> {
  store = new WorkerStore(this.ctx.storage, this.env.SESSION_KEY);
  client = new QianjiClient((u, i) => fetch(u, i));
  locks = new AccountLocks();
  service = createAccountService(this.store, this.client, this.locks);
  routes = this.createRoutes();
  async syncScheduled() {
    const account = this.store.scheduledAccount(this.env.OWNER_EMAIL);
    if (!account) return;
    try {
      await this.service.sync(account, { full: false });
    } catch (error) {
      if (!(error instanceof AppError && error.code === "BUSY")) throw error;
    }
  }

  // This private RPC runs after the OAuth provider validates the code or refresh token.
  redeem(id: string, uid: string, credential: string) {
    const sql = this.store.storage.sql;
    if (
      !sql
        .exec(
          "SELECT 1 FROM grants WHERE id=? AND uid=? AND kind='OAuth'",
          id,
          uid,
        )
        .toArray().length
    )
      return false;
    sql.exec("DELETE FROM exchanges WHERE expires<=?", Date.now());
    return (
      sql
        .exec(
          "INSERT OR IGNORE INTO exchanges VALUES(?,?) RETURNING 1",
          this.store.hash(credential),
          Date.now() + 31 * 86400_000,
        )
        .toArray().length === 1
    );
  }
  fetch(req: Request) {
    return this.routes.fetch(req);
  }
  createRoutes() {
    const app = new Hono<{ Variables: { account: Session } }>();
    const { store, service, client, locks, env } = this;
    const sql = store.storage.sql;
    app.onError((e, c) => {
      if (e instanceof AppError)
        return Response.json(
          { code: e.code, message: e.message },
          { status: e.statusCode },
        );
      if (e instanceof z.ZodError || e instanceof SyntaxError)
        return c.json({ message: "输入格式不正确" }, 400);
      return c.json({ message: "服务处理失败" }, 500);
    });
    app.use("*", async (c, next) => {
      c.header("Cache-Control", "no-store");
      c.header("X-Content-Type-Options", "nosniff");
      c.header("X-Frame-Options", "DENY");
      const p = c.req.path;
      if (p === "/mcp") return this.mcp(c.req.raw);
      const session = store.session(getCookie(c, "qianji_session"));
      const owner = env.OWNER_EMAIL?.trim().toLowerCase();
      const account =
        session &&
        (session.demo || (owner && session.user.email?.toLowerCase() === owner))
          ? session
          : undefined;
      if (p === "/authorize") return consent(c.req.raw, env, store, account);
      if (!["GET", "HEAD"].includes(c.req.method)) {
        if (c.req.header("Origin") !== env.APP_ORIGIN)
          return c.json({ message: "请求来源不匹配" }, 403);
        if (c.req.header("Content-Type")?.split(";")[0] !== "application/json")
          return c.json({ message: "请求必须使用 JSON" }, 415);
      }
      if (account) c.set("account", account);
      else if (
        ![
          "/api/health",
          "/api/auth/session",
          "/api/auth/demo",
          "/api/auth/login",
        ].includes(p)
      )
        return c.json({ message: "请先登录" }, 401);
      await next();
    });
    app.get("/api/health", (c) => c.json({ ok: true }));
    app.get("/api/auth/session", (c) => {
      const s = c.get("account");
      return c.json({
        authenticated: !!s,
        user: s?.user,
        demo: !!s?.demo,
        demoAvailable: true,
      });
    });
    const cookieOptions = {
      path: "/",
      secure: env.APP_ORIGIN.startsWith("https:"),
      httpOnly: true,
      sameSite: "Lax" as const,
      maxAge: 604800,
    };
    app.on("POST", ["/api/auth/demo", "/api/auth/login"], async (c) => {
      let s: Session;
      if (c.req.path.endsWith("/demo")) {
        const data = demoSnapshot();
        store.save("__demo__", data);
        s = {
          uid: "__demo__",
          demo: true,
          devid: "demo",
          token: "",
          user: data.user,
        };
      } else {
        const { email, password } = z
          .object({
            email: z.email().max(254),
            password: z.string().min(1).max(1024),
          })
          .parse(await c.req.json());
        const owner = env.OWNER_EMAIL?.trim().toLowerCase();
        if (!owner || email.toLowerCase() !== owner)
          return c.json({ message: "仅所有者可登录" }, 403);
        const devid = store.device(email),
          result = await client.call(
            "/account/login",
            { v: email, pwd: md5(password) },
            { uid: "", devid, user: {}, token: "" },
          );
        if (
          !result.user?.id ||
          String(result.user.id).startsWith("__") ||
          !result.token ||
          result.user.email?.toLowerCase() !== owner
        )
          return c.json({ message: "无法确认账号身份" }, 403);
        const uid = String(result.user.id);
        s = {
          uid,
          devid,
          token: result.token,
          user: { id: uid, name: result.user.name, email },
        };
        store.saveScheduledAccount(s);
        if (store.mcpAccount()?.uid === uid) store.connectMcp(s);
      }
      const old = getCookie(c, "qianji_session");
      if (old) store.logout(old);
      setCookie(c, "qianji_session", store.createSession(s), cookieOptions);
      return c.json({ authenticated: true, user: s.user, demo: !!s.demo });
    });
    app.post("/api/auth/logout", (c) => {
      store.logout(getCookie(c, "qianji_session")!);
      setCookie(c, "qianji_session", "", { ...cookieOptions, maxAge: 0 });
      return c.json({ ok: true });
    });
    app.get("/api/bootstrap", async (c) =>
      c.json({
        ...(await service.bootstrap(c.get("account"))),
        scheduledSync: true,
      }),
    );
    app.post("/api/sync", async (c) =>
      c.json(await service.sync(c.get("account"), await c.req.json())),
    );
    app.get("/api/bills", async (c) =>
      c.json(await service.bills(c.get("account"), c.req.query())),
    );
    app.get("/api/bills/export", (c) => {
      const q = filterSchema.parse(c.req.query()),
        csv = q.format !== "json",
        list = filterBills(store.snapshot(c.get("account").uid), {
          ...q,
          page: String(q.page),
          pageSize: String(q.pageSize),
        }).map(publicBill);
      c.header(
        "Content-Disposition",
        'attachment; filename="qianji-bills.' + (csv ? "csv" : "json") + '"',
      );
      return csv
        ? c.body(exportCsv(list), 200, {
            "Content-Type": "text/csv;charset=utf-8",
          })
        : c.json(list);
    });
    app.get("/api/bills/:id", async (c) =>
      c.json(await service.bill(c.get("account"), c.req.param("id"))),
    );
    app.get("/api/statistics", async (c) =>
      c.json(await service.stats(c.get("account"), c.req.query())),
    );
    app.get("/api/budgets", async (c) =>
      c.json(await service.budgets(c.get("account"), c.req.query())),
    );
    app.get("/api/resources/:kind", async (c) =>
      c.json(
        await service.resources(
          c.get("account"),
          c.req.param("kind"),
          c.req.query(),
        ),
      ),
    );
    app.get("/api/settings", async (c) =>
      c.json(await service.settings(c.get("account"))),
    );
    app.post("/api/writes", async (c) =>
      c.json(await service.write(c.get("account"), await c.req.json())),
    );
    app.post("/api/writes/:id/reconcile", async (c) =>
      c.json(await service.reconcile(c.get("account"), c.req.param("id"))),
    );
    app.post("/api/writes/:id/resolve", async (c) =>
      c.json(
        await service.resolveWrite(
          c.get("account"),
          c.req.param("id"),
          await c.req.json(),
        ),
      ),
    );
    app.post("/api/settings/test-book", async (c) =>
      c.json(service.setTestBook(c.get("account"), await c.req.json())),
    );
    app.get("/api/settings/mcp", (c) => {
      const uid = c.get("account").uid,
        bound = store.mcpAccount();
      return c.json({
        available: true,
        endpoint: env.APP_ORIGIN + "/mcp",
        connected: uid === bound?.uid,
        anotherAccountConnected: !!bound && bound.uid !== uid,
      });
    });
    app.post("/api/settings/mcp", async (c) => {
      const s = c.get("account"),
        bound = store.mcpAccount();
      if (s.demo || (bound && bound.uid !== s.uid))
        return c.json({ message: "仅真实绑定账号可管理 MCP" }, 403);
      if (
        z.object({ connected: z.boolean() }).parse(await c.req.json()).connected
      )
        store.connectMcp(s);
      else store.disconnectMcp(s.uid);
      return c.json({ connected: store.mcpAccount()?.uid === s.uid });
    });
    app.use("/api/settings/grants/*", async (c, next) => {
      const s = c.get("account");
      if (s.demo || store.mcpAccount()?.uid !== s.uid)
        return c.json({ message: "请先绑定账号" }, 403);
      await next();
    });
    app.get("/api/settings/grants", (c) =>
      c.json(
        sql
          .exec(
            "SELECT id,name,kind,writable,created FROM grants WHERE uid=? ORDER BY created DESC",
            c.get("account").uid,
          )
          .toArray(),
      ),
    );
    app.post("/api/settings/grants", async (c) => {
      const { name, writable } = z
        .object({
          name: z.string().trim().min(1).max(100),
          writable: z.boolean().default(false),
        })
        .parse(await c.req.json());
      const token = "qj_" + randomBytes(32).toString("base64url");
      sql.exec(
        "INSERT INTO grants VALUES(?,?,?,?,?,?,?)",
        crypto.randomUUID(),
        store.hash(token),
        c.get("account").uid,
        name,
        "API Key",
        Number(writable),
        Date.now(),
      );
      return c.json({ token }, 201);
    });
    app.post("/api/settings/grants/revoke", async (c) => {
      sql.exec(
        "DELETE FROM grants WHERE id=? AND uid=?",
        z.uuid().parse((await c.req.json()).id),
        c.get("account").uid,
      );
      return c.json({ ok: true });
    });
    return app;
  }
  async mcp(req: Request) {
    const { store, env } = this,
      sql = store.storage.sql,
      challenge =
        'Bearer resource_metadata="' + env.APP_ORIGIN + metadata + '"';
    const denied = () =>
      Response.json(
        { error: "invalid_token" },
        {
          status: 401,
          headers: {
            "WWW-Authenticate": challenge,
            "Cache-Control": "no-store",
          },
        },
      );
    const token = req.headers
      .get("Authorization")
      ?.match(/^Bearer ([^\s]+)$/i)?.[1];
    if (!token) return denied();
    const key = token.startsWith("qj_"),
      oauth = key
        ? null
        : await server(env).validateToken<{ id: string }>(
            env.APP_ORIGIN + "/mcp",
            token,
            env,
          );
    const grant = key
      ? sql
          .exec(
            "SELECT uid,writable FROM grants WHERE digest=?",
            store.hash(token),
          )
          .toArray()[0]
      : oauth?.scope.includes(read)
        ? sql
            .exec(
              "SELECT uid,writable FROM grants WHERE id=? AND uid=? AND kind='OAuth'",
              oauth.props.id,
              oauth.userId,
            )
            .toArray()[0]
        : undefined;
    const bound = store.mcpAccount();
    if (
      !grant ||
      !bound ||
      bound.uid !== grant.uid ||
      bound.user.email?.toLowerCase() !== env.OWNER_EMAIL?.trim().toLowerCase()
    )
      return denied();
    if (req.method !== "POST")
      return new Response(null, { status: 405, headers: { Allow: "POST" } });
    const body = (await req.json()) as {
      method?: string;
      params?: { name: string };
    };
    const access = {
      write: !!grant.writable && (!oauth || oauth.scope.includes(write)),
      denied: new Set<string>(),
    };
    const mcp = createMcpServer(store, this.service, access);
    try {
      if (
        body?.method === "tools/call" &&
        access.denied.has(body.params?.name ?? "")
      )
        return Response.json(
          { error: "insufficient_scope" },
          {
            status: 403,
            headers: {
              "WWW-Authenticate":
                challenge +
                ', error="insufficient_scope", scope="mcp:read mcp:write"',
            },
          },
        );
      const transport = new WebStandardStreamableHTTPServerTransport({
        sessionIdGenerator: undefined,
        enableJsonResponse: true,
      });
      await mcp.connect(transport);
      return await transport.handleRequest(req, { parsedBody: body });
    } finally {
      await mcp.close();
    }
  }
}
