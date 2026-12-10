---
status: proposed
---

# The API runs as one Lambda function behind CloudFront

We deploy to AWS with the lowest monthly cost as the first goal, aiming for about $0 to $1 while traffic is tiny. The web app is static files in S3. The whole Fastify API runs as a single Lambda function (a "Lambdalith", not one function per route) reached through a function URL. One CloudFront distribution serves both the web app and `/api/*`, so the browser sees one origin and the `SameSite=Lax` session cookie from [ADR 0008](0008-accounts-sessions-and-password-policy.md) keeps working. The database is Neon Free in `aws-eu-central-1`; the API runs in `eu-central-1` so each query stays in one region. Infrastructure is written in OpenTofu, in `infra/` at the repo root. Cost figures and sources are in [docs/aws-deployment-research.md](../aws-deployment-research.md).

## Considered options

Costs are monthly at tiny traffic, from the research note. Items marked "not re-checked" were not verified there.

| Option                                      | Cost                                                                          | For                                                                                           | Against                                                                                                                                                                                                                                                                                                                                                |
| ------------------------------------------- | ----------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| **Lambda + function URL** (chosen)          | about $0                                                                      | Pay per request, nothing idle. No servers to patch. Scales to zero. Deploys are a zip upload. | Cold starts of a second or two. Needs an adapter, a bundle step and a Linux arm64 build of `@node-rs/argon2`. In-memory state (rate limits, per-email counters) is per instance and lost on cold start. 6 MB request and response limit. Each instance holds its own DB pool, so we must keep pools tiny. Harder to debug than a long-running process. |
| **One EC2 or Lightsail box** running Docker | about $9 to $10 with the database on the same box                             | Fastify runs unchanged. In-memory rate limits work. Simple mental model.                      | A fixed cost even when idle. We patch the OS, rotate disks and handle backups ourselves. One machine is one point of failure.                                                                                                                                                                                                                          |
| **ECS Fargate**                             | about $41 or more with a load balancer and database                           | No servers to patch. Normal long-running containers.                                          | The load balancer and Fargate hourly charges dominate. Overkill for tens of users. Without a load balancer or NAT it gets cheaper but fiddly.                                                                                                                                                                                                          |
| **App Runner**                              | n/a                                                                           | Simplest container service.                                                                   | Closed to new customers (per the research note). Not an option.                                                                                                                                                                                                                                                                                        |
| **EKS (Kubernetes)**                        | about $0.10 per hour per cluster for the control plane alone (not re-checked) | The standard for large multi-service systems.                                                 | Far more machinery than one API needs. The control plane fee is higher than our whole target budget. Rejected on cost and operational weight.                                                                                                                                                                                                          |

## Consequences

- **One entry point:** `apps/api/src/lambda.ts` wraps `buildApp()` with `@fastify/aws-lambda`. `server.ts` stays for local development. Both call the same `buildApp()`, so no route changes.
- **Bundle step:** The API runs TypeScript directly in Node today. Lambda needs a bundled zip (esbuild), with `@yunakquiz/core` bundled in and the argon2 binary for Linux arm64.
- **CloudFront rules:** `/api/*` is never cached. Cookies and the custom header the API requires (see ADR 0008) must be forwarded. The function URL is locked so only CloudFront can invoke it. `TRUST_PROXY` must match the real hop count so the rate limiter sees the client address.
- **Rate limits:** `@fastify/rate-limit` and the counters in `password-reset.ts` are per instance. We accept that at this size. Move them into Postgres if abuse shows up.
- **Scheduled work:** `db:cleanup-unverified` needs a scheduler, so a second small Lambda runs it from an EventBridge schedule.
- **Database connections:** pool size 1 to 2 per instance, and Neon's pooled connection string.
- **Mail:** SES is called with the function's IAM role, not stored keys.
- **Large uploads:** the 6 MB limit means media will go straight to S3 through presigned URLs, not through the API.

## Revisit when

- Cold starts hurt real users, or traffic is steady enough that an always-on box is cheaper than per-request pricing.
- We need long-lived connections (WebSockets) or request bodies over 6 MB through the API.
- In-memory state becomes a problem and moving it to Postgres is not enough.
- NGO credits arrive and an always-on setup (RDS plus a container) becomes affordable.

The move is cheap because `buildApp()` is host-agnostic. Wrapping it in a container or a plain `listen` call is already how `server.ts` works.
