output "namespace" {
  description = "Namespace the stack was deployed into."
  value       = var.namespace
}

output "app_url" {
  description = "The application UI."
  value       = var.ingress.enabled ? "http://${var.ingress.app_host}" : "kubectl -n ${var.namespace} port-forward svc/${local.name}-frontend 8080:${var.frontend.port}"
}

output "restate_ui_url" {
  description = "The Restate admin API and web UI (watch an OrderWorkflow journal here)."
  value       = var.ingress.enabled && var.ingress.restate_ui_enabled ? "http://${var.ingress.restate_ui_host}/ui/" : "kubectl -n ${var.namespace} port-forward svc/${local.name}-server 9070:9070"
}

output "postgres_cluster" {
  description = "CloudNativePG cluster name, or null with an external database."
  value       = var.postgres.enabled ? kubernetes_manifest.postgres_cluster[0].manifest.metadata.name : null
}

output "service_deployments" {
  description = "Short service name -> Deployment name."
  value       = { for key, svc in local.services : key => svc.deployment }
}

output "restate_deployment_uris" {
  description = "Endpoints registered with Restate; the services also self-register on boot."
  value       = { for key, svc in local.services : "${local.name}-${key}-service" => "http://${svc.deployment}:${svc.restate_port}" }
}

output "check_pods" {
  description = "Command to watch the stack come up."
  value       = "kubectl -n ${var.namespace} get pods -l app.kubernetes.io/part-of=cqrs-restate -w"
}
