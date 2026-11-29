# World laptop

An employee laptop inside a world: Node 22 and Docker in one privileged pod. It reaches the world's tools by their
public names, the way a real laptop does. Every container its Docker starts runs on **world time**.

- Docker's default runtime is `runsc-world`: gVisor with the Tesseract time-skipping patch
  ([engine/gvisor](../engine/gvisor)), in coordinated mode (`TESS_SKIP=coord`). A sandbox never skips on its own.
- Each sandbox writes to its root filesystem on disk (`--overlay2=none`), not to gVisor's in-memory overlay, so
  `docker cp` out of a container sees what was written inside it.
- `tesscoord` runs beside Docker as a standing world. It finds every sandbox as it starts, keeps them all on one
  clock, and holds that clock (real speed) until the world asks it to run ahead.
- `worldtime advance 168h` runs every container's clock 7 days ahead, as fast as they let it, then holds.
  `worldtime status` says how far ahead the laptop is. The offset lives in `/var/lib/worldclock/offset_ns` on the
  laptop's disk, so a container started later, or a world restored later, carries on from the same world time.
- Nothing inside a container sees a flag. The programs run unchanged, and the world (not the product) moves the
  clock (scenes.md rule 3 in slopmachines).

## When the clock may skip

All of these must hold at once: every sandbox has been idle for the grace period (500 µs), no outbound TCP connection
is waiting on its peer (connecting, or written to since it was last read from: a request whose reply has not
arrived), and no TCP byte crossed any sandbox's edge for 50 ms of host time. The clock then jumps to the earliest
timer anywhere. With a 60 s quantum it rounds up to whole minutes while nobody is talking.

A peer outside the world (Forgejo, a model API) keeps real time. A request to it holds the world's clock until the
reply is read, so a 5 s client timeout never fires early.

## Use

```bash
# Build the image (context: this folder plus ../engine/gvisor/tesseract-time-skip.patch), then:
KUBECONFIG=<world cluster> ./deploy.sh <image> [<pull secret in namespace laptop>]
kubectl -n laptop exec -it laptop-0 -- su - pat                # Pat's terminal
kubectl -n laptop port-forward laptop-0 8080:8080              # the laptop's 127.0.0.1:8080 for a browser
kubectl -n laptop exec laptop-0 -- worldtime advance 168h      # the world runs 7 days ahead
```

## Measured (2026-11-29)

| Where | World | 7 days took | Polls failed |
|---|---|---|---|
| Cloud container, 4 vCPU, Docker 29 | Postgres 16; a Node 22 service polling an HTTP peer outside the world every 15 min (5 s timeout, the peer answers in 0.3 s); a 1 s interval timer | 11 min | 0 of 672 |
| The Fake Company's world laptop (ccx33) | Postgres 16; the same service polling Forgejo by its public HTTPS name (DNS, TLS, Cloudflare) | 4 min 37 s | 0 of 670 |

| The world laptop, scene 1 (slopmachines 777cc46) | `openfactory up`: server, Postgres, egress proxy and an idle dev environment | 48 min | 0 |

What sets the speed is how much work the world does per world-second, not the number of containers. Measured in a
cloud container (Docker 29, 4 vCPU), per 6 world hours: Postgres alone 11 s (24 h in 43 s); Postgres plus a
container that sleeps 5 s in a loop 12 s (about 3 ms per wake); Postgres plus a client that opens a connection and
runs one query every 5 s 57 s (about 13 ms per round, and the 50 ms TCP quiet guard is not the cost: 5 ms gave 61 s).
OpenFactory's server reads its due work from Postgres every 5 s (its waker), so 7 days are about 121,000 rounds:
the 48 minutes above. The engine is not the bottleneck; a server that waits for its next due time instead of polling
would run the same week in a few minutes.

Found on the way, and fixed in the patch:
- DNS: a datagram out now holds the clock until it is answered. A resolver sends A and AAAA queries on one socket,
  so each socket counts its unanswered datagrams. Before the fix, 1% of polls skipped a minute mid-lookup and timed out.
- `docker rm -f`: a sandbox with an open control connection was slow to exit, and Docker gave up after 10 s. While the
  world holds, the coordinator keeps no connection open, so removal takes 0.2 s.
