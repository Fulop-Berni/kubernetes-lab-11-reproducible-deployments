# Input variables. Defaults mirror helm/values.yaml and ../k8s/; terraform.tfvars
# holds the values for the course cluster.

variable "kubeconfig_path" {
  description = "Path to the kubeconfig; \"~/...\" is expanded. Set it explicitly when the plan includes kubernetes_manifest, which cannot use the implicit loading rules. A tenant kubeconfig works because provisioning grants the ServiceAccount read-only get/list on customresourcedefinitions (ClusterRole sapi-tenant-crd-reader). Null tries the defaults."
  type        = string
  default     = "~/.kube/config"
}

variable "kube_context" {
  description = "Kubeconfig context to use. Null uses the current context."
  type        = string
  default     = null
}

variable "namespace" {
  description = "Namespace to deploy into. The course tenant namespaces already exist."
  type        = string
  default     = "default"
}

variable "create_namespace" {
  description = "Create the namespace. Leave false for the provisioned tenant namespaces."
  type        = bool
  default     = false
}

variable "name_prefix" {
  description = "Prefix for every object. The manifests use cqrs-restate-*."
  type        = string
  default     = "cqrs-restate"

  validation {
    condition     = can(regex("^[a-z0-9]([-a-z0-9]*[a-z0-9])?$", var.name_prefix))
    error_message = "name_prefix must be a lowercase RFC 1123 name."
  }
}

variable "image_pull_secrets" {
  description = "Pull secrets for the application pods. Empty means the pods inherit the namespace's ServiceAccount secrets (and the images must be anonymously pullable). The course registry needs [\"lighthouse-registry\"]."
  type        = list(string)
  nullable    = true
  default     = []
}

variable "service_image" {
  description = "Image for the five microservices. One image, five entry points."
  type = object({
    repository  = optional(string, "lighthouse.tohka.us/example-projects/lab10-cqrs-restate-service")
    tag         = optional(string, "0.2")
    pull_policy = optional(string, "Always")
  })
  default = {}
}

variable "frontend_image" {
  description = "Image for the UI and its nginx proxy."
  type = object({
    repository  = optional(string, "lighthouse.tohka.us/example-projects/lab10-cqrs-restate-frontend")
    tag         = optional(string, "0.1")
    pull_policy = optional(string, "Always")
  })
  default = {}
}

variable "restate_image" {
  description = "Restate server image."
  type = object({
    repository  = optional(string, "docker.restate.dev/restatedev/restate")
    tag         = optional(string, "1.8.1-hotfix.3")
    pull_policy = optional(string, "IfNotPresent")
  })
  default = {}
}

variable "db_init_image" {
  description = "Image for the database-creation Job (needs psql)."
  type = object({
    repository  = optional(string, "postgres")
    tag         = optional(string, "18-alpine")
    pull_policy = optional(string, "IfNotPresent")
  })
  default = {}
}

variable "register_image" {
  description = "Image for the Restate registration Job (needs curl)."
  type = object({
    repository  = optional(string, "curlimages/curl")
    tag         = optional(string, "8.11.1")
    pull_policy = optional(string, "IfNotPresent")
  })
  default = {}
}

variable "database_connection_secret" {
  description = "Secret with username, password, host and port for an external Postgres. Required when postgres.enabled is false."
  type        = string
  default     = ""
}

variable "postgres" {
  description = "CloudNativePG cluster. Requires the operator and its postgresql.cnpg.io/v1 CRD."
  type = object({
    enabled                 = optional(bool, true)
    instances               = optional(number, 1)
    storage_size            = optional(string, "2Gi")
    storage_class           = optional(string, "local-path")
    bootstrap_database      = optional(string, "app")
    bootstrap_owner         = optional(string, "app")
    enable_superuser_access = optional(bool, true)
    max_connections         = optional(string, "100")
    shared_buffers          = optional(string, "128MB")
    cpu_request             = optional(string, "50m")
    memory_request          = optional(string, "128Mi")
    cpu_limit               = optional(string, "500m")
    memory_limit            = optional(string, "512Mi")
  })
  default = {}
}

