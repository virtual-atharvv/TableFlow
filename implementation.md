# TABLEFLOW — `implementation.md`
### The master build prompt for the restaurant floor + kitchen + guest operating system

> **Working codename:** `TableFlow` (brand is configurable; rename freely).
> **Audience:** an autonomous AI coding agent (Claude Code / Antigravity / Cursor / Codex) that will build this product end-to-end across many sessions.
> **Companion file:** `Mind.md` — the live progress ledger (template in §20). This file is the *constitution*; `Mind.md` is the *memory*.

---

## 0. HOW TO READ THIS FILE

1. Read **§1 (Operating Contract)** first. It overrides your instincts.
2. Read **§2–§3** to understand *what* and *why*. Read **§4–§17** as the technical specification. Execute **§18** phase by phase.
3. Every requirement uses MUST / SHOULD / MAY in the RFC-2119 sense. **MUST = non-negotiable. SHOULD = do it unless you can justify not to in `Mind.md`. MAY = optional polish.**
4. Where this file is silent, choose the **boring, proven, secure** option, write the decision into `Mind.md → DECISIONS`, and keep moving. Do not stall waiting for answers unless §1.9 says you are truly blocked.
5. Do not invent features outside §3 scope. Do not silently drop features inside it.

---

## 1. AGENT OPERATING CONTRACT

### 1.1 Prime directives
- **Correctness of money and orders beats everything.** A wrong bill or a lost order is a product-ending bug. Everything else is negotiable.
- **Ship vertical slices.** Every phase ends with something runnable, tested, and demoable — never half-wired layers.
- **Main is always green.** Never leave the repo in a state where `pnpm install && pnpm build && pnpm test` fails.
- **No placeholders in shipped code.** No `TODO: implement`, no fake data in production paths, no `any`, no swallowed errors. If something must be deferred, it goes in `Mind.md → BACKLOG` with an ID and the code path throws a typed `NotImplementedError` guarded by a feature flag.
- **Never touch raw card data.** PCI scope stays at SAQ-A. Always use provider-hosted fields / wallet sheets.

### 1.2 Session protocol (critical — agent quotas run out mid-work)
You may be cut off at any moment. Therefore:
1. **On session start:** read `Mind.md` fully, then this file's relevant sections. Run `git status`, `git log -n 15 --oneline`, and the test suite. Reconcile reality with `Mind.md`; if they disagree, **trust the repo** and fix `Mind.md`.
2. **During the session:** work in small commits (Conventional Commits: `feat:`, `fix:`, `test:`, `refactor:`, `chore:`, `docs:`). Commit at least every meaningful unit of work (~20–40 min).
3. **Every ~30–45 min and before any risky refactor:** update `Mind.md → CURRENT STATE` and `NEXT ACTION` (one precise, copy-pasteable instruction for the next session).
4. **On session end (or when you sense quota is low):** stop starting new work. Finish or revert the in-flight change, make tests pass, commit, update `Mind.md`. Leave `NEXT ACTION` so specific that a different AI model with zero context could continue.
5. **Never leave uncommitted work or a broken build as the final state.**

### 1.3 Engineering standards
- **TypeScript strict** everywhere (`strict`, `noUncheckedIndexedAccess`, `exactOptionalPropertyTypes`, `noImplicitOverride`). `any` is banned (ESLint error); use `unknown` + Zod narrowing.
- **Validate at every boundary** with Zod: HTTP bodies/params/query, WebSocket payloads, webhook payloads, env vars, queue jobs. Shared schemas live in `packages/shared` and are the single source of truth for both client and server types.
- **Pure core, impure shell.** Bill calculation, state machines, routing rules, game engines, and reward math are *pure functions* in `packages/shared` / `packages/games` with exhaustive unit tests. I/O lives at the edges.
- **Money = integer minor units** (`bigint` in DB where needed, `number` safe-integer in app). Never floats. Currency exponent from ISO-4217 table (JPY=0, INR/USD=2, KWD=3).
- **Time = UTC `timestamptz`** in DB, ISO-8601 on the wire, venue timezone applied only at presentation and schedule evaluation.
- **IDs = UUIDv7** (time-sortable). Human-friendly codes (table codes, order numbers) are separate columns.
- **Idempotency everywhere that mutates money or orders** (`Idempotency-Key` header, stored 24h).
- **Errors:** one typed error taxonomy (`AppError` with `code`, `httpStatus`, `message`, `details`, `retryable`). Never leak stack traces to clients. Error codes are stable and documented.
- **Logging:** structured JSON (pino), correlation ID per request, venue/session IDs as fields, **no PII or secrets in logs**.
- **Dependencies:** pin exact versions, commit the lockfile, run `pnpm audit` in CI, prefer well-maintained libs with ≥ 2 years of history. Justify each new dependency in the commit body.
- **Accessibility, i18n, and performance are features, not afterthoughts** (see §13–§14).

### 1.4 Definition of Done (per task)
A task is done only when: code + unit tests + integration tests where I/O is touched + types clean + lint clean + docs/Mind.md updated + manual smoke checked against acceptance criteria in §18.

### 1.5 Testing contract
- Write the test **with** the feature, not after. Bug fixed = regression test added first.
- Thresholds enforced in CI: `packages/shared` ≥ **95%** lines/branches, `apps/api` ≥ **85%**, UI logic hooks ≥ **70%**. Money & state machines: **100% branch coverage** plus property-based tests (`fast-check`).

### 1.6 Security contract
OWASP ASVS L2 as the target. Every endpoint has an explicit authN/authZ decision recorded in the route definition. Deny by default. See §12.

### 1.7 What you MUST NOT do
- Do not store card numbers, CVV, or full PAN anywhere (DB, logs, analytics, error trackers).
- Do not trust client-supplied prices, totals, table IDs, roles, or timestamps.
- Do not build "temporary" auth bypasses, debug backdoors, or hardcoded secrets.
- Do not write migrations that destroy data without an explicit expand/contract plan.
- Do not use `localStorage` for secrets or session tokens.
- Do not mock the database in integration tests (use a real Postgres via Testcontainers or docker-compose).

### 1.8 Communication format
When you finish a session, output a short report: *What shipped · What's tested · What's broken/known · Next action · Decisions made.* Same content goes into `Mind.md`.

### 1.9 When you are truly blocked
Blocked **only** if: a credential/account is required that you cannot mock (live Stripe/Razorpay keys, real WhatsApp/SMTP, domain DNS), or two requirements in this file contradict each other. In those cases: implement behind an interface with a high-fidelity mock/sandbox adapter, record the exact human action required in `Mind.md → HUMAN ACTIONS NEEDED`, and continue with other work. **Never stop the whole project for one blocked dependency.**

---

## 2. PRODUCT DEFINITION

### 2.1 One-liner
A waiter cannot be at every table at once — your website can.
**TableFlow turns every table into a self-service ordering, paying, and playing surface, and gives staff a single live view of floor, kitchen, and guests.**

### 2.2 The complete guest journey (the north-star flow — every feature maps to a step)
1. **Scan** — Guest scans the QR on the table. No app install, no signup. Opens a fast mobile web experience (PWA-capable) bound to *that table at that venue*.
2. **Browse** — Full menu with rich dish detail: photo, description, price, **allergen info, spice level, sizes/variants, dietary tags, deals/combos**, availability, search & filters.
3. **Order** — Guest builds a cart on their own phone and places the order. Multiple guests at the same table can share one session and one cart (or order separately on one bill).
4. **Confirm** — Staff accepts the order with **one tap** (or venue enables auto-accept). Cooking starts immediately.
5. **Cook** — Kitchen Display System shows **live tickets, timers, and per-station routing**. Staff bump items as ready.
6. **Wait well** — While food is prepared, the guest can access **Wi-Fi credentials, earn rewards, and play games** — solo, with the table, or against other tables.
7. **Get help** — One tap summons a waiter ("call waiter", "need water", "request bill"). Staff see on a **live floor map** exactly which table needs what, with SLA timers.
8. **Pay** — At the table: **split the bill, add a tip, pay** by cash, bank transfer, card, Apple Pay, or Google Pay.
9. **Close** — Receipt arrives by **email instantly**. **One-tap review.** Table session closes and the table resets for the next party.

### 2.3 Personas
| Persona | Device | Primary goals | Key frustrations to eliminate |
|---|---|---|---|
| **Guest** (diner) | Own smartphone, mid-range Android/iPhone, often 4G | Order fast, know allergens, pay without chasing staff, not be bored | App installs, signup walls, slow menus, waiting for the bill |
| **Waiter / Floor staff** | Shared tablet or own phone | See what needs attention now, confirm orders in one tap, handle cash | Walking back and forth, missed calls, paper tickets |
| **Kitchen / Chef / Station cook** | Wall-mounted screen (landscape, greasy hands, noisy) | Clear tickets, correct timing, no misreads, allergy alerts | Illegible handwriting, lost tickets, no timing visibility |
| **Cashier / Host** | Counter tablet / POS terminal | Reconcile cash, handle walk-outs, move/merge tables | Split-bill arguments, reconciliation headaches |
| **Manager / Owner** | Laptop + phone | Menu control, 86 items instantly, staff roles, analytics, margins | No visibility into speed, spend, and service quality |

### 2.4 Success metrics (instrument these from day one)
- Time from scan → first order placed (target median **< 90 s**)
- Order acceptance latency (guest submit → staff confirm) (target p95 **< 45 s**)
- Ticket-to-bump time per station; % tickets breaching target prep time
- Call-waiter response time (open → acknowledged) (target p95 **< 60 s**)
- Table turn time (seated → session closed)
- Average check, tip %, items per order, upsell attach rate (deals/modifiers)
- % payments completed at table digitally; split-bill usage rate
- Receipt email delivery rate (target **> 99%**), review conversion rate
- Guest engagement: games played per session, rewards earned/redeemed

---

## 3. SCOPE

### 3.1 In scope (v1 — this build)
Everything in §2.2, delivered as: **Guest Web App**, **Staff Console** (floor + orders + floor map + cashier), **Kitchen Display (KDS)**, **Admin Dashboard** (menu, floor editor, QR generation, staff, settings, rewards/games/WiFi config, reports), **API + Realtime Gateway + Worker**.

### 3.2 Explicitly out of scope (v1) — design extension points but do NOT build
Native mobile apps · Full inventory/recipe costing · Payroll/shift scheduling · Delivery/takeaway marketplace · Reservations/waitlist · Native POS hardware drivers (provide hooks only) · Accounting integrations (provide CSV export only) · AI recommendations (leave `recommendation` interface seam).

### 3.3 Extension seams to leave clean
`PaymentProvider`, `EmailProvider`, `PosAdapter`, `PrinterAdapter` (ESC/POS kitchen printer), `StorageProvider`, `GameEngine`, `RewardRule`, `NotificationChannel`, `TaxStrategy`. Each is an interface with ≥ 1 real implementation + 1 mock in v1.

---

## 4. ARCHITECTURE

