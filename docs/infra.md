# Infrastructure (OpenTofu)

All AWS resources are OpenTofu code in `infra/` ([ADR 0013](adr/0013-infrastructure-as-code-with-opentofu.md)). Region is `eu-central-1`.

## Layout

- `infra/bootstrap/`: its own small stack. It creates the private, encrypted, versioned state bucket `yunakquiz-tfstate-<account id>`, with `prevent_destroy`, a TLS-only bucket policy and 90-day expiry for old state versions. It also creates what GitHub Actions needs (`ci.tf`, see "Deploy pipeline") and the backup bucket (`backup.tf`, see "Database backups"). Only a person applies it.
- `infra/`: the main stack. State lives in that bucket (`use_lockfile`, no DynamoDB). It holds the web app resources (`web.tf`), the Neon project and the SSM secrets (see "Neon and secrets"), and monitoring (`monitoring.tf`, see "Monitoring"); later tickets add more.
- Providers are pinned (`aws ~> 6.0`, `neon` exactly `0.19.0-beta.5`) and `.terraform.lock.hcl` is committed in both folders, with hashes for macOS and Linux, arm64 and amd64.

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

`infra/web.tf` holds a private S3 bucket (`yunakquiz-web-<account id>`, all public access blocked, readable only by the distribution through origin access control) and one CloudFront distribution on the default `*.cloudfront.net` address. A CloudFront Function rewrites paths with no file extension to `/index.html`, so deep links reload into the single-page app. It is a function, not `custom_error_response`, so `/api/*` errors are not rewritten.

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

Run the `aws` commands with the same `AWS_PROFILE` as the apply. A change to `web.tf` that touches the distribution can take several minutes to deploy. The distribution starts empty: until the first upload the site answers with an S3 access error.

## API Lambda

`infra/api.tf` runs the whole API as one Lambda (`yunakquiz-api`, Node.js 24, arm64, 1024 MB, handler `lambda.handler`) with a function URL using `AWS_IAM` auth. The same distribution routes `/api/*` to it (origin access control, signed with SigV4; a Lambda permission lets only that distribution invoke it). `/api/*` uses `Managed-CachingDisabled` and `Managed-AllViewerExceptHostHeader`, so nothing is cached and cookies, query strings and `X-Requested-With` reach the API. The log group `/aws/lambda/yunakquiz-api` keeps logs 30 days. See ADR 0011.

Secrets reach the function as environment variables read from `aws_ssm_parameter.secret` (`DATABASE_URL`, `PASSWORD_PEPPERS`), so they sit in the state and the function configuration (ADR 0012). Other settings: `NODE_ENV=production`, `DB_POOL_SIZE=2`, `MAIL_FROM` (variable `mail_from`, placeholder default) and `WEB_BASE_URL` (variable `web_base_url`, unset by default). `WEB_BASE_URL` cannot point at the distribution's own domain in this stack, since the distribution already depends on the function. Set it from the first apply's `web_url` (or a custom domain later) in `terraform.tfvars` and apply again. `TRUST_PROXY` is not set, so the Lambda default of 1 applies (hop count behind CloudFront is UNVERIFIED).

Build the zip before `plan` or `apply` (it needs network for the arm64 binary):

```
pnpm --filter @yunakquiz/api bundle:lambda
```

Set the secrets (see "Set the secrets") before the first apply, or the function starts with `REPLACE_ME` and fails. Check after the apply:

```
URL=$(tofu -chdir=infra output -raw web_url); FN=$(tofu -chdir=infra output -raw api_function_url)
curl -i "$URL/api/health"          # 200
curl -i "$FN"                      # 403, the function URL refuses unsigned callers
curl -i "$URL/api/health" -H 'Cache-Control: no-cache' | grep -i x-cache   # "Miss from cloudfront", never "Hit"
```

Then log in through `$URL` and confirm the next request carries the cookie. UNVERIFIED: none of this has been applied. A known OAC limit: for `POST`/`PUT` through a Lambda origin, AWS requires viewers to send an `x-amz-content-sha256` header holding the body's SHA-256. The web app (`apps/web/src/api/client.ts`) and the smoke test send it on every mutating request. A hand-made `curl -X POST` needs it too, or it gets 403.

## Deploy pipeline

