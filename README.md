# Kubernetes Lab 11: Reproducible Deployments

One application, three ways to deploy it. The demo is the CQRS/orders stack from
the durable-workflows lab, rebuilt on **Restate**:

- **Raw manifests** in [`cqrs-restate/k8s/`](cqrs-restate/k8s/) - what `kubectl apply` sees
- **A Helm chart** in [`cqrs-restate/helm/`](cqrs-restate/helm/) - the same objects, parameterised by `values.yaml`
- **Terraform** in [`cqrs-restate/terraform/`](cqrs-restate/terraform/) - the same objects as `kubernetes` provider resources

All three create the *same* 20 objects (21 if `create_namespace` is on) with the
same names (`cqrs-restate-*`), the same images and the same defaults. They are
alternative entry points, not layers: pick one per cluster, because applying two
of them makes the names collide.

## The application

[`cqrs-restate/`](cqrs-restate/README.md) is a five-service CQRS demo on
**Restate**: no broker, no outbox, no consumers. One durable `OrderWorkflow` saga
with compensations, Virtual Objects per aggregate, a durable promise for the
approval, and the same read model rebuilt by a workflow.

```
frontend -> nginx -> five HTTP APIs (3101-3105)
                         |
                         +-> Restate ingress :8080 ---> OrderWorkflow / Customer /
                         |                              Warehouse / Invoice /
                         |                              HistoryFeed (durable)
                         +-> CloudNativePG (five databases)
```

The five services, the saga, the event catalogue and the Restate primitives are
described in the [application README](cqrs-restate/README.md) and
[`EVENTS.md`](cqrs-restate/EVENTS.md). This README is about *shipping* it.

## What gets deployed

| Object | Count | Notes |
| --- | --- | --- |
| `postgresql.cnpg.io/v1` Cluster | 1 | CloudNativePG operator required; 2Gi on `local-path` |
| Deployments | 7 | Restate server, five services, frontend |
| Services | 7 | the five service pods expose `http` and `restate`; Restate and the frontend expose one port each |
| Jobs | 2 | `db-init` creates the five databases, `register` registers the endpoints |
| Ingresses | 2 | application UI and the Restate admin UI |
| PersistentVolumeClaim | 1 | the Restate journal (1Gi) |

Names are prefixed with `cqrs-restate` (`cqrs-restate-order-service`, ...), so
the stack stays distinct from anything else in the namespace.

## Prerequisites

Common to all three routes:

- a namespace
- the **CloudNativePG operator** and its `postgresql.cnpg.io/v1` CRD
- an ingress controller (the defaults target Traefik)
- the `lighthouse-registry` pull secret, or your own `imagePullSecrets`
- the two images built for **arm64** (the course nodes):

```bash
docker buildx build --platform linux/arm64 \
  -f cqrs-restate/docker/service.Dockerfile \
  -t lighthouse.tohka.us/example-projects/lab10-cqrs-restate-service:0.2 --push cqrs-restate
docker buildx build --platform linux/arm64 \
  -f cqrs-restate/docker/frontend.Dockerfile \
  -t lighthouse.tohka.us/example-projects/lab10-cqrs-restate-frontend:0.1 --push cqrs-restate
```

Route-specific tooling:

| Route | Needs |
| --- | --- |
| manifests | `kubectl` |
| Helm | Helm 3+ |
| Terraform | Terraform >= 1.6, `kubernetes` provider `~> 2.38` (`terraform init` downloads it) |

## Deploying

### 1. Raw manifests

```bash
cd cqrs-restate
kubectl apply -f k8s/ -n <namespace>
```

Edit the two hosts in [`k8s/11-ingress.yaml`](cqrs-restate/k8s/11-ingress.yaml)
first, and the image tags in the service Deployments if you rebuilt them. Apply
the whole directory: the frontend's init container waits for the five backend
Services, so applying only `10-frontend.yaml` leaves it stuck.

### 2. Helm

```bash
cd cqrs-restate
helm lint ./helm
helm template cqrs-restate ./helm -n <namespace>   # render without a cluster
helm upgrade --install cqrs-restate ./helm -n <namespace> --create-namespace
```

