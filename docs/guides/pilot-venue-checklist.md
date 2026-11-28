# Pilot Venue Onboarding & Staging Rehearsal Checklist

## 1. Venue & Legal Readiness
- [ ] Configure timezone (`IANA`), currency (`INR` / local), locales (`en`, `hi`), GST/VAT tax IDs, and `receipt_footer`.
- [ ] Configure `google_place_id` (non-gated Google review link enabled cleanly).
- [ ] Populate menu catalog, allergens (`contains` / `may_contain`), dietary flags, schedules, and 21+ age-check flags.
- [ ] Print laminated A4 QR table tents via `/v1/admin/qr/sheet` and verify 100% physical scan -> `T01..T18` resolution.

## 2. Staging Rehearsal Scenario (2 Guests + Waiter + Kitchen + Cashier)
- [ ] Reset & seed rehearsal state (`pnpm seed && pnpm seed:scenario busy-friday`).
- [ ] Guest A & Guest B join same table via QR; verify shared cart realtime sync across devices.
- [ ] Submit mixed-station order; Waiter confirms -> Grill & Beverages KDS receive station-scoped tickets `< 500 ms`.
- [ ] Kitchen bumps items -> Guest sees `Ready` & Waiter serves; test KDS disconnect & `/v1/sync` reconnect recovery.
- [ ] Guest A calls waiter -> Floor map pulses red; Waiter `Ack` -> `Resolve`.
- [ ] Guests split bill (`By Item`), claim lines, tip 10%, pay via Stripe/Razorpay test mode (incl. card decline -> retry flow).
- [ ] Receipt delivered + `/r/{token}` PDF rendered cleanly; guest submits star review -> verify Google Share never gated + manager urgent alert works.
- [ ] Guest claims Wi-Fi unlock, redeems loyalty reward onto bill, plays cross-table Tic-Tac-Toe & views `/tv/leaderboard`.
- [ ] Owner exports audited CSV report & runs `./scripts/with-local-pg.sh ./scripts/backup-restore-drill.sh` (`RTO < 1h`).
