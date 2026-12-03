import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";

const TicketSchema = z.object({
  id: z.number().int().positive(),
  number: z.union([z.string(), z.number()]).transform(String),
  title: z.string(),
  state: z.union([z.string(), z.number()]).nullable().optional(),
  state_id: z.number().int().optional(),
  created_at: z.string(),
  updated_at: z.string().nullable().optional(),
  article_ids: z.array(z.number().int()).optional(),
}).passthrough();

const TicketListSchema = z.array(TicketSchema);

const ArticleSchema = z.object({
  id: z.number().int().positive(),
  ticket_id: z.number().int().positive(),
  body: z.string(),
  subject: z.string().nullable().optional(),
  type: z.string().optional(),
  sender: z.string().optional(),
  internal: z.boolean(),
  created_at: z.string(),
  updated_at: z.string().nullable().optional(),
}).passthrough();

const ArticleListSchema = z.array(ArticleSchema);
const TicketTagsSchema = z.object({ tags: z.array(z.string()) }).passthrough();
const TagSchema = z.object({ id: z.number().int(), name: z.string(), count: z.number().int().optional() }).passthrough();
const TagListSchema = z.array(TagSchema);
const TrueResponseSchema = z.literal(true);
const ObjectResponseSchema = z.record(z.string(), z.unknown());

export const SearchTicketsInputSchema = z.object({
  query: z.string().trim().max(500).optional(),
  state: z.string().trim().min(1).optional(),
  tag: z.string().trim().min(1).max(128).optional(),
  created_after: z.string().datetime({ offset: true }).optional(),
  created_before: z.string().datetime({ offset: true }).optional(),
  limit: z.number().int().min(1).max(100).default(20),
}).strict();

export const GetTicketInputSchema = z.object({
  ticket_id: z.number().int().positive(),
}).strict();

export const CountTicketsInputSchema = z.object({
  query: z.string().trim().max(500).optional(),
  tag: z.string().trim().min(1).max(128).optional(),
  created_after: z.string().datetime({ offset: true }).optional(),
  created_before: z.string().datetime({ offset: true }).optional(),
}).strict();

export const ListTagsInputSchema = z.object({}).strict();

export const CommentTicketInputSchema = z.object({
  ticket_id: z.number().int().positive(),
  comment: z.string().trim().min(1).max(12000),
}).strict();

export const TagTicketInputSchema = z.object({
  ticket_id: z.number().int().positive(),
  tag: z.string().trim().min(1).max(128),
}).strict();

export type ZammadConfig = {
  zammadUrl: string;
  zammadToken: string;
  zammadUiUrl: string;
};

type Ticket = z.output<typeof TicketSchema>;
type Article = z.output<typeof ArticleSchema>;
type Fetcher = typeof fetch;
type TicketWithTags = { ticket: Ticket; tags: string[] };

const PAGE_SIZE = 100;
const MAX_SCAN_PAGES = 100;
const MAX_ARTICLE_BODY = 6000;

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

function newestFirst<T>(values: T[], time: (value: T) => string | null | undefined): T[] {
  return values.sort((left, right) => Date.parse(time(right) ?? "") - Date.parse(time(left) ?? ""));
}

function ticketUrl(uiUrl: string, ticketId: number): string {
  return `${uiUrl}/#ticket/zoom/${String(ticketId)}`;
}

function summarizeTicket(ticket: Ticket, uiUrl: string, tags: string[] = []) {
  return {
    id: ticket.id,
    number: ticket.number,
    title: ticket.title,
    status: typeof ticket.state === "string" ? ticket.state : null,
    created_at: ticket.created_at,
    updated_at: ticket.updated_at ?? null,
    tags,
    url: ticketUrl(uiUrl, ticket.id),
  };
}

function summarizeArticle(article: Article) {
  const body = article.body.slice(0, MAX_ARTICLE_BODY);
  return {
    id: article.id,
    title: article.subject ?? article.type ?? "Article",
    body,
    truncated: body.length < article.body.length,
    internal: article.internal,
    type: article.type ?? null,
    sender: article.sender ?? null,
    time: article.created_at,
  };
}

function matchesDate(ticket: Ticket, after: string | undefined, before: string | undefined): boolean {
  const created = Date.parse(ticket.created_at);
  if (!Number.isFinite(created)) return false;
  if (after !== undefined && created <= Date.parse(after)) return false;
  if (before !== undefined && created >= Date.parse(before)) return false;
  return true;
}

