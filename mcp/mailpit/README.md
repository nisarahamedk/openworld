# Mailpit MCP

Small stateless MCP server for reading captured Mailpit messages. Both tools are read-only.

## Tools

- `list_messages`: list newest messages first, with an optional Mailpit search query, recipient address, and result limit.
- `read_message`: return the sender, recipients, subject, date, text body, a short text extract from the HTML body, attachment
  names, and a Mailpit UI link for one message.

When `to` is provided to `list_messages`, it is combined with `query` as a Mailpit `to:<address>` search term. An absent
search uses `GET /api/v1/messages`; a search uses `GET /api/v1/search`. Message details use `GET /api/v1/message/{ID}`.
Mailpit returns list and search results newest first. These calls leave the mailbox as it was: Mailpit marks a message read when its detail is fetched,
so `read_message` sets a message that was unread back to unread.

## Environment

| Variable | Purpose |
| --- | --- |
| `MAILPIT_URL` | Mailpit Web UI/API base URL, usually `http://mailpit.company.svc:8025` |
| `MAILPIT_UI_URL` | Mailpit UI base URL used to build message links |
| `MAILPIT_USERNAME` | Optional Basic Authentication username; set together with the password |
| `MAILPIT_PASSWORD` | Optional Basic Authentication password; set together with the username |
| `PORT` | Listen port, defaults to `8000` |

If Mailpit Basic Authentication is enabled, its username and password are sent with API requests using HTTP Basic
Authentication. Without them, requests are unauthenticated.

There is no auth on this server's inbound HTTP endpoint. The company gateway admits the configured bearer for
`http://mcp.company.svc/mailpit/mcp`, strips the inbound `Authorization` header, and proxies to this server's `/mcp`.
The server uses its optional Mailpit credentials for upstream requests.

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

The fake-upstream tests use only local HTTP servers and check the documented Mailpit routes and response fields.

## Mailpit API references

- [Mailpit v1 API documentation](https://mailpit.axllent.org/docs/api-v1/)
- [Mailpit v1.34.0 API package](https://pkg.go.dev/github.com/axllent/mailpit@v1.34.0/server/apiv1)
- [Mailpit v1.34.0 message storage fields](https://pkg.go.dev/github.com/axllent/mailpit@v1.34.0/internal/storage)
- [Mailpit integration links](https://mailpit.axllent.org/docs/integration/)
