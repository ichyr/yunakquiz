---
status: proposed
---

# The API runs as one Lambda function behind CloudFront

We deploy to AWS with the lowest monthly cost as the first goal, aiming for about $0 to $1 while traffic is tiny. The web app is static files in S3. The whole Fastify API runs as a single Lambda function (a "Lambdalith", not one function per route) reached through a function URL. One CloudFront distribution serves both the web app and `/api/*`, so the browser sees one origin and the `SameSite=Lax` session cookie from [ADR 0008](0008-accounts-sessions-and-password-policy.md) keeps working. The database is Neon Free in `aws-eu-central-1`; the API runs in `eu-central-1` so each query stays in one region. Infrastructure is written in OpenTofu, in `infra/` at the repo root. Cost figures and sources are in [docs/aws-deployment-research.md](../aws-deployment-research.md).

## MVP infrastructure

Region `eu-central-1`. Everything inside the AWS box is created by OpenTofu from `infra/`. Dashed lines are deploy-time or scheduled paths, not user traffic. Items marked "planned" are in the ticket list but not built yet.

```mermaid
flowchart LR
  user["Scout's browser"]

  subgraph aws["AWS account, eu-central-1"]
    cf["CloudFront distribution<br/>one origin for web and API"]
    s3web[("S3 bucket<br/>web app static files<br/>private, CloudFront OAC")]
    api["Lambda: API<br/>whole Fastify app<br/>function URL, IAM auth via OAC"]
    cleanup["Lambda: cleanup-unverified"]
    eb["EventBridge schedule"]
    ses["SES<br/>verified sender address"]
    ssm["SSM Parameter Store<br/>SecureString secrets"]
    logs["CloudWatch Logs<br/>30 day retention"]
    state[("S3 bucket<br/>OpenTofu state<br/>private, encrypted")]
    backup[("S3 bucket<br/>weekly pg_dump<br/>planned")]
    budget["AWS Budgets<br/>email alerts at $5 and $10"]
    alarms["CloudWatch alarms and dashboard<br/>notify by SNS email"]
  end

  neon[("Neon Postgres, Free plan<br/>aws-eu-central-1<br/>outside the AWS account")]
  gha["GitHub Actions<br/>OIDC role, no stored keys"]

  user -->|"HTTPS, all paths"| cf
  cf -->|"default: /*"| s3web
  cf -->|"/api/*, not cached,<br/>cookies forwarded"| api
  api -->|"pooled connection, pool of 1 to 2"| neon
  api -->|"send mail, IAM role"| ses
  api --> logs
  logs --> alarms
  eb --> cleanup
  cleanup -->|"pool of 1"| neon

  gha -.->|"1 migrate, direct connection"| neon
  gha -.->|"2 sync web build,<br/>invalidate cache"| s3web
  gha -.->|"3 update function code"| api
  gha -.->|"tofu apply"| state
  gha -.->|"pg_dump"| backup
  ssm -.->|"read by OpenTofu at deploy,<br/>injected as Lambda env vars"| api
```

Why one distribution: the browser sees a single origin, so the `SameSite=Lax` session cookie from [ADR 0008](0008-accounts-sessions-and-password-policy.md) works on the default `cloudfront.net` address and later on a custom domain with no change.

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
- **Database connections:** pool size 1 to 2 per instance, and Neon's pooled connection string. `createDb` sets no pool size today, so `pg` defaults to 10 per instance; add an option so Lambda can set it to 1 or 2. Migrations need their own connection without the API's 10 second `statement_timeout`.
- **Mail:** SES is called with the function's IAM role, not stored keys.
- **Large uploads:** the 6 MB limit means media will go straight to S3 through presigned URLs, not through the API.

## Capacity and operating signals

