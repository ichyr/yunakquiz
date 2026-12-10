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
