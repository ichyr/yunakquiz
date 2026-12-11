terraform {
  required_version = ">= 1.10"

  required_providers {
    aws = {
      source  = "hashicorp/aws"
      version = "~> 6.0"
    }
    # Beta provider (ADR 0013): only pre-releases exist, so the pin is exact.
    neon = {
      source  = "neondatabase/neon"
      version = "0.19.0-beta.5"
    }
  }
}
