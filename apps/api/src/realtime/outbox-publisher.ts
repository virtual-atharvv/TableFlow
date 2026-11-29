import pg from 'pg';
import type { Logger } from 'pino';
import type { Server as SocketIOServer } from 'socket.io';
import { EventEnvelopeSchema } from '@tableflow/shared';
import { withSystemDb } from '@tableflow/db';
import type { MetricsRegistry } from '../lib/metrics.js';

const OUTBOX_NOTIFY_CHANNEL = 'tableflow_outbox';
const POOLED_URL_PATTERN = /(pgbouncer|pooler|:6543(?:\b|\/|$))/i;

export function isPooledDatabaseUrl(connectionString: string): boolean {
  return POOLED_URL_PATTERN.test(connectionString);
}

export interface OutboxListenerOptions {
  readonly databaseUrl?: string | undefined;
  readonly directDatabaseUrl?: string | undefined;
}

type ListenerHandle = {
  readonly query: pg.PoolClient['query'];
  attach(
    onNotification: (msg: pg.Notification) => void,
    onError: (err: Error) => void,
    onEnd: () => void,
  ): () => void;
  dispose(destroyOnError?: boolean): Promise<void>;
};

export class OutboxPublisher {
  private timer: NodeJS.Timeout | null = null;
  private reconnectTimer: NodeJS.Timeout | null = null;
  private listenerClient: ListenerHandle | null = null;
  private connectingListener: Promise<void> | null = null;
  private running = false;
  private stopped = false;
  private pendingWakeup = false;
  private listening = false;
  private listenerPid: number | null = null;
  private reconnectAttempt = 0;
  private reconnectCount = 0;

  constructor(
    private readonly pool: pg.Pool,
    private readonly io: SocketIOServer,
    private readonly metrics: MetricsRegistry,
    private readonly logger: Logger,
    private readonly pollIntervalMs = 1000,
    private readonly listenerOptions?: OutboxListenerOptions,
  ) {}

  getListenerStatus(): {
    readonly listening: boolean;
    readonly pollIntervalMs: number;
    readonly listenerPid: number | null;
    readonly reconnectCount: number;
  } {
    return {
      listening: this.listening,
      pollIntervalMs: this.pollIntervalMs,
      listenerPid: this.listenerPid,
      reconnectCount: this.reconnectCount,
    };
  }

  private async openListenerHandle(): Promise<ListenerHandle> {
    const directUrl = this.listenerOptions?.directDatabaseUrl;
    if (directUrl !== undefined && directUrl.length > 0) {
      const directClient = new pg.Client({ connectionString: directUrl });
      await directClient.connect();
      return {
        query: directClient.query.bind(directClient),
        attach(onNotification, onError, onEnd) {
          directClient.on('notification', onNotification);
          directClient.on('error', onError);
          directClient.on('end', onEnd);
          return () => {
            directClient.removeListener('notification', onNotification);
            directClient.removeListener('error', onError);
            directClient.removeListener('end', onEnd);
          };
        },
        async dispose() {
          await directClient.end().catch(() => undefined);
        },
      };
    }

    const poolClient = await this.pool.connect();
    let released = false;
    return {
      query: poolClient.query.bind(poolClient),
      attach(onNotification, onError, onEnd) {
        poolClient.on('notification', onNotification);
        poolClient.on('error', onError);
        poolClient.on('end', onEnd);
        return () => {
          poolClient.removeListener('notification', onNotification);
          poolClient.removeListener('error', onError);
          poolClient.removeListener('end', onEnd);
        };
      },
      async dispose(destroyOnError = false) {
        if (released) return;
        released = true;
        poolClient.release(destroyOnError);
      },
    };
  }

  private detachListeners: (() => void) | null = null;