### 4.1 Stack (default decisions — do not re-litigate)
| Layer | Choice | Rationale |
|---|---|---|
| Language | TypeScript 5.x, Node.js 22 LTS | One language end-to-end, shared schemas |
| Monorepo | **pnpm workspaces + Turborepo** | Fast, cached builds |
| Guest app | **Next.js (App Router) + React 19 + Tailwind CSS**, PWA | SSR/ISR for instant menu paint on 4G |
| Console (staff/KDS/admin) | **Vite + React + TanStack Router + TanStack Query + Zustand** | SPA suits realtime dashboards, installable PWA |
| API | **Fastify + Zod (via fastify-type-provider-zod) + OpenAPI generation** | Fast, typed, schema-first |
| Realtime | **Socket.IO + Redis adapter** | Reconnection, rooms, transport fallback, horizontal scale |
| DB | **PostgreSQL 16 + Prisma** (raw SQL for hot paths & RLS) | Relational integrity for money/orders |
| Cache/PubSub/Queues | **Redis 7 + BullMQ** | Jobs: email, reconciliation, expiry, reports |
| Object storage | S3-compatible (Cloudflare R2 / AWS S3; **MinIO** in dev) | Dish images, QR PDFs |
| Payments | **Stripe** (card, Apple Pay, Google Pay) + **Razorpay** (UPI/cards/netbanking) behind `PaymentProvider` | Global + India coverage |
| Email | **Resend or Postmark** behind `EmailProvider` (SMTP mock in dev via Mailpit) | Deliverability |
| Auth | Staff: email+password w/ Argon2id + optional **PIN quick-login** on shared devices; Guest: signed anonymous session | See §5, §12 |
| Observability | OpenTelemetry → Grafana/Tempo or hosted; **Sentry** for errors; pino logs | See §15 |
| Testing | **Vitest**, **Playwright**, **Testcontainers**, **k6**, **fast-check**, **axe-core** | See §16 |
| CI/CD | GitHub Actions; Docker images; deploy API/worker on Railway/Fly, frontends on Cloudflare Pages (or any equivalent) | See §17 |

### 4.2 Repository layout (create exactly this)
```
tableflow/
├─ apps/
│  ├─ guest/            # Next.js guest web app (QR landing → menu → cart → pay)
│  ├─ console/          # Vite SPA: /floor /orders /cashier /kds /admin (role-gated routes)
│  ├─ api/              # Fastify REST + Socket.IO gateway
│  └─ worker/           # BullMQ processors (email, reconcile, expiry, reports, rewards)
├─ packages/
│  ├─ db/               # Prisma schema, migrations, RLS SQL, seed, typed query helpers
│  ├─ shared/           # Zod schemas, DTOs, error codes, money, bill engine, state machines, routing rules, i18n keys
│  ├─ games/            # Server-authoritative pure game engines (trivia, connect4, tictactoe, memory)
│  ├─ ui/               # Design tokens + shared React components (a11y-tested)
│  ├─ payments/         # PaymentProvider interface + stripe/razorpay/cash/bank-transfer/mock adapters
│  ├─ email/            # EmailProvider + React-Email templates (receipt, magic link)
│  └─ config/           # eslint, tsconfig, prettier, vitest presets
├─ infra/
│  ├─ docker-compose.yml        # postgres, redis, minio, mailpit
│  ├─ docker/                   # Dockerfiles
│  └─ k6/                       # load scripts
├─ docs/                # ADRs, runbooks, API docs (generated), threat model
├─ implementation.md
├─ Mind.md
└─ .github/workflows/
```

### 4.3 Runtime topology
```
 Guest phone ──HTTPS──► CDN ──► guest (Next.js) ──REST/WS──┐
 Staff tablet ─HTTPS──► CDN ──► console (SPA)  ──REST/WS──┤
 Kitchen screen ─────► CDN ──► console /kds    ──REST/WS──┤
                                                           ▼
                                   api (Fastify + Socket.IO)  ◄──► Redis (pub/sub, cache, rate-limit)
                                        │      ▲                         │
                                        ▼      │ webhooks                ▼
                                   PostgreSQL  Stripe/Razorpay      worker (BullMQ)
                                   (+ outbox)                         email · reconcile · expiry · reports
```

### 4.4 Key architectural patterns (MUST implement)
- **Transactional outbox:** every state change that must emit an event writes an `outbox_events` row *in the same DB transaction*; a publisher relays to Redis/Socket.IO and marks `published_at`. Guarantees no lost realtime events on crash.
- **Server-authoritative state:** clients send *intents* ("add item", "request payment"); server validates, mutates, broadcasts. Clients are optimistic but reconcile to server truth.
- **Event envelope + resync:** each room maintains a monotonically increasing `seq`. Clients reconnecting call `GET /v1/sync?room=…&sinceSeq=…` to fetch missed events (or a snapshot if gap too large).
- **Idempotent commands + versioned aggregates:** `orders`, `bills`, `table_sessions` carry a `version` int; mutations use optimistic concurrency (`WHERE id=? AND version=?`).
- **Price & name snapshotting:** order items copy name/price/tax/modifier info at order time. Menu edits never alter past orders or bills.
- **Feature flags** per venue (`venue_settings.features`) so each module (games, rewards, wifi gating, auto-accept) can be toggled.
- **Read models for hot UIs:** KDS and floor map read from denormalized, cached projections rebuilt from events — not from heavy joins.

---

## 5. TENANCY & IDENTITY

### 5.1 Hierarchy
`Tenant (restaurant group)` → `Venue (physical restaurant)` → `Floor` → `Table`. All business data is scoped by `tenant_id` **and** `venue_id`.

### 5.2 Isolation (MUST)
- Every tenant-scoped table has `tenant_id` (and `venue_id` where applicable).
- Enforce with **Postgres Row-Level Security**: the API sets `SET LOCAL app.tenant_id = …` per transaction; RLS policies deny cross-tenant reads/writes even if app code has a bug.
- Automated test: for every table with `tenant_id`, prove a request authenticated as tenant A cannot read/write tenant B data (generated across the schema).

### 5.3 Domains & routing
- Guest URL pattern: `https://{venue-slug}.{base-domain}/t/{tableCode}?k={qrSig}` (custom domain per venue supported via `venues.custom_domain`).
- Console: `https://console.{base-domain}`. API: `https://api.{base-domain}`.

### 5.4 Identity types
| Actor | Auth | Token | Lifetime |
|---|---|---|---|
| Guest | Anonymous, bound to a table session | Signed, HttpOnly, SameSite=Lax cookie (`guest_session`) + short-lived JWT for WS | Table session lifetime (max 12h), sliding idle 3h |
| Staff | Email + password (Argon2id), optional TOTP for Owner/Manager | Access JWT 15 min + rotating refresh (HttpOnly cookie, 30d, reuse detection) | — |
| Staff (shared device) | **4–6 digit PIN** + device-enrolled token (enrolled once by Manager) | Device token + PIN → short session 8h | Auto-lock after 10 min idle |
| Kitchen display | **Device token** (enrolled screen), station-scoped, read + bump only | Long-lived revocable device token | Revoke from admin |
| Service-to-service | HMAC-signed internal calls / provider webhook signatures | — | — |

---

## 6. DATA MODEL (PostgreSQL)

> Conventions: `id uuid pk (v7)`, `tenant_id`, `venue_id` where applicable, `created_at`, `updated_at`, `deleted_at` (soft-delete for catalog only), `version int` on hot aggregates. All FKs indexed. All money columns `*_minor bigint` plus `currency char(3)`.

### 6.1 Core organisation
| Table | Key columns / notes |
|---|---|
| `tenants` | name, plan, status |
| `venues` | tenant_id, slug (unique), name, timezone, default_locale, supported_locales[], currency, country, address, geo (lat/lng), geofence_radius_m, custom_domain, logo_media_id, brand_theme (jsonb: colors, font, radius), tax_ids (jsonb: GSTIN/VAT), receipt_footer, google_place_id |
| `venue_settings` | venue_id pk, features (jsonb flags: `games`, `rewards`, `wifi`, `autoAccept`, `waiterCall`, `splitBill`, `tipping`, `reviews`), order_mode (`staff_confirm`/`auto_accept`), session_join_mode (`open`/`host_approval`/`staff_code`), max_open_orders_per_session, order_cooldown_s, service_charge_bps, tip_presets_bps[], tip_default_bps, tax_mode (`inclusive`/`exclusive`), rounding (`none`/`nearest_5`/`nearest_10`/`nearest_unit`), wifi_gate (`always`/`after_first_order`/`after_payment`), idle_session_minutes, kds_thresholds (jsonb), payment_methods_enabled[] |
| `users` | email (citext unique), password_hash, name, locale, totp_secret_enc, status |
| `memberships` | user_id, tenant_id, venue_id nullable (null = all venues), role (`owner`,`manager`,`waiter`,`kitchen`,`cashier`), pin_hash, section_ids[] |
| `devices` | venue_id, kind (`staff_tablet`,`kds`,`cashier`), name, station_id nullable, token_hash, last_seen_at, revoked_at |
| `floors` | venue_id, name, sort, layout (jsonb: canvas size, background) |
| `tables` | floor_id, venue_id, code (unique per venue, e.g. `T05`), label, seats, shape (`rect`/`round`), x, y, w, h, rotation, section_id, status (`free`/`occupied`/`needs_help`/`paying`/`dirty`/`blocked`), merged_into_table_id |
| `sections` | venue_id, name, color (waiter zones) |
| `table_qr_keys` | table_id, key_version, secret_enc, active, rotated_at (signing key for QR `k` param) |

### 6.2 Catalog
| Table | Notes |
|---|---|
| `menus` | venue_id, name, schedule (jsonb: days/time ranges), active, sort (e.g. Breakfast/Lunch/Dinner/Happy Hour) |
| `menu_categories` | menu_id, parent_id nullable, sort, icon, `visible` |
| `menu_items` | category_id, sku, base_price_minor, tax_class_id, prep_time_s (target), station_id (default routing), spice_level (0–5), calories nullable, is_vegetarian/is_vegan/is_halal/is_kosher/is_gluten_free (booleans) , requires_age_check, is_available (86 toggle), stock_count nullable, stock_mode (`unlimited`/`tracked`), max_per_order nullable, badges[] (`new`,`chef_pick`,`popular`), sort |
| `item_translations` | item_id, locale, name, description (also for categories/modifiers/deals via sibling tables) |
| `item_media` | item_id, media_id, sort (multiple images; AVIF/WebP derivatives) |
| `item_variants` | item_id, name (S/M/L, Half/Full), price_delta_minor or absolute_price_minor, is_default, sort |
| `allergens` (reference) | code (EU-14 + sesame/mustard/etc.: `gluten`,`crustaceans`,`eggs`,`fish`,`peanuts`,`soy`,`milk`,`nuts`,`celery`,`mustard`,`sesame`,`sulphites`,`lupin`,`molluscs`), icon |
| `item_allergens` | item_id, allergen_code, level (`contains`/`may_contain`) |
| `modifier_groups` | venue_id, name, min_select, max_select, required, sort |
| `modifiers` | group_id, name, price_delta_minor, is_available, is_default, sort, allergen overrides |
| `item_modifier_groups` | item_id, group_id, sort |
| `tax_classes` | venue_id, name, rate_bps, inclusive_override |
| `deals` | venue_id, name, type (`percent_off`,`amount_off`,`bundle_fixed_price`,`bogo`,`happy_hour_price`,`free_item_threshold`), rule (jsonb), schedule, stackable, priority, active_from/to, auto_apply |
| `stations` | venue_id, name (Grill, Cold, Bar, Pastry, Expo), color, sort, print_target nullable |
| `routing_rules` | venue_id, match (category/item/tag/modifier), station_id, priority |

