# API: the whole Fastify app as one Lambda behind a function URL that only CloudFront can invoke
# (issue #97, ADR 0011). The distribution in web.tf routes `/api/*` here.
#
# The zip is built by `pnpm --filter @yunakquiz/api bundle:lambda` (docs/infra.md, "API Lambda").

variable "lambda_zip_path" {
  description = "Path to the API zip built by `bundle:lambda`, relative to infra/."
  type        = string
  default     = "../apps/api/dist/lambda.zip"
}

variable "mail_from" {
  description = "Verified SES sender address (MAIL_FROM). The default is a placeholder: set a verified address before real mail is needed."
  type        = string
  default     = "noreply@example.com"
  sensitive   = true
}

variable "web_base_url" {
  description = "Public address used in mailed links (WEB_BASE_URL), no trailing slash. Null leaves the API default. It cannot be the distribution's own domain here: that would be a dependency cycle."
  type        = string
  default     = null
}

locals {
  api_function_name = "yunakquiz-api"
}

resource "aws_cloudwatch_log_group" "api" {
  name              = "/aws/lambda/${local.api_function_name}"
  retention_in_days = 30
}

data "aws_iam_policy_document" "lambda_assume" {
  statement {
    actions = ["sts:AssumeRole"]

    principals {
      type        = "Service"
      identifiers = ["lambda.amazonaws.com"]
    }
  }
}

resource "aws_iam_role" "api" {
  name               = "yunakquiz-api"
  assume_role_policy = data.aws_iam_policy_document.lambda_assume.json

  # Created by infra/bootstrap. The CI deploy role may only write roles that carry it, so a new
  # permission below also needs adding there.
  permissions_boundary = "arn:aws:iam::${data.aws_caller_identity.current.account_id}:policy/yunakquiz-lambda-boundary"
}

data "aws_iam_policy_document" "api" {
  statement {
    sid       = "WriteLogs"
    actions   = ["logs:CreateLogStream", "logs:PutLogEvents"]
    resources = ["${aws_cloudwatch_log_group.api.arn}:*"]
  }

  statement {
    sid       = "SendMail"
    actions   = ["ses:SendEmail", "ses:SendRawEmail"]
    resources = ["arn:aws:ses:${var.region}:${data.aws_caller_identity.current.account_id}:identity/*"]
  }
}

resource "aws_iam_role_policy" "api" {
  name   = "yunakquiz-api"
  role   = aws_iam_role.api.id
  policy = data.aws_iam_policy_document.api.json
}

resource "aws_lambda_function" "api" {
  function_name = local.api_function_name
  role          = aws_iam_role.api.arn
  runtime       = "nodejs24.x"
  architectures = ["arm64"]
  handler       = "lambda.handler"
  memory_size   = 1024
  timeout       = 25

  filename         = var.lambda_zip_path
  source_code_hash = filebase64sha256(var.lambda_zip_path)

  environment {
    variables = merge(
      {
        NODE_ENV         = "production"
        DB_POOL_SIZE     = "2"
        MAIL_FROM        = var.mail_from
        DATABASE_URL     = aws_ssm_parameter.secret["DATABASE_URL"].value
        PASSWORD_PEPPERS = aws_ssm_parameter.secret["PASSWORD_PEPPERS"].value
      },
      var.web_base_url == null ? {} : { WEB_BASE_URL = var.web_base_url },
    )
  }

  depends_on = [aws_cloudwatch_log_group.api, aws_iam_role_policy.api]
}

# AWS_IAM makes the URL refuse unsigned callers; CloudFront signs with the origin access control.
resource "aws_lambda_function_url" "api" {
  function_name      = aws_lambda_function.api.function_name
  authorization_type = "AWS_IAM"
}

resource "aws_lambda_permission" "cloudfront_invoke_url" {
  statement_id           = "AllowCloudFrontInvokeFunctionUrl"
  action                 = "lambda:InvokeFunctionUrl"
  function_name          = aws_lambda_function.api.function_name
  principal              = "cloudfront.amazonaws.com"
  source_arn             = aws_cloudfront_distribution.web.arn
  function_url_auth_type = "AWS_IAM"
}

resource "aws_lambda_permission" "cloudfront_invoke" {
  statement_id             = "AllowCloudFrontInvokeFunction"
  action                   = "lambda:InvokeFunction"
  function_name            = aws_lambda_function.api.function_name
  principal                = "cloudfront.amazonaws.com"
  source_arn               = aws_cloudfront_distribution.web.arn
  invoked_via_function_url = true
}

resource "aws_cloudfront_origin_access_control" "api" {
  name                              = "yunakquiz-api"
  description                       = "Lets CloudFront invoke the API function URL"
  origin_access_control_origin_type = "lambda"
  signing_behavior                  = "always"
  signing_protocol                  = "sigv4"
}

data "aws_cloudfront_cache_policy" "caching_disabled" {
  name = "Managed-CachingDisabled"
}

# Forwards all viewer headers (including X-Requested-With, ADR 0008), cookies and query strings,
# but not Host, which the function URL needs to be its own.
data "aws_cloudfront_origin_request_policy" "all_viewer_except_host" {
  name = "Managed-AllViewerExceptHostHeader"
}
