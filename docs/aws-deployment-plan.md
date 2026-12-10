# AWS deployment plan: decisions from the grilling session

Status: for review. This lists every decision made in the planning session of 2026-12-10, where it is recorded, and what is still open. Nothing here is built yet.

Inputs: [aws-deployment-research.md](aws-deployment-research.md). Decisions with long-term cost are ADRs: [0011](adr/0011-api-runs-on-lambda.md), [0012](adr/0012-secrets-in-ssm-parameter-store.md), [0013](adr/0013-infrastructure-as-code-with-opentofu.md), [0014](adr/0014-database-is-neon-free-for-the-mvp.md). The migration pipeline is in [migrations-deploy-spec.md](migrations-deploy-spec.md).

## Goal

Deploy the web app, API and database to AWS at the lowest possible monthly cost, for a scouting organisation in Ukraine. Media in Questions and Answers (images, audio) comes later, probably through S3, but is not built now.

## Decisions

| #   | Decision                                                                                                                                                                                                                                        | Recorded in                         |
| --- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------- |
| 1   | The AWS account is owned by the owner personally for now, on the Paid plan, with a dedicated email alias as root email and MFA on root. It may move to an organisation account later.                                                           | this file                           |
| 2   | Accept Lambda cold starts and a free-tier database with limited backups for about $0 to $1 a month. Move to RDS only if usage justifies about $14 a month.                                                                                      | ADR 0011, ADR 0014                  |
| 3   | The database is Neon Free in `aws-eu-central-1`, managed through the official Neon OpenTofu provider.                                                                                                                                           | ADR 0014, ADR 0013                  |
| 4   | OpenTofu for infrastructure as code, in `infra/`, state in S3 with `use_lockfile`.                                                                                                                                                              | ADR 0013                            |
| 5   | Region `eu-central-1` (Frankfurt), kept together with Neon's Frankfurt region. The owner asked about Stockholm (`eu-north-1`) and chose Frankfurt; Neon is available in Frankfurt, and Stockholm prices were not checked.                       | this file                           |
| 6   | Start with no custom domain. One CloudFront distribution serves the web app and `/api/*`. The web app calls the API by relative path `/api/...`, with no API base URL in the build.                                                             | ADR 0011, this file                 |
| 7   | One deployed environment (production). Local Docker Postgres and per-ticket test databases cover development.                                                                                                                                   | ADR 0013                            |
| 8   | The API is one Lambda function behind a function URL, reached only through CloudFront.                                                                                                                                                          | ADR 0011                            |
| 9   | Secrets are SSM Parameter Store SecureStrings, read by OpenTofu at deploy and injected as environment variables. Planned move to Secrets Manager later.                                                                                         | ADR 0012                            |
| 10  | Migrations run as a separate CI step before each deploy, against Neon's direct connection. CI serialises deploys with a `concurrency` group. The advisory lock is later hardening.                                                              | migrations-deploy-spec.md           |
| 11  | The first `tofu apply` runs from a laptop with a personal admin login. Then GitHub Actions deploys through an OIDC role.                                                                                                                        | ADR 0013                            |
| 12  | OpenTofu creates an AWS Budget that emails alerts at $5 and $10 a month. Alerts lag and cannot stop spending.                                                                                                                                   | this file, diagram in ADR 0011      |
| 13  | Mail goes through SES with one verified sender address (a Gmail address the owner will provide). Before real scouts register, add a domain and request production access.                                                                       | this file                           |
| 14  | A weekly `pg_dump` runs from GitHub Actions to a private S3 bucket, keeping the last 8.                                                                                                                                                         | ADR 0014                            |
| 15  | CloudWatch log retention is 30 days.                                                                                                                                                                                                            | ADR 0011 diagram                    |
| 16  | The first-time bootstrap (account, root MFA, admin login, state bucket) is guided by a script made with the `wizard` skill.                                                                                                                     | this file                           |
| 17  | Neon branches are not used. Recovery points before risky migrations are a manual `pg_dump` on Neon Free and RDS snapshots after the move to RDS.                                                                                                | ADR 0014, migrations-deploy-spec.md |
| 18  | Eight CloudWatch alarms and one dashboard are the MVP monitoring set, with thresholds to tune after real traffic. Throttles is the first alarm.                                                                                                 | ADR 0011                            |
| 19  | The account's Lambda concurrency quota is 10 (AWS default 1,000). Request an increase before launch; do not plan on reserved concurrency.                                                                                                       | ADR 0011                            |
| 20  | Request SES production access before real scouts register. That makes a domain a launch requirement for registration; the web app can run on the default address for early testing.                                                             | ADR 0011                            |
| 21  | The API Lambda starts at 1024 MB of memory for argon2 login hashing, then is tuned down after measuring.                                                                                                                                        | ADR 0011                            |
| 22  | The login route writes one EMF log line per request, giving custom metrics `LoginCount` and `LoginDurationMs` plus a `requestId` property. No instance dimension. We compare them with `Throttles` and `ConcurrentExecutions`.                  | ADR 0011                            |
| 23  | Database connections use TLS with certificate checks (`sslmode=verify-full`) for the API and the migrate job, because the Lambda reaches Neon over the public internet.                                                                         | ADR 0014                            |
| 24  | OpenTofu code is checked, not unit-tested: `fmt`, `validate`, `tflint`, `trivy config`, a reviewed `plan` on each pull request, apply only from `main`, a post-deploy smoke test, a committed lock file, and `prevent_destroy` on data buckets. | ADR 0013                            |

## Repo consequences

- `apps/api/src/lambda.ts` wraps `buildApp()` with `@fastify/aws-lambda`. `server.ts` stays for local development.
- A bundle step produces the Lambda zip, including `@yunakquiz/core` and the Linux arm64 build of `@node-rs/argon2`.
- `TRUST_PROXY` must match the real hop count behind CloudFront.
- A second small Lambda on an EventBridge schedule runs `db:cleanup-unverified`.
- `createDb` sets a 10 second `statement_timeout`; migrations need their own connection without it.
- `createDb` sets no `ssl` option; production relies on `sslmode=verify-full` in `DATABASE_URL`, with a check that it is present (decision 23).
- `createDb` sets no pool size, so `pg` uses 10 per instance. Add an option so Lambda uses 1 or 2.
- The in-memory rate limits are per Lambda instance. Accepted for now.
- The login route writes an EMF log line with `LoginCount`, `LoginDurationMs` and `requestId` (decision 22).

## Open

- **Ticket list (Q23):** the proposed order is `lambda.ts` and bundle step, OpenTofu bootstrap with the state bucket, CloudFront with S3 and `/api` routing, Lambda plus Neon plus SSM in OpenTofu, GitHub Actions with OIDC for migrate and deploy, budget alarm and log retention, weekly backup. Not yet approved; no issues created.
- Outcome of the Lambda concurrency increase request (applied quota is 10 today).
- **Data governance:** [data-governance.md](data-governance.md) is a stub. It lists the decisions needed before real scouts register: controller and applicable law, whether Neon's DPA covers the Free plan, children aged 6 and up (parental consent, the parent-owned Account design, whether children may author), a DPIA, the privacy notice, and breach and request procedures.
- Choosing and buying the domain, which SES production access needs before registration opens.
- UNVERIFIED items in the research note, mainly: Lambda cold-start numbers, function-URL pricing, whether CloudFront flat-rate plans work on the Free plan, Neon role limits, SES sandbox rules for new accounts.
