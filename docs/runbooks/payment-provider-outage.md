# Runbook: Payment Provider Outage (Stripe / Razorpay)

## Triggers
- Alert `TableFlowPendingPaymentsStale` (`tableflow_payments_pending_over_5m > 0`)
- Alert `TableFlowWebhookFailures`
- Multiple 502/504 responses on `POST /v1/guest/bill/payments/intent`

## Immediate Mitigation (Guest Unblocking)
1. **Toggle Venue to Cash / Bank Transfer / UPI Fallback**:
   Via Staff Console **Admin -> Settings & Flags** or `PATCH /v1/admin/settings`:
   Set `"paymentMethodsEnabled": ["cash", "upi"]` (removing `card` temporarily if card gateway is down).
   In-progress split-bill claims stay locked for active tables; failed intents release claims immediately so another method works without losing selections.
2. **Collect Counter Payments**:
   Waiters and Cashiers use **Cashier -> Confirm Cash / Bank Transfer Received** (`POST /v1/cashier/payments/cash`), which settles bills identically and unlocks session close + digital/email receipt issuance.

## Recovery & Reconciliation
1. Confirm Stripe/Razorpay status pages return healthy.
2. Run stale payment reconciliation (`reconcileStalePendingPayments` via worker or admin check) so any captured payment whose webhook dropped settles automatically.
3. Re-enable `"card"` in `paymentMethodsEnabled` via `PATCH /v1/admin/settings`. All changes record `settings.update` in `audit_logs`.
