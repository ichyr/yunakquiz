# Spec: database migrations in the deploy pipeline

Status: proposed. Context: [ADR 0011](adr/0011-api-runs-on-lambda.md) (Lambda API, Neon database) and [ADR 0012](adr/0012-secrets-in-ssm-parameter-store.md) (secrets).

## Where we are

`pnpm --filter @yunakquiz/api db:migrate` runs `apps/api/src/db/migrate.ts`, which calls Drizzle's `migrate()` against `DATABASE_URL` using the SQL files in `apps/api/drizzle/`. Developers run it by hand. Nothing runs it on deploy, and nothing stops two runs from overlapping.

## Target (the standard approach)

1. **Migrations are their own pipeline step**, run before the new API code goes live. They never run inside the Lambda at start-up: many instances would start at once, cold starts would slow, and a failed migration would break every request.
2. **Backward-compatible migrations ("expand, then contract").** While a deploy is rolling out, the old code and the new code both talk to the new schema. So a change that removes or renames a column takes two releases: add the new shape and write to both, then remove the old one in a later release. This lets us roll back code without rolling back the database.
3. **Separate database roles.** A migration role may change the schema. The API's runtime role may only read and write rows.
4. **One migration run at a time.** Drizzle's migrator takes no lock (checked in `drizzle-orm` 0.45.4, `pg-core/dialect.js`: it reads the last applied migration, then applies the pending ones in one transaction, and the read happens before the transaction). Two overlapping runs would both see the same pending list. For the MVP we serialise runs in CI with a `concurrency` group (see Phase 2): a second deploy waits in a queue until the first finishes. A Postgres advisory lock in `migrate.ts` is later hardening (see "Later hardening: advisory lock").
5. **A recovery point.** For the MVP this is the weekly `pg_dump` to S3. Taking a Neon branch (an instant copy of the database) before a risky migration is optional and manual.
6. **Failure stops the deploy.** If the migrate job fails, the deploy job does not start.

## Later hardening: advisory lock

Not part of the MVP. The CI queue covers deploys. The lock only matters when something other than the CI job can migrate at the same time, for example a person running `db:migrate` from a laptop during a deploy, or a second developer or pipeline.

Postgres advisory locks are named locks that the database holds for a client connection. Nothing in the schema is locked; the lock only makes other clients that ask for the same key wait.

In `apps/api/src/db/migrate.ts`:

1. Check out one connection from the pool and run `select pg_advisory_lock(<constant key>)`. The key is a fixed bigint chosen for this app, for example derived from the string `yunakquiz-migrate`. The call blocks while another run holds it.
2. Run Drizzle's `migrate()` on that same connection, so the lock and the migration share one session.
3. In a `finally` block run `select pg_advisory_unlock(<key>)`, then release the connection. If the process dies, Postgres releases the lock when the connection closes.

A second runner waits at step 1. After it gets the lock, it reads the updated migrations table, finds nothing pending and exits. Drizzle's read-then-apply race can then no longer happen.

Two constraints:

- **Direct connection only.** Session-level advisory locks do not survive Neon's pooler, which runs PgBouncer in transaction mode ([Neon connection pooling](https://neon.com/docs/connect/connection-pooling)). Migrations use the direct (non-pooled) connection string.
- **Timeouts.** `createDb` sets `statement_timeout: 10_000` (10 seconds) for the API. A real migration can take longer, and a waiting `pg_advisory_lock` call would also hit it. The migration path should open its own connection with a longer or no statement timeout.

When we add it, also add a test that starts two `migrateDatabase` calls at once against the test database and checks that both finish and each migration is applied once.

## Phases

Each phase is shippable alone. Do them in order.

### Phase 1: manual but safe (first deploy)

- Document the command in this repo: a short runbook with the exact `DATABASE_URL` source (the migration URL from Neon, not the pooled runtime URL) and the order: migrate, then deploy.
- Use Neon's direct (non-pooled) connection string for migrations and keep the pooled string for the API. Neon's docs recommend this split: the pooler runs PgBouncer in transaction mode, which breaks session features such as advisory locks, and a migration run through the pooler can leave a lock held ([Neon connection pooling](https://neon.com/docs/connect/connection-pooling)).
- Acceptance: a fresh Neon project reaches the current schema with one command, and running it twice changes nothing.

### Phase 2: GitHub Actions job

- A `migrate` job runs on the deploy workflow, before the `deploy` job (`needs: migrate`).
- The workflow has a `concurrency` group (`group: deploy`, `cancel-in-progress: false`) so deploys run one after another. A queued deploy waits and is not cancelled.
- The migration database URL is a GitHub environment secret, not in the repo. The deploy job gets AWS access through GitHub OIDC (no long-lived keys).
- Acceptance: merging to `main` migrates and deploys without manual steps; a deliberately failing migration stops the deploy and leaves the old version serving.

### Phase 3: guardrails

- Two Postgres roles in Neon: `migrator` (schema changes) and `app` (runtime). `DATABASE_URL` for the Lambda uses `app`; the GitHub secret uses `migrator`. The `neondatabase/neon` OpenTofu provider has a `neon_role` resource. Neon's docs did not state a limit on Postgres roles per project on the Free plan (UNVERIFIED). Table-level grants for `app` (and default privileges for future tables) still have to be set with SQL, in a migration or a bootstrap script, because the provider manages roles, not grants.
- Optional and manual, not a pipeline step: before a risky migration, create a Neon branch by hand as a restore point. The Free plan allows 10 branches per project, root branch included ([Neon plans](https://neon.com/docs/introduction/plans)), so delete old ones. If this becomes a pipeline step later, the job must prune its own branches. Check which restore window the Free plan gives before relying on point-in-time restore (UNVERIFIED).
- Add a CI check that fails a pull request if a migration contains a destructive statement (`DROP COLUMN`, `DROP TABLE`, `RENAME`, `ALTER ... TYPE`) without an explicit marker such as a `-- destructive: approved` comment. This enforces expand-then-contract in review.
- Acceptance: the Lambda cannot run DDL; a destructive migration without the marker fails CI.

### Phase 4: only if we outgrow it

If the database moves into a private network (RDS in a VPC), GitHub Actions can no longer reach it directly. Then migrations run as a one-off task inside the network (a Lambda invoked by the pipeline, or an ECS run-task), with the same role split. Revisit when ADR 0011 is revisited.

## Out of scope

- Down migrations. We roll forward with a new migration, or restore from the recovery point.
- Data backfills on large tables. Handle them as separate jobs when a table is big enough to matter.

## Open questions

- Free plan: how long is the point-in-time restore window, and is there a limit on Postgres roles? Check the Neon docs before Phase 3.
- Migrations need a connection without the API's 10 second `statement_timeout` set in `createDb`. Decide in Phase 1 whether `migrate.ts` builds its own pool or `createDb` takes a timeout option.
- Who owns the `app` role's grants after a migration adds a table: a default-privileges statement, or an explicit grant in each migration?
