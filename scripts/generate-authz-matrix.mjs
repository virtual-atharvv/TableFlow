#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createPgPool } from '../packages/db/dist/index.js';
import { ApiEnvSchema, hasPermission, parseEnv } from '../packages/shared/dist/index.js';
import { buildApp } from '../apps/api/dist/app.js';

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const openapiPath = path.join(rootDir, 'docs/api/openapi.json');
const outJsonPath = path.join(rootDir, 'docs/verification/authz-matrix.json');
const outMdPath = path.join(rootDir, 'docs/verification/authz-matrix.md');

function fastifyUrlToOpenApi(url) {
  return url.replace(/:([A-Za-z0-9_]+)/g, '{$1}');
}

const STAFF_ROLES = ['owner', 'manager', 'waiter', 'kitchen', 'cashier'];
const ACTORS = [
  'anonymous',
  'guest_own',
  'guest_other',
  'staff_owner',
  'staff_manager',
  'staff_waiter',
  'staff_kitchen',
  'staff_cashier',
  'wrong_tenant_staff',
  'revoked_device',
];

function classifyRoute(method, openApiPath, authPolicy) {
  const kind = authPolicy.kind;
  const requiredPerms = authPolicy.permissions ?? [];
  const hasParamId = openApiPath.includes('{');
  const isTenantScopedSingleResource =
    hasParamId || openApiPath === '/v1/sync';

  const expectations = {};

  if (kind === 'public' || kind === 'internal') {
    for (const actor of ACTORS) {
      expectations[actor] = {
        decision: 'public_endpoint',
        expectedStatusDescription: 'non-auth public/internal gate (200/400/401/403/404 depending on payload/signature)',
        forbidUnauthorizedBypass: false,
      };
    }
    return expectations;
  }

  expectations.anonymous = {
    decision: 'deny_401',
    expectedStatus: 401,
    expectedStatusDescription: '401 Unauthorized',
  };

  if (kind === 'guest') {
    expectations.guest_own = {
      decision: 'allow_guest_own',
      expectedStatusDescription: '200/201/400/404/409 (authorized for own session)',
    };
    const isGuestVenueCatalogAction = openApiPath === '/v1/guest/rewards/{id}/redeem';
    expectations.guest_other =
      hasParamId && !isGuestVenueCatalogAction
        ? {
            decision: 'deny_cross_session_guest',
            expectedStatuses: [403, 404],
            expectedStatusDescription: '403/404 (denied access to guest_own resource)',
          }
        : {
            decision: 'own_session_scoped_only',
            expectedStatusDescription:
              '200/201/400/404/409 strictly scoped to guest_other (0 guest_own leakage)',
          };
    for (const role of STAFF_ROLES) {
      expectations[`staff_${role}`] = {
        decision: 'deny_401',
        expectedStatus: 401,
        expectedStatusDescription: '401 Guest session required',
      };
    }
    expectations.wrong_tenant_staff = {
      decision: 'deny_401',
      expectedStatus: 401,
      expectedStatusDescription: '401 Guest session required',
    };
    expectations.revoked_device = {
      decision: 'deny_401',
      expectedStatus: 401,
      expectedStatusDescription: '401 Guest session required',
    };
    return expectations;
  }

  if (kind === 'staff_or_device_or_guest') {
    expectations.guest_own = {
      decision: 'allow_guest_own',
      expectedStatusDescription: '200 on own room (authorized guest)',
    };
    expectations.guest_other = {
      decision: 'deny_cross_session_guest',
      expectedStatuses: [403, 404],
      expectedStatusDescription: '403 Forbidden (cannot sync guest_own room)',
    };
  } else {
    expectations.guest_own = {
      decision: 'deny_401',
      expectedStatus: 401,
      expectedStatusDescription: '401 Staff/Device auth required',
    };
    expectations.guest_other = {
      decision: 'deny_401',
      expectedStatus: 401,
      expectedStatusDescription: '401 Staff/Device auth required',
    };
  }

  for (const role of STAFF_ROLES) {
    if (kind === 'device') {
      expectations[`staff_${role}`] = {
        decision: 'deny_401',
        expectedStatus: 401,
        expectedStatusDescription: '401 Device token required',
      };
      continue;
    }
    const permitted = requiredPerms.every((p) => hasPermission(role, p));
    expectations[`staff_${role}`] = permitted
      ? {
          decision: 'allow_staff_role',
          expectedStatusDescription: '200/201/204/400/404/409 (role has required permissions)',
        }
      : {
          decision: 'deny_403',
          expectedStatus: 403,
          expectedStatusDescription: `403 Forbidden (role "${role}" lacks [${requiredPerms.join(', ')}])`,
        };
  }

  if (kind === 'device') {
    expectations.wrong_tenant_staff = {
      decision: 'deny_401',
      expectedStatus: 401,
      expectedStatusDescription: '401 Device token required',
    };
  } else {
    expectations.wrong_tenant_staff = isTenantScopedSingleResource
      ? {
          decision: 'deny_cross_tenant_resource',
          expectedStatuses: openApiPath === '/v1/sessions/{id}/merge' ? [403, 404, 409] : [403, 404],
          expectedStatusDescription:
            openApiPath === '/v1/sessions/{id}/merge'
              ? '403/404/409 (RLS hides Tenant A session)'
              : '403/404 (RLS hides or RBAC blocks Tenant A resource)',
        }
      : {
          decision: 'tenant_isolated_own_only',
          expectedStatusDescription: '200/201/400/404 isolated strictly to Tenant B (0 Tenant A records)',
        };
  }

  expectations.revoked_device = {
    decision: 'deny_401',
    expectedStatus: 401,
    expectedStatusDescription:
      kind === 'staff' ? '401 Bearer required' : '401 Device has been revoked',
  };

  return expectations;
}

