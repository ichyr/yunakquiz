# Infrastructure (OpenTofu)

All AWS resources are OpenTofu code in `infra/` ([ADR 0013](adr/0013-infrastructure-as-code-with-opentofu.md)). Region is `eu-central-1`.

## Layout

- `infra/bootstrap/`: its own small stack. It creates the private, encrypted, versioned state bucket `yunakquiz-tfstate-<account id>`, with `prevent_destroy`, a TLS-only bucket policy and 90-day expiry for old state versions.
- `infra/`: the main stack. State lives in that bucket (`use_lockfile`, no DynamoDB). It has no resources yet; later tickets add them.
- Providers are pinned (`~> 6.0`) and `.terraform.lock.hcl` is committed in both folders, with hashes for macOS and Linux, arm64 and amd64.

## First-time bootstrap

Run the wizard once, from the repo root:

```
./scripts/bootstrap-infra.sh
```

It tells you each manual step and how to check it: AWS account on the Paid plan, root MFA, a personal admin login (IAM Identity Center) and an AWS CLI profile named `yunakquiz`. Then it runs the first apply from your laptop with local state, moves that state into the new bucket, writes `infra/backend.hcl` and plans the main stack. Commit `infra/backend.hcl` and `infra/bootstrap/backend.tf` afterwards; neither holds a secret.

You can re-run it: it keeps values it already saved in `.env`, and a second apply changes nothing.

## First apply from a laptop

After the bootstrap (or from a clean checkout of a repo that was bootstrapped):

```
aws sso login --profile yunakquiz
export AWS_PROFILE=yunakquiz
cd infra
tofu init -backend-config=backend.hcl
tofu validate
tofu plan -out=plan.tfplan
# read the plan, then:
tofu apply plan.tfplan
```

Read every plan before applying; it is the main safeguard (ADR 0013). Never delete the state bucket: `prevent_destroy` makes a plan that removes it fail. To retire it on purpose, remove that block in a reviewed change first.

## Checks

```
tofu fmt -check -recursive infra
cd infra && tofu init -backend=false && tofu validate
cd infra/bootstrap && tofu init -backend=false && tofu validate
```
