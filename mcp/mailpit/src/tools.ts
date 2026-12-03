import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";

const AddressSchema = z.union([
  z.string(),
  z.object({ Name: z.string().nullable().optional(), Address: z.string().nullable().optional() }).passthrough(),
]);

const AttachmentSchema = z.object({ FileName: z.string().optional() }).passthrough();

const MessageSummarySchema = z.object({
  ID: z.string().min(1),
  From: AddressSchema.nullable().optional(),
  To: z.array(AddressSchema).optional(),
  Subject: z.string().nullable().optional(),
  Created: z.string().nullable().optional(),
  Attachments: z.number().int().nonnegative().optional(),
  Read: z.boolean().optional(),
}).passthrough();

const MessageListSchema = z.object({
  messages: z.array(MessageSummarySchema),
  total: z.number().int().nonnegative().optional(),
  messages_count: z.number().int().nonnegative().optional(),
}).passthrough();

const MessageSchema = z.object({
  ID: z.string().optional(),
  From: AddressSchema.nullable().optional(),
  To: z.array(AddressSchema).optional(),
  Subject: z.string().nullable().optional(),
  Date: z.string().nullable().optional(),
  Created: z.string().nullable().optional(),
  Text: z.string().nullable().optional(),
  HTML: z.string().nullable().optional(),
  Attachments: z.array(AttachmentSchema).optional(),
}).passthrough();

export const ListMessagesInputSchema = z.object({
  query: z.string().trim().min(1).max(500).optional(),
  to: z.string().trim().email().optional(),
  limit: z.number().int().min(1).max(100).default(20),
}).strict();

export const ReadMessageInputSchema = z.object({
  id: z.string().trim().min(1).max(256),
}).strict();

export type MailpitConfig = {
  mailpitUrl: string;
  mailpitUiUrl: string;
  username?: string;
  password?: string;
};

type Address = z.output<typeof AddressSchema>;
type MessageSummary = z.output<typeof MessageSummarySchema>;
type Fetcher = typeof fetch;

const MAX_HTML_EXTRACT = 500;

function parseResponseBody(text: string): unknown {
  if (text.length === 0) return null;
  try {
    return z.unknown().parse(JSON.parse(text));
  } catch {
    return z.string().parse(text);
  }
}

function cleanBase(value: string): string {
  return value.replace(/\/+$/, "");
}

function formatAddress(value: Address | null | undefined): string | null {
  if (value === undefined || value === null) return null;
  if (typeof value === "string") return value;
  const address = value.Address ?? "";
  const name = value.Name?.trim();
  if (!address) return name || null;
  return name ? `${name} <${address}>` : address;
}

function messageLink(uiUrl: string, id: string): string {
  return new URL(`view/${encodeURIComponent(id)}`, `${cleanBase(uiUrl)}/`).toString();
}

function summarizeMessage(message: MessageSummary, uiUrl: string) {
  return {
    id: message.ID,
    from: formatAddress(message.From),
    to: (message.To ?? []).map((address) => formatAddress(address)).filter((address): address is string => address !== null),
    subject: message.Subject ?? "",
    date: message.Created ?? null,
    attachment_count: message.Attachments ?? 0,
    url: messageLink(uiUrl, message.ID),
  };
}

function decodeEntity(entity: string): string {
  const named: Record<string, string> = {
    amp: "&",
    apos: "'",
    gt: ">",
    lt: "<",
    nbsp: " ",
    quot: '"',
  };
  const numericHex = /^&#x([0-9a-f]+);$/i.exec(entity);
  const numericDecimal = /^&#([0-9]+);$/.exec(entity);
  try {
    if (numericHex?.[1]) return String.fromCodePoint(Number.parseInt(numericHex[1], 16));
    if (numericDecimal?.[1]) return String.fromCodePoint(Number.parseInt(numericDecimal[1], 10));
  } catch {
    return entity;
  }
  return named[entity.slice(1, -1).toLocaleLowerCase()] ?? entity;
}

