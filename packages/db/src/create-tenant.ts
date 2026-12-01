import 'dotenv/config';
import { provisionTenantAndOwner } from './bootstrap-owner.js';
import { createPrismaClient } from './client.js';
import {
  checkBootstrapPasswordNotPwned,
  parseCliArgs,
  validateBootstrapInput,
} from './ops-helpers.js';

async function main(): Promise<void> {
  const args = parseCliArgs(process.argv.slice(2));
  const input = validateBootstrapInput(args, process.env);
  const checkPwned = process.env.PWNED_PASSWORD_CHECK === 'true' || args['check-pwned'] === true;
  await checkBootstrapPasswordNotPwned(input.password, checkPwned);

  const dbUrl =
    process.env.DATABASE_URL_DIRECT ?? process.env.DIRECT_DATABASE_URL ?? process.env.DATABASE_URL;
  if (dbUrl === undefined || dbUrl.length === 0) {
    throw new Error('DATABASE_URL_DIRECT, DIRECT_DATABASE_URL, or DATABASE_URL is required.');
  }

  const prisma = createPrismaClient(dbUrl);
  try {
    const result = await provisionTenantAndOwner(prisma, input);
    if (!result.createdVenue) {
      throw new Error(
        `Venue slug "${input.venueSlug}" already exists (venueId=${result.venueId}). Use a unique --venue-slug for create-tenant.`,
      );
    }
    console.log(
      `Tenant created cleanly: tenantId=${result.tenantId} venueId=${result.venueId} slug=${input.venueSlug} ownerId=${result.userId}`,
    );
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((err: unknown) => {
  console.error('Create tenant failed:', err instanceof Error ? err.message : String(err));
  process.exit(1);
});
