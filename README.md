# openworld

A world where software runs for simulated months: real, unmodified services on
one shared, skippable clock, with fake providers (like a fake Adyen) living on
that clock too.

| Path | What it is |
|---|---|
| [`engine/gvisor`](engine/gvisor) | Time engine on gVisor: skip idle time, fork whole worlds, no KVM needed (spike, with results) |
| [`twins/adyen`](twins/adyen) | Fake Adyen: payments, captures, refunds, disputes, signed webhooks, on world time |
| [`twins/workers`](twins/workers) | Cloudflare Workers: Workers Builds on push, workerd serving the live version, build events through a forwarder |
| [`neocloud`](neocloud) | Small Parcel, a second company in the world: its storefront Worker, managed Postgres, storage and one VM (scene 2a) |
