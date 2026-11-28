-- TableFlow 0003_p8_receipt_delivery migration
ALTER TABLE "receipts"
    ADD COLUMN IF NOT EXISTS "attempts" INTEGER NOT NULL DEFAULT 0,
    ADD COLUMN IF NOT EXISTS "last_error" TEXT,
    ADD COLUMN IF NOT EXISTS "next_retry_at" TIMESTAMPTZ(6);

CREATE INDEX IF NOT EXISTS "receipts_delivery_queue_idx"
    ON "receipts"("status", "next_retry_at")
    WHERE "status" = 'queued';
