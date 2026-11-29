// Workers Builds and the Workers runtime, for one account's Workers. A push to a connected repo starts a build:
// clone at the pushed commit, run the build command, then the deploy command. On the production branch the deploy is
// `wrangler deploy`: the commit becomes the live version, served by workerd on the Worker's port. On any other branch
// it is `wrangler versions upload`: a preview version, never live. Each build's events go to the Queue (`Forwarder`).

import { execFile, spawn, type ChildProcess } from "node:child_process";
import { randomUUID } from "node:crypto";
import { cpSync, existsSync, mkdirSync, readdirSync, rmSync, writeFileSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, relative } from "node:path";
import { promisify } from "node:util";
import { eventOf, type Build, type Forwarder } from "./events.ts";

const run = promisify(execFile);

export interface WorkerConfig {
  /** The Worker's name (Workers Builds' `workerName`). */
  name: string;
  /** `owner/name` on the code host. */
  repo: string;
  cloneUrl: string;
  productionBranch: string;
  buildCommand: string;
  /** Where the live version listens. */
  port: number;
}

export interface BuildsOptions {
  workers: WorkerConfig[];
  /** A token for cloning, sent as `Authorization: token …`; null for a public repo. */
  cloneToken: string | null;
  dir: string;
  forwarder: Forwarder;
  now: () => Date;
  log: (line: string) => void;
}

/** The workerd binary the `workerd` package installs. */
export function workerdBin(): string {
  const require = createRequire(import.meta.url);
  const pkg = require.resolve("workerd/package.json");
  return join(pkg, "..", "bin", "workerd");
}

