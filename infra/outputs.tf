output "account_id" {
  value = data.aws_caller_identity.current.account_id
}

output "neon_connection_hosts" {
  description = "Neon hosts for building the connection strings by hand. Empty when manage_neon_project is false."
  value = var.manage_neon_project ? {
    direct = neon_project.main[0].database_host
    pooled = neon_project.main[0].database_host_pooler
    user   = neon_project.main[0].database_user
    db     = neon_project.main[0].database_name
  } : null
}

output "ssm_secret_names" {
  description = "SSM parameter names holding the secrets (values are set by hand)."
  value       = { for k, p in aws_ssm_parameter.secret : k => p.name }
}
