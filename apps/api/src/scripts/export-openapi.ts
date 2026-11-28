import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { ApiEnvSchema, parseEnv } from '@tableflow/shared';
import { buildApp } from '../app.js';

async function main(): Promise<void> {
  const env = parseEnv(ApiEnvSchema, {
    NODE_ENV: 'development',
    DATABASE_URL: 'postgresql://tableflow_app:tableflow_app@localhost:5432/tableflow',
    ALLOW_DEGRADED_REDIS: 'true',
    JWT_ACCESS_SECRET: 'openapi-export-placeholder-access-secret-01',
    JWT_REFRESH_SECRET: 'openapi-export-placeholder-refresh-secret-02',
    GUEST_SESSION_SECRET: 'openapi-export-placeholder-guest-secret-03',
    QR_KEY_ENCRYPTION_KEY: 'MDEyMzQ1Njc4OWFiY2RlZjAxMjM0NTY3ODlhYmNkZWY=',
    DATA_ENCRYPTION_KEY: 'MDEyMzQ1Njc4OWFiY2RlZjAxMjM0NTY3ODlhYmNkZWY=',
  });

  const built = await buildApp({ env, skipRealtime: true });
  await built.fastify.ready();
  const openapi = built.fastify.swagger();
  const outPath = path.resolve(import.meta.dirname, '../../../../docs/api/openapi.json');
  await mkdir(path.dirname(outPath), { recursive: true });
  await writeFile(outPath, `${JSON.stringify(openapi, null, 2)}\n`, 'utf8');
  await built.close();
  console.log(`Exported OpenAPI spec to ${outPath}`);
}

main().catch((err: unknown) => {
  console.error(err);
  process.exit(1);
});
