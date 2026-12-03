# Zammad MCP

Small stateless MCP server for searching and updating the fake company's Zammad support tickets.

## Tools

Read-only tools (`readOnlyHint: true`):

- `search_tickets`: text query plus optional state, tag, and creation-time filters.
- `get_ticket`: ticket details, its articles, and its tags.
- `count_tickets`: exact count for the scanned result set, filtered by query and/or tag and an optional time window.
- `list_tags`: all tags and their ticket counts.

Write tools (the org policy should require approval):

- `comment_ticket`: create an internal note on a ticket.
- `tag_ticket`: add a ticket-scoped tag.

Results are compact JSON text, with IDs/numbers, titles, status, timestamps, and links into the Zammad UI. Article bodies
are returned newest first and limited to 6,000 characters per article.

## API behavior

The server uses Zammad REST API v1:

- `GET /api/v1/tickets/search` or `GET /api/v1/tickets` with pagination and expanded state names
- `GET /api/v1/tickets/{id}` and `GET /api/v1/ticket_articles/by_ticket/{id}`
- `GET /api/v1/tags?object=Ticket&o_id={id}` and `GET /api/v1/tag_list`
- `PUT /api/v1/tickets/{id}` with an article `{ type: "note", internal: true }`
- `POST /api/v1/tags/add` with `{ item, object: "Ticket", o_id }`

Authentication is `Authorization: Token token=<ZAMMAD_TOKEN>`. The token needs ticket agent access; `list_tags` also
needs `admin.tag`. The world's existing Zammad token is an admin/agent token.

Zammad's ticket-search API supports paging. This server filters state, tag, and ISO 8601 `created_after` / `created_before`
timestamps against validated ticket records. A tag filter reads each candidate ticket's tag list. `count_tickets` scans
up to 10,000 tickets and returns a clear error if the result set exceeds that cap; narrow the query or time window to
count a larger support history.

## Environment

| Variable | Purpose |
| --- | --- |
| `ZAMMAD_URL` | Zammad base URL without `/api/v1`; in-cluster deployments may use the public app URL |
| `ZAMMAD_TOKEN` | Server-held personal access token |
| `ZAMMAD_UI_URL` | Zammad web UI base URL used for ticket and tag links |
| `PORT` | Listen port, defaults to `8000` |

There is no auth on this server's inbound HTTP endpoint. The company gateway admits the configured bearer for
`http://mcp.company.svc/zammad/mcp`, strips the inbound `Authorization` header, and proxies to this server's `/mcp`.
The server uses its own Zammad token for upstream requests.

## Local use

Node 22.18 or newer runs the TypeScript files directly; there is no build step.

```sh
npm ci
npm test
npm run typecheck
node --no-warnings src/main.ts
```

The server listens on `/mcp` using stateless Streamable HTTP and answers `GET /healthz` for probes. The Docker image uses
`node:22-alpine` and installs production dependencies with `npm ci --omit=dev`.

The fake-upstream tests use only local HTTP servers. They cover every tool, invalid inputs, and upstream 401/500 errors.

## Source references

- [Zammad 7.2 API authentication](https://admin-docs.zammad.org/en/7.2/system/api.html)
- [Zammad ticket API](https://docs.zammad.org/en/latest/api/ticket/)
- [Zammad article API](https://docs.zammad.org/en/latest/api/ticket/articles.html)
- [Zammad tag API](https://docs.zammad.org/en/latest/api/ticket/tags.html)
