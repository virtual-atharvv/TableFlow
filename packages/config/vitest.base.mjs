import { defineConfig } from 'vitest/config';

/**
 * @param {{ thresholds?: { lines?: number; branches?: number; functions?: number; statements?: number }; environment?: 'node' | 'jsdom' }} [opts]
 */
export function createVitestConfig({ thresholds, environment = 'node' } = {}) {
  return defineConfig({
    test: {
      environment,
      globals: false,
      passWithNoTests: false,
      coverage: {
        provider: 'v8',
        reporter: ['text', 'json-summary'],
        ...(thresholds ? { thresholds } : {}),
      },
    },
  });
}
