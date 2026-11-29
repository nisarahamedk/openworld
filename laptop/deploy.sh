#!/bin/bash
# Put the world laptop in a world cluster.
#   KUBECONFIG=<the world cluster> laptop/deploy.sh IMAGE [PULL_SECRET]
# PULL_SECRET is an existing docker-registry Secret in namespace laptop that can pull IMAGE (none: a public image).
# Then:  kubectl -n laptop exec -it laptop-0 -- su - pat              a terminal on Pat's laptop
#        kubectl -n laptop port-forward laptop-0 8080:8080            the laptop's 127.0.0.1:8080 in your browser
#        kubectl -n laptop exec laptop-0 -- worldtime advance 168h    the world runs 7 days ahead
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd)
image=${1:?IMAGE} secret=${2:-}
y=$(sed "s#image: IMAGE#image: $image#" "$here/laptop.yaml")
if [ -n "$secret" ]; then y=$(echo "$y" | sed "s#PULL_SECRET#$secret#"); else y=$(echo "$y" | grep -v PULL_SECRET); fi
echo "$y" | kubectl apply -f - >/dev/null
# A StatefulSet does not replace a pod that never got ready; a new image replaces it here.
cur=$(kubectl -n laptop get pod laptop-0 -o jsonpath='{.spec.containers[0].image}' 2>/dev/null || true)
[ -z "$cur" ] || [ "$cur" = "$image" ] || kubectl -n laptop delete pod laptop-0 --wait=false >/dev/null
kubectl -n laptop rollout status statefulset/laptop --timeout=15m
kubectl -n laptop exec laptop-0 -- sh -c 'docker info --format "laptop: Docker {{.ServerVersion}}, default runtime {{.DefaultRuntime}}"; node --version; worldtime status'
