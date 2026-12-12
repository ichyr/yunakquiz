# GitHub Actions access to AWS through OIDC, so no keys are stored in GitHub (issue #98, ADR 0013).
#
# These live in the bootstrap stack, which only a person applies: the deploy role cannot change its
# own permissions. When the main stack gains a new kind of resource, add it to the roles here first.

variable "github_oidc_subject" {
  description = "Subject prefix of this repository's GitHub OIDC tokens. The repository uses immutable subjects (names with numeric ids): `gh api repos/ichyr/yunakquiz/actions/oidc/customization/sub`."
  type        = string
  default     = "repo:ichyr@4025556/yunakquiz@1438551321"
}

locals {
  account_id = data.aws_caller_identity.current.account_id

  # Names fixed in the main stack.
  web_bucket_arn    = "arn:aws:s3:::yunakquiz-web-${local.account_id}"
  api_function_arn  = "arn:aws:lambda:${var.region}:${local.account_id}:function:yunakquiz-api"
  api_log_group_arn = "arn:aws:logs:${var.region}:${local.account_id}:log-group:/aws/lambda/yunakquiz-api"
  api_role_arn      = "arn:aws:iam::${local.account_id}:role/yunakquiz-api"
  ssm_arn           = "arn:aws:ssm:${var.region}:${local.account_id}:parameter/yunakquiz/production/*"
  main_state_arn    = "${aws_s3_bucket.state.arn}/main/terraform.tfstate"

  # Monitoring (monitoring.tf). CloudFront's alarm and topic are in us-east-1.
  monitoring_regions = [var.region, "us-east-1"]
  alarm_arns         = [for r in local.monitoring_regions : "arn:aws:cloudwatch:${r}:${local.account_id}:alarm:yunakquiz-*"]
  topic_arns         = [for r in local.monitoring_regions : "arn:aws:sns:${r}:${local.account_id}:yunakquiz-alerts"]
  dashboard_arn      = "arn:aws:cloudwatch::${local.account_id}:dashboard/yunakquiz"
  budget_arns        = "arn:aws:budgets::${local.account_id}:budget/yunakquiz-*"

  ci_subjects = {
    # Only jobs in the `production` environment, which GitHub restricts to the main branch.
    deploy = "${var.github_oidc_subject}:environment:production"
    plan   = "${var.github_oidc_subject}:pull_request"
  }
}

resource "aws_iam_openid_connect_provider" "github" {
  url            = "https://token.actions.githubusercontent.com"
  client_id_list = ["sts.amazonaws.com"]
}

data "aws_iam_policy_document" "ci_assume" {
  for_each = local.ci_subjects

  statement {
    actions = ["sts:AssumeRoleWithWebIdentity"]

    principals {
      type        = "Federated"
      identifiers = [aws_iam_openid_connect_provider.github.arn]
    }

    condition {
      test     = "StringEquals"
      variable = "token.actions.githubusercontent.com:aud"
      values   = ["sts.amazonaws.com"]
    }

    condition {
      test     = "StringEquals"
      variable = "token.actions.githubusercontent.com:sub"
      values   = [each.value]
    }
  }
}

resource "aws_iam_role" "ci" {
  for_each = local.ci_subjects

  name               = "yunakquiz-ci-${each.key}"
  assume_role_policy = data.aws_iam_policy_document.ci_assume[each.key].json
}

# The most a role created by the deploy role may ever do, whatever its own policy says.
data "aws_iam_policy_document" "lambda_boundary" {
  statement {
    actions   = ["logs:CreateLogStream", "logs:PutLogEvents"]
    resources = ["${local.api_log_group_arn}:*"]
  }

  statement {
    actions   = ["ses:SendEmail", "ses:SendRawEmail"]
    resources = ["arn:aws:ses:${var.region}:${local.account_id}:identity/*"]
  }
}

resource "aws_iam_policy" "lambda_boundary" {
  name   = "yunakquiz-lambda-boundary"
  policy = data.aws_iam_policy_document.lambda_boundary.json
}

# Read-only: enough for `tofu plan -lock=false` on a pull request. It reads the state and the
# secret parameters, both of which hold secrets (ADR 0012).
data "aws_iam_policy_document" "ci_plan" {
  statement {
    sid       = "ListState"
    actions   = ["s3:ListBucket"]
    resources = [aws_s3_bucket.state.arn]
  }

  statement {
    sid       = "ReadState"
    actions   = ["s3:GetObject"]
    resources = [local.main_state_arn]
  }

  statement {
    sid       = "ReadWebBucketSettings"
    actions   = ["s3:Get*", "s3:ListBucket"]
    resources = [local.web_bucket_arn]
  }

  statement {
    sid       = "ReadCloudFront"
    actions   = ["cloudfront:Describe*", "cloudfront:Get*", "cloudfront:List*"]
    resources = ["*"]
  }

  statement {
    sid       = "ReadFunction"
    actions   = ["lambda:Get*", "lambda:List*"]
    resources = [local.api_function_arn]
  }

  statement {
    sid       = "ReadFunctionRole"
    actions   = ["iam:GetRole", "iam:GetRolePolicy", "iam:ListAttachedRolePolicies", "iam:ListRolePolicies"]
    resources = [local.api_role_arn]
  }

  statement {
    sid       = "ReadLogGroups"
    actions   = ["logs:DescribeLogGroups", "logs:DescribeMetricFilters", "logs:ListTagsForResource"]
    resources = ["*"]
  }

  # Several of these read calls cannot be limited to a resource.
  statement {
    sid = "ReadMonitoring"
    actions = [
      "cloudwatch:DescribeAlarms",
      "cloudwatch:GetDashboard",
      "cloudwatch:ListTagsForResource",
      "sns:GetSubscriptionAttributes",
      "sns:GetTopicAttributes",
      "sns:ListSubscriptionsByTopic",
      "sns:ListTagsForResource",
    ]
    resources = ["*"]
  }

  statement {
    sid       = "ReadBudgets"
    actions   = ["budgets:ListTagsForResource", "budgets:ViewBudget"]
    resources = [local.budget_arns]
  }

  statement {
    sid       = "ReadSecrets"
    actions   = ["ssm:GetParameter", "ssm:GetParameters", "ssm:ListTagsForResource"]
    resources = [local.ssm_arn]
  }

  statement {
    sid       = "ListParameters"
    actions   = ["ssm:DescribeParameters"]
    resources = ["*"]
  }
}

