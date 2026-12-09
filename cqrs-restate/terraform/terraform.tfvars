# Values for the course cluster. Everything not set here falls back to the
# defaults in variables.tf, which mirror ../k8s/ and ../helm/values.yaml.

namespace   = "dani"
name_prefix = "cqrs-restate"

kubeconfig_path = "/k8s/20261016-k8s/kubeconfigs/dani.kubeconfig"
kube_context    = "dani"

ingress = {
  # Change both hosts before deploying anywhere else.
  app_host           = "danicqrsrestate.sapi.click"
  restate_ui_host    = "danirestate.sapi.click"
  restate_ui_enabled = true
}

# The tenant namespace is provisioned by scripts/30-provision-users.sh.
create_namespace = false

# Not in the course namespace - examples of the knobs:
# postgres = { instances = 2, storage_size = "5Gi" }
# restate  = { memory_limit = "2Gi", rocksdb_memory_size = "768 MiB" }
# The images are anonymously pullable unless your registry needs credentials;
# then list the Secret (it must exist in the namespace):
# image_pull_secrets = ["lighthouse-registry"]
