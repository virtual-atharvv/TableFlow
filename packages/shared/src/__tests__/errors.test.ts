import { describe, expect, it } from 'vitest';
import { AppError, ErrorCode, NotImplementedError, toProblemDetails } from '../errors.js';

describe('errors', () => {
  it('constructs AppError and serializes RFC 7807 ProblemDetails', () => {
    const err = new AppError({
      code: ErrorCode.CONFLICT_VERSION_MISMATCH,
      httpStatus: 409,
      message: 'Bill version changed',
      details: { expected: 2, actual: 3 },
      retryable: true,
      cause: new Error('version mismatch'),
    });

    const problem = toProblemDetails(err, '/v1/guest/payments', 'corr-123');
    expect(problem).toEqual({
      type: 'https://tableflow.dev/errors/conflict_version_mismatch',
      title: 'CONFLICT_VERSION_MISMATCH',
      status: 409,
      code: 'CONFLICT_VERSION_MISMATCH',
      detail: 'Bill version changed',
      instance: '/v1/guest/payments',
      correlationId: 'corr-123',
      retryable: true,
      details: { expected: 2, actual: 3 },
    });
  });

  it('omits optional fields when absent and supports NotImplementedError', () => {
    const err = new NotImplementedError('EscPosPrinter', 'B1');
    expect(err.httpStatus).toBe(501);
    expect(err.code).toBe(ErrorCode.NOT_IMPLEMENTED);

    const bare = new AppError({
      code: ErrorCode.INTERNAL_ERROR,
      httpStatus: 500,
      message: 'Unexpected failure',
    });
    const problem = toProblemDetails(bare, '/v1/orders');
    expect(problem.correlationId).toBeUndefined();
    expect(problem.details).toBeUndefined();

    const noBacklog = new NotImplementedError('CustomFeature');
    expect(noBacklog.details).toEqual({ featureName: 'CustomFeature' });
  });
});