# What `tofu apply` of the main stack and the web upload need, on top of the plan permissions.
data "aws_iam_policy_document" "ci_deploy" {
  source_policy_documents = [data.aws_iam_policy_document.ci_plan.json]

  statement {
    sid       = "WriteState"
    actions   = ["s3:PutObject"]
    resources = [local.main_state_arn, "${local.main_state_arn}.tflock"]
  }

  statement {
    sid       = "ReleaseStateLock"
    actions   = ["s3:GetObject", "s3:DeleteObject"]
    resources = ["${local.main_state_arn}.tflock"]
  }

  statement {
    sid = "ManageWebBucket"
    actions = [
      "s3:AbortMultipartUpload",
      "s3:CreateBucket",
      "s3:DeleteBucket*",
      "s3:DeleteObject",
      "s3:Get*",
      "s3:List*",
      "s3:PutBucket*",
      "s3:PutEncryptionConfiguration",
      "s3:PutObject",
    ]
    resources = [local.web_bucket_arn, "${local.web_bucket_arn}/*"]
  }

  # Most CloudFront create calls cannot be limited to a resource.
  statement {
    sid       = "ManageCloudFront"
    actions   = ["cloudfront:*"]
    resources = ["*"]
  }

  statement {
    sid       = "ManageFunction"
    actions   = ["lambda:*"]
    resources = [local.api_function_arn]
  }

  statement {
    sid = "ManageLogGroup"
    actions = [
      "logs:CreateLogGroup",
      "logs:DeleteLogGroup",
      "logs:DeleteMetricFilter",
      "logs:PutMetricFilter",
      "logs:PutRetentionPolicy",
      "logs:TagResource",
      "logs:UntagResource",
    ]
    resources = [local.api_log_group_arn, "${local.api_log_group_arn}:*"]
  }

  statement {
    sid = "ManageAlarms"
    actions = [
      "cloudwatch:DeleteAlarms",
      "cloudwatch:DeleteDashboards",
      "cloudwatch:PutDashboard",
      "cloudwatch:PutMetricAlarm",
      "cloudwatch:TagResource",
      "cloudwatch:UntagResource",
    ]
    resources = concat(local.alarm_arns, [local.dashboard_arn])
  }

  statement {
    sid = "ManageTopics"
    actions = [
      "sns:CreateTopic",
      "sns:DeleteTopic",
      "sns:SetTopicAttributes",
      "sns:Subscribe",
      "sns:TagResource",
      "sns:UntagResource",
    ]
    resources = local.topic_arns
  }

  # Subscription ARNs cannot be used to limit these.
  statement {
    sid       = "ManageSubscriptions"
    actions   = ["sns:SetSubscriptionAttributes", "sns:Unsubscribe"]
    resources = ["*"]
  }

  statement {
    sid       = "ManageBudgets"
    actions   = ["budgets:ModifyBudget", "budgets:TagResource", "budgets:UntagResource"]
    resources = [local.budget_arns]
  }

  statement {
    sid = "ManageFunctionRole"
    actions = [
      "iam:DeleteRole",
      "iam:DeleteRolePolicy",
      "iam:ListInstanceProfilesForRole",
      "iam:TagRole",
      "iam:UntagRole",
      "iam:UpdateAssumeRolePolicy",
      "iam:UpdateRole",
      "iam:UpdateRoleDescription",
    ]
    resources = [local.api_role_arn]
  }

  statement {
    sid       = "GrantWithinBoundaryOnly"
    actions   = ["iam:CreateRole", "iam:PutRolePermissionsBoundary", "iam:PutRolePolicy"]
    resources = [local.api_role_arn]

    condition {
      test     = "StringEquals"
      variable = "iam:PermissionsBoundary"
      values   = [aws_iam_policy.lambda_boundary.arn]
    }
  }

  statement {
    sid       = "PassRoleToLambda"
    actions   = ["iam:PassRole"]
    resources = [local.api_role_arn]

    condition {
      test     = "StringEquals"
      variable = "iam:PassedToService"
      values   = ["lambda.amazonaws.com"]
    }
  }

  statement {
    sid = "ManageSecretParameters"
    actions = [
      "ssm:AddTagsToResource",
      "ssm:DeleteParameter",
      "ssm:PutParameter",
      "ssm:RemoveTagsFromResource",
    ]
    resources = [local.ssm_arn]
  }
}

resource "aws_iam_role_policy" "ci_plan" {
  name   = "yunakquiz-ci-plan"
  role   = aws_iam_role.ci["plan"].id
  policy = data.aws_iam_policy_document.ci_plan.json
}

resource "aws_iam_role_policy" "ci_deploy" {
  name   = "yunakquiz-ci-deploy"
  role   = aws_iam_role.ci["deploy"].id
  policy = data.aws_iam_policy_document.ci_deploy.json
}
