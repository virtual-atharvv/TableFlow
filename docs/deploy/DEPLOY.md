# TableFlow Deployment Runbook (Staging First -> Production)

This guide is the authoritative, copy-paste deployment runbook for launching TableFlow on **Railway** (`api`, `worker`, `guest`, managed PostgreSQL, managed Redis), **Cloudflare Pages** (`console`), **Cloudflare R2** (media, QR exports, offsite DB backups), **Resend** (transactional receipts & manager alerts), **Stripe** / **Razorpay**, and **GitHub Actions** (`ci.yml` + `deploy.yml`).

> **Mandatory deployment order:** Always provision and rehearse **Staging** end-to-end (including a real test-mode card/UPI payment) **before** deploying Production. Never run dev seed commands (`pnpm seed` or `pnpm seed:scenario`) against staging/production — both refuse `NODE_ENV=production`.

---

## 1. Accounts & Managed Services Checklist

Provision these services in order:
1. **Railway** (`https://railway.com`):
   - Create one Railway Project with two environments: `staging` and `production`.
   - In **each** environment, add:
     - **PostgreSQL 16/17** managed database + create least-privilege runtime role `tableflow_app` (`NOSUPERUSER NOBYPASSRLS`) matching your RLS migrations (`DATABASE_URL` pooled for app runtime, `DATABASE_URL_DIRECT` direct non-pooled for migrations & `LISTEN/NOTIFY`).
     - **Redis 7** managed instance (`rediss://...`).
     - Three services pointing to this repo using our Railway Config-as-Code files:
       - `api` -> `infra/railway/api.railway.json` (Dockerfile `infra/docker/api.Dockerfile`, pre-deploy `pnpm --filter @tableflow/db db:migrate`, healthcheck `/readyz`)
       - `worker` -> `infra/railway/worker.railway.json` (Dockerfile `infra/docker/worker.Dockerfile`)
       - `guest` -> `infra/railway/guest.railway.json` (Dockerfile `infra/docker/guest.Dockerfile`, healthcheck `/readyz`)
2. **Cloudflare**:
   - **Cloudflare Pages** project (e.g. `tableflow-console`) connected to this repo OR deployed via GitHub Actions `deploy.yml`.
     - Build command: `pnpm install --frozen-lockfile && pnpm --filter @tableflow/shared build && pnpm --filter @tableflow/ui build && pnpm --filter @tableflow/console build`
     - Build output directory: `apps/console/dist` (already ships `apps/console/public/_headers` + `_redirects`)
   - **Cloudflare R2** buckets: `tableflow-staging-media` and `tableflow-prod-media` + S3-compatible R2 API Token (Object Read & Write). Enable public custom domain or R2 dev URL for `S3_PUBLIC_BASE_URL` (menu images only; DB backups live under private prefix `BACKUP_R2_PREFIX`).
3. **Resend** (`https://resend.com`): verify sending domain (`mail.yourdomain.com`) with SPF/DKIM DNS records and create an API key (`re_...`).
4. **Payments**:
   - **Stripe**: obtain Sandbox (`sk_test_...`) and Live (`sk_live_...`) secret keys + dedicated Webhook Signing Secrets (`whsec_...`).
   - **Razorpay**: obtain Test (`rzp_test_...`) and Live (`rzp_live_...`) Key ID / Key Secret + dedicated Webhook Secrets.
5. **Observability**:
   - **Sentry** project for Node/HTTP (`SENTRY_DSN`; built-in PII scrubber in `@tableflow/shared` strips emails, Bearer tokens, cookies, and `?k=` QR tokens).
   - **Uptime monitor** (BetterStack / Cloudflare Healthchecks / Checkly) polling `/healthz` and `/readyz`.
   - **Prometheus + Alertmanager** using `infra/alerts/prometheus-rules.yml` and `infra/alerts/alertmanager.yml`.

---

## 2. Generate Cryptographic Secrets (Once per Environment)

Run locally (never commit the output to git):

```bash
./scripts/gen-secrets.sh
```

Save the generated `JWT_ACCESS_SECRET`, `JWT_REFRESH_SECRET`, `GUEST_SESSION_SECRET`, `QR_KEY_ENCRYPTION_KEY`, `DATA_ENCRYPTION_KEY`, and optionally generate Web Push VAPID keys:

