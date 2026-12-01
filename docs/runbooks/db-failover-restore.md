# Runbook: PostgreSQL Pool Saturation, Failover & Restore Drill

## Triggers
- Alert `TableFlowDbPoolSaturation` (`> 80%` active connections for 2 min)
- `/readyz` reports `"postgres": "down"` (`503`)

## Connection Pool Triage
1. Inspect active locks / long-running queries in PostgreSQL (`pg_stat_activity`).
2. Confirm statement timeouts and `withTenantDb` transactions are committing promptly without external network calls inside SQL transactions.
3. Scale read traffic or terminate wedged idle-in-transaction connections safely.

## Backup & Restore Verification (RPO <= 5 min, RTO <= 1 h)
Execute the verified automated drill script against a scratch database:
```bash
./scripts/with-local-pg.sh ./scripts/backup-restore-drill.sh
```
In staging/production:
1. Ensure PITR WAL archiving is continuous (`archive_mode = on`).
2. Restore base backup + replay WAL up to target recovery timestamp (`recovery_target_time`).
3. Verify row counts, **pg_policies** (`FORCE ROW LEVEL SECURITY` intact across all 45+ tenant tables), and **append-only triggers** (`audit_logs`, `order_events`, `loyalty_ledger`) before cutover.

## Automated R2 Offsite Backups & Uptime Checks
- Daily/hourly logical backup to Cloudflare R2:
  ```bash
  ./scripts/backup-db-r2.sh
  ```
- Verified R2 restore into a fresh scratch DB (`RESTORE_DATABASE_URL` required):
  ```bash
  RESTORE_DATABASE_URL="postgresql://tableflow_admin:***@scratch:5432/restore_check" ./scripts/restore-db-r2.sh latest
  ```
- External uptime monitors MUST poll BOTH `/healthz` (process liveness) and `/readyz` (PostgreSQL + Redis `200` / `503`), plus Alertmanager webhook routing configured in `infra/alerts/alertmanager.yml` matching `infra/alerts/prometheus-rules.yml`.

## Last Executed Drill Evidence
- **Date**: `2026-11-28` (`PG 17.12`)
- **Backup dump size**: `6,041,101 bytes`
- **Verified restored objects**: `58` RLS policies, `3` append-only triggers, complete venue catalog & deals restored cleanly
- **Measured RTO**: `702 ms` (target `<= 1 h`)
