import type { FastifyInstance } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import type pg from 'pg';
import { z } from 'zod';
import {
  AdminAvailabilityPatchSchema,
  AdminCategoryCreateSchema,
  AdminItemCreateSchema,
  AdminItemPatchSchema,
  AdminMediaUploadIntentSchema,
  AdminMenuCreateSchema,
  AppError,
  ErrorCode,
  Permission,
  UuidSchema,
  uuidv7,
} from '@tableflow/shared';
import { withSystemDb, withTenantDb } from '@tableflow/db';
import { invalidatePublicVenueCache } from '../lib/public-cache.js';
import type { RedisManager } from '../lib/redis.js';
import { requireActor, requireStaff } from '../plugins/auth.js';

const VenueQuerySchema = z.object({
  venueId: UuidSchema.optional(),
});

function escapeCsvField(val: string | number | boolean | null): string {
  const s = val === null ? '' : String(val);
  if (s.includes(',') || s.includes('"') || s.includes('\n')) {
    return `"${s.replaceAll('"', '""')}"`;
  }
  return s;
}

function parseCsvRows(csvText: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let inQuotes = false;

  for (let i = 0; i < csvText.length; i += 1) {
    const ch = csvText[i] ?? '';
    if (inQuotes) {
      if (ch === '"') {
        if (csvText[i + 1] === '"') {
          field += '"';
          i += 1;
        } else {
          inQuotes = false;
        }
      } else {
        field += ch;
      }
      continue;
    }

    if (ch === '"') {
      inQuotes = true;
    } else if (ch === ',') {
      row.push(field.trim());
      field = '';
    } else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && csvText[i + 1] === '\n') {
        i += 1;
      }
      row.push(field.trim());
      if (row.some((c) => c.length > 0)) {
        rows.push(row);
      }
      row = [];
      field = '';
    } else {
      field += ch;
    }
  }
  row.push(field.trim());
  if (row.some((c) => c.length > 0)) {
    rows.push(row);
  }
  return rows;
}

function parseBooleanCell(raw: string | undefined, defaultVal: boolean): boolean {
  if (raw === undefined || raw.length === 0) {
    return defaultVal;
  }
  const lower = raw.toLowerCase();
  if (lower === 'true' || lower === '1' || lower === 'yes') return true;
  if (lower === 'false' || lower === '0' || lower === 'no') return false;
  throw new AppError({
    code: ErrorCode.VALIDATION_ERROR,
    httpStatus: 400,
    message: `Invalid boolean value in CSV: "${raw}"`,
  });
}

