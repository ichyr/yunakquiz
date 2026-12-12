output "state_bucket" {
  value = aws_s3_bucket.state.id
}

output "region" {
  value = var.region
}

output "ci_deploy_role_arn" {
  description = "GitHub repository variable DEPLOY_ROLE_ARN."
  value       = aws_iam_role.ci.arn
}

output "backup_bucket" {
  description = "Bucket of the weekly database dumps (backup.tf)."
  value       = aws_s3_bucket.backup.id
}
