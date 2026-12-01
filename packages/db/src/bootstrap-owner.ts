import 'dotenv/config';
import { hash } from '@node-rs/argon2';
import type { PrismaClient } from '@prisma/client';
import { createPrismaClient } from './client.js';
import { withSystemPrisma } from './context.js';
import {
  checkBootstrapPasswordNotPwned,
  generateId,
  parseCliArgs,
  validateBootstrapInput,
} from './ops-helpers.js';

const ARGON2ID_OPTS = {
  algorithm: 2,
  memoryCost: 19_456,
  timeCost: 2,
  parallelism: 1,
} as const;

export async function provisionTenantAndOwner(
  prisma: PrismaClient,
  input: ReturnType<typeof validateBootstrapInput>,
): Promise<{
  readonly tenantId: string;
  readonly venueId: string;
  readonly userId: string;
  readonly createdVenue: boolean;
}> {
  const passwordHash = await hash(input.password, ARGON2ID_OPTS);

  return withSystemPrisma(prisma, async (tx) => {
    const existingVenue = await tx.venue.findUnique({
      where: { slug: input.venueSlug },
    });
    if (existingVenue !== null) {
      let user = await tx.user.findUnique({ where: { email: input.email } });
      if (user === null) {
        user = await tx.user.create({
          data: {
            id: generateId(),
            email: input.email,
            passwordHash,
            name: input.ownerName,
            locale: 'en',
          },
        });
      } else if (input.forceResetPassword) {
        user = await tx.user.update({
          where: { id: user.id },
          data: { passwordHash, name: input.ownerName },
        });
      }
      const existingMembership = await tx.membership.findFirst({
        where: { userId: user.id, tenantId: existingVenue.tenantId, role: 'owner' },
      });
      if (existingMembership === null) {
        await tx.membership.create({
          data: {
            id: generateId(),
            userId: user.id,
            tenantId: existingVenue.tenantId,
            venueId: null,
            role: 'owner',
          },
        });
      }
      return {
        tenantId: existingVenue.tenantId,
        venueId: existingVenue.id,
        userId: user.id,
        createdVenue: false,
      };
    }

    const tenantId = generateId();
    const venueId = generateId();

    await tx.tenant.create({
      data: {
        id: tenantId,
        name: input.tenantName,
        plan: 'pro',
        status: 'active',
      },
    });

    await tx.venue.create({
      data: {
        id: venueId,
        tenantId,
        slug: input.venueSlug,
        name: input.venueName,
        timezone: input.timezone,
        defaultLocale: 'en',
        supportedLocales: ['en'],
        currency: input.currency,
        country: input.country,
        address: 'Configure address in Console -> Admin',
        brandTheme: { primary: '#b45309', accent: '#0f766e', radius: '10px', font: 'Inter' },
      },
    });

    await tx.venueSetting.create({
      data: {
        venueId,
        tenantId,
        features: {
          games: true,
          rewards: true,
          wifi: true,
          autoAccept: false,
          waiterCall: true,
          splitBill: true,
          tipping: true,
          reviews: true,
        },
        orderMode: 'staff_confirm',
        sessionJoinMode: 'open',
        maxOpenOrdersPerSession: 10,
        orderCooldownS: 15,
        serviceChargeBps: 0,
        tipPresetsBps: [500, 1000, 1500],
        tipDefaultBps: 500,
        taxMode: 'exclusive',
        rounding: 'none',
        wifiGate: 'after_first_order',
        idleSessionMinutes: 180,
        kdsThresholds: { warnPct: 50, urgentPct: 100, chimeOverPct: 125 },
        paymentMethodsEnabled: ['card', 'cash'],
      },
    });

    let user = await tx.user.findUnique({ where: { email: input.email } });
    if (user === null) {
      user = await tx.user.create({
        data: {
          id: generateId(),
          email: input.email,
          passwordHash,
          name: input.ownerName,
          locale: 'en',
        },
      });
    } else if (input.forceResetPassword) {
      user = await tx.user.update({
        where: { id: user.id },
        data: { passwordHash, name: input.ownerName },
      });
    }

    await tx.membership.create({
      data: {
        id: generateId(),
        userId: user.id,
        tenantId,
        venueId: null,
        role: 'owner',
      },
    });

    await tx.floor.create({
      data: {
        id: generateId(),
        tenantId,
        venueId,
        name: 'Main Dining',
        sort: 0,
        layout: { width: 1000, height: 600 },
      },
    });

    await tx.station.create({
      data: {
        id: generateId(),
        tenantId,
        venueId,
        name: 'Main Kitchen',
        color: '#dc2626',
        sort: 0,
      },
    });

    return { tenantId, venueId, userId: user.id, createdVenue: true };
  });
}

async function main(): Promise<void> {
  const args = parseCliArgs(process.argv.slice(2));
  const input = validateBootstrapInput(args, process.env, {
    defaultTenantName: 'TableFlow Primary',
    defaultVenueName: 'Main Restaurant',
    defaultVenueSlug: 'main',
  });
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
    console.log(
      `Bootstrap complete (${result.createdVenue ? 'created new tenant+venue' : 'updated existing venue'}): tenantId=${result.tenantId} venueId=${result.venueId} ownerId=${result.userId} slug=${input.venueSlug}`,
    );
  } finally {
    await prisma.$disconnect();
  }
}

if (process.argv[1]?.endsWith('bootstrap-owner.ts') || process.argv[1]?.endsWith('bootstrap-owner.js')) {
  main().catch((err: unknown) => {
    console.error('Bootstrap failed:', err instanceof Error ? err.message : String(err));
    process.exit(1);
  });
}
