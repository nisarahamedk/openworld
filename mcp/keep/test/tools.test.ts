import assert from "node:assert/strict";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { test } from "node:test";
import {
  CommentIncidentInputSchema,
  CreateRuleInputSchema,
  GetAlertInputSchema,
  GetIncidentInputSchema,
  KeepClient,
  ListAlertsInputSchema,
  ListIncidentsInputSchema,
  ListRulesInputSchema,
  type KeepConfig,
} from "../src/tools.ts";

const incidentId = "8a8d64bb-9dd2-4ad5-8a54-39ab9d4e1175";

const alerts = [
  {
    id: "alert-new",
    name: "Checkout error spike",
    status: "firing",
    severity: "critical",
    lastReceived: "2026-12-03T12:00:00.000Z",
    fingerprint: "checkout-fp",
    source: ["SigNoz"],
    service: "checkout",
  },
  {
    id: "alert-old",
    name: "Cart error spike",
    status: "resolved",
    severity: "warning",
    lastReceived: "2026-12-02T12:00:00.000Z",
    fingerprint: "cart-fp",
    source: ["SigNoz"],
    service: "cart",
  },
];

const incidents = [
  {
    id: incidentId,
    status: "firing",
    severity: "high",
    creation_time: "2026-12-03T11:00:00.000Z",
    last_seen_time: "2026-12-03T12:00:00.000Z",
    user_generated_name: "Checkout degraded",
    ai_generated_name: null,
  },
];

type FakeHandler = (request: IncomingMessage, response: ServerResponse) => Promise<void> | void;

async function fakeServer(handler: FakeHandler): Promise<{ url: string; close: () => Promise<void> }> {
  const server = createServer((request, response) => {
    void handler(request, response);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string" || !("port" in address)) throw new Error("Fake server did not bind a TCP port");
  const port = address.port;
  return {
    url: `http://127.0.0.1:${String(port)}`,
    close: () => new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve())),
  };
}

async function readJson(request: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = [];
  for await (const chunk of request) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  return JSON.parse(Buffer.concat(chunks).toString("utf8"));
}

function sendJson(response: ServerResponse, body: unknown, status = 200): void {
  response.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(body));
}

function config(url: string): KeepConfig {
  return {
    keepUrl: `${url}/v2`,
    keepApiKey: "keep-test-key",
    keepUiUrl: "https://keep.example.test",
    signozUrl: url,
    signozApiKey: "signoz-test-key",
    signozUiUrl: "https://signoz.example.test",
  };
}

function keepFake(): Promise<{ url: string; close: () => Promise<void>; posted: Map<string, unknown> }> {
  const posted = new Map<string, unknown>();
  return fakeServer(async (request, response) => {
    const requestUrl = new URL(request.url ?? "/", "http://localhost");
    if (request.headers["x-api-key"] !== "keep-test-key" && requestUrl.pathname.startsWith("/v2/")) {
      sendJson(response, { detail: "Unauthorized" }, 401);
      return;
    }
    if (request.headers["signoz-api-key"] !== "signoz-test-key" && requestUrl.pathname.startsWith("/api/")) {
      sendJson(response, { error: "Unauthorized" }, 401);
      return;
    }
    if (request.method === "GET" && requestUrl.pathname === "/v2/alerts") {
      sendJson(response, alerts);
      return;
    }
    if (request.method === "GET" && requestUrl.pathname === "/v2/alerts/checkout-fp/history") {
      sendJson(response, alerts);
      return;
    }
    if (request.method === "GET" && requestUrl.pathname === "/v2/incidents") {
      sendJson(response, { items: incidents, limit: 100, offset: 0, count: incidents.length });
      return;
    }
    if (request.method === "GET" && requestUrl.pathname === `/v2/incidents/${incidentId}`) {
      sendJson(response, incidents[0]);
      return;
    }
    if (request.method === "GET" && requestUrl.pathname === `/v2/incidents/${incidentId}/alerts`) {
      sendJson(response, { items: [alerts[0]], limit: 100, offset: 0, count: 1 });
      return;
    }
    if (request.method === "POST" && requestUrl.pathname === `/v2/incidents/${incidentId}/comment`) {
      posted.set("comment", await readJson(request));
      sendJson(response, { id: "comment-1", comment: "Added" });
      return;
    }
    if (request.method === "GET" && requestUrl.pathname === "/api/v3/rules") {
      sendJson(response, { status: "success", data: { rules: [
        { id: "rule-old", alert: "Cart error spike", state: "inactive", createAt: "2026-12-01T00:00:00.000Z" },
        { id: "rule-new", alert: "Shop error spike", state: "firing", createAt: "2026-12-03T00:00:00.000Z" },
      ] } });
      return;
    }
    if (request.method === "POST" && requestUrl.pathname === "/api/v2/rules") {
      posted.set("rule", await readJson(request));
      sendJson(response, { status: "success", data: { id: "rule-created", alert: "Orders error spike", state: "active", createAt: "2026-12-03T13:00:00.000Z" } });
      return;
    }
    sendJson(response, { detail: `Unexpected ${request.method} ${requestUrl.pathname}` }, 404);
  }).then((server) => ({ ...server, posted }));
}