async function run() {
  const openapi = JSON.parse(fs.readFileSync(openapiPath, 'utf8'));
  const pool = createPgPool(
    process.env.DATABASE_URL ?? 'postgresql://tableflow_app:tableflow_app@127.0.0.1:55432/tableflow',
  );
  const env = parseEnv(ApiEnvSchema, {
    NODE_ENV: 'test',
    DATABASE_URL:
      process.env.DATABASE_URL ?? 'postgresql://tableflow_app:tableflow_app@127.0.0.1:55432/tableflow',
    REDIS_URL: process.env.REDIS_URL ?? 'redis://127.0.0.1:6379',
    ALLOW_DEGRADED_REDIS: 'true',
    LOG_LEVEL: 'silent',
    JWT_ACCESS_SECRET: 'authz-gen-access-secret-minimum-32-chars-01',
    JWT_REFRESH_SECRET: 'authz-gen-refresh-secret-minimum-32-chars-02',
    GUEST_SESSION_SECRET: 'authz-gen-guest-secret-minimum-32-chars-03',
    QR_KEY_ENCRYPTION_KEY: 'MDEyMzQ1Njc4OWFiY2RlZjAxMjM0NTY3ODlhYmNkZWY=',
    DATA_ENCRYPTION_KEY: 'MDEyMzQ1Njc4OWFiY2RlZjAxMjM0NTY3ODlhYmNkZWY=',
  });

  const built = await buildApp({ env, pool, skipRealtime: true });
  await built.fastify.ready();
  try {
    const authLookup = new Map();
    for (const rec of built.routeAuthRegistry) {
      if (rec.method === 'HEAD') continue;
      for (const m of rec.method.split(',')) {
        const normMethod = m.trim().toUpperCase();
        if (normMethod === 'HEAD') continue;
        authLookup.set(`${normMethod} ${fastifyUrlToOpenApi(rec.url)}`, rec.auth);
      }
    }

    const routes = [];
    for (const [openApiPath, ops] of Object.entries(openapi.paths)) {
      for (const [methodRaw, op] of Object.entries(ops)) {
        const method = methodRaw.toUpperCase();
        const key = `${method} ${openApiPath}`;
        const policy = authLookup.get(key);
        if (!policy) {
          throw new Error(`OpenAPI route missing from Fastify routeAuthRegistry: ${key}`);
        }
        routes.push({
          method,
          path: openApiPath,
          summary: op.summary ?? '',
          tags: op.tags ?? [],
          authKind: policy.kind,
          requiredPermissions: policy.permissions ?? [],
          expectations: classifyRoute(method, openApiPath, policy),
        });
      }
    }

    const matrixSize = routes.length * ACTORS.length;
    const output = {
      generatedFrom: 'docs/api/openapi.json',
      routeCount: routes.length,
      actorColumns: ACTORS,
      actorCount: ACTORS.length,
      matrixSize,
      routes,
    };

    fs.writeFileSync(outJsonPath, `${JSON.stringify(output, null, 2)}\n`, 'utf8');

    const shortCode = (exp) => {
      if (exp.expectedStatus !== undefined) return String(exp.expectedStatus);
      if (exp.expectedStatuses !== undefined) return exp.expectedStatuses.join('/');
      if (exp.decision === 'public_endpoint') return 'PUB';
      if (exp.decision === 'own_session_scoped_only') return '200(own)';
      if (exp.decision === 'tenant_isolated_own_only') return '200(B)';
      return 'ALLOW';
    };

    const md = [
      '# API Authorization Matrix (`docs/api/openapi.json`)',
      '',
      `- **Route count**: \`${routes.length}\``,
      `- **Actor profiles**: \`${ACTORS.length}\` (${ACTORS.join(', ')})`,
      `- **Total matrix cells**: \`${matrixSize}\` (\`${routes.length} x ${ACTORS.length}\`)`,
      `- **Machine-checked artifact**: [authz-matrix.json](./authz-matrix.json)`,
      `- **Enforced in test**: [authz-matrix.integration.test.ts](../../apps/api/src/__tests__/authz-matrix.integration.test.ts)`,
      '',
      '| Method | Path | Policy | Perms | anon | g_own | g_oth | owner | mgr | waiter | kitchen | cashier | wrong_t | rev_dev |',
      '|---|---|---|---|---|---|---|---|---|---|---|---|---|---|',
      ...routes.map((r) => {
        const e = r.expectations;
        return `| ${r.method} | \`${r.path}\` | ${r.authKind} | ${r.requiredPermissions.join(', ') || '-'} | ${shortCode(e.anonymous)} | ${shortCode(e.guest_own)} | ${shortCode(e.guest_other)} | ${shortCode(e.staff_owner)} | ${shortCode(e.staff_manager)} | ${shortCode(e.staff_waiter)} | ${shortCode(e.staff_kitchen)} | ${shortCode(e.staff_cashier)} | ${shortCode(e.wrong_tenant_staff)} | ${shortCode(e.revoked_device)} |`;
      }),
      '',
    ];
    fs.writeFileSync(outMdPath, md.join('\n'), 'utf8');

    console.log(`AUTHZ_MATRIX_GENERATED routes=${routes.length} actors=${ACTORS.length} matrixSize=${matrixSize}`);
  } finally {
    await built.close();
    await pool.end();
  }
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