### 6.3 Sessions & ordering
| Table | Notes |
|---|---|
| `table_sessions` | venue_id, table_id, code (4-char join code), status (`open`,`ordering`,`paying`,`closed`,`expired`,`abandoned`), opened_at, closed_at, party_size nullable, host_participant_id, locale, version, source (`qr`,`staff`) |
| `session_participants` | session_id, display_name (auto: "Guest 1" or user-entered), device_fingerprint_hash, joined_at, is_host, guest_profile_id nullable |
| `carts` | session_id, version, state (`active`,`submitted`) — shared cart |
| `cart_items` | cart_id, participant_id, item_id, variant_id, qty, modifier_ids[], notes (≤200 chars), idempotency_key |
| `orders` | session_id, venue_id, number (per-venue daily sequence, e.g. `#0142`), round_no, status, placed_by_participant_id, placed_at, confirmed_at, confirmed_by_user_id, rejected_reason, subtotal_minor, version |
| `order_items` | order_id, item_id, **snapshot**: name, variant_name, unit_price_minor, tax_rate_bps, tax_inclusive, qty, line_total_minor, notes, station_id, status, fired_at, ready_at, served_at, voided_at, void_reason, prep_target_s, requires_age_check, allergen_snapshot[] |
| `order_item_modifiers` | order_item_id, snapshot name, price_delta_minor |
| `order_events` | append-only audit/event log for orders (who/when/what, from/to) |
| `service_requests` | session_id, table_id, type (`call_waiter`,`water`,`cutlery`,`bill_help`,`clean_table`,`other`), note, status (`open`,`acknowledged`,`resolved`,`cancelled`,`escalated`), created_at, acknowledged_at, acknowledged_by, resolved_at, assignee_id |

### 6.4 Billing & payments
| Table | Notes |
|---|---|
| `bills` | session_id (1:1 active), version, currency, subtotal_minor, discount_minor, service_charge_minor, tax_minor, tip_minor, rounding_minor, total_minor, paid_minor, balance_minor, status (`open`,`partially_paid`,`paid`,`void`), locked_at |
| `bill_lines` | bill_id, order_item_id, description snapshot, qty, amount_minor, tax_minor, claimed_by_participant_id nullable, claim_expires_at nullable |
| `bill_adjustments` | bill_id, kind (`discount`,`comp`,`service_charge`,`manual`), amount_minor, reason, applied_by_user_id |
| `payments` | bill_id, participant_id, method (`card`,`apple_pay`,`google_pay`,`upi`,`cash`,`bank_transfer`), provider (`stripe`,`razorpay`,`manual`), provider_ref, amount_minor (excl. tip), tip_minor, status, failure_code, idempotency_key, created_at, captured_at |
| `payment_allocations` | payment_id, bill_line_id, amount_minor (which lines this payment covers) |
| `refunds` | payment_id, amount_minor, reason, issued_by_user_id, provider_ref, status |
| `webhook_events` | provider, event_id (unique), type, payload (jsonb), processed_at, error |
| `receipts` | session_id, payment_id nullable, email_enc, locale, status (`queued`,`sent`,`delivered`,`bounced`,`failed`), provider_message_id, pdf_media_id nullable, sent_at |

### 6.5 Engagement
| Table | Notes |
|---|---|
| `wifi_configs` | venue_id, ssid, password_enc, security (`WPA2`,`WPA3`,`open`), hidden, qr_payload, rotate_every_days |
| `guest_profiles` | tenant_id, email_enc nullable, phone_enc nullable, verified_at, marketing_consent, locale |
| `loyalty_accounts` | tenant_id, guest_profile_id, points_balance, lifetime_points, tier |
| `loyalty_ledger` | account_id, delta, reason (`spend`,`game_win`,`review`,`redeem`,`adjust`), ref_id, created_at (append-only, balance derived & reconciled) |
| `rewards` | venue_id/tenant_id, name, points_cost, type (`free_item`,`percent_off`,`amount_off`), item_id nullable, value, stock, active |
| `redemptions` | account_id, reward_id, code (unique), status (`issued`,`applied`,`expired`), applied_bill_id |
| `game_rooms` | venue_id, game_type, status (`lobby`,`playing`,`finished`), mode (`solo`,`table`,`cross_table`), seed, state_snapshot (jsonb), created_at |
| `game_players` | room_id, participant_id, table_id, score, result |
| `leaderboards` | venue_id, game_type, period (`day`,`week`), participant/table, score |
| `reviews` | session_id, rating (1–5), comment, shared_to_google_clicked, created_at |
| `feedback_private` | session_id, category, message, contact_ok |

### 6.6 Platform
`audit_logs` (actor, action, entity, before/after jsonb, ip, ua) · `outbox_events` · `idempotency_keys` (key, scope, request_hash, response, expires_at) · `media` (storage_key, mime, w, h, derivatives jsonb) · `feature_flags` · `job_failures`.

### 6.7 Indexing & integrity (MUST)
- Partial unique index: **one active `table_sessions` per table** (`WHERE status IN ('open','ordering','paying')`).
- Unique `(venue_id, orders.number, business_date)`.
- Unique `payments (provider, provider_ref)`; unique `webhook_events (provider, event_id)`.
- Check constraints: amounts ≥ 0, `paid_minor ≤ total_minor + tip`, status enums.
- Covering indexes for KDS queries `(venue_id, station_id, status, fired_at)` and floor queries `(venue_id, status)`.
- Ledger tables append-only (revoke UPDATE/DELETE from app role; enforce with trigger).

---

## 7. STATE MACHINES (pure functions in `packages/shared`, exhaustively tested)

Every transition is a pure `(state, event, ctx) → Result<nextState, TransitionError>` function. Illegal transitions return typed errors. Each transition writes an `order_events` / audit row and an outbox event.

### 7.1 Table session
```
OPEN ─first item added─► ORDERING ─bill requested─► PAYING ─balance=0─► CLOSED
  │                         │                          │
  └──idle timeout──► EXPIRED    └──staff marks walk-out──► ABANDONED
```
- `OPEN` auto-created on first valid QR scan if the table has no active session; subsequent scans **join** it.
- `PAYING → ORDERING` allowed if staff/host reopens (adds more items) — bill version bumps and previous payment allocations remain valid.
- `CLOSED` triggers: table → `dirty`, receipts queued, rewards posted, review prompt, game rooms closed.

### 7.2 Order
```
SUBMITTED ─staff confirm / auto-accept─► CONFIRMED ─all items fired─► IN_PROGRESS ─all items ready─► READY ─all served─► COMPLETED
    │                    │
    ├─staff reject──► REJECTED (reason required, guest notified)
    └─guest cancel (only before CONFIRMED)──► CANCELLED
```
Order status is **derived** from item statuses after confirmation (except REJECTED/CANCELLED/VOIDED).

### 7.3 Order item
```
PENDING ─fire─► FIRED ─cook starts─► PREPARING ─bump─► READY ─served─► SERVED
   └─void (reason, permission)─► VOIDED       READY ─recall─► PREPARING
```
- `fire` can be immediate (default) or **course-based** (hold course 2 until staff releases).
- Voiding after `SERVED` requires Manager and creates a bill adjustment.

### 7.4 Payment
```
INITIATED ─► PENDING ─► AUTHORIZED ─► CAPTURED ─► (PARTIALLY_REFUNDED | REFUNDED)
                 └────► FAILED / CANCELLED / EXPIRED
Cash:           AWAITING_CASH ─staff confirms amount─► CAPTURED
Bank transfer:  AWAITING_TRANSFER ─staff confirms OR provider webhook─► CAPTURED | EXPIRED
```

### 7.5 Service request
`OPEN ─ack─► ACKNOWLEDGED ─resolve─► RESOLVED` · `OPEN/ACK ─guest cancels─► CANCELLED` · `OPEN ─SLA breach (config, default 90 s)─► ESCALATED` (alerts manager, floor map pulses red).

### 7.6 Bill
`OPEN ─payment captured (partial)─► PARTIALLY_PAID ─balance=0─► PAID` · any → `VOID` (manager). Bill is **re-derived** whenever order items change; version bump invalidates in-flight split claims.

---

## 8. FEATURE SPECIFICATIONS

> Each feature lists: **Behaviour → UX → Rules/validation → Failure modes → Acceptance criteria.** Acceptance criteria become Playwright/Vitest tests.

### F1. QR identity & table sessions

**Behaviour**
- Each table has a QR encoding `https://{venue}.{domain}/t/{tableCode}?k={sig}` where `sig = base64url(HMAC_SHA256(table_qr_key, venueId|tableId|keyVersion))` truncated to 16 bytes. QRs are **static & printable**; keys are rotatable (admin can rotate → old prints stop working; grace window configurable).
- On load: server verifies `sig`, resolves venue/table, then:
  1. If the visitor already has a valid guest cookie for the *active* session of this table → resume.
  2. Else if no active session → create `table_sessions` (OPEN), create host participant, set cookie.
  3. Else (session active, new device) → apply `session_join_mode`:
     - `open` — join instantly as new participant.
     - `host_approval` — host's phone gets "Priya wants to join" approve/deny.
     - `staff_code` — guest enters 4-char code shown on the waiter's tablet / printed on the table card (anti-abuse for busy venues).
- **Anti-abuse (SHOULD, configurable):** soft geofence check (browser geolocation permission *optional*; if granted and outside `geofence_radius_m`, warn + require staff code); rate limit scans per IP/device; detect stale QR photo use (e.g., repeated scans from many devices → force staff code); new sessions on a table with a very recent `CLOSED` session (< 2 min) require staff code.
- Participants may set a display name. Session shows participant avatars (initials + color).

**UX**
- Landing = **< 1 s skeleton**, venue-branded splash (logo, name, table label "Table 5"), language auto-detected from `Accept-Language` with a visible switcher, then straight to menu. Zero login. Zero cookie-wall (strictly-necessary cookies only).
- Persistent top bar: venue · table · session code · participants · 🙋 call waiter.

**Failure modes:** invalid/rotated QR → friendly "Please ask your server" page; table blocked/dirty → "This table isn't ready yet, a server will be with you shortly" and a staff alert; session expired while page open → soft-refresh prompt preserving cart.

