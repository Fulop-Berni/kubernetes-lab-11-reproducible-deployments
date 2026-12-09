locals {
  name = var.name_prefix

  labels = {
    "app.kubernetes.io/part-of"    = "cqrs-restate"
    "app.kubernetes.io/managed-by" = "Terraform"
  }

  # CloudNativePG generates <cluster>-app for the services and
  # <cluster>-superuser for the db-init Job. An external database names its own
  # application secret instead.
  pg_app_secret       = var.database_connection_secret != "" ? var.database_connection_secret : "${local.name}-pg-app"
  pg_superuser_secret = "${local.name}-pg-superuser"

  restate_persistent = var.restate.persistence_enabled || var.restate.existing_claim != ""
  restate_claim      = var.restate.existing_claim != "" ? var.restate.existing_claim : "${local.name}-data"

  # Pull secrets for the application pods. The variable may be set to null (a
  # tfvars file can do that) and dynamic for_each rejects null, so normalise it
  # once. An empty list means the pods inherit the ServiceAccount's secrets,
  # which is what Kubernetes does when the field is omitted.
  image_pull_secrets = var.image_pull_secrets == null ? [] : var.image_pull_secrets

  # The five services with their object names and the upstream URLs derived
  # from var.services (ORDER_SERVICE_URL, CUSTOMER_SERVICE_URL, ...).
  services = {
    for key, svc in var.services : key => merge(svc, {
      deployment = "${local.name}-${key}-service"
      upstream_env = [for upstream in svc.upstreams : {
        name  = "${upper(replace(upstream, "-", "_"))}_SERVICE_URL"
        value = "http://${local.name}-${upstream}-service:${var.services[upstream].port}"
      }]
    })
  }
}

check "external_database_secret" {
  assert {
    condition     = var.postgres.enabled || var.database_connection_secret != ""
    error_message = "postgres.enabled = false requires database_connection_secret (username, password, host, port)."
  }
}

resource "kubernetes_namespace_v1" "this" {
  count = var.create_namespace ? 1 : 0

  metadata {
    name   = var.namespace
    labels = local.labels
  }
}

# ---------------------------------------------------------------------------
# Restate server: the durable execution runtime. One process replaces the
# broker *and* the publisher/consumer plumbing.
#   8080  ingress - what the HTTP APIs call and answer through
#   9070  admin   - deployment registration, CLI and the web UI
# ---------------------------------------------------------------------------

resource "kubernetes_persistent_volume_claim_v1" "restate" {
  count = local.restate_persistent && var.restate.existing_claim == "" ? 1 : 0

  metadata {
    name      = local.restate_claim
    namespace = var.namespace
    labels    = merge(local.labels, { "app.kubernetes.io/name" = "${local.name}-server" })
  }

  spec {
    access_modes       = ["ReadWriteOnce"]
    storage_class_name = var.restate.storage_class

    resources {
      requests = {
        storage = var.restate.storage_size
      }
    }
  }

  # local-path is WaitForFirstConsumer: the claim binds only once the Restate
  # pod mounts it, so waiting for the bind here would deadlock the apply.
  wait_until_bound = false

  depends_on = [kubernetes_namespace_v1.this]
}

resource "kubernetes_deployment_v1" "restate" {
  metadata {
    name      = "${local.name}-server"
    namespace = var.namespace
    labels = merge(local.labels, {
      "app.kubernetes.io/name"      = "${local.name}-server"
      "app.kubernetes.io/component" = "runtime"
    })
  }

  spec {
    replicas = 1

    # One journal on one PVC: a rolling update would have two processes on it.
    strategy {
      type = "Recreate"
    }

    selector {
      match_labels = {
        "app.kubernetes.io/name" = "${local.name}-server"
      }
    }

    template {
      metadata {
        labels = merge(local.labels, {
          "app.kubernetes.io/name"      = "${local.name}-server"
          "app.kubernetes.io/component" = "runtime"
        })
      }

      spec {
        dynamic "image_pull_secrets" {
          for_each = local.image_pull_secrets
          content {
            name = image_pull_secrets.value
          }
        }

        container {
          name  = "restate"
          image = "${var.restate_image.repository}:${var.restate_image.tag}"

          env {
            name  = "RESTATE_NODE_NAME"
            value = "${local.name}-1"
          }
          env {
            name  = "RESTATE_LOG_FILTER"
            value = var.restate.log_filter
          }
          # Restate reserves 2 GiB for RocksDB by default, enough to OOM a small
          # pod. Budget ~40% of the 1 GiB limit instead; do not shrink the limit.
          env {
            name  = "RESTATE_ROCKSDB_TOTAL_MEMORY_SIZE"
            value = var.restate.rocksdb_memory_size
          }

          port {
            name           = "ingress"
            container_port = 8080
          }
          port {
            name           = "admin"
            container_port = 9070
          }

          volume_mount {
            name       = "data"
            mount_path = "/restate-data"
          }

          startup_probe {
            http_get {
              path = "/health"
              port = "admin"
            }
            period_seconds    = 3
            timeout_seconds   = 3
            failure_threshold = 60
          }
          readiness_probe {
            http_get {
              path = "/health"
              port = "admin"
            }
            period_seconds  = 10
            timeout_seconds = 3
          }
          liveness_probe {
            http_get {
              path = "/health"
              port = "admin"
            }
            period_seconds    = 20
            timeout_seconds   = 3
            failure_threshold = 5
          }

          resources {
            requests = {
              cpu    = var.restate.cpu_request
              memory = var.restate.memory_request
            }
            limits = {
              cpu    = var.restate.cpu_limit
              memory = var.restate.memory_limit
            }
          }
        }

        volume {
          name = "data"

          dynamic "persistent_volume_claim" {
            for_each = local.restate_persistent ? [1] : []
            content {
              claim_name = local.restate_claim
            }
          }

          dynamic "empty_dir" {
            for_each = local.restate_persistent ? [] : [1]
            content {}
          }
        }
      }
    }
  }

  depends_on = [kubernetes_namespace_v1.this]
}

