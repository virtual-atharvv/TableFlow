import { pino, stdTimeFunctions, type Logger } from 'pino';

export function createLogger(level: string): Logger {
  return pino({
    level,
    base: { service: 'tableflow-api' },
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
