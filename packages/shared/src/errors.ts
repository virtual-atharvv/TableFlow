import { z } from 'zod';

export const ErrorCode = {
  VALIDATION_ERROR: 'VALIDATION_ERROR',
  AUTH_UNAUTHORIZED: 'AUTH_UNAUTHORIZED',
  AUTH_INVALID_CREDENTIALS: 'AUTH_INVALID_CREDENTIALS',
  AUTH_TOTP_REQUIRED: 'AUTH_TOTP_REQUIRED',
  AUTH_TOTP_INVALID: 'AUTH_TOTP_INVALID',
  AUTH_TOKEN_EXPIRED: 'AUTH_TOKEN_EXPIRED',
  AUTH_TOKEN_REUSE_DETECTED: 'AUTH_TOKEN_REUSE_DETECTED',
  AUTH_DEVICE_REVOKED: 'AUTH_DEVICE_REVOKED',
  AUTH_FORBIDDEN: 'AUTH_FORBIDDEN',
  TENANT_CONTEXT_MISSING: 'TENANT_CONTEXT_MISSING',
  RESOURCE_NOT_FOUND: 'RESOURCE_NOT_FOUND',
  CONFLICT_VERSION_MISMATCH: 'CONFLICT_VERSION_MISMATCH',
  CONFLICT_IDEMPOTENCY_MISMATCH: 'CONFLICT_IDEMPOTENCY_MISMATCH',
  CONFLICT_STATE_TRANSITION: 'CONFLICT_STATE_TRANSITION',
  CONFLICT_STOCK_UNAVAILABLE: 'CONFLICT_STOCK_UNAVAILABLE',
  RATE_LIMIT_EXCEEDED: 'RATE_LIMIT_EXCEEDED',
  SERVICE_UNAVAILABLE: 'SERVICE_UNAVAILABLE',
  NOT_IMPLEMENTED: 'NOT_IMPLEMENTED',
  INTERNAL_ERROR: 'INTERNAL_ERROR',
} as const;

export type ErrorCode = (typeof ErrorCode)[keyof typeof ErrorCode];

export const ErrorCodeSchema = z.enum([
  ErrorCode.VALIDATION_ERROR,
  ErrorCode.AUTH_UNAUTHORIZED,
  ErrorCode.AUTH_INVALID_CREDENTIALS,
  ErrorCode.AUTH_TOTP_REQUIRED,
  ErrorCode.AUTH_TOTP_INVALID,
  ErrorCode.AUTH_TOKEN_EXPIRED,
  ErrorCode.AUTH_TOKEN_REUSE_DETECTED,
  ErrorCode.AUTH_DEVICE_REVOKED,
  ErrorCode.AUTH_FORBIDDEN,
  ErrorCode.TENANT_CONTEXT_MISSING,
  ErrorCode.RESOURCE_NOT_FOUND,
  ErrorCode.CONFLICT_VERSION_MISMATCH,
  ErrorCode.CONFLICT_IDEMPOTENCY_MISMATCH,
  ErrorCode.CONFLICT_STATE_TRANSITION,
  ErrorCode.CONFLICT_STOCK_UNAVAILABLE,
  ErrorCode.RATE_LIMIT_EXCEEDED,
  ErrorCode.SERVICE_UNAVAILABLE,
  ErrorCode.NOT_IMPLEMENTED,
  ErrorCode.INTERNAL_ERROR,
]);

export interface AppErrorOptions {
  code: ErrorCode;
  httpStatus: number;
  message: string;
  details?: Record<string, unknown> | undefined;
  retryable?: boolean | undefined;
  cause?: unknown;
}

export class AppError extends Error {
  readonly code: ErrorCode;
  readonly httpStatus: number;
  readonly details: Record<string, unknown> | undefined;
  readonly retryable: boolean;

  constructor(options: AppErrorOptions) {
    super(options.message, options.cause !== undefined ? { cause: options.cause } : undefined);
    this.name = 'AppError';
    this.code = options.code;
    this.httpStatus = options.httpStatus;
    this.details = options.details;
    this.retryable = options.retryable ?? false;
  }
}

export class NotImplementedError extends AppError {
  constructor(featureName: string, backlogId?: string) {
    super({
      code: ErrorCode.NOT_IMPLEMENTED,
      httpStatus: 501,
      message: `Feature "${featureName}" is not implemented yet.`,
      details: backlogId ? { featureName, backlogId } : { featureName },
      retryable: false,
    });
    this.name = 'NotImplementedError';
  }
}

export const ProblemDetailsSchema = z.object({
  type: z.string(),
  title: z.string(),
  status: z.number().int(),
  code: ErrorCodeSchema,
  detail: z.string(),
  instance: z.string(),
  correlationId: z.string().optional(),
  retryable: z.boolean(),
  details: z.record(z.string(), z.unknown()).optional(),
});

export type ProblemDetails = z.infer<typeof ProblemDetailsSchema>;

export function toProblemDetails(
  error: AppError,
  instance: string,
  correlationId?: string,
): ProblemDetails {
  const result: ProblemDetails = {
    type: `https://tableflow.dev/errors/${error.code.toLowerCase()}`,
    title: error.code,
    status: error.httpStatus,
    code: error.code,
    detail: error.message,
    instance,
    retryable: error.retryable,
  };
  if (correlationId !== undefined) {
    result.correlationId = correlationId;
  }
  if (error.details !== undefined) {
    result.details = error.details;
  }
  return result;
}
