import { test } from "node:test";
import assert from "node:assert/strict";
import { randomBytes, createHash } from "node:crypto";
import { resolve, join } from "node:path";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { Miniflare } from "miniflare";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";

test("workerd serves owner API and authenticated MCP through persistent bindings", async () => {
  const origin = "https://ledger.example.com",
    email = "test@example.com",
    uid = "100",
    root = await mkdtemp(join(tmpdir(), "ledger-test-"));
  const bundle = resolve(".cloudflare/output/v1/workers/default/bundle");
  const cursors = [];
  const options = {
    modules: true,
    modulesRoot: bundle,
    scriptPath: join(bundle, "index.js"),
    compatibilityDate: "2026-06-01",
    compatibilityFlags: ["nodejs_compat"],
    bindings: {
      APP_ORIGIN: origin,
      OWNER_EMAIL: email,
      SESSION_KEY: randomBytes(32).toString("hex"),
    },
    ratelimits: {
      AUTH_LIMIT: { namespace_id: "1", simple: { limit: 90, period: 60 } },
    },
    kvNamespaces: ["OAUTH_KV"],
    kvPersist: join(root, "kv"),
    durableObjects: { LEDGER: { className: "Ledger", useSQLite: true } },
    durableObjectsPersist: join(root, "do"),
    outboundService: async (req) => {
      const path = new URL(req.url).pathname,
        user = { id: uid, name: "Test", email };
      switch (path) {
        case "/account/login":
          return Response.json({ ec: 200, data: { user, token: "test-only" } });
        case "/client/init":
          return Response.json({
            ec: 200,
            data: { userinfo: user, books: [{ bookid: "-1", name: "Test" }] },
          });
        case "/syncv2/pull":
          cursors.push(new URLSearchParams(await req.text()).get("lasttimes"));
          return Response.json({
            ec: 200,
            data: {
              changes: Array.from({ length: 300 }, (_, i) => ({
                id: String(i + 1),
                bookid: "-1",
                userid: uid,
                cateid: "1",
                type: 1,
                money: "1",
                time: 1700000000,
                remark: "a".repeat(8000),
              })),
              deletes: [],
              bookid: "-1",
              pageoffset: 0,
              pagesign: "ok",
              hasmore: 0,
              lasttimes: { "-1": 1 },
            },
          });
        default:
          throw Error("Unexpected mock upstream path " + path);
      }
    },
  };
  let mf = new Miniflare(options);
  try {
    const request = (p, init = {}) =>
      mf.dispatchFetch(origin + p, { redirect: "manual", ...init });
    let cookie = "";
    const post = (p, body) =>
      request(p, {
        method: "POST",
        headers: { cookie, origin, "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
    const bearer = (t) => ({ Authorization: "Bearer " + t });
    async function connected(token, fn) {
      const client = new Client({ name: "test", version: "1" });
      try {
        await client.connect(
          new StreamableHTTPClientTransport(new URL(origin + "/mcp"), {
            requestInit: { headers: bearer(token) },
            fetch: (url, init) => request(new URL(url).pathname, init),
          }),
        );
        await fn(client);
      } finally {
        await client.close();
      }
    }
    assert.equal((await request("/mcp")).status, 401);
    const demo = await post("/api/auth/demo", {});
    assert.equal(demo.status, 200);
    cookie = demo.headers.get("Set-Cookie").split(";")[0];
    assert.equal(
      (await post("/api/settings/grants", { name: "demo" })).status,
      403,
    );
    assert.equal(
      (
        await post("/api/auth/login", {
          email: "other@example.com",
          password: "test",
        })
      ).status,
      403,
    );
    const tick = async () =>
      (await mf.getWorker()).scheduled({ cron: "*/5 * * * *" });
    await tick();
    assert.deepEqual(cursors, []);
    const login = await post("/api/auth/login", { email, password: "test" });
    assert.equal(login.status, 200);
    cookie = login.headers.get("Set-Cookie").split(";")[0];
    assert.equal((await post("/api/auth/logout", {})).status, 200);
    await tick();
    await tick();
    assert.deepEqual(cursors, ["0", '{"-1":1}']);
    const again = await post("/api/auth/login", { email, password: "test" });
    cookie = again.headers.get("Set-Cookie").split(";")[0];
    assert.equal(
      (await (await request("/api/bootstrap", { headers: { cookie } })).json())
        .scheduledSync,
      true,
    );
    assert.equal(
      (await post("/api/settings/mcp", { connected: true })).status,
      200,
    );
    const sync = await post("/api/sync", { full: true });
    assert.equal((await sync.json()).billCount, 300);
    const key = (
      await (await post("/api/settings/grants", { name: "reader" })).json()
    ).token;
    await mf.dispose();
    mf = new Miniflare(options);
    await connected(key, async (client) => {
      assert(
        !(await client.listTools()).tools.some(
          (t) => t.name === "qianji_create_bill",
        ),
      );
      const bills = await client.callTool({
        name: "qianji_export_bills",
        arguments: { page: 2, pageSize: 1 },
      });
      assert.equal(bills.structuredContent.data.hasMore, true);
    });
    const forbidden = await request("/mcp", {
      method: "POST",
      headers: { ...bearer(key), "Content-Type": "application/json" },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: { name: "qianji_create_bill", arguments: {} },
      }),
    });
    assert.equal(forbidden.status, 403);
    const redirect_uri = "https://client.example.com/cb";
    const reg = await request("/oauth/register", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        client_name: "client",
        redirect_uris: [redirect_uri],
        token_endpoint_auth_method: "none",
        grant_types: ["authorization_code", "refresh_token"],
      }),
    });
    assert.equal(reg.status, 201);
    const { client_id } = await reg.json(),
      verifier = randomBytes(32).toString("base64url");
    const params = new URLSearchParams({
      client_id,
      redirect_uri,
      response_type: "code",
      scope: "mcp:read mcp:write offline_access",
      resource: origin + "/mcp",
      state: "test",
      code_challenge_method: "S256",
      code_challenge: createHash("sha256").update(verifier).digest("base64url"),
    });
    const page = await request("/authorize?" + params, { headers: { cookie } });
    assert.equal(page.status, 200);
    const handle = (await page.text()).match(/name=handle value="([^"]+)"/)[1];
    const approved = await request("/authorize", {
      method: "POST",
      headers: {
        origin,
        cookie: cookie + "; " + page.headers.get("Set-Cookie").split(";")[0],
      },
      body: new URLSearchParams({
        handle,
        decision: "approve",
        write: "on",
        offline: "on",
      }),
    });
    assert.equal(approved.status, 303);
    const code = new URL(approved.headers.get("Location")).searchParams.get(
      "code",
    );
    const exchange = (body) =>
      request("/oauth/token", {
        method: "POST",
        body: new URLSearchParams({ client_id, ...body }),
      });
    const grant = {
      grant_type: "authorization_code",
      code,
      redirect_uri,
      code_verifier: verifier,
    };
    assert.equal(
      (await exchange({ ...grant, code_verifier: "wrong" })).status,
      400,
    );
    const token = await (await exchange(grant)).json();
    assert.ok(token.access_token);
    await connected(token.access_token, async (client) =>
      assert(
        (await client.listTools()).tools.some(
          (t) => t.name === "qianji_create_bill",
        ),
      ),
    );
    const refresh = {
      grant_type: "refresh_token",
      refresh_token: token.refresh_token,
    };
    const rotated = await (await exchange(refresh)).json();
    assert.ok(rotated.access_token);
    const grants = await (
      await request("/api/settings/grants", { headers: { cookie } })
    ).json();
    await post("/api/settings/grants/revoke", {
      id: grants.find((g) => g.kind === "OAuth").id,
    });
    assert.equal(
      (await request("/mcp", { headers: bearer(rotated.access_token) })).status,
      401,
    );
    assert.equal((await exchange(refresh)).status, 400);
    assert.equal((await exchange(grant)).status, 400);
    await post("/api/settings/mcp", { connected: false });
    await post("/api/settings/mcp", { connected: true });
    assert.equal((await request("/mcp", { headers: bearer(key) })).status, 401);
  } finally {
    await mf.dispose();
    await rm(root, { force: true, recursive: true });
  }
});