```bash
npx web-push generate-vapid-keys
```

---

## 3. Environment Variables Placement

Full reference schema and notes live in [env-matrix.md](env-matrix.md) and [.env.production.example](../../.env.production.example). Place variables accurately in each environment (`staging` uses `sk_test_...` / `rzp_test_...`; `production` uses `sk_live_...` / `rzp_live_...`):

| Target | Exact Variables to Set |
|---|---|
| **Railway `api`** | `NODE_ENV=production`, `DEPLOY_ENV=staging` (or `production`), `API_HOST=0.0.0.0`, `API_PORT=4000`, `TRUST_PROXY=1`, `RAILWAY_DEPLOYMENT_DRAINING_SECONDS=30`, `APP_BASE_DOMAIN`, `GUEST_URL_MODE=path` (or `subdomain`), `API_PUBLIC_URL`, `GUEST_PUBLIC_URL`, `CONSOLE_PUBLIC_URL`, `CORS_ALLOWED_ORIGINS` (optional), `COOKIE_DOMAIN` (empty when `GUEST_URL_MODE=path`), `DATABASE_URL`, `DATABASE_URL_DIRECT`, `REDIS_URL`, `ALLOW_DEGRADED_REDIS=false`, `STICKY_SESSIONS=false`, `WS_TRANSPORTS=websocket`, `MAINTENANCE_MODE=false`, all 5 keys from `gen-secrets.sh`, `S3_*`, `PAYMENT_PROVIDER_DEFAULT`, `STRIPE_*`, `RAZORPAY_*`, `EMAIL_PROVIDER=resend`, `EMAIL_FROM`, `RESEND_API_KEY`, `VAPID_*`, `SENTRY_DSN`, `LOG_LEVEL=info`. Add `PAYMENTS_LIVE_ACK=I_HAVE_RUN_A_TEST_PAYMENT` on Production **only after Step 7**. |
| **Railway `worker`** | `NODE_ENV=production`, `DEPLOY_ENV`, `RAILWAY_DEPLOYMENT_DRAINING_SECONDS=30`, `GUEST_PUBLIC_URL`, `DATABASE_URL`, `DATABASE_URL_DIRECT`, `REDIS_URL`, `ALLOW_DEGRADED_REDIS=false`, `DATA_ENCRYPTION_KEY`, `GUEST_SESSION_SECRET`, `S3_*`, `BACKUP_R2_PREFIX=pg-backups`, `PAYMENT_PROVIDER_DEFAULT`, `STRIPE_SECRET_KEY`, `RAZORPAY_KEY_ID`, `RAZORPAY_KEY_SECRET`, `EMAIL_PROVIDER=resend`, `EMAIL_FROM`, `RESEND_API_KEY`, `SENTRY_DSN`, `LOG_LEVEL=info` (+ `PAYMENTS_LIVE_ACK` on Production after Step 7). |
| **Railway `guest`** | `NODE_ENV=production`, `DEPLOY_ENV`, `RAILWAY_DEPLOYMENT_DRAINING_SECONDS=30`, `APP_BASE_DOMAIN`, `GUEST_URL_MODE`, `API_PUBLIC_URL`, `NEXT_PUBLIC_API_URL=https://api...`, `API_INTERNAL_URL=http://api.railway.internal:4000` (if Railway private networking enabled, else public API URL). |
| **Cloudflare Pages `console`** | Build env var `VITE_API_URL=https://staging-api.yourdomain.com` (Preview/`staging` branch) and `VITE_API_URL=https://api.yourdomain.com` (Production/`main` branch). |
| **GitHub Repo -> Secrets** | `RAILWAY_STAGING_TOKEN` (Project Token created under **Railway Project Settings -> Tokens** for `staging`), `RAILWAY_PROD_TOKEN` (Project Token for `production`), `CLOUDFLARE_API_TOKEN`, `CLOUDFLARE_ACCOUNT_ID`. |
| **GitHub Repo -> Variables** | `CF_PAGES_PROJECT=tableflow-console`, `STAGING_API_URL`, `STAGING_GUEST_URL`, `STAGING_CONSOLE_URL`, `PROD_API_URL`, `PROD_GUEST_URL`, `PROD_CONSOLE_URL`. |
| **GitHub Environments** | Create `staging` and `production` under **Settings -> Environments**. Enable **Required reviewers** on `production`. |

