import { execFileSync } from "node:child_process";
import { mkdtempSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import assert from "node:assert/strict";
import { Builds } from "../src/builds.ts";
import { Forwarder } from "../src/events.ts";

function repo(): { dir: string; commit: (text: string) => string } {
  const dir = mkdtempSync(join(tmpdir(), "storefront-"));
  const git = (...a: string[]) => execFileSync("git", ["-C", dir, ...a], { encoding: "utf8" }).trim();
  git("init", "--quiet", "-b", "main");
  git("config", "user.email", "ops@small-parcel.example");
  git("config", "user.name", "Ops");
  mkdirSync(join(dir, "src"));
  writeFileSync(join(dir, "wrangler.jsonc"), '{\n  // the Worker\n  "name": "storefront", "main": "src/index.js", "compatibility_date": "2026-10-01"\n}\n');
  return {
    dir,
    commit: (text) => {
      // The entry imports a module beside it, as a Worker split over files does.
      mkdirSync(join(dir, "src", "lib"), { recursive: true });
      writeFileSync(join(dir, "src", "lib", "text.js"), `export const text = ${JSON.stringify(text)};\n`);
      writeFileSync(join(dir, "src", "index.js"), `import { text } from "./lib/text.js";\nexport default { fetch() { return new Response(text); } };\n`);
      git("add", "-A");
      git("commit", "--quiet", "-m", text);
      return git("rev-parse", "HEAD");
    },
  };
}

test("a push to the production branch builds, goes live on workerd and publishes build.succeeded; a branch is a preview", async () => {
  const r = repo();
  const first = r.commit("v1");
  const forwarder = new Forwarder(null, "s3cret");
  const port = 18_000 + Math.floor(Math.random() * 1000);
  const builds = new Builds({ workers: [{ name: "storefront", repo: "small-parcel/storefront", cloneUrl: r.dir, productionBranch: "main", buildCommand: "test -f src/index.js", port }], cloneToken: null, dir: mkdtempSync(join(tmpdir(), "builds-")), forwarder, now: () => new Date(), log: () => undefined });
  try {
    await builds.push("small-parcel/storefront", "main", first, "v1", "ops@small-parcel.example");
    await forwarder.idle();
    assert.equal(await (await fetch(`http://127.0.0.1:${String(port)}/`)).text(), "v1");
    const second = r.commit("v2");
    await builds.push("small-parcel/storefront", "of/t-1-worker", second, "v2", "factory@openfactory.invalid");
    await forwarder.idle();
    assert.equal(await (await fetch(`http://127.0.0.1:${String(port)}/`)).text(), "v1");
    await builds.push("small-parcel/storefront", "main", second, "v2", "ops@small-parcel.example");
    await forwarder.idle();
    assert.equal(await (await fetch(`http://127.0.0.1:${String(port)}/`)).text(), "v2");
    const done = forwarder.sent.filter((e) => e["type"] !== "cf.workersBuilds.worker.build.started") as { type: string; payload: { buildTriggerMetadata: { commitHash: string; deployCommand: string } } }[];
    assert.deepEqual(done.map((e) => [e.type, e.payload.buildTriggerMetadata.commitHash, e.payload.buildTriggerMetadata.deployCommand]), [
      ["cf.workersBuilds.worker.build.succeeded", first, "npx wrangler deploy"],
      ["cf.workersBuilds.worker.build.succeeded", second, "npx wrangler versions upload"],
      ["cf.workersBuilds.worker.build.succeeded", second, "npx wrangler deploy"],
    ]);
    // A build whose command fails publishes build.failed and leaves the live version alone.
    const broken = r.commit("v3");
    execFileSync("git", ["-C", r.dir, "rm", "--quiet", "src/index.js"]);
    execFileSync("git", ["-C", r.dir, "commit", "--quiet", "-m", "remove"]);
    const gone = execFileSync("git", ["-C", r.dir, "rev-parse", "HEAD"], { encoding: "utf8" }).trim();
    await builds.push("small-parcel/storefront", "main", gone, "remove", "ops@small-parcel.example");
    await forwarder.idle();
    assert.equal(forwarder.sent.at(-1)?.["type"], "cf.workersBuilds.worker.build.failed");
    assert.equal(await (await fetch(`http://127.0.0.1:${String(port)}/`)).text(), "v2");
    assert.ok(broken.length === 40);
  } finally {
    builds.close();
  }
});
