# Partial configuration: bucket and region are in backend.hcl, written by the bootstrap wizard
# (scripts/bootstrap-infra.sh) and committed. Run `tofu init -backend-config=backend.hcl`.
terraform {
  backend "s3" {
    key          = "main/terraform.tfstate"
    encrypt      = true
    use_lockfile = true
  }
}