variable "db_init" {
  description = "One database per service, created before the services start."
  type = object({
    enabled = optional(bool, true)
    databases = optional(list(string), [
      "orders_db",
      "customers_db",
      "warehouse_db",
      "invoices_db",
      "order_history_db",
    ])
  })
  default = {}
}

variable "restate" {
  description = "Single-node Restate server: journal PVC, RocksDB budget and resources."
  type = object({
    log_filter           = optional(string, "restate=info")
    rocksdb_memory_size  = optional(string, "384 MiB")
    persistence_enabled  = optional(bool, true)
    storage_size         = optional(string, "1Gi")
    storage_class        = optional(string, "local-path")
    existing_claim       = optional(string, "")
    cpu_request          = optional(string, "50m")
    memory_request       = optional(string, "192Mi")
    cpu_limit            = optional(string, "400m")
    memory_limit         = optional(string, "1Gi")
    registration_enabled = optional(bool, true)
  })
  default = {}
}

variable "services" {
  description = "The five microservices. Key -> object; each creates <prefix>-<key>-service."
  type = map(object({
    port           = number
    restate_port   = number
    database       = string
    entrypoint     = string
    component      = optional(string, "backend")
    upstreams      = optional(list(string), [])
    cpu_request    = optional(string, "25m")
    memory_request = optional(string, "64Mi")
    cpu_limit      = optional(string, "150m")
    memory_limit   = optional(string, "256Mi")
  }))

  default = {
    order = {
      port         = 3101
      restate_port = 9080
      database     = "orders_db"
      entrypoint   = "services/order-service/src/index.ts"
    }
    customer = {
      port         = 3102
      restate_port = 9081
      database     = "customers_db"
      entrypoint   = "services/customer-service/src/index.ts"
    }
    warehouse = {
      port         = 3103
      restate_port = 9082
      database     = "warehouse_db"
      entrypoint   = "services/warehouse-service/src/index.ts"
    }
    invoice = {
      port         = 3104
      restate_port = 9083
      database     = "invoices_db"
      entrypoint   = "services/invoice-service/src/index.ts"
    }
    order-history = {
      port         = 3105
      restate_port = 9084
      database     = "order_history_db"
      entrypoint   = "services/order-history-service/src/index.ts"
      # Exported to this pod as <UPSTREAM>_SERVICE_URL, port taken from above.
      upstreams = ["order", "customer", "warehouse", "invoice"]
    }
  }

  validation {
    condition     = alltrue([for s in values(var.services) : s.port > 0 && s.restate_port > 0])
    error_message = "Every service needs a positive port and restate_port."
  }

  validation {
    condition     = length(distinct([for s in values(var.services) : s.port])) == length(var.services)
    error_message = "HTTP ports must be unique."
  }

  validation {
    condition     = length(distinct([for s in values(var.services) : s.restate_port])) == length(var.services)
    error_message = "Restate ports must be unique."
  }

  validation {
    condition     = alltrue(flatten([for s in values(var.services) : [for u in s.upstreams : contains(keys(var.services), u)]]))
    error_message = "Every upstream must be a key of var.services."
  }
}

variable "frontend" {
  description = "The UI and its nginx proxy."
  type = object({
    port           = optional(number, 8080)
    cpu_request    = optional(string, "10m")
    memory_request = optional(string, "32Mi")
    cpu_limit      = optional(string, "100m")
    memory_limit   = optional(string, "128Mi")
  })
  default = {}
}

variable "ingress" {
  description = "Two Ingresses: the application UI and the Restate admin UI."
  type = object({
    enabled            = optional(bool, true)
    class_name         = optional(string, "traefik")
    annotations        = optional(map(string), {})
    app_host           = optional(string, "danicqrsrestate.sapi.click")
    restate_ui_enabled = optional(bool, true)
    restate_ui_host    = optional(string, "danirestate.sapi.click")
    path               = optional(string, "/")
    path_type          = optional(string, "Prefix")
    tls_secret_name    = optional(string, "")
  })
  default = {}
}
