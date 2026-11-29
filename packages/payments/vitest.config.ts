import { createVitestConfig } from '@tableflow/config/vitest';

export default createVitestConfig({
  thresholds: {
    lines: 75,
    branches: 70,
    functions: 75,
    statements: 75,
  },
});
