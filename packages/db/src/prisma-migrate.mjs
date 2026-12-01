import { execFileSync } from 'node:child_process';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const pkgRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const nodeEnv = process.env['NODE_ENV'] ?? 'development';
const directUrl = process.env['DATABASE_URL_DIRECT'] ?? process.env['DIRECT_DATABASE_URL'];

if (nodeEnv === 'production' && (!directUrl || directUrl.trim().length === 0)) {
  console.error(
    'FATAL: DATABASE_URL_DIRECT (or DIRECT_DATABASE_URL) is required in NODE_ENV=production before running migrations.',
  );
  process.exit(1);
}

const resolvedDirect = directUrl ?? process.env['DATABASE_URL'];
if (!resolvedDirect || resolvedDirect.trim().length === 0) {
  console.error('FATAL: DATABASE_URL_DIRECT, DIRECT_DATABASE_URL, or DATABASE_URL must be set.');
  process.exit(1);
}

const mode = process.argv[2] === 'dev' ? 'dev' : 'deploy';
const env = {
  ...process.env,
  DIRECT_DATABASE_URL: resolvedDirect,
  DATABASE_URL: resolvedDirect,
};

execFileSync('pnpm', ['exec', 'prisma', 'migrate', mode], {
  cwd: pkgRoot,
  env,
  stdio: 'inherit',
});
