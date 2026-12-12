# Daily removal of Accounts unverified for 7 days (issue #101, ADR 0011): a second Lambda on an
# EventBridge schedule. It runs `cleanup-lambda.handler` from the same zip as the API (api.tf).

locals {
  cleanup_function_name = "yunakquiz-cleanup"
}

resource "aws_cloudwatch_log_group" "cleanup" {
  name              = "/aws/lambda/${local.cleanup_function_name}"
  retention_in_days = 30
}

resource "aws_iam_role" "cleanup" {
  name               = local.cleanup_function_name
  assume_role_policy = data.aws_iam_policy_document.lambda_assume.json
}

data "aws_iam_policy_document" "cleanup" {
  statement {
    sid       = "WriteLogs"
    actions   = ["logs:CreateLogStream", "logs:PutLogEvents"]
    resources = ["${aws_cloudwatch_log_group.cleanup.arn}:*"]
  }
}

resource "aws_iam_role_policy" "cleanup" {
  name   = local.cleanup_function_name
  role   = aws_iam_role.cleanup.id
  policy = data.aws_iam_policy_document.cleanup.json
}

resource "aws_lambda_function" "cleanup" {
  function_name = local.cleanup_function_name
  role          = aws_iam_role.cleanup.arn
  runtime       = "nodejs24.x"
  architectures = ["arm64"]
  handler       = "cleanup-lambda.handler"
  memory_size   = 256
  timeout       = 30

  filename         = var.lambda_zip_path
  source_code_hash = filebase64sha256(var.lambda_zip_path)

  environment {
    variables = {
      NODE_ENV     = "production"
      DATABASE_URL = aws_ssm_parameter.secret["DATABASE_URL"].value
    }
  }

  depends_on = [aws_cloudwatch_log_group.cleanup, aws_iam_role_policy.cleanup]
}

resource "aws_cloudwatch_event_rule" "cleanup" {
  name                = local.cleanup_function_name
  description         = "Runs the unverified-Account cleanup once a day"
  schedule_expression = "cron(0 3 * * ? *)" # 03:00 UTC
}

resource "aws_cloudwatch_event_target" "cleanup" {
  rule = aws_cloudwatch_event_rule.cleanup.name
  arn  = aws_lambda_function.cleanup.arn
}

resource "aws_lambda_permission" "cleanup_schedule" {
  statement_id  = "AllowEventBridgeSchedule"
  action        = "lambda:InvokeFunction"
  function_name = aws_lambda_function.cleanup.function_name
  principal     = "events.amazonaws.com"
  source_arn    = aws_cloudwatch_event_rule.cleanup.arn
}
