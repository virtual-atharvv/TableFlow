import type pg from 'pg';
import type { Logger } from 'pino';
import type { Server as SocketIOServer } from 'socket.io';
import { EventEnvelopeSchema } from '@tableflow/shared';
import { withSystemDb } from '@tableflow/db';
import type { MetricsRegistry } from '../lib/metrics.js';

export class OutboxPublisher {
  private timer: NodeJS.Timeout | null = null;
  private running = false;
  private stopped = false;
  private inflight: Promise<number> | null = null;

  constructor(
    private readonly pool: pg.Pool,
    private readonly io: SocketIOServer,
    private readonly metrics: MetricsRegistry,
    private readonly logger: Logger,
    private readonly pollIntervalMs = 50,
  ) {}

  start(): void {
    if (this.timer !== null) {
      return;
    }
    this.stopped = false;
    this.timer = setInterval(() => {
      if (!this.stopped) {
        void this.flushOnce();
      }
    }, this.pollIntervalMs);
  }

  async stop(): Promise<void> {
    this.stopped = true;
    if (this.timer !== null) {
      clearInterval(this.timer);
      this.timer = null;
    }
    if (this.inflight !== null) {
      await this.inflight;
    }
  }

  private isStopped(): boolean {
    return this.stopped;
  }

  async flushOnce(): Promise<number> {
    if (this.running || this.isStopped()) {
      return 0;
    }
    this.running = true;
    const run = (async (): Promise<number> => {
      try {
        const publishedCount = await withSystemDb(this.pool, async (client) => {
          const res = await client.query<{
            id: string;
            seq: string;
            venue_id: string;
            room: string;
            type: string;
            payload: Record<string, unknown>;
            created_at: Date;
          }>(
            `SELECT id, seq::text, venue_id, room, type, payload, created_at
             FROM outbox_events
             WHERE published_at IS NULL
             ORDER BY seq ASC
             LIMIT 100
             FOR UPDATE SKIP LOCKED`,
          );

          if (res.rows.length === 0 || this.isStopped()) {
            return 0;
          }

          const publishedIds: string[] = [];
          for (const row of res.rows) {
            const envelope = EventEnvelopeSchema.safeParse({
              id: row.id,
              seq: Number(row.seq),
              room: row.room,
              type: row.type,
              ts: row.created_at.toISOString(),
              venueId: row.venue_id,
              payload: row.payload,
              v: 1,
            });
            if (!envelope.success) {
              this.logger.error(
                { outboxId: row.id, issues: envelope.error.issues },
                'Invalid outbox event payload skipped',
              );
              publishedIds.push(row.id);
              continue;
            }
            if (this.isStopped()) {
              break;
            }
            this.io.to(envelope.data.room).emit('event', envelope.data);
            publishedIds.push(row.id);
          }

          if (publishedIds.length > 0) {
            await client.query(
              `UPDATE outbox_events SET published_at = NOW() WHERE id = ANY($1::uuid[])`,
              [publishedIds],
            );
            this.metrics.incOutboxPublished(publishedIds.length);
          }

          return publishedIds.length;
        });
        return publishedCount;
      } catch (err) {
        this.logger.error(
          { err: err instanceof Error ? err.message : String(err) },
          'Outbox flush failed',
        );
        return 0;
      } finally {
        this.running = false;
        this.inflight = null;
      }
    })();
    this.inflight = run;
    return run;
  }
}
