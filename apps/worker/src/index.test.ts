import { describe, expect, it } from 'vitest';
import { WORKER_QUEUES } from './index.js';

describe('worker queues', () => {
  it('registers all required domain job queues', () => {
    expect(WORKER_QUEUES).toEqual(['email', 'reconcile', 'expiry', 'reports', 'rewards']);
  });
});
