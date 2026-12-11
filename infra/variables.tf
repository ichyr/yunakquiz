variable "region" {
  description = "AWS region for the stack (ADR 0013, plan decision 5)."
  type        = string
  default     = "eu-central-1"
}

variable "manage_neon_project" {
  description = "Create the Neon project with OpenTofu. Set false to use a project made by hand (docs/infra.md, Neon fallback)."
  type        = bool
  default     = true
}

variable "neon_pg_version" {
  description = "Postgres major version of the Neon project."
  type        = number
  default     = 17
}

variable "neon_database_name" {
  description = "Name of the default Neon database."
  type        = string
  default     = "yunakquiz"
}

variable "neon_role_name" {
  description = "Name of the default Neon role that owns the database."
  type        = string
  default     = "yunakquiz_owner"
}

variable "ssm_prefix" {
  description = "Path prefix of the SSM parameters (ADR 0012). Add the environment here if a second one appears."
  type        = string
  default     = "/yunakquiz/production"
}
