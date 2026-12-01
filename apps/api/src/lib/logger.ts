import { pino, stdTimeFunctions, type Logger } from 'pino';
import { getActiveTraceContext } from './tracing.js';

export function createLogger(level: string): Logger {
  return pino({
    level,
    base: { service: 'tableflow-api' },
    mixin() {
      const ctx = getActiveTraceContext();
      return ctx !== undefined ? { traceId: ctx.traceId, spanId: ctx.spanId } : {};
    },
    redact: {
      paths: [
        'req.headers.authorization',
        'req.headers.cookie',
        'req.headers["x-device-token"]',
        '*.password',
        '*.passwordHash',
        '*.pin',
        '*.pinHash',
        '*.token',
        '*.refreshToken',
        '*.secret',
        '*.totpCode',
        '*.totpSecret',
        '*.email',
        '*.phone',
      ],
      censor: '[REDACTED]',
    },
    timestamp: stdTimeFunctions.isoTime,
  });
}