**Acceptance**
- Scanning a valid QR on a free table opens a session in one request; scanning with a tampered `k` returns 403 and logs a security event.
- Two phones on one table share a session; second phone obeys `session_join_mode`.
- Only one active session per table is enforceable under concurrent scans (race test with 20 parallel requests creates exactly one session).

### F2. Digital menu

**Behaviour**
- `GET /v1/public/venues/:slug/menu?lang=` returns the *currently active* menus (by schedule in venue timezone), categories, items, variants, modifiers, allergens, deals, with `ETag` + CDN cache (`stale-while-revalidate`), invalidated on any catalog change (webhook → purge + Redis cache bust).
- **Availability overlay** streams over WebSocket (`menu:availability` events) so 86'd items grey out live without refetching the whole menu.
- Item detail sheet: photo gallery, description, price, variants selector (sizes), modifier groups (min/max enforced), **allergen chips (contains / may contain, color + icon + text — never color alone)**, dietary badges, **spice level (🌶 scale 0–5)**, calories (if provided), prep-time hint, notes field, qty stepper, deal badges.
- **Search** (name, description, tags; typo-tolerant using Postgres `pg_trgm`), **filters** (veg/vegan/halal/gluten-free, exclude allergens [multi-select], spice ≤ N, price range), **sort** (recommended, price, popularity).
- **"Exclude my allergens" profile:** guest selects allergens once per session; items containing them show a prominent warning, can be hidden or flagged per preference; adding a flagged item requires an explicit confirm dialog. Always show a legal disclaimer line ("Allergen info is provided in good faith; please inform your server of severe allergies") — wording configurable per venue.
- **Deals** surface as banners and on items; auto-applied deals show savings in the cart before submit.
- Multilingual (item/category/modifier names + descriptions) with fallback chain `requested → venue default → first available`.

**Rules:** Items outside the active schedule are hidden (or shown "Available from 6 PM" if configured). `max_per_order` and stock limits enforced. `requires_age_check` items show an 18+/21+ badge and a note that ID may be required.

**Acceptance**
- Menu payload for a 150-item venue ≤ 120 KB gzipped (images excluded); LCP ≤ 2.0 s on throttled "Fast 3G/Slow 4G" Lighthouse profile.
- Toggling an item to unavailable in admin greys it on a connected guest phone within **2 s**.
- Allergen filtering has an automated test matrix: every allergen combination × sample items yields correct visibility.

### F3. Cart & ordering

**Behaviour**
- Shared **session cart**: every participant sees additions in real time with *who added what*. Items have owners (used later for pay-by-item).
- Cart validation endpoint re-prices server-side (`POST /v1/cart/validate`) → returns authoritative lines, applied deals, totals, and **per-line problems** (item unavailable, price changed, modifier invalid, stock short).
- **Submit** (`POST /v1/orders`, idempotent): server re-validates; partial acceptance UX — if some items became unavailable, show a clear "2 items unavailable — remove and place the rest?" screen; never silently drop.
- **Rounds:** each submit creates an `order` with `round_no` N. Guests can order again anytime; `max_open_orders_per_session` and `order_cooldown_s` rate-limit abuse.
- **Order status tracking** for guests: live stepper (Sent → Confirmed → Cooking → Ready → Served), per-item progress, ETA from station load + `prep_time_s`.
- Guest can **cancel** an order only while `SUBMITTED` (before staff confirm). After that → "Call waiter".
- Notes per item (≤ 200 chars, profanity-safe, escaped everywhere, displayed prominently on KDS).
- Table-level note ("celebrating a birthday", "severe nut allergy at this table") flagged on all tickets.

**UX:** sticky bottom cart bar with count + total; one-thumb checkout; clear, honest totals (tax/service shown per venue rules); haptics where available; offline-tolerant cart (IndexedDB mirror, replay on reconnect; **order submit requires connectivity** and shows clear state).

**Acceptance**
- Double-tapping "Place order" or retrying after a network drop creates **exactly one** order (idempotency test).
- Client-tampered prices in the request are ignored (server recalculates; test sends manipulated totals).
- Two phones adding to the cart simultaneously never lose an item (concurrency test).

### F4. Staff order management ("one tap to kitchen")

**Behaviour**
- Console `/orders`: live inbox sorted by age, grouped by table. New order = sound + vibration + badge. Card shows table, items (with modifiers & notes), allergen flags, who placed it, age timer.
- **One-tap Confirm** → status CONFIRMED → items **fire** to stations via `routing_rules` (item → station; category → station; modifier/tag overrides; fallback = item default station) → KDS tickets appear instantly. **Auto-accept** mode skips the tap (optionally only for items below a value threshold or only for certain categories like drinks).
- **Reject** order or specific items (reason picker + free text) → guest notified instantly with the reason and alternative suggestions (same-category available items).
- **Staff-assisted ordering:** waiter can open any table, add items on behalf of guests (for guests without phones), edit/void items, change qty, add notes, transfer items between tables.
- **Course control:** mark items as Course 1/2/3; "Hold" and "Release/Fire next course".
- **Table operations:** transfer session to another table, merge tables (shared bill), split table, mark dirty/clean/blocked, comp item (reason + permission).
- **Kitchen printer fallback (SHOULD):** `PrinterAdapter` for ESC/POS network printers; per-station print on fire if enabled.

**Rules:** only roles with `order:confirm` can confirm; void/comp require `order:void` / `bill:comp` with mandatory reason; all actions audited.

**Acceptance**
- Confirm → KDS ticket visible on the right station(s) in **< 500 ms p95** (venue-local, measured in test with 30 concurrent KDS clients).
- Two waiters tapping Confirm on the same order simultaneously → exactly one succeeds, the other sees "already confirmed by X".
- Auto-accept thresholds honored (test matrix).

### F5. Kitchen Display System (KDS)

**Behaviour**
- Route `/kds?station=…`, runs on a **device-enrolled** screen. Landscape, high-contrast, large type (min 20 px base, scalable up to 200%).
- **Ticket layout:** order number, table label, round, age timer, course, items with qty (large), modifiers (indented, bold changes like "NO onions" in a contrasting color), item notes, **allergy banner** (red, pinned, shows allergens guests flagged + table note), covers/party size, placed-by waiter section.
- **Timers & urgency:** elapsed time since `fired_at`. Colors from thresholds: **green** < 50% of `prep_time_s`, **amber** 50–100%, **red** > 100%, **flashing/pulsing + optional audio chime** at +25% over. Thresholds configurable per venue/station/item.
- **Per-item bump** (tap) and **bump whole ticket**; bumped items move to READY, notify expo/waiter ("Table 5 · Grilled Salmon ready"). **Recall** last 20 bumped within 15 min. Undo within 10 s.
- **Station views:** each station sees only its items; **Expo view** sees all stations' progress per order (grouped by order, with per-station completion chips) to coordinate plating and runners.
- **Sorting modes:** FIFO (default), by course, by urgency. **Pinned/VIP** tickets (manager flag).
- **Heads-up counters:** active tickets, average ticket time (rolling 1 h), late count.
- **86 from the line:** cook long-presses an item → "Out of stock" → instantly 86s it across guest menus (permission-gated).
- **Resilience:** auto-reconnect with visible connection banner (green/amber/red); on reconnect, resync via `seq`; **screen Wake Lock**; prevents accidental zoom/scroll; audio unlock on first tap; periodic heartbeat updates `devices.last_seen_at` (admin sees offline KDS).
- **Kiosk-friendly:** fullscreen install prompt (PWA), no browser chrome, large touch targets (≥ 56 px), glove-friendly.

**Acceptance**
- Timer thresholds visually and programmatically verified (component tests with fake timers).
- KDS recovers from 60 s network loss: no duplicate or missing tickets after resync (chaos test).
- Allergy banner is present for 100% of tickets that contain flagged allergen data (test).

### F6. Waiting experience: Wi-Fi, rewards, games

**Wi-Fi**
- Guest "Wi-Fi" sheet shows SSID, password (copy button, show/hide), security type, and a **one-tap "Join Wi-Fi" QR** (`WIFI:T:WPA;S:ssid;P:pass;;`). Visibility gate per venue: `always` / `after_first_order` / `after_payment`. Password stored encrypted; rotation reminders for managers.

