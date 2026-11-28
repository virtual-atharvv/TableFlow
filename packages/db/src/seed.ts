import { hash } from '@node-rs/argon2';
import { uuidv7 } from '@tableflow/shared';
import 'dotenv/config';
import { createPrismaClient } from './client.js';
import { withSystemPrisma } from './context.js';

const EU14_ALLERGENS: ReadonlyArray<{ code: string; icon: string }> = [
  { code: 'gluten', icon: 'wheat' },
  { code: 'crustaceans', icon: 'shrimp' },
  { code: 'eggs', icon: 'egg' },
  { code: 'fish', icon: 'fish' },
  { code: 'peanuts', icon: 'nut' },
  { code: 'soy', icon: 'bean' },
  { code: 'milk', icon: 'milk' },
  { code: 'nuts', icon: 'tree-nut' },
  { code: 'celery', icon: 'celery' },
  { code: 'mustard', icon: 'mustard' },
  { code: 'sesame', icon: 'sesame' },
  { code: 'sulphites', icon: 'wine' },
  { code: 'lupin', icon: 'flower' },
  { code: 'molluscs', icon: 'shell' },
];

async function main(): Promise<void> {
  if (process.env.NODE_ENV === 'production') {
    throw new Error('Refusing to run dev seed in production environment');
  }

  const prisma = createPrismaClient(process.env.DIRECT_DATABASE_URL ?? process.env.DATABASE_URL);
  const passwordHash = await hash('TableFlowDevPass123!', {
    algorithm: 2, // Argon2id
    memoryCost: 65536,
    timeCost: 3,
    parallelism: 1,
  });
  const pin1Hash = await hash('1111', {
    algorithm: 2,
    memoryCost: 65536,
    timeCost: 3,
    parallelism: 1,
  });

  await withSystemPrisma(prisma, async (tx) => {
    for (const allergen of EU14_ALLERGENS) {
      await tx.allergen.upsert({
        where: { code: allergen.code },
        update: { icon: allergen.icon },
        create: allergen,
      });
    }

    const existingVenue = await tx.venue.findUnique({ where: { slug: 'spiceco' } });
    if (existingVenue !== null) {
      console.log('Demo tenant & venue (spiceco) already seeded.');
      return;
    }

    const tenantId = uuidv7();
    const venueId = uuidv7();
    const ownerId = uuidv7();
    const waiterId = uuidv7();

    await tx.tenant.create({
      data: {
        id: tenantId,
        name: 'Spice & Co. Hospitality',
        plan: 'pro',
        status: 'active',
      },
    });

    await tx.venue.create({
      data: {
        id: venueId,
        tenantId,
        slug: 'spiceco',
        name: 'Spice & Co. — Hazratganj',
        timezone: 'Asia/Kolkata',
        defaultLocale: 'en',
        supportedLocales: ['en', 'hi'],
        currency: 'INR',
        country: 'IN',
        brandTheme: { primary: '#b45309', accent: '#0f766e', radius: '10px' },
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
        serviceChargeBps: 0,
        tipPresetsBps: [500, 1000, 1500],
        taxMode: 'exclusive',
      },
    });

    await tx.user.create({
      data: {
        id: ownerId,
        email: 'owner@spiceco.local',
        passwordHash,
        name: 'Aarav Sharma',
        locale: 'en',
      },
    });

    await tx.user.create({
      data: {
        id: waiterId,
        email: 'waiter1@spiceco.local',
        passwordHash,
        name: 'Riya Verma',
        locale: 'en',
      },
    });

    await tx.membership.createMany({
      data: [
        { id: uuidv7(), userId: ownerId, tenantId, venueId: null, role: 'owner' },
        { id: uuidv7(), userId: waiterId, tenantId, venueId, role: 'waiter', pinHash: pin1Hash },
      ],
    });

    console.log('Seeded baseline Spice & Co. tenant/venue/staff (dev only):');
    console.log('  owner@spiceco.local / TableFlowDevPass123!');
    console.log('  waiter1@spiceco.local / TableFlowDevPass123! (PIN: 1111)');
  });

  await prisma.$disconnect();
}

main().catch((err: unknown) => {
  console.error(err);
  process.exit(1);
});
