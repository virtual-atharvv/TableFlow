-- TableFlow 0002_p2_join_requests migration
CREATE TABLE "session_join_requests" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "session_id" UUID NOT NULL,
    "device_fingerprint_hash" TEXT NOT NULL,
    "display_name" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'pending',
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "resolved_at" TIMESTAMPTZ(6),
    CONSTRAINT "session_join_requests_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "session_join_requests_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "session_join_requests_status_check" CHECK ("status" IN ('pending', 'approved', 'denied'))
);

CREATE INDEX "session_join_requests_tenant_id_idx" ON "session_join_requests"("tenant_id");
CREATE INDEX "session_join_requests_session_id_status_idx" ON "session_join_requests"("session_id", "status");

GRANT SELECT, INSERT, UPDATE, DELETE ON "session_join_requests" TO tableflow_app;

ALTER TABLE "session_join_requests" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "session_join_requests" FORCE ROW LEVEL SECURITY;
CREATE POLICY "tenant_isolation" ON "session_join_requests"
    USING (
        current_setting('app.bypass_rls', true) = 'on'
        OR tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid
    )
    WITH CHECK (
        current_setting('app.bypass_rls', true) = 'on'
        OR tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid
    );
