#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const implPath = path.join(rootDir, 'implementation.md');
const outCsvPath = path.join(rootDir, 'docs/verification/traceability.csv');

/**
 * Criterion catalog mapping every parsed §8 / §18 criterion (plus hunted §8/§11/§19 anchors)
 * to concrete test file::test name(s) and honest verification status.
 *
 * Allowed statuses:
 * - VERIFIED
 * - PARTIAL (<reason>)
 * - MISSING (<reason>)
 * - N/A (<reason>)
 */
const CRITERIA_MAP = {
  // =========================================================================
  // §8 F1 — QR identity & table sessions
  // =========================================================================
  'F1.A1': {
    tests: [
      'apps/api/src/__tests__/qr-sessions.integration.test.ts::downloads printable QR sheet, rejects tampered QR with 403, and invalidates rotated QR',
    ],
    status: 'VERIFIED',
  },
  'F1.A2': {
    tests: [
      'apps/api/src/__tests__/qr-sessions.integration.test.ts::enforces staff_code and host_approval join modes cleanly',
    ],
    status: 'VERIFIED',
  },
  'F1.A3': {
    tests: [
      'apps/api/src/__tests__/qr-sessions.integration.test.ts::creates exactly one active session under 20 concurrent scans and enforces WS guest room authZ',
      'packages/db/src/__tests__/rls.integration.test.ts::enforces single active session per table via partial unique index',
    ],
    status: 'VERIFIED',
  },

  // =========================================================================
  // §8 F2 — Digital menu
  // =========================================================================
  'F2.A1': {
    tests: [
      'apps/api/src/__tests__/catalog.integration.test.ts::keeps a 150-item venue menu payload <= 120 KB gzipped (images excluded)',
      'apps/e2e/src/a11y-rtl-perf.spec.ts::meets guest menu route Core Web Vitals & JS payload budgets under CDP Slow 4G + 4x CPU throttling',
    ],
    status:
      'PARTIAL (Payload <=120KB gz and CDP Slow 4G LCP verified; real Lighthouse CLI C06 blocked in offline sandbox)',
  },
  'F2.A2': {
    tests: [
      'apps/api/src/__tests__/catalog.integration.test.ts::supports admin catalog CRUD, CSV export, publish, and instant 86 outbox Socket.IO delivery',
      'apps/e2e/src/ui-flows.spec.ts::propagates Admin 86 availability toggle live to Guest menu and updates Floor table ops',
    ],
    status: 'VERIFIED',
  },
  'F2.A3': {
    tests: [
      'packages/shared/src/__tests__/catalog.test.ts::evaluates allergen matrix accurately across contains, may_contain, and modifiers',
    ],
    status: 'VERIFIED',
  },

  // =========================================================================
  // §8 F3 — Cart & ordering
  // =========================================================================
  'F3.A1': {
    tests: [
      'apps/api/src/__tests__/guest-ordering.integration.test.ts::enforces age gate, idempotent server-priced submit, finite stock partial accept, cooldown, and cancel-before-confirm',
    ],
    status: 'VERIFIED',
  },
  'F3.A2': {
    tests: [
      'apps/api/src/__tests__/guest-ordering.integration.test.ts::enforces age gate, idempotent server-priced submit, finite stock partial accept, cooldown, and cancel-before-confirm',
    ],
    status: 'VERIFIED',
  },
  'F3.A3': {
    tests: [
      'apps/api/src/__tests__/guest-ordering.integration.test.ts::supports concurrent 2-phone shared cart edits, WS updates, modifier validation, and item removal',
      'apps/e2e/src/multi-context.spec.ts::executes full 4-context restaurant lifecycle scenarios (a)-(f) and verifies confirm->KDS p95 < 500ms',
    ],
    status: 'VERIFIED',
  },

  // =========================================================================
  // §8 F4 — Staff order management + hunted ops capabilities
  // =========================================================================
  'F4.A1': {
    tests: [
      'apps/api/src/__tests__/staff-orders.integration.test.ts::guards double-confirm race, routes and fires tickets in < 500ms, enforces void RBAC, and supports reject + table ops',
      'apps/e2e/src/multi-context.spec.ts::executes full 4-context restaurant lifecycle scenarios (a)-(f) and verifies confirm->KDS p95 < 500ms',
    ],
    status: 'VERIFIED',
  },
  'F4.A2': {
    tests: [
      'apps/api/src/__tests__/staff-orders.integration.test.ts::guards double-confirm race, routes and fires tickets in < 500ms, enforces void RBAC, and supports reject + table ops',
    ],
    status: 'VERIFIED',
  },
  'F4.A3': {
    tests: [
      'apps/api/src/__tests__/step3-deep-domain-branches.integration.test.ts::exercises isolated v2 settings defaults, cross-venue 403 RBAC, wifi_gate modes, rewards/loyalty phone, joinModes, and deals CRUD',
      'apps/api/src/__tests__/staff-orders.integration.test.ts::covers routing rules, staff-assisted modifiers/variants, station overrides, and error paths',
    ],
    status: 'VERIFIED',
  },
  'F4.COURSE': {
    tests: [
      'apps/api/src/__tests__/step2-gap-closure.integration.test.ts::handles course hold/fire, ESC/POS PrinterAdapter formatting, QR PDF sheet, and menu CSV import',
    ],
    status: 'VERIFIED',
  },
  'F4.MERGE': {
    tests: [
      'apps/api/src/__tests__/step3-deep-domain-branches.integration.test.ts::exercises real session transfer/merge, item void, billing adjust/refund lifecycle, KDS CRUD, SLA escalate & idle expiry',
      'apps/api/src/__tests__/step2-gap-closure.integration.test.ts::supports walk-out ABANDONED reporting, merge shared bill syncing, cashier EOD cash variance, and staff Web Push dispatch',
    ],
    status: 'VERIFIED',
  },
  'F4.PRINTER': {
    tests: [
      'apps/api/src/__tests__/step2-gap-closure.integration.test.ts::handles course hold/fire, ESC/POS PrinterAdapter formatting, QR PDF sheet, and menu CSV import',
    ],
    status: 'VERIFIED',
  },

  // =========================================================================
  // §8 F5 — Kitchen Display System (KDS)
  // =========================================================================
  'F5.A1': {
    tests: [
      'apps/console/src/components/KdsBoard.test.tsx::transitions across warn, urgent, and overdue states on interval ticks and renders allergy banner',
      'apps/console/src/App.test.tsx::renders dark-mode KdsBoard with allergy alert, overdue SLA timer, bump & recall + zero axe violations',
    ],
    status: 'VERIFIED',
  },
  'F5.A2': {
    tests: [
      'apps/api/src/__tests__/kds-60s-chaos.integration.test.ts::recovers cleanly with zero missed or duplicate tickets after 60.5s real wall-clock KDS disconnection',
      'apps/api/src/__tests__/kds.integration.test.ts::runs end-to-end Guest -> Confirm -> KDS Start -> Bump -> Recall -> Serve + reconnect /v1/sync chaos test',
    ],
    status: 'VERIFIED',
  },
  'F5.A3': {
    tests: [
      'apps/console/src/components/KdsBoard.test.tsx::transitions across warn, urgent, and overdue states on interval ticks and renders allergy banner',
      'apps/api/src/__tests__/kds.integration.test.ts::runs end-to-end Guest -> Confirm -> KDS Start -> Bump -> Recall -> Serve + reconnect /v1/sync chaos test',
    ],
    status: 'VERIFIED',
  },

  // =========================================================================
  // §8 F6 — Waiting experience: Wi-Fi, rewards, games
  // =========================================================================
  'F6.A1': {
    tests: [
      'packages/games/src/index.test.ts::produces identical deterministic sequences for identical seeds',
      'packages/games/src/games.test.ts::deterministically initializes and validates TicTacToe solo + 2-player games & rejects illegal moves',
      'packages/games/src/games.test.ts::validates Connect 4 gravity, diagonal/vertical wins, full columns, and determinism property',
    ],
    status: 'VERIFIED',
  },
  'F6.A2': {
    tests: [
      'packages/games/src/forfeit.test.ts::computes deadlines, presence TTL/heartbeats, expiry, and M:SS countdown formatting',
      'packages/games/src/forfeit.test.ts::never forfeits solo or lobby rooms, forfeits when one player expires, and abandons when all expire',
      'packages/games/src/forfeit.test.ts::enforces forfeit reward anti-farming (min moves, table-mode block, pair cooldown, daily cap, idempotency)',
      'apps/api/src/__tests__/game-forfeit.integration.test.ts::enforces real 31s wall-clock cross-table forfeit across 2 API instances AND 29s reconnect cancellation',
      'apps/api/src/__tests__/game-forfeit.integration.test.ts::survives API restart mid-countdown, dedupes two racing sweepers, abandons when both offline, never forfeits solo, & enforces anti-farming',
      'apps/guest/src/components/EngageSheet.test.tsx::shows live "Opponent disconnected, 0:23" countdown and forfeit/abandoned outcome banners',
    ],
    status: 'VERIFIED',
  },
  'F6.A3': {
    tests: [
      'apps/api/src/__tests__/engagement.integration.test.ts::enforces wifi_gate policies, loyalty opt-in/redeem bill discount, and cross-table Socket.IO games + reconnect sync',
      'apps/api/src/__tests__/receipts-reviews.integration.test.ts::queues encrypted receipt emails, renders /v1/r/:token HTML/PDF, tracks bounces, resends, awards review points once, never gates Google link, and alerts manager on <= 3 stars',
    ],
    status: 'VERIFIED',
  },

  // =========================================================================
  // §8 F7 — Call waiter & live floor map
  // =========================================================================
  'F7.A1': {
    tests: [
      'apps/api/src/__tests__/service-requests.integration.test.ts::delivers call-waiter service_request.created events to staff floor map in < 1 s p95 across 20 samples',
    ],
    status: 'VERIFIED',
  },
  'F7.A2': {
    tests: [
      'apps/api/src/__tests__/service-requests.integration.test.ts::supports call waiter coalescing, 30s cooldown, SLA escalation, live floor map, ack & resolve',
    ],
    status: 'VERIFIED',
  },
  'F7.A3': {
    tests: [
      'apps/api/src/__tests__/service-requests.integration.test.ts::enforces waiter section visibility and authorization while keeping unassigned tables and manager view open',
    ],
    status: 'VERIFIED',
  },

  // =========================================================================
  // §8 F8 — Bill, split, tip, payment
  // =========================================================================
  'F8.A1': {
    tests: [
      'packages/shared/src/__tests__/bill.test.ts::maintains accounting identity and zero-drift equal splits across 10,000 golden fuzz inputs',
    ],
    status: 'VERIFIED',
  },
  'F8.A2': {
    tests: [
      'apps/api/src/__tests__/billing.integration.test.ts::handles claim locks, stale bill version 409, idempotent split payments, webhook dedupe, out-of-order guard, and closes session when paid',
    ],
    status: 'VERIFIED',
  },
  'F8.A3': {
    tests: [
      'apps/api/src/__tests__/billing.integration.test.ts::handles claim locks, stale bill version 409, idempotent split payments, webhook dedupe, out-of-order guard, and closes session when paid',
      'apps/api/src/__tests__/billing.integration.test.ts::covers pay_for_others, custom/bank_transfer, razorpay HMAC webhook, failure unlock, and error guards',
    ],
    status: 'VERIFIED',
  },
  'F8.A4': {
    tests: [
      'apps/api/src/__tests__/billing.integration.test.ts::handles claim locks, stale bill version 409, idempotent split payments, webhook dedupe, out-of-order guard, and closes session when paid',
      'apps/guest/src/components/GuestDiningApp.test.tsx::supports splitting bill by item, 409 version recovery, tipping, and mock checkout with zero axe violations',
    ],
    status: 'VERIFIED',
  },
  'F8.CASHIER_RECON': {
    tests: [
      'apps/api/src/__tests__/billing.integration.test.ts::verifies raw-body Stripe HMAC webhook signatures, supports cash capture, cashier adjustments, manager refunds, reconciliation, and stale payment job',
      'apps/api/src/__tests__/step2-gap-closure.integration.test.ts::supports walk-out ABANDONED reporting, merge shared bill syncing, cashier EOD cash variance, and staff Web Push dispatch',
    ],
    status: 'VERIFIED',
  },

  // =========================================================================
  // §8 F9 — Receipts & reviews
  // =========================================================================
  'F9.R1': {
    tests: [
      'apps/api/src/__tests__/receipts-reviews.integration.test.ts::queues encrypted receipt emails, renders /v1/r/:token HTML/PDF, tracks bounces, resends, awards review points once, never gates Google link, and alerts manager on <= 3 stars',
      'apps/api/src/__tests__/step2-gap-closure.integration.test.ts::issues monotonic per-venue per-year sequential receipt numbers (RCP-YYYY-000001) and preserves guest privacy export/erase workflows',
    ],
    status: 'VERIFIED',
  },
  'F9.R2': {
    tests: [
      'apps/worker/src/receipts.test.ts::sends queued HTML+PDF receipts and handles transient failures with exponential backoff up to max attempts',
      'packages/email/src/receipt.test.ts::renders localized EN & HI HTML, plain-text fallback, XSS-escaped items, and valid PDF buffer',
    ],
    status: 'VERIFIED',
  },
  'F9.R3': {
    tests: [
      'apps/api/src/__tests__/receipts-reviews.integration.test.ts::queues encrypted receipt emails, renders /v1/r/:token HTML/PDF, tracks bounces, resends, awards review points once, never gates Google link, and alerts manager on <= 3 stars',
    ],
    status: 'VERIFIED',
  },
  'F9.R4': {
    tests: [
      'apps/api/src/__tests__/receipts-reviews.integration.test.ts::queues encrypted receipt emails, renders /v1/r/:token HTML/PDF, tracks bounces, resends, awards review points once, never gates Google link, and alerts manager on <= 3 stars',
    ],
    status: 'VERIFIED',
  },
  'F9.R5': {
    tests: [
      'apps/api/src/__tests__/receipts-reviews.integration.test.ts::queues encrypted receipt emails, renders /v1/r/:token HTML/PDF, tracks bounces, resends, awards review points once, never gates Google link, and alerts manager on <= 3 stars',
    ],
    status: 'VERIFIED',
  },

  // =========================================================================
  // §8 F10 — Staff Console — Cashier, Floor & Roles
  // =========================================================================
  'F10.R1': {
    tests: [
      'apps/console/src/App.test.tsx::filters navigation strictly by RBAC role permissions',
      'apps/console/src/App.test.tsx::renders dark-mode KdsBoard with allergy alert, overdue SLA timer, bump & recall + zero axe violations',
      'apps/api/src/__tests__/auth-rbac-outbox.integration.test.ts::supports device enrollment, idempotency replay/mismatch, PIN login, and revocation',
    ],
    status: 'VERIFIED',
  },

  // =========================================================================
  // §8 F11 — Admin Dashboard modules
  // =========================================================================
  'F11.M1': {
    tests: [
      'apps/api/src/__tests__/admin-ops-security.integration.test.ts::supports Deals CRUD & schedule-aware simulator, Venue Settings audit diff, Analytics & CSV export, and filtered Audit Log',
    ],
    status: 'VERIFIED',
  },
  'F11.M2': {
    tests: [
      'apps/api/src/__tests__/catalog.integration.test.ts::supports admin catalog CRUD, CSV export, publish, and instant 86 outbox Socket.IO delivery',
      'apps/api/src/__tests__/step2-gap-closure.integration.test.ts::handles course hold/fire, ESC/POS PrinterAdapter formatting, QR PDF sheet, and menu CSV import',
    ],
    status:
      'PARTIAL (Menu CRUD, CSV export/import & instant 86 verified; AVIF/WebP image auto-derivatives pipeline uses upload intent URLs without Sharp worker transform)',
  },
  'F11.M3': {
    tests: [
      'apps/api/src/__tests__/admin-ops-security.integration.test.ts::supports Deals CRUD & schedule-aware simulator, Venue Settings audit diff, Analytics & CSV export, and filtered Audit Log',
      'packages/shared/src/__tests__/deals.test.ts::satisfies discount bounds and determinism across 500 random carts & deal configs (fast-check)',
    ],
    status: 'VERIFIED',
  },
  'F11.M4': {
    tests: [
      'apps/console/src/App.test.tsx::renders FloorEditor SVG map and rotates table QR key version cleanly',
    ],
    status: 'VERIFIED',
  },
  'F11.M5': {
    tests: [
      'apps/api/src/__tests__/qr-sessions.integration.test.ts::downloads printable QR sheet, rejects tampered QR with 403, and invalidates rotated QR',
      'apps/api/src/__tests__/step2-gap-closure.integration.test.ts::handles course hold/fire, ESC/POS PrinterAdapter formatting, QR PDF sheet, and menu CSV import',
    ],
    status: 'VERIFIED',
  },
  'F11.M6': {
    tests: [
      'apps/api/src/__tests__/step3-deep-domain-branches.integration.test.ts::exercises real session transfer/merge, item void, billing adjust/refund lifecycle, KDS CRUD, SLA escalate & idle expiry',
    ],
    status: 'VERIFIED',
  },
  'F11.M7': {
    tests: [
      'apps/api/src/__tests__/auth-rbac-outbox.integration.test.ts::supports device enrollment, idempotency replay/mismatch, PIN login, and revocation',
    ],
    status: 'VERIFIED',
  },
  'F11.M8': {
    tests: [
      'apps/api/src/__tests__/step3-deep-domain-branches.integration.test.ts::exercises isolated v2 settings defaults, cross-venue 403 RBAC, wifi_gate modes, rewards/loyalty phone, joinModes, and deals CRUD',
    ],
    status: 'VERIFIED',
  },
  'F11.M9': {
    tests: [
      'apps/api/src/__tests__/billing.integration.test.ts::covers pay_for_others, custom/bank_transfer, razorpay HMAC webhook, failure unlock, and error guards',
    ],
    status: 'VERIFIED',
  },
  'F11.M10': {
    tests: [
      'apps/api/src/__tests__/admin-ops-security.integration.test.ts::supports Deals CRUD & schedule-aware simulator, Venue Settings audit diff, Analytics & CSV export, and filtered Audit Log',
      'apps/worker/src/retention-reports.test.ts::generates and sends daily operational summary emails to active managers and owners',
    ],
    status: 'VERIFIED',
  },
  'F11.M11': {
    tests: [
      'apps/api/src/__tests__/auth-rbac-outbox.integration.test.ts::covers error paths across auth, devices, audit pagination, and sync',
      'apps/api/src/__tests__/admin-ops-security.integration.test.ts::supports Deals CRUD & schedule-aware simulator, Venue Settings audit diff, Analytics & CSV export, and filtered Audit Log',
    ],
    status: 'VERIFIED',
  },

  // =========================================================================
  // §8 F12 — Notifications
  // =========================================================================
  'F12.R1': {
    tests: [
      'apps/api/src/__tests__/step2-gap-closure.integration.test.ts::supports walk-out ABANDONED reporting, merge shared bill syncing, cashier EOD cash variance, and staff Web Push dispatch',
    ],
    status: 'VERIFIED',
  },
  'F12.R2': {
    tests: [
      'apps/guest/src/components/GuestDiningApp.test.tsx::resolves QR session, filters catalog, customizes item, submits order, and cancels before confirm with zero axe violations',
    ],
    status:
      'PARTIAL (Guest in-page order/bill status toasts and /v1/guest/push/subscriptions verified; browser PushManager prompt requires host VAPID keys)',
  },
  'F12.R3': {
    tests: [
      'apps/api/src/__tests__/service-requests.integration.test.ts::supports call waiter coalescing, 30s cooldown, SLA escalation, live floor map, ack & resolve',
    ],
    status: 'VERIFIED',
  },

  // =========================================================================
  // §11 / §19 Explicit hunted gaps
  // =========================================================================
  'S11.GUEST_PRIVACY': {
    tests: [
      'apps/api/src/__tests__/step2-gap-closure.integration.test.ts::issues monotonic per-venue per-year sequential receipt numbers (RCP-YYYY-000001) and preserves guest privacy export/erase workflows',
      'apps/worker/src/retention-reports.test.ts::expires idle open sessions, purges expired idempotency keys, and anonymizes 24-month inactive guest PII',
    ],
    status: 'VERIFIED',
  },
  'S19.WALKOUT': {
    tests: [
      'packages/shared/src/__tests__/state-machines.test.ts::handles TableSession lifecycle and guards',
      'apps/api/src/__tests__/step2-gap-closure.integration.test.ts::supports walk-out ABANDONED reporting, merge shared bill syncing, cashier EOD cash variance, and staff Web Push dispatch',
    ],
    status: 'VERIFIED',
  },

  // =========================================================================
  // §18 Exit Criteria (P0 - P11)
  // =========================================================================
  'P0.E1': {
    tests: [
      'apps/api/src/__tests__/auth-rbac-outbox.integration.test.ts::registers explicit auth policy on every non-docs route and serves /healthz, /readyz, /metrics',
    ],
    status:
      'PARTIAL (pnpm build & test green offline via local stack; Docker Compose C01-C03 pending human host run)',
  },
  'P0.E2': {
    tests: [
      'apps/api/src/__tests__/redis-adapter.integration.test.ts::reports /readyz up when ALLOW_DEGRADED_REDIS=false and 503 when Redis is unreachable',
    ],
    status: 'VERIFIED',
  },
  'P0.E3': {
    tests: [
      'apps/api/src/__tests__/auth-rbac-outbox.integration.test.ts::authenticates login, rotates refresh tokens, detects reuse, handles logout, and enforces RBAC',
    ],
    status: 'VERIFIED',
  },
  'P0.E4': {
    tests: [
      'packages/db/src/__tests__/rls.integration.test.ts::denies cross-tenant reads and writes across every tenant_id table dynamically',
    ],
    status: 'VERIFIED',
  },
  'P0.E5': {
    tests: [],
    status: 'PARTIAL (CI workflow checked in at .github/workflows/ci.yml; remote GitHub Actions execution unverified offline)',
  },
  'P1.E1': {
    tests: [
      'apps/api/src/__tests__/catalog.integration.test.ts::supports admin catalog CRUD, CSV export, publish, and instant 86 outbox Socket.IO delivery',
    ],
    status: 'VERIFIED',
  },
  'P1.E2': {
    tests: [
      'apps/api/src/__tests__/catalog.integration.test.ts::serves Spice & Co. 45-item seeded menu under 120 KB gzipped with ETag, i18n, filters, and schedules',
      'apps/api/src/__tests__/catalog.integration.test.ts::keeps a 150-item venue menu payload <= 120 KB gzipped (images excluded)',
    ],
    status: 'VERIFIED',
  },
  'P1.E3': {
    tests: [
      'packages/shared/src/__tests__/catalog.test.ts::handles overnight schedules across midnight and DST transitions accurately',
    ],
    status: 'VERIFIED',
  },
  'P1.E4': {
    tests: [
      'apps/api/src/__tests__/catalog.integration.test.ts::supports admin catalog CRUD, CSV export, publish, and instant 86 outbox Socket.IO delivery',
    ],
    status: 'VERIFIED',
  },
  'P2.E1': {
    tests: [
      'apps/api/src/__tests__/qr-sessions.integration.test.ts::downloads printable QR sheet, rejects tampered QR with 403, and invalidates rotated QR',
    ],
    status: 'VERIFIED',
  },
  'P2.E2': {
    tests: [
      'apps/api/src/__tests__/qr-sessions.integration.test.ts::downloads printable QR sheet, rejects tampered QR with 403, and invalidates rotated QR',
    ],
    status: 'VERIFIED',
  },
  'P2.E3': {
    tests: [
      'apps/api/src/__tests__/qr-sessions.integration.test.ts::creates exactly one active session under 20 concurrent scans and enforces WS guest room authZ',
    ],
    status: 'VERIFIED',
  },
  'P2.E4': {
    tests: [
      'apps/api/src/__tests__/qr-sessions.integration.test.ts::downloads printable QR sheet, rejects tampered QR with 403, and invalidates rotated QR',
    ],
    status: 'VERIFIED',
  },
  'P3.E1': {
    tests: [
      'apps/e2e/src/multi-context.spec.ts::executes full 4-context restaurant lifecycle scenarios (a)-(f) and verifies confirm->KDS p95 < 500ms',
    ],
    status: 'VERIFIED',
  },
  'P3.E2': {
    tests: [
      'apps/api/src/__tests__/guest-ordering.integration.test.ts::enforces age gate, idempotent server-priced submit, finite stock partial accept, cooldown, and cancel-before-confirm',
    ],
    status: 'VERIFIED',
  },
  'P3.E3': {
    tests: [
      'apps/e2e/src/a11y-rtl-perf.spec.ts::meets guest menu route Core Web Vitals & JS payload budgets under CDP Slow 4G + 4x CPU throttling',
    ],
    status:
      'PARTIAL (CDP Slow 4G LCP 408ms / CLS 0 / bundle 117.5KB gz verified; real Lighthouse CLI C06 blocked offline)',
  },
  'P4.E1': {
    tests: [
      'apps/api/src/__tests__/staff-orders.integration.test.ts::guards double-confirm race, routes and fires tickets in < 500ms, enforces void RBAC, and supports reject + table ops',
      'apps/e2e/src/multi-context.spec.ts::executes full 4-context restaurant lifecycle scenarios (a)-(f) and verifies confirm->KDS p95 < 500ms',
    ],
    status: 'VERIFIED',
  },
  'P4.E2': {
    tests: [
      'apps/api/src/__tests__/staff-orders.integration.test.ts::guards double-confirm race, routes and fires tickets in < 500ms, enforces void RBAC, and supports reject + table ops',
    ],
    status: 'VERIFIED',
  },
  'P4.E3': {
    tests: [
      'apps/api/src/__tests__/staff-orders.integration.test.ts::guards double-confirm race, routes and fires tickets in < 500ms, enforces void RBAC, and supports reject + table ops',
    ],
    status: 'VERIFIED',
  },
  'P5.E1': {
    tests: [
      'apps/api/src/__tests__/kds-60s-chaos.integration.test.ts::recovers cleanly with zero missed or duplicate tickets after 60.5s real wall-clock KDS disconnection',
    ],
    status: 'VERIFIED',
  },
  'P5.E2': {
    tests: [
      'apps/console/src/components/KdsBoard.test.tsx::transitions across warn, urgent, and overdue states on interval ticks and renders allergy banner',
    ],
    status: 'VERIFIED',
  },
  'P5.E3': {
    tests: [
      'apps/api/src/__tests__/kds.integration.test.ts::runs end-to-end Guest -> Confirm -> KDS Start -> Bump -> Recall -> Serve + reconnect /v1/sync chaos test',
      'apps/e2e/src/multi-context.spec.ts::executes full 4-context restaurant lifecycle scenarios (a)-(f) and verifies confirm->KDS p95 < 500ms',
    ],
    status: 'VERIFIED',
  },
  'P6.E1': {
    tests: [
      'apps/api/src/__tests__/service-requests.integration.test.ts::delivers call-waiter service_request.created events to staff floor map in < 1 s p95 across 20 samples',
    ],
    status: 'VERIFIED',
  },
  'P6.E2': {
    tests: [
      'apps/api/src/__tests__/service-requests.integration.test.ts::supports call waiter coalescing, 30s cooldown, SLA escalation, live floor map, ack & resolve',
    ],
    status: 'VERIFIED',
  },
  'P6.E3': {
    tests: [
      'apps/api/src/__tests__/service-requests.integration.test.ts::enforces waiter section visibility and authorization while keeping unassigned tables and manager view open',
    ],
    status: 'VERIFIED',
  },
  'P7.E1': {
    tests: [
      'packages/payments/src/index.test.ts::handles missing credentials, official Stripe/Razorpay SDK calls, and canceled/disputed webhook variants',
    ],
    status:
      'PARTIAL (Official stripe & razorpay SDKs and webhook verification pass unit tests locally; live Stripe/Razorpay sandbox keys execute in CI/staging)',
  },
  'P7.E2': {
    tests: [
      'apps/api/src/__tests__/billing.integration.test.ts::handles claim locks, stale bill version 409, idempotent split payments, webhook dedupe, out-of-order guard, and closes session when paid',
      'apps/api/src/__tests__/billing.integration.test.ts::covers pay_for_others, custom/bank_transfer, razorpay HMAC webhook, failure unlock, and error guards',
    ],
    status: 'VERIFIED',
  },
  'P7.E3': {
    tests: [
      'packages/shared/src/__tests__/bill.test.ts::maintains accounting identity and zero-drift equal splits across 10,000 golden fuzz inputs',
    ],
    status: 'VERIFIED',
  },
  'P8.E1': {
    tests: [
      'packages/email/src/receipt.test.ts::renders localized EN & HI HTML, plain-text fallback, XSS-escaped items, and valid PDF buffer',
      'packages/email/src/receipt.test.ts::renders service charge, rounding, inclusive/zero-discount modes, and optional fields across EN & HI',
    ],
    status: 'VERIFIED',
  },
  'P8.E2': {
    tests: [
      'apps/api/src/__tests__/receipts-reviews.integration.test.ts::queues encrypted receipt emails, renders /v1/r/:token HTML/PDF, tracks bounces, resends, awards review points once, never gates Google link, and alerts manager on <= 3 stars',
    ],
    status: 'VERIFIED',
  },
  'P8.E3': {
    tests: [
      'apps/api/src/__tests__/receipts-reviews.integration.test.ts::queues encrypted receipt emails, renders /v1/r/:token HTML/PDF, tracks bounces, resends, awards review points once, never gates Google link, and alerts manager on <= 3 stars',
    ],
    status: 'VERIFIED',
  },
  'P9.E1': {
    tests: [
      'packages/games/src/index.test.ts::produces identical deterministic sequences for identical seeds',
      'packages/games/src/games.test.ts::runs deterministic 5-round Trivia Rush with redacted answers for active rounds',
    ],
    status: 'VERIFIED',
  },
  'P9.E2': {
    tests: [
      'apps/api/src/__tests__/engagement.integration.test.ts::enforces wifi_gate policies, loyalty opt-in/redeem bill discount, and cross-table Socket.IO games + reconnect sync',
      'apps/api/src/__tests__/game-forfeit.integration.test.ts::enforces real 31s wall-clock cross-table forfeit across 2 API instances AND 29s reconnect cancellation',
    ],
    status: 'VERIFIED',
  },
  'P9.E3': {
    tests: [
      'apps/api/src/__tests__/receipts-reviews.integration.test.ts::queues encrypted receipt emails, renders /v1/r/:token HTML/PDF, tracks bounces, resends, awards review points once, never gates Google link, and alerts manager on <= 3 stars',
    ],
    status: 'VERIFIED',
  },
  'P9.E4': {
    tests: [
      'apps/api/src/__tests__/engagement.integration.test.ts::enforces wifi_gate policies, loyalty opt-in/redeem bill discount, and cross-table Socket.IO games + reconnect sync',
    ],
    status: 'VERIFIED',
  },
  'P10.E1': {
    tests: [
      'apps/api/src/__tests__/staff-orders.integration.test.ts::guards double-confirm race, routes and fires tickets in < 500ms, enforces void RBAC, and supports reject + table ops',
    ],
    status:
      'PARTIAL (Local benchmarks in docs/verification/perf-honest.md; k6 10-min/2-h load & soak C07 pending host run)',
  },
  'P10.E2': {
    tests: [
      'apps/api/src/__tests__/authz-matrix.integration.test.ts::enforces every non-public authorization, RBAC, revoked-device, cross-session, and cross-tenant expectation against Fastify + PG',
    ],
    status:
      'PARTIAL (AuthZ matrix & HTTP security verified locally; gitleaks/pnpm-audit/semgrep/trivy/ZAP C08-C12 pending host run)',
  },
  'P10.E3': {
    tests: [
      'apps/e2e/src/a11y-rtl-perf.spec.ts::passes real browser axe-core (color-contrast enabled) across Guest & Console screens',
    ],
    status: 'VERIFIED',
  },
  'P11.E1': {
    tests: [],
    status:
      'MISSING (Staging rehearsal & live provider payment journey C16 blocked offline pending host run)',
  },
  'P11.E2': {
    tests: [],
    status: 'PARTIAL (PG backup/restore drill & runbooks exist, final launch sign-off awaits host verification)',
  },
};

