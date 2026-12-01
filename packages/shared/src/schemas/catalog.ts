import { z } from 'zod';
import { MenuScheduleSchema } from '../catalog.js';
import { UuidSchema } from '../id.js';

export const AllergenLevelSchema = z.enum(['contains', 'may_contain']);

export const PublicVenueResponseSchema = z.object({
  id: UuidSchema,
  slug: z.string(),
  name: z.string(),
  timezone: z.string(),
  defaultLocale: z.string(),
  supportedLocales: z.array(z.string()),
  currency: z.string(),
  brandTheme: z.record(z.string(), z.unknown()),
  features: z.record(z.string(), z.unknown()),
  taxMode: z.enum(['inclusive', 'exclusive']),
  serviceChargeBps: z.number().int().nonnegative(),
  tipPresetsBps: z.array(z.number().int().nonnegative()),
  tipDefaultBps: z.number().int().nonnegative(),
  allergenDisclaimer: z.string(),
});

export const PublicMenuItemSchema = z.object({
  id: UuidSchema,
  categoryId: UuidSchema,
  sku: z.string().nullable(),
  name: z.string(),
  description: z.string(),
  basePriceMinor: z.number().int().nonnegative(),
  currency: z.string(),
  prepTimeS: z.number().int().positive(),
  spiceLevel: z.number().int().min(0).max(5),
  calories: z.number().int().nonnegative().nullable(),
  dietary: z.object({
    vegetarian: z.boolean(),
    vegan: z.boolean(),
    halal: z.boolean(),
    kosher: z.boolean(),
    glutenFree: z.boolean(),
  }),
  requiresAgeCheck: z.boolean(),
  isAvailable: z.boolean(),
  maxPerOrder: z.number().int().positive().nullable(),
  badges: z.array(z.string()),
  imageUrl: z.string().nullable(),
  allergens: z.array(
    z.object({
      code: z.string(),
      level: AllergenLevelSchema,
    }),
  ),
  variants: z.array(
    z.object({
      id: UuidSchema,
      name: z.string(),
      priceDeltaMinor: z.number().int().nullable(),
      absolutePriceMinor: z.number().int().nullable(),
      isDefault: z.boolean(),
    }),
  ),
  modifierGroupIds: z.array(UuidSchema),
});

export const PublicMenuResponseSchema = z.object({
  venueId: UuidSchema,
  slug: z.string(),
  locale: z.string(),
  currency: z.string(),
  generatedAt: z.string(),
  menus: z.array(
    z.object({
      id: UuidSchema,
      name: z.string(),
      categories: z.array(
        z.object({
          id: UuidSchema,
          name: z.string(),
          icon: z.string().nullable(),
          items: z.array(PublicMenuItemSchema),
        }),
      ),
    }),
  ),
  modifierGroups: z.array(
    z.object({
      id: UuidSchema,
      name: z.string(),
      minSelect: z.number().int().nonnegative(),
      maxSelect: z.number().int().positive(),
      required: z.boolean(),
      modifiers: z.array(
        z.object({
          id: UuidSchema,
          name: z.string(),
          priceDeltaMinor: z.number().int(),
          isAvailable: z.boolean(),
          isDefault: z.boolean(),
          allergenOverrides: z.array(z.string()),
        }),
      ),
    }),
  ),
  deals: z.array(
    z.object({
      id: UuidSchema,
      name: z.string(),
      type: z.string(),
      rule: z.record(z.string(), z.unknown()),
      autoApply: z.boolean(),
    }),
  ),
  upcomingSchedules: z
    .array(
      z.object({
        menuName: z.string(),
        nextOpenLabel: z.string(),
      }),
    )
    .optional(),
});
export type PublicMenuItem = z.infer<typeof PublicMenuItemSchema>;
export type PublicModifierGroup = z.infer<typeof PublicMenuResponseSchema>['modifierGroups'][number];

