# Small Parcel: a neocloud company

A second company in The Fake Company's world, for slopmachines scene 2a (`docs/design/scenes.md`): a small shop whose
product is one Cloudflare Worker, with managed Postgres and R2. It shares the world's Forgejo, Mattermost and
Keycloak, each with its own org, team and realm.

| Piece | Where | Stands in for |
|---|---|---|
| `small-parcel/storefront` | Forgejo, CI in Forgejo Actions (`node --test`), `main` protected by green CI | the product repo |
| `workers` | namespace `neocloud`, [twins/workers](../twins/workers) | Workers Builds and the live Worker (`workers.neocloud:8788`) |
| `postgres` | namespace `neocloud`, real time | a managed Postgres |
| `storage` | namespace `neocloud`, SeaweedFS (S3 API), real time | R2 |
| `vm` | namespace `neocloud`, the world laptop's image: Docker and Compose on world time | the one VM the company runs its tools on |
| team `small-parcel`, realm `small-parcel` | Mattermost, Keycloak | the company's chat and sign-in |

People: `sam` (runs the infrastructure, admin of the org, team and realm) and `kit` (an engineer), with the world's
persona password. Nothing here names OpenFactory: installing it is the scene.

```bash
KUBECONFIG=<the company cluster> neocloud/seed.sh <world laptop image> [<pull secret in namespace neocloud>]
kubectl -n neocloud exec -it vm-0 -- bash                     # a terminal on the VM
kubectl -n neocloud exec vm-0 -- worldtime advance 24h        # the VM's containers run a day ahead
```

The twin starts with no forwarder (`forwarder.url: null` in Secret `neocloud/workers`): wiring Workers Builds' events
to a webhook is the org's own step, made in the scene.
