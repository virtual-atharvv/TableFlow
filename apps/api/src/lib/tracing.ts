import { AsyncLocalStorage } from 'node:async_hooks';
import { randomBytes } from 'node:crypto';

export interface TraceContext {
  readonly traceId: string;
  readonly spanId: string;
  readonly parentSpanId?: string | undefined;
  readonly startTimeUnixNano: string;
}

const traceStorage = new AsyncLocalStorage<TraceContext>();

const TRACEPARENT_RE = /^00-([0-9a-f]{32})-([0-9a-f]{16})-[0-9a-f]{2}$/i;

export function parseOrCreateTraceContext(traceparentHeader: string | string[] | undefined): TraceContext {
  const raw = Array.isArray(traceparentHeader) ? traceparentHeader[0] : traceparentHeader;
  const match = typeof raw === 'string' ? TRACEPARENT_RE.exec(raw.trim()) : null;
  const traceId = match?.[1]?.toLowerCase() ?? randomBytes(16).toString('hex');
  const parentSpanId = match?.[2]?.toLowerCase();
  const spanId = randomBytes(8).toString('hex');
  return {
    traceId,
    spanId,
    ...(parentSpanId !== undefined ? { parentSpanId } : {}),
    startTimeUnixNano: `${BigInt(Date.now()) * 1_000_000n}`,
  };
}

export function enterTraceContext(ctx: TraceContext): void {
  traceStorage.enterWith(ctx);
}

export function getActiveTraceContext(): TraceContext | undefined {
  return traceStorage.getStore();
}

export function formatTraceparent(ctx: TraceContext): string {
  return `00-${ctx.traceId}-${ctx.spanId}-01`;
}

export function exportOtlpSpanIfConfigured(
  endpoint: string | undefined,
  serviceName: string,
  spanName: string,
  ctx: TraceContext | undefined,
  attributes: Readonly<Record<string, string | number>>,
  statusCode: number,
): void {
  if (endpoint === undefined || endpoint.trim().length === 0 || ctx === undefined) {
    return;
  }
  const endTimeUnixNano = `${BigInt(Date.now()) * 1_000_000n}`;
  const baseUrl = endpoint.replace(/\/$/, '');
  const targetUrl = baseUrl.endsWith('/v1/traces') ? baseUrl : `${baseUrl}/v1/traces`;
  const body = JSON.stringify({
    resourceSpans: [
      {
        resource: {
          attributes: [{ key: 'service.name', value: { stringValue: serviceName } }],
        },
        scopeSpans: [
          {
            scope: { name: serviceName },
            spans: [
              {
                traceId: ctx.traceId,
                spanId: ctx.spanId,
                ...(ctx.parentSpanId !== undefined ? { parentSpanId: ctx.parentSpanId } : {}),
                name: spanName,
                kind: 2,
                startTimeUnixNano: ctx.startTimeUnixNano,
                endTimeUnixNano,
                attributes: Object.entries(attributes).map(([key, value]) => ({
                  key,
                  value: typeof value === 'number' ? { intValue: String(value) } : { stringValue: value },
                })),
                status: { code: statusCode >= 500 ? 2 : 1 },
              },
            ],
          },
        ],
      },
    ],
  });
  void fetch(targetUrl, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body,
    signal: AbortSignal.timeout(1500),
  }).catch(() => undefined);
}
