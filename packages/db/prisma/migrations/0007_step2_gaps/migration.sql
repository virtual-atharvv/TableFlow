CREATE TABLE IF NOT EXISTS "receipt_sequences" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "venue_id" UUID NOT NULL,
    "year" INTEGER NOT NULL,
    "last_seq" INTEGER NOT NULL DEFAULT 0,
    CONSTRAINT "receipt_sequences_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "receipt_sequences_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "receipt_sequences_venue_id_fkey" FOREIGN KEY ("venue_id") REFERENCES "venues"("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "receipt_sequences_last_seq_check" CHECK ("last_seq" >= 0)
);
CREATE UNIQUE INDEX IF NOT EXISTS "receipt_sequences_venue_id_year_key" ON "receipt_sequences"("venue_id", "year");
CREATE INDEX IF NOT EXISTS "receipt_sequences_tenant_id_idx" ON "receipt_sequences"("tenant_id");

CREATE TABLE IF NOT EXISTS "cash_reconciliations" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "venue_id" UUID NOT NULL,
    "submitted_by_user_id" UUID NOT NULL,
    "from_at" TIMESTAMPTZ(6) NOT NULL,
    "to_at" TIMESTAMPTZ(6) NOT NULL,
    "expected_cash_minor" BIGINT NOT NULL,
    "counted_cash_minor" BIGINT NOT NULL,
    "variance_minor" BIGINT NOT NULL,
    "notes" TEXT,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "cash_reconciliations_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "cash_reconciliations_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "cash_reconciliations_venue_id_fkey" FOREIGN KEY ("venue_id") REFERENCES "venues"("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "cash_reconciliations_user_fkey" FOREIGN KEY ("submitted_by_user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "cash_reconciliations_amounts_check" CHECK ("expected_cash_minor" >= 0 AND "counted_cash_minor" >= 0)
);
CREATE INDEX IF NOT EXISTS "cash_reconciliations_tenant_id_idx" ON "cash_reconciliations"("tenant_id");
CREATE INDEX IF NOT EXISTS "cash_reconciliations_venue_created_idx" ON "cash_reconciliations"("venue_id", "created_at" DESC);

CREATE TABLE IF NOT EXISTS "push_subscriptions" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "venue_id" UUID NOT NULL,
    "user_id" UUID,
    "session_id" UUID,
    "actor_kind" TEXT NOT NULL,
    "endpoint" TEXT NOT NULL,
    "p256dh" TEXT NOT NULL,
    "auth_secret" TEXT NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "last_notified_at" TIMESTAMPTZ(6),
    CONSTRAINT "push_subscriptions_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "push_subscriptions_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "push_subscriptions_venue_id_fkey" FOREIGN KEY ("venue_id") REFERENCES "venues"("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "push_subscriptions_actor_kind_check" CHECK ("actor_kind" IN ('staff', 'guest'))
);
CREATE UNIQUE INDEX IF NOT EXISTS "push_subscriptions_tenant_endpoint_key" ON "push_subscriptions"("tenant_id", "endpoint");
CREATE INDEX IF NOT EXISTS "push_subscriptions_tenant_id_idx" ON "push_subscriptions"("tenant_id");
CREATE INDEX IF NOT EXISTS "push_subscriptions_venue_kind_idx" ON "push_subscriptions"("venue_id", "actor_kind");

DO $$
DECLARE
    tbl TEXT;
BEGIN
    FOREACH tbl IN ARRAY ARRAY['receipt_sequences', 'cash_reconciliations', 'push_subscriptions']
    LOOP
        EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON %I TO tableflow_app', tbl);
        EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', tbl);
        EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', tbl);
        EXECUTE format('DROP POLICY IF EXISTS tenant_isolation ON %I', tbl);
        EXECUTE format(
            'CREATE POLICY tenant_isolation ON %I
             USING (
                 current_setting(''app.bypass_rls'', true) = ''on''
                 OR tenant_id = NULLIF(current_setting(''app.tenant_id'', true), '''')::uuid
             )
             WITH CHECK (
                 current_setting(''app.bypass_rls'', true) = ''on''
                 OR tenant_id = NULLIF(current_setting(''app.tenant_id'', true), '''')::uuid
             )',
            tbl
        );
    END LOOP;
END
$$;
