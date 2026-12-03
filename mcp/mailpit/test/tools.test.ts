import assert from "node:assert/strict";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { test } from "node:test";
import {
  ListMessagesInputSchema,
  MailpitClient,
  ReadMessageInputSchema,
  type MailpitConfig,
} from "../src/tools.ts";

const messageId = "2FBBJL7M7OKnpVWZgh2ped";

const summaryMessages = [
  {
    ID: messageId,
    From: { Name: "Mail Robot", Address: "robot@example.test" },
    To: [{ Name: "Alice", Address: "alice@example.test" }],
    Subject: "Order received",
    Created: "2026-12-03T12:00:00.000Z",
    Attachments: 1,
    Read: false,
  },
  {
    ID: "older-message",
    From: { Name: "Shop", Address: "shop@example.test" },
    To: [{ Name: "Alice", Address: "alice@example.test" }],
    Subject: "Earlier update",
    Created: "2026-12-03T11:00:00.000Z",
    Attachments: 0,
    Read: true,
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
  return {
    url: `http://127.0.0.1:${String(address.port)}`,
    close: () => new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve())),
  };
}

function sendJson(response: ServerResponse, body: unknown, status = 200): void {
  response.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(body));
}

function config(url: string): MailpitConfig {
  return {
    mailpitUrl: url,
    mailpitUiUrl: "https://mailpit.example.test/",
    username: "mailpit-user",
    password: "mailpit-test-password",
  };
}

function mailpitFake(): Promise<{ url: string; close: () => Promise<void>; requests: URL[] }> {
  const requests: URL[] = [];
  return fakeServer((request, response) => {
    const requestUrl = new URL(request.url ?? "/", "http://localhost");
    if (request.headers.authorization !== "Basic bWFpbHBpdC11c2VyOm1haWxwaXQtdGVzdC1wYXNzd29yZA==") {
      sendJson(response, { error: "Unauthorized" }, 401);
      return;
    }
    requests.push(requestUrl);
    if (request.method === "GET" && ["/api/v1/messages", "/api/v1/search"].includes(requestUrl.pathname)) {
      sendJson(response, {
        total: 2,
        unread: 2,
        messages_count: 2,
        messages_unread: 2,
        start: 0,
        tags: [],
        messages: summaryMessages,
      });
      return;
    }
    if (request.method === "PUT" && requestUrl.pathname === "/api/v1/messages") {
      sendJson(response, "ok");
      return;
    }
    if (request.method === "GET" && requestUrl.pathname === `/api/v1/message/${messageId}`) {
      sendJson(response, {
        ID: messageId,
        From: { Name: "Mail Robot", Address: "robot@example.test" },
        To: [{ Name: "Alice", Address: "alice@example.test" }, { Address: "orders@example.test" }],
        Subject: "Order received",
        Date: "2026-12-03T12:00:00.000Z",
        Text: "Your order has shipped.",
        HTML: "<html><head><title>Order</title></head><body><p>Hello, Alice &amp; Bob.</p><script>ignored()</script></body></html>",
        Attachments: [{ FileName: "receipt.pdf", ContentType: "application/pdf" }],
        Inline: [{ FileName: "logo.png", ContentType: "image/png" }],
      });
      return;
    }
    sendJson(response, { error: `Unexpected ${request.method} ${requestUrl.pathname}` }, 404);
  }).then((server) => ({ ...server, requests }));
}

test("list_messages uses the list route and returns newest messages with Mailpit UI links", async () => {
  const upstream = await mailpitFake();
  try {
    const result = await new MailpitClient(config(upstream.url)).listMessages({ limit: 10 });
    assert.equal(upstream.requests[0]?.pathname, "/api/v1/messages");
    assert.equal(upstream.requests[0]?.searchParams.get("start"), "0");
    assert.equal(upstream.requests[0]?.searchParams.get("limit"), "10");
    assert.equal(result.count, 2);
    assert.equal(result.messages[0]?.subject, "Order received");
    assert.equal(result.messages[0]?.url, `https://mailpit.example.test/view/${messageId}`);
    assert.equal(result.messages[1]?.id, "older-message");
  } finally {
    await upstream.close();
  }
});

test("list_messages uses Mailpit search syntax for query and recipient", async () => {
  const upstream = await mailpitFake();
  try {
    await new MailpitClient(config(upstream.url)).listMessages({ query: "subject:order", to: "alice@example.test", limit: 5 });
    assert.equal(upstream.requests[0]?.pathname, "/api/v1/search");
    assert.equal(upstream.requests[0]?.searchParams.get("query"), "subject:order to:alice@example.test");
    assert.equal(upstream.requests[0]?.searchParams.get("limit"), "5");
  } finally {
    await upstream.close();
  }
});

test("read_message returns the documented fields and a short HTML text extract", async () => {
  const upstream = await mailpitFake();
  try {
    const result = await new MailpitClient(config(upstream.url)).readMessage({ id: messageId });
    assert.equal(upstream.requests[1]?.pathname, `/api/v1/message/${messageId}`);
    assert.equal(upstream.requests[2]?.pathname, "/api/v1/messages", "an unread message is set back to unread");
    assert.equal(result.from, "Mail Robot <robot@example.test>");
    assert.deepEqual(result.to, ["Alice <alice@example.test>", "orders@example.test"]);
    assert.equal(result.subject, "Order received");
    assert.equal(result.date, "2026-12-03T12:00:00.000Z");
    assert.equal(result.text, "Your order has shipped.");
    assert.equal(result.html_text_extract, "Hello, Alice & Bob.");
    assert.deepEqual(result.attachment_names, ["receipt.pdf"]);
    assert.equal(result.url, `https://mailpit.example.test/view/${messageId}`);
  } finally {
    await upstream.close();
  }
});

test("Mailpit upstream errors are clear tool errors", async () => {
  const upstream = await fakeServer((_request, response) => sendJson(response, { error: "failed" }, 401));
  try {
    await assert.rejects(new MailpitClient(config(upstream.url)).listMessages({}), /HTTP 401/);
  } finally {
    await upstream.close();
  }
});

test("Basic Authentication is optional and username/password must be paired", async () => {
  let authorization: string | undefined;
  const upstream = await fakeServer((request, response) => {
    authorization = request.headers.authorization;
    sendJson(response, { total: 0, messages_count: 0, messages: [] });
  });
  try {
    const unauthenticatedConfig: MailpitConfig = {
      mailpitUrl: upstream.url,
      mailpitUiUrl: "https://mailpit.example.test",
    };
    await new MailpitClient(unauthenticatedConfig).listMessages({});
    assert.equal(authorization, undefined);
    assert.throws(() => new MailpitClient({ ...unauthenticatedConfig, username: "mailpit-user" }), /must be set together/);
  } finally {
    await upstream.close();
  }
});

test("Mailpit tool inputs reject invalid values", () => {
  assert.throws(() => ListMessagesInputSchema.parse({ limit: 0 }));
  assert.throws(() => ListMessagesInputSchema.parse({ to: "not-an-address" }));
  assert.throws(() => ReadMessageInputSchema.parse({ id: " " }));
  assert.throws(() => ReadMessageInputSchema.parse({ id: "message", unexpected: true }));
});
