# Runbook: Load Shedding & Audited Support Escalation

## Emergency Load-Shed Mode
Under extreme traffic spike or upstream pressure, shed non-critical engagement workloads while keeping QR ordering, KDS, and payments unaffected:
1. Toggle `"Emergency Load-Shed Mode"` in **Console -> Admin -> Settings & Flags**, or call:
   `PATCH /v1/admin/settings` with `{ "features": { "loadShed": true, "games": false, "rewards": false } }`
2. Verify `/readyz` stabilizes and `http_req_duration` p95 stays under 150 ms reads / 300 ms writes (`tests/load/k6-dining-flow.js`).
3. Reverse by restoring `"loadShed": false, "games": true, "rewards": true`. Both changes emit `settings.update` in `audit_logs`.

## Support Tooling & Impersonation Governance (§18 P11)
- Support engineers **never** query `tableflow` superuser credentials for routine debugging and **never** alter financial (`bills`, `payments`), `audit_logs`, `order_events`, or `loyalty_ledger` rows.
- Every tenant inspection uses scoped JWT access after documented venue owner consent (`consent_ref`), producing an immutable `audit_logs` trace (`ip`, `ua`, `actor_id`).
- PII fields (`guest_profiles.email_enc`, `wifi_configs.password_enc`) remain AES-256-GCM encrypted at rest and redacted in structured Pino logs.
