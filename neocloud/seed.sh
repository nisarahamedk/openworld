#!/bin/bash
# Seed Small Parcel into a world that runs The Fake Company's tools (Forgejo, Mattermost, Keycloak), then start its
# namespace (neocloud.yaml). Small Parcel has never heard of OpenFactory: nothing here names it.
#   KUBECONFIG=<the company cluster> neocloud/seed.sh VM_IMAGE [PULL_SECRET]
# People: sam (runs the company's infrastructure, an admin everywhere) and kit (an engineer). Their password is the
# world's persona password (Secret company/personas). Idempotent.
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd)
image=${1:?VM_IMAGE} secret=${2:-}
FORGE=${FORGE_URL:-https://demo-code.openfactoryhq.dev}
CHAT=${CHAT_URL:-https://demo-chat.openfactoryhq.dev}
KC=${KC_URL:-https://demo-sso.openfactoryhq.dev}
ORG=small-parcel
PW=$(kubectl -n company get secret personas -o json | jq -r '.data | to_entries[0].value' | base64 -d)
quiet() { "$@" >/dev/null 2>&1 || true; }
rnd() { openssl rand -hex 24; }
people="sam:Sam Okafor:sam@small-parcel.example
kit:Kit Laine:kit@small-parcel.example"

# Forgejo: the org, its people, the storefront repo with CI.
fj() { kubectl -n forge exec deploy/forgejo -- forgejo admin "$@"; }
while IFS=: read -r login name email; do
  quiet fj user create --username "$login" --email "$email" --password "$PW" --must-change-password=false
done <<< "$people"
basic() { curl -sS -u "sam:$PW" -H 'content-type: application/json' "$@"; }
quiet basic -X POST "$FORGE/api/v1/orgs" -d "{\"username\":\"$ORG\",\"full_name\":\"Small Parcel\",\"visibility\":\"private\"}"
owners=$(basic "$FORGE/api/v1/orgs/$ORG/teams" | jq -r '.[] | select(.name=="Owners") | .id')
quiet basic -X PUT "$FORGE/api/v1/teams/$owners/members/kit"
if ! basic -f "$FORGE/api/v1/repos/$ORG/storefront" >/dev/null 2>&1; then
  basic -X POST "$FORGE/api/v1/orgs/$ORG/repos" -d '{"name":"storefront","private":true,"default_branch":"main"}' >/dev/null
  w=$(mktemp -d); cp -r "$here/storefront/." "$w/"
  git -C "$w" init -q -b main && git -C "$w" add -A
  git -C "$w" -c user.name="Sam Okafor" -c user.email=sam@small-parcel.example commit -qm "Storefront: catalog, checkout with shipping by weight"
  git -C "$w" push -q "https://sam:$(printf %s "$PW" | jq -sRr @uri)@${FORGE#https://}/$ORG/storefront.git" main
  rm -rf "$w"
fi
# main takes changes by pull request with green CI, as the company's own rule.
quiet basic -X POST "$FORGE/api/v1/repos/$ORG/storefront/branch_protections" \
  -d '{"rule_name":"main","enable_status_check":true,"status_check_contexts":["ci / test (push)"],"enable_push":false}'

# The Workers twin's secrets: Forgejo's push secret, a read token to clone, the forwarder's secret.
if ! kubectl get ns neocloud >/dev/null 2>&1; then kubectl create ns neocloud >/dev/null; fi
if ! kubectl -n neocloud get secret workers >/dev/null 2>&1; then
  push=$(rnd) fwd=$(rnd)
  tok=$(basic -X POST "$FORGE/api/v1/users/sam/tokens" -d "{\"name\":\"workers-builds-$(date +%s)\",\"scopes\":[\"read:repository\"]}" | jq -r .sha1)
  cfg=$(jq -n --arg forge "$FORGE" '{workers:[{name:"storefront",repo:"small-parcel/storefront",cloneUrl:($forge+"/small-parcel/storefront.git"),productionBranch:"main",buildCommand:"node --test",port:8788}],
    forge:{pushSecretFile:"/etc/twin/push-secret",tokenFile:"/etc/twin/clone-token"},
    forwarder:{url:null,secretFile:"/etc/twin/forwarder-secret"},dir:"/var/lib/twin-workers"}')
  kubectl -n neocloud create secret generic workers --from-literal=push-secret="$push" --from-literal=clone-token="$tok" \
    --from-literal=forwarder-secret="$fwd" --from-literal=workers.json="$cfg" >/dev/null
fi
# Workers Builds is connected to the repo: a push webhook to the twin.
push=$(kubectl -n neocloud get secret workers -o jsonpath='{.data.push-secret}' | base64 -d)
if ! basic "$FORGE/api/v1/repos/$ORG/storefront/hooks" | jq -e '.[] | select(.config.url | test("workers.neocloud"))' >/dev/null; then
  basic -X POST "$FORGE/api/v1/repos/$ORG/storefront/hooks" -d "$(jq -n --arg s "$push" \
    '{type:"forgejo",active:true,events:["push"],config:{url:"http://workers.neocloud.svc.cluster.local:8787/forgejo",content_type:"json",secret:$s}}')" >/dev/null
fi
kubectl -n neocloud create configmap workers-src --dry-run=client -o yaml \
  $(for f in "$here"/../twins/workers/src/*.ts "$here"/../twins/workers/package.json "$here"/../twins/workers/package-lock.json; do printf -- '--from-file=%s ' "$f"; done) \
  | kubectl apply -f - >/dev/null
kubectl -n neocloud get secret postgres >/dev/null 2>&1 || kubectl -n neocloud create secret generic postgres --from-literal=password="$(rnd)" >/dev/null
if ! kubectl -n neocloud get secret storage >/dev/null 2>&1; then
  sec=$(rnd)
  kubectl -n neocloud create secret generic storage --from-literal=id=small-parcel --from-literal=secret="$sec" \
    --from-literal=s3.json="$(jq -n --arg s "$sec" '{identities:[{name:"small-parcel",credentials:[{accessKey:"small-parcel",secretKey:$s}],actions:["Admin","Read","Write","List","Tagging"]}]}')" >/dev/null
fi

# Mattermost: the team and its people (mmctl local mode in the pod).
mm() { kubectl -n company exec deploy/mattermost -- mmctl --local "$@"; }
quiet mm team create --name "$ORG" --display-name "Small Parcel"
while IFS=: read -r login name email; do
  quiet mm user create --username "$login" --email "$email" --password "$PW" --firstname "${name%% *}" --lastname "${name#* }"
  quiet mm team users add "$ORG" "$login"
done <<< "$people"
quiet mm channel create --team "$ORG" --name engineering --display-name Engineering
quiet mm channel users add "$ORG:engineering" sam kit
quiet mm roles system-admin sam   # Sam administers Small Parcel's tools; bots need a system admin to make them

# Keycloak: Small Parcel's sign-in (realm small-parcel), Sam its admin.
APW=$(kubectl -n company get secret keycloak-admin -o jsonpath='{.data.password}' | base64 -d)
T=$(curl -sS "$KC/realms/master/protocol/openid-connect/token" -d grant_type=password -d client_id=admin-cli -d username=kc-admin --data-urlencode "password=$APW" | jq -r .access_token)
kc() { curl -sS -o /dev/null -H "Authorization: Bearer $T" -H 'content-type: application/json' "$@"; }
kc -X POST "$KC/admin/realms" -d '{"realm":"small-parcel","displayName":"Small Parcel","enabled":true,"loginWithEmailAllowed":true}'
while IFS=: read -r login name email; do
  kc -X POST "$KC/admin/realms/small-parcel/users" -d "$(jq -n --arg u "$login" --arg f "${name%% *}" --arg l "${name#* }" --arg e "$email" --arg p "$PW" \
    '{username:$u,firstName:$f,lastName:$l,email:$e,emailVerified:true,enabled:true,credentials:[{type:"password",value:$p,temporary:false}]}')"
done <<< "$people"
uid=$(curl -sS -H "Authorization: Bearer $T" "$KC/admin/realms/small-parcel/users?username=sam&exact=true" | jq -r '.[0].id')
rmc=$(curl -sS -H "Authorization: Bearer $T" "$KC/admin/realms/small-parcel/clients?clientId=realm-management" | jq -r '.[0].id')
role=$(curl -sS -H "Authorization: Bearer $T" "$KC/admin/realms/small-parcel/clients/$rmc/roles/realm-admin")
kc -X POST "$KC/admin/realms/small-parcel/users/$uid/role-mappings/clients/$rmc" -d "[$role]"

# The namespace: managed Postgres, storage, the Workers twin, the VM.
y=$(sed "s#image: IMAGE#image: $image#" "$here/neocloud.yaml")
if [ -n "$secret" ]; then y=$(echo "$y" | sed "s#PULL_SECRET#$secret#"); else y=$(echo "$y" | grep -v PULL_SECRET); fi
echo "$y" | kubectl apply -f - >/dev/null
for s in postgres storage workers vm; do kubectl -n neocloud rollout status "statefulset/$s" --timeout=15m >/dev/null; done
echo "small-parcel seeded: $FORGE/$ORG/storefront, live storefront at workers.neocloud:8788"