**Account quota (observed 2026-12-10).** Service Quotas for Lambda shows an applied limit of **10 concurrent executions** on this account, against an AWS default of 1,000. AWS reduces the limit on new accounts ([Lambda quotas](https://docs.aws.amazon.com/lambda/latest/dg/gettingstarted-limits.html)). One instance serves one request at a time, so at most 10 requests run at once, shared by the API and the cleanup function. AWS may also refuse any reserved concurrency that would leave too little unreserved, so we do not plan to use reserved concurrency to cap the API.

**Expected load (estimate, not measured).** About 1,000 users a day at 30 to 100 API calls each is 30k to 100k requests a day. Peak is roughly 10 requests a second, so 1 to 5 instances. That is within 10. A burst is not: a troop of 40 logging in at once, with argon2 hashing taking a few hundred milliseconds each, could need 40 instances. Throttled requests fail; the browser does not retry a 429 by itself. Break-even against a roughly $9 always-on box is about 200k requests a day, several times above this load.

**Actions**

1. Request an increase to 1,000 in Service Quotas (Lambda, Concurrent executions) before launch. A new account may be refused until it has usage; if so, open a support case.
2. Start the API at 1024 MB of memory so logins get more CPU and free the instance sooner. Tune down after measuring.
3. Load test the deployed API before launch, for example 30 parallel logins, and read the Throttles metric. The run is pending: the script and procedure are in [docs/load-test.md](../load-test.md), and there are no results yet.
   To link throttles to logins, the login route writes one log line per request in CloudWatch Embedded Metric Format (EMF). CloudWatch turns it into two custom metrics, `LoginCount` and `LoginDurationMs`, with no dimensions and no `PutMetricData` call, so the handler gets no extra permission, latency or failure path. Each custom metric costs about $0.30 a month (from memory, not re-checked). We compare `LoginCount` with `ConcurrentExecutions` and `Throttles` for the same minutes on the dashboard. Without it the metrics cannot tell a login burst from other traffic, because Lambda metrics carry no route.
   The line also carries `requestId` as a property, which stays out of the metric. The `REPORT` line has the same id, so a Logs Insights query can join them to see whether a login hit a cold start. Each Lambda instance writes its own log stream, so `@logStream` shows which instance served it. Never use an instance id, email or IP as a metric dimension: each value becomes a new billed metric. A 429 from `@fastify/rate-limit` shows in the app logs while `Throttles` stays at 0; a Lambda throttle does the opposite and leaves no app log line.
4. Neon Free allows 100 CU-hours a month. With 10 or more active hours a day at 0.25 CU that is about 75, which is close. Check Neon's usage page weekly. Neon usage is not in CloudWatch.
5. Request SES production access before real scouts register: new SES accounts are, as far as I recall, limited to 200 emails a day to verified addresses (UNVERIFIED).

**Alarms.** Eight CloudWatch alarms notify an SNS email topic. Thresholds are starting points to tune after the first weeks. AWS charges per alarm beyond a small free allowance (not re-checked), which is why the set is small.

| #   | Alarm                                                                             | Starting threshold                 | Signal                                                   |
| --- | --------------------------------------------------------------------------------- | ---------------------------------- | -------------------------------------------------------- |
| 1   | Lambda `Throttles`                                                                | any                                | We hit the concurrency limit. The first alarm to expect. |
| 2   | Lambda `Errors`                                                                   | more than 5 in 5 minutes           | The API is failing.                                      |
| 3   | Lambda `Duration` p95                                                             | over 1.5 s for 15 minutes          | Slow handlers, or Neon wake-ups adding up.               |
| 4   | Cold-start share, from `REPORT` log lines with `InitDuration` (log metric filter) | over 15% of invocations for 1 hour | Traffic is too thin or spiky for Lambda.                 |
| 5   | CloudFront `5xxErrorRate`                                                         | over 1% for 10 minutes             | Users see errors.                                        |
| 6   | AWS Budget on Lambda spend                                                        | over $10 a month                   | Lambda costs more than an always-on box.                 |
| 7   | SES `Reputation.BounceRate`                                                       | over 5%                            | Mail is at risk of being blocked.                        |
| 8   | App log filter for "too many connections" or pool timeouts                        | any                                | Database connection pressure.                            |

**Dashboard.** One CloudWatch dashboard: Invocations, Errors and Throttles; Duration p50, p95, p99; `ConcurrentExecutions`; cold-start count and share; `LoginCount` and `LoginDurationMs`; CloudFront requests and 5xx rate; SES sends and bounces. CloudFront origin latency needs the paid additional-metrics option and is left out.

## Revisit when

- Throttling continues after a quota increase, or AWS refuses the increase.
- Cold-start share stays above 15%, or p95 latency above 1.5 s, for a week.
- Lambda spend passes $10 a month, or traffic passes about 200k requests a day.

- Cold starts hurt real users, or traffic is steady enough that an always-on box is cheaper than per-request pricing.
- We need long-lived connections (WebSockets) or request bodies over 6 MB through the API.
- In-memory state becomes a problem and moving it to Postgres is not enough.
- Extra funding arrives and an always-on setup (RDS plus a container) becomes affordable.

The move is cheap because `buildApp()` is host-agnostic. Wrapping it in a container or a plain `listen` call is already how `server.ts` works.
