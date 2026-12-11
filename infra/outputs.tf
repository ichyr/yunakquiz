output "account_id" {
  value = data.aws_caller_identity.current.account_id
}

output "web_bucket" {
  description = "Private S3 bucket that holds the built web app."
  value       = aws_s3_bucket.web.bucket
}

output "web_distribution_id" {
  description = "CloudFront distribution id, used for cache invalidation."
  value       = aws_cloudfront_distribution.web.id
}

output "web_url" {
  description = "Address of the site."
  value       = "https://${aws_cloudfront_distribution.web.domain_name}"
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

output "api_function_url" {
  description = "Direct function URL. It must answer 403 to unsigned callers; use web_url + /api/ instead."
  value       = aws_lambda_function_url.api.function_url
}