**Rewards / loyalty**
- Guests earn **points** automatically: per spend (e.g., 1 pt per currency unit; configurable bps), for completing the review, for game wins (daily cap), for first visit bonus.
- Optional identity: guests can **save rewards** by verifying an email (magic link) or phone (OTP) — otherwise points attach to an anonymous device profile and can be claimed/merged later. Guest profile is **tenant-scoped** (works across a group's venues).
- Rewards catalog (free dessert, 10% off, free drink): redeem at the table → a **redemption code** appears; staff scans/enters or it auto-applies to the bill. Redemptions are single-use, expire, and are fraud-guarded (rate limits, per-session caps).
- Ledger is append-only; balance reconciled nightly by a worker job.

**Games**
- Lobby "Play while you wait" with games configured per venue. MVP games (server-authoritative, deterministic from `seed`, engines in `packages/games`):
  1. **Trivia Rush** — 10 food/culture questions, speed-weighted scoring, **table vs. table** realtime.
  2. **Connect Four** — 1v1 within a table or vs. another table.
  3. **Tic-Tac-Toe** — fast casual 1v1.
  4. **Memory Match** — solo, timed, daily leaderboard.
- Modes: `solo`, `table` (participants of the same session), `cross_table` (matchmaking among *seated* tables in the same venue; anonymous display like "Table 5").
- **Fairness & safety:** all moves validated server-side; no client-trusted scores; rate limits; profanity filter on any display text; no free-text chat in v1 (emoji reactions only); parental-safe content; reward caps per session/day to prevent farming.
- **Leaderboards:** daily/weekly per venue; top table winner shown on a venue TV mode (`/tv/leaderboard`, optional).

**Acceptance**
- Game engines are pure and deterministic (same seed + moves ⇒ same result; property tests); illegal moves rejected.
- Realtime cross-table game survives a player's disconnect/reconnect within 30 s (state resync) and forfeits cleanly after timeout.
- Reward point grants are idempotent per (session, reason, ref).

### F7. Call waiter & live floor map

**Behaviour**
- Guest taps **🙋 Call waiter** → choose reason (Need help / Water / Cutlery / Help with bill / Clean table / Other + note) or one-tap generic. Debounced (one open request per type per table; button shows state "Waiter notified · 0:23").
- Staff console `/floor` shows an **interactive SVG floor map** (layout from the admin floor editor): each table colored by status (free, occupied, needs help, paying, dirty, blocked), with live badges (open requests, order waiting for confirm, ready-to-serve items, minutes seated, bill status).
- Requests appear as pulsing indicators + sound; waiters can **acknowledge** (taps the table) → guest sees "Alex is on the way". **Resolve** closes it. **Section filtering:** waiters see their sections by default; unassigned tables visible to all; manager sees all.
- SLA timers per request; breach → escalate (config) → manager + all-hands highlight.
- Push notifications to staff devices (Web Push) when the console is backgrounded.

**Acceptance**
- Guest tap → staff map pulse in **< 1 s p95**.
- Duplicate taps do not spam (idempotent per type per session until resolved).
- Section-based visibility respected by both UI and API (authorization test).

### F8. Bill, split, tip, payment

**Bill engine (pure, `packages/shared/bill`) — MUST be 100% branch covered with golden vectors**
Order of operations (document & test):
1. `lineTotal = unitPrice × qty + Σ(modifier deltas × qty)`
2. Item-level discounts/deals → order-level discounts → manual adjustments (comps)
3. **Service charge** (if configured) on discounted subtotal (configurable: before/after tax; default before)
4. **Tax** per tax class; `inclusive` → extract; `exclusive` → add; show per-rate breakdown
5. **Tip** (added last, never taxed, never discounted)
6. **Rounding** (venue policy; cash-only rounding allowed; rounding recorded as its own line)
7. All allocations use the **largest-remainder method** so that Σ(shares) == total *exactly* — no lost or phantom minor units.

**Split modes**
| Mode | Behaviour |
|---|---|
| **Pay all** | One participant pays the whole bill |
| **Split equally** | N ways (N chosen, defaults to participants); remainder minor units assigned deterministically |
| **By item** | Participants **claim** items (tap items they ate; shared items split equally among selected claimants). Claims have a 5-min TTL lock + live visibility to other participants to avoid double-claiming; unclaimed items are shown with a "Pay remaining" action |
| **Custom amount** | Pay any amount ≤ balance; enforce minimum (e.g., ≥ 1 unit) and prevent leaving unpayable dust |
| **Pay for others** | Select other participants' claimed items to include |
Tax, service charge, and discounts are **allocated proportionally** to each payer's share.

**Tip**
- Preset chips from `tip_presets_bps` (e.g., 5% / 10% / 15% / custom amount / no tip), default from venue. Tip computed on pre-tax subtotal (config) with live preview. Each payer chooses their own tip. Tip can be **routed to staff pool or specific waiter** (record `tip_recipient`, used in reports).
- "Round up to nearest X" quick action.

**Payment methods** (each venue enables a subset)
| Method | Flow |
|---|---|
| **Card** | Provider-hosted fields (Stripe Payment Element / Razorpay Checkout). 3DS handled by provider. Never touch PAN. |
| **Apple Pay / Google Pay** | Provider Payment Request button / wallet sheet; only shown when device supports it. |
| **UPI / netbanking (India)** | Razorpay intent/QR flow, polling + webhook confirm. |
| **Cash** | Guest selects *Cash* → creates `AWAITING_CASH` payment + auto service request "Cash payment — collect {amount}". Waiter confirms received amount (with change calc) on the console → CAPTURED. Mismatch handling (short pay → remains partial). |
| **Bank transfer** | Shows venue bank details / QR + unique **reference code**; payment `AWAITING_TRANSFER` with expiry; staff confirms manually or provider webhook (virtual accounts) confirms. |

**Rules & integrity**
- All amounts are **server-computed**; client sends only: bill version, allocation selection, tip choice, method. Bill `version` mismatch ⇒ 409 + fresh bill (prevents paying a stale total after new items were added).
- `POST /v1/payments` is idempotent. Payment intents are created per payer; provider metadata includes `payment_id`, `bill_id`, `venue_id`.
- **Webhooks:** verify signature, store in `webhook_events` (dedupe by `event_id`), process asynchronously & idempotently; handle out-of-order events; **reconciliation job** every 5 min resolves any `PENDING` payment older than 3 min by querying the provider.
- Success page is **never** the source of truth — only a verified webhook/provider fetch marks CAPTURED.
- **Bill lock:** while a payment is `PENDING`, the lines in its allocation are locked against new claims; unlock on failure/expiry.
- **Partial payments** leave a live **balance**; every participant sees real-time "Paid ₹X / Remaining ₹Y".
- When `balance == 0` → session → CLOSED, table → dirty, receipts queue, rewards post.
- **Refunds/voids:** Manager-only (`payment:refund`), full or partial, reason required, provider refund API called, ledger updated, audited, receipt amended. Refunds on split payments are per-payment.
- **Staff-side cashier tools:** take payment on behalf (cash/card terminal reference), apply discount/comp, void bill, reprint/resend receipt, end-of-day cash reconciliation report (expected vs counted).

**Acceptance**
- Property tests: for random bills/splits/tips/tax modes, Σ(payer totals) == bill total exactly; no negative lines; rounding line bounded.
- Concurrent claim of the same item by two phones: exactly one wins, other gets live conflict UI.
- Replayed/duplicated/out-of-order webhooks never double-capture (test with recorded fixtures).
- Paying a stale bill version returns 409 and the UI recovers without data loss.

### F9. Receipts & reviews

**Receipts**
- At payment, guest may enter an email (optional, remembered per session, validated, consent text for receipt-only vs marketing). After each captured payment (and a final "session summary" on close) the worker sends a **branded, localized, itemized receipt**: venue legal name/address/tax IDs (GSTIN/VAT), order numbers, items & modifiers, discounts, service charge, tax breakdown by rate, tip, payment method (last 4 only), totals, timestamp in venue TZ, receipt number (sequential per venue/year for tax compliance).
- Delivery: queue with retries (exponential backoff, max 8), bounce/complaint webhooks update status; admin can resend. Attach PDF (generated via React-PDF/Playwright) **SHOULD**. Template tested in snapshot tests + dark-mode safe + plain-text alternative.
- On-screen receipt always available at `/r/{signedToken}` (shareable, expires 90 days).

**Reviews**
- After payment success, show **one-tap star rating (1–5)**. Then **always** offer both: (a) "Share on Google" deep link (`https://search.google.com/local/writereview?placeid=…`) and (b) optional private feedback to management. **Do NOT gate the Google link by rating** (review-gating violates Google's policies and platform trust); instead, low ratings additionally trigger a *"Can we make it right?"* private channel to the manager (alert in console).
- Ratings award loyalty points (once per session). Manager dashboard shows rating trend, comments, and unresolved low-rating alerts.

### F10. Staff Console — Cashier, Floor & Roles (UI summary)
Role-gated navigation: **Floor** (map + requests) · **Orders** (inbox + history) · **Cashier** (bills, cash, reconcile) · **KDS** · **Admin**. PIN quick-switch for shared tablets. Dark mode for kitchens. All lists virtualized; all actions have undo where safe.

### F11. Admin Dashboard

| Module | Capabilities |
|---|---|
| **Venues & settings** | Branding, languages, currency, tax rules, service charge, tip presets, order mode, session join mode, feature flags, receipt text, Google Place ID |
| **Menu manager** | CRUD menus/categories/items/variants/modifiers/allergens/translations; drag-reorder; bulk edit; CSV import/export; image upload w/ auto-derivatives (AVIF/WebP, 3 sizes) + alt text; schedules; **instant 86 toggle**; preview as guest; publish workflow (draft → publish) with audit |
| **Deals** | Rule builder (percent/amount/bundle/BOGO/happy-hour/free-item-threshold), schedule, stacking priority, simulator ("what does this cart cost?") |
| **Floor editor** | Drag/drop tables on canvas, shapes, seats, sections, merge groups, preview map |
| **QR manager** | Generate per-table QR (SVG/PNG/PDF sheets A4 with table code + branded card), rotate keys, bulk print sheet, "table tent" templates |
| **Stations & routing** | Stations, routing rules, prep-time targets, KDS thresholds, printer targets |
| **Staff & devices** | Invite users, roles, sections, PIN reset, enroll/revoke KDS & tablet devices, session list |
| **Engagement** | Wi-Fi config, rewards catalog, point rules, games enable/disable, leaderboard TV |
| **Payments** | Enabled methods, provider credentials (encrypted at rest; masked in UI), bank-transfer details, tip routing |
| **Reports** | Sales (day/week/month, by category/item/hour), average check, tips, payment mix, refunds/voids/comps, speed-of-service (accept time, ticket time by station, call-waiter response), table turns, review trends, loyalty/games usage, cash reconciliation; CSV export; scheduled email of daily summary |
| **Audit log** | Filterable, immutable view of sensitive actions |

### F12. Notifications
- Staff: in-app sound + Web Push (VAPID) for new orders, service requests, escalations, payment received (cash needed).
- Guest: in-page toasts + (optional) Web Push opt-in for "Your food is ready/served" and "bill updated". No SMS in v1.
- All notifications are deduplicated and rate-limited.

---

## 9. REALTIME DESIGN

### 9.1 Rooms
`venue:{id}:floor` · `venue:{id}:orders` · `venue:{id}:station:{stationId}` · `venue:{id}:expo` · `session:{id}` · `table:{id}` · `game:{roomId}` · `venue:{id}:menu`

### 9.2 Event envelope
```json
{ "id": "uuidv7", "seq": 18273, "room": "session:…", "type": "order.item.status_changed",
  "ts": "2026-11-28T12:00:00.000Z", "venueId": "…", "payload": { } , "v": 1 }
```
Versioned (`v`) so clients tolerate additive changes.

### 9.3 Event catalog (MUST define Zod schemas for each)
`session.opened|participant.joined|participant.left|closed` · `cart.updated` · `order.submitted|confirmed|rejected|cancelled|status_changed` · `order.item.fired|preparing|ready|served|voided` · `kds.ticket.created|updated|bumped|recalled` · `service_request.created|acknowledged|resolved|escalated` · `table.status_changed` · `menu.availability_changed|menu.published` · `bill.updated|claim.changed` · `payment.pending|captured|failed|refunded` · `receipt.sent` · `game.lobby|state|finished` · `reward.points_changed`

### 9.4 Delivery guarantees
At-least-once with idempotent consumers (events carry unique `id`; clients dedupe); ordered per room via `seq`. Auth on `connection` and **per-room join authorization** (a guest may only join `session:{theirs}`, `table:{theirs}`, `game` rooms they belong to, `venue:{id}:menu`). Heartbeat 25 s; exponential reconnect with jitter; resync via `/v1/sync`.

---

## 10. API DESIGN

REST, JSON, versioned `/v1`, OpenAPI 3.1 auto-generated from Zod and published at `/docs` (non-prod) with typed client generated into `packages/shared/client`. Cursor pagination, RFC 7807-style problem responses. All mutating routes accept `Idempotency-Key`.

### 10.1 Public / Guest
| Method & path | Purpose |
|---|---|
| `GET /v1/public/venues/:slug` | Venue branding & public settings |
| `GET /v1/public/venues/:slug/menu` | Active menu snapshot (ETag) |
| `POST /v1/guest/sessions/resolve` | Verify QR (`tableCode`,`k`) → create/join session; sets cookie |
| `POST /v1/guest/sessions/:id/join-requests` / `…/approve` / `…/code` | Join flows |
| `GET /v1/guest/session` | Current session, participants, cart, orders, bill |
| `PATCH /v1/guest/participant` | Display name, locale, allergen profile |
| `PUT /v1/guest/cart/items` · `DELETE /v1/guest/cart/items/:id` | Cart mutate |
| `POST /v1/guest/cart/validate` | Authoritative re-price |
| `POST /v1/guest/orders` | Submit (idempotent) |
| `POST /v1/guest/orders/:id/cancel` | Cancel pre-confirm |
| `POST /v1/guest/service-requests` · `DELETE …/:id` | Call waiter / cancel |
| `GET /v1/guest/bill` | Current bill, claims, balance |
| `POST /v1/guest/bill/claims` · `DELETE …/:id` | Claim items (TTL) |
| `POST /v1/guest/payments` | Create payment (method, allocation, tip, bill version) |
| `GET /v1/guest/payments/:id` | Poll payment status |
| `POST /v1/guest/receipt-email` | Set receipt email |
| `POST /v1/guest/reviews` · `POST /v1/guest/feedback` | Rating & private feedback |
| `GET /v1/guest/wifi` | Wi-Fi creds (gate enforced) |
| `GET/POST /v1/guest/games/*` · `GET /v1/guest/rewards` · `POST /v1/guest/rewards/:id/redeem` | Engagement |
| `GET /v1/sync` | Resync events/snapshot |

### 10.2 Staff / Admin (JWT or device token; RBAC per §11)
Auth: `POST /v1/auth/login|refresh|logout|pin|totp/verify`, `POST /v1/devices/enroll`.
Orders: `GET /v1/orders`, `POST /v1/orders/:id/confirm|reject`, `POST /v1/order-items/:id/fire|bump|recall|serve|void`, `POST /v1/sessions/:id/orders` (staff-assisted).
Floor: `GET /v1/floor`, `POST /v1/tables/:id/transfer|merge|status`, `POST /v1/service-requests/:id/ack|resolve`.
Cashier: `GET /v1/bills/:id`, `POST /v1/bills/:id/adjustments|void`, `POST /v1/payments/:id/confirm-cash|confirm-transfer|refund`, `POST /v1/receipts/:id/resend`, `GET /v1/cashier/reconciliation`.
Admin CRUD: `/v1/admin/{venues,menus,categories,items,modifiers,allergens,deals,floors,tables,stations,routing-rules,staff,devices,rewards,wifi,settings,qr,reports,audit}`.
Webhooks: `POST /v1/webhooks/stripe|razorpay|email` (raw-body signature verification).
Ops: `GET /healthz` (liveness) · `GET /readyz` (DB+Redis) · `GET /metrics` (internal).

### 10.3 Rate limits (Redis token bucket)
Guest session resolve 20/min/IP · cart mutate 120/min/session · order submit 6/min/session · service request 6/min/session · payments 10/min/session · login 5/min/IP+email · games moves 10/s/room. 429 with `Retry-After`.

---

## 11. RBAC (permission matrix)

| Permission | Owner | Manager | Waiter | Kitchen | Cashier |
|---|:--:|:--:|:--:|:--:|:--:|
| `order:view` | ✅ | ✅ | ✅ | station-only | ✅ |
| `order:confirm/reject` | ✅ | ✅ | ✅ | ❌ | ❌ |
| `order:create_on_behalf` | ✅ | ✅ | ✅ | ❌ | ✅ |
| `item:bump` | ✅ | ✅ | ✅ (serve) | ✅ | ❌ |
| `item:void` | ✅ | ✅ | ⚠️ before SERVED w/ reason | ❌ | ❌ |
| `item:86` | ✅ | ✅ | ✅ | ✅ | ❌ |
| `table:manage` (merge/transfer/status) | ✅ | ✅ | ✅ | ❌ | ✅ |
| `request:ack/resolve` | ✅ | ✅ | ✅ | ❌ | ✅ |
| `bill:view` | ✅ | ✅ | ✅ | ❌ | ✅ |
| `bill:adjust/comp/discount` | ✅ | ✅ | ❌ | ❌ | ⚠️ limit (config) |
| `payment:take_cash` | ✅ | ✅ | ✅ | ❌ | ✅ |
| `payment:refund/void_bill` | ✅ | ✅ | ❌ | ❌ | ❌ |
| `menu:edit` | ✅ | ✅ | ❌ | ❌ | ❌ |
| `staff:manage` | ✅ | ⚠️ (below own role) | ❌ | ❌ | ❌ |
| `settings:edit` / `payments:config` | ✅ | ⚠️ partial | ❌ | ❌ | ❌ |
| `reports:view` | ✅ | ✅ | ❌ | ❌ | ⚠️ own shift |
| `audit:view` | ✅ | ✅ | ❌ | ❌ | ❌ |

Implementation: permissions are code constants; roles map to sets; checks happen in a single Fastify `preHandler` and are *also* re-asserted inside service layer for defense in depth. UI hides unauthorized controls but **never** relies on hiding for security.

---

## 12. SECURITY, PRIVACY & COMPLIANCE

### 12.1 Threat model highlights (write `docs/threat-model.md` in Phase 0, update per phase)
| Threat | Mitigation |
|---|---|
| Forged/guessed QR, session hijack | HMAC-signed QR, rotatable keys, HttpOnly cookie, session bound to table, `staff_code` mode, geofence soft-check |
| Remote ordering / prank orders | Staff-confirm default, cooldowns, rate limits, geofence, join modes, order caps |
| Price tampering | Server-only pricing, snapshots, bill version checks |
| Payment fraud / replay | Provider-hosted fields, webhook signature verification, idempotency, reconciliation, amount from server only |
| Cross-tenant access | RLS + tests, scoped tokens, no tenant IDs from client trust |
| XSS via notes/names | Output encoding, strict CSP (nonce), sanitize, length limits |
| CSRF | SameSite cookies + CSRF token for cookie-auth mutations, origin checks |
| Brute force / credential stuffing | Argon2id, rate limits, lockouts w/ backoff, TOTP for privileged roles, breached-password check |
| SSRF/injection | Parameterized queries only, no user-controlled URLs fetched, input validation |
| Insider misuse | Audit log, void/refund permissions & reasons, cash reconciliation, immutable ledgers |
| DoS on realtime | Connection limits, payload size limits, per-room rate limits, backpressure |
| Secrets leakage | Env-only secrets, encrypted at rest (AES-256-GCM w/ KMS-managed key) for provider keys/Wi-Fi password, secret scanning in CI |

### 12.2 Controls (MUST)
- HTTPS-only, HSTS (preload-ready), TLS 1.2+. Security headers: strict **CSP**, `X-Content-Type-Options`, `Referrer-Policy: strict-origin-when-cross-origin`, `Permissions-Policy` (geolocation only on guest), frame-ancestors none, COOP/CORP as appropriate.
- Cookies: `HttpOnly; Secure; SameSite=Lax; Path=/; __Host-` prefix where possible.
- CORS: explicit allow-list per environment; no wildcards with credentials.
- Passwords: Argon2id (memory ≥ 64 MB, t ≥ 3); check against k-anonymity breached-password API (optional); min length 12.
- Input limits: JSON body ≤ 100 KB (uploads via presigned URLs, ≤ 8 MB images, MIME sniffing + re-encode).
- Dependency hygiene: Renovate/Dependabot, `pnpm audit`, Trivy image scans, CodeQL.
- **Audit log** on: login/logout, role changes, menu publish, price edits, voids, comps, refunds, cash confirmations, settings & credential changes, device enroll/revoke, data exports.

### 12.3 Privacy & compliance
- **PCI DSS:** SAQ-A scope only (hosted payment fields/wallet sheets). No PAN/CVV storage or logging. Store provider token/ref + last4 + brand only.
- **Data protection:** GDPR / India DPDP-ready: data minimization (anonymous by default), purpose-bound consent for marketing vs receipts, **data export & deletion** endpoints for guest profiles, retention policy (anonymize guest PII after 24 months of inactivity; keep financial records per local law, e.g., 7–8 years), DPA-ready subprocessors list.
- **PII encryption at rest** for emails/phones (application-level encryption + blind index for lookup).
- **Tax invoicing:** configurable invoice numbering & fields (GST/VAT); records immutable after issue (credit notes for corrections).
- **Allergen liability:** disclaimers configurable; allergen data last-edited metadata shown to staff; changes audited.
- **Children's data:** no accounts for minors; games have no chat; no behavioural advertising.

---

## 13. UX & DESIGN SYSTEM

### 13.1 Principles
**Fast, forgiving, finger-friendly.** One primary action per screen. State always visible (what's ordered, what's cooking, what's owed). Calm under load. Never blame the guest.

### 13.2 Guest UI rules
- **Mobile-first (360×640 baseline), thumb-zone actions**, bottom sheets for detail/cart/pay, ≥ 48 px touch targets, 16 px minimum body text (prevents iOS zoom), no horizontal scroll.
- **Venue theming** from `brand_theme` via CSS variables (primary, accent, surface, radius, font from an approved list with `font-display: swap`); automatic **light/dark** via `prefers-color-scheme`; guaranteed contrast fallback if brand colors fail AA.
- Skeletons over spinners; optimistic updates; every async action has loading, success, error, and retry states. Friendly error copy; offline banner.
- Persistent mini-status chip: "Order #142 · Cooking · ~12 min".
- Motion: subtle, ≤ 200 ms, respects `prefers-reduced-motion`.

### 13.3 Console / KDS rules
- Console optimized for tablet landscape *and* phone portrait for waiters; KDS landscape, large type, high contrast, color + icon + text (never color alone), audio cues with mute and volume.
- Density modes (comfortable/compact). Keyboard shortcuts on desktop (cashier). Virtualized lists. Undo toasts.

### 13.4 Accessibility (MUST — WCAG 2.2 AA)
Semantic HTML, labelled controls, focus management in sheets/dialogs, visible focus rings, screen-reader announcements for live updates (`aria-live` polite for order status; assertive only for payment errors), color-independent status, zoom to 200% without loss, `axe-core` in CI on every key screen, manual VoiceOver/TalkBack pass before launch. RTL support (Arabic/Hebrew/Urdu) via logical CSS properties.

### 13.5 Internationalization
ICU message format (e.g., `i18next` + `intl-messageformat`), keys in `packages/shared/i18n`, **no hardcoded strings**, pluralization & number/currency/date formatting via `Intl` with venue locale/TZ. Launch locales: `en`, `hi`; architecture ready for any. Pseudo-localization test to catch overflow.

### 13.6 Design tokens
Defined in `packages/ui/tokens`: color roles (not raw colors), 4-pt spacing scale, type scale (1.2 ratio), radii, elevations, z-index map, motion durations. Components built headless-first (Radix primitives) with Tailwind; Storybook (or Ladle) with a11y addon for the shared library.

---

## 14. NON-FUNCTIONAL REQUIREMENTS

| Area | Target |
|---|---|
| Guest perf (Slow 4G, mid-range Android) | LCP ≤ 2.0 s · INP ≤ 200 ms · CLS ≤ 0.05 · initial JS ≤ 150 KB gz on menu route · images lazy + responsive AVIF/WebP |
| API latency | p95 reads ≤ 150 ms · writes ≤ 300 ms (excluding provider calls) |
| Realtime | Fan-out p95 ≤ 500 ms venue-local; reconnect + resync ≤ 3 s |
| Capacity (v1 baseline) | 50 venues · 300 concurrent tables/venue peak · 5 k concurrent WS connections/node · load-tested at 2× expected peak |
| Availability | 99.9% monthly; graceful degradation (if Redis down: REST still works, realtime degrades to polling; if email provider down: queue holds) |
| Data durability | PITR backups (≥ 7 days), daily logical backups (30 days), **restore drill documented & executed** |
| RPO / RTO | ≤ 5 min / ≤ 1 h |
| Browser support | Last 2 versions of Chrome, Safari (iOS ≥ 15), Firefox, Edge, Samsung Internet |
| Offline | Guest: read cached menu & cart; Console: connection-state UI, queued *non-critical* actions; KDS: never silently stale |

---

## 15. OBSERVABILITY

- **Tracing:** OpenTelemetry on API, worker, DB, Redis, outbound provider calls; trace ID in every log and error.
- **Metrics (Prometheus-style):** HTTP latency/error rates, WS connections, event fan-out latency, outbox lag, queue depth/age, payment success/failure by provider/method, webhook processing lag, email delivery rate, KDS offline count, order-accept latency (business metric), ticket-time by station.
- **Alerts (defined as code):** outbox lag > 30 s, payments PENDING > 5 min count, webhook failures, 5xx > 1%, queue age > 2 min, DB connections > 80%, KDS offline during open hours.
- **Dashboards:** Platform health · Service quality (per venue) · Money (payments/refunds) · Realtime.
- **Error tracking:** Sentry with release tagging & source maps; PII scrubbing ON.
- **Product analytics:** privacy-first event tracking (self-hosted PostHog or server-side events only), no third-party ad trackers.

---

## 16. TESTING STRATEGY

| Layer | Tooling | What |
|---|---|---|
| Unit | Vitest | Pure logic: bill engine, split allocation, state machines, routing, schedule evaluation, game engines, reward rules, i18n formatting |
| Property-based | fast-check | Σ allocations == total; state-machine invariants; game determinism; cart merge commutativity |
| Integration | Vitest + Testcontainers (real PG/Redis) | Repos, RLS isolation, outbox publisher, idempotency, webhook processing, concurrency (parallel confirm/claim/scan) |
| Contract | Zod schemas + OpenAPI diff in CI | No breaking API/event changes without version bump |
| Component | Vitest + Testing Library + axe | UI states, a11y, i18n |
| E2E | **Playwright** (multi-context: guest A, guest B, waiter, kitchen simultaneously) | The full journey in §2.2, split-bill with two payers, KDS bump → guest sees Served, call-waiter → floor map, rejected item flow, payment failure/retry |
| Payment sandbox | Stripe test mode + Razorpay test mode + mock provider | Success, decline, 3DS, async pending, webhook replay/out-of-order |
| Load | **k6** | 300 tables × realistic order/cart/WS chatter; soak 2 h; spike 5× |
| Chaos/resilience | Toxiproxy / manual | DB failover, Redis down, WS drops, provider timeouts |
| Security | CodeQL, Semgrep, ZAP baseline, `pnpm audit`, secret scan, RLS cross-tenant generated tests | CI-blocking on high severity |
| Visual regression | Playwright screenshots (themes × locales × RTL) | Key screens |

**Seed & fixtures:** deterministic factories (`@faker-js/faker` seeded) + the demo venue in §21.

---

## 17. DEVOPS, ENVIRONMENTS & KALI LINUX SETUP

### 17.1 Environments
`local` (docker-compose) → `preview` (per-PR ephemeral, optional) → `staging` (prod-like, provider test keys) → `production`. Config via env vars validated by a Zod schema at boot (**fail fast** with a readable error).

### 17.2 Environment variables (`.env.example` MUST be generated and kept in sync)
```
# Core
NODE_ENV=development
APP_BASE_DOMAIN=localhost
API_PUBLIC_URL=http://localhost:4000
GUEST_PUBLIC_URL=http://localhost:3000
CONSOLE_PUBLIC_URL=http://localhost:5173
# Data
DATABASE_URL=postgresql://tableflow:tableflow@localhost:5432/tableflow
REDIS_URL=redis://localhost:6379
# Security (generate with: openssl rand -base64 48)
JWT_ACCESS_SECRET=
JWT_REFRESH_SECRET=
GUEST_SESSION_SECRET=
QR_KEY_ENCRYPTION_KEY=
DATA_ENCRYPTION_KEY=        # AES-256-GCM key (base64, 32 bytes)
# Storage
S3_ENDPOINT=http://localhost:9000
S3_BUCKET=tableflow-media
S3_ACCESS_KEY=minioadmin
S3_SECRET_KEY=minioadmin
S3_PUBLIC_BASE_URL=http://localhost:9000/tableflow-media
# Payments
STRIPE_SECRET_KEY=
STRIPE_WEBHOOK_SECRET=
RAZORPAY_KEY_ID=
RAZORPAY_KEY_SECRET=
RAZORPAY_WEBHOOK_SECRET=
PAYMENT_PROVIDER_DEFAULT=mock   # mock | stripe | razorpay
# Email
EMAIL_PROVIDER=mailpit           # mailpit | resend | postmark
EMAIL_FROM="TableFlow <no-reply@example.com>"
RESEND_API_KEY=
# Push
VAPID_PUBLIC_KEY=
VAPID_PRIVATE_KEY=
VAPID_SUBJECT=mailto:admin@example.com
# Observability
SENTRY_DSN=
OTEL_EXPORTER_OTLP_ENDPOINT=
LOG_LEVEL=info
```

### 17.3 Local setup on **Kali Linux** (assume non-root user, zsh)
```bash
# 1) System deps
sudo apt update && sudo apt install -y git curl build-essential openssl docker.io docker-compose
sudo systemctl enable --now docker
sudo usermod -aG docker "$USER" && newgrp docker      # or log out/in

# 2) Node 22 via nvm + pnpm via corepack
curl -o- https://raw.githubusercontent.com/nvm-sh/nvm/master/install.sh | bash
exec zsh && nvm install 22 && nvm use 22
corepack enable && corepack prepare pnpm@latest --activate

# 3) Project bootstrap
git clone <repo> tableflow && cd tableflow
cp .env.example .env
for k in JWT_ACCESS_SECRET JWT_REFRESH_SECRET GUEST_SESSION_SECRET QR_KEY_ENCRYPTION_KEY DATA_ENCRYPTION_KEY; do
  sed -i "s|^$k=.*|$k=$(openssl rand -base64 48 | tr -d '\n')|" .env; done
docker compose -f infra/docker-compose.yml up -d     # postgres, redis, minio, mailpit
pnpm install
pnpm --filter @tableflow/db prisma migrate dev && pnpm --filter @tableflow/db seed
pnpm dev                                             # turbo runs guest, console, api, worker
```
Local URLs: Guest `:3000` · Console `:5173` · API `:4000` · Mailpit `:8025` · MinIO console `:9001`.
> Dev tip for testing on a real phone over LAN: bind dev servers to `0.0.0.0`, scan the table QR generated against your LAN IP, or use a tunnel (`cloudflared tunnel --url http://localhost:3000`) so Apple Pay / geolocation (HTTPS-only) can be tested.

### 17.4 CI pipeline (GitHub Actions) — all required to merge
`install (frozen lockfile)` → `typecheck` → `lint` → `unit+property` → `integration (services: pg, redis)` → `build` → `e2e (Playwright, sharded)` → `a11y` → `audit + CodeQL + Semgrep + secret scan + Trivy` → `OpenAPI/event-schema diff` → `bundle-size budget` → preview deploy. Main merges auto-deploy to staging; production by tagged release with manual approval and **migration dry-run**.

### 17.5 Migrations
Expand → migrate → contract; backward compatible across one deploy. Never edit a shipped migration. Destructive steps need an ADR + backup verification.

### 17.6 Runbooks (write in `docs/runbooks/`)
Payment stuck PENDING · Webhook backlog · KDS offline · Redis outage · DB failover/restore · Rotate secrets/QR keys · Provider outage (switch to cash/bank-transfer-only mode via flag) · Mass 86 during stock-out · Walk-out handling.

---

## 18. PHASED ROADMAP (session-sized; each phase = shippable vertical slice)

> **Rule:** Do phases in order. Do not start Phase N+1 until Phase N's exit criteria are green and recorded in `Mind.md`. If a phase is too large for one session, split it into sub-steps (`P3a`, `P3b`) in `Mind.md` — but never skip its acceptance tests.

### P0 — Foundation
**Build:** monorepo (pnpm+turbo), shared TS/ESLint/Prettier/Vitest configs, Docker compose, `.env` validation, Prisma baseline + RLS helpers, Fastify skeleton (health/ready/OpenAPI/error taxonomy/logging/rate-limit/idempotency middleware), Socket.IO gateway skeleton with Redis adapter, outbox publisher, auth (staff login/refresh/PIN/RBAC guard), CI pipeline, `docs/threat-model.md`, `Mind.md` initialized.
**Exit:** `pnpm install && pnpm build && pnpm test` green; `curl /readyz` OK; login works; RLS cross-tenant test passes; CI green.

### P1 — Catalog & Admin basics
**Build:** tenants/venues/settings, menus/categories/items/variants/modifiers/allergens/tax classes/translations, media upload pipeline, admin menu manager UI (CRUD, reorder, 86 toggle, preview), schedule evaluation (pure), menu public endpoint with ETag/cache, **demo seed (§21)**.
**Exit:** Admin builds a full menu; public endpoint serves it in < 120 KB gz; schedule tests (timezone/DST) pass; 86 toggle emits event.

### P2 — Floor, Tables, QR, Sessions
**Build:** floors/tables/sections, floor editor, QR key mgmt + signed QR generation (SVG/PDF sheet), `sessions/resolve` with all join modes, cookie/JWT, session rooms, participants, idle expiry job.
**Exit:** Scan→session works; tamper test 403; concurrency test (1 session under 20 parallel scans); printable QR sheet downloads.

### P3 — Guest menu, cart, ordering
**Build:** guest PWA shell (theming, i18n, a11y baseline), menu browse/search/filter/allergen profile, item detail, shared realtime cart, server re-pricing, order submit (idempotent), order tracking stepper, cancel-before-confirm.
**Exit:** Playwright: two phones, one table, shared cart → place order; idempotency & price-tamper tests pass; Lighthouse budgets met.

### P4 — Staff orders & table ops
**Build:** console shell (roles, PIN switch), orders inbox, confirm/reject, routing → order items fire, auto-accept, staff-assisted ordering, void/comp w/ reasons, transfer/merge, audit logging.
**Exit:** confirm→fire path < 500 ms p95 locally; double-confirm race test; reject flow notifies guest.

### P5 — Kitchen Display System
**Build:** stations/routing admin, device enrollment, KDS UI (tickets, timers, thresholds, allergy banner, bump/recall/undo, expo view, 86-from-line), reconnect/resync, wake lock, kiosk PWA.
**Exit:** Chaos test (60 s drop) passes; thresholds tested; end-to-end guest→kitchen→"Ready" visible to guest.

### P6 — Call waiter & live floor map
**Build:** service requests, floor map UI w/ status colors & badges, sections filter, ack/resolve, SLA escalation job, Web Push for staff.
**Exit:** Tap→pulse < 1 s p95; duplicate suppression; section-authorization tests.

### P7 — Billing, split, tip, payments
**Build:** bill engine + golden vectors + property tests, bill read model, claims/locks, split modes, tip, `PaymentProvider` + Mock/Stripe/Razorpay/Cash/BankTransfer adapters, webhooks + reconciliation job, partial payments, close-session flow, cashier tools, refunds.
**Exit:** All F8 acceptance tests pass in sandbox; webhook replay/out-of-order fixtures pass; Σ-property tests pass at 10 k random cases.

### P8 — Receipts & reviews
**Build:** React-Email receipt (+PDF), email worker w/ retries & bounce webhooks, receipt numbering, public receipt page, rating/Google link/private feedback, manager alerts.
**Exit:** Receipt renders correctly in snapshot tests (en/hi, tax modes); resend works; review flow never gates Google link.

### P9 — Wi-Fi, Rewards, Games
**Build:** Wi-Fi sheet + QR + gating, loyalty ledger + earn rules + redeem + optional identity (magic link), game engines (4 games) + realtime rooms + matchmaking + leaderboards + caps.
**Exit:** Engine determinism tests; reconnect-resync test; idempotent point grants; redemption applied to bill correctly.

### P10 — Admin completeness, reports, hardening
**Build:** deals builder + simulator, reports & CSV, audit viewer, settings polish, i18n completion (en/hi + RTL smoke), full a11y pass, performance tuning, security review fixes, k6 load & soak, chaos drills.
**Exit:** NFR table (§14) verified with evidence in `docs/`; zero high/critical findings; WCAG AA axe clean.

### P11 — Launch readiness
**Build:** production infra as code, backups + restore drill, monitoring & alerts live, runbooks, pilot-venue onboarding checklist, load-shed & provider-outage modes, docs for venue staff (1-page quick guides), support tooling (impersonation with audit + consent).
**Exit:** Staging full-journey rehearsal with real sandbox payments; sign-off checklist (§22) complete.

---

## 19. EDGE-CASE CATALOG (each MUST have a test or explicit handling note)

**Sessions & tables:** party moves tables mid-meal (transfer) · two parties scan same table minutes apart · QR photographed and used remotely · table merged for large party (shared bill) · session idle > threshold with unpaid bill (staff prompt, never auto-close with balance) · guest closes browser and returns (cookie resume) · cookies disabled (fallback signed URL param, session-scoped) · host leaves session.
**Ordering:** item 86'd between add-to-cart and submit · price changed mid-session (snapshot rule) · modifier min/max violated by stale client · stock hits zero mid-submit (atomic decrement, partial accept UX) · duplicate submits · simultaneous cart edits · very large orders (≥ 60 lines) · special characters/emoji/RTL in notes · item scheduled to disappear (happy hour ends) while in cart (grace or reprice policy: **honor price for carts created before cutoff for 10 min**, configurable) · alcohol/age-restricted items (flag, verify at serve).
**Kitchen:** ticket for item whose station is offline (fallback station) · reject after cooking started (waste log, bill adjustment) · re-fire/remake with reason (no charge) · recall after bump · clock skew between KDS and server (use server timestamps) · KDS loses power (resync from snapshot).
**Payments:** payment succeeded but guest closed tab (webhook closes loop) · webhook before redirect / after redirect / duplicated / never arrives (reconcile) · card declined → retry other method without losing claims (locks released) · wallet unsupported device → hide button · partial pay then new order added (bill version bump; existing payments stay valid; new balance computed) · tip changed after payment authorized (not allowed; tip fixed at capture) · refund on split payment (per-payment) · tip refund policy · currency exponents (JPY/KWD) · rounding rules with cash · walk-out (staff marks `ABANDONED`, loss recorded, reported) · overpayment protection · two guests pay the same line simultaneously (lock) · provider outage (feature-flag to cash/bank-only).
**Data/Time:** DST transitions in schedules · venue timezone ≠ server timezone · business-day rollover for order numbers (configurable cutoff e.g., 04:00) · leap-day/month-end reports.
**Realtime:** duplicate/out-of-order events · gap detection → snapshot resync · stale tab after phone sleep (visibilitychange → resync) · WebSocket blocked by network (polling fallback).
**Comms:** email bounce/complaint · invalid email typos (suggest corrections: `gmial.com`) · receipt resend rate-limited.
**i18n:** missing translation fallback · long German/Hindi strings overflow · RTL layout mirroring · locale-specific number/currency formats.

---

## 20. `Mind.md` — REQUIRED TEMPLATE (create in P0; update continuously)

```markdown
# Mind.md — TableFlow live state
_Last updated: <ISO timestamp> · Agent/session: <name/id> · Commit: <short sha>_

## 0. TL;DR (3 lines max)
<where the project is, what's next, any blocker>

## 1. CURRENT STATE
- Current phase: P# — <name> · Status: not-started | in-progress | blocked | done
- Last green build: <sha> · Test counts: unit N · integration N · e2e N
- Running locally with: `pnpm dev` (ports: guest 3000, console 5173, api 4000)

## 2. PHASE LEDGER
| Phase | Status | Exit criteria met? | Evidence (test/report path) |
|---|---|---|---|
| P0 | | | |
(… one row per phase P0–P11)

## 3. NEXT ACTION  ← the most important section
<One precise instruction a fresh AI could execute immediately: file paths, function names, the failing test to fix, the command to run.>

## 4. IN-FLIGHT / UNCOMMITTED
<anything half-done, with branch name and how to finish or revert>

## 5. DECISIONS (ADR-lite)
| ID | Date | Decision | Why | Alternatives rejected |

## 6. ASSUMPTIONS (made because the spec was silent)
- A1: …

## 7. KNOWN ISSUES / TECH DEBT
| ID | Severity | Description | Repro | Planned fix |

## 8. BACKLOG (deferred work, each guarded by a feature flag)
- B1: …

## 9. HUMAN ACTIONS NEEDED
- [ ] e.g., Provide Stripe test keys in `.env` · Configure Google Place ID · Verify sending domain DNS for email

## 10. API / EVENT / SCHEMA CHANGELOG
<breaking or notable contract changes with dates>

## 11. TEST & PERF EVIDENCE
<latest Lighthouse numbers, k6 summary, coverage %, a11y report links>

## 12. COMMANDS CHEATSHEET
<exact commands that work in this repo: dev, test, migrate, seed, lint, e2e, load>
```

---

## 21. DEMO SEED DATA (deterministic, created by `pnpm seed`)

- **Tenant:** "Spice & Co. Hospitality" · **Venue:** "Spice & Co. — Hazratganj" (`slug: spiceco`), timezone `Asia/Kolkata`, currency `INR`, locales `en`,`hi`, tax exclusive 5% GST, service charge 0%, tips 5/10/15%.
- **Floors/Tables:** 2 floors, **18 tables** (`T01…T18`, mix of 2/4/6-seaters), 3 sections.
- **Stations:** Grill, Tandoor, Cold/Salads, Beverages, Dessert, Expo.
- **Menus:** All-day + Happy Hour (16:00–19:00, discounted beverages). **~45 items** across Starters, Mains, Breads, Rice, Desserts, Beverages; each with allergens (varied), spice 0–5, veg/vegan/halal flags, variants (Half/Full), modifiers (spice level, extras), translations en/hi, images (placeholder generated assets), 3 items with `requires_age_check`, 2 deals (combo + happy-hour).
- **Users (dev only, printed to console, never in prod):** owner, manager, 2 waiters (PIN `1111`,`2222`), kitchen device, cashier.
- **Loyalty/games:** 4 rewards, trivia question bank (50 Qs), Wi-Fi config.
- **Seeded scenario script:** `pnpm seed:scenario busy-friday` creates open sessions, in-flight orders at varied ages, 2 open service requests, one partially paid bill — used for demos, KDS/floor visual testing, and load baselines.

---

## 22. FINAL DEFINITION OF DONE (launch checklist — all MUST be ✅ with evidence in `Mind.md`)

**Product:** every step of §2.2 works end-to-end in Playwright with 2 guests + waiter + kitchen · all F1–F12 acceptance criteria green.
**Money:** bill/split/tip property tests green · webhook replay/out-of-order suite green · reconciliation job proven · refund path proven · cash reconciliation report correct.
**Reliability:** chaos drills passed (DB, Redis, WS, provider) · backup restore drill executed & timed · alerts firing in staging test · runbooks reviewed.
**Security:** threat model current · ASVS L2 checklist reviewed · RLS isolation tests green · no high/critical vulns · pen-test/ZAP baseline clean · secrets rotated & scoped.
**Quality:** coverage thresholds met · zero flaky tests tolerated (quarantine = bug) · WCAG 2.2 AA axe clean + manual SR pass · perf budgets (§14) met with recorded evidence.
**Ops:** staging mirrors prod · migrations dry-run · rollback plan documented · on-call/runbooks · staff quick-guides · pilot venue checklist.
**Docs:** README (setup in < 15 min on Kali/macOS/Linux), architecture overview, ADRs, API docs, event catalog, `.env.example` complete, `Mind.md` current.

---

## 23. KICK-OFF PROMPT (paste this as the first message to the coding agent)

```text
You are the lead engineer building TableFlow, a QR-based restaurant ordering, kitchen display,
floor-management, payment and guest-engagement platform.

1. Read /implementation.md completely — it is your constitution. Then read /Mind.md if it exists.
   If Mind.md does not exist, create it from §20 and begin at Phase P0.
2. Follow §1 (Operating Contract) strictly: small commits, tests with every feature, main always
   green, no placeholders, never touch raw card data, update Mind.md every ~30–45 minutes, and
   leave a precise NEXT ACTION before your session ends (your quota can end at any time).
3. Execute phases in order (§18). Within a phase, build vertical slices and verify each against
   its acceptance criteria. Do not start the next phase until the current phase's exit criteria
   are green and recorded.
4. Where the spec is silent, choose the boring, secure, proven option; log it in Mind.md
   (DECISIONS/ASSUMPTIONS) and continue. Only stop for a genuine blocker per §1.9 — otherwise
   mock behind the interface and keep moving.
5. Commands run on Kali Linux (zsh, non-root) — follow §17.3 for setup.

Begin now: read the files, report in ≤10 lines what you understood and your plan for this
session, then start Phase P0.
```

---
*End of `implementation.md` — build the table, not the excuse.* 🍽️
