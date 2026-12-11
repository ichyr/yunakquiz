# Secrets as SSM Parameter Store SecureStrings, standard tier, AWS-managed key (ADR 0012).
#
# OpenTofu creates each parameter with a placeholder and never overwrites the value afterwards
# (`ignore_changes = [value]`). The owner sets the real value once with
# `aws ssm put-parameter --overwrite` (docs/infra.md). The Neon provider does not expose the role
# password, so even the Neon connection strings are set by hand.
#
# The Lambda ticket reads these through `aws_ssm_parameter.secret["NAME"].value` and injects them
# as environment variables of the same name; the application code never calls SSM (ADR 0012).
# That means the values reach the state and the function configuration; see ADR 0012.

locals {
  secret_parameters = {
    DATABASE_URL        = "Pooled Neon connection string for the API. Must carry sslmode=verify-full."
    DATABASE_URL_DIRECT = "Direct Neon connection string for migrations. Must carry sslmode=verify-full."
    PASSWORD_PEPPERS    = "Password peppers, one per version, first is current (ADR 0008). Format v1:<secret>."
  }

  secret_placeholder = "REPLACE_ME"
}

resource "aws_ssm_parameter" "secret" {
  for_each = local.secret_parameters

  name        = "${var.ssm_prefix}/${each.key}"
  description = each.value
  type        = "SecureString"
  tier        = "Standard"
  value       = local.secret_placeholder

  lifecycle {
    ignore_changes = [value]
  }
}

# Warn (do not block) at plan time while a connection string is still the placeholder, lacks
# certificate checks, or points outside Frankfurt. A check block allows one data source each.
check "database_url_tls" {
  data "aws_ssm_parameter" "pooled" {
    name            = "${var.ssm_prefix}/DATABASE_URL"
    with_decryption = true

    depends_on = [aws_ssm_parameter.secret]
  }

  assert {
    condition     = can(regex("[?&]sslmode=verify-full(&|$)", data.aws_ssm_parameter.pooled.value))
    error_message = "DATABASE_URL must be set and carry sslmode=verify-full (docs/infra.md, \"Set the secrets\")."
  }

  assert {
    condition     = can(regex("\\.eu-central-1\\.aws\\.neon\\.tech", data.aws_ssm_parameter.pooled.value))
    error_message = "DATABASE_URL must point at an aws-eu-central-1 Neon host."
  }
}

check "database_url_direct_tls" {
  data "aws_ssm_parameter" "direct" {
    name            = "${var.ssm_prefix}/DATABASE_URL_DIRECT"
    with_decryption = true

    depends_on = [aws_ssm_parameter.secret]
  }

  assert {
    condition     = can(regex("[?&]sslmode=verify-full(&|$)", data.aws_ssm_parameter.direct.value))
    error_message = "DATABASE_URL_DIRECT must be set and carry sslmode=verify-full (docs/infra.md, \"Set the secrets\")."
  }

  assert {
    condition     = can(regex("\\.eu-central-1\\.aws\\.neon\\.tech", data.aws_ssm_parameter.direct.value))
    error_message = "DATABASE_URL_DIRECT must point at an aws-eu-central-1 Neon host."
  }
}
