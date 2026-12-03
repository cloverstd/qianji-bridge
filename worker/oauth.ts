import {
  AuthorizationError,
  OAuthAuthorizationServer,
  OAuthError,
} from "@cloudflare/workers-oauth-provider";
import type { Env } from "./env";
import type { WorkerStore } from "./store";
import type { Session } from "../server/sql-store";
export const read = "mcp:read",
  write = "mcp:write";
export function server(env: Env, credential?: string) {
  return new OAuthAuthorizationServer<Env>({
    issuer: env.APP_ORIGIN,
    resources: [env.APP_ORIGIN + "/mcp"],
    defaultResource: env.APP_ORIGIN + "/mcp",
    authorizeEndpoint: "/authorize",
    tokenEndpoint: "/oauth/token",
    clientRegistrationEndpoint: "/oauth/register",
    scopesSupported: [read, write, "offline_access"],
    clientIdMetadataDocumentEnabled: false,
    accessTokenTTL: 900,
    refreshTokenTTL: 30 * 86400,
    tokenExchangeCallback: async ({ props, userId, scope }) => {
      if (
        !credential ||
        !(await env.LEDGER.getByName("owner").redeem(
          props.id,
          userId,
          credential,
        ))
      )
        throw new OAuthError("invalid_grant", {
          description: "Authorization revoked or credential already used",
        });
      if (!scope.includes("offline_access")) return { refreshTokenTTL: 0 };
    },
  });
}
const escape = (v: string) =>
  v.replace(/[&<>"']/g, (c) => "&#" + c.charCodeAt(0) + ";");
export async function consent(
  req: Request,
  env: Env,
  store: WorkerStore,
  user?: Session,
) {
  if (!user || user.demo || store.mcpAccount()?.uid !== user.uid)
    return new Response(
      '<meta charset=utf-8><a href="/" target="_blank" rel="noopener">登录钱迹并在设置中连接 MCP</a>，再刷新本页。',
      {
        status: 403,
        headers: {
          "content-type": "text/html;charset=utf-8",
          "cache-control": "no-store",
          "x-frame-options": "DENY",
        },
      },
    );
  const api = server(env).getOAuthApi(env);
  try {
    if (req.method === "GET") {
      const auth = await api.parseAuthRequest(req);
      if (
        auth.responseType !== "code" ||
        auth.codeChallengeMethod !== "S256" ||
        !/^[\w-]{43}$/.test(auth.codeChallenge ?? "")
      )
        return new Response("S256 PKCE required", { status: 400 });
      const details = await api.describeConsent(auth),
        tx = await api.beginConsent(auth);
      tx.headers.set("Content-Type", "text/html;charset=utf-8");
      return new Response(
        `<!doctype html><meta charset=utf-8><title>钱迹 MCP 授权</title><h1>授权 ${escape(details.clientName)} 读取账本？</h1><p>客户端自报名称。回调地址 ${escape(details.redirectUri)}</p>${details.redirectIsLoopback ? "<p>授权将交给本机应用。</p>" : ""}<form method=post><input type=hidden name=handle value="${escape(tx.handle)}">${auth.scope.includes(write) ? "<label><input type=checkbox name=write>允许同步和账单写入</label>" : ""}${auth.scope.includes("offline_access") ? "<label><input type=checkbox name=offline>允许离线访问</label>" : ""}<button name=decision value=approve>授权</button><button name=decision value=deny>拒绝</button></form>`,
        { headers: tx.headers },
      );
    }
    if (req.method !== "POST" || req.headers.get("Origin") !== env.APP_ORIGIN)
      return new Response(null, { status: 403 });
    const form = await req.formData(),
      handle = String(form.get("handle"));
    if (form.get("decision") !== "approve")
      return new Response(null, {
        status: 303,
        headers: (await api.denyConsent(req, handle)).headers,
      });
    const approved = await api.approveConsent(req, handle),
      requested = approved.request.scope;
    const scope = [read];
    if (requested.includes(write) && form.has("write")) scope.push(write);
    if (requested.includes("offline_access") && form.has("offline"))
      scope.push("offline_access");
    const client = await api.lookupClient(approved.request.clientId),
      id = crypto.randomUUID();
    if (store.mcpAccount()?.uid !== user.uid)
      return new Response(null, { status: 403 });
    store.storage.sql.exec(
      "INSERT INTO grants VALUES(?,NULL,?,?,?,?,?)",
      id,
      user.uid,
      client?.clientName || approved.request.clientId,
      "OAuth",
      Number(scope.includes(write)),
      Date.now(),
    );
    try {
      const { redirectTo } = await api.completeAuthorization({
        request: approved.request,
        userId: user.uid,
        scope,
        metadata: { id },
        props: { id },
        revokeExistingGrants: false,
      });
      approved.headers.set("Location", redirectTo);
      return new Response(null, { status: 303, headers: approved.headers });
    } catch (error) {
      store.storage.sql.exec("DELETE FROM grants WHERE id=?", id);
      throw error;
    }
  } catch (error) {
    if (error instanceof AuthorizationError)
      return new Response("无效或过期的授权请求", { status: 400 });
    throw error;
  }
}
