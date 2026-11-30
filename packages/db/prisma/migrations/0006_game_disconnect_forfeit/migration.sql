ALTER TABLE "game_rooms"
  ADD COLUMN IF NOT EXISTS "finish_reason" TEXT,
  ADD COLUMN IF NOT EXISTS "disconnect_deadline_at" TIMESTAMPTZ(6),
  ADD COLUMN IF NOT EXISTS "valid_move_count" INTEGER NOT NULL DEFAULT 0;

ALTER TABLE "game_players"
  ADD COLUMN IF NOT EXISTS "disconnected_at" TIMESTAMPTZ(6),
  ADD COLUMN IF NOT EXISTS "disconnect_deadline_at" TIMESTAMPTZ(6);

CREATE INDEX IF NOT EXISTS "game_rooms_active_deadline_idx"
  ON "game_rooms" ("disconnect_deadline_at")
  WHERE "status" = 'active' AND "disconnect_deadline_at" IS NOT NULL;
