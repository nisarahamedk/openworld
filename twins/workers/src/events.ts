// Workers Builds' events, as event subscriptions publish them to a Queue (schema version 1,
// developers.cloudflare.com/workers/ci-cd/builds/event-subscriptions), and the forwarder the org deploys on that
// Queue: it POSTs each batch's message bodies as a JSON list with `Authorization: Bearer <secret>`, and retries the
// whole batch when the answer is not 2xx (Queues' `retryAll`), with Queues' default backoff.

export type Outcome = "success" | "failure" | "canceled";

export interface Build {
  uuid: string;
  worker: string;
  branch: string;
  commit: string;
  commitMessage: string;
  author: string;
  buildCommand: string;
  deployCommand: string;
  repoName: string;
  createdAt: string;
  stoppedAt: string | null;
  outcome: Outcome | null;
}

export const ACCOUNT_ID = "5f0c1e7a9b3d4c2e8a6f1b0d9c7e5a3b";
export const SUBSCRIPTION_ID = "a1b2c3d4e5f60718293a4b5c6d7e8f90";

/** One build event's message body. */
export function eventOf(b: Build, type: "started" | "succeeded" | "failed" | "canceled"): Record<string, unknown> {
  const status = type === "started" ? "running" : type === "succeeded" ? "success" : type === "failed" ? "failed" : "canceled";
  return {
    type: `cf.workersBuilds.worker.build.${type}`,
    source: { type: "workersBuilds.worker", workerName: b.worker },
    payload: {
      buildUuid: b.uuid,
      status,
      buildOutcome: type === "started" ? null : b.outcome,
      createdAt: b.createdAt,
      initializingAt: b.createdAt,
      runningAt: b.createdAt,
      stoppedAt: b.stoppedAt,
      buildTriggerMetadata: {
        buildTriggerSource: "push_event",
        branch: b.branch,
        commitHash: b.commit,
        commitMessage: b.commitMessage,
        author: b.author,
        buildCommand: b.buildCommand,
        deployCommand: b.deployCommand,
        rootDirectory: "/",
        repoName: b.repoName,
        providerAccountName: b.repoName.split("/")[0] ?? "",
        providerType: "github",
      },
    },
    metadata: { accountId: ACCOUNT_ID, eventSubscriptionId: SUBSCRIPTION_ID, eventSchemaVersion: 1, eventTimestamp: b.stoppedAt ?? b.createdAt },
  };
}

/** The forwarder: a Queue consumer that POSTs batches to `url`, retrying a failed batch with backoff. */
export class Forwarder {
  readonly sent: Record<string, unknown>[] = [];
  private queue: Record<string, unknown>[] = [];
  private busy = false;

  private readonly url: string | null;
  private readonly secret: string;
  private readonly fetchFn: typeof fetch;

  constructor(url: string | null, secret: string, fetchFn: typeof fetch = fetch) {
    this.url = url;
    this.secret = secret;
    this.fetchFn = fetchFn;
  }

  publish(body: Record<string, unknown>): void {
    this.queue.push(body);
    void this.drain();
  }

  /** Resolves once every published message was delivered (tests). */
  async idle(): Promise<void> {
    while (this.busy || this.queue.length > 0) await new Promise((r) => setTimeout(r, 10));
  }

  private async drain(): Promise<void> {
    if (this.busy) return;
    this.busy = true;
    try {
      for (let attempt = 0; this.queue.length > 0; ) {
        const batch = this.queue.slice(0, 10);
        if (this.url === null) {
          this.sent.push(...batch);
          this.queue.splice(0, batch.length);
          continue;
        }
        const ok = await this.fetchFn(this.url, { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${this.secret}` }, body: JSON.stringify(batch) }).then((r) => r.ok, () => false);
        if (ok) {
          this.sent.push(...batch);
          this.queue.splice(0, batch.length);
          attempt = 0;
        } else {
          attempt += 1;
          await new Promise((r) => setTimeout(r, Math.min(60_000, 1000 * 2 ** attempt)));
        }
      }
    } finally {
      this.busy = false;
    }
  }
}
