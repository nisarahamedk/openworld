#!/bin/bash
# Starts the laptop's Docker and the world clock, then stays up. Logs: /var/log/dockerd.log, /var/log/worldclock.log.
set -euo pipefail
mkdir -p /var/lib/worldclock
dockerd > /var/log/dockerd.log 2>&1 &
for _ in $(seq 1 60); do docker info >/dev/null 2>&1 && break; sleep 1; done
docker info >/dev/null
/opt/tess/tesscoord -root /var/run/docker/runtime-runc/moby -discover -clock /var/lib/worldclock/offset_ns \
  -sock /run/worldclock.sock -quantum "${WORLD_QUANTUM:-60s}" -stats 5000 > /var/log/worldclock.log 2>&1 &
echo "laptop ready"
wait -n