function extractCriteriaFromImpl(md) {
  const lines = md.split(/\r?\n/);
  const extracted = [];

  // 1. Parse §8 F1..F8 Acceptance bullets, F9..F12 bullets/table rows
  let inSection8 = false;
  let inSection18 = false;
  let currentF = null;
  let inAcceptance = false;
  let fCounter = {};
  let currentPhase = null;

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];

    if (/^## 8\.\s+FEATURE SPECIFICATIONS/.test(line)) {
      inSection8 = true;
      inSection18 = false;
      continue;
    }
    if (/^## 9\.\s+REALTIME DESIGN/.test(line)) {
      inSection8 = false;
      currentF = null;
      inAcceptance = false;
      continue;
    }
    if (/^## 18\.\s+PHASED ROADMAP/.test(line)) {
      inSection18 = true;
      inSection8 = false;
      continue;
    }
    if (/^## 19\.\s+EDGE-CASE CATALOG/.test(line)) {
      inSection18 = false;
      currentPhase = null;
      continue;
    }

    if (inSection8) {
      const fMatch = /^### (F\d+)\.\s+(.+)$/.exec(line);
      if (fMatch) {
        currentF = fMatch[1];
        inAcceptance = false;
        fCounter[currentF] = 0;
        continue;
      }

      if (!currentF) continue;

      const fNum = Number(currentF.slice(1));
      if (fNum >= 1 && fNum <= 8) {
        if (/^\*\*Acceptance\*\*/.test(line)) {
          inAcceptance = true;
          continue;
        }
        if (inAcceptance) {
          if (/^(?:### |\*\*|---)/.test(line)) {
            inAcceptance = false;
            continue;
          }
          const bullet = /^- (.+)$/.exec(line);
          if (bullet) {
            fCounter[currentF] += 1;
            extracted.push({
              id: `${currentF}.A${fCounter[currentF]}`,
              requirement: bullet[1].trim(),
            });
          }
        }
      } else if (currentF === 'F9' || currentF === 'F12') {
        const bullet = /^- (.+)$/.exec(line);
        if (bullet) {
          fCounter[currentF] += 1;
          extracted.push({
            id: `${currentF}.R${fCounter[currentF]}`,
            requirement: bullet[1].trim(),
          });
        }
      } else if (currentF === 'F10') {
        if (line.trim().length > 0 && !line.startsWith('Role-gated navigation:') && fCounter[currentF] === 0) {
          // captured below if Role-gated line
        }
        if (line.startsWith('Role-gated navigation:')) {
          fCounter[currentF] += 1;
          extracted.push({
            id: 'F10.R1',
            requirement: line.trim(),
          });
        }
      } else if (currentF === 'F11') {
        const row = /^\|\s*\*\*(.+?)\*\*\s*\|\s*(.+?)\s*\|$/.exec(line);
        if (row) {
          fCounter[currentF] += 1;
          extracted.push({
            id: `F11.M${fCounter[currentF]}`,
            requirement: `${row[1].trim()}: ${row[2].trim()}`,
          });
        }
      }
    }

    if (inSection18) {
      const pMatch = /^### (P\d+)\s+/.exec(line);
      if (pMatch) {
        currentPhase = pMatch[1];
        continue;
      }
      if (currentPhase && line.startsWith('**Exit:**')) {
        const rest = line.replace(/^\*\*Exit:\*\*\s*/, '').trim();
        const clauses = rest
          .split(';')
          .map((c) => c.trim().replace(/\.$/, ''))
          .filter((c) => c.length > 0);
        clauses.forEach((clause, idx) => {
          extracted.push({
            id: `${currentPhase}.E${idx + 1}`,
            requirement: clause,
          });
        });
      }
    }
  }

  // Explicitly anchored §8 / §11 / §19 operational requirements checked during audit
  const anchoredHunts = [
    {
      id: 'F4.COURSE',
      anchor: 'Course control:',
      requirement: 'F4 Course control: mark items as Course 1/2/3; Hold and Release/Fire next course',
    },
    {
      id: 'F4.MERGE',
      anchor: 'merge tables (shared bill)',
      requirement: 'F4 Table operations: transfer session, merge tables (shared bill), split table',
    },
    {
      id: 'F4.PRINTER',
      anchor: 'PrinterAdapter',
      requirement: 'F4 Kitchen printer fallback (SHOULD): PrinterAdapter for ESC/POS network printers on fire',
    },
    {
      id: 'F8.CASHIER_RECON',
      anchor: 'end-of-day cash reconciliation report (expected vs counted)',
      requirement: 'F8 Staff cashier tools: end-of-day cash reconciliation report (expected vs counted)',
    },
    {
      id: 'S11.GUEST_PRIVACY',
      anchor: 'data export & deletion',
      requirement: '§11 GDPR/DPDP: guest data export & deletion endpoints + 24-month inactivity PII anonymization job',
    },
    {
      id: 'S19.WALKOUT',
      anchor: 'staff marks `ABANDONED`, loss recorded, reported',
      requirement: '§19 Walk-out flow: staff marks ABANDONED, loss recorded, reported cleanly',
    },
  ];

  // Insert anchored hunts right next to their natural section
  for (const h of anchoredHunts) {
    if (!md.includes(h.anchor)) {
      throw new Error(`Expected implementation.md anchor missing for ${h.id}: ${h.anchor}`);
    }
    extracted.push({ id: h.id, requirement: h.requirement });
  }

  // Sort deterministically by group order
  const orderKey = (id) => {
    if (id.startsWith('F')) {
      const m = /^F(\d+)\.([A-Z]+)(\d*)$/.exec(id);
      if (m) {
        return [1, Number(m[1]), m[2], Number(m[3] || 0)];
      }
    }
    if (id.startsWith('S')) {
      return [2, Number(id.slice(1).split('.')[0]), id, 0];
    }
    if (id.startsWith('P')) {
      const m = /^P(\d+)\.E(\d+)$/.exec(id);
      if (m) {
        return [3, Number(m[1]), 'E', Number(m[2])];
      }
    }
    return [9, 0, id, 0];
  };

  extracted.sort((a, b) => {
    const ka = orderKey(a.id);
    const kb = orderKey(b.id);
    for (let i = 0; i < ka.length; i += 1) {
      if (ka[i] < kb[i]) return -1;
      if (ka[i] > kb[i]) return 1;
    }
    return 0;
  });

  return extracted;
}

