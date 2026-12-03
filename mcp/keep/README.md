# Keep and Stop-when rules MCP

Small stateless MCP server for the fake company's Keep alerts and incidents. It also lists and creates the real Stop-when
alert rules in SigNoz.

## Tools

Read-only tools (`readOnlyHint: true`):

- `list_alerts`: recent Keep alerts, filtered by status, source, and name.
- `get_alert`: one fingerprint's newest alert and history.
- `list_incidents`: recent Keep incidents.
- `get_incident`: a Keep incident with its linked alerts.
- `list_rules`: SigNoz alert rules.

Write tools (the org policy should require approval):

- `create_rule`: create a SigNoz trace threshold rule that routes firing alerts to Keep. `condition` is an object with a
  SigNoz trace `filter` expression, positive `threshold`, and optional `op` (`above` or `below`). Evaluation uses a
  rolling five-minute window, one-minute frequency, and a Keep notification channel.
- `comment_incident`: add an audit comment to a Keep incident while retaining its current status.

Tool results are compact JSON text, newest first, with IDs, titles, status/severity, timestamps, and a UI link. Keep alert
links open the alert by fingerprint. Alert listing reads the latest 1,000 Keep alerts, then applies the requested
filters.

## Where Stop-when rules live

The world's alert rules such as `Shop error spike` and the per-service `checkout-5xx` rules are SigNoz threshold alerts.
SigNoz sends those alerts to Keep, and Keep's workflows forward incident events to the factory. Keep workflows are
notification/automation definitions, not the source of the Stop-when thresholds. Accordingly, `list_rules` and
`create_rule` use the SigNoz API; the other tools use Keep's API. This matches the fake-company deployment's
`tools/seed-keep.sh` and `e2e/wire-alerts.sh` setup.

The Keep requests follow the v0.54.3 route/model definitions:

- `GET /alerts`, `GET /alerts/{fingerprint}/history`
- `GET /incidents`, `GET /incidents/{incident_id}`, `GET /incidents/{incident_id}/alerts`
- `POST /incidents/{incident_id}/comment` with the incident's current `status` and the comment
- Keep credentials use `X-API-KEY`

The rule tools follow the world seed's SigNoz endpoints: `GET /api/v3/rules` and `POST /api/v2/rules`, authenticated
with `SIGNOZ-API-KEY`.

## Environment

| Variable | Purpose |
| --- | --- |
| `KEEP_URL` | Keep API base URL, including `/v2`; in-cluster: `http://keep-backend.company.svc:8080/v2` |
| `KEEP_API_KEY` | Server-held Keep API key sent as `X-API-KEY` |
| `KEEP_UI_URL` | Keep web UI base URL used for alert and incident links |
| `SIGNOZ_URL` | SigNoz API base URL; in-cluster: `http://signoz.company.svc:8080` |
| `SIGNOZ_API_KEY` | Server-held SigNoz API key sent as `SIGNOZ-API-KEY` |
| `SIGNOZ_UI_URL` | SigNoz web UI base URL used for rule links |
| `PORT` | Listen port, defaults to `8000` |

There is no auth on this server's inbound HTTP endpoint. The company gateway admits the configured bearer for
`http://mcp.company.svc/keep/mcp`, strips the inbound `Authorization` header, and proxies to this server's `/mcp`.
The server uses its own Keep and SigNoz credentials for upstream requests.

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

The fake-upstream tests use only local HTTP servers. They cover all tools, invalid inputs, and upstream 401/500 errors.

## Source references

- [Keep v0.54.3 alert routes](https://github.com/keephq/keep/blob/v0.54.3/keep/api/routes/alerts.py)
- [Keep v0.54.3 incident routes](https://github.com/keephq/keep/blob/v0.54.3/keep/api/routes/incidents.py)
- [Keep v0.54.3 workflow routes](https://github.com/keephq/keep/blob/v0.54.3/keep/api/routes/workflows.py)