resource "kubernetes_service_v1" "restate" {
  metadata {
    name      = "${local.name}-server"
    namespace = var.namespace
    labels    = merge(local.labels, { "app.kubernetes.io/name" = "${local.name}-server" })
  }

  spec {
    selector = {
      "app.kubernetes.io/name" = "${local.name}-server"
    }

    port {
      name        = "ingress"
      port        = 8080
      target_port = "ingress"
    }
    port {
      name        = "admin"
      port        = 9070
      target_port = "admin"
    }
  }

  depends_on = [kubernetes_namespace_v1.this]
}

# ---------------------------------------------------------------------------
# Jobs
# ---------------------------------------------------------------------------

resource "kubernetes_job_v1" "db_init" {
  count = var.postgres.enabled && var.db_init.enabled ? 1 : 0

  metadata {
    # Hash-suffixed: a Job pod template is immutable, so a changed database
    # list, image or pull-secret list creates a new Job instead of an impossible
    # update.
    name      = "${local.name}-db-init-${substr(sha1(jsonencode([var.db_init.databases, var.db_init_image, var.postgres.bootstrap_owner, local.image_pull_secrets])), 0, 8)}"
    namespace = var.namespace
    labels    = merge(local.labels, { "app.kubernetes.io/name" = "${local.name}-db-init" })
  }

  spec {
    backoff_limit              = 10
    active_deadline_seconds    = 600
    ttl_seconds_after_finished = 3600

    template {
      metadata {
        labels = merge(local.labels, { "app.kubernetes.io/name" = "${local.name}-db-init" })
      }

      spec {
        restart_policy = "OnFailure"

        dynamic "image_pull_secrets" {
          for_each = local.image_pull_secrets
          content {
            name = image_pull_secrets.value
          }
        }

        container {
          name  = "create-databases"
          image = "${var.db_init_image.repository}:${var.db_init_image.tag}"

          env {
            name  = "PGHOST"
            value = "${local.name}-pg-rw"
          }
          env {
            name  = "PGDATABASE"
            value = "postgres"
          }
          env {
            name = "PGUSER"
            value_from {
              secret_key_ref {
                name = local.pg_superuser_secret
                key  = "username"
              }
            }
          }
          env {
            name = "PGPASSWORD"
            value_from {
              secret_key_ref {
                name = local.pg_superuser_secret
                key  = "password"
              }
            }
          }

          command = ["/bin/sh", "-c"]

          args = [<<-EOT
            set -eu
            until pg_isready -q; do echo "waiting for $PGHOST..."; sleep 2; done

            for db in ${join(" ", var.db_init.databases)}; do
              if [ "$(psql -d postgres -tAc "select 1 from pg_database where datname = '$db'")" = "1" ]; then
                echo "$db already exists"
              else
                echo "creating $db"
                createdb -O ${var.postgres.bootstrap_owner} "$db"
              fi
            done
          EOT
          ]

          resources {
            requests = {
              cpu    = "10m"
              memory = "32Mi"
            }
            limits = {
              cpu    = "100m"
              memory = "96Mi"
            }
          }
        }
      }
    }
  }

  depends_on = [kubernetes_namespace_v1.this]
}

resource "kubernetes_job_v1" "register" {
  count = var.restate.registration_enabled ? 1 : 0

  metadata {
    name      = "${local.name}-register-${substr(sha1(jsonencode([[for key in sort(keys(var.services)) : "${key}:${var.services[key].restate_port}"], local.image_pull_secrets])), 0, 8)}"
    namespace = var.namespace
    labels    = merge(local.labels, { "app.kubernetes.io/name" = "${local.name}-register" })
  }

  spec {
    backoff_limit              = 30
    active_deadline_seconds    = 900
    ttl_seconds_after_finished = 3600

    template {
      metadata {
        labels = merge(local.labels, { "app.kubernetes.io/name" = "${local.name}-register" })
      }

      spec {
        restart_policy = "OnFailure"

        dynamic "image_pull_secrets" {
          for_each = local.image_pull_secrets
          content {
            name = image_pull_secrets.value
          }
        }

        container {
          name  = "register"
          image = "${var.register_image.repository}:${var.register_image.tag}"

          env {
            name  = "ADMIN_URL"
            value = "http://${local.name}-server:9070"
          }
          env {
            name  = "DEPLOYMENTS"
            value = join(" ", [for key in sort(keys(var.services)) : "http://${local.name}-${key}-service:${var.services[key].restate_port}"])
          }

          command = ["/bin/sh", "-c"]

          args = [<<-EOT
            set -eu
            until curl -sf "$ADMIN_URL/health" >/dev/null 2>&1; do
              echo "waiting for the restate admin API..."
              sleep 2
            done

            for uri in $DEPLOYMENTS; do
              echo "registering $uri"
              # Idempotent: re-registering the same URI is a no-op.
              curl -sS -X POST "$ADMIN_URL/deployments" \
                -H 'content-type: application/json' \
                -d "{\"uri\":\"$uri\",\"use_http_11\":true}" >/dev/null
            done
            echo "all deployments registered"
          EOT
          ]

          resources {
            requests = {
              cpu    = "10m"
              memory = "16Mi"
            }
            limits = {
              cpu    = "50m"
              memory = "64Mi"
            }
          }
        }
      }
    }
  }

  depends_on = [kubernetes_namespace_v1.this]
}