const fileCache = new Map();
function verifyTestRefsExist(id, tests) {
  for (const ref of tests) {
    const sepIdx = ref.indexOf('::');
    if (sepIdx <= 0) {
      throw new Error(`Invalid test reference for ${id} (expected file::test name): ${ref}`);
    }
    const relFile = ref.slice(0, sepIdx);
    const testName = ref.slice(sepIdx + 2);
    const absFile = path.join(rootDir, relFile);
    if (!fs.existsSync(absFile)) {
      throw new Error(`Test file does not exist for ${id}: ${relFile}`);
    }
    let content = fileCache.get(absFile);
    if (content === undefined) {
      content = fs.readFileSync(absFile, 'utf8');
      fileCache.set(absFile, content);
    }
    if (!content.includes(testName)) {
      throw new Error(`Test case not found in ${relFile} for ${id}: "${testName}"`);
    }
  }
}

function csvEscape(v) {
  const s = String(v);
  if (s.includes(',') || s.includes('"') || s.includes('\n')) {
    return `"${s.replaceAll('"', '""')}"`;
  }
  return s;
}

function buildCsv(criteria) {
  const errors = [];
  const rows = [['id', 'requirement', 'test file::test name', 'status']];
  const counts = { VERIFIED: 0, PARTIAL: 0, MISSING: 0, 'N/A': 0 };

  for (const c of criteria) {
    const entry = CRITERIA_MAP[c.id];
    if (!entry) {
      errors.push(`Unmapped criterion in implementation.md: ${c.id} (${c.requirement})`);
      continue;
    }
    verifyTestRefsExist(c.id, entry.tests);

    const status = entry.status;
    if (status === 'VERIFIED') {
      if (entry.tests.length === 0) {
        errors.push(`VERIFIED criterion ${c.id} must cite at least one real test`);
        continue;
      }
      counts.VERIFIED += 1;
    } else if (/^(PARTIAL|MISSING|N\/A)\s+\(.+\)$/.test(status)) {
      const kind = status.split(' ')[0];
      counts[kind] += 1;
    } else {
      errors.push(
        `Criterion ${c.id} has invalid status "${status}" — must be VERIFIED or PARTIAL|MISSING|N/A (<reason>)`,
      );
      continue;
    }

    const testCol = entry.tests.length > 0 ? entry.tests.join(' ; ') : 'NONE';
    rows.push([c.id, c.requirement, testCol, status]);
  }

  for (const mappedId of Object.keys(CRITERIA_MAP)) {
    if (!criteria.some((c) => c.id === mappedId)) {
      errors.push(`Stale CRITERIA_MAP entry not found in implementation.md: ${mappedId}`);
    }
  }

  if (errors.length > 0) {
    throw new Error(`Traceability validation failed:\n- ${errors.join('\n- ')}`);
  }

  const csvText = `${rows.map((r) => r.map(csvEscape).join(',')).join('\n')}\n`;
  return { csvText, counts, total: criteria.length };
}

