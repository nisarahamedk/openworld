import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";

const AlertStatusSchema = z.enum([
  "firing",
  "resolved",
  "acknowledged",
  "suppressed",
  "pending",
  "maintenance",
]);

const AlertSchema = z.object({
  id: z.string().nullable(),
  name: z.string(),
  status: AlertStatusSchema,
  severity: z.enum(["critical", "high", "warning", "info", "low"]),
  lastReceived: z.string(),
  fingerprint: z.string().nullable().optional(),
  source: z.array(z.string()).nullable().optional(),
  service: z.string().nullable().optional(),
  description: z.string().nullable().optional(),
  message: z.string().nullable().optional(),
  firingStartTime: z.string().nullable().optional(),
  startedAt: z.string().nullable().optional(),
}).passthrough();

const IncidentSchema = z.object({
  id: z.string().uuid(),
  status: z.string(),
  creation_time: z.string().nullable().optional(),
  start_time: z.string().nullable().optional(),
  last_seen_time: z.string().nullable().optional(),
  end_time: z.string().nullable().optional(),
  severity: z.union([z.string(), z.number()]).nullable().optional(),
  user_generated_name: z.string().nullable().optional(),
  ai_generated_name: z.string().nullable().optional(),
  user_summary: z.string().nullable().optional(),
  generated_summary: z.string().nullable().optional(),
  alerts_count: z.number().int().optional(),
  alert_sources: z.array(z.string()).optional(),
  services: z.array(z.string()).optional(),
}).passthrough();

const IncidentListSchema = z.union([
  z.array(IncidentSchema),
  z.object({ items: z.array(IncidentSchema) }).passthrough().transform((value) => value.items),
  z.object({ results: z.array(IncidentSchema) }).passthrough().transform((value) => value.results),
]);

const IncidentAlertsSchema = z.object({ items: z.array(AlertSchema) }).passthrough();
const ObjectResponseSchema = z.record(z.string(), z.unknown());

const SignozRuleSchema = z.object({
  id: z.union([z.string(), z.number()]).optional(),
  alert: z.string().optional(),
  name: z.string().optional(),
  state: z.string().optional(),
  severity: z.string().optional(),
  createAt: z.string().optional(),
  updateAt: z.string().optional(),
  createdAt: z.string().optional(),
  updatedAt: z.string().optional(),
  description: z.string().optional(),
}).passthrough();

const SignozRuleListSchema = z.object({
  data: z.object({ rules: z.array(SignozRuleSchema) }).passthrough(),
}).passthrough();

const SignozCreateResponseSchema = z.object({
  status: z.string().optional(),
  data: z.union([SignozRuleSchema, z.array(SignozRuleSchema)]).optional(),
  error: z.union([z.string(), z.object({ message: z.string().optional() }).passthrough()]).optional(),
}).passthrough();

export const ListAlertsInputSchema = z.object({
  status: AlertStatusSchema.optional(),
  source: z.string().trim().min(1).optional(),
  name: z.string().trim().min(1).optional(),
  limit: z.number().int().min(1).max(100).default(20),
}).strict();

export const GetAlertInputSchema = z.object({
  fingerprint: z.string().trim().min(1).max(255),
}).strict();

export const ListIncidentsInputSchema = z.object({
  status: z.string().trim().min(1).optional(),
  limit: z.number().int().min(1).max(100).default(20),
}).strict();

export const GetIncidentInputSchema = z.object({
  incident_id: z.string().uuid(),
}).strict();

export const ListRulesInputSchema = z.object({
  name: z.string().trim().min(1).optional(),
  limit: z.number().int().min(1).max(100).default(50),
}).strict();

export const CreateRuleInputSchema = z.object({
  name: z.string().trim().min(1).max(120),
  condition: z.object({
    filter: z.string().trim().min(1).max(4096),
    threshold: z.number().positive(),
    op: z.enum(["above", "below"]).default("above"),
  }).strict(),
  severity: z.enum(["critical", "high", "warning", "info", "low"]),
}).strict();

export const CommentIncidentInputSchema = z.object({
  incident_id: z.string().uuid(),
  comment: z.string().trim().min(1).max(4000),
}).strict();

export type KeepConfig = {
  keepUrl: string;
  keepApiKey: string;
  keepUiUrl: string;
  signozUrl: string;
  signozApiKey: string;
  signozUiUrl: string;
};

