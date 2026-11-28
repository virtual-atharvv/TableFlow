# Runbook: KDS Offline & Kitchen Reconnect Recovery

## Triggers
- Alert `TableFlowKdsOfflineDuringService` (`tableflow_kds_devices_online == 0`)
- Tablet battery/Wi-Fi drop at a kitchen station during service

## Immediate Station Rerouting
1. Staff Console **Admin -> Menu / Stations** or `PATCH /v1/admin/routing-rules` can temporarily point the affected station's category/items to `Expo` or a backup station so new confirmed orders never stall.
2. Waiters can track active order items directly on **Console -> Orders Inbox** (`GET /v1/orders`).

## Tablet Recovery
1. Reconnect tablet to Wi-Fi and open `/kds`.
2. KDS immediately fetches `GET /v1/kds/tickets` snapshot and replays missed Socket.IO events via `GET /v1/sync?room=venue:{id}:station:{stationId}&sinceSeq=...`.
3. Wake Lock re-engages automatically; all bump/recall timestamps use authoritative server UTC clocks (`server_ts`).
