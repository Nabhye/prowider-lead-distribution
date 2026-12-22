# Prowider – Lead Generation & Automatic Distribution System

A mini lead-distribution platform. Customers submit enquiries, and each enquiry is automatically delivered to **exactly three
providers** using persisted allocation rules, a fair persistent round-robin and monthly quotas. Provider dashboards update
live, and subscriptions are activated only by a verified, idempotent payment webhook.

| | |
|---|---|
| **Live demo** | https://prowider-leads-nabhye.vercel.app |
| **Repository** | https://github.com/Nabhye/prowider-lead-distribution |
| **Test tools password** | shared separately with evaluators (`TEST_TOOLS_PASSWORD`) |

**Pages:** [`/request-service`](https://prowider-leads-nabhye.vercel.app/request-service) (public form) · [`/dashboard`](https://prowider-leads-nabhye.vercel.app/dashboard) (all 8 providers, live) · [`/test-tools`](https://prowider-leads-nabhye.vercel.app/test-tools) (password-protected test panel)

---

## Tech stack

- **Next.js 15** (App Router, React 19, TypeScript): frontend and API routes
- **PostgreSQL** with **Prisma ORM** (migrations in `prisma/migrations`)
- **Server-Sent Events** for real-time dashboard updates
- **Zod** for server-side validation; **Tailwind CSS v4** for styling
- Local dev DB: `embedded-postgres` (a real PostgreSQL 17 server from npm; no Docker needed)

---

## Quick start (local)

Requires Node.js 20+.

```bash
npm install                 # also runs `prisma generate`
cp .env.example .env        # then fill in the values (see below)

# Terminal 1 – start a local PostgreSQL (data persisted in ./.pgdata)
npm run db:start

# Terminal 2
npx prisma migrate deploy   # create tables
npm run db:seed             # 3 services, 8 providers, allocation rules
npm run dev                 # http://localhost:3000
```

For the local embedded DB use:

```
DATABASE_URL="postgresql://prowider:prowider@localhost:5433/prowider?connection_limit=25"
DATABASE_URL_UNPOOLED="postgresql://prowider:prowider@localhost:5433/prowider"
```

You can use any other PostgreSQL instead (local install, Docker, Neon, Supabase). Just set the two URLs.

### Environment variables

| Variable | Purpose |
|---|---|
| `DATABASE_URL` | Postgres connection used by the app (use the *pooled* URL on Neon/Supabase) |
| `DATABASE_URL_UNPOOLED` | Direct (non-pooled) connection used by `prisma migrate` |
| `WEBHOOK_SECRET` | Shared secret for HMAC-SHA256 webhook signatures |
| `ADMIN_SESSION_SECRET` | Signs the `/test-tools` admin session cookie |
| `TEST_TOOLS_PASSWORD` | Password to unlock `/test-tools` |

Generate secrets with `node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"`.

### Scripts

| Script | |
|---|---|
| `npm run dev` / `build` / `start` | Next.js |
| `npm run db:start` | Start local embedded PostgreSQL on port 5433 |
| `npm run db:migrate` | `prisma migrate dev` (create new migrations) |
| `npm run db:deploy` | `prisma migrate deploy` (apply migrations, for production) |
| `npm run db:seed` | Idempotent seed (safe to re-run) |
| `npm run test:concurrency` | Fires 20 simultaneous leads + a duplicate race at `BASE_URL` (default `http://localhost:3000`), then checks DB invariants |

---

## Deployment (Vercel + Neon)

1. Import the GitHub repo into Vercel (framework: Next.js).
2. In the Vercel project: **Storage → Create → Neon**, connected to the project. This injects `DATABASE_URL` (pooled)
   and `DATABASE_URL_UNPOOLED` (direct).
3. Add `WEBHOOK_SECRET`, `ADMIN_SESSION_SECRET` and `TEST_TOOLS_PASSWORD` as environment variables.
4. Deploy. Vercel runs `npm run vercel-build`, which is
   `prisma generate && prisma migrate deploy && prisma db seed && next build`. Migrations and the idempotent seed run
   automatically on every deploy, so no manual database step is needed.

---

## API documentation

All responses are JSON. Validation errors return `422` with a `fields` map.

### Public

| Method & path | Description |
|---|---|
| `POST /api/leads` | Submit an enquiry. Body: `{ customerName, mobile, city, serviceId (1-3), description }`. **201** `{ leadId, status: "ALLOCATED" \| "PENDING_ALLOCATION", assignedProviderIds, pendingReason }` · **409** duplicate mobile+service · **422** validation |
| `GET /api/providers` | All providers with services, monthly quota, used, remaining, total leads, subscription status |
| `GET /api/providers/:id/leads?search=&serviceId=&page=&pageSize=` | Leads received by a provider (search by name/mobile/city/description, filter by service, paginated) |
| `GET /api/services` | The three services |
| `GET /api/events` | **Server-Sent Events** stream; emits `update` whenever dashboard data changes |
| `POST /api/subscribe` | Body `{ providerId }`. Creates a **PENDING** payment and returns `{ paymentId, orderId, amount }`. Does **not** activate anything |
| `POST /api/webhook/payment-success` | Payment gateway callback (see *Webhook security*). Handles `payment.succeeded` and `payment.failed` |

Webhook body:

```json
{ "id": "evt_123", "type": "payment.succeeded", "created": 1766390000,
  "data": { "order_id": "order_abc", "amount": 99900, "currency": "INR", "failure_reason": "optional" } }
```

Header: `x-prowider-signature: t=<unix-ts>,v1=<hex HMAC_SHA256(WEBHOOK_SECRET, "<t>.<raw body>")>`

Responses: `200 PROCESSED` · `200 DUPLICATE` (event id already processed) · `200 IGNORED` (payment already finalised) ·
`401 REJECTED` (bad, missing or stale signature) · `400` (malformed or amount mismatch) · `404` (unknown order).

### Admin (require `/test-tools` session cookie, otherwise 401)

| Method & path | Description |
|---|---|
| `POST /api/admin/login` / `logout` | Body `{ password }` → sets an httpOnly signed cookie (8h) |
| `GET /api/admin/overview` | Quotas, pending allocations, notification stats, payments, webhook history, rotation cursors |
| `POST /api/admin/simulate-payment` | Body `{ providerId, scenario: "success" \| "failed" \| "duplicate" \| "invalid_signature" }`. Acts as the gateway |
| `POST /api/admin/retry-allocations` | Re-run allocation for `PENDING_ALLOCATION` leads |
| `POST /api/admin/retry-notifications` | Re-send failed provider e-mails |
| `POST /api/admin/settings` | `{ simulateEmailFailure: boolean }`: simulate an e-mail outage |
| `PATCH /api/admin/providers/:id` | `{ isActive: boolean }` |
| `POST /api/admin/reset` | Clear leads, payments and history; restore quotas (providers and rules kept) |

---

## Database design

```
services ─┬─< provider_services >─┬─ providers
          ├─< allocation_rules  >─┤      │
          ├── rotation_state      │      ├─< payments ─< payment_events
          └─< leads ─< lead_assignments >┘
                           └── notifications (1:1)
processed_webhook_events (idempotency ledger)   app_settings (runtime toggles)
```

| Table | Key points |
|---|---|
| `services` | 3 services; `providers_per_lead = 3` |
| `providers` | `is_active`, `monthly_quota` (10), `quota_used` + `quota_period` (`YYYY-MM`, IST), `subscription_status` |
| `provider_services` | Which services each provider offers |
| `allocation_rules` | `(service, provider, type MANDATORY\|ROTATION, position)`: the business rules live in the DB, not in code. `UNIQUE(service_id, provider_id)` |
| `rotation_state` | Persistent round-robin cursor per service |
| `leads` | `status ALLOCATED \| PENDING_ALLOCATION`, `pending_reason`. **`UNIQUE(mobile, service_id)`** |
| `lead_assignments` | `reason MANDATORY\|ROTATION`. **`UNIQUE(lead_id, provider_id)`** |
| `notifications` | One per assignment (`UNIQUE(assignment_id)`): `PENDING/SENDING/SENT/FAILED`, attempts, last error |
| `payments` | `gateway_order_id UNIQUE`, `PENDING/SUCCEEDED/FAILED`, amount |
| `processed_webhook_events` | `event_id PRIMARY KEY`: makes webhook processing idempotent |
| `payment_events` | Full history of every webhook call, including duplicates and rejections |

---

## Lead distribution & concurrency

**Rules** (seeded into `allocation_rules`):

| Service | Mandatory | Rotation pool → slots |
|---|---|---|
| 1 | P1 | P2, P3, P4 → 2 |
| 2 | P5 | P6, P7, P8 → 2 |
| 3 | P1, P4 | P2, P3, P5, P6, P7, P8 → 1 |

**Algorithm** (`src/lib/allocation.ts`), all inside **one transaction**:

1. `pg_advisory_xact_lock(...)` serialises allocations across *all* server instances. The lock is released automatically on
   commit or rollback, so a crash can never leave it held.
2. Insert the lead. `UNIQUE(mobile, service_id)` rejects duplicates, and is race-proof even for simultaneous submissions.
3. Load the rules. If any **mandatory** provider is inactive or out of quota, the lead is saved as
   `PENDING_ALLOCATION` with the reason (e.g. *"Mandatory provider unavailable: Provider 1 (monthly quota exhausted)"*).
   The rules are never silently bent.
4. Fill the remaining slots by walking the rotation pool from the persisted cursor and skipping inactive or full providers.
   If there are not enough eligible providers, the lead goes to pending with the reason.
5. Consume quota with an **atomic conditional UPDATE**
   (`... SET quota_used = quota_used + 1 WHERE id = ? AND is_active AND quota_used < monthly_quota`). If it affects 0 rows,
   the whole transaction rolls back, so quota can never go over 10.
6. Insert assignments (`UNIQUE(lead_id, provider_id)`) plus their notification rows, advance the cursor past the last provider
   used, and mark the lead `ALLOCATED`.

Steps 2–6 commit together, so there are **no partial allocations**. Fairness: with pool `[2,3,4]` and 2 slots, successive
Service 1 leads go to `{2,3} → {4,2} → {3,4} → …`, so each provider gets an equal share. Monthly quotas reset lazily when
`quota_period` differs from the current IST month.

Pending leads can be re-allocated from `/test-tools` (*Retry pending allocations*), for example after a payment resets a
provider's quota.

**Verified:** `npm run test:concurrency` fires 20 simultaneous enquiries and 10 identical duplicates, then checks in SQL that
there are no duplicate leads or assignments, every allocated lead has exactly 3 providers, every mandatory rule is satisfied,
and no provider is over quota.

## Notifications: error handling & recovery

The lead and its assignments are committed **before** any e-mail is attempted, and e-mails are sent after the response
(`after()`). Each assignment has one notification row. A failure is stored (`FAILED`, attempts, last error), and **Retry
failed notifications** re-sends only those rows. Workers claim a row with a conditional update (`PENDING/FAILED → SENDING`),
so concurrent retries never double-send, and retries never touch assignments. The e-mail transport is simulated (toggle an
outage in `/test-tools`); swap `sendEmail()` in `src/lib/notifications.ts` for Resend, SES or Nodemailer in production.

## Webhook security & duplicate prevention

- **Signature:** HMAC-SHA256 over `"<timestamp>.<raw body>"` with `WEBHOOK_SECRET`, compared with `crypto.timingSafeEqual`.
  Timestamps older than 5 minutes are rejected (replay protection). Tampered bodies fail verification.
- **Duplicate events:** the event id is inserted into `processed_webhook_events` (primary key) **in the same transaction**
  that applies the payment. A replay (even concurrent) hits the key and is recorded as `DUPLICATE` with no side effects.
- **Duplicate payments:** the payment moves `PENDING → SUCCEEDED` with a conditional update (`WHERE status = 'PENDING'`),
  so even a *new* event id for an already-paid order cannot reset the quota twice (`IGNORED`).
- **Failed payments:** `payment.failed` marks the payment `FAILED` with a reason, and the subscription is not activated.
- **History:** every call (processed, duplicate, ignored, rejected) is stored in `payment_events`.
- **The frontend can't activate subscriptions:** `/api/subscribe` only creates a pending payment. Activation happens only in
  the verified webhook. The `/test-tools` simulator is behind an httpOnly, HMAC-signed admin session and signs events
  server-side, so the secret never reaches the browser.

## Real-time dashboard

`GET /api/events` is an SSE stream. It checks a cheap database fingerprint (counts and latest `updated_at` of leads,
assignments, providers and notifications) every 1.5 s and pushes `update` when it changes. The dashboard then refetches
provider stats and lead lists, and highlights new leads. Because change detection reads the DB rather than in-process memory,
it works across serverless instances. Streams close after ~50 s and `EventSource` reconnects automatically, with a slow
polling fallback as a safety net.

---

## How to test (evaluator checklist)

1. Open `/dashboard` in one tab and `/request-service` in another. Submit an enquiry, and it appears on 3 provider cards
   without a refresh.
2. Submit the same mobile + service again → *already submitted*. Same mobile with a different service → accepted.
3. `/test-tools` → *Generate 20 leads simultaneously*. Every request succeeds, and once mandatory providers reach 10 leads,
   new leads show as pending with a reason.
4. *Duplicate race test* → exactly 1 created and 4 rejected.
5. *Simulate successful / failed payment*, *Trigger duplicate webhooks*, *Test invalid signature*: each shows the webhook
   outcomes and the quota and subscription state before and after.
6. Tick *Simulate e-mail provider outage*, generate a lead (notifications fail but the lead is saved and assigned), untick it,
   then *Retry failed notifications*.
7. Restart the server. All data, quotas and rotation positions persist.

## Project structure

```
prisma/              schema.prisma, migrations/, seed.ts
scripts/             dev-db.mjs (local Postgres), concurrency-test.ts
src/lib/             allocation.ts  leads.ts  notifications.ts  webhook.ts  dashboard.ts
                     admin-auth.ts  validation.ts  period.ts  prisma.ts  http.ts  useLiveUpdates.ts
src/app/             request-service/  dashboard/  test-tools/  api/…
```