/** The Worker's entry module and compatibility date, from `wrangler.jsonc`, `wrangler.json` or defaults. */
export function wranglerOf(dir: string): { main: string; compatibilityDate: string } {
  for (const f of ["wrangler.jsonc", "wrangler.json"]) {
    const p = join(dir, f);
    if (!existsSync(p)) continue;
    const text = readFileSync(p, "utf8").replace(/^\s*\/\/.*$/gm, "").replace(/\/\*[\s\S]*?\*\//g, "");
    const w = JSON.parse(text) as { main?: string; compatibility_date?: string };
    return { main: w.main ?? "src/index.js", compatibilityDate: w.compatibility_date ?? "2026-01-01" };
  }
  return { main: "src/index.js", compatibilityDate: "2026-01-01" };
}

/** The ES modules a version ships, as Wrangler bundles them: every `.js`/`.mjs` beside the entry module, entry first. */
export function modulesOf(src: string, main: string): string[] {
  const root = join(src, dirname(main));
  const all: string[] = [];
  const walk = (d: string): void => {
    for (const e of readdirSync(d, { withFileTypes: true })) {
      const p = join(d, e.name);
      if (e.isDirectory()) walk(p);
      else if (/\.m?js$/.test(e.name)) all.push(relative(root, p));
    }
  };
  walk(root);
  const entry = relative(dirname(main), main);
  return [entry, ...all.filter((m) => m !== entry).sort()];
}

/** workerd's config for one Worker: its ES modules (the entry first), one HTTP socket. */
export function capnpOf(modules: readonly string[], compatibilityDate: string, port: number): string {
  return [
    'using Workerd = import "/workerd/workerd.capnp";',
    "const config :Workerd.Config = (",
    '  services = [ (name = "main", worker = .worker) ],',
    `  sockets = [ (name = "http", address = "0.0.0.0:${String(port)}", http = (), service = "main") ],`,
    ");",
    "const worker :Workerd.Worker = (",
    `  modules = [ ${modules.map((m) => `(name = "${m}", esModule = embed "modules/${m}")`).join(", ")} ],`,
    `  compatibilityDate = "${compatibilityDate}",`,
    ");",
    "",
  ].join("\n");
}

export class Builds {
  readonly builds: Build[] = [];
  private readonly live = new Map<string, { commit: string; process: ChildProcess }>();
  private chain: Promise<void> = Promise.resolve();

  private readonly o: BuildsOptions;

  constructor(o: BuildsOptions) {
    this.o = o;
    mkdirSync(o.dir, { recursive: true });
  }

  /** The commit each Worker serves now. */
  liveCommit(worker: string): string | null {
    return this.live.get(worker)?.commit ?? null;
  }

  /** A push to `repo`'s `branch` at `commit`: one build per Worker connected to the repo, one at a time. */
  push(repo: string, branch: string, commit: string, message: string, author: string): Promise<void> {
    const workers = this.o.workers.filter((w) => w.repo.toLowerCase() === repo.toLowerCase());
    const next = this.chain.then(async () => {
      for (const w of workers) await this.build(w, branch, commit, message, author);
    });
    this.chain = next.catch(() => undefined);
    return next;
  }

  /** Stop every live version. */
  close(): void {
    for (const l of this.live.values()) l.process.kill("SIGTERM");
    this.live.clear();
  }

  private async build(w: WorkerConfig, branch: string, commit: string, message: string, author: string): Promise<void> {
    const production = branch === w.productionBranch;
    const b: Build = {
      uuid: `build-${randomUUID()}`,
      worker: w.name,
      branch,
      commit,
      commitMessage: message,
      author,
      buildCommand: w.buildCommand,
      deployCommand: production ? "npx wrangler deploy" : "npx wrangler versions upload",
      repoName: w.repo,
      createdAt: this.o.now().toISOString(),
      stoppedAt: null,
      outcome: null,
    };
    this.builds.push(b);
    this.o.forwarder.publish(eventOf(b, "started"));
    const src = join(this.o.dir, b.uuid);
    try {
      const auth = this.o.cloneToken === null ? [] : ["-c", `http.extraHeader=Authorization: token ${this.o.cloneToken}`];
      await run("git", [...auth, "clone", "--quiet", "--no-checkout", w.cloneUrl, src], { timeout: 300_000 });
      await run("git", ["-C", src, "checkout", "--quiet", commit], { timeout: 60_000 });
      if (w.buildCommand.trim() !== "") await run("sh", ["-c", w.buildCommand], { cwd: src, timeout: 900_000, maxBuffer: 64 * 1024 * 1024 });
      if (production) await this.deploy(w, src, commit);
      b.outcome = "success";
      this.o.log(`${w.name}: build ${b.uuid} of ${commit.slice(0, 12)} on ${branch} succeeded${production ? ", live" : " (preview)"}`);
    } catch (error) {
      b.outcome = "failure";
      this.o.log(`${w.name}: build ${b.uuid} of ${commit.slice(0, 12)} on ${branch} failed: ${error instanceof Error ? error.message.split("\n")[0] : String(error)}`);
    }
    b.stoppedAt = this.o.now().toISOString();
    this.o.forwarder.publish(eventOf(b, b.outcome === "success" ? "succeeded" : "failed"));
  }

  /** `wrangler deploy`: the new version replaces the live one on the Worker's port. */
  private async deploy(w: WorkerConfig, src: string, commit: string): Promise<void> {
    const { main, compatibilityDate } = wranglerOf(src);
    const versionDir = join(this.o.dir, `${w.name}-live-${commit.slice(0, 12)}`);
    rmSync(versionDir, { recursive: true, force: true });
    mkdirSync(versionDir, { recursive: true });
    const modules = modulesOf(src, main);
    for (const m of modules) cpSync(join(src, dirname(main), m), join(versionDir, "modules", m));
    writeFileSync(join(versionDir, "config.capnp"), capnpOf(modules, compatibilityDate, w.port));
    // Check the version starts before it replaces the live one (a deploy that cannot start fails the build).
    await run(workerdBin(), ["compile", join(versionDir, "config.capnp")], { maxBuffer: 256 * 1024 * 1024, encoding: "buffer" });
    const old = this.live.get(w.name);
    if (old !== undefined) {
      old.process.kill("SIGTERM");
      await new Promise((r) => old.process.once("exit", r));
    }
    const child = spawn(workerdBin(), ["serve", join(versionDir, "config.capnp")], { stdio: ["ignore", "inherit", "inherit"] });
    this.live.set(w.name, { commit, process: child });
    await waitListening(w.port);
  }
}

async function waitListening(port: number): Promise<void> {
  for (let i = 0; i < 100; i += 1) {
    const ok = await fetch(`http://127.0.0.1:${String(port)}/`).then(() => true, () => false);
    if (ok) return;
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error(`the live version never listened on ${String(port)}`);
}
