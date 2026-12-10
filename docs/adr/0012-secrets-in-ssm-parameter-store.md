---
status: proposed
---

# Secrets live in SSM Parameter Store now, Secrets Manager later

The API needs secrets: the database URL, the password peppers (`PASSWORD_PEPPERS`, see [ADR 0008](0008-accounts-sessions-and-password-policy.md)) and the mail sender settings. We store them as SecureString parameters in AWS Systems Manager Parameter Store, standard tier. That tier is free, and SecureString values are encrypted with the AWS-managed key at no cost. [AWS Secrets Manager](https://aws.amazon.com/secrets-manager/) charges per secret per month (about $0.40 at the time of writing, not re-checked), so for a project aiming at about $0 to $1 a month it is not worth it yet. We do not need its main extra features today: automatic rotation, cross-region replication and native RDS integration.

**We plan to migrate to Secrets Manager later.** Move when any of these arrives:

- We move the database to RDS or Aurora and want managed credential rotation.
- A compliance or NGO requirement asks for rotation or an audit trail beyond what Parameter Store gives.
- A secret needs to be shared across regions or accounts.
- A secret grows past the 4 KB standard-tier limit.
- Credits or a budget make the per-secret fee irrelevant.

## Keep the migration cheap

- **The application reads secrets only from environment variables**, as `env.ts` already does with `requireEnv`. Code never calls the SSM SDK directly, so the source of a secret is an infrastructure detail.
- OpenTofu reads each value from SSM and injects it into the Lambda configuration at deploy time. Migrating means changing the OpenTofu data source from `aws_ssm_parameter` to `aws_secretsmanager_secret_version`, creating the secrets, and updating the IAM policy. No application code changes. Secret values are not changed by the migration.
- If we ever fetch secrets at runtime (for rotation without a redeploy), that is the point to add a small loader and revisit this ADR.

## Consequences

- Secret values appear in the OpenTofu state file and in the Lambda configuration. The state bucket must be private and encrypted, with access limited to the deploy role. Anyone who can read the function configuration can read the secrets.
- Values are entered by hand once (`aws ssm put-parameter --type SecureString`), never committed, never written in `.tf` files.
- Rotating a secret means updating the parameter and redeploying. Rotating a pepper follows ADR 0008's `pepper_version` flow.