test("list_alerts filters Keep results and sorts newest first", async () => {
  const upstream = await keepFake();
  try {
    const client = new KeepClient(config(upstream.url));
    const result = await client.listAlerts({ status: "firing", source: "signoz", name: "checkout", limit: 10 });
    assert.equal(result.count, 1);
    assert.equal(result.alerts[0]?.title, "Checkout error spike");
    assert.equal(result.alerts[0]?.url, "https://keep.example.test/alerts/feed?fingerprint=checkout-fp");
  } finally {
    await upstream.close();
  }
});

test("get_alert returns the newest occurrence and alert history", async () => {
  const upstream = await keepFake();
  try {
    const result = await new KeepClient(config(upstream.url)).getAlert({ fingerprint: "checkout-fp" });
    assert.equal(result.alert?.time, "2026-12-03T12:00:00.000Z");
    assert.equal(result.history.length, 2);
  } finally {
    await upstream.close();
  }
});

test("list_incidents returns newest incidents with status and links", async () => {
  const upstream = await keepFake();
  try {
    const result = await new KeepClient(config(upstream.url)).listIncidents({ limit: 10 });
    assert.equal(result.incidents[0]?.title, "Checkout degraded");
    assert.equal(result.incidents[0]?.status, "firing");
    assert.equal(result.incidents[0]?.url, "https://keep.example.test");
  } finally {
    await upstream.close();
  }
});

test("get_incident includes linked alerts", async () => {
  const upstream = await keepFake();
  try {
    const result = await new KeepClient(config(upstream.url)).getIncident({ incident_id: incidentId });
    assert.equal(result.incident.title, "Checkout degraded");
    assert.equal(result.alerts[0]?.fingerprint, "checkout-fp");
  } finally {
    await upstream.close();
  }
});

test("list_rules reads actual SigNoz alert rules newest first", async () => {
  const upstream = await keepFake();
  try {
    const result = await new KeepClient(config(upstream.url)).listRules({ limit: 10 });
    assert.equal(result.rules[0]?.name, "Shop error spike");
    assert.equal(result.rules[0]?.status, "firing");
  } finally {
    await upstream.close();
  }
});

test("create_rule creates a SigNoz trace threshold rule that routes to Keep", async () => {
  const upstream = await keepFake();
  try {
    const result = await new KeepClient(config(upstream.url)).createRule({
      name: "Orders error spike",
      condition: { filter: "hasError = true", threshold: 7, op: "above" },
      severity: "critical",
    });
    const body = upstream.posted.get("rule");
    assert.equal(result.id, "rule-created");
    assert.equal(result.url, "https://signoz.example.test");
    assert.equal(typeof body, "object");
    assert.equal(JSON.stringify(body).includes('"channels":["keep"]'), true);
  } finally {
    await upstream.close();
  }
});

test("comment_incident keeps the current Keep status in the comment request", async () => {
  const upstream = await keepFake();
  try {
    const result = await new KeepClient(config(upstream.url)).commentIncident({ incident_id: incidentId, comment: "Investigating" });
    assert.equal(result.status, "firing");
    assert.deepEqual(upstream.posted.get("comment"), { status: "firing", comment: "Investigating" });
  } finally {
    await upstream.close();
  }
});

test("Keep and SigNoz upstream errors are clear tool errors", async () => {
  const upstream = await fakeServer((request, response) => {
    const requestUrl = new URL(request.url ?? "/", "http://localhost");
    sendJson(response, { detail: "failed" }, requestUrl.pathname === "/v2/alerts" ? 401 : 500);
  });
  try {
    const client = new KeepClient(config(upstream.url));
    await assert.rejects(client.listAlerts({}), /HTTP 401/);
    await assert.rejects(client.listRules({}), /HTTP 500/);
  } finally {
    await upstream.close();
  }
});

test("all Keep tool inputs reject invalid values before making requests", () => {
  assert.throws(() => ListAlertsInputSchema.parse({ limit: 0 }));
  assert.throws(() => GetAlertInputSchema.parse({ fingerprint: "" }));
  assert.throws(() => ListIncidentsInputSchema.parse({ limit: 101 }));
  assert.throws(() => GetIncidentInputSchema.parse({ incident_id: "bad-id" }));
  assert.throws(() => ListRulesInputSchema.parse({ name: " " }));
  assert.throws(() => CreateRuleInputSchema.parse({ name: "rule", condition: { filter: "", threshold: 0 }, severity: "critical" }));
  assert.throws(() => CommentIncidentInputSchema.parse({ incident_id: incidentId, comment: " " }));
});
