# Runbook: Redis Unreachable / Degraded Mode

## Triggers
- Alert `TableFlowOutboxLagHigh` (`tableflow_outbox_pending_age_seconds > 30`)
- `/readyz` returns `200` with `"status": "degraded"` and `"redis": "degraded"` (`ALLOW_DEGRADED_REDIS=true`), or `503` when strict mode is enabled.

## Impact & Built-In Degradation
- **REST API stays operational**: Ordering, confirmations, KDS mutations, billing, and receipts persist transactionally in PostgreSQL (`outbox_events`).
- **Rate limits fall back cleanly**: `rate-limit.ts` switches automatically to per-node in-memory sliding buckets until Redis recovers.
- **Realtime delivery degrades to polling**: Clients automatically recover missed events using `GET /v1/sync?room=...&sinceSeq=...` without duplicate state.

## Recovery Steps
1. Inspect Redis container / cluster health (`redis-cli ping`, AOF disk space, maxmemory `noeviction` alerts).
2. Restore Redis connectivity; `RedisManager` reconnects automatically and `/readyz` transitions back to `"status": "ready"`.
3. Verify `outbox_events WHERE published_at IS NULL` drains to `0` within 30 seconds.
