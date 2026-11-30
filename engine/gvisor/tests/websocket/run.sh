#!/usr/bin/env bash
# A long-lived connection to a peer outside the world must not hold the clock (scene 2a: a chat door's websocket
# answered the server's pings, and each pong looked like a request waiting on its reply). Requests must still hold it.
#   DEV=../../out tests/websocket/run.sh
set -uo pipefail
HERE=$(cd "$(dirname "$0")" && pwd)
DEV=${DEV:-$HERE/../../out}
PORT=${PORT:-18471}
fail=0

world() { # timeout-seconds, client args...
  local limit=$1; shift
  TESS_SKIP=1 timeout "$limit" "$DEV/runsc" --rootless --network=host do python3 "$HERE/client.py" "$@"
}

case_() { # name, peer args, limit, client mode, what passes
  local name=$1 peer=$2 limit=$3 mode=$4
  python3 "$HERE/peer.py" $peer > /tmp/tess-peer.log 2>&1 &
  local pid=$!
  sleep 0.3
  local t0 out rc
  t0=$(date +%s.%N)
  out=$(world "$limit" "$mode" "$PORT" 2>&1); rc=$?
  kill "$pid" 2>/dev/null; wait "$pid" 2>/dev/null
  printf '%-6s %5.1f s host  rc=%s  %s\n' "$name" "$(echo "$(date +%s.%N) - $t0" | bc)" "$rc" "$(echo "$out" | grep client: | tail -1)"
  [ "$rc" = 0 ] || fail=1
}

case_ ping  "ping $PORT 10" 60 ping    # a day passes while the peer pings every 10 s
case_ now   "slow $PORT 1"  60 now     # asked right after a read, answered after 1 s: no timeout
case_ later "slow $PORT 8"  60 later   # asked after a skip, answered after 8 s: no timeout
[ $fail = 0 ] && echo "all passed" || echo "FAILED"
exit $fail