type Alert = z.output<typeof AlertSchema>;
type Incident = z.output<typeof IncidentSchema>;
type SignozRule = z.output<typeof SignozRuleSchema>;
type Fetcher = typeof fetch;

function parseResponseBody(text: string): unknown {
  if (text.length === 0) return null;
  try {
    return z.unknown().parse(JSON.parse(text));
  } catch {
    return z.string().parse(text);
  }
}

function newestFirst<T>(values: T[], time: (value: T) => string | null | undefined): T[] {
  return values.sort((left, right) => Date.parse(time(right) ?? "") - Date.parse(time(left) ?? ""));
}

function cleanBase(value: string): string {
  return value.replace(/\/+$/, "");
}

function keepAlertLink(uiUrl: string, fingerprint: string | null | undefined): string {
  if (!fingerprint) return uiUrl;
  return `${uiUrl}/alerts/feed?fingerprint=${encodeURIComponent(fingerprint)}`;
}

function incidentName(incident: Incident): string {
  return incident.user_generated_name ?? incident.ai_generated_name ?? incident.id;
}

function summarizeAlert(alert: Alert, uiUrl: string) {
  return {
    id: alert.id,
    fingerprint: alert.fingerprint ?? null,
    title: alert.name,
    status: alert.status,
    severity: alert.severity,
    time: alert.lastReceived,
    source: alert.source ?? [],
    service: alert.service ?? null,
    url: keepAlertLink(uiUrl, alert.fingerprint),
  };
}

function summarizeIncident(incident: Incident, uiUrl: string) {
  return {
    id: incident.id,
    title: incidentName(incident),
    status: incident.status,
    severity: incident.severity ?? null,
    time: incident.creation_time ?? incident.start_time ?? null,
    last_seen: incident.last_seen_time ?? null,
    url: uiUrl,
  };
}

function ruleName(rule: SignozRule): string {
  return rule.alert ?? rule.name ?? String(rule.id ?? "Unnamed rule");
}

function summarizeRule(rule: SignozRule, uiUrl: string) {
  return {
    id: rule.id ?? null,
    name: ruleName(rule),
    status: rule.state ?? "unknown",
    severity: rule.severity ?? null,
    time: rule.updateAt ?? rule.updatedAt ?? rule.createAt ?? rule.createdAt ?? null,
    description: rule.description ?? null,
    url: uiUrl,
  };
}

export class KeepClient {
  private readonly keepUrl: string;
  private readonly signozUrl: string;
  private readonly config: KeepConfig;
  private readonly request: Fetcher;

  constructor(
    config: KeepConfig,
    request: Fetcher = fetch,
  ) {
    this.config = config;
    this.request = request;
    this.keepUrl = cleanBase(config.keepUrl);
    this.signozUrl = cleanBase(config.signozUrl);
  }

  private async get<T>(base: string, path: string, keyHeader: string, key: string, schema: z.ZodType<T>, params?: URLSearchParams): Promise<T> {
    const url = new URL(`${cleanBase(base)}${path}`);
    if (params) params.forEach((value, name) => url.searchParams.set(name, value));
    const response = await this.request(url, {
      method: "GET",
      headers: { [keyHeader]: key, accept: "application/json" },
    });
    const payload = parseResponseBody(await response.text());
    if (!response.ok) throw new Error(`Upstream GET ${path} returned HTTP ${response.status}`);
    return schema.parse(payload);
  }

  private async send<T>(base: string, path: string, method: "POST", keyHeader: string, key: string, body: unknown, schema: z.ZodType<T>): Promise<T> {
    const response = await this.request(`${cleanBase(base)}${path}`, {
      method,
      headers: { [keyHeader]: key, accept: "application/json", "content-type": "application/json" },
      body: JSON.stringify(body),
    });
    const payload = parseResponseBody(await response.text());
    if (!response.ok) throw new Error(`Upstream ${method} ${path} returned HTTP ${response.status}`);
    return schema.parse(payload);
  }

