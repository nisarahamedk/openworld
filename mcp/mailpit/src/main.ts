import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { createServer } from "node:http";
import { z } from "zod";
import { MailpitClient, registerMailpitTools, type MailpitConfig } from "./tools.ts";

const EnvironmentSchema = z.object({
  MAILPIT_URL: z.string().url(),
  MAILPIT_UI_URL: z.string().url(),
  MAILPIT_USERNAME: z.string().min(1).optional(),
  MAILPIT_PASSWORD: z.string().min(1).optional(),
  PORT: z.coerce.number().int().min(1).max(65535).default(8000),
}).superRefine((env, context) => {
  if ((env.MAILPIT_USERNAME === undefined) !== (env.MAILPIT_PASSWORD === undefined)) {
    context.addIssue({ code: "custom", message: "MAILPIT_USERNAME and MAILPIT_PASSWORD must be set together" });
  }
});

const env = EnvironmentSchema.parse(process.env);
const config: MailpitConfig = {
  mailpitUrl: env.MAILPIT_URL,
  mailpitUiUrl: env.MAILPIT_UI_URL,
  ...(env.MAILPIT_USERNAME === undefined ? {} : { username: env.MAILPIT_USERNAME }),
  ...(env.MAILPIT_PASSWORD === undefined ? {} : { password: env.MAILPIT_PASSWORD }),
};
const client = new MailpitClient(config);

function mcpServer(): McpServer {
  const server = new McpServer({ name: "openworld-mailpit", version: "0.1.0" });
  registerMailpitTools(server, client);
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

httpServer.listen(env.PORT, "0.0.0.0", () => console.error(`Mailpit MCP listening on :${String(env.PORT)}`));
for (const signal of ["SIGTERM", "SIGINT"]) {
  process.on(signal, () => httpServer.close());
}