---

## 4. DNS Records (Cloudflare DNS)

Replace `yourdomain.com` with your production domain (use `staging-*.yourdomain.com` for Staging):

| Record | Name | Target | Proxy / Notes |
|---|---|---|---|
| `CNAME` | `api` | Railway `api` domain target | Cloudflare DNS only (gray cloud) or Proxied w/ WebSockets ON |
| `CNAME` | `menu` (and `*.menu` if `GUEST_URL_MODE=subdomain`) | Railway `guest` domain target | SSL Full (strict) |
| `CNAME` | `console` | `<cf-pages-project>.pages.dev` | Cloudflare Proxied |
| `CNAME` | `cdn` | Cloudflare R2 public custom domain | Cached static menu images |
| `TXT` / `MX` | Resend domain (`@` / `send`) | Values shown in Resend Dashboard | Required for receipt deliverability |

---

## 5. Deploy & Bootstrap STAGING First

1. Push/dispatch CI & Staging deploy via GitHub Actions (**Actions -> Deploy -> Run workflow -> `target: staging`**), OR manually with Railway CLI:
   ```bash
   railway up --service api --environment staging --ci
   railway up --service worker --environment staging --ci
   railway up --service guest --environment staging --ci
   ```
   `api.railway.json` runs `pnpm --filter @tableflow/db db:migrate` cleanly from zero before starting HTTP traffic.

2. **Verify Migrations & Health (`ALLOW_DEGRADED_REDIS=false`):**
   ```bash
   API_URL="https://staging-api.yourdomain.com" \
   GUEST_URL="https://staging-menu.yourdomain.com" \
   CONSOLE_URL="https://staging.tableflow-console.pages.dev" \
   SMOKE_WS=1 \
     ./scripts/post-deploy-smoke.sh
   ```

3. **Create First Real Tenant, Venue & Owner Account (No Dev Seed):**
   ```bash
   railway run --service api --environment staging \
     pnpm ops:bootstrap-owner \
     --email owner@yourdomain.com \
     --password 'ReplaceWithStrong16+CharPassphrase!' \
     --name 'Founder Name' \
     --tenant-name 'Spice Hospitality' \
     --venue-name 'Main Dining Hall' \
     --venue-slug 'main-dining' \
     --currency INR \
     --country IN \
     --timezone Asia/Kolkata
   ```
   To onboard additional restaurant tenants later, use:
   ```bash
   pnpm ops:create-tenant --email ... --password ... --tenant-name ... --venue-name ... --venue-slug ...
   ```

---

## 6. Configure Stripe & Razorpay Webhooks

> Configure **Test Mode** webhooks for Staging first, then repeat with **Live Mode** endpoints & secrets for Production.

### Stripe
1. Open **Stripe Dashboard -> Developers -> Webhooks -> Add endpoint**.
2. Set Endpoint URL: `https://<api-domain>/v1/webhooks/stripe`.
3. Select exact events:
   - `checkout.session.completed`
   - `payment_intent.succeeded`
   - `payment_intent.payment_failed`
   - `charge.refunded`
   - `charge.dispute.created`
4. Copy the Signing Secret (`whsec_...`) into `STRIPE_WEBHOOK_SECRET` on both Railway `api` and `worker`.

### Razorpay
1. Open **Razorpay Dashboard -> Settings -> Webhooks -> Add New Webhook** (toggle Test vs Live mode in top bar).
2. Set Webhook URL: `https://<api-domain>/v1/webhooks/razorpay`.
3. Set a high-entropy random Secret string and store the same string in `RAZORPAY_WEBHOOK_SECRET` on Railway `api` and `worker`.
4. Select exact active events:
   - `order.paid`
   - `payment.captured`
   - `payment.failed`
   - `refund.processed`
   - `payment.dispute.created`

---

## 7. Console Setup Wizard & Staging Live Rehearsal

