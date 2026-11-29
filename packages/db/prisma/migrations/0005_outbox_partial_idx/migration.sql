-- Partial index so OutboxPublisher drains unpublished rows in O(unpublished)
-- even after millions of published outbox_events accumulate.
CREATE INDEX IF NOT EXISTS "outbox_events_unpublished_seq_idx"
  ON "outbox_events" ("seq")
  WHERE "published_at" IS NULL;
