import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { createServer } from "node:http";
import { z } from "zod";
import { KeepClient, registerKeepTools, type KeepConfig } from "./tools.ts";

const EnvironmentSchema = z.object({
  KEEP_URL: z.string().url(),
  KEEP_API_KEY: z.string().min(1),
  KEEP_UI_URL: z.string().url(),
  SIGNOZ_URL: z.string().url(),
  SIGNOZ_API_KEY: z.string().min(1),
  SIGNOZ_UI_URL: z.string().url(),
  PORT: z.coerce.number().int().min(1).max(65535).default(8000),
});

const env = EnvironmentSchema.parse(process.env);
const config: KeepConfig = {
  keepUrl: env.KEEP_URL,
  keepApiKey: env.KEEP_API_KEY,
  keepUiUrl: env.KEEP_UI_URL.replace(/\/+$/, ""),
  signozUrl: env.SIGNOZ_URL,
  signozApiKey: env.SIGNOZ_API_KEY,
  signozUiUrl: env.SIGNOZ_UI_URL.replace(/\/+$/, ""),
};
const client = new KeepClient(config);

function mcpServer(): McpServer {
  const server = new McpServer({ name: "openworld-keep", version: "0.1.0" });
  registerKeepTools(server, client);
  return server;
}

const httpServer = createServer(async (request, response) => {
  const requestUrl = new URL(request.url ?? "/", "http://localhost");
  if (request.method === "GET" && requestUrl.pathname === "/healthz") {
    response.writeHead(200, { "content-type": "application/json" }).end('{"status":"ok"}');
    return;
  }
  if (requestUrl.pathname !== "/mcp") {
    response.writeHead(404).end();
    return;
  }
  if (request.method !== "POST") {
    response.writeHead(405, { allow: "POST" }).end();
    return;
  }

  const server = mcpServer();
  const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
  try {
    await server.connect(transport);
    await transport.handleRequest(request, response);
  } catch (error) {
    const message = error instanceof Error ? error.message : "Unknown MCP request error";
    console.error(`MCP request failed: ${message}`);
    if (!response.headersSent) response.writeHead(500, { "content-type": "application/json" });
    if (!response.writableEnded) response.end('{"error":"MCP request failed"}');
  } finally {
    await transport.close();
    await server.close();
  }
});

httpServer.listen(env.PORT, "0.0.0.0", () => console.error(`Keep MCP listening on :${String(env.PORT)}`));
for (const signal of ["SIGTERM", "SIGINT"]) {
  process.on(signal, () => httpServer.close());
}
