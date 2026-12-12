# Alarms, dashboard and budgets (issue #99). Alarm list and thresholds: ADR 0011, "Capacity and
# operating signals". They are starting values; tune them after the first weeks of real traffic.
#
# ADR 0011 numbers eight alarms. Seven are CloudWatch alarms; number 6 (Lambda spend) is an AWS Budget.

variable "owner_email" {
  description = "Address that gets alarm and budget emails. No default on purpose: set TF_VAR_owner_email, never commit the address."
  type        = string
  sensitive   = true

  validation {
    condition     = can(regex("^[^@\\s]+@[^@\\s]+\\.[^@\\s]+$", var.owner_email))
    error_message = "owner_email must be an email address."
  }
}

locals {
  # CloudFront publishes its metrics only in us-east-1, and an alarm can only notify a topic in its
  # own region. So there is a second topic there.
  cloudfront_metrics_region = "us-east-1"

  metric_namespace = "Yunakquiz" # Same as the EMF line in apps/api/src/auth.ts.

  api_dimensions = { FunctionName = aws_lambda_function.api.function_name }
}

# Topics are not encrypted: the AWS managed key alias/aws/sns does not let CloudWatch publish, and a
# customer-managed key costs about $1 a month. See .trivyignore.
resource "aws_sns_topic" "alerts" {
  name = "yunakquiz-alerts"
}

resource "aws_sns_topic" "alerts_cloudfront" {
  region = local.cloudfront_metrics_region
  name   = "yunakquiz-alerts"
}

resource "aws_sns_topic_subscription" "owner" {
  topic_arn = aws_sns_topic.alerts.arn
  protocol  = "email"
  endpoint  = var.owner_email
}

resource "aws_sns_topic_subscription" "owner_cloudfront" {
  region    = local.cloudfront_metrics_region
  topic_arn = aws_sns_topic.alerts_cloudfront.arn
  protocol  = "email"
  endpoint  = var.owner_email
}

# Replaces the default topic policy, so CloudWatch needs its own statement next to Budgets.
data "aws_iam_policy_document" "alerts_topic" {
  statement {
    actions   = ["sns:Publish"]
    resources = [aws_sns_topic.alerts.arn]

    principals {
      type        = "Service"
      identifiers = ["cloudwatch.amazonaws.com", "budgets.amazonaws.com"]
    }

    condition {
      test     = "StringEquals"
      variable = "aws:SourceAccount"
      values   = [data.aws_caller_identity.current.account_id]
    }
  }
}

resource "aws_sns_topic_policy" "alerts" {
  arn    = aws_sns_topic.alerts.arn
  policy = data.aws_iam_policy_document.alerts_topic.json
}

# Log-based metrics. A filter counts from the day it exists; it does not read older lines.

resource "aws_cloudwatch_log_metric_filter" "cold_starts" {
  name           = "yunakquiz-cold-starts"
  log_group_name = aws_cloudwatch_log_group.api.name
  # Lambda's REPORT line carries "Init Duration" only for a cold start.
  pattern = "\"REPORT\" \"Init Duration\""

  metric_transformation {
    name      = "ColdStarts"
    namespace = local.metric_namespace
    value     = "1"
  }
}

resource "aws_cloudwatch_log_metric_filter" "db_connection_errors" {
  name           = "yunakquiz-db-connection-errors"
  log_group_name = aws_cloudwatch_log_group.api.name
  # Any of: Postgres connection limits, Neon pooler limits, pg pool connect timeouts.
  pattern = join(" ", [
    "?\"too many connections\"",
    "?\"too many clients\"",
    "?\"max_client_conn\"",
    "?\"query_wait_timeout\"",
    "?\"timeout exceeded when trying to connect\"",
    "?\"connection timeout\"",
  ])

  metric_transformation {
    name      = "DbConnectionErrors"
    namespace = local.metric_namespace
    value     = "1"
  }
}

# Alarms. Missing data means no traffic, so it never breaches.

resource "aws_cloudwatch_metric_alarm" "lambda_throttles" {
  alarm_name          = "yunakquiz-lambda-throttles"
  alarm_description   = "The API hit the Lambda concurrency limit."
  namespace           = "AWS/Lambda"
  metric_name         = "Throttles"
  dimensions          = local.api_dimensions
  statistic           = "Sum"
  period              = 60
  evaluation_periods  = 1
  comparison_operator = "GreaterThanThreshold"
  threshold           = 0
  treat_missing_data  = "notBreaching"
  alarm_actions       = [aws_sns_topic.alerts.arn]
}

