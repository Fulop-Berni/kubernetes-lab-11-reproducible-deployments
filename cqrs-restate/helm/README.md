# cqrs-restate Helm chart

The [`../k8s/`](../k8s/) manifests as one chart: a CloudNativePG cluster, the
db-init and Restate-registration Jobs, the single-node Restate server, the five
services and the frontend, and the two Ingresses.

Everything is derived from the release name. Installing as `cqrs-restate`
reproduces the object names in `../k8s/` (`cqrs-restate-order-service`, ...).
Install it *instead of* the raw manifests, not beside them: the names collide.

## Prerequisites

- a namespace (the course tenant namespace, e.g. `dani`)
- the CloudNativePG operator and its `postgresql.cnpg.io/v1` CRD
- an ingress controller (values default to Traefik)
- a pull secret *only if* your registry needs credentials: `imagePullSecrets`
  is empty by default, so pods fall back to the namespace's ServiceAccount

## Install

```bash
helm lint .
helm template cqrs-restate . -n dani   # render without a cluster
helm upgrade --install cqrs-restate . -n dani --create-namespace

kubectl get pods -n dani -l app.kubernetes.io/part-of=cqrs-restate -w
```

Then open the UI at `ingress.app.host` and the Restate UI at
`ingress.restateUi.host/ui/`. Change both hosts in `values.yaml` (or with
`--set ingress.app.host=...`) before deploying anywhere else.

Uninstall:

```bash
helm uninstall cqrs-restate -n dani
```

The CloudNativePG `Cluster` and the Restate PVC are deleted with the release.
The operator's default `retentionPolicy: retain` keeps the Postgres instance
volumes, so a reinstall re-attaches the old data; delete them by hand for a
clean slate. The two hook Jobs were already removed by their hook policy.

## What is configurable

| Value | Meaning |
| --- | --- |
| `imagePullSecrets` | secret names (or `{name: ...}` maps) for private images; empty by default |
| `images.*` | repository, tag and pull policy per component |
| `postgres.*` | CloudNativePG instances, storage, bootstrap database, resources |
| `dbInit.databases` | databases created before the services start |
| `restate.*` | RocksDB memory budget, persistence, resources, log filter |
| `registration.enabled` | register the five endpoints with the admin API |
| `services.<key>.*` | port, Restate port, database, entrypoint, upstreams, resources |
| `frontend.*` | port and resources |
| `ingress.*` | class, annotations, hosts, paths and optional TLS secrets |

`services` is a map: adding an entry creates a matching Deployment and Service
named `<fullname>-<key>-service`, and the registration Job picks up its Restate
port automatically. `upstreams` lists services whose HTTP port is exported to
that pod as `<NAME>_SERVICE_URL`.

To use an external Postgres instead of the operator, set
`postgres.enabled=false` and `database.connectionSecret` to a Secret holding
`username`, `password`, `host` and `port` keys. The db-init Job is skipped.

## Behaviour worth knowing

- `imagePullSecrets` is empty by default: the `imagePullSecrets` field is then
  omitted from every pod, so a cluster with no such Secret (public images, a
  registry mirror, or credentials already on the ServiceAccount) installs
  cleanly. Set it only when the registry needs auth, e.g.
  `--set imagePullSecrets[0].name=lighthouse-registry` or in a values file.
  A plain string, a `[]` from `--set`, and the usual `{name: ...}` maps are all
  normalised; an empty result emits nothing.
- `db-init` and `register` are Helm hooks (`post-install,post-upgrade`) with
  `before-hook-creation,hook-succeeded` deletion, so every upgrade re-runs them
  and leaves no completed pods behind. `db-init` polls `pg_isready`, so it
  tolerates a cluster that is still starting; `activeDeadlineSeconds` bounds it.
- The Restate Deployment uses `Recreate` and a single PVC: two replicas would
  fight over the same journal. Scaling it beyond 1 is not supported here.
- The frontend init container waits for the five backend Services to resolve.
  nginx resolves `proxy_pass` upstreams once, at startup, and refuses to start
  if one is missing.
- Services roll with `maxSurge: 0`: the course namespace has a hard CPU quota,
  so a surge pod could never be scheduled.
- The frontend's nginx config is a ConfigMap, not the copy baked into the
  image: that one hardcodes `cqrs-restate-*` upstreams and only works when the
  release is named `cqrs-restate`. The frontend pod carries a
  `checksum/nginx-conf` annotation so an upgrade that changes the config rolls
  it.
