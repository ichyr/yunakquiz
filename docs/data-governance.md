# Data governance (stub)

This page records where personal data lives, who handles it and what we still have to decide. It is an engineering record, not legal advice. Have someone qualified review it, and the privacy notice, before real scouts register. Some of them are minors.

Status: stub. Items marked OPEN are not decided. Items marked UNVERIFIED are from memory or secondary sources.

## Which law applies

GDPR applies to an organisation established in the EU or one that targets people in the EU. Hosting in Frankfurt does not by itself make a Ukrainian organisation subject to it. Ukraine has its own personal data law, which is being aligned with GDPR. We build to the GDPR standard because it is stricter and matches our vendors' contracts. OPEN: a legal review of which law applies to which users, and who is the data controller (the developer or the scouting organisation).

## Data inventory

From `apps/api/src/db/schema.ts`, as of this writing. The API stores no Attempts or quiz results; checking happens in the browser (ADR 0001).

| Data                                                       | Where                      | Why                                    | Retention                                                                   |
| ---------------------------------------------------------- | -------------------------- | -------------------------------------- | --------------------------------------------------------------------------- |
| Email address                                              | `users`, `one_time_tokens` | Login, verification, password reset    | Until the Account is deleted. Unverified Accounts are deleted after 7 days. |
| Display name                                               | `users`                    | Shown with the Account and its Quizzes | Until the Account is deleted.                                               |
| Password hash (argon2id, with a pepper) and pepper version | `users`                    | Login                                  | Until the Account is deleted.                                               |
| Role, interface language, created and verified timestamps  | `users`                    | Permissions and the interface          | Until the Account is deleted.                                               |
| Session id, created and last-seen timestamps               | `sessions`                 | Keep the user logged in                | OPEN: session lifetime and cleanup.                                         |
| Quizzes and Categories written by users                    | `quizzes` and related      | The product                            | A deleted Account leaves its Quizzes ownerless, not deleted.                |
| Request logs (ids only, no emails, passwords or cookies)   | CloudWatch Logs            | Operations                             | 30 days (ADR 0011).                                                         |
| Database dumps                                             | Private S3 bucket          | Backup                                 | Last 8 weekly dumps. They contain all of the above.                         |

OPEN: whether an ownerless Quiz that still shows a display name or other personal text needs scrubbing on deletion.

## Hosting and transfers

| Vendor         | Role                                                | What it sees                                                | Location                                                                                       | Transfer basis                                                                                                                                               |
| -------------- | --------------------------------------------------- | ----------------------------------------------------------- | ---------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| AWS            | Processor (Lambda, S3, CloudFront, CloudWatch, SES) | Everything the API handles, logs, dumps, mail               | `eu-central-1` for compute, storage and mail. CloudFront serves from edge locations worldwide. | AWS GDPR DPA. AWS is a US company; check its Data Privacy Framework status and clauses. UNVERIFIED.                                                          |
| Neon           | Processor (database)                                | All rows in the table above                                 | `aws-eu-central-1`, fixed at project creation (ADR 0014)                                       | Neon's DPA refers to the EU standard contractual clauses. Whether it binds Free customers is UNVERIFIED. Neon's plans page lists GDPR under Scale, not Free. |
| Gmail (sender) | Mail sender for the MVP                             | Sender address only; recipients' addresses pass through SES | n/a                                                                                            | OPEN: confirm Google is not a processor of user data in this setup.                                                                                          |
| GitHub         | Runs CI; holds the repo and secrets                 | No user data, except what we put in secrets                 | US                                                                                             | Not a processor of user data. Never put user data in CI logs or artifacts.                                                                                   |

Traffic between the API and Neon crosses the public internet over TLS with certificate checks (ADR 0014, decision 23).

## Security measures

TLS everywhere. Passwords hashed with argon2id and a pepper ([password-hashing.md](password-hashing.md)). Secrets in SSM Parameter Store (ADR 0012). Least-privilege database roles (migrations spec, Phase 3). Logs hold ids only. The cleanup job removes unverified Accounts after 7 days.

## Procedures

- **Access and deletion requests:** a user can change and delete their own Account in the app (`src/account.ts`). OPEN: how someone without access, or a parent, asks us for their data, and who answers.
- **Data breach:** the supervisory authority must be told within 72 hours of becoming aware, under GDPR. OPEN: who decides, who reports, and which authority applies. The CloudWatch alarms in ADR 0011 are the detection start.
- **Record of processing (Article 30):** the two tables above are the starting point. Small organisations are partly exempt, but regular processing of minors' data usually removes the exemption. Keep it.
- **Impact assessment (DPIA):** OPEN: decide whether processing minors' data at this scale needs one.

## User-facing documents

- **Privacy notice: required.** Collecting personal data directly means telling people who is responsible, what we collect, why, who receives it, how long we keep it and how to exercise their rights. A short page linked from registration is enough. OPEN: write it, in Ukrainian and English.
- **Terms of service or EULA: not required by GDPR.** Recommended for acceptable use and for user-written Quizzes. OPEN.
- **Cookie banner: probably not needed.** The session cookie that login needs is exempt from consent. A banner is needed only if we add analytics or tracking.
- **Minors:** the age at which a child can consent alone is 13 to 16, depending on the country. OPEN: whether registration needs parental consent or an age gate, and whether the scouting organisation already collects consent.

## Decisions needed before real scouts register

1. Who is the controller, and which law applies to which users.
2. Whether Neon's DPA covers the Free plan, or whether to upgrade Neon or move to RDS (ADR 0014).
3. Parental consent and age handling.
4. The privacy notice and a breach and request procedure.
