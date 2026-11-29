import { Redis } from 'ioredis';
import type { Logger } from 'pino';

export type RedisHealth = 'up' | 'degraded' | 'down';

export class RedisManager {
  private client: Redis | null = null;
  private status: RedisHealth = 'down';
  private hasConnected = false;

  constructor(
    private readonly redisUrl: string,
    private readonly allowDegraded: boolean,
    private readonly logger: Logger,
  ) {}

  async connect(): Promise<RedisHealth> {
    const client = new Redis(this.redisUrl, {
      lazyConnect: true,
      maxRetriesPerRequest: 1,
      enableOfflineQueue: false,
      retryStrategy: () => null,
      connectTimeout: 1000,
    });

    client.on('error', (err) => {
      this.logger.warn({ err: err.message }, 'Redis client error');
    });

    try {
      await client.connect();
      await client.ping();
      this.client = client;
      this.status = 'up';
      this.hasConnected = true;
      return 'up';
    } catch (err) {
      await client.quit().catch(() => {
        client.disconnect();
      });
      this.client = null;
      if (this.allowDegraded) {
        this.logger.warn(
          { err: err instanceof Error ? err.message : String(err) },
          'Redis unavailable; running in degraded fallback mode',
        );
        this.status = 'degraded';
        return 'degraded';
      }
      this.status = 'down';
      return 'down';
    }
  }

  getClient(): Redis | null {
    return this.status === 'up' ? this.client : null;
  }

  async checkHealth(): Promise<RedisHealth> {
    if (this.client === null) {
      if (this.hasConnected) {
        return this.connect();
      }
      return this.allowDegraded ? 'degraded' : 'down';
    }
    try {
      await this.client.ping();
      this.status = 'up';
      return 'up';
    } catch {
      if (this.client.status === 'end' || this.client.status === 'close') {
        const stale = this.client;
        this.client = null;
        await stale.quit().catch(() => {
          stale.disconnect();
        });
        return this.connect();
      }
      this.status = this.allowDegraded ? 'degraded' : 'down';
      return this.status;
    }
  }

  async close(): Promise<void> {
    this.hasConnected = false;
    if (this.client !== null) {
      const c = this.client;
      this.client = null;
      await c.quit().catch(() => {
        c.disconnect();
      });
    }
  }
}
