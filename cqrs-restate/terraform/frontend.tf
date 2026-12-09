# The UI, plus an nginx reverse proxy to the five HTTP APIs.
resource "kubernetes_deployment_v1" "frontend" {
  metadata {
    name      = "${local.name}-frontend"
    namespace = var.namespace
    labels = merge(local.labels, {
      "app.kubernetes.io/name"      = "${local.name}-frontend"
      "app.kubernetes.io/component" = "frontend"
    })
  }

  spec {
    replicas = 1

    strategy {
      type = "RollingUpdate"

      rolling_update {
        max_surge       = "0"
        max_unavailable = "1"
      }
    }

    selector {
      match_labels = {
        "app.kubernetes.io/name" = "${local.name}-frontend"
      }
    }

    template {
      metadata {
        labels = merge(local.labels, {
          "app.kubernetes.io/name"      = "${local.name}-frontend"
          "app.kubernetes.io/component" = "frontend"
        })
      }

      spec {
        dynamic "image_pull_secrets" {
          for_each = local.image_pull_secrets
          content {
            name = image_pull_secrets.value
          }
        }

        # nginx resolves its proxy_pass upstreams once, at startup, and exits if
        # one is missing. Wait until every backend Service resolves, so the
        # frontend can start before (or after) the five Deployments.
        init_container {
          name  = "wait-for-backends"
          image = "${var.frontend_image.repository}:${var.frontend_image.tag}"

          command = ["/bin/sh", "-c"]

          args = [<<-EOT
            # Use the FQDN: busybox nslookup does not expand the search list the
            # way nginx's getaddrinfo does.
            ns="$(cat /var/run/secrets/kubernetes.io/serviceaccount/namespace)"
            for host in ${join(" ", [for key in sort(keys(var.services)) : "${local.name}-${key}-service"])}; do
              until nslookup "$host.$ns.svc.cluster.local" >/dev/null 2>&1; do
                echo "waiting for $host"
                sleep 2
              done
            done
          EOT
          ]
        }

        container {
          name  = "frontend"
          image = "${var.frontend_image.repository}:${var.frontend_image.tag}"

          port {
            name           = "http"
            container_port = var.frontend.port
          }

          startup_probe {
            http_get {
              path = "/healthz"
              port = "http"
            }
            period_seconds    = 3
            failure_threshold = 20
          }
          readiness_probe {
            http_get {
              path = "/healthz"
              port = "http"
            }
            period_seconds = 10
          }
          liveness_probe {
            http_get {
              path = "/healthz"
              port = "http"
            }
            period_seconds = 30
          }

          resources {
            requests = {
              cpu    = var.frontend.cpu_request
              memory = var.frontend.memory_request
            }
            limits = {
              cpu    = var.frontend.cpu_limit
              memory = var.frontend.memory_limit
            }
          }
        }
      }
    }
  }

  depends_on = [kubernetes_namespace_v1.this]
}

resource "kubernetes_service_v1" "frontend" {
  metadata {
    name      = "${local.name}-frontend"
    namespace = var.namespace
    labels    = merge(local.labels, { "app.kubernetes.io/name" = "${local.name}-frontend" })
  }

  spec {
    selector = {
      "app.kubernetes.io/name" = "${local.name}-frontend"
    }

    port {
      name        = "http"
      port        = var.frontend.port
      target_port = "http"
    }
  }

  depends_on = [kubernetes_namespace_v1.this]
}
