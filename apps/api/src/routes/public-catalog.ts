import type { FastifyInstance } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import type pg from 'pg';
import { z } from 'zod';
import {
  AppError,
  describeNextScheduleWindow,
  ErrorCode,
  fuzzyMatchesQuery,
  isScheduleActive,
  PublicMenuResponseSchema,
  PublicVenueResponseSchema,
  resolveTranslation,
  translate,
  type PublicMenuResponse,
  type SupportedLocale,
} from '@tableflow/shared';
import { withSystemDb } from '@tableflow/db';
import { sha256Hex } from '../lib/crypto.js';
import {
  getPublicCacheJson,
  getPublicMenuVersion,
  setPublicCacheJson,
} from '../lib/public-cache.js';
import type { RedisManager } from '../lib/redis.js';

const MenuQuerySchema = z.object({
  lang: z.string().min(2).max(10).optional(),
  q: z.string().max(80).optional(),
  dietary: z.enum(['veg', 'vegan', 'halal', 'gluten_free']).optional(),
  excludeAllergens: z.string().max(200).optional(),
  maxSpice: z.coerce.number().int().min(0).max(5).optional(),
  minPriceMinor: z.coerce.number().int().nonnegative().optional(),
  maxPriceMinor: z.coerce.number().int().nonnegative().optional(),
  sort: z.enum(['recommended', 'price_asc', 'price_desc', 'popularity']).default('recommended'),
  at: z.iso.datetime({ offset: true }).optional(),
});

type CachedMenuSnapshot = Omit<PublicMenuResponse, 'generatedAt'>;
interface CachedMenuEntry {
  readonly etag: string;
  readonly snapshot: CachedMenuSnapshot;
  readonly cachedAtMs?: number;
}