export class ZammadClient {
  private readonly baseUrl: string;
  private readonly uiUrl: string;
  private readonly config: ZammadConfig;
  private readonly request: Fetcher;
  private readonly now: () => Date;

  constructor(
    config: ZammadConfig,
    request: Fetcher = fetch,
    now: () => Date = () => new Date(),
  ) {
    this.config = config;
    this.request = request;
    this.now = now;
    this.baseUrl = cleanBase(config.zammadUrl);
    this.uiUrl = cleanBase(config.zammadUiUrl);
  }

  private async requestJson<T>(url: string, method: "GET" | "POST" | "PUT", schema: z.ZodType<T>, body?: unknown): Promise<T> {
    const response = await this.request(url, {
      method,
      headers: {
        Authorization: `Token token=${this.config.zammadToken}`,
        accept: "application/json",
        ...(body === undefined ? {} : { "content-type": "application/json" }),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    const payload = parseResponseBody(await response.text());
    if (!response.ok) throw new Error(`Zammad API returned HTTP ${response.status}`);
    return schema.parse(payload);
  }

  private async ticketTags(ticketId: number): Promise<string[]> {
    const params = new URLSearchParams({ object: "Ticket", o_id: String(ticketId) });
    const response = await this.requestJson(
      `${this.baseUrl}/api/v1/tags?${params.toString()}`,
      "GET",
      TicketTagsSchema,
    );
    return response.tags;
  }

  private async ticketPage(query: string | undefined, page: number): Promise<Ticket[]> {
    const endpoint = query ? "/api/v1/tickets/search" : "/api/v1/tickets";
    const params = new URLSearchParams({
      page: String(page),
      per_page: String(PAGE_SIZE),
      expand: "true",
      sort_by: "created_at",
      order_by: "desc",
    });
    if (query) params.set("query", query);
    return this.requestJson(`${this.baseUrl}${endpoint}?${params.toString()}`, "GET", TicketListSchema);
  }

  private async findTickets(
    input: { query?: string; state?: string; tag?: string; created_after?: string; created_before?: string },
    resultLimit: number | null,
  ): Promise<TicketWithTags[]> {
    const matches: TicketWithTags[] = [];
    let reachedEnd = false;
    for (let page = 1; page <= MAX_SCAN_PAGES; page += 1) {
      const tickets = await this.ticketPage(input.query, page);
      if (tickets.length === 0) {
        reachedEnd = true;
        break;
      }
      const newest = newestFirst(tickets, (ticket) => ticket.created_at);
      for (const ticket of newest) {
        const stateMatches = input.state === undefined || (typeof ticket.state === "string" && ticket.state.toLocaleLowerCase() === input.state.toLocaleLowerCase());
        const timeMatches = matchesDate(ticket, input.created_after, input.created_before);
        if (!stateMatches || !timeMatches) continue;
        const tags = input.tag === undefined ? [] : await this.ticketTags(ticket.id);
        if (input.tag !== undefined && !tags.some((tag) => tag.toLocaleLowerCase() === input.tag?.toLocaleLowerCase())) continue;
        matches.push({ ticket, tags });
        if (resultLimit !== null && matches.length >= resultLimit) return newestFirst(matches, (match) => match.ticket.created_at);
      }
      if (tickets.length < PAGE_SIZE) {
        reachedEnd = true;
        break;
      }
    }
    if (!reachedEnd && resultLimit === null) {
      throw new Error(`Zammad search exceeded the ${String(MAX_SCAN_PAGES * PAGE_SIZE)} ticket scan cap; narrow the query or time window`);
    }
    return newestFirst(matches, (match) => match.ticket.created_at);
  }

  async searchTickets(rawInput: unknown) {
    const input = SearchTicketsInputSchema.parse(rawInput);
    const matches = await this.findTickets(input, input.limit);
    return {
      tickets: matches.map(({ ticket, tags }) => summarizeTicket(ticket, this.uiUrl, tags)),
      count: matches.length,
    };
  }

  async getTicket(rawInput: unknown) {
    const input = GetTicketInputSchema.parse(rawInput);
    const ticket = await this.requestJson(
      `${this.baseUrl}/api/v1/tickets/${String(input.ticket_id)}?expand=true`,
      "GET",
      TicketSchema,
    );
    const articles = await this.requestJson(
      `${this.baseUrl}/api/v1/ticket_articles/by_ticket/${String(input.ticket_id)}`,
      "GET",
      ArticleListSchema,
    );
    const tags = await this.ticketTags(input.ticket_id);
    return {
      ticket: summarizeTicket(ticket, this.uiUrl, tags),
      articles: newestFirst(articles, (article) => article.created_at).map(summarizeArticle),
    };
  }

  async countTickets(rawInput: unknown) {
    const input = CountTicketsInputSchema.parse(rawInput);
    const matches = await this.findTickets(input, null);
    return {
      count: matches.length,
      query: input.query ?? null,
      tag: input.tag ?? null,
      created_after: input.created_after ?? null,
      created_before: input.created_before ?? null,
    };
  }

  async listTags(rawInput: unknown) {
    ListTagsInputSchema.parse(rawInput);
    const tags = await this.requestJson(`${this.baseUrl}/api/v1/tag_list`, "GET", TagListSchema);
    return {
      tags: tags.sort((left, right) => left.name.localeCompare(right.name)).map((tag) => ({
        id: tag.id,
        name: tag.name,
        count: tag.count ?? null,
        url: `${this.uiUrl}/#manage/tags`,
      })),
      count: tags.length,
    };
  }

  async commentTicket(rawInput: unknown) {
    const input = CommentTicketInputSchema.parse(rawInput);
    const ticket = await this.requestJson(
      `${this.baseUrl}/api/v1/tickets/${String(input.ticket_id)}`,
      "PUT",
      TicketSchema,
      { article: { subject: "Internal note", body: input.comment, type: "note", internal: true } },
    );
    return {
      ticket_id: ticket.id,
      title: ticket.title,
      status: typeof ticket.state === "string" ? ticket.state : null,
      time: ticket.updated_at ?? this.now().toISOString(),
      url: ticketUrl(this.uiUrl, ticket.id),
    };
  }

  async tagTicket(rawInput: unknown) {
    const input = TagTicketInputSchema.parse(rawInput);
    await this.requestJson(
      `${this.baseUrl}/api/v1/tags/add`,
      "POST",
      TrueResponseSchema,
      { item: input.tag, object: "Ticket", o_id: input.ticket_id },
    );
    return {
      ticket_id: input.ticket_id,
      tag: input.tag,
      status: "added",
      time: this.now().toISOString(),
      url: ticketUrl(this.uiUrl, input.ticket_id),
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

export function registerZammadTools(server: McpServer, client: ZammadClient): void {
  const readOnly = { readOnlyHint: true };
  server.registerTool("search_tickets", {
    description: "Search Zammad tickets by text and optional state, tag, and creation time filters.",
    inputSchema: SearchTicketsInputSchema.shape,
    annotations: readOnly,
  }, async (input) => invoke(() => client.searchTickets(SearchTicketsInputSchema.parse(input))));
  server.registerTool("get_ticket", {
    description: "Get a Zammad ticket with its articles and tags.",
    inputSchema: GetTicketInputSchema.shape,
    annotations: readOnly,
  }, async (input) => invoke(() => client.getTicket(GetTicketInputSchema.parse(input))));
  server.registerTool("count_tickets", {
    description: "Count Zammad tickets matching text, tag, and an optional creation time window.",
    inputSchema: CountTicketsInputSchema.shape,
    annotations: readOnly,
  }, async (input) => invoke(() => client.countTickets(CountTicketsInputSchema.parse(input))));
  server.registerTool("list_tags", {
    description: "List Zammad ticket tags.",
    inputSchema: ListTagsInputSchema.shape,
    annotations: readOnly,
  }, async (input) => invoke(() => client.listTags(ListTagsInputSchema.parse(input))));
  server.registerTool("comment_ticket", {
    description: "Add an internal note to a Zammad ticket.",
    inputSchema: CommentTicketInputSchema.shape,
  }, async (input) => invoke(() => client.commentTicket(CommentTicketInputSchema.parse(input))));
  server.registerTool("tag_ticket", {
    description: "Add a tag to a Zammad ticket.",
    inputSchema: TagTicketInputSchema.shape,
  }, async (input) => invoke(() => client.tagTicket(TagTicketInputSchema.parse(input))));
}
