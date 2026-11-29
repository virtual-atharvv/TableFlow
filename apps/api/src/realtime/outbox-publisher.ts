import type pg from 'pg';
import type { Logger } from 'pino';
import type { Server as SocketIOServer } from 'socket.io';
import { EventEnvelopeSchema } from '@tableflow/shared';
import { withSystemDb } from '@tableflow/db';
import type { MetricsRegistry } from '../lib/metrics.js';

const OUTBOX_NOTIFY_CHANNEL = 'tableflow_outbox';

export class OutboxPublisher {
  private timer: NodeJS.Timeout | null = null;
  private reconnectTimer: NodeJS.Timeout | null = null;
  private listenerClient: pg.PoolClient | null = null;
  private connectingListener: Promise<void> | null = null;
  private running = false;
  private stopped = false;
  private pendingWakeup = false;
  private listening = false;

  constructor(
    private readonly pool: pg.Pool,
    private readonly io: SocketIOServer,
    private readonly metrics: MetricsRegistry,
    private readonly logger: Logger,
    private readonly pollIntervalMs = 1000,
  ) {}

  getListenerStatus(): { readonly listening: boolean; readonly pollIntervalMs: number } {
    return {
      listening: this.listening,
      pollIntervalMs: this.pollIntervalMs,
    };
  }

  private async connectListener(): Promise<void> {
    if (this.isStopped() || this.listenerClient !== null) {
      return;
    }
    let client: pg.PoolClient | undefined;
    try {
      const connectedClient = await this.pool.connect();
      client = connectedClient;
      if (this.isStopped()) {
        connectedClient.release();
        return;
      }

      const onNotification = (msg: { channel: string }) => {
        if (msg.channel !== OUTBOX_NOTIFY_CHANNEL || this.isStopped()) {
          return;
        }
        if (this.running) {
          this.pendingWakeup = true;
          return;
        }
        void this.flushOnce();
      };

      const onError = (err: Error) => {
        this.listening = false;
        this.logger.warn({ err: err.message }, 'Outbox LISTEN client error; reconnecting');
        if (this.listenerClient === connectedClient) {
          this.listenerClient = null;
          connectedClient.removeListener('notification', onNotification);
          connectedClient.removeListener('error', onError);
          connectedClient.release(true);
        }
        this.scheduleReconnect();
      };

      connectedClient.on('notification', onNotification);
      connectedClient.on('error', onError);
      await connectedClient.query(`LISTEN ${OUTBOX_NOTIFY_CHANNEL}`);
      if (this.isStopped()) {
        connectedClient.removeListener('notification', onNotification);
        connectedClient.removeListener('error', onError);
        await connectedClient.query(`UNLISTEN ${OUTBOX_NOTIFY_CHANNEL}`).catch(() => undefined);
        connectedClient.release();
        return;
      }

      this.listenerClient = connectedClient;
      this.listening = true;
      void this.flushOnce();
    } catch (err) {
      this.listening = false;
      if (client !== undefined) {
        client.release(true);
      }
      this.logger.warn(
        { err: err instanceof Error ? err.message : String(err) },
        'Outbox LISTEN setup failed; relying on fallback poll',
      );
      this.scheduleReconnect();
    }
  }

  private scheduleReconnect(): void {
    if (this.isStopped() || this.reconnectTimer !== null) {
      return;
    }
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      if (!this.isStopped()) {
        this.connectingListener = this.connectListener().finally(() => {
          this.connectingListener = null;
        });
      }
    }, 1000);
  }

  start(): void {
    if (this.timer !== null) {
      return;
    }
    this.stopped = false;
    this.connectingListener = this.connectListener().finally(() => {
      this.connectingListener = null;
    });
    this.timer = setInterval(() => {
      if (!this.isStopped()) {
        void this.flushOnce();
      }
    }, this.pollIntervalMs);
  }

  async stop(): Promise<void> {
    this.stopped = true;
    this.pendingWakeup = false;
    this.listening = false;
    if (this.timer !== null) {
      clearInterval(this.timer);
      this.timer = null;
    }
    if (this.reconnectTimer !== null) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    if (this.connectingListener !== null) {
      await this.connectingListener.catch(() => undefined);
    }
    if (this.inflight !== null) {
      await this.inflight;
    }
    if (this.listenerClient !== null) {
      const c = this.listenerClient;
      this.listenerClient = null;
      c.removeAllListeners('notification');
      c.removeAllListeners('error');
      await c.query(`UNLISTEN ${OUTBOX_NOTIFY_CHANNEL}`).catch(() => undefined);
      c.release();
    }
  }

  private inflight: Promise<number> | null = null;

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
        let totalPublished = 0;
        for (let batch = 0; batch < 10 && !this.isStopped(); batch += 1) {
          const batchPublished = await withSystemDb(this.pool, async (client) => {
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
          totalPublished += batchPublished;
          if (batchPublished < 100) {
            break;
          }
        }
        return totalPublished;
      } catch (err) {
        this.logger.error(
          { err: err instanceof Error ? err.message : String(err) },
          'Outbox flush failed',
        );
        return 0;
      } finally {
        this.running = false;
        this.inflight = null;
        if (this.pendingWakeup && !this.isStopped()) {
          this.pendingWakeup = false;
          void this.flushOnce();
        }
      }
    })();
    this.inflight = run;
    return run;
  }
}
