# Infrastructure (OpenTofu)

All AWS resources are OpenTofu code in `infra/` ([ADR 0013](adr/0013-infrastructure-as-code-with-opentofu.md)). Region is `eu-central-1`.

## Layout

- `infra/bootstrap/`: its own small stack. It creates the private, encrypted, versioned state bucket `yunakquiz-tfstate-<account id>`, with `prevent_destroy`, a TLS-only bucket policy and 90-day expiry for old state versions.
- `infra/`: the main stack. State lives in that bucket (`use_lockfile`, no DynamoDB). It holds the web app resources (`web.tf`); later tickets add more.
- Providers are pinned (`~> 6.0`) and `.terraform.lock.hcl` is committed in both folders, with hashes for macOS and Linux, arm64 and amd64.

## First-time bootstrap

Run the wizard once, from the repo root:

```
./scripts/bootstrap-infra.sh
```

It tells you each manual step and how to check it: AWS account on the Paid plan, root MFA, a personal admin login (IAM Identity Center) and an AWS CLI profile named `yunakquiz`. Then it runs the first apply from your laptop with local state, moves that state into the new bucket, writes `infra/backend.hcl` and plans the main stack. Commit `infra/backend.hcl` and `infra/bootstrap/backend.tf` afterwards; neither holds a secret.

The wizard saves `AWS_PROFILE`, `AWS_REGION` and `TF_CLI_ARGS_init` in `infra/.env` (gitignored; template in `infra/.env.example`), not in the repo-root `.env`, which the API reads. You can re-run it: it keeps the values it already saved, and a second apply changes nothing.

## First apply from a laptop

After the bootstrap (or from a clean checkout of a repo that was bootstrapped):

```
aws sso login --profile yunakquiz
cd infra
set -a; source .env; set +a   # AWS_PROFILE, AWS_REGION, TF_CLI_ARGS_init (copy .env.example if it is missing)
tofu init
tofu validate
tofu plan -out=plan.tfplan
# read the plan, then:
tofu apply plan.tfplan
```

`TF_CLI_ARGS_init` makes `tofu init` read `backend.hcl`. Without it, run `tofu init -backend-config=backend.hcl`; a bare `tofu init` asks for the bucket and fails with "Missing region value".

Read every plan before applying; it is the main safeguard (ADR 0013). Never delete the state bucket: `prevent_destroy` makes a plan that removes it fail. To retire it on purpose, remove that block in a reviewed change first.

## Web app (S3 and CloudFront)

`infra/web.tf` holds a private S3 bucket (`yunakquiz-web-<account id>`, all public access blocked, readable only by the distribution through origin access control) and one CloudFront distribution on the default `*.cloudfront.net` address. A CloudFront Function rewrites paths with no file extension to `/index.html`, so deep links reload into the single-page app. It is a function, not `custom_error_response`, so `/api/*` errors are not rewritten when [#97](https://github.com/ichyr/yunakquiz/issues/97) adds that behavior (an `ordered_cache_behavior` plus a function URL origin on the same distribution).

Upload the web build after the apply, from the repo root:

```
pnpm --filter web build
cd infra
BUCKET=$(tofu output -raw web_bucket); DIST=$(tofu output -raw web_distribution_id)
cd ..
aws s3 sync apps/web/dist "s3://$BUCKET" --delete --exclude index.html --cache-control "public,max-age=31536000,immutable"
aws s3 cp apps/web/dist/index.html "s3://$BUCKET/index.html" --cache-control "no-cache"
aws cloudfront create-invalidation --distribution-id "$DIST" --paths "/index.html"
tofu -chdir=infra output -raw web_url   # open it, then refresh on a deep link
```

Run the `aws` commands with the same `AWS_PROFILE` as the apply. A change to `web.tf` that touches the distribution can take several minutes to deploy. The distribution is created disabled-free but empty: until the first upload the site answers with an S3 access error.

## Checks

```
tofu fmt -check -recursive infra
cd infra && tofu init -backend=false && tofu validate
cd infra/bootstrap && tofu init -backend=false && tofu validate
```

## Before production launch

Production holds real user data, including data about children (see [data-governance.md](data-governance.md)). These items are accepted for the local and test stages and must be closed first. The full launch checklist is tracked in [#103](https://github.com/ichyr/yunakquiz/issues/103); the KMS item is listed there too.

- [ ] **Encrypt the state bucket with a customer-managed KMS key (trivy AWS-0132).** The bucket uses SSE-S3 today. State holds secrets (ADR 0012), so move `aws_s3_bucket_server_side_encryption_configuration` to `aws:kms` with a key that has a rotation policy and a key policy limited to the infra role. Create the key in `infra/bootstrap` before the bucket's encryption changes, and plan for about $1 a month. Then delete `AWS-0132` from `infra/.trivyignore`.
- [ ] Decide on access logging for the state bucket (trivy AWS-0089), for example CloudTrail data events, or keep the exception with a reason.

`trivy config infra --ignorefile infra/.trivyignore` must report no findings once the first item is closed.
