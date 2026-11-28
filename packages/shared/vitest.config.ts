import { createVitestConfig } from '@tableflow/config/vitest';

export default createVitestConfig({
  thresholds: {
    lines: 95,
    branches: 95,
    functions: 95,
    statements: 95,
  },
});
