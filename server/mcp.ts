import Fastify from "fastify";
import rateLimit from "@fastify/rate-limit";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { Store, type Session } from "./store.js";
import type { AccountService } from "./account-service.js";
import { createMcpServer } from "./mcp-tools.js";
export { createMcpServer };
export async function createMcpApp(store: Store, service: AccountService) {
  const app = Fastify({
    logger: false,
    bodyLimit: 32 * 1024,
    requestTimeout: 120000,
  });
  await app.register(rateLimit, { max: 180, timeWindow: "1 minute" });
  app.addHook("onRequest", async (req, reply) => {
    reply
      .header("Cache-Control", "no-store")
      .header("X-Content-Type-Options", "nosniff");
    const hostname = req.headers.host?.replace(/:\d+$/, "");
    if (!["localhost", "127.0.0.1", "[::1]"].includes(hostname ?? ""))
      return reply.code(403).send({ error: "Invalid host" });
    if (
      req.headers.origin &&
      !["https://chatgpt.com", "https://chat.openai.com"].includes(
        req.headers.origin,
      )
    )
      return reply.code(403).send({ error: "Invalid origin" });
  });
  app.get("/health", async () => ({
    ok: true,
    transport: "streamable-http",
    authentication: "none",
  }));
  app.post("/mcp", async (req, reply) => {
    const server = createMcpServer(store, service);
    const transport = new StreamableHTTPServerTransport({
      sessionIdGenerator: undefined,
      enableJsonResponse: true,
    });
    await server.connect(transport);
    reply.hijack();
    reply.raw.setHeader("Cache-Control", "no-store");
    reply.raw.once("close", () => {
      void server.close();
    });
    try {
      await transport.handleRequest(req.raw, reply.raw, req.body);
    } catch {
      if (!reply.raw.headersSent)
        reply.raw.writeHead(500, { "Content-Type": "application/json" });
      if (!reply.raw.writableEnded)
        reply.raw.end(
          JSON.stringify({
            jsonrpc: "2.0",
            id: null,
            error: { code: -32603, message: "Internal error" },
          }),
        );
    }
  });
  app.route({
    method: ["GET", "DELETE"],
    url: "/mcp",
    handler: async (_, reply) =>
      reply
        .header("Allow", "POST")
        .code(405)
        .send({
          jsonrpc: "2.0",
          id: null,
          error: { code: -32000, message: "Stateless endpoint: use POST" },
        }),
  });
  return app;
}