export const AdminMenuCreateSchema = z.object({
  venueId: UuidSchema,
  name: z.string().min(1).max(120),
  schedule: MenuScheduleSchema.default({ always: true }),
  active: z.boolean().default(true),
  sort: z.number().int().default(0),
});

export const AdminCategoryCreateSchema = z.object({
  menuId: UuidSchema,
  name: z.string().min(1).max(120),
  parentId: UuidSchema.optional(),
  icon: z.string().max(40).optional(),
  sort: z.number().int().default(0),
  visible: z.boolean().default(true),
});

const AdminItemBaseFields = {
  categoryId: UuidSchema,
  sku: z.string().max(40).optional(),
  basePriceMinor: z.number().int().nonnegative(),
  currency: z.string().length(3),
  taxClassId: UuidSchema.optional(),
  stationId: UuidSchema.optional(),
  prepTimeS: z.number().int().min(30).max(7200),
  spiceLevel: z.number().int().min(0).max(5),
  calories: z.number().int().nonnegative().optional(),
  isVegetarian: z.boolean(),
  isVegan: z.boolean(),
  isHalal: z.boolean(),
  isKosher: z.boolean(),
  isGlutenFree: z.boolean(),
  requiresAgeCheck: z.boolean(),
  isAvailable: z.boolean(),
  badges: z.array(z.string()),
  translations: z
    .array(
      z.object({
        locale: z.string().min(2).max(10),
        name: z.string().min(1).max(160),
        description: z.string().max(1000).default(''),
      }),
    )
    .min(1),
  allergens: z.array(
    z.object({
      allergenCode: z.string().min(1),
      level: AllergenLevelSchema.default('contains'),
    }),
  ),
};

export const AdminItemCreateSchema = z.object({
  venueId: UuidSchema,
  ...AdminItemBaseFields,
  currency: AdminItemBaseFields.currency.default('INR'),
  prepTimeS: AdminItemBaseFields.prepTimeS.default(600),
  spiceLevel: AdminItemBaseFields.spiceLevel.default(0),
  isVegetarian: AdminItemBaseFields.isVegetarian.default(false),
  isVegan: AdminItemBaseFields.isVegan.default(false),
  isHalal: AdminItemBaseFields.isHalal.default(false),
  isKosher: AdminItemBaseFields.isKosher.default(false),
  isGlutenFree: AdminItemBaseFields.isGlutenFree.default(false),
  requiresAgeCheck: AdminItemBaseFields.requiresAgeCheck.default(false),
  isAvailable: AdminItemBaseFields.isAvailable.default(true),
  badges: AdminItemBaseFields.badges.default([]),
  allergens: AdminItemBaseFields.allergens.default([]),
});

export const AdminItemPatchSchema = z.object(AdminItemBaseFields).partial();

export const AdminAvailabilityPatchSchema = z.object({
  isAvailable: z.boolean(),
});

export const AdminMediaUploadIntentSchema = z.object({
  filename: z.string().min(1).max(180),
  mime: z.enum(['image/jpeg', 'image/png', 'image/webp', 'image/avif']),
  sizeBytes: z.number().int().min(1).max(8 * 1024 * 1024),
  width: z.number().int().positive().optional(),
  height: z.number().int().positive().optional(),
  altText: z.string().trim().max(240).optional(),
});

export type PublicVenueResponse = z.infer<typeof PublicVenueResponseSchema>;
export type PublicMenuResponse = z.infer<typeof PublicMenuResponseSchema>;
export type AdminMenuCreate = z.infer<typeof AdminMenuCreateSchema>;
export type AdminCategoryCreate = z.infer<typeof AdminCategoryCreateSchema>;
export type AdminItemCreate = z.infer<typeof AdminItemCreateSchema>;
export type AdminItemPatch = z.infer<typeof AdminItemPatchSchema>;
export type AdminAvailabilityPatch = z.infer<typeof AdminAvailabilityPatchSchema>;
