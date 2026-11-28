import { createCipheriv, createHash, randomBytes } from 'node:crypto';
import { hash } from '@node-rs/argon2';
import { uuidv7 } from '@tableflow/shared';
import 'dotenv/config';
import { createPrismaClient } from './client.js';
import { withSystemPrisma } from './context.js';
import { SPICECO_DISHES } from './demo-catalog-data.js';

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

function encryptSeedSecret(plaintext: string, base64Key: string): string {
  const raw = Buffer.from(base64Key, 'base64');
  const key = raw.length >= 32 ? raw.subarray(0, 32) : createHash('sha256').update(base64Key).digest();
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  const enc = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  return `${iv.toString('base64url')}.${cipher.getAuthTag().toString('base64url')}.${enc.toString('base64url')}`;
}

async function main(): Promise<void> {
  if (process.env.NODE_ENV === 'production') {
    throw new Error('Refusing to run dev seed in production environment');
  }

  const prisma = createPrismaClient(process.env.DIRECT_DATABASE_URL ?? process.env.DATABASE_URL);
  const argonOpts = {
    algorithm: 2,
    memoryCost: 65536,
    timeCost: 3,
    parallelism: 1,
  } as const;

  const passwordHash = await hash('TableFlowDevPass123!', argonOpts);
  const pin1Hash = await hash('1111', argonOpts);
  const pin2Hash = await hash('2222', argonOpts);
  const qrEncKey =
    process.env.QR_KEY_ENCRYPTION_KEY ?? 'MDEyMzQ1Njc4OWFiY2RlZjAxMjM0NTY3ODlhYmNkZWY=';
  const dataEncKey =
    process.env.DATA_ENCRYPTION_KEY ?? 'MDEyMzQ1Njc4OWFiY2RlZjAxMjM0NTY3ODlhYmNkZWY=';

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
      const existingCount = await tx.menuItem.count({
        where: { venueId: existingVenue.id, deletedAt: null },
      });
      if (existingCount >= 45) {
        console.log(`Demo venue (spiceco) already seeded with ${existingCount} items.`);
        return;
      }
      // Upgrade older P0 baseline seed cleanly in-place
      await tx.tenant.delete({ where: { id: existingVenue.tenantId } });
    }

    const tenantId = uuidv7();
    const venueId = uuidv7();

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
        address: '14 Mahatma Gandhi Marg, Hazratganj, Lucknow 226001',
        lat: 26.8467,
        lng: 80.9462,
        geofenceRadiusM: 250,
        brandTheme: { primary: '#b45309', accent: '#0f766e', radius: '10px', font: 'Inter' },
        taxIds: { gstin: '09AABCS1429B1Z5' },
        receiptFooter: 'Thank you for dining at Spice & Co. — Hazratganj!',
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
        paymentMethodsEnabled: ['card', 'upi', 'apple_pay', 'google_pay', 'cash', 'bank_transfer'],
      },
    });

    // Staff users & roles (§21)
    const ownerId = uuidv7();
    const managerId = uuidv7();
    const waiter1Id = uuidv7();
    const waiter2Id = uuidv7();
    const cashierId = uuidv7();

    const staffUsers = [
      { id: ownerId, email: 'owner@spiceco.local', name: 'Aarav Sharma', role: 'owner', pin: null },
      {
        id: managerId,
        email: 'manager@spiceco.local',
        name: 'Meera Kapoor',
        role: 'manager',
        pin: null,
      },
      {
        id: waiter1Id,
        email: 'waiter1@spiceco.local',
        name: 'Riya Verma',
        role: 'waiter',
        pin: pin1Hash,
      },
      {
        id: waiter2Id,
        email: 'waiter2@spiceco.local',
        name: 'Kabir Khan',
        role: 'waiter',
        pin: pin2Hash,
      },
      {
        id: cashierId,
        email: 'cashier@spiceco.local',
        name: 'Neha Gupta',
        role: 'cashier',
        pin: null,
      },
    ] as const;

    for (const u of staffUsers) {
      await tx.user.upsert({
        where: { email: u.email },
        update: { passwordHash, name: u.name },
        create: {
          id: u.id,
          email: u.email,
          passwordHash,
          name: u.name,
          locale: 'en',
        },
      });
      const existingUser = await tx.user.findUniqueOrThrow({ where: { email: u.email } });
      await tx.membership.create({
        data: {
          id: uuidv7(),
          userId: existingUser.id,
          tenantId,
          venueId: u.role === 'owner' ? null : venueId,
          role: u.role,
          pinHash: u.pin,
        },
      });
    }

    // Floors (2), Sections (3), Tables (18: T01..T18)
    const sectionSpecs = [
      { name: 'North Hall', color: '#0f766e' },
      { name: 'Window Bay', color: '#b45309' },
      { name: 'Rooftop', color: '#4338ca' },
    ] as const;
    const sections = new Map<string, string>();
    for (const s of sectionSpecs) {
      const id = uuidv7();
      sections.set(s.name, id);
      await tx.section.create({ data: { id, tenantId, venueId, name: s.name, color: s.color } });
    }

    const floorMainId = uuidv7();
    const floorRoofId = uuidv7();
    await tx.floor.createMany({
      data: [
        {
          id: floorMainId,
          tenantId,
          venueId,
          name: 'Main Dining',
          sort: 0,
          layout: { width: 1000, height: 600 },
        },
        {
          id: floorRoofId,
          tenantId,
          venueId,
          name: 'Rooftop Terrace',
          sort: 1,
          layout: { width: 1000, height: 600 },
        },
      ],
    });

    for (let i = 1; i <= 18; i += 1) {
      const tableId = uuidv7();
      const code = `T${String(i).padStart(2, '0')}`;
      const isRoof = i > 12;
      const idxOnFloor = isRoof ? i - 13 : i - 1;
      const col = idxOnFloor % 4;
      const row = Math.floor(idxOnFloor / 4);
      const seats = i % 3 === 0 ? 6 : i % 2 === 0 ? 4 : 2;
      const sectionId = isRoof
        ? sections.get('Rooftop')
        : col < 2
          ? sections.get('North Hall')
          : sections.get('Window Bay');

      await tx.table.create({
        data: {
          id: tableId,
          tenantId,
          floorId: isRoof ? floorRoofId : floorMainId,
          venueId,
          code,
          label: `Table ${i}`,
          seats,
          shape: seats === 2 ? 'round' : 'rect',
          x: 80 + col * 210,
          y: 80 + row * 160,
          w: seats === 6 ? 140 : 96,
          h: 84,
          sectionId: sectionId ?? null,
          status: 'free',
        },
      });

      const qrSecret = randomBytes(32).toString('base64url');
      await tx.tableQrKey.create({
        data: {
          id: uuidv7(),
          tenantId,
          tableId,
          keyVersion: 1,
          secretEnc: encryptSeedSecret(qrSecret, qrEncKey),
          active: true,
        },
      });
    }

    // Stations (6) + Tax class (5% GST)
    const stationNames = ['Grill', 'Tandoor', 'Cold/Salads', 'Beverages', 'Dessert', 'Expo'] as const;
    const stationColors = ['#dc2626', '#ea580c', '#16a34a', '#0284c7', '#9333ea', '#0f172a'] as const;
    const stations = new Map<string, string>();
    for (let idx = 0; idx < stationNames.length; idx += 1) {
      const sName = stationNames[idx] ?? 'Expo';
      const sId = uuidv7();
      stations.set(sName, sId);
      await tx.station.create({
        data: {
          id: sId,
          tenantId,
          venueId,
          name: sName,
          color: stationColors[idx] ?? '#0f172a',
          sort: idx,
        },
      });
    }

    const kdsDeviceToken = 'spiceco-kds-grill-dev-token';
    await tx.device.create({
      data: {
        id: uuidv7(),
        tenantId,
        venueId,
        kind: 'kds',
        name: 'Grill KDS Display',
        stationId: stations.get('Grill') ?? null,
        tokenHash: createHash('sha256').update(kdsDeviceToken).digest('hex'),
      },
    });

    const gst5Id = uuidv7();
    await tx.taxClass.create({
      data: { id: gst5Id, tenantId, venueId, name: 'GST 5%', rateBps: 500 },
    });

    // Menus (All-Day + Happy Hour 16:00-19:00)
    const allDayMenuId = uuidv7();
    const happyHourMenuId = uuidv7();
    await tx.menu.createMany({
      data: [
        {
          id: allDayMenuId,
          tenantId,
          venueId,
          name: 'All-Day Dining',
          schedule: { always: true },
          active: true,
          sort: 0,
        },
        {
          id: happyHourMenuId,
          tenantId,
          venueId,
          name: 'Happy Hour Specials',
          schedule: { windows: [{ days: [0, 1, 2, 3, 4, 5, 6], start: '16:00', end: '19:00' }] },
          active: true,
          sort: 1,
        },
      ],
    });

    const categoryNames = ['Starters', 'Mains', 'Breads', 'Rice', 'Desserts', 'Beverages'] as const;
    const categoryIds = new Map<string, string>();
    for (let i = 0; i < categoryNames.length; i += 1) {
      const catName = categoryNames[i] ?? 'Starters';
      const catId = uuidv7();
      categoryIds.set(catName, catId);
      await tx.menuCategory.create({
        data: {
          id: catId,
          tenantId,
          menuId: allDayMenuId,
          name: catName,
          sort: i,
          visible: true,
        },
      });
    }

    // Shared Modifier Groups
    const spiceModGroupId = uuidv7();
    const extrasModGroupId = uuidv7();
    await tx.modifierGroup.createMany({
      data: [
        {
          id: spiceModGroupId,
          tenantId,
          venueId,
          name: 'Spice Preference',
          minSelect: 0,
          maxSelect: 1,
          required: false,
          sort: 0,
        },
        {
          id: extrasModGroupId,
          tenantId,
          venueId,
          name: 'Extras & Sides',
          minSelect: 0,
          maxSelect: 3,
          required: false,
          sort: 1,
        },
      ],
    });

    await tx.modifier.createMany({
      data: [
        { id: uuidv7(), tenantId, groupId: spiceModGroupId, name: 'Mild', priceDeltaMinor: 0n, sort: 0 },
        { id: uuidv7(), tenantId, groupId: spiceModGroupId, name: 'Medium', priceDeltaMinor: 0n, isDefault: true, sort: 1 },
        { id: uuidv7(), tenantId, groupId: spiceModGroupId, name: 'Extra Spicy', priceDeltaMinor: 0n, sort: 2 },
        {
          id: uuidv7(),
          tenantId,
          groupId: extrasModGroupId,
          name: 'Extra White Butter',
          priceDeltaMinor: 4500n,
          allergenOverrides: ['milk'],
          sort: 0,
        },
        {
          id: uuidv7(),
          tenantId,
          groupId: extrasModGroupId,
          name: 'Roasted Mint Raita',
          priceDeltaMinor: 7500n,
          allergenOverrides: ['milk'],
          sort: 1,
        },
        {
          id: uuidv7(),
          tenantId,
          groupId: extrasModGroupId,
          name: 'Mint Coriander Chutney',
          priceDeltaMinor: 3500n,
          allergenOverrides: [],
          sort: 2,
        },
      ],
    });

    // Insert all 45 dishes
    for (let idx = 0; idx < SPICECO_DISHES.length; idx += 1) {
      const dish = SPICECO_DISHES[idx];
      if (dish === undefined) {
        continue;
      }
      const itemId = uuidv7();
      const catId = categoryIds.get(dish.category) ?? '';
      const stationId = stations.get(dish.station) ?? null;

      await tx.menuItem.create({
        data: {
          id: itemId,
          tenantId,
          venueId,
          categoryId: catId,
          sku: dish.sku,
          basePriceMinor: BigInt(dish.priceMinor),
          currency: 'INR',
          taxClassId: gst5Id,
          prepTimeS: dish.prepTimeS,
          stationId,
          spiceLevel: dish.spiceLevel,
          calories: dish.calories,
          isVegetarian: dish.veg ?? false,
          isVegan: dish.vegan ?? false,
          isHalal: dish.halal ?? false,
          isGlutenFree: dish.glutenFree ?? false,
          requiresAgeCheck: dish.ageCheck ?? false,
          isAvailable: true,
          badges: dish.badges ? [...dish.badges] : [],
          sort: idx,
        },
      });

      await tx.itemTranslation.createMany({
        data: [
          {
            id: uuidv7(),
            tenantId,
            itemId,
            locale: 'en',
            name: dish.nameEn,
            description: dish.descEn,
          },
          {
            id: uuidv7(),
            tenantId,
            itemId,
            locale: 'hi',
            name: dish.nameHi,
            description: dish.descHi,
          },
        ],
      });

      const mediaId = uuidv7();
      await tx.media.create({
        data: {
          id: mediaId,
          tenantId,
          storageKey: `seed/spiceco/${dish.sku.toLowerCase()}.svg`,
          mime: 'image/svg+xml',
          w: 640,
          h: 480,
          derivatives: { thumb: `seed/spiceco/${dish.sku.toLowerCase()}.svg` },
        },
      });
      await tx.itemMedia.create({
        data: {
          id: uuidv7(),
          tenantId,
          itemId,
          mediaId,
          sort: 0,
          altText: dish.nameEn,
        },
      });

      if (dish.allergens !== undefined && dish.allergens.length > 0) {
        await tx.itemAllergen.createMany({
          data: dish.allergens.map((a) => ({
            id: uuidv7(),
            tenantId,
            itemId,
            allergenCode: a.code,
            level: a.level ?? 'contains',
          })),
        });
      }

      if (dish.variants !== undefined) {
        await tx.itemVariant.createMany({
          data: dish.variants.map((v, vIdx) => ({
            id: uuidv7(),
            tenantId,
            itemId,
            name: v.name,
            priceDeltaMinor: BigInt(v.deltaMinor),
            isDefault: v.isDefault ?? false,
            sort: vIdx,
          })),
        });
      }

      if (dish.category === 'Starters' || dish.category === 'Mains' || dish.category === 'Rice') {
        await tx.itemModifierGroup.createMany({
          data: [
            { id: uuidv7(), tenantId, itemId, groupId: spiceModGroupId, sort: 0 },
            { id: uuidv7(), tenantId, itemId, groupId: extrasModGroupId, sort: 1 },
          ],
        });
      }
    }

    // 2 Deals (§21)
    await tx.deal.createMany({
      data: [
        {
          id: uuidv7(),
          tenantId,
          venueId,
          name: 'Hazratganj Lunch Combo',
          type: 'bundle_fixed_price',
          rule: { categories: ['Mains', 'Breads'], fixedPriceMinor: 54900 },
          schedule: { windows: [{ days: [1, 2, 3, 4, 5], start: '12:00', end: '15:30' }] },
          autoApply: true,
          priority: 1,
        },
        {
          id: uuidv7(),
          tenantId,
          venueId,
          name: 'Happy Hour 20% Off Beverages',
          type: 'happy_hour_price',
          rule: { category: 'Beverages', percentOff: 20 },
          schedule: { windows: [{ days: [0, 1, 2, 3, 4, 5, 6], start: '16:00', end: '19:00' }] },
          autoApply: true,
          priority: 2,
        },
      ],
    });

    // Wi-Fi + 4 Loyalty Rewards (§21)
    await tx.wifiConfig.create({
      data: {
        id: uuidv7(),
        tenantId,
        venueId,
        ssid: 'SpiceCo-Guest',
        passwordEnc: encryptSeedSecret('SaffronTable2026!', dataEncKey),
        security: 'WPA2',
        qrPayload: 'WIFI:T:WPA;S:SpiceCo-Guest;P:SaffronTable2026!;;',
        rotateEveryDays: 90,
      },
    });

    await tx.reward.createMany({
      data: [
        {
          id: uuidv7(),
          tenantId,
          venueId,
          name: 'Complimentary Kulhad Masala Chai',
          pointsCost: 150,
          type: 'free_item',
          value: 9500,
        },
        {
          id: uuidv7(),
          tenantId,
          venueId,
          name: 'Free Warm Gulab Jamun',
          pointsCost: 300,
          type: 'free_item',
          value: 19500,
        },
        {
          id: uuidv7(),
          tenantId,
          venueId,
          name: '10% Off Table Bill',
          pointsCost: 500,
          type: 'percent_off',
          value: 1000,
        },
        {
          id: uuidv7(),
          tenantId,
          venueId,
          name: '₹250 Off Next Feast',
          pointsCost: 800,
          type: 'amount_off',
          value: 25000,
        },
      ],
    });

    console.log(
      `Seeded Spice & Co. (§21): 2 floors, 18 tables, 3 sections, 6 stations, 2 menus, ${SPICECO_DISHES.length} dishes (en/hi), 2 deals, 4 rewards, Wi-Fi.`,
    );
    console.log('Dev credentials (non-prod only):');
    console.log('  owner@spiceco.local / TableFlowDevPass123!');
    console.log('  manager@spiceco.local / TableFlowDevPass123!');
    console.log('  waiter1@spiceco.local / TableFlowDevPass123! (PIN: 1111)');
    console.log('  waiter2@spiceco.local / TableFlowDevPass123! (PIN: 2222)');
    console.log('  cashier@spiceco.local / TableFlowDevPass123!');
    console.log(`  Grill KDS device token: ${kdsDeviceToken}`);
  });

  await prisma.$disconnect();
}

main().catch((err: unknown) => {
  console.error(err);
  process.exit(1);
});
