# Workers twin

Cloudflare Workers for a world's company whose product runs on Workers: Workers Builds on each push, workerd serving
the live version, and the build events a Workers Builds event subscription puts on a Queue, posted by the org's
forwarder Worker (`configure/signals-and-metrics`, "Cloudflare Workers", in slopmachines' docs).

- A Forgejo push webhook (`POST /forgejo`, signed `X-Forgejo-Signature`) starts one build per Worker connected to the
  repo: clone at the pushed commit, run the build command, then deploy.
- On the production branch the deploy is `wrangler deploy`: the commit goes live on the Worker's port (workerd
  1.20261101.1, the version's module and compatibility date from `wrangler.jsonc`). A version that does not compile
  fails the build and the live one stays. Any other branch uploads a preview version, which never goes live.
- Each build publishes `build.started`, then `build.succeeded` or `build.failed`, shaped as event schema version 1. The
  forwarder POSTs batches of up to ten message bodies with `Authorization: Bearer <secret>` and retries a batch until
  it is accepted.
- `GET /builds` lists every build, as the dashboard's Deployments list does.
- Like Cloudflare, it sends no event for a rollback.

```bash
npm install && npm test
node --no-warnings src/main.ts --config workers.json --port 8787
```

`workers.json`: `{ "workers": [{ "name": "storefront", "repo": "small-parcel/storefront", "cloneUrl": "https://forge…/small-parcel/storefront.git", "productionBranch": "main", "buildCommand": "node --test", "port": 8788 }], "forge": { "pushSecretFile": "…", "tokenFile": "…" }, "forwarder": { "url": "https://…/v1/webhooks/cloudflare", "secretFile": "…" }, "dir": "/var/lib/twin-workers" }`.

It keeps real time: a build's timestamps are already in the past when a world-time server reads them.