resource "aws_cloudwatch_metric_alarm" "lambda_errors" {
  alarm_name          = "yunakquiz-lambda-errors"
  alarm_description   = "The API is failing."
  namespace           = "AWS/Lambda"
  metric_name         = "Errors"
  dimensions          = local.api_dimensions
  statistic           = "Sum"
  period              = 300
  evaluation_periods  = 1
  comparison_operator = "GreaterThanThreshold"
  threshold           = 5
  treat_missing_data  = "notBreaching"
  alarm_actions       = [aws_sns_topic.alerts.arn]
}

resource "aws_cloudwatch_metric_alarm" "lambda_duration_p95" {
  alarm_name          = "yunakquiz-lambda-duration-p95"
  alarm_description   = "p95 duration over 1.5 s for 15 minutes: slow handlers or Neon wake-ups."
  namespace           = "AWS/Lambda"
  metric_name         = "Duration"
  dimensions          = local.api_dimensions
  extended_statistic  = "p95"
  period              = 300
  evaluation_periods  = 3
  comparison_operator = "GreaterThanThreshold"
  threshold           = 1500
  treat_missing_data  = "notBreaching"
  alarm_actions       = [aws_sns_topic.alerts.arn]
}

resource "aws_cloudwatch_metric_alarm" "cold_start_share" {
  alarm_name          = "yunakquiz-cold-start-share"
  alarm_description   = "Over 15% of invocations in an hour were cold starts."
  evaluation_periods  = 1
  comparison_operator = "GreaterThanThreshold"
  threshold           = 15
  treat_missing_data  = "notBreaching"
  alarm_actions       = [aws_sns_topic.alerts.arn]

  metric_query {
    id          = "share"
    label       = "Cold-start share (%)"
    expression  = "100 * FILL(cold, 0) / invocations"
    return_data = true
  }

  metric_query {
    id = "cold"
    metric {
      namespace   = local.metric_namespace
      metric_name = "ColdStarts"
      stat        = "Sum"
      period      = 3600
    }
  }

  metric_query {
    id = "invocations"
    metric {
      namespace   = "AWS/Lambda"
      metric_name = "Invocations"
      dimensions  = local.api_dimensions
      stat        = "Sum"
      period      = 3600
    }
  }
}

resource "aws_cloudwatch_metric_alarm" "cloudfront_5xx" {
  region              = local.cloudfront_metrics_region
  alarm_name          = "yunakquiz-cloudfront-5xx"
  alarm_description   = "CloudFront 5xx rate over 1% for 10 minutes: users see errors."
  namespace           = "AWS/CloudFront"
  metric_name         = "5xxErrorRate"
  dimensions          = { DistributionId = aws_cloudfront_distribution.web.id, Region = "Global" }
  statistic           = "Average"
  period              = 300
  evaluation_periods  = 2
  comparison_operator = "GreaterThanThreshold"
  threshold           = 1
  treat_missing_data  = "notBreaching"
  alarm_actions       = [aws_sns_topic.alerts_cloudfront.arn]
}

resource "aws_cloudwatch_metric_alarm" "ses_bounce_rate" {
  alarm_name          = "yunakquiz-ses-bounce-rate"
  alarm_description   = "SES bounce rate over 5%: mail is at risk of being blocked."
  namespace           = "AWS/SES"
  metric_name         = "Reputation.BounceRate"
  statistic           = "Maximum"
  period              = 3600
  evaluation_periods  = 1
  comparison_operator = "GreaterThanThreshold"
  threshold           = 0.05 # The metric is a ratio, not a percentage.
  treat_missing_data  = "notBreaching"
  alarm_actions       = [aws_sns_topic.alerts.arn]
}

resource "aws_cloudwatch_metric_alarm" "db_connection_errors" {
  alarm_name          = "yunakquiz-db-connection-errors"
  alarm_description   = "The API logged a database connection limit or connect timeout."
  namespace           = local.metric_namespace
  metric_name         = aws_cloudwatch_log_metric_filter.db_connection_errors.metric_transformation[0].name
  statistic           = "Sum"
  period              = 300
  evaluation_periods  = 1
  comparison_operator = "GreaterThanThreshold"
  threshold           = 0
  treat_missing_data  = "notBreaching"
  alarm_actions       = [aws_sns_topic.alerts.arn]
}

# Budgets. Credits and refunds are left out, so free-plan credits cannot hide real usage.