  async listAlerts(rawInput: unknown) {
    const input = ListAlertsInputSchema.parse(rawInput);
    const params = new URLSearchParams({ limit: "1000" });
    const alerts = await this.get(this.keepUrl, "/alerts", "X-API-KEY", this.config.keepApiKey, z.array(AlertSchema), params);
    const filtered = newestFirst(alerts, (alert) => alert.lastReceived)
      .filter((alert) => input.status === undefined || alert.status === input.status)
      .filter((alert) => input.name === undefined || alert.name.toLocaleLowerCase().includes(input.name.toLocaleLowerCase()))
      .filter((alert) => input.source === undefined || (alert.source ?? []).some((source) => source.toLocaleLowerCase() === input.source?.toLocaleLowerCase()))
      .slice(0, input.limit);
    return { alerts: filtered.map((alert) => summarizeAlert(alert, this.config.keepUiUrl)), count: filtered.length };
  }

  async getAlert(rawInput: unknown) {
    const input = GetAlertInputSchema.parse(rawInput);
    const path = `/alerts/${encodeURIComponent(input.fingerprint)}/history`;
    const history = await this.get(this.keepUrl, path, "X-API-KEY", this.config.keepApiKey, z.array(AlertSchema));
    const newest = newestFirst(history, (alert) => alert.lastReceived);
    return {
      alert: newest[0] ? summarizeAlert(newest[0], this.config.keepUiUrl) : null,
      history: newest.map((alert) => summarizeAlert(alert, this.config.keepUiUrl)),
    };
  }

  async listIncidents(rawInput: unknown) {
    const input = ListIncidentsInputSchema.parse(rawInput);
    const params = new URLSearchParams({
      limit: "100",
      offset: "0",
      sorting: "-creation_time",
    });
    if (input.status) params.set("status", input.status);
    const incidents = await this.get(this.keepUrl, "/incidents", "X-API-KEY", this.config.keepApiKey, IncidentListSchema, params);
    const values = newestFirst(incidents, (incident) => incident.creation_time ?? incident.start_time)
      .slice(0, input.limit);
    return { incidents: values.map((incident) => summarizeIncident(incident, this.config.keepUiUrl)), count: values.length };
  }

  async getIncident(rawInput: unknown) {
    const input = GetIncidentInputSchema.parse(rawInput);
    const incident = await this.get(this.keepUrl, `/incidents/${encodeURIComponent(input.incident_id)}`, "X-API-KEY", this.config.keepApiKey, IncidentSchema);
    const params = new URLSearchParams({ limit: "100", offset: "0" });
    const alerts = await this.get(
      this.keepUrl,
      `/incidents/${encodeURIComponent(input.incident_id)}/alerts`,
      "X-API-KEY",
      this.config.keepApiKey,
      IncidentAlertsSchema,
      params,
    );
    const sortedAlerts = newestFirst(alerts.items, (alert) => alert.lastReceived);
    return {
      incident: summarizeIncident(incident, this.config.keepUiUrl),
      alerts: sortedAlerts.map((alert) => summarizeAlert(alert, this.config.keepUiUrl)),
    };
  }

  async listRules(rawInput: unknown) {
    const input = ListRulesInputSchema.parse(rawInput);
    const response = await this.get(this.signozUrl, "/api/v3/rules", "SIGNOZ-API-KEY", this.config.signozApiKey, SignozRuleListSchema);
    const rules = newestFirst(response.data.rules, (rule) => rule.updateAt ?? rule.updatedAt ?? rule.createAt ?? rule.createdAt)
      .filter((rule) => input.name === undefined || ruleName(rule).toLocaleLowerCase().includes(input.name.toLocaleLowerCase()))
      .slice(0, input.limit);
    return { rules: rules.map((rule) => summarizeRule(rule, this.config.signozUiUrl)), count: rules.length };
  }

