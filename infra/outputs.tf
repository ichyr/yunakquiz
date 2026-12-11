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
