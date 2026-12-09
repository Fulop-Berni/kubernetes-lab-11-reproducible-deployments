terraform {
  required_version = ">= 1.6.0"

  required_providers {
    kubernetes = {
      source  = "hashicorp/kubernetes"
      version = "~> 2.38"
    }
  }
}

# Connection comes from kubeconfig_path; leave it null to use the standard
# loading rules (KUBECONFIG, ~/.kube/config). pathexpand allows "~/...".
provider "kubernetes" {
  config_path    = var.kubeconfig_path == null ? null : pathexpand(var.kubeconfig_path)
  config_context = var.kube_context
}
