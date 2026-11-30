import type pg from 'pg';
import { withTenantDb } from '@tableflow/db';

export interface PushDispatchMessage {
  readonly endpoint: string;
  readonly p256dh: string;
  readonly authSecret: string;
  readonly title: string;
  readonly body: string;
  readonly url: string;
}

export interface PushTransport {
  readonly kind: string;
  send(message: PushDispatchMessage): Promise<void>;
}

export class NoopPushTransport implements PushTransport {
  readonly kind = 'noop';

  async send(_message: PushDispatchMessage): Promise<void> {
    // Web Push disabled or no transport configured
  }
}

export class InMemoryPushTransport implements PushTransport {
  readonly kind = 'memory';
  readonly sent: PushDispatchMessage[] = [];

  async send(message: PushDispatchMessage): Promise<void> {
    this.sent.push(message);
  }
}

export class VapidFetchPushTransport implements PushTransport {
  readonly kind = 'vapid-fetch';

  constructor(private readonly vapidPublicKey: string) {}

  async send(message: PushDispatchMessage): Promise<void> {
    const res = await fetch(message.endpoint, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'ttl': '60',
        'x-tableflow-vapid-key': this.vapidPublicKey,
      },
      body: JSON.stringify({
        title: message.title,
        body: message.body,
        url: message.url,
      }),
    });
    if (!res.ok) {
      throw new Error(`Web Push endpoint returned HTTP ${res.status}`);
    }
  }
}

export async function dispatchVenuePush(
  pool: pg.Pool,
  transport: PushTransport,
  params: {
    readonly tenantId: string;
    readonly venueId: string;
    readonly actorKind: 'staff' | 'guest';
    readonly title: string;
    readonly body: string;
    readonly url: string;
  },
): Promise<{ readonly attempted: number; readonly delivered: number }> {
  const subs = await withTenantDb(pool, params.tenantId, async (client) => {
    const res = await client.query<{
      id: string;
      endpoint: string;
      p256dh: string;
      auth_secret: string;
    }>(
      `SELECT id, endpoint, p256dh, auth_secret
       FROM push_subscriptions
       WHERE venue_id = $1 AND actor_kind = $2`,
      [params.venueId, params.actorKind],
    );
    return res.rows;
  });

  if (subs.length === 0) {
    return { attempted: 0, delivered: 0 };
  }

  const results = await Promise.allSettled(
    subs.map((s) =>
      transport.send({
        endpoint: s.endpoint,
        p256dh: s.p256dh,
        authSecret: s.auth_secret,
        title: params.title,
        body: params.body,
        url: params.url,
      }),
    ),
  );

  const deliveredIds = subs
    .filter((_s, idx) => results[idx]?.status === 'fulfilled')
    .map((s) => s.id);

  if (deliveredIds.length > 0) {
    await withTenantDb(pool, params.tenantId, async (client) => {
      await client.query(
        `UPDATE push_subscriptions SET last_notified_at = NOW() WHERE id = ANY($1::uuid[])`,
        [deliveredIds],
      );
    }).catch(() => undefined);
  }

  return { attempted: subs.length, delivered: deliveredIds.length };
}