resource "aws_budgets_budget" "monthly" {
  name         = "yunakquiz-monthly"
  budget_type  = "COST"
  limit_amount = "10"
  limit_unit   = "USD"
  time_unit    = "MONTHLY"

  cost_types {
    include_credit = false
    include_refund = false
  }

  dynamic "notification" {
    for_each = [5, 10]

    content {
      comparison_operator        = "GREATER_THAN"
      notification_type          = "ACTUAL"
      threshold                  = notification.value
      threshold_type             = "ABSOLUTE_VALUE"
      subscriber_email_addresses = [var.owner_email]
    }
  }
}

# Alarm 6 of ADR 0011.
resource "aws_budgets_budget" "lambda" {
  name         = "yunakquiz-lambda-spend"
  budget_type  = "COST"
  limit_amount = "10"
  limit_unit   = "USD"
  time_unit    = "MONTHLY"

  cost_filter {
    name   = "Service"
    values = ["AWS Lambda"]
  }

  cost_types {
    include_credit = false
    include_refund = false
  }

  notification {
    comparison_operator       = "GREATER_THAN"
    notification_type         = "ACTUAL"
    threshold                 = 10
    threshold_type            = "ABSOLUTE_VALUE"
    subscriber_sns_topic_arns = [aws_sns_topic.alerts.arn]
  }

  depends_on = [aws_sns_topic_policy.alerts]
}

# Dashboard.

locals {
  api_metric = ["AWS/Lambda", "FunctionName", local.api_function_name]

  # [namespace, metric, dimension name, dimension value, options], as the dashboard body wants it.
  dashboard_widgets = [
    {
      title = "Invocations, errors, throttles"
      stat  = "Sum"
      metrics = [
        for m in ["Invocations", "Errors", "Throttles"] :
        [local.api_metric[0], m, local.api_metric[1], local.api_metric[2]]
      ]
    },
    {
      title = "Duration (ms)"
      metrics = [
        for p in ["p50", "p95", "p99"] :
        [local.api_metric[0], "Duration", local.api_metric[1], local.api_metric[2], { stat = p, label = p }]
      ]
    },
    {
      # The quota is shared by every function, so this is the account-wide figure.
      title   = "Concurrent executions (account)"
      stat    = "Maximum"
      metrics = [["AWS/Lambda", "ConcurrentExecutions"]]
    },
    {
      title = "Cold starts and share"
      stat  = "Sum"
      metrics = [
        [local.metric_namespace, "ColdStarts", { id = "cold" }],
        [local.api_metric[0], "Invocations", local.api_metric[1], local.api_metric[2], { id = "invocations", visible = false }],
        [{ expression = "100 * FILL(cold, 0) / invocations", label = "Cold-start share (%)", id = "share", yAxis = "right" }],
      ]
    },
    {
      title = "Logins"
      metrics = [
        [local.metric_namespace, "LoginCount", { stat = "Sum" }],
        [local.metric_namespace, "LoginDurationMs", { stat = "p50", label = "LoginDurationMs p50", yAxis = "right" }],
        [local.metric_namespace, "LoginDurationMs", { stat = "p95", label = "LoginDurationMs p95", yAxis = "right" }],
      ]
    },
    {
      title  = "CloudFront requests and 5xx rate"
      region = local.cloudfront_metrics_region
      metrics = [
        ["AWS/CloudFront", "Requests", "DistributionId", aws_cloudfront_distribution.web.id, "Region", "Global", { stat = "Sum" }],
        ["AWS/CloudFront", "5xxErrorRate", "DistributionId", aws_cloudfront_distribution.web.id, "Region", "Global", { stat = "Average", yAxis = "right" }],
      ]
    },
    {
      title = "SES sends and bounces"
      metrics = [
        ["AWS/SES", "Send", { stat = "Sum" }],
        ["AWS/SES", "Bounce", { stat = "Sum" }],
        ["AWS/SES", "Reputation.BounceRate", { stat = "Maximum", yAxis = "right" }],
      ]
    },
  ]
}

resource "aws_cloudwatch_dashboard" "main" {
  dashboard_name = "yunakquiz"

  dashboard_body = jsonencode({
    widgets = [
      for i, w in local.dashboard_widgets : {
        type       = "metric"
        x          = (i % 2) * 12
        y          = floor(i / 2) * 6
        width      = 12
        height     = 6
        properties = merge({ view = "timeSeries", region = var.region, period = 300 }, w)
      }
    ]
  })
}
