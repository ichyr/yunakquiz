provider "aws" {
  region = var.region

  default_tags {
    tags = {
      project = "yunakquiz"
      managed = "opentofu"
    }
  }
}

data "aws_caller_identity" "current" {}