The release name drives every object name, so `cqrs-restate` reproduces the
manifest names exactly. The defaults in
[`helm/values.yaml`](cqrs-restate/helm/values.yaml) contain the course ingress
hosts (`danicqrsrestate.sapi.click`, `danirestate.sapi.click`); change them with
`--set ingress.app.host=... --set ingress.restateUi.host=...` before deploying
elsewhere.

```bash
helm uninstall cqrs-restate -n <namespace>
```

The chart is in [`helm/README.md`](cqrs-restate/helm/README.md): values,
`fullnameOverride`, external Postgres, hooks and the single-Replica Restate
constraint.

### 3. Terraform

```bash
cd cqrs-restate/terraform
terraform init
terraform fmt -check
terraform validate
terraform plan
terraform apply
```

[`terraform.tfvars`](cqrs-restate/terraform/terraform.tfvars) holds the namespace,
the two ingress hosts and the kubeconfig path. That path matters:
`kubernetes_manifest` resolves the CloudNativePG CRD with a cluster-scoped

```bash
terraform output app_url
terraform output restate_ui_url
terraform output check_pods
terraform destroy
```

The module layout, variables and the manifest-to-resource map are in
[`terraform/README.md`](cqrs-restate/terraform/README.md).

## Which route to use

| | Manifests | Helm | Terraform |
| --- | --- | --- | --- |
| Best for | reading, one-off applies | repeatable installs and upgrades | infrastructure that lives with the rest of the stack |
| Change a value | edit YAML | `values.yaml` / `--set` | `terraform.tfvars` / `-var` |
| State | none | Helm release secret | local `terraform.tfstate` (git-ignored) |
| Re-running | `kubectl apply` | `helm upgrade` | `terraform apply` |
| Drift detection | no | `helm diff` (plugin) | `terraform plan` |
| Prune removed objects | no, `kubectl delete` by hand | yes, on upgrade | yes |

Helm and Terraform share the same defaults, so the three routes deploy the same
object names and the same images. Mixing them on one cluster is the one thing to
avoid (and `kubectl apply` beside a Helm release will fight over ownership
metadata).

## Configuration worth knowing

- **Ingress hosts** - the only value that *must* change off the course cluster.
- **Image tags** - `0.2` for the services, `0.1` for the frontend; all five
  services run from one image and pick their entry point with `command:`.
- **Pull secret** - `lighthouse-registry`; replace it with your own via
  `imagePullSecrets` (Helm) or `-var` (Terraform).
- **Restate memory** - the server keeps a RocksDB cache whose default budget is
  2 GiB. Below ~600Mi it gets OOM-killed (`Exit Code 137`); the chart and
  manifests pin `RESTATE_ROCKSDB_TOTAL_MEMORY_SIZE=384 MiB` with a 1 GiB limit.
  Do not shrink the limit.
- **Persistence** - deleting the release (`helm uninstall` / `terraform destroy`)
  removes the CNPG `Cluster` and the Restate PVC. CloudNativePG's default
  `retentionPolicy: retain` keeps the Postgres instance volumes, so a reinstall
  re-attaches the old data; delete them by hand for a clean slate.

## Running locally

The same application runs without Kubernetes:

```bash
cd cqrs-restate
docker compose up --build
```

- application: <http://localhost:8090>
- Restate UI: <http://localhost:9070> (open an `OrderWorkflow` invocation and
  watch the journal as you approve)

The five services self-register with Restate on boot, and Postgres creates the
five databases from `docker/db-init.sql` on first start.

## Layout

```
README.md                    this file
cqrs-restate/
  README.md                  the application, the saga, the Restate primitives
  EVENTS.md                  event catalogue and causal map
  shared/                    db, event store, migrations, Restate helpers, ids
  services/                  order, customer, warehouse, invoice, order-history
  frontend/                  Vite + React + SWR UI
  docker/                    Dockerfiles, nginx (k8s + compose), db init
  docker-compose.yml         local stack: Postgres + Restate + services + UI
  k8s/                       raw manifests (01-postgres ... 11-ingress)
  helm/                      the chart; README.md covers values and behaviour
  terraform/                 the same objects as .tf resources; README.md maps them
```

## Verified on this checkout

- `helm lint ./helm` passes; `helm template cqrs-restate ./helm -n dani` renders
  the 20 objects above.
- `terraform fmt -check -recursive` and `terraform validate` pass with the
  committed lock file (`kubernetes` provider 2.38.0).
