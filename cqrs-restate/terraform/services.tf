# The five microservices. Each pod serves the HTTP API (port) and the Restate
# endpoint (restate_port); all five run from one image, the entry point is
# chosen with command.
resource "kubernetes_deployment_v1" "service" {
  for_each = local.services

  metadata {
    name      = each.value.deployment
    namespace = var.namespace
    labels = merge(local.labels, {
      "app.kubernetes.io/name"      = each.value.deployment
      "app.kubernetes.io/component" = each.value.component
    })
  }

  spec {
    replicas = 1

    # The tenant namespace has a hard CPU-limit quota and all pods are already
    # at it, so a surging rollout can never schedule the new pod.
    strategy {
      type = "RollingUpdate"

      rolling_update {
        max_surge       = "0"
        max_unavailable = "1"
      }
    }

    selector {
      match_labels = {
        "app.kubernetes.io/name" = each.value.deployment
      }
    }

    template {
      metadata {
        labels = merge(local.labels, {
          "app.kubernetes.io/name"      = each.value.deployment
          "app.kubernetes.io/component" = each.value.component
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
          name    = "${each.key}-service"
          image   = "${var.service_image.repository}:${var.service_image.tag}"
          command = ["bun", "run", each.value.entrypoint]

          # Credentials come from the CloudNativePG generated secret.
          env {
            name = "PG_USER"
            value_from {
              secret_key_ref {
                name = local.pg_app_secret
                key  = "username"
              }
            }
          }
          env {
            name = "PG_PASSWORD"
            value_from {
              secret_key_ref {
                name = local.pg_app_secret
                key  = "password"
              }
            }
          }
          env {
            name = "PG_HOST"
            value_from {
              secret_key_ref {
                name = local.pg_app_secret
                key  = "host"
              }
            }
          }
          env {
            name = "PG_PORT"
            value_from {
              secret_key_ref {
                name = local.pg_app_secret
                key  = "port"
              }
            }
          }
          env {
            name  = "DATABASE_URL"
            value = "postgresql://$(PG_USER):$(PG_PASSWORD)@$(PG_HOST):$(PG_PORT)/${each.value.database}"
          }

          # Restate: the ingress for commands, the admin API for registration.
          env {
            name  = "RESTATE_INGRESS_URL"
            value = "http://${local.name}-server:8080"
          }
          env {
            name  = "RESTATE_ADMIN_URL"
            value = "http://${local.name}-server:9070"
          }
          env {
            name  = "RESTATE_PORT"
            value = tostring(each.value.restate_port)
          }
          # How the runtime reaches this pod's endpoint.
          env {
            name  = "RESTATE_DEPLOYMENT_URI"
            value = "http://${each.value.deployment}:${each.value.restate_port}"
          }
          env {
            name  = "PORT"
            value = tostring(each.value.port)
          }

          dynamic "env" {
            for_each = each.value.upstream_env
            content {
              name  = env.value.name
              value = env.value.value
            }
          }

          port {
            name           = "http"
            container_port = each.value.port
          }
          port {
            name           = "restate"
            container_port = each.value.restate_port
          }

          startup_probe {
            http_get {
              path = "/health"
              port = "http"
            }
            period_seconds    = 3
            failure_threshold = 40
          }
          readiness_probe {
            http_get {
              path = "/health"
              port = "http"
            }
            period_seconds = 5
          }
          liveness_probe {
            http_get {
              path = "/health"
              port = "http"
            }
            period_seconds = 20
          }

          resources {
            requests = {
              cpu    = each.value.cpu_request
              memory = each.value.memory_request
            }
            limits = {
              cpu    = each.value.cpu_limit
              memory = each.value.memory_limit
            }
          }
        }
      }
    }
  }

  depends_on = [kubernetes_namespace_v1.this]
}

resource "kubernetes_service_v1" "service" {
  for_each = local.services

  metadata {
    name      = each.value.deployment
    namespace = var.namespace
    labels    = merge(local.labels, { "app.kubernetes.io/name" = each.value.deployment })
  }

  spec {
    selector = {
      "app.kubernetes.io/name" = each.value.deployment
    }

    port {
      name        = "http"
      port        = each.value.port
      target_port = "http"
    }
    port {
      name        = "restate"
      port        = each.value.restate_port
      target_port = "restate"
    }
  }

  depends_on = [kubernetes_namespace_v1.this]
}