export function registerPublicCatalogRoutes(
  app: FastifyInstance,
  pool: pg.Pool,
  redis?: RedisManager,
): void {
  const typed = app.withTypeProvider<ZodTypeProvider>();
  const inFlightMenus = new Map<string, Promise<CachedMenuEntry>>();
  const localMenuL1 = new Map<string, CachedMenuEntry & { readonly cachedAtMs: number }>();

  typed.get(
    '/v1/public/venues/:slug',
    {
      config: { auth: { kind: 'public' } },
      schema: {
        tags: ['public'],
        summary: 'Get venue public branding, locale, tax, and feature settings',
        params: z.object({ slug: z.string().min(1).max(80) }),
        response: {
          200: PublicVenueResponseSchema,
        },
      },
    },
    async (request) => {
      const { slug } = request.params;
      const cacheKey = `tf:pub:venue:${slug}`;
      const cached = await getPublicCacheJson<{
        id: string;
        slug: string;
        name: string;
        timezone: string;
        defaultLocale: string;
        supportedLocales: string[];
        currency: string;
        brandTheme: Record<string, unknown>;
        features: Record<string, unknown>;
        taxMode: 'inclusive' | 'exclusive';
        serviceChargeBps: number;
        tipPresetsBps: number[];
        tipDefaultBps: number;
        allergenDisclaimer: string;
      }>(redis, cacheKey);
      if (cached !== null) {
        return cached;
      }

      const row = await withSystemDb(pool, async (client) => {
        const res = await client.query<{
          id: string;
          slug: string;
          name: string;
          timezone: string;
          default_locale: string;
          supported_locales: string[];
          currency: string;
          brand_theme: Record<string, unknown>;
          features: Record<string, unknown> | null;
          tax_mode: 'inclusive' | 'exclusive' | null;
          service_charge_bps: number | null;
          tip_presets_bps: number[] | null;
          tip_default_bps: number | null;
        }>(
          `SELECT v.id, v.slug, v.name, v.timezone, v.default_locale, v.supported_locales,
                  v.currency, v.brand_theme, s.features, s.tax_mode, s.service_charge_bps,
                  s.tip_presets_bps, s.tip_default_bps
           FROM venues v
           LEFT JOIN venue_settings s ON s.venue_id = v.id
           WHERE v.slug = $1
           LIMIT 1`,
          [slug],
        );
        return res.rows[0];
      });

      if (row === undefined) {
        throw new AppError({
          code: ErrorCode.RESOURCE_NOT_FOUND,
          httpStatus: 404,
          message: `Venue "${slug}" not found`,
        });
      }

      const loc: SupportedLocale = row.default_locale === 'hi' ? 'hi' : 'en';
      const body = {
        id: row.id,
        slug: row.slug,
        name: row.name,
        timezone: row.timezone,
        defaultLocale: row.default_locale,
        supportedLocales: row.supported_locales,
        currency: row.currency.trim(),
        brandTheme: row.brand_theme,
        features: row.features ?? {},
        taxMode: row.tax_mode ?? 'exclusive',
        serviceChargeBps: row.service_charge_bps ?? 0,
        tipPresetsBps: row.tip_presets_bps ?? [500, 1000, 1500],
        tipDefaultBps: row.tip_default_bps ?? 0,
        allergenDisclaimer: translate(loc, 'guest.allergenDisclaimer'),
      };
      await setPublicCacheJson(redis, cacheKey, body);
      return body;
    },
  );

  typed.get(
    '/v1/public/venues/:slug/menu',
    {
      config: { auth: { kind: 'public' } },
      schema: {
        tags: ['public'],
        summary: 'Get active venue menu snapshot with ETag caching and filters',
        params: z.object({ slug: z.string().min(1).max(80) }),
        querystring: MenuQuerySchema,
        response: {
          200: PublicMenuResponseSchema,
          304: z.undefined(),
        },
      },
    },
    async (request, reply) => {
      const { slug } = request.params;
      const { lang, q, dietary, excludeAllergens, maxSpice, minPriceMinor, maxPriceMinor, sort, at } =
        request.query;
      const evalAt = at !== undefined ? new Date(at) : new Date();
      const cacheEligible =
        q === undefined &&
        dietary === undefined &&
        excludeAllergens === undefined &&
        maxSpice === undefined &&
        minPriceMinor === undefined &&
        maxPriceMinor === undefined &&
        sort === 'recommended' &&
        at === undefined;

      const respondWithMenu = (entry: CachedMenuEntry) => {
        reply.header('ETag', entry.etag);
        reply.header('Cache-Control', 'public, max-age=15, stale-while-revalidate=60');
        if (request.headers['if-none-match'] === entry.etag) {
          return reply.code(304).send(undefined);
        }
        return {
          ...entry.snapshot,
          generatedAt: evalAt.toISOString(),
        };
      };

      let menuCacheKey: string | null = null;
      if (cacheEligible) {
        const ver = await getPublicMenuVersion(redis, slug);
        menuCacheKey = `tf:pub:menu:${ver}:${slug}:${lang ?? 'default'}`;
        const l1Hit = localMenuL1.get(menuCacheKey);
        if (l1Hit !== undefined && Date.now() - l1Hit.cachedAtMs < 1000) {
          return respondWithMenu(l1Hit);
        }
        const cachedMenu = await getPublicCacheJson<CachedMenuEntry>(redis, menuCacheKey);
        if (cachedMenu !== null) {
          localMenuL1.set(menuCacheKey, { ...cachedMenu, cachedAtMs: Date.now() });
          return respondWithMenu(cachedMenu);
        }
        const pendingMenu = inFlightMenus.get(menuCacheKey);
        if (pendingMenu !== undefined) {
          return respondWithMenu(await pendingMenu);
        }
      }

      const excludedList =
        excludeAllergens !== undefined
          ? excludeAllergens
              .split(',')
              .map((s) => s.trim().toLowerCase())
              .filter((s) => s.length > 0)
          : [];
      const excludedSet = new Set(excludedList);
      const searchQ = q !== undefined ? q.trim().toLowerCase() : '';

      const computeMenuEntry = async (): Promise<CachedMenuEntry> => {
        const snapshot = await withSystemDb(pool, async (client) => {
        const venueRes = await client.query<{
          id: string;
          slug: string;
          timezone: string;
          default_locale: string;
          currency: string;
        }>(
          `SELECT id, slug, timezone, default_locale, currency FROM venues WHERE slug = $1 LIMIT 1`,
          [slug],
        );
        const venue = venueRes.rows[0];
        if (venue === undefined) {
          throw new AppError({
            code: ErrorCode.RESOURCE_NOT_FOUND,
            httpStatus: 404,
            message: `Venue "${slug}" not found`,
          });
        }

        const requestedLocale = lang ?? venue.default_locale;

        const menusRes = await client.query<{
          id: string;
          name: string;
          schedule: unknown;
          sort: number;
        }>(
          `SELECT id, name, schedule, sort
           FROM menus
           WHERE venue_id = $1 AND active = true AND deleted_at IS NULL
           ORDER BY sort ASC, name ASC`,
          [venue.id],
        );

        const activeMenus = menusRes.rows.filter((m) =>
          isScheduleActive(m.schedule, evalAt, venue.timezone),
        );
        const upcomingSchedules = menusRes.rows
          .filter((m) => !isScheduleActive(m.schedule, evalAt, venue.timezone))
          .map((m) => {
            const label = describeNextScheduleWindow(m.schedule, evalAt, venue.timezone);
            return label !== null ? { menuName: m.name, nextOpenLabel: label } : null;
          })
          .filter((entry): entry is { menuName: string; nextOpenLabel: string } => entry !== null);
        const activeMenuIds = activeMenus.map((m) => m.id);

        const [catsRes, trgmMatchRes, popRes] = await Promise.all([
          activeMenuIds.length > 0
            ? client.query<{
                id: string;
                menu_id: string;
                name: string;
                icon: string | null;
                sort: number;
              }>(
                `SELECT id, menu_id, name, icon, sort
                 FROM menu_categories
                 WHERE menu_id = ANY($1::uuid[]) AND visible = true AND deleted_at IS NULL
                 ORDER BY sort ASC, name ASC`,
                [activeMenuIds],
              )
            : Promise.resolve({ rows: [] }),
          searchQ.length > 0
            ? client
                .query<{ item_id: string }>(
                  `SELECT DISTINCT it.item_id
                   FROM item_translations it
                   JOIN menu_items mi ON mi.id = it.item_id
                   WHERE mi.venue_id = $1
                     AND mi.deleted_at IS NULL
                     AND (
                       similarity(LOWER(it.name), $2) >= 0.2
                       OR it.name ILIKE '%' || $2 || '%'
                       OR it.description ILIKE '%' || $2 || '%'
                     )`,
                  [venue.id, searchQ],
                )
                .catch(() => ({ rows: [] as Array<{ item_id: string }> }))
            : Promise.resolve({ rows: [] as Array<{ item_id: string }> }),
          sort === 'popularity'
            ? client
                .query<{ item_id: string; qty_sum: string }>(
                  `SELECT oi.item_id, COALESCE(SUM(oi.qty), 0)::text AS qty_sum
                   FROM order_items oi
                   WHERE oi.venue_id = $1
                   GROUP BY oi.item_id`,
                  [venue.id],
                )
                .catch(() => ({ rows: [] as Array<{ item_id: string; qty_sum: string }> }))
            : Promise.resolve({ rows: [] as Array<{ item_id: string; qty_sum: string }> }),
        ]);
        const trgmMatchedIds = new Set(trgmMatchRes.rows.map((r) => r.item_id));
        const popularityById = new Map(popRes.rows.map((r) => [r.item_id, Number(r.qty_sum)]));

        const itemsRes = await client.query<{
          id: string;
          category_id: string;
          sku: string | null;
          base_price_minor: string;
          currency: string;
          prep_time_s: number;
          spice_level: number;
          calories: number | null;
          is_vegetarian: boolean;
          is_vegan: boolean;
          is_halal: boolean;
          is_kosher: boolean;
          is_gluten_free: boolean;
          requires_age_check: boolean;
          is_available: boolean;
          max_per_order: number | null;
          badges: string[];
          sort: number;
        }>(
          `SELECT id, category_id, sku, base_price_minor::text, currency, prep_time_s, spice_level,
                  calories, is_vegetarian, is_vegan, is_halal, is_kosher, is_gluten_free,
                  requires_age_check, is_available, max_per_order, badges, sort
           FROM menu_items
           WHERE venue_id = $1 AND deleted_at IS NULL
           ORDER BY sort ASC, id ASC`,
          [venue.id],
        );

        const itemIds = itemsRes.rows.map((i) => i.id);

        const [transRes, allergensRes, variantsRes, modGroupsRes, modsRes, itemModsRes, mediaRes, dealsRes] =
          await Promise.all([
            itemIds.length > 0
              ? client.query<{ item_id: string; locale: string; name: string; description: string }>(
                  `SELECT item_id, locale, name, description FROM item_translations WHERE item_id = ANY($1::uuid[])`,
                  [itemIds],
                )
              : Promise.resolve({ rows: [] }),
            itemIds.length > 0
              ? client.query<{
                  item_id: string;
                  allergen_code: string;
                  level: 'contains' | 'may_contain';
                }>(
                  `SELECT item_id, allergen_code, level FROM item_allergens WHERE item_id = ANY($1::uuid[])`,
                  [itemIds],
                )
              : Promise.resolve({ rows: [] }),
            itemIds.length > 0
              ? client.query<{
                  id: string;
                  item_id: string;
                  name: string;
                  price_delta_minor: string | null;
                  absolute_price_minor: string | null;
                  is_default: boolean;
                }>(
                  `SELECT id, item_id, name, price_delta_minor::text, absolute_price_minor::text, is_default
                   FROM item_variants WHERE item_id = ANY($1::uuid[]) ORDER BY sort ASC`,
                  [itemIds],
                )
              : Promise.resolve({ rows: [] }),
            client.query<{
              id: string;
              name: string;
              min_select: number;
              max_select: number;
              required: boolean;
            }>(
              `SELECT id, name, min_select, max_select, required FROM modifier_groups WHERE venue_id = $1 ORDER BY sort ASC`,
              [venue.id],
            ),
            client.query<{
              id: string;
              group_id: string;
              name: string;
              price_delta_minor: string;
              is_available: boolean;
              is_default: boolean;
              allergen_overrides: string[];
            }>(
              `SELECT m.id, m.group_id, m.name, m.price_delta_minor::text, m.is_available, m.is_default, m.allergen_overrides
               FROM modifiers m
               JOIN modifier_groups mg ON mg.id = m.group_id
               WHERE mg.venue_id = $1
               ORDER BY m.sort ASC`,
              [venue.id],
            ),
            itemIds.length > 0
              ? client.query<{ item_id: string; group_id: string }>(
                  `SELECT item_id, group_id FROM item_modifier_groups WHERE item_id = ANY($1::uuid[]) ORDER BY sort ASC`,
                  [itemIds],
                )
              : Promise.resolve({ rows: [] }),
            itemIds.length > 0
              ? client.query<{ item_id: string; storage_key: string }>(
                  `SELECT im.item_id, m.storage_key
                   FROM item_media im
                   JOIN media m ON m.id = im.media_id
                   WHERE im.item_id = ANY($1::uuid[])
                   ORDER BY im.sort ASC`,
                  [itemIds],
                )
              : Promise.resolve({ rows: [] }),
            client.query<{
              id: string;
              name: string;
              type: string;
              rule: Record<string, unknown>;
              schedule: unknown;
              auto_apply: boolean;
            }>(
              `SELECT id, name, type, rule, schedule, auto_apply
               FROM deals
               WHERE venue_id = $1 AND deleted_at IS NULL
               ORDER BY priority ASC`,
              [venue.id],
            ),
          ]);

        const transByItem = new Map<
          string,
          Array<{ locale: string; name: string; description: string }>
        >();
        for (const t of transRes.rows) {
          const list = transByItem.get(t.item_id) ?? [];
          list.push({ locale: t.locale, name: t.name, description: t.description });
          transByItem.set(t.item_id, list);
        }

        const allergensByItem = new Map<
          string,
          Array<{ code: string; level: 'contains' | 'may_contain' }>
        >();
        for (const a of allergensRes.rows) {
          const list = allergensByItem.get(a.item_id) ?? [];
          list.push({ code: a.allergen_code, level: a.level });
          allergensByItem.set(a.item_id, list);
        }

        const variantsByItem = new Map<
          string,
          Array<{
            id: string;
            name: string;
            priceDeltaMinor: number | null;
            absolutePriceMinor: number | null;
            isDefault: boolean;
          }>
        >();
        for (const v of variantsRes.rows) {
          const list = variantsByItem.get(v.item_id) ?? [];
          list.push({
            id: v.id,
            name: v.name,
            priceDeltaMinor: v.price_delta_minor !== null ? Number(v.price_delta_minor) : null,
            absolutePriceMinor:
              v.absolute_price_minor !== null ? Number(v.absolute_price_minor) : null,
            isDefault: v.is_default,
          });
          variantsByItem.set(v.item_id, list);
        }

        const modGroupIdsByItem = new Map<string, string[]>();
        for (const im of itemModsRes.rows) {
          const list = modGroupIdsByItem.get(im.item_id) ?? [];
          list.push(im.group_id);
          modGroupIdsByItem.set(im.item_id, list);
        }

        const imageByItem = new Map<string, string>();
        for (const med of mediaRes.rows) {
          if (!imageByItem.has(med.item_id)) {
            imageByItem.set(med.item_id, `/media/${med.storage_key}`);
          }
        }

        const modsByGroup = new Map<
          string,
          Array<{
            id: string;
            name: string;
            priceDeltaMinor: number;
            isAvailable: boolean;
            isDefault: boolean;
            allergenOverrides: string[];
          }>
        >();
        for (const mod of modsRes.rows) {
          const list = modsByGroup.get(mod.group_id) ?? [];
          list.push({
            id: mod.id,
            name: mod.name,
            priceDeltaMinor: Number(mod.price_delta_minor),
            isAvailable: mod.is_available,
            isDefault: mod.is_default,
            allergenOverrides: mod.allergen_overrides,
          });
          modsByGroup.set(mod.group_id, list);
        }

        const itemsByCategory = new Map<
          string,
          Array<z.infer<typeof PublicMenuResponseSchema>['menus'][number]['categories'][number]['items'][number]>
        >();

        for (const item of itemsRes.rows) {
          const itemAllergens = allergensByItem.get(item.id) ?? [];
          if (
            excludedSet.size > 0 &&
            itemAllergens.some((a) => excludedSet.has(a.code.toLowerCase()))
          ) {
            continue;
          }
          if (dietary === 'veg' && !item.is_vegetarian) {
            continue;
          }
          if (dietary === 'vegan' && !item.is_vegan) {
            continue;
          }
          if (dietary === 'halal' && !item.is_halal) {
            continue;
          }
          if (dietary === 'gluten_free' && !item.is_gluten_free) {
            continue;
          }
          if (maxSpice !== undefined && item.spice_level > maxSpice) {
            continue;
          }
          const basePrice = Number(item.base_price_minor);
          if (minPriceMinor !== undefined && basePrice < minPriceMinor) {
            continue;
          }
          if (maxPriceMinor !== undefined && basePrice > maxPriceMinor) {
            continue;
          }

          const resolvedTrans = resolveTranslation(
            transByItem.get(item.id) ?? [],
            requestedLocale,
            venue.default_locale,
          );
          if (
            searchQ.length > 0 &&
            !trgmMatchedIds.has(item.id) &&
            !fuzzyMatchesQuery(searchQ, resolvedTrans.name, resolvedTrans.description, ...item.badges)
          ) {
            continue;
          }

          const catList = itemsByCategory.get(item.category_id) ?? [];
          catList.push({
            id: item.id,
            categoryId: item.category_id,
            sku: item.sku,
            name: resolvedTrans.name,
            description: resolvedTrans.description,
            basePriceMinor: Number(item.base_price_minor),
            currency: item.currency.trim(),
            prepTimeS: item.prep_time_s,
            spiceLevel: item.spice_level,
            calories: item.calories,
            dietary: {
              vegetarian: item.is_vegetarian,
              vegan: item.is_vegan,
              halal: item.is_halal,
              kosher: item.is_kosher,
              glutenFree: item.is_gluten_free,
            },
            requiresAgeCheck: item.requires_age_check,
            isAvailable: item.is_available,
            maxPerOrder: item.max_per_order,
            badges: item.badges,
            imageUrl: imageByItem.get(item.id) ?? null,
            allergens: itemAllergens,
            variants: variantsByItem.get(item.id) ?? [],
            modifierGroupIds: modGroupIdsByItem.get(item.id) ?? [],
          });
          itemsByCategory.set(item.category_id, catList);
        }

        for (const [catId, list] of itemsByCategory.entries()) {
          if (sort === 'price_asc') {
            list.sort((a, b) => a.basePriceMinor - b.basePriceMinor);
          } else if (sort === 'price_desc') {
            list.sort((a, b) => b.basePriceMinor - a.basePriceMinor);
          } else if (sort === 'popularity') {
            list.sort((a, b) => (popularityById.get(b.id) ?? 0) - (popularityById.get(a.id) ?? 0));
          }
          itemsByCategory.set(catId, list);
        }

        const activeDeals = dealsRes.rows
          .filter((d) => isScheduleActive(d.schedule, evalAt, venue.timezone))
          .map((d) => ({
            id: d.id,
            name: d.name,
            type: d.type,
            rule: d.rule,
            autoApply: d.auto_apply,
          }));

        return {
          venueId: venue.id,
          slug: venue.slug,
          locale: requestedLocale,
          currency: venue.currency.trim(),
          menus: activeMenus.map((m) => ({
            id: m.id,
            name: m.name,
            categories: catsRes.rows
              .filter((c) => c.menu_id === m.id)
              .map((c) => ({
                id: c.id,
                name: c.name,
                icon: c.icon,
                items: itemsByCategory.get(c.id) ?? [],
              })),
          })),
          modifierGroups: modGroupsRes.rows.map((mg) => ({
            id: mg.id,
            name: mg.name,
            minSelect: mg.min_select,
            maxSelect: mg.max_select,
            required: mg.required,
            modifiers: modsByGroup.get(mg.id) ?? [],
          })),
          deals: activeDeals,
          ...(upcomingSchedules.length > 0 ? { upcomingSchedules } : {}),
        };
      });
        const etag = `W/"${sha256Hex(JSON.stringify(snapshot)).slice(0, 24)}"`;
        return { etag, snapshot };
      };

      if (menuCacheKey !== null) {
        const loadPromise = computeMenuEntry().then(async (entry) => {
          await setPublicCacheJson(redis, menuCacheKey, entry);
          localMenuL1.set(menuCacheKey, { ...entry, cachedAtMs: Date.now() });
          return entry;
        });
        inFlightMenus.set(menuCacheKey, loadPromise);
        let loaded: CachedMenuEntry;
        try {
          loaded = await loadPromise;
        } finally {
          inFlightMenus.delete(menuCacheKey);
        }
        return respondWithMenu(loaded);
      }

      return respondWithMenu(await computeMenuEntry());
    },
  );
}
