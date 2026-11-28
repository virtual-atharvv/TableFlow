import type { UserConfigExport } from 'vitest/config';

export function createVitestConfig(options?: {
  thresholds?: {
    lines?: number;
    branches?: number;
    functions?: number;
    statements?: number;
  };
  environment?: 'node' | 'jsdom';
}): UserConfigExport;