The `deploy` workflow runs on every merge to `main` (issue #98, [migrations spec](migrations-deploy-spec.md)):

1. `migrate`: runs `apps/api/src/db/migrate.ts` against `DATABASE_URL_DIRECT`, without the API's statement timeout. If it fails, nothing else runs.
2. `deploy`: builds the zip and the web app, runs `tofu apply`, uploads the web app, then runs `scripts/smoke.mjs`.

Runs share the concurrency group `deploy` and a running one is never cancelled. GitHub keeps only one run waiting: a newer merge replaces the waiting run, and deploys both changes. The deploy does not wait for the `ci` workflow. A failed smoke test reports the broken release; it does not roll back.

AWS access is through OIDC, with no stored keys. `infra/bootstrap/ci.tf` creates one role, `yunakquiz-ci-deploy`, which only jobs in the GitHub environment `production` can assume. It applies the main stack and uploads the web app.

No pull request job gets AWS access or a secret: a role that can run `tofu plan` can also read the state and the secret parameters, and the repository and its plan comments are public. Run `tofu plan` on your laptop before you merge an `infra/` change.

The deploy role can only write the Lambda role while it carries the `yunakquiz-lambda-boundary` policy, so it cannot grant more than logs and mail. A change that adds a new kind of resource, or a new Lambda permission, to the main stack first needs `ci.tf` extended and the bootstrap applied again.

### Set up the pipeline

Do these once, in order. Until `DEPLOY_ROLE_ARN` is set, the `deploy` workflow is skipped.

1. Run the bootstrap (see "First-time bootstrap") and commit `infra/backend.hcl` and `infra/bootstrap/backend.tf`. If you ran it before `ci.tf` existed, apply the bootstrap again: `cd infra/bootstrap && TF_CLI_ARGS_init= tofu init && tofu plan -out=plan.tfplan && tofu apply plan.tfplan`.
2. Build the zip, export `NEON_API_KEY` and `TF_VAR_owner_email`, apply the main stack from your laptop, set the secrets, then apply again so the Lambda gets them (see the sections above and below).
3. In GitHub, Settings, Environments: create `production` and limit its deployment branches to `main`. This limit is what keeps other branches away from the deploy role.
4. Add the settings:

| Kind               | Name                  | Value                                                                  |
| ------------------ | --------------------- | ---------------------------------------------------------------------- |
| Environment secret | `NEON_API_KEY`        | Neon API key                                                           |
| Environment secret | `DATABASE_URL_DIRECT` | the same string as the SSM parameter; update both when it rotates      |
| Environment secret | `SMOKE_EMAIL`         | address of the smoke test Account                                      |
| Environment secret | `SMOKE_PASSWORD`      | its password                                                           |
| Environment secret | `OWNER_EMAIL`         | address for alarm and budget emails (`owner_email`)                    |
| Environment secret | `MAIL_FROM`           | verified SES sender                                                    |
| Variable           | `WEB_BASE_URL`        | `tofu output -raw web_url`, or the custom domain                       |
| Variable           | `DEPLOY_ROLE_ARN`     | `tofu -chdir=infra/bootstrap output -raw ci_deploy_role_arn`, set last |

Set the variable `MANAGE_NEON_PROJECT` to `false` as well if you use the Neon fallback. CI does not read your `terraform.tfvars`. Add every secret to the `production` environment, none to the repository, so that only `main` can read them. The addresses are secrets because the repository and its logs are public; `owner_email` and `mail_from` are also `sensitive`, so `tofu plan` hides them.

5. Run the `deploy` workflow by hand (Actions, Run workflow). The first run fails at the login check, because the smoke test Account does not exist yet. Register it on the deployed site with an address you can read (in the SES sandbox it must be a verified one), open the verification link, then re-run the failed job. Use an ordinary Account, never an Admin.

To run the smoke test from a laptop, set `WEB_URL`, `FUNCTION_URL`, `SMOKE_EMAIL` and `SMOKE_PASSWORD`, then `node scripts/smoke.mjs`.

## Database backups

The `backup` workflow runs `pg_dump` against `DATABASE_URL_DIRECT` every Sunday at 02:17 UTC and uploads the archive to the private bucket `yunakquiz-backup-<account id>` ([ADR 0014](adr/0014-database-is-neon-free-for-the-mvp.md)). Run it by hand (Actions, backup, Run workflow) before a risky migration.

`infra/bootstrap/backup.tf` holds the bucket: all public access blocked, TLS only, encrypted (SSE-S3), `prevent_destroy`. Every dump overwrites the key `yunakquiz.dump`. The bucket is versioned, and a lifecycle rule keeps the current version and the 7 before it, so the last 8 dumps. S3 applies the rule about once a day, so a ninth version can stay for a day or two. A run by hand counts as one of the 8.

The deploy role can only upload. It cannot read, delete or reconfigure the dumps, so you restore with your admin login. The dump holds all personal data ([data-governance.md](data-governance.md)): it never goes into a log or a GitHub artifact, and you delete your local copy after a restore.

To set it up, apply the bootstrap again (see step 1 of "Set up the pipeline"), then run the workflow once by hand. It uses the settings of the deploy pipeline and needs no new ones.

Watch for two things. GitHub emails a failed scheduled run to one person only, and there is no alarm for a missing dump. GitHub also disables scheduled workflows in a public repository after 60 days without activity. Check the date of the newest version now and then.

When you raise `neon_pg_version`, raise `PG_IMAGE` in the workflow to the same major version: `pg_dump` refuses a newer server.

### Restore a dump

Restore into a scratch database first. From the repo root:

```
export AWS_PROFILE=yunakquiz
BUCKET=yunakquiz-backup-$(aws sts get-caller-identity --query Account --output text)
aws s3api list-object-versions --bucket "$BUCKET" --prefix yunakquiz.dump \
  --query 'Versions[].[LastModified,VersionId,Size]' --output text
aws s3api get-object --bucket "$BUCKET" --key yunakquiz.dump --version-id <version id> restore.dump

pnpm db:up
docker compose exec -T postgres createdb -U yunakquiz restore_scratch
docker compose exec -T postgres pg_restore -U yunakquiz -d restore_scratch \
  --no-owner --no-acl --exit-on-error < restore.dump
docker compose exec -T postgres psql -U yunakquiz -d restore_scratch -c '\dt' -c 'SELECT count(*) FROM users'

docker compose exec -T postgres dropdb -U yunakquiz restore_scratch
rm restore.dump
```

To recover production, run `pg_restore` with the same flags against an empty database, over its direct connection string. Create that database with the ICU locale `uk-UA`, as the local one is: a dump does not carry the locale.

Status: tried once on a laptop, with a Postgres 17 scratch database holding the repo's migrations and a few rows, dumped with the workflow's command and restored into the local Postgres 18. **UNTRIED:** the workflow itself, the bucket, and a restore of a real dump from S3 or from Neon.

## Cleanup Lambda

`infra/cleanup.tf` runs a second Lambda, `yunakquiz-cleanup`, once a day at 03:00 UTC on an EventBridge schedule. It deletes non-Admin Accounts that stayed unverified for 7 days (`apps/api/src/cleanup.ts`, the same code as `pnpm db:cleanup-unverified`) over one database connection. It ships in the API zip (handler `cleanup-lambda.handler`), gets only `NODE_ENV` and `DATABASE_URL`, and its role may only write its own logs, kept 30 days.

Invoke it by hand after the apply. This deletes for real:

```
aws lambda invoke --function-name yunakquiz-cleanup --log-type Tail \
  --query LogResult --output text /dev/stdout | base64 --decode
aws logs tail /aws/lambda/yunakquiz-cleanup --since 1d   # also shows the scheduled runs
```

The log holds `Removed N unverified Account(s) older than 7 days`. UNVERIFIED: this has not been applied or invoked in AWS.

## Neon and secrets

`infra/neon.tf` creates the Neon project `yunakquiz` in `aws-eu-central-1` (Free plan, `prevent_destroy`). `infra/secrets.tf` creates three SSM SecureString parameters (standard tier, AWS-managed key) under `/yunakquiz/production/`: `DATABASE_URL` (pooled, for the API), `DATABASE_URL_DIRECT` (for migrations) and `PASSWORD_PEPPERS`. See ADR 0012 and ADR 0014.

The Neon provider (`neondatabase/neon`, beta, pinned to exactly `0.19.0-beta.5`; only pre-releases exist) does not expose the role password. So OpenTofu creates each parameter with the placeholder `REPLACE_ME` and ignores later changes to its value (`ignore_changes = [value]`). You set the real values once. Secret values never go in `.tf` files or `.tfvars`.

### Set the secrets

1. Export a Neon API key for the provider: `export NEON_API_KEY=...` (Neon console, Account settings, API keys). It is never stored in the repo.
2. After the apply, read the hosts: `tofu output neon_connection_hosts`. Reset the role password in the Neon console (or copy it from project creation).
3. Build the two strings with `sslmode=verify-full`, the pooled host (it contains `-pooler`) for the API and the direct host for migrations, and store them:

```
aws ssm put-parameter --overwrite --type SecureString --name /yunakquiz/production/DATABASE_URL \
  --value 'postgresql://<user>:<password>@<pooled host>/<db>?sslmode=verify-full'
aws ssm put-parameter --overwrite --type SecureString --name /yunakquiz/production/DATABASE_URL_DIRECT \
  --value 'postgresql://<user>:<password>@<direct host>/<db>?sslmode=verify-full'
aws ssm put-parameter --overwrite --type SecureString --name /yunakquiz/production/PASSWORD_PEPPERS \
  --value 'v1:<at least 16 random characters>'
```

`tofu plan` then warns (checks `database_url_tls` and `database_url_direct_tls`) while a connection string is still the placeholder, lacks `sslmode=verify-full`, or does not point at an `eu-central-1` Neon host. The warning is not an error. Rotating a secret means `put-parameter --overwrite` and a redeploy; OpenTofu does not touch the value again.

### Neon fallback: create the project by hand

Use this if the beta provider misbehaves (plan errors, wrong region, drift).

1. In the Neon console, create a project in `AWS Europe (Frankfurt)` (`aws-eu-central-1`) with a database and an owner role.
2. In `infra/terraform.tfvars` (not committed) or on the command line, set `manage_neon_project = false`. If the project was already created by OpenTofu, first run `tofu state rm 'neon_project.main[0]'` so OpenTofu does not try to destroy it (`prevent_destroy` would fail the plan otherwise).
3. Copy the pooled and direct connection strings from the console, change `sslmode=require` to `sslmode=verify-full`, and store them with the `put-parameter` commands above.
4. Provider setup still runs, so keep `NEON_API_KEY` set (any non-empty value works while no Neon resource exists; this is not verified, see below).

Status: the fallback steps are written down but not yet tested once. Nobody has run them against a real Neon account.

## Monitoring

`infra/monitoring.tf` holds the alarms, one CloudWatch dashboard (`yunakquiz`) and two budgets. Thresholds are the starting values in [ADR 0011](adr/0011-api-runs-on-lambda.md#capacity-and-operating-signals).

- **Alarms:** seven CloudWatch alarms notify the SNS email topic `yunakquiz-alerts`. ADR 0011's eighth, Lambda spend over $10 a month, is the budget `yunakquiz-lambda-spend`, which publishes to the same topic.
- **Two topics:** CloudFront metrics exist only in `us-east-1`, so the 5xx alarm and a second `yunakquiz-alerts` topic live there.
- **Budget:** `yunakquiz-monthly` emails the owner when the month's actual cost passes $5 and $10, with credits and refunds left out.

Set the owner email before `plan` or `apply`. It is the variable `owner_email` and has no default; never commit the address. Put `TF_VAR_owner_email=<address>` in `infra/.env`, or export it. A pipeline that runs `plan` or `apply` must set it too.

After the first apply:

1. Confirm the subscription in both "AWS Notification - Subscription Confirmation" emails, one from `eu-central-1` and one from `us-east-1`. Until then nothing is delivered.
2. Send a test alarm on each topic and check that both emails arrive. The alarm returns to `OK` by itself at its next evaluation.

```
aws cloudwatch set-alarm-state --region eu-central-1 --alarm-name yunakquiz-lambda-throttles \
  --state-value ALARM --state-reason 'manual test'
aws cloudwatch set-alarm-state --region us-east-1 --alarm-name yunakquiz-cloudfront-5xx \
  --state-value ALARM --state-reason 'manual test'
```

UNVERIFIED until applied: that the SES metrics appear under `AWS/SES` with no dimensions, and that the database log filter matches the messages Neon really returns. With very little traffic, a few cold starts in an hour are enough to fire the cold-start alarm.

## Checks

```
tofu fmt -check -recursive infra
cd infra && tofu init -backend=false && tofu validate
cd infra/bootstrap && tofu init -backend=false && tofu validate
```

## Before production launch

Production holds real user data, including data about children (see [data-governance.md](data-governance.md)). These items are accepted for the local and test stages and must be closed first. The full launch checklist is tracked in [#103](https://github.com/ichyr/yunakquiz/issues/103); the KMS item is listed there too.

- [ ] **Encrypt the state bucket with a customer-managed KMS key (trivy AWS-0132).** The bucket uses SSE-S3 today. State holds secrets (ADR 0012), so move `aws_s3_bucket_server_side_encryption_configuration` to `aws:kms` with a key that has a rotation policy and a key policy limited to the infra role. Create the key in `infra/bootstrap` before the bucket's encryption changes, and plan for about $1 a month. Do the same for the backup bucket, whose dumps hold all personal data; restores then also need `kms:Decrypt`, and the deploy role needs `kms:GenerateDataKey` and `kms:Decrypt` to upload. Then delete `AWS-0132` from `infra/.trivyignore`.
- [ ] Decide on access logging for the state and backup buckets (trivy AWS-0089), for example CloudTrail data events, or keep the exception with a reason.

`trivy config infra --ignorefile infra/.trivyignore` must report no findings once the first item is closed.
