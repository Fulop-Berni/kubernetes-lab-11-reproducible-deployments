# CloudNativePG cluster. This is the only custom resource, so it goes through
# kubernetes_manifest (which reads the CRD schema from the cluster at plan time).
# Everything else uses the typed provider resources.
#
# computed_fields: the CNPG webhook fills spec.postgresql.parameters with the
# operator's defaults (wal_level, archive_mode, logging settings, ...). Without
# this the provider reports "new element ... has appeared" after every apply and
# wants to replace the cluster. Marking the map server-owned keeps apply clean;
# the parameters set below are still applied on create/update.
resource "kubernetes_manifest" "postgres_cluster" {
  count = var.postgres.enabled ? 1 : 0

  computed_fields = ["spec.postgresql.parameters"]

  manifest = {
    apiVersion = "postgresql.cnpg.io/v1"
    kind       = "Cluster"

    metadata = {
      name      = "${local.name}-pg"
      namespace = var.namespace
      labels    = merge(local.labels, { "app.kubernetes.io/name" = "${local.name}-pg" })
    }

    spec = {
      instances             = var.postgres.instances
      enableSuperuserAccess = var.postgres.enable_superuser_access
      primaryUpdateStrategy = "unsupervised"

      bootstrap = {
        initdb = {
          database = var.postgres.bootstrap_database
          owner    = var.postgres.bootstrap_owner
        }
      }

      storage = {
        size         = var.postgres.storage_size
        storageClass = var.postgres.storage_class
      }

      resources = {
        requests = {
          cpu    = var.postgres.cpu_request
          memory = var.postgres.memory_request
        }
        limits = {
          cpu    = var.postgres.cpu_limit
          memory = var.postgres.memory_limit
        }
      }

      postgresql = {
        parameters = {
          max_connections = var.postgres.max_connections
          shared_buffers  = var.postgres.shared_buffers
        }
      }
    }
  }

  depends_on = [kubernetes_namespace_v1.this]
}
