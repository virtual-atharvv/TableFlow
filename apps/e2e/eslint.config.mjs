import { createEslintConfig } from '@tableflow/config/eslint';

export default createEslintConfig({
  tsconfigRootDir: import.meta.dirname,
  react: false,
});
