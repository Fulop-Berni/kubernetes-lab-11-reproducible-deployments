# cqrs-restate on Terraform

The same stack as [`../k8s/`](../k8s/) and [`../helm/`](../helm/), expressed as
`kubernetes` provider resources: the CloudNativePG cluster, the db-init and
registration Jobs, the Restate server, the five services and the frontend, and
the two Ingresses.

```
terraform.tfvars    values for the course cluster
variables.tf        every input, with the same defaults as helm/values.yaml
versions.tf         Terraform/provider pins and the kubernetes provider config
main.tf             locals, namespace, Restate server, db-init + register Jobs
postgres.tf         the CloudNativePG Cluster (kubernetes_manifest, it is a CRD)
services.tf         five Deployments + Services, driven by var.services
frontend.tf         the UI, its nginx proxy and the wait-for-backends init
ingress.tf          the application and Restate-UI Ingresses
outputs.tf          URLs, object names and the command to watch the rollout
```

## Prerequisites

- Terraform >= 1.6 and the `kubernetes` provider (downloaded by `terraform init`)
- the CloudNativePG operator and its `postgresql.cnpg.io/v1` CRD
- an ingress controller (the defaults target Traefik)
- a pull secret *only if* your registry needs credentials: `image_pull_secrets`
  defaults to `[]`, so the pods inherit the ServiceAccount's secrets

## Use

```bash
terraform init
terraform fmt -check
terraform validate
terraform plan
terraform apply
```

Then open the URL from `terraform output app_url` and the Restate UI from
`terraform output restate_ui_url`. `terraform output check_pods` watches the
pods come up.

Destroy with `terraform destroy`. That deletes the CloudNativePG `Cluster` and
the Restate journal PVC. CloudNativePG's default `retentionPolicy: retain` keeps
the Postgres instance volumes, so remove those by hand for a clean slate.

## How it maps to the manifests

| Manifest | Terraform |
| --- | --- |
| `01-postgres.yaml` | `kubernetes_manifest.postgres_cluster` in `postgres.tf` |
| `02-db-init.yaml` | `kubernetes_job_v1.db_init` |
| `03-restate.yaml` | `kubernetes_persistent_volume_claim_v1.restate`, `kubernetes_deployment_v1.restate`, `kubernetes_service_v1.restate` |
| `04-restate-register.yaml` | `kubernetes_job_v1.register` |
| `05..09-*-service.yaml` | `kubernetes_deployment_v1.service`, `kubernetes_service_v1.service` (`for_each` over `var.services`) |
| `10-frontend.yaml` | `kubernetes_deployment_v1.frontend`, `kubernetes_service_v1.frontend` |
| `11-ingress.yaml` | `kubernetes_ingress_v1.app`, `kubernetes_ingress_v1.restate_ui` |

## What is configurable

Everything in `variables.tf`; `terraform.tfvars` only sets what differs from
the defaults:

- `namespace`, `create_namespace`, `name_prefix`, `kubeconfig_path`, `kube_context`
- `image_pull_secrets` - empty by default; `null` is accepted and means the
  same, so a tfvars file can turn it off. An empty list omits the field from
  every pod (the ServiceAccount's secrets still apply).
- `service_image`, `frontend_image`, `restate_image`, `db_init_image`,
  `register_image` (repository/tag/pull policy)
- `postgres` (instances, storage, bootstrap database, resources, external secret)
- `db_init.databases`
- `restate` (RocksDB budget, persistence, resources, registration toggle)
- `services` - a map: adding an entry creates a Deployment, a Service and a
  Restate registration URL. `upstreams` are exported as `<NAME>_SERVICE_URL`
  using the upstream's port from the same map.
- `frontend`, `ingress`

Same defaults as the chart, so `terraform apply` and
`helm install cqrs-restate ../helm` deploy the same objects with the same names.

## Behaviour worth knowing

- The Jobs are named with a hash of their inputs
  (`cqrs-restate-db-init-<hash>`): a Job pod template is immutable, so a
  changed database list or image produces a new Job instead of an impossible
  in-place update. Completed Jobs are removed after an hour
  (`ttl_seconds_after_finished`).
- The Restate PVC is created with `wait_until_bound = false` because
  `local-path` binds on first consumer; waiting would deadlock the apply before
  the pod exists.
- The Restate Deployment is `Recreate` with one PVC. Two replicas would fight
  over the same journal.
- Services roll with `max_surge = "0"` for the tenant CPU quota, exactly like the
  manifests.
- No state backend is configured: Terraform keeps `terraform.tfstate` locally in
  this directory. See `.gitignore`.