1. Open your **Staging Console** URL and sign in with the Owner email/password created in Step 5.
2. Follow the **First-Login Venue Setup Checklist** banner at the top:
   - Click **Configure Tables** -> create Floor & Tables (`T01`..`T10`) -> click **Download QR Sheet** (or open `/v1/admin/floor/qr-pdf?template=table_tent` to print tent cards).
   - Click **Open Menu Manager** -> import CSV or create categories, menu items, variants, modifiers, allergens, and assign station routing.
   - Open **Admin -> Settings & Tax** -> verify tax mode (`exclusive`/`inclusive`), active payment methods, and `orderMode`.
3. Scan/open a Staging table QR URL (`/v/main-dining/t/T01?k=...`) on a real mobile phone:
   - Browse menu -> customize dish -> submit order -> confirm in Console Staff Inbox -> bump in KDS -> verify WebSocket instant updates.
   - Complete **one Stripe test-mode card payment** (`4242 4242 4242 4242`) and **one Razorpay test-mode payment**.
   - Verify the webhook hits `200`, bill closes cleanly (`paid`), and receipt emails + `/r/{token}` render cleanly.

---

## 8. Promote to PRODUCTION

1. Complete Staging rehearsal above with zero errors.
2. Populate Production secrets in Railway `production` (`sk_live_...`, `whsec_...` live, `rzp_live_...`, Resend live, dedicated prod DB/Redis/R2 keys).
3. Add **`PAYMENTS_LIVE_ACK=I_HAVE_RUN_A_TEST_PAYMENT`** to Railway `production` `api` and `worker`. *(Process boot intentionally fails without this acknowledgement when live keys are detected.)*
4. Tag and push a release (or trigger **Deploy** manually with `target: production`):
   ```bash
   git tag v1.0.0
   git push origin v1.0.0
   ```
5. Approve the **production** GitHub Environment review gate after Staging smoke passes.
6. Run `pnpm ops:bootstrap-owner` once against Production (`railway run --service api --environment production ...`), run `./scripts/post-deploy-smoke.sh --ws`, and execute an initial offsite backup + scratch restore drill:
   ```bash
   ./scripts/backup-db-r2.sh
   RESTORE_DATABASE_URL="postgresql://tableflow_admin:***@scratch:5432/restore_verify" ./scripts/restore-db-r2.sh latest
   ```

---

## 9. Rollback, Maintenance Shield & First-Week Monitoring

### Instant App Rollback
- **Railway (`api`, `worker`, `guest`)**: **Railway Dashboard -> Service -> Deployments -> `... -> Rollback`** on the previous healthy green deployment (Railway CLI does not perform image rollbacks; use Dashboard Rollback).
- **Cloudflare Pages (`console`)**: **Cloudflare Dashboard -> Pages -> Deployments -> Rollback to this deployment**.

### Maintenance Shield (Zero Webhook Drop)
Set **`MAINTENANCE_MODE=true`** on Railway `api` during emergency database interventions:
- Guest & catalog/order writes immediately return **`503 Service Unavailable`** with `Retry-After: 120`.
- **`/healthz`**, **`/readyz`**, **`/metrics`**, **`/v1/auth/*`**, **`/v1/admin/*`**, **`/v1/ops/*`**, and **`/v1/webhooks/*`** stay live so payment webhooks never drop and admins can inspect state.

### Database Failover / Restore
Follow [db-failover-restore.md](../runbooks/db-failover-restore.md) using Railway PostgreSQL PITR or `./scripts/restore-db-r2.sh latest`.

### First-Week Monitoring Checklist (Daily)
- [ ] Verify `/healthz` and `/readyz` (`"postgres":"up"`, `"redis":"up"`) 100% green in external uptime monitor.
- [ ] Review Sentry issues (confirm zero unhandled 500s and zero PII fields present in payloads).
- [ ] Check Prometheus/Alertmanager alerts (`TableFlowOutboxLagHigh`, `TableFlowHttp5xxRateHigh`, `TableFlowPendingPaymentsStale`, `TableFlowWebhookFailures`, `TableFlowEmailQueueAgeHigh`, `TableFlowDbPoolSaturation`, `TableFlowKdsOfflineDuringService`).
- [ ] Confirm nightly `./scripts/backup-db-r2.sh` uploads + `.sha256` verification succeed in Cloudflare R2.
- [ ] Reconcile Stripe/Razorpay settlement totals against Console **Cashier -> EOD Reconciliation** and audit logs.