  async createRule(rawInput: unknown) {
    const input = CreateRuleInputSchema.parse(rawInput);
    const body = {
      alert: input.name,
      alertType: "TRACES_BASED_ALERT",
      ruleType: "threshold_rule",
      schemaVersion: "v2alpha1",
      description: input.condition.filter,
      evaluation: { kind: "rolling", spec: { evalWindow: "5m", frequency: "1m" } },
      condition: {
        compositeQuery: {
          queryType: "builder",
          panelType: "graph",
          queries: [{
            type: "builder_query",
            spec: {
              name: "A",
              signal: "traces",
              stepInterval: 60,
              aggregations: [{ expression: "count()" }],
              filter: { expression: input.condition.filter },
              groupBy: [
                { name: "service.name", fieldContext: "resource" },
                { name: "deployment.environment.name", fieldContext: "resource" },
              ],
            },
          }],
        },
        selectedQueryName: "A",
        thresholds: {
          kind: "basic",
          spec: [{
            name: input.severity,
            target: input.condition.threshold,
            matchType: "at_least_once",
            op: input.condition.op,
            channels: ["keep"],
          }],
        },
      },
      labels: { team: "platform" },
      annotations: {
        summary: input.name,
        description: input.condition.filter,
      },
      notificationSettings: {
        groupBy: ["service.name", "deployment.environment.name"],
        usePolicy: false,
        renotify: { enabled: true, interval: "30m", alertStates: ["firing"] },
      },
    };
    const response = await this.send(
      this.signozUrl,
      "/api/v2/rules",
      "POST",
      "SIGNOZ-API-KEY",
      this.config.signozApiKey,
      body,
      SignozCreateResponseSchema,
    );
    if (response.status === "error") throw new Error("SigNoz rejected the alert rule");
    const created = Array.isArray(response.data) ? response.data[0] : response.data;
    return {
      id: created?.id ?? null,
      name: created ? ruleName(created) : input.name,
      status: created?.state ?? "created",
      severity: input.severity,
      time: created?.createAt ?? created?.createdAt ?? null,
      url: this.config.signozUiUrl,
    };
  }

  async commentIncident(rawInput: unknown) {
    const input = CommentIncidentInputSchema.parse(rawInput);
    const incident = await this.get(this.keepUrl, `/incidents/${encodeURIComponent(input.incident_id)}`, "X-API-KEY", this.config.keepApiKey, IncidentSchema);
    await this.send(
      this.keepUrl,
      `/incidents/${encodeURIComponent(input.incident_id)}/comment`,
      "POST",
      "X-API-KEY",
      this.config.keepApiKey,
      { status: incident.status, comment: input.comment },
      ObjectResponseSchema,
    );
    return { incident_id: input.incident_id, status: incident.status, comment: input.comment, url: this.config.keepUiUrl };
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

export function registerKeepTools(server: McpServer, client: KeepClient): void {
  const readOnly = { readOnlyHint: true };
  server.registerTool("list_alerts", {
    description: "List recent Keep alerts, optionally filtering by status, source, or name.",
    inputSchema: ListAlertsInputSchema.shape,
    annotations: readOnly,
  }, async (input) => invoke(() => client.listAlerts(ListAlertsInputSchema.parse(input))));
  server.registerTool("get_alert", {
    description: "Get the newest Keep alert with the full alert history for a fingerprint.",
    inputSchema: GetAlertInputSchema.shape,
    annotations: readOnly,
  }, async (input) => invoke(() => client.getAlert(GetAlertInputSchema.parse(input))));
  server.registerTool("list_incidents", {
    description: "List recent Keep incidents.",
    inputSchema: ListIncidentsInputSchema.shape,
    annotations: readOnly,
  }, async (input) => invoke(() => client.listIncidents(ListIncidentsInputSchema.parse(input))));
  server.registerTool("get_incident", {
    description: "Get a Keep incident and its linked alerts.",
    inputSchema: GetIncidentInputSchema.shape,
    annotations: readOnly,
  }, async (input) => invoke(() => client.getIncident(GetIncidentInputSchema.parse(input))));
  server.registerTool("list_rules", {
    description: "List SigNoz alert rules. The world's Stop-when alerts live in SigNoz and are forwarded into Keep.",
    inputSchema: ListRulesInputSchema.shape,
    annotations: readOnly,
  }, async (input) => invoke(() => client.listRules(ListRulesInputSchema.parse(input))));
  server.registerTool("create_rule", {
    description: "Create a SigNoz trace threshold alert rule that routes firing alerts to Keep.",
    inputSchema: CreateRuleInputSchema.shape,
  }, async (input) => invoke(() => client.createRule(CreateRuleInputSchema.parse(input))));
  server.registerTool("comment_incident", {
    description: "Add a comment to a Keep incident without changing its current status.",
    inputSchema: CommentIncidentInputSchema.shape,
  }, async (input) => invoke(() => client.commentIncident(CommentIncidentInputSchema.parse(input))));
}
