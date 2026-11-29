// twin-workers --config workers.json [--port 8787]
//
// workers.json: { "workers": [WorkerConfig…], "forge": { "pushSecretFile": "…", "tokenFile": "…" | null },
//                 "forwarder": { "url": "https://openfactory…/v1/webhooks/cloudflare" | null, "secretFile": "…" },
//                 "dir": "/var/lib/twin-workers" }
// POST /forgejo   a Forgejo push webhook (`X-Forgejo-Signature`) starts the builds a push starts on Workers Builds.
// GET  /builds    every build, newest last (what the dashboard's Deployments list shows).

import { createHmac, timingSafeEqual } from "node:crypto";
import { readFileSync } from "node:fs";
import { createServer } from "node:http";
import { parseArgs } from "node:util";
import { Builds, type WorkerConfig } from "./builds.ts";
import { Forwarder } from "./events.ts";

const { values: v } = parseArgs({ options: { config: { type: "string" }, port: { type: "string", default: "8787" } } });
const config = JSON.parse(readFileSync(v.config ?? "workers.json", "utf8")) as {
  workers: WorkerConfig[];
  forge: { pushSecretFile: string; tokenFile: string | null };
  forwarder: { url: string | null; secretFile: string };
  dir: string;
};
const read = (f: string): string => readFileSync(f, "utf8").trim();
const pushSecret = read(config.forge.pushSecretFile);
const log = (line: string): void => console.error(`${new Date().toISOString()} ${line}`);
const builds = new Builds({
  workers: config.workers,
  cloneToken: config.forge.tokenFile === null ? null : read(config.forge.tokenFile),
  dir: config.dir,
  forwarder: new Forwarder(config.forwarder.url, read(config.forwarder.secretFile)),
  now: () => new Date(),
  log,
});

function signed(body: string, signature: string | undefined): boolean {
  if (signature === undefined || !/^[0-9a-f]{64}$/.test(signature)) return false;
  return timingSafeEqual(createHmac("sha256", pushSecret).update(body).digest(), Buffer.from(signature, "hex"));
}

const server = createServer((req, res) => {
  const chunks: Buffer[] = [];
  req.on("data", (c: Buffer) => chunks.push(c));
  req.on("end", () => {
    const body = Buffer.concat(chunks).toString("utf8");
    if (req.method === "GET" && req.url === "/builds") {
      res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(builds.builds));
      return;
    }
    if (req.method === "POST" && req.url === "/forgejo") {
      if (!signed(body, req.headers["x-forgejo-signature"]?.toString())) return void res.writeHead(401).end();
      if (req.headers["x-forgejo-event"] !== "push") return void res.writeHead(204).end();
      const e = JSON.parse(body) as { ref: string; after: string; deleted?: boolean; head_commit?: { message?: string; author?: { email?: string } } | null; repository: { full_name: string } };
      if (e.deleted === true || !e.ref.startsWith("refs/heads/")) return void res.writeHead(204).end();
      void builds.push(e.repository.full_name, e.ref.slice("refs/heads/".length), e.after, e.head_commit?.message ?? "", e.head_commit?.author?.email ?? "");
      res.writeHead(202).end();
      return;
    }
    res.writeHead(404).end();
  });
});
server.listen(Number(v.port), () => log(`workers twin on :${v.port} (${config.workers.map((w) => `${w.name} on :${String(w.port)}`).join(", ")})`));
for (const s of ["SIGTERM", "SIGINT"] as const) process.on(s, () => { builds.close(); server.close(); process.exit(0); });