function htmlTextExtract(html: string): string {
  const text = html
    .replace(/<!--[\s\S]*?-->/g, " ")
    .replace(/<(script|style|head)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, " ")
    .replace(/<br\s*\/?>/gi, " ")
    .replace(/<\/(p|div|li|tr|h[1-6]|section|article)\s*>/gi, " ")
    .replace(/<[^>]*>/g, " ")
    .replace(/&(?:#x[0-9a-f]+|#\d+|[a-z]+);/gi, decodeEntity)
    .replace(/\s+/g, " ")
    .trim();
  return text.length > MAX_HTML_EXTRACT ? `${text.slice(0, MAX_HTML_EXTRACT)}…` : text;
}

export class MailpitClient {
  private readonly apiUrl: string;
  private readonly uiUrl: string;
  private readonly request: Fetcher;

  constructor(config: MailpitConfig, request: Fetcher = fetch) {
    this.apiUrl = cleanBase(config.mailpitUrl);
    this.uiUrl = cleanBase(config.mailpitUiUrl);
    this.request = request;
    if ((config.username === undefined) !== (config.password === undefined)) {
      throw new Error("Mailpit username and password must be set together");
    }
    this.authorization = config.username === undefined || config.password === undefined
      ? undefined
      : `Basic ${Buffer.from(`${config.username}:${config.password}`).toString("base64")}`;
  }

  private readonly authorization: string | undefined;

  private async get<T>(path: string, schema: z.ZodType<T>, params?: URLSearchParams): Promise<T> {
    const url = new URL(`${this.apiUrl}${path}`);
    if (params) params.forEach((value, name) => url.searchParams.set(name, value));
    const response = await this.request(url, {
      method: "GET",
      headers: {
        accept: "application/json",
        ...(this.authorization === undefined ? {} : { authorization: this.authorization }),
      },
    });
    const payload = parseResponseBody(await response.text());
    if (!response.ok) throw new Error(`Mailpit API GET ${path} returned HTTP ${response.status}`);
    return schema.parse(payload);
  }

  async listMessages(rawInput: unknown) {
    const input = ListMessagesInputSchema.parse(rawInput);
    const search = [input.query, input.to === undefined ? undefined : `to:${input.to}`]
      .filter((value): value is string => value !== undefined)
      .join(" ");
    const params = new URLSearchParams({ start: "0", limit: String(input.limit) });
    if (search) params.set("query", search);
    const path = search ? "/api/v1/search" : "/api/v1/messages";
    const response = await this.get(path, MessageListSchema, params);
    return {
      messages: response.messages.map((message) => summarizeMessage(message, this.uiUrl)),
      count: response.messages.length,
      total: response.total ?? response.messages_count ?? response.messages.length,
      query: search || null,
    };
  }

  /** Mailpit marks a message read when its detail is fetched; this tool is read-only, so an unread message stays unread. */
  private async setUnread(id: string): Promise<void> {
    const response = await this.request(new URL(`${this.apiUrl}/api/v1/messages`), {
      method: "PUT",
      headers: {
        "content-type": "application/json",
        ...(this.authorization === undefined ? {} : { authorization: this.authorization }),
      },
      body: JSON.stringify({ IDs: [id], Read: false }),
    });
    if (!response.ok) throw new Error(`Mailpit API PUT /api/v1/messages returned HTTP ${response.status}`);
  }

  async readMessage(rawInput: unknown) {
    const input = ReadMessageInputSchema.parse(rawInput);
    const recent = await this.get("/api/v1/messages", MessageListSchema, new URLSearchParams({ start: "0", limit: "1000" }));
    const wasUnread = recent.messages.some((m) => m.ID === input.id && m.Read === false);
    const message = await this.get(`/api/v1/message/${encodeURIComponent(input.id)}`, MessageSchema);
    if (wasUnread) await this.setUnread(input.id);
    return {
      id: message.ID ?? input.id,
      from: formatAddress(message.From),
      to: (message.To ?? []).map((address) => formatAddress(address)).filter((address): address is string => address !== null),
      subject: message.Subject ?? "",
      date: message.Date ?? message.Created ?? null,
      text: message.Text ?? "",
      html_text_extract: htmlTextExtract(message.HTML ?? ""),
      attachment_names: (message.Attachments ?? []).flatMap((attachment) => attachment.FileName ? [attachment.FileName] : []),
      url: messageLink(this.uiUrl, message.ID ?? input.id),
    };
  }
}

function result(value: unknown): CallToolResult {
  return { content: [{ type: "text", text: JSON.stringify(value) }] };
}

function failure(error: unknown): CallToolResult {
  const message = error instanceof Error ? error.message : "Unknown tool error";
  return { content: [{ type: "text", text: JSON.stringify({ error: message }) }], isError: true };
}

async function invoke(handler: () => Promise<unknown>): Promise<CallToolResult> {
  try {
    return result(await handler());
  } catch (error) {
    return failure(error);
  }
}

export function registerMailpitTools(server: McpServer, client: MailpitClient): void {
  const readOnly = { readOnlyHint: true };
  server.registerTool("list_messages", {
    description: "List newest Mailpit messages, optionally using Mailpit search syntax or filtering by recipient.",
    inputSchema: ListMessagesInputSchema.shape,
    annotations: readOnly,
  }, async (input) => invoke(() => client.listMessages(ListMessagesInputSchema.parse(input))));
  server.registerTool("read_message", {
    description: "Read a Mailpit message's addresses, subject, date, bodies, attachment names, and UI link.",
    inputSchema: ReadMessageInputSchema.shape,
    annotations: readOnly,
  }, async (input) => invoke(() => client.readMessage(ReadMessageInputSchema.parse(input))));
}