function main() {
  const mode = process.argv.includes('--check') ? 'check' : 'write';
  const implMd = fs.readFileSync(implPath, 'utf8');
  const criteria = extractCriteriaFromImpl(implMd);
  const { csvText, counts, total } = buildCsv(criteria);

  if (mode === 'check') {
    if (!fs.existsSync(outCsvPath)) {
      console.error(`Missing traceability matrix: ${outCsvPath}. Run node scripts/generate-traceability.mjs --write`);
      process.exit(1);
    }
    const existing = fs.readFileSync(outCsvPath, 'utf8');
    if (existing !== csvText) {
      console.error(
        `docs/verification/traceability.csv is out of date with implementation.md or test suite. Run node scripts/generate-traceability.mjs --write`,
      );
      process.exit(1);
    }
    console.log(
      `Traceability check PASSED (${total} criteria: VERIFIED=${counts.VERIFIED}, PARTIAL=${counts.PARTIAL}, MISSING=${counts.MISSING}, N/A=${counts['N/A']})`,
    );
    return;
  }

  fs.mkdirSync(path.dirname(outCsvPath), { recursive: true });
  fs.writeFileSync(outCsvPath, csvText, 'utf8');
  console.log(
    `Wrote ${outCsvPath} (${total} criteria: VERIFIED=${counts.VERIFIED}, PARTIAL=${counts.PARTIAL}, MISSING=${counts.MISSING}, N/A=${counts['N/A']})`,
  );
}

main();