export function registerAdminCatalogRoutes(
  app: FastifyInstance,
  pool: pg.Pool,
  redis?: RedisManager,
): void {
  const typed = app.withTypeProvider<ZodTypeProvider>();

  typed.get(
    '/v1/admin/allergens',
    {
      config: { auth: { kind: 'staff', permissions: [Permission.MENU_EDIT] } },
      schema: {
        tags: ['admin-catalog'],
        summary: 'List EU-14 reference allergens',
        response: {
          200: z.object({
            items: z.array(z.object({ code: z.string(), icon: z.string() })),
          }),
        },
      },
    },
    async () => {
      const rows = await withSystemDb(pool, async (client) => {
        const res = await client.query<{ code: string; icon: string }>(
          `SELECT code, icon FROM allergens ORDER BY code ASC`,
        );
        return res.rows;
      });
      return { items: rows };
    },
  );

  typed.get(
    '/v1/admin/menus',
    {
      config: { auth: { kind: 'staff', permissions: [Permission.MENU_EDIT] } },
      schema: {
        tags: ['admin-catalog'],
        summary: 'List venue menus, categories, items, stations, and tax classes for admin',
        querystring: VenueQuerySchema,
        response: {
          200: z.object({
            venueId: UuidSchema,
            menus: z.array(z.record(z.string(), z.unknown())),
            categories: z.array(z.record(z.string(), z.unknown())),
            items: z.array(z.record(z.string(), z.unknown())),
            stations: z.array(z.record(z.string(), z.unknown())),
            taxClasses: z.array(z.record(z.string(), z.unknown())),
          }),
        },
      },
    },
    async (request) => {
      const actor = requireActor(request);

      return withTenantDb(pool, actor.tenantId, async (client) => {
        let targetVenueId = request.query.venueId ?? actor.venueId;
        if (targetVenueId === null) {
          const vRes = await client.query<{ id: string }>(
            `SELECT id FROM venues ORDER BY created_at ASC LIMIT 1`,
          );
          targetVenueId = vRes.rows[0]?.id ?? null;
        }
        if (targetVenueId === null) {
          throw new AppError({
            code: ErrorCode.RESOURCE_NOT_FOUND,
            httpStatus: 404,
            message: 'No venue found for tenant',
          });
        }
        const venueExists = await client.query<{ id: string }>(
          `SELECT id FROM venues WHERE id = $1 LIMIT 1`,
          [targetVenueId],
        );
        if (venueExists.rows[0] === undefined) {
          throw new AppError({
            code: ErrorCode.RESOURCE_NOT_FOUND,
            httpStatus: 404,
            message: 'Venue not found',
          });
        }

        const [menus, cats, items, stations, taxClasses] = await Promise.all([
          client.query(
            `SELECT id, name, schedule, active, sort FROM menus WHERE venue_id = $1 AND deleted_at IS NULL ORDER BY sort ASC`,
            [targetVenueId],
          ),
          client.query(
            `SELECT mc.id, mc.menu_id, mc.name, mc.icon, mc.sort, mc.visible
             FROM menu_categories mc
             JOIN menus m ON m.id = mc.menu_id
             WHERE m.venue_id = $1 AND mc.deleted_at IS NULL
             ORDER BY mc.sort ASC`,
            [targetVenueId],
          ),
          client.query(
            `SELECT mi.id, mi.category_id, mi.sku, mi.base_price_minor::int AS base_price_minor,
                    mi.currency, mi.spice_level, mi.is_vegetarian, mi.is_vegan, mi.is_halal,
                    mi.is_gluten_free, mi.requires_age_check, mi.is_available, mi.station_id,
                    mi.prep_time_s,
                    COALESCE(
                      (SELECT json_agg(json_build_object('locale', it.locale, 'name', it.name, 'description', it.description))
                       FROM item_translations it WHERE it.item_id = mi.id),
                      '[]'::json
                    ) AS translations,
                    COALESCE(
                      (SELECT json_agg(json_build_object('allergenCode', ia.allergen_code, 'level', ia.level))
                       FROM item_allergens ia WHERE ia.item_id = mi.id),
                      '[]'::json
                    ) AS allergens
             FROM menu_items mi
             WHERE mi.venue_id = $1 AND mi.deleted_at IS NULL
             ORDER BY mi.sort ASC, mi.created_at ASC`,
            [targetVenueId],
          ),
          client.query(
            `SELECT id, name, color, sort FROM stations WHERE venue_id = $1 ORDER BY sort ASC`,
            [targetVenueId],
          ),
          client.query(
            `SELECT id, name, rate_bps FROM tax_classes WHERE venue_id = $1 ORDER BY name ASC`,
            [targetVenueId],
          ),
        ]);

        return {
          venueId: targetVenueId,
          menus: menus.rows,
          categories: cats.rows,
          items: items.rows,
          stations: stations.rows,
          taxClasses: taxClasses.rows,
        };
      });
    },
  );

  typed.post(
    '/v1/admin/menus',
    {
      config: { auth: { kind: 'staff', permissions: [Permission.MENU_EDIT] } },
      schema: {
        tags: ['admin-catalog'],
        summary: 'Create a menu',
        body: AdminMenuCreateSchema,
        response: { 201: z.object({ id: UuidSchema }) },
      },
    },
    async (request, reply) => {
      const actor = requireStaff(request, { httpStatus: 401, message: 'Unauthorized' });
      const id = uuidv7();
      await withTenantDb(pool, actor.tenantId, async (client) => {
        await client.query(
          `INSERT INTO menus (id, tenant_id, venue_id, name, schedule, active, sort)
           VALUES ($1, $2, $3, $4, $5::jsonb, $6, $7)`,
          [
            id,
            actor.tenantId,
            request.body.venueId,
            request.body.name,
            JSON.stringify(request.body.schedule),
            request.body.active,
            request.body.sort,
          ],
        );
      });
      await invalidatePublicVenueCache(redis, pool, request.body.venueId);
      return reply.code(201).send({ id });
    },
  );

  typed.post(
    '/v1/admin/menus/:id/publish',
    {
      config: { auth: { kind: 'staff', permissions: [Permission.MENU_EDIT] } },
      schema: {
        tags: ['admin-catalog'],
        summary: 'Publish menu changes and emit menu.published outbox event',
        params: z.object({ id: UuidSchema }),
        response: { 200: z.object({ published: z.literal(true), outboxEventId: UuidSchema }) },
      },
    },
    async (request) => {
      const actor = requireStaff(request, { httpStatus: 401, message: 'Unauthorized' });

      const outboxEventId = uuidv7();
      const publishedVenueId = await withTenantDb(pool, actor.tenantId, async (client) => {
        const res = await client.query<{ venue_id: string }>(
          `UPDATE menus SET updated_at = NOW() WHERE id = $1 AND deleted_at IS NULL RETURNING venue_id`,
          [request.params.id],
        );
        const menu = res.rows[0];
        if (menu === undefined) {
          throw new AppError({
            code: ErrorCode.RESOURCE_NOT_FOUND,
            httpStatus: 404,
            message: 'Menu not found',
          });
        }

        await client.query(
          `INSERT INTO outbox_events (id, tenant_id, venue_id, room, type, payload)
           VALUES ($1, $2, $3, $4, 'menu.published', $5::jsonb)`,
          [
            outboxEventId,
            actor.tenantId,
            menu.venue_id,
            `venue:${menu.venue_id}:menu`,
            JSON.stringify({ menuId: request.params.id, publishedAt: new Date().toISOString() }),
          ],
        );
        await client.query(
          `INSERT INTO audit_logs (id, tenant_id, actor_id, actor_type, action, entity, entity_id, ip)
           VALUES ($1, $2, $3, 'staff', 'menu.publish', 'menu', $4, $5)`,
          [uuidv7(), actor.tenantId, actor.userId, request.params.id, request.ip],
        );
        return menu.venue_id;
      });

      await invalidatePublicVenueCache(redis, pool, publishedVenueId);
      return { published: true as const, outboxEventId };
    },
  );

  typed.post(
    '/v1/admin/categories',
    {
      config: { auth: { kind: 'staff', permissions: [Permission.MENU_EDIT] } },
      schema: {
        tags: ['admin-catalog'],
        summary: 'Create a menu category',
        body: AdminCategoryCreateSchema,
        response: { 201: z.object({ id: UuidSchema }) },
      },
    },
    async (request, reply) => {
      const actor = requireStaff(request, { httpStatus: 401, message: 'Unauthorized' });
      const id = uuidv7();
      const catVenueId = await withTenantDb(pool, actor.tenantId, async (client) => {
        await client.query(
          `INSERT INTO menu_categories (id, tenant_id, menu_id, parent_id, name, icon, sort, visible)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
          [
            id,
            actor.tenantId,
            request.body.menuId,
            request.body.parentId ?? null,
            request.body.name,
            request.body.icon ?? null,
            request.body.sort,
            request.body.visible,
          ],
        );
        const mRes = await client.query<{ venue_id: string }>(
          `SELECT venue_id FROM menus WHERE id = $1 LIMIT 1`,
          [request.body.menuId],
        );
        return mRes.rows[0]?.venue_id;
      });
      if (catVenueId !== undefined) {
        await invalidatePublicVenueCache(redis, pool, catVenueId);
      }
      return reply.code(201).send({ id });
    },
  );

  typed.post(
    '/v1/admin/items',
    {
      config: { auth: { kind: 'staff', permissions: [Permission.MENU_EDIT] } },
      schema: {
        tags: ['admin-catalog'],
        summary: 'Create a menu item with translations and allergens',
        body: AdminItemCreateSchema,
        response: { 201: z.object({ id: UuidSchema }) },
      },
    },
    async (request, reply) => {
      const actor = requireStaff(request, { httpStatus: 401, message: 'Unauthorized' });
      const id = uuidv7();
      const body = request.body;

      await withTenantDb(pool, actor.tenantId, async (client) => {
        await client.query(
          `INSERT INTO menu_items (
             id, tenant_id, venue_id, category_id, sku, base_price_minor, currency,
             tax_class_id, station_id, prep_time_s, spice_level, calories,
             is_vegetarian, is_vegan, is_halal, is_kosher, is_gluten_free,
             requires_age_check, is_available, badges
           ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19, $20)`,
          [
            id,
            actor.tenantId,
            body.venueId,
            body.categoryId,
            body.sku ?? null,
            body.basePriceMinor,
            body.currency,
            body.taxClassId ?? null,
            body.stationId ?? null,
            body.prepTimeS,
            body.spiceLevel,
            body.calories ?? null,
            body.isVegetarian,
            body.isVegan,
            body.isHalal,
            body.isKosher,
            body.isGlutenFree,
            body.requiresAgeCheck,
            body.isAvailable,
            body.badges,
          ],
        );

        for (const tr of body.translations) {
          await client.query(
            `INSERT INTO item_translations (id, tenant_id, item_id, locale, name, description)
             VALUES ($1, $2, $3, $4, $5, $6)`,
            [uuidv7(), actor.tenantId, id, tr.locale, tr.name, tr.description],
          );
        }

        for (const al of body.allergens) {
          await client.query(
            `INSERT INTO item_allergens (id, tenant_id, item_id, allergen_code, level)
             VALUES ($1, $2, $3, $4, $5)`,
            [uuidv7(), actor.tenantId, id, al.allergenCode, al.level],
          );
        }

        await client.query(
          `INSERT INTO audit_logs (id, tenant_id, actor_id, actor_type, action, entity, entity_id, after_json, ip)
           VALUES ($1, $2, $3, 'staff', 'item.create', 'menu_item', $4, $5::jsonb, $6)`,
          [
            uuidv7(),
            actor.tenantId,
            actor.userId,
            id,
            JSON.stringify({ basePriceMinor: body.basePriceMinor, translations: body.translations }),
            request.ip,
          ],
        );
      });

      await invalidatePublicVenueCache(redis, pool, body.venueId);
      return reply.code(201).send({ id });
    },
  );

  typed.patch(
    '/v1/admin/items/:id',
    {
      config: { auth: { kind: 'staff', permissions: [Permission.MENU_EDIT] } },
      schema: {
        tags: ['admin-catalog'],
        summary: 'Update a menu item',
        params: z.object({ id: UuidSchema }),
        body: AdminItemPatchSchema,
        response: { 200: z.object({ updated: z.literal(true) }) },
      },
    },
    async (request) => {
      const actor = requireStaff(request, { httpStatus: 401, message: 'Unauthorized' });
      const b = request.body;

      const updatedVenueId = await withTenantDb(pool, actor.tenantId, async (client) => {
        const res = await client.query<{ id: string; venue_id: string }>(
          `UPDATE menu_items SET
             category_id = COALESCE($2, category_id),
             base_price_minor = COALESCE($3, base_price_minor),
             spice_level = COALESCE($4, spice_level),
             is_vegetarian = COALESCE($5, is_vegetarian),
             is_vegan = COALESCE($6, is_vegan),
             is_halal = COALESCE($7, is_halal),
             is_gluten_free = COALESCE($8, is_gluten_free),
             is_available = COALESCE($9, is_available),
             updated_at = NOW()
           WHERE id = $1 AND deleted_at IS NULL
           RETURNING id, venue_id`,
          [
            request.params.id,
            b.categoryId ?? null,
            b.basePriceMinor ?? null,
            b.spiceLevel ?? null,
            b.isVegetarian ?? null,
            b.isVegan ?? null,
            b.isHalal ?? null,
            b.isGlutenFree ?? null,
            b.isAvailable ?? null,
          ],
        );
        const row = res.rows[0];
        if (row === undefined) {
          throw new AppError({
            code: ErrorCode.RESOURCE_NOT_FOUND,
            httpStatus: 404,
            message: 'Menu item not found',
          });
        }

        if (b.translations !== undefined) {
          for (const tr of b.translations) {
            await client.query(
              `INSERT INTO item_translations (id, tenant_id, item_id, locale, name, description)
               VALUES ($1, $2, $3, $4, $5, $6)
               ON CONFLICT (item_id, locale) DO UPDATE SET name = EXCLUDED.name, description = EXCLUDED.description, updated_at = NOW()`,
              [uuidv7(), actor.tenantId, request.params.id, tr.locale, tr.name, tr.description],
            );
          }
        }
        return row.venue_id;
      });

      await invalidatePublicVenueCache(redis, pool, updatedVenueId);
      return { updated: true as const };
    },
  );

  typed.delete(
    '/v1/admin/items/:id',
    {
      config: { auth: { kind: 'staff', permissions: [Permission.MENU_EDIT] } },
      schema: {
        tags: ['admin-catalog'],
        summary: 'Soft-delete a menu item',
        params: z.object({ id: UuidSchema }),
        response: { 200: z.object({ deleted: z.literal(true) }) },
      },
    },
    async (request) => {
      const actor = requireStaff(request, { httpStatus: 401, message: 'Unauthorized' });
      const deletedVenueId = await withTenantDb(pool, actor.tenantId, async (client) => {
        const res = await client.query<{ venue_id: string }>(
          `UPDATE menu_items SET deleted_at = NOW(), updated_at = NOW() WHERE id = $1 AND deleted_at IS NULL RETURNING venue_id`,
          [request.params.id],
        );
        const row = res.rows[0];
        if (row === undefined) {
          throw new AppError({
            code: ErrorCode.RESOURCE_NOT_FOUND,
            httpStatus: 404,
            message: 'Menu item not found',
          });
        }
        return row.venue_id;
      });
      await invalidatePublicVenueCache(redis, pool, deletedVenueId);
      return { deleted: true as const };
    },
  );

  typed.patch(
    '/v1/admin/items/:id/availability',
    {
      config: { auth: { kind: 'staff_or_device', permissions: [Permission.ITEM_86] } },
      schema: {
        tags: ['admin-catalog'],
        summary: 'Instant 86 toggle for menu item availability (writes outbox event)',
        params: z.object({ id: UuidSchema }),
        body: AdminAvailabilityPatchSchema,
        response: {
          200: z.object({
            itemId: UuidSchema,
            isAvailable: z.boolean(),
            outboxEventId: UuidSchema,
          }),
        },
      },
    },
    async (request) => {
      const actor = requireActor(request);

      const outboxEventId = uuidv7();
      const itemVenueId = await withTenantDb(pool, actor.tenantId, async (client) => {
        const res = await client.query<{ venue_id: string }>(
          `UPDATE menu_items
           SET is_available = $2, updated_at = NOW()
           WHERE id = $1 AND deleted_at IS NULL
           RETURNING venue_id`,
          [request.params.id, request.body.isAvailable],
        );
        const item = res.rows[0];
        if (item === undefined) {
          throw new AppError({
            code: ErrorCode.RESOURCE_NOT_FOUND,
            httpStatus: 404,
            message: 'Menu item not found',
          });
        }

        await client.query(
          `INSERT INTO outbox_events (id, tenant_id, venue_id, room, type, payload)
           VALUES ($1, $2, $3, $4, 'menu.availability_changed', $5::jsonb)`,
          [
            outboxEventId,
            actor.tenantId,
            item.venue_id,
            `venue:${item.venue_id}:menu`,
            JSON.stringify({ itemId: request.params.id, isAvailable: request.body.isAvailable }),
          ],
        );

        await client.query(
          `INSERT INTO audit_logs (id, tenant_id, actor_id, actor_type, action, entity, entity_id, after_json, ip)
           VALUES ($1, $2, $3, $4, 'item.86_toggle', 'menu_item', $5, $6::jsonb, $7)`,
          [
            uuidv7(),
            actor.tenantId,
            actor.kind === 'staff' ? actor.userId : actor.deviceId,
            actor.kind,
            request.params.id,
            JSON.stringify({ isAvailable: request.body.isAvailable }),
            request.ip,
          ],
        );
        return item.venue_id;
      });

      await invalidatePublicVenueCache(redis, pool, itemVenueId);
      return {
        itemId: request.params.id,
        isAvailable: request.body.isAvailable,
        outboxEventId,
      };
    },
  );

  typed.post(
    '/v1/admin/media/upload-intent',
    {
      config: { auth: { kind: 'staff', permissions: [Permission.MENU_EDIT] } },
      schema: {
        tags: ['admin-catalog'],
        summary: 'Create media metadata & presigned upload target (max 8 MB) with AVIF/WebP derivatives',
        body: AdminMediaUploadIntentSchema,
        response: {
          201: z.object({
            mediaId: UuidSchema,
            storageKey: z.string(),
            maxBytes: z.number().int(),
            altText: z.string().nullable(),
            derivatives: z.array(
              z.object({
                size: z.enum(['sm', 'md', 'lg']),
                width: z.number().int().positive(),
                format: z.enum(['avif', 'webp']),
                storageKey: z.string(),
              }),
            ),
          }),
        },
      },
    },
    async (request, reply) => {
      const actor = requireStaff(request, { httpStatus: 401, message: 'Unauthorized' });
      const mediaId = uuidv7();
      const safeName = request.body.filename.replace(/[^a-zA-Z0-9._-]/g, '_');
      const storageKey = `uploads/${actor.tenantId}/${mediaId}-${safeName}`;
      const baseKey = storageKey.replace(/\.[^.]+$/, '');
      const sizes = [
        { size: 'sm' as const, width: 320 },
        { size: 'md' as const, width: 640 },
        { size: 'lg' as const, width: 1200 },
      ];
      const derivatives = sizes.flatMap((s) =>
        (['avif', 'webp'] as const).map((format) => ({
          size: s.size,
          width: s.width,
          format,
          storageKey: `${baseKey}-${s.width}w.${format}`,
        })),
      );

      await withTenantDb(pool, actor.tenantId, async (client) => {
        await client.query(
          `INSERT INTO media (id, tenant_id, storage_key, mime, w, h, variants)
           VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb)`,
          [
            mediaId,
            actor.tenantId,
            storageKey,
            request.body.mime,
            request.body.width ?? null,
            request.body.height ?? null,
            JSON.stringify({
              altText: request.body.altText ?? null,
              derivatives,
            }),
          ],
        );
      });

      return reply.code(201).send({
        mediaId,
        storageKey,
        maxBytes: 8 * 1024 * 1024,
        altText: request.body.altText ?? null,
        derivatives,
      });
    },
  );

  typed.get(
    '/v1/admin/catalog/export',
    {
      config: { auth: { kind: 'staff', permissions: [Permission.MENU_EDIT] } },
      schema: {
        tags: ['admin-catalog'],
        summary: 'Export menu items as CSV',
        querystring: VenueQuerySchema,
      },
    },
    async (request, reply) => {
      const actor = requireActor(request);

      const rows = await withTenantDb(pool, actor.tenantId, async (client) => {
        let targetVenueId = request.query.venueId ?? actor.venueId;
        if (targetVenueId === null) {
          const vRes = await client.query<{ id: string }>(
            `SELECT id FROM venues ORDER BY created_at ASC LIMIT 1`,
          );
          targetVenueId = vRes.rows[0]?.id ?? null;
        }
        if (targetVenueId === null) {
          return [];
        }
        const venueExists = await client.query<{ id: string }>(
          `SELECT id FROM venues WHERE id = $1 LIMIT 1`,
          [targetVenueId],
        );
        if (venueExists.rows[0] === undefined) {
          throw new AppError({
            code: ErrorCode.RESOURCE_NOT_FOUND,
            httpStatus: 404,
            message: 'Venue not found',
          });
        }
        const res = await client.query<{
          sku: string | null;
          name: string;
          base_price_minor: string;
          currency: string;
          is_vegetarian: boolean;
          is_available: boolean;
        }>(
          `SELECT mi.sku, COALESCE(it.name, 'Unnamed') AS name, mi.base_price_minor::text,
                  mi.currency, mi.is_vegetarian, mi.is_available
           FROM menu_items mi
           LEFT JOIN item_translations it ON it.item_id = mi.id AND it.locale = 'en'
           WHERE mi.venue_id = $1 AND mi.deleted_at IS NULL
           ORDER BY mi.sort ASC`,
          [targetVenueId],
        );
        return res.rows;
      });

      const header = 'sku,name,base_price_minor,currency,is_vegetarian,is_available';
      const lines = rows.map((r) =>
        [
          escapeCsvField(r.sku),
          escapeCsvField(r.name),
          escapeCsvField(r.base_price_minor),
          escapeCsvField(r.currency.trim()),
          escapeCsvField(r.is_vegetarian),
          escapeCsvField(r.is_available),
        ].join(','),
      );
      return reply
        .header('content-type', 'text/csv; charset=utf-8')
        .send([header, ...lines].join('\n'));
    },
  );

  typed.post(
    '/v1/admin/catalog/import',
    {
      config: { auth: { kind: 'staff', permissions: [Permission.MENU_EDIT] } },
      schema: {
        tags: ['admin-catalog'],
        summary: 'Import or update menu items from CSV (sku,name,base_price_minor,currency,is_vegetarian,is_available)',
        body: z.object({
          venueId: UuidSchema.optional(),
          categoryId: UuidSchema.optional(),
          csv: z.string().min(5).max(80_000),
        }),
        response: {
          200: z.object({
            venueId: UuidSchema,
            createdCount: z.number().int().nonnegative(),
            updatedCount: z.number().int().nonnegative(),
          }),
        },
      },
    },
    async (request) => {
      const actor = requireStaff(request, { httpStatus: 401, message: 'Unauthorized' });
      const parsed = parseCsvRows(request.body.csv);
      if (parsed.length < 2) {
        throw new AppError({
          code: ErrorCode.VALIDATION_ERROR,
          httpStatus: 400,
          message: 'CSV must contain a header row and at least one item row',
        });
      }

      const headers = (parsed[0] ?? []).map((h) => h.toLowerCase());
      const col = (name: string) => headers.indexOf(name);
      const nameIdx = col('name');
      const priceIdx = col('base_price_minor');
      if (nameIdx < 0 || priceIdx < 0) {
        throw new AppError({
          code: ErrorCode.VALIDATION_ERROR,
          httpStatus: 400,
          message: 'CSV header must include name and base_price_minor columns',
        });
      }
      const skuIdx = col('sku');
      const currencyIdx = col('currency');
      const vegIdx = col('is_vegetarian');
      const availIdx = col('is_available');

      const result = await withTenantDb(pool, actor.tenantId, async (client) => {
        if (
          actor.venueId !== null &&
          request.body.venueId !== undefined &&
          actor.venueId !== request.body.venueId
        ) {
          throw new AppError({ code: ErrorCode.AUTH_FORBIDDEN, httpStatus: 403, message: 'Forbidden venue scope' });
        }
        let targetVenueId = request.body.venueId ?? actor.venueId;
        if (targetVenueId === null) {
          const vRes = await client.query<{ id: string }>(
            `SELECT id FROM venues ORDER BY created_at ASC LIMIT 1`,
          );
          targetVenueId = vRes.rows[0]?.id ?? null;
        }
        if (targetVenueId === null) {
          throw new AppError({ code: ErrorCode.RESOURCE_NOT_FOUND, httpStatus: 404, message: 'Venue not found' });
        }
        const vInfo = await client.query<{ id: string; currency: string }>(
          `SELECT id, currency FROM venues WHERE id = $1 LIMIT 1`,
          [targetVenueId],
        );
        const venue = vInfo.rows[0];
        if (venue === undefined) {
          throw new AppError({ code: ErrorCode.RESOURCE_NOT_FOUND, httpStatus: 404, message: 'Venue not found' });
        }

        let targetCategoryId = request.body.categoryId ?? null;
        if (targetCategoryId === null) {
          const catRes = await client.query<{ id: string }>(
            `SELECT mc.id
             FROM menu_categories mc
             JOIN menus m ON m.id = mc.menu_id
             WHERE m.venue_id = $1 AND mc.deleted_at IS NULL AND m.deleted_at IS NULL
             ORDER BY m.sort ASC, mc.sort ASC
             LIMIT 1`,
            [targetVenueId],
          );
          targetCategoryId = catRes.rows[0]?.id ?? null;
        }
        if (targetCategoryId === null) {
          throw new AppError({
            code: ErrorCode.VALIDATION_ERROR,
            httpStatus: 400,
            message: 'Venue has no active menu category for CSV import',
          });
        }

        let createdCount = 0;
        let updatedCount = 0;

        for (let rIdx = 1; rIdx < parsed.length; rIdx += 1) {
          const cells = parsed[rIdx] ?? [];
          const rawName = (cells[nameIdx] ?? '').replace(/^[=+\-@]+/, '').trim();
          const priceRaw = cells[priceIdx] ?? '';
          const basePriceMinor = Number(priceRaw);
          if (rawName.length === 0 || !Number.isInteger(basePriceMinor) || basePriceMinor < 0) {
            throw new AppError({
              code: ErrorCode.VALIDATION_ERROR,
              httpStatus: 400,
              message: `Invalid CSV item at row ${rIdx + 1}`,
            });
          }

          const rawSku = skuIdx >= 0 ? (cells[skuIdx] ?? '').trim() : '';
          const sku = rawSku.length > 0 ? rawSku : null;
          const currency =
            currencyIdx >= 0 && (cells[currencyIdx] ?? '').trim().length === 3
              ? (cells[currencyIdx] ?? '').trim().toUpperCase()
              : venue.currency.trim();
          const isVegetarian = parseBooleanCell(vegIdx >= 0 ? cells[vegIdx] : undefined, true);
          const isAvailable = parseBooleanCell(availIdx >= 0 ? cells[availIdx] : undefined, true);

          let existingItemId: string | undefined;
          if (sku !== null) {
            const exRes = await client.query<{ id: string }>(
              `SELECT id FROM menu_items WHERE venue_id = $1 AND sku = $2 AND deleted_at IS NULL LIMIT 1`,
              [targetVenueId, sku],
            );
            existingItemId = exRes.rows[0]?.id;
          }

          if (existingItemId !== undefined) {
            await client.query(
              `UPDATE menu_items
               SET base_price_minor = $2, currency = $3, is_vegetarian = $4, is_available = $5, updated_at = NOW()
               WHERE id = $1`,
              [existingItemId, basePriceMinor, currency, isVegetarian, isAvailable],
            );
            const trUpd = await client.query(
              `UPDATE item_translations SET name = $2 WHERE item_id = $1 AND locale = 'en'`,
              [existingItemId, rawName],
            );
            if ((trUpd.rowCount ?? 0) === 0) {
              await client.query(
                `INSERT INTO item_translations (id, tenant_id, item_id, locale, name, description)
                 VALUES ($1, $2, $3, 'en', $4, '')`,
                [uuidv7(), actor.tenantId, existingItemId, rawName],
              );
            }
            updatedCount += 1;
          } else {
            const newId = uuidv7();
            await client.query(
              `INSERT INTO menu_items (
                 id, tenant_id, venue_id, category_id, sku, base_price_minor, currency,
                 is_vegetarian, is_available
               ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
              [
                newId,
                actor.tenantId,
                targetVenueId,
                targetCategoryId,
                sku,
                basePriceMinor,
                currency,
                isVegetarian,
                isAvailable,
              ],
            );
            await client.query(
              `INSERT INTO item_translations (id, tenant_id, item_id, locale, name, description)
               VALUES ($1, $2, $3, 'en', $4, '')`,
              [uuidv7(), actor.tenantId, newId, rawName],
            );
            createdCount += 1;
          }
        }

        await client.query(
          `INSERT INTO audit_logs (id, tenant_id, actor_id, actor_type, action, entity, entity_id, after_json, ip)
           VALUES ($1, $2, $3, 'staff', 'catalog.import', 'venue', $4, $5::jsonb, $6)`,
          [
            uuidv7(),
            actor.tenantId,
            actor.userId,
            targetVenueId,
            JSON.stringify({ createdCount, updatedCount }),
            request.ip,
          ],
        );

        return { venueId: targetVenueId, createdCount, updatedCount };
      });

      await invalidatePublicVenueCache(redis, pool, result.venueId);
      return result;
    },
  );
}
