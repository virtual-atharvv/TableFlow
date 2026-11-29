import { createVitestConfig } from '@tableflow/config/vitest';

export default createVitestConfig({
  environment: 'jsdom',
  thresholds: {
    lines: 70,
    branches: 70,
    functions: 70,
    statements: 70,
  },
});
