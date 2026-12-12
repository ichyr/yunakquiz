# Load test: parallel logins

Pre-launch check of a troop-sized login burst ([#102](https://github.com/ichyr/yunakquiz/issues/102), [ADR 0011](adr/0011-api-runs-on-lambda.md#capacity-and-operating-signals)). Run it against your own stack only. It has not yet been run against a deployed one.

## What the script does

`apps/api/scripts/load-test.ts`:

1. Removes any load test Accounts left by an earlier run.
2. Creates `LOAD_LOGINS` (default 30) verified Accounts, `<run>-<n>@load-test.invalid`, straight in the database. No mail is sent, so nothing bounces off SES.
3. Sends all the `POST /api/login` requests at once, through `WEB_URL`, with the headers the web app sends (including `x-amz-content-sha256`, which CloudFront needs).
4. Removes the Accounts and their sessions, also when the run fails, then prints a report.

It exits with a non-zero code unless every login succeeded.

## Login rate limits

One address may try 20 logins per 15 minutes ([ADR 0008](adr/0008-accounts-sessions-and-password-policy.md)). The counter is **per Lambda instance**, and all 30 logins come from your one address. The test does not bypass or raise the limit.

- Against a local API (one instance) a run gives 20 successes and 10 `rateLimited`. That is expected.
- On the deployed stack the burst spreads over instances, so `rateLimited` should be 0. It may not be: warm instances keep their counters. Wait 15 minutes between runs.
- A rate-limited login is refused before any password hashing, so it loads almost nothing. A run with `rateLimited` above 0 tested a smaller burst; record it as such.
- The same limit applies to a troop behind one Wi-Fi address. Treat `rateLimited` as a finding, not only as test noise.

## Run it

Needs AWS access to the stack (see [infra.md](infra.md)). From the repo root:

```
export AWS_PROFILE=yunakquiz AWS_REGION=eu-central-1
secret() { aws ssm get-parameter --with-decryption --name "/yunakquiz/production/$1" --query Parameter.Value --output text; }
export DATABASE_URL="$(secret DATABASE_URL)" PASSWORD_PEPPERS="$(secret PASSWORD_PEPPERS)"
export WEB_URL="$(tofu -chdir=infra output -raw web_url)"

aws lambda get-account-settings --query AccountLimit.ConcurrentExecutions   # note the quota
pnpm --filter @yunakquiz/api load-test

unset DATABASE_URL PASSWORD_PEPPERS
```

The secrets stay in your shell's environment; do not write them to a file. If you stop a run with Ctrl-C, remove its Accounts with `pnpm --filter @yunakquiz/api load-test remove` (same `DATABASE_URL`).

The report:

| Field         | Meaning                                                                        |
| ------------- | ------------------------------------------------------------------------------ |
| `ok`          | Successful logins.                                                             |
| `rateLimited` | 429 from the API's own limiter.                                                |
| `throttled`   | Any other 429: Lambda had no free instance. Check it against `Throttles`.      |
| `failed`      | Everything else, broken down by status in `failures`.                          |
| `durationMs`  | Successful logins as seen from your machine, including network and cold start. |
| `window`      | Whole minutes around the burst, for the queries below.                         |

If every login fails with 401, your `PASSWORD_PEPPERS` or `DATABASE_URL` is not the one the function uses.

To try the script locally, start the API (`pnpm dev:api`) and run it with that API's `DATABASE_URL`, `PASSWORD_PEPPERS`, `WEB_URL=http://localhost:3000` and `NODE_ENV=development`.

## Read CloudWatch

Wait about 5 minutes for the metrics, then set `START` and `END` from the report's `window`. Run on its own, with no other traffic, so the numbers belong to the test.

```
export START=<window.start> END=<window.end>
metric() { aws cloudwatch get-metric-statistics --region eu-central-1 --start-time "$START" --end-time "$END" --period 300 --output table "$@"; }
api=Name=FunctionName,Value=yunakquiz-api

# Throttles, invocations, invocation errors
for m in Throttles Invocations Errors; do
  metric --namespace AWS/Lambda --metric-name $m --dimensions $api --statistics Sum
done
# Peak concurrent executions, account-wide (the quota is shared)
metric --namespace AWS/Lambda --metric-name ConcurrentExecutions --statistics Maximum
# Login count and duration inside the API
metric --namespace Yunakquiz --metric-name LoginCount --statistics Sum
metric --namespace Yunakquiz --metric-name LoginDurationMs --extended-statistics p50 p95
metric --namespace Yunakquiz --metric-name LoginDurationMs --statistics Maximum
# Lambda duration, cold starts, database connection errors
metric --namespace AWS/Lambda --metric-name Duration --dimensions $api --extended-statistics p50 p95
metric --namespace Yunakquiz --metric-name ColdStarts --statistics Sum
metric --namespace Yunakquiz --metric-name DbConnectionErrors --statistics Sum
# CloudFront 5xx rate in percent (its metrics live in us-east-1)
metric --region us-east-1 --namespace AWS/CloudFront --metric-name 5xxErrorRate --statistics Average \
  --dimensions Name=DistributionId,Value="$(tofu -chdir=infra output -raw web_distribution_id)" Name=Region,Value=Global
```

No datapoints means none happened (or the metric has not arrived yet).

**Error rate.** Lambda `Errors` counts only crashed or timed-out invocations, not a 4xx or 5xx that the API answered. For the API's answers, run this in CloudWatch Logs Insights on `/aws/lambda/yunakquiz-api` over the same window:

```
filter msg = "request completed" | stats count(*) by res.statusCode
```

The login error rate is (`throttled` + `failed`) / `logins`. Throttled requests never reach the API, so they are in no app log and not in `LoginCount`. Rate-limited requests are in both, and their near-zero `LoginDurationMs` pulls the percentiles down.

## Record the result

Add the quota, the report, the CloudWatch numbers and the decisions (memory size, quota, `DB_POOL_SIZE`, rate limit) to [ADR 0011](adr/0011-api-runs-on-lambda.md#capacity-and-operating-signals).
