---
status: proposed
---

# Infrastructure is code, written in OpenTofu, in `infra/` of this repo

All AWS resources (see the diagram in [ADR 0011](0011-api-runs-on-lambda.md)) are created from OpenTofu files in `infra/` at the repo root, so infrastructure and application code change together in one pull request. OpenTofu is the open-source, Terraform-compatible fork: the syntax and tutorials are the same, the licence is open, and the Neon provider installs from its registry. State lives in a private, encrypted S3 bucket with `use_lockfile` for locking (no DynamoDB table). We chose it because the owner is new to infrastructure as code and wants the most widely documented language at no cost.

**Rejected:** AWS CDK, the runner-up, needs a bootstrap stack and ties us more tightly to AWS. SST and Pulumi add a framework or a hosted service on top. Clicking through the console is not reproducible and leaves no review trail. Details are in [docs/aws-deployment-research.md](../aws-deployment-research.md); some of its OpenTofu, CDK, SST and Pulumi licence claims are marked UNVERIFIED there.

## Consequences

- **State holds secret values** (see [ADR 0012](0012-secrets-in-ssm-parameter-store.md)). The state bucket is private, encrypted, and readable only by the deploy role.
- **One environment** (production) at first. A second OpenTofu workspace can add staging later.
- **Bootstrap by hand once:** the AWS account (Paid plan, because the Free plan closes the account after 6 months), root MFA, a personal admin login, and the state bucket. Everything else is `tofu apply`.
- **First applies run from a laptop** with the admin login, to see the plan output. After that, GitHub Actions deploys through an OIDC role with no stored keys.
- **Neon is managed too**, through the `neondatabase/neon` provider (official, labelled beta by Neon). If it proves unstable, create the Neon project by hand and store its connection string in SSM.

## Checks instead of tests

We do not write unit-style tests for the OpenTofu code. A test that applies real infrastructure is slow, can cost money and suits shared modules, not one stack for one app. We use cheap checks instead:

- `tofu fmt -check` and `tofu validate` on every pull request.
- A lint and security scan: `tflint` and `trivy config` (the successor of `tfsec`). They flag public buckets, missing encryption and wide IAM permissions.
- `tofu plan` on a laptop before an `infra/` change is merged. Reading it is the main safeguard. Pull requests run no plan: it needs a role that reads the state and the secrets, any branch could use that role, and the posted output would be public.
- Apply only from `main`, through the OIDC role, one run at a time (the same CI queue as the migrate job).
- A smoke test after each deploy: `/api/health` and the web app through CloudFront, checking the status, the cookie and the custom header.
- `.terraform.lock.hcl` committed and provider versions pinned, which matters for the beta Neon provider.
- `prevent_destroy` on the state bucket, the S3 backup bucket and anything that holds data.

**Later, if the stack grows:** a scheduled `tofu plan` to detect drift, and `tofu test` (built into OpenTofu, with mocked providers) for reusable modules. **Skipped:** Terratest or `tofu test` with a real apply.
