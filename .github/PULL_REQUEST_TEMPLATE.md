## Summary

<!-- Describe what changed and why. Reference any related issue (e.g., Fixes #123). -->

## Scope

- [ ] `@tableflow/api`
- [ ] `@tableflow/worker`
- [ ] `@tableflow/guest`
- [ ] `@tableflow/console`
- [ ] `@tableflow/shared`
- [ ] `@tableflow/db`
- [ ] `@tableflow/e2e`
- [ ] Docs / Infra / CI

## Verification Checklist

- [ ] `pnpm typecheck && pnpm lint && pnpm format:check` pass
- [ ] `pnpm build` passes cleanly
- [ ] `pnpm test:coverage --force` passes enforced §1.5 thresholds (`100%` on `money.ts` / `bill.ts` / `state-machines`, `>= 95%` shared, `>= 85%` api branches)
- [ ] `pnpm --filter @tableflow/db test:integration` passes RLS & append-only trigger checks
- [ ] `pnpm test:e2e` passes (if UI, auth, ordering, billing, or Socket.IO paths changed)
- [ ] `pnpm --filter @tableflow/api openapi:export` run (if API routes/schemas changed)
- [ ] No secrets or `.env` files committed
