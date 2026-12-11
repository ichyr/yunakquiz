# Neon project for the API database (ADR 0014). Free plan, Frankfurt, next to the Lambda.
#
# The provider is a beta (ADR 0013). If it misbehaves, set `manage_neon_project = false`,
# create the project by hand and paste the connection strings into SSM (docs/infra.md,
# "Neon fallback"). Credentials come from the NEON_API_KEY environment variable, never from
# a variable or a file.

provider "neon" {}

resource "neon_project" "main" {
  count = var.manage_neon_project ? 1 : 0

  name       = "yunakquiz"
  region_id  = "aws-eu-central-1"
  pg_version = var.neon_pg_version

  # Database and role names are fixed so the connection strings are predictable.
  database_name = var.neon_database_name
  database_user = var.neon_role_name

  lifecycle {
    # The project holds the data (ADR 0013). A plan that destroys it must fail.
    prevent_destroy = true
  }
}
