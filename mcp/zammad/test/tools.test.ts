import assert from "node:assert/strict";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { test } from "node:test";
import {
  CommentTicketInputSchema,
  CountTicketsInputSchema,
  GetTicketInputSchema,
  ListTagsInputSchema,
  SearchTicketsInputSchema,
  TagTicketInputSchema,
  type ZammadConfig,
  ZammadClient,
} from "../src/tools.ts";

const ticket = {
  id: 10,
  number: "22010",
  title: "Where is my order?",
  state: "open",
  state_id: 2,
  created_at: "2026-12-03T10:00:00.000Z",
  updated_at: "2026-12-03T11:00:00.000Z",
  article_ids: [51],
};

const article = {
  id: 51,
  ticket_id: 10,
  subject: "Where is my order?",
  body: "The parcel has not arrived.",
  type: "note",
  sender: "Agent",
  internal: true,
  created_at: "2026-12-03T11:00:00.000Z",
};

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

function config(url: string): ZammadConfig {
  return {
    zammadUrl: url,
    zammadToken: "zammad-test-token",
    zammadUiUrl: "https://zammad.example.test",
  };
}

function zammadFake(): Promise<{ url: string; close: () => Promise<void>; posted: Map<string, unknown>; puts: Map<string, unknown> }> {
  const posted = new Map<string, unknown>();
  const puts = new Map<string, unknown>();
  return fakeServer(async (request, response) => {
    if (request.headers.authorization !== "Token token=zammad-test-token") {
      sendJson(response, { error_human: "Unauthorized" }, 401);
      return;
    }
    const requestUrl = new URL(request.url ?? "/", "http://localhost");
    if (request.method === "GET" && requestUrl.pathname === "/api/v1/tickets/search") {
      sendJson(response, [ticket]);
      return;
    }
    if (request.method === "GET" && requestUrl.pathname === "/api/v1/tickets") {
      sendJson(response, [ticket]);
      return;
    }
    if (request.method === "GET" && requestUrl.pathname === "/api/v1/tickets/10") {
      sendJson(response, ticket);
      return;
    }
    if (request.method === "GET" && requestUrl.pathname === "/api/v1/ticket_articles/by_ticket/10") {
      sendJson(response, [article]);
      return;
    }
    if (request.method === "GET" && requestUrl.pathname === "/api/v1/tags") {
      sendJson(response, { tags: ["factory", "order"] });
      return;
    }
    if (request.method === "GET" && requestUrl.pathname === "/api/v1/tag_list") {
      sendJson(response, [{ id: 2, name: "order", count: 3 }, { id: 1, name: "factory", count: 1 }]);
      return;
    }
    if (request.method === "PUT" && requestUrl.pathname === "/api/v1/tickets/10") {
      puts.set("ticket", await readJson(request));
      sendJson(response, { ...ticket, updated_at: "2026-12-03T12:00:00.000Z" });
      return;
    }
    if (request.method === "POST" && requestUrl.pathname === "/api/v1/tags/add") {
      posted.set("tag", await readJson(request));
      sendJson(response, true, 201);
      return;
    }
    sendJson(response, { error: `Unexpected ${request.method} ${requestUrl.pathname}` }, 404);
  }).then((server) => ({ ...server, posted, puts }));
}

test("search_tickets filters state, tag, and date and returns the UI link", async () => {
  const upstream = await zammadFake();
  try {
    const result = await new ZammadClient(config(upstream.url)).searchTickets({
      query: "where is my order",
      state: "open",
      tag: "factory",
      created_after: "2026-12-02T00:00:00.000Z",
      created_before: "2026-12-04T00:00:00.000Z",
      limit: 10,
    });
    assert.equal(result.count, 1);
    assert.equal(result.tickets[0]?.title, "Where is my order?");
    assert.deepEqual(result.tickets[0]?.tags, ["factory", "order"]);
    assert.equal(result.tickets[0]?.url, "https://zammad.example.test/#ticket/zoom/10");
  } finally {
    await upstream.close();
  }
});

test("get_ticket returns articles newest first and tags", async () => {
  const upstream = await zammadFake();
  try {
    const result = await new ZammadClient(config(upstream.url)).getTicket({ ticket_id: 10 });
    assert.equal(result.ticket.number, "22010");
    assert.equal(result.articles[0]?.body, "The parcel has not arrived.");
    assert.deepEqual(result.ticket.tags, ["factory", "order"]);
  } finally {
    await upstream.close();
  }
});

test("count_tickets counts records within the tag and time window", async () => {
  const upstream = await zammadFake();
  try {
    const result = await new ZammadClient(config(upstream.url)).countTickets({
      query: "where is my order",
      tag: "factory",
      created_after: "2026-12-02T00:00:00.000Z",
      created_before: "2026-12-04T00:00:00.000Z",
    });
    assert.equal(result.count, 1);
  } finally {
    await upstream.close();
  }
});

test("list_tags returns tag names and counts", async () => {
  const upstream = await zammadFake();
  try {
    const result = await new ZammadClient(config(upstream.url)).listTags({});
    assert.deepEqual(result.tags.map((tag) => tag.name), ["factory", "order"]);
    assert.equal(result.tags[0]?.count, 1);
  } finally {
    await upstream.close();
  }
});

test("comment_ticket creates an internal note with PUT ticket update", async () => {
  const upstream = await zammadFake();
  try {
    const result = await new ZammadClient(config(upstream.url)).commentTicket({ ticket_id: 10, comment: "I checked the carrier." });
    assert.equal(result.ticket_id, 10);
    assert.equal(result.time, "2026-12-03T12:00:00.000Z");
    assert.deepEqual(upstream.puts.get("ticket"), {
      article: { subject: "Internal note", body: "I checked the carrier.", type: "note", internal: true },
    });
  } finally {
    await upstream.close();
  }
});

test("tag_ticket adds a ticket-scoped tag", async () => {
  const upstream = await zammadFake();
  try {
    const result = await new ZammadClient(config(upstream.url)).tagTicket({ ticket_id: 10, tag: "factory" });
    assert.equal(result.status, "added");
    assert.deepEqual(upstream.posted.get("tag"), { item: "factory", object: "Ticket", o_id: 10 });
  } finally {
    await upstream.close();
  }
});

test("Zammad upstream errors are clear tool errors", async () => {
  const upstream = await fakeServer((request, response) => {
    const requestUrl = new URL(request.url ?? "/", "http://localhost");
    sendJson(response, { error: "failed" }, requestUrl.pathname === "/api/v1/tickets/search" ? 401 : 500);
  });
  try {
    const client = new ZammadClient(config(upstream.url));
    await assert.rejects(client.searchTickets({ query: "order" }), /HTTP 401/);
    await assert.rejects(client.listTags({}), /HTTP 500/);
  } finally {
    await upstream.close();
  }
});

test("all Zammad tool inputs reject invalid values before making requests", () => {
  assert.throws(() => SearchTicketsInputSchema.parse({ limit: 0 }));
  assert.throws(() => GetTicketInputSchema.parse({ ticket_id: 0 }));
  assert.throws(() => CountTicketsInputSchema.parse({ created_after: "yesterday" }));
  assert.throws(() => ListTagsInputSchema.parse({ unexpected: true }));
  assert.throws(() => CommentTicketInputSchema.parse({ ticket_id: 1, comment: " " }));
  assert.throws(() => TagTicketInputSchema.parse({ ticket_id: 1, tag: " " }));
});
