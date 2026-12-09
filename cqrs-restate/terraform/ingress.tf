# The application, plus the Restate UI where the lecture shows a live journal:
# the suspended workflow, the durable calls, the compensations and the retries.
resource "kubernetes_ingress_v1" "app" {
  count = var.ingress.enabled ? 1 : 0

  metadata {
    name        = local.name
    namespace   = var.namespace
    labels      = merge(local.labels, { "app.kubernetes.io/name" = "${local.name}-frontend" })
    annotations = var.ingress.annotations
  }

  spec {
    ingress_class_name = var.ingress.class_name

    dynamic "tls" {
      for_each = var.ingress.tls_secret_name != "" ? [1] : []
      content {
        hosts       = [var.ingress.app_host]
        secret_name = var.ingress.tls_secret_name
      }
    }

    rule {
      host = var.ingress.app_host

      http {
        path {
          path      = var.ingress.path
          path_type = var.ingress.path_type

          backend {
            service {
              name = "${local.name}-frontend"

              port {
                number = var.frontend.port
              }
            }
          }
        }
      }
    }
  }

  depends_on = [kubernetes_namespace_v1.this]
}

resource "kubernetes_ingress_v1" "restate_ui" {
  count = var.ingress.enabled && var.ingress.restate_ui_enabled ? 1 : 0

  metadata {
    name        = "${local.name}-ui"
    namespace   = var.namespace
    labels      = merge(local.labels, { "app.kubernetes.io/name" = "${local.name}-server" })
    annotations = var.ingress.annotations
  }

  spec {
    ingress_class_name = var.ingress.class_name

    dynamic "tls" {
      for_each = var.ingress.tls_secret_name != "" ? [1] : []
      content {
        hosts       = [var.ingress.restate_ui_host]
        secret_name = var.ingress.tls_secret_name
      }
    }

    rule {
      host = var.ingress.restate_ui_host

      http {
        path {
          path      = var.ingress.path
          path_type = var.ingress.path_type

          # The admin API and UI. Read-only for a demo; do not expose it
          # anywhere that matters - it can cancel and kill invocations.
          backend {
            service {
              name = "${local.name}-server"

              port {
                number = 9070
              }
            }
          }
        }
      }
    }
  }

  depends_on = [kubernetes_namespace_v1.this]
}