  private async connectListener(): Promise<void> {
    if (this.isStopped() || this.listenerClient !== null) {
      return;
    }
    let handle: ListenerHandle | undefined;
    try {
      const connectedHandle = await this.openListenerHandle();
      handle = connectedHandle;
      if (this.isStopped()) {
        await connectedHandle.dispose();
        return;
      }

      let detach = (): void => {};
      const onNotification = (msg: pg.Notification) => {
        if (msg.channel !== OUTBOX_NOTIFY_CHANNEL || this.isStopped()) {
          return;
        }
        if (this.running) {
          this.pendingWakeup = true;
          return;
        }
        void this.flushOnce();
      };

      const handleDisconnect = (reason: string) => {
        this.listening = false;
        this.listenerPid = null;
        if (this.listenerClient === connectedHandle) {
          this.listenerClient = null;
          this.detachListeners = null;
          detach();
          void connectedHandle.dispose(true);
        }
        if (!this.isStopped()) {
          this.reconnectCount += 1;
          this.logger.warn({ reason }, 'Outbox LISTEN connection dropped; scheduling jittered reconnect');
          this.scheduleReconnect();
        }
      };

      const onError = (err: Error) => {
        handleDisconnect(err.message);
      };
      const onEnd = () => {
        handleDisconnect('connection ended');
      };

      detach = connectedHandle.attach(onNotification, onError, onEnd);
      await connectedHandle.query(`LISTEN ${OUTBOX_NOTIFY_CHANNEL}`);
      const pidRes = await connectedHandle.query<{ pid: number }>(`SELECT pg_backend_pid() AS pid`);
      if (this.isStopped()) {
        detach();
        await connectedHandle.query(`UNLISTEN ${OUTBOX_NOTIFY_CHANNEL}`).catch(() => undefined);
        await connectedHandle.dispose();
        return;
      }

      this.listenerClient = connectedHandle;
      this.detachListeners = detach;
      this.listenerPid = pidRes.rows[0]?.pid ?? null;
      this.listening = true;
      this.reconnectAttempt = 0;
      void this.flushOnce();
    } catch (err) {
      this.listening = false;
      this.listenerPid = null;
      if (handle !== undefined) {
        await handle.dispose(true);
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
    const baseMs = Math.min(200 * 2 ** this.reconnectAttempt, 4000);
    const jitterMs = Math.floor(Math.random() * 150);
    const delayMs = baseMs + jitterMs;
    this.reconnectAttempt += 1;
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      if (!this.isStopped()) {
        this.connectingListener = this.connectListener().finally(() => {
          this.connectingListener = null;
        });
      }
    }, delayMs);
  }

  start(): void {
    if (this.timer !== null) {
      return;
    }
    this.stopped = false;
    this.reconnectAttempt = 0;
    const dbUrl = this.listenerOptions?.databaseUrl;
    const directUrl = this.listenerOptions?.directDatabaseUrl;
    if (dbUrl !== undefined && isPooledDatabaseUrl(dbUrl)) {
      this.logger.warn(
        {
          hasDirectFallback: directUrl !== undefined && directUrl.length > 0 && !isPooledDatabaseUrl(directUrl),
        },
        'OUTBOX_LISTEN_POOLED_URL: DATABASE_URL looks pooled (pgbouncer / pooler host / port 6543); PostgreSQL LISTEN/NOTIFY requires a direct non-pooled session connection',
      );
    } else if (directUrl !== undefined && isPooledDatabaseUrl(directUrl)) {
      this.logger.warn(
        'OUTBOX_LISTEN_POOLED_URL: DIRECT_DATABASE_URL itself looks pooled (pgbouncer / pooler host / port 6543); PostgreSQL LISTEN/NOTIFY requires a direct non-pooled connection',
      );
    }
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
    this.listenerPid = null;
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
      const detach = this.detachListeners;
      this.listenerClient = null;
      this.detachListeners = null;
      detach?.();
      await c.query(`UNLISTEN ${OUTBOX_NOTIFY_CHANNEL}`).catch(() => undefined);
      await c.dispose();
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
               LIMIT 500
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
          if (batchPublished < 500) {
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
