import { createVitestConfig } from '@tableflow/config/vitest';

export default createVitestConfig({
  thresholds: {
    lines: 75,
    branches: 90,
    functions: 75,
    statements: 75,
  },
});
