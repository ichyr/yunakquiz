---
status: proposed
---

# The MVP database is Neon Free, outside the AWS account

The whole MVP should cost about $0 to $1 a month. The cheapest Postgres on AWS is RDS `db.t4g.micro` at about $14.4 a month in us-east-1, and about 19% more in `eu-central-1` (see [docs/aws-deployment-research.md](../aws-deployment-research.md)). Neon's Free plan costs nothing and is plain Postgres, so we use it with the project in `aws-eu-central-1`, next to the API in `eu-central-1`. The API only needs a connection string, so moving to RDS or Aurora later changes configuration, not code.

**Rejected:** RDS (cost, for now), Aurora Serverless v2 scaling to zero (about $2 to $8 and a 15 second wake-up), Postgres on the same Lightsail or EC2 box (we own patching and backups), Supabase Free (pauses after inactivity and has no backups).

## What we accept

- **Personal data sits at a non-AWS vendor.** It holds Accounts and password hashes. It stays in the EU (Frankfurt). Neon fixes a project's region at creation, so changing region means a new project and a data move.
- **Free-plan limits:** per project, 10 branches, 100 CU-hours of compute and 1 GB of storage per month, as listed on Neon's plans page when we checked. The restore window on the Free plan and any limit on Postgres roles are UNVERIFIED.
- **Cold start:** Neon suspends idle compute, so the first query after idle is slow. This adds to the Lambda cold start; we accepted both in ADR 0011.
- **Two connection strings:** the pooled string for the API and the direct string for migrations (see [docs/migrations-deploy-spec.md](../migrations-deploy-spec.md)).
- **Our own backup:** a weekly `pg_dump` from GitHub Actions to a private S3 bucket, keeping the last 8, because Neon's Free restore window is unverified.

## Revisit when

extra funding arrives, the 1 GB storage or the compute allowance is near its limit, the data becomes sensitive enough to need it inside our AWS account, or cold starts hurt users.
