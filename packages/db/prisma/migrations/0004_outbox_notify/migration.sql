-- Add transaction-safe PostgreSQL LISTEN/NOTIFY wake-up trigger for outbox_events
CREATE OR REPLACE FUNCTION notify_outbox_event()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  PERFORM pg_notify('tableflow_outbox', '');
  RETURN NULL;
END;
$$;

DROP TRIGGER IF EXISTS outbox_events_notify ON "outbox_events";
CREATE TRIGGER outbox_events_notify
  AFTER INSERT ON "outbox_events"
  FOR EACH STATEMENT EXECUTE FUNCTION notify_outbox_event();
