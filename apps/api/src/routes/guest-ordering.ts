import type { FastifyInstance } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import type pg from 'pg';
import { z } from 'zod';
import {
  AppError,
  computeLineTaxBreakdown,
  computeUnitPriceWithModifiers,
  ErrorCode,
  formatOrderNumber,
  OrderStatusSchema,
  resolveTranslation,
  transitionOrder,
  transitionTableSession,
  UuidSchema,
  uuidv7,
  validateModifierSelections,
  type AttachedModifierGroup,
  type CartItemUpsertInput,
  type CartValidationIssue,
  type GuestActor,
  type OrderSummary,
  type PriceableModifier,
  type TableStatus,
} from '@tableflow/shared';
import { GuestCartStateResponseSchema, GuestCartValidateResponseSchema, GuestOrderCreateSchema, OrderSummarySchema } from '@tableflow/shared';
import { withTenantDb } from '@tableflow/db';
import { requireGuest } from '../plugins/auth.js';
import { firePendingOrderItems } from './staff-orders.js';

interface LoadedCartLine {
  readonly cartItemId: string;
  readonly participantId: string;
  readonly addedByName: string;
  readonly itemId: string;
  readonly variantId: string | null;
  readonly modifierIds: readonly string[];
  readonly qty: number;
  readonly notes: string | null;
}

interface CatalogItemRow {
  readonly id: string;
  readonly base_price_minor: string;
  readonly currency: string;
  readonly prep_time_s: number;
  readonly station_id: string | null;
  readonly tax_rate_bps: number | null;
  readonly inclusive_override: boolean | null;
  readonly requires_age_check: boolean;
  readonly is_available: boolean;
  readonly stock_mode: string;
  readonly stock_count: number | null;
  readonly max_per_order: number | null;
  readonly deleted_at: Date | null;
}

interface ResolvedCartComputation {
  readonly cartId: string;
  readonly cartVersion: number;
  readonly currency: string;
  readonly taxMode: 'inclusive' | 'exclusive';
  readonly sessionLocale: string;
  readonly sessionDefaultLocale: string;
  readonly sessionStatus: string;
  readonly tableStatus: TableStatus;
  readonly maxOpenOrdersPerSession: number;
  readonly orderCooldownS: number;
  readonly lines: Array<{
    readonly cartItemId: string;
    readonly participantId: string;
    readonly addedByName: string;
    readonly itemId: string;
    readonly name: string;
    readonly variantId: string | null;
    readonly variantName: string | null;
    readonly qty: number;
    readonly unitPriceMinor: number;
    readonly lineTotalMinor: number;
    readonly taxRateBps: number;
    readonly taxInclusive: boolean;
    readonly requiresAgeCheck: boolean;
    readonly isAvailable: boolean;
    readonly stationId: string | null;
    readonly prepTimeS: number;
    readonly allergens: readonly string[];
    readonly notes: string | null;
    readonly modifiers: Array<{
      readonly id: string;
      readonly name: string;
      readonly priceDeltaMinor: number;
      readonly isAvailable: boolean;
    }>;
  }>;
  readonly issues: CartValidationIssue[];
  readonly unavailableCartItemIds: string[];
  readonly availableCartItemIds: string[];
  readonly pricing: {
    readonly subtotalMinor: number;
    readonly taxMinor: number;
    readonly totalMinor: number;
    readonly requiresAgeCheck: boolean;
  };
}

async function ensureActiveCart(
  client: pg.PoolClient,
  tenantId: string,
  sessionId: string,
): Promise<{ readonly id: string; readonly version: number }> {
  const existing = await client.query<{ id: string; version: number }>(
    `SELECT id, version FROM carts WHERE session_id = $1 AND state = 'active' LIMIT 1 FOR UPDATE`,
    [sessionId],
  );
  const found = existing.rows[0];
  if (found !== undefined) {
    return found;
  }
  const cartId = uuidv7();
  await client.query(
    `INSERT INTO carts (id, tenant_id, session_id, version, state) VALUES ($1, $2, $3, 1, 'active')`,
    [cartId, tenantId, sessionId],
  );
  return { id: cartId, version: 1 };
}

async function computeCartState(
  client: pg.PoolClient,
  guest: GuestActor,
  overrideItems?: readonly CartItemUpsertInput[],
): Promise<ResolvedCartComputation> {
  const [sessionRes, cart] = await Promise.all([
    client.query<{
      status: string;
      locale: string;
      table_status: TableStatus;
      default_locale: string;
      currency: string;
      tax_mode: 'inclusive' | 'exclusive';
      max_open_orders_per_session: number;
      order_cooldown_s: number;
    }>(
      `SELECT ts.status, ts.locale, t.status AS table_status,
              v.default_locale, v.currency,
              COALESCE(vs.tax_mode, 'exclusive') AS tax_mode,
              COALESCE(vs.max_open_orders_per_session, 10) AS max_open_orders_per_session,
              COALESCE(vs.order_cooldown_s, 15) AS order_cooldown_s
       FROM table_sessions ts
       JOIN tables t ON t.id = ts.table_id
       JOIN venues v ON v.id = ts.venue_id
       LEFT JOIN venue_settings vs ON vs.venue_id = v.id
       WHERE ts.id = $1
       LIMIT 1`,
      [guest.sessionId],
    ),
    ensureActiveCart(client, guest.tenantId, guest.sessionId),
  ]);

  const sess = sessionRes.rows[0];
  if (sess === undefined) {
    throw new AppError({
      code: ErrorCode.RESOURCE_NOT_FOUND,
      httpStatus: 404,
      message: 'Session not found',
    });
  }

  const cartRowsRes = await client.query<{
    id: string;
    participant_id: string;
    display_name: string;
    item_id: string;
    variant_id: string | null;
    qty: number;
    modifier_ids: string[];
    notes: string | null;
  }>(
    `SELECT ci.id, ci.participant_id, COALESCE(sp.display_name, 'Guest') AS display_name,
            ci.item_id, ci.variant_id, ci.qty, ci.modifier_ids, ci.notes
     FROM cart_items ci
     LEFT JOIN session_participants sp ON sp.id = ci.participant_id
     WHERE ci.cart_id = $1
     ORDER BY ci.created_at ASC, ci.id ASC`,
    [cart.id],
  );

  let rawLines: LoadedCartLine[];
  if (cartRowsRes.rows.length > 0 || overrideItems === undefined || overrideItems.length === 0) {
    rawLines = cartRowsRes.rows.map((r) => ({
      cartItemId: r.id,
      participantId: r.participant_id,
      addedByName: r.display_name,
      itemId: r.item_id,
      variantId: r.variant_id,
      modifierIds: r.modifier_ids,
      qty: r.qty,
      notes: r.notes,
    }));
  } else {
    rawLines = overrideItems.map((item) => ({
      cartItemId: uuidv7(),
      participantId: guest.participantId,
      addedByName: guest.displayName,
      itemId: item.itemId,
      variantId: item.variantId ?? null,
      modifierIds: item.modifierIds,
      qty: item.qty,
      notes: item.notes ?? null,
    }));
  }

  const itemIds = [...new Set(rawLines.map((l) => l.itemId))];
  const taxMode = sess.tax_mode === 'inclusive' ? 'inclusive' : 'exclusive';
  const currency = sess.currency.trim();

  if (itemIds.length === 0) {
    return {
      cartId: cart.id,
      cartVersion: cart.version,
      currency,
      taxMode,
      sessionLocale: sess.locale,
      sessionDefaultLocale: sess.default_locale,
      sessionStatus: sess.status,
      tableStatus: sess.table_status,
      maxOpenOrdersPerSession: sess.max_open_orders_per_session,
      orderCooldownS: sess.order_cooldown_s,
      lines: [],
      issues: [],
      unavailableCartItemIds: [],
      availableCartItemIds: [],
      pricing: { subtotalMinor: 0, taxMinor: 0, totalMinor: 0, requiresAgeCheck: false },
    };
  }

  const [itemsRes, transRes, variantsRes, groupsRes, modsRes, allergensRes] = await Promise.all([
    client.query<CatalogItemRow>(
      `SELECT mi.id, mi.base_price_minor::text, mi.currency, mi.prep_time_s, mi.station_id,
              tc.rate_bps AS tax_rate_bps, tc.inclusive_override,
              mi.requires_age_check, mi.is_available, mi.stock_mode, mi.stock_count,
              mi.max_per_order, mi.deleted_at
       FROM menu_items mi
       LEFT JOIN tax_classes tc ON tc.id = mi.tax_class_id
       WHERE mi.venue_id = $1 AND mi.id = ANY($2::uuid[])`,
      [guest.venueId, itemIds],
    ),
    client.query<{ item_id: string; locale: string; name: string; description: string }>(
      `SELECT item_id, locale, name, description FROM item_translations WHERE item_id = ANY($1::uuid[])`,
      [itemIds],
    ),
    client.query<{
      id: string;
      item_id: string;
      name: string;
      price_delta_minor: string | null;
      absolute_price_minor: string | null;
    }>(
      `SELECT id, item_id, name, price_delta_minor::text, absolute_price_minor::text
       FROM item_variants WHERE item_id = ANY($1::uuid[])`,
      [itemIds],
    ),
    client.query<{
      item_id: string;
      group_id: string;
      name: string;
      min_select: number;
      max_select: number;
      required: boolean;
    }>(
      `SELECT img.item_id, mg.id AS group_id, mg.name, mg.min_select, mg.max_select, mg.required
       FROM item_modifier_groups img
       JOIN modifier_groups mg ON mg.id = img.group_id
       WHERE img.item_id = ANY($1::uuid[])
       ORDER BY img.sort ASC`,
      [itemIds],
    ),
    client.query<{
      id: string;
      group_id: string;
      name: string;
      price_delta_minor: string;
      is_available: boolean;
      allergen_overrides: string[];
    }>(
      `SELECT m.id, m.group_id, m.name, m.price_delta_minor::text, m.is_available, m.allergen_overrides
       FROM modifiers m
       JOIN modifier_groups mg ON mg.id = m.group_id
       WHERE mg.venue_id = $1
       ORDER BY m.sort ASC`,
      [guest.venueId],
    ),
    client.query<{ item_id: string; allergen_code: string }>(
      `SELECT item_id, allergen_code FROM item_allergens WHERE item_id = ANY($1::uuid[])`,
      [itemIds],
    ),
  ]);

  const itemById = new Map(itemsRes.rows.map((r) => [r.id, r]));
  const transByItem = new Map<string, Array<{ locale: string; name: string; description: string }>>();
  for (const t of transRes.rows) {
    const arr = transByItem.get(t.item_id) ?? [];
    arr.push({ locale: t.locale, name: t.name, description: t.description });
    transByItem.set(t.item_id, arr);
  }

  const variantsById = new Map(variantsRes.rows.map((v) => [v.id, v]));
  const modsByGroup = new Map<string, Array<PriceableModifier & { allergenOverrides: string[] }>>();
  for (const m of modsRes.rows) {
    const arr = modsByGroup.get(m.group_id) ?? [];
    arr.push({
      id: m.id,
      groupId: m.group_id,
      name: m.name,
      priceDeltaMinor: Number(m.price_delta_minor),
      isAvailable: m.is_available,
      allergenOverrides: m.allergen_overrides,
    });
    modsByGroup.set(m.group_id, arr);
  }

  const groupsByItem = new Map<string, AttachedModifierGroup[]>();
  for (const g of groupsRes.rows) {
    const arr = groupsByItem.get(g.item_id) ?? [];
    arr.push({
      id: g.group_id,
      name: g.name,
      minSelect: g.min_select,
      maxSelect: g.max_select,
      required: g.required,
      modifiers: modsByGroup.get(g.group_id) ?? [],
    });
    groupsByItem.set(g.item_id, arr);
  }

  const allergensByItem = new Map<string, Set<string>>();
  for (const a of allergensRes.rows) {
    const set = allergensByItem.get(a.item_id) ?? new Set<string>();
    set.add(a.allergen_code);
    allergensByItem.set(a.item_id, set);
  }

  const modOverridesById = new Map<string, string[]>();
  for (const m of modsRes.rows) {
    modOverridesById.set(m.id, m.allergen_overrides);
  }

  const qtyByItemTotal = new Map<string, number>();
  for (const line of rawLines) {
    qtyByItemTotal.set(line.itemId, (qtyByItemTotal.get(line.itemId) ?? 0) + line.qty);
  }

  const issues: CartValidationIssue[] = [];
  const unavailableCartItemIds: string[] = [];
  const availableCartItemIds: string[] = [];
  const computedLines: ResolvedCartComputation['lines'] = [];

  let subtotalMinor = 0;
  let taxMinor = 0;
  let totalMinor = 0;
  let requiresAgeCheck = false;

  if (!['open', 'ordering', 'paying'].includes(sess.status) || sess.table_status === 'blocked' || sess.table_status === 'dirty') {
    issues.push({
      code: 'table_closed',
      message: 'This table session is no longer accepting orders.',
    });
  }

  for (const line of rawLines) {
    const item = itemById.get(line.itemId);
    const trans = resolveTranslation(
      transByItem.get(line.itemId) ?? [],
      sess.locale,
      sess.default_locale,
    );
    const displayName = trans.name.length > 0 ? trans.name : 'Menu Item';

    if (item === undefined || item.deleted_at !== null || !item.is_available) {
      issues.push({
        code: 'unavailable',
        cartItemId: line.cartItemId,
        itemId: line.itemId,
        itemName: displayName,
        availableStock: 0,
        message: `${displayName} is currently unavailable (86'd).`,
      });
      unavailableCartItemIds.push(line.cartItemId);
      continue;
    }

    const totalItemQty = qtyByItemTotal.get(line.itemId) ?? line.qty;
    if (item.stock_mode === 'finite') {
      const avail = item.stock_count ?? 0;
      if (avail <= 0) {
        issues.push({
          code: 'out_of_stock',
          cartItemId: line.cartItemId,
          itemId: line.itemId,
          itemName: displayName,
          availableStock: 0,
          message: `${displayName} just sold out.`,
        });
        unavailableCartItemIds.push(line.cartItemId);
        continue;
      }
      if (totalItemQty > avail) {
        issues.push({
          code: 'insufficient_stock',
          cartItemId: line.cartItemId,
          itemId: line.itemId,
          itemName: displayName,
          availableStock: avail,
          message: `Only ${avail} portion(s) of ${displayName} remaining.`,
        });
        unavailableCartItemIds.push(line.cartItemId);
        continue;
      }
    }

    if (item.max_per_order !== null && line.qty > item.max_per_order) {
      issues.push({
        code: 'max_per_order_exceeded',
        cartItemId: line.cartItemId,
        itemId: line.itemId,
        itemName: displayName,
        message: `Maximum ${item.max_per_order} per order for ${displayName}.`,
      });
      unavailableCartItemIds.push(line.cartItemId);
      continue;
    }

    const variant = line.variantId !== null ? variantsById.get(line.variantId) : undefined;
    const modCheck = validateModifierSelections(
      groupsByItem.get(line.itemId) ?? [],
      line.modifierIds,
      line.itemId,
      displayName,
    );
    if (!modCheck.valid) {
      for (const issue of modCheck.issues) {
        issues.push({ ...issue, cartItemId: line.cartItemId });
      }
      unavailableCartItemIds.push(line.cartItemId);
      continue;
    }

    const unitPriceMinor = computeUnitPriceWithModifiers(
      Number(item.base_price_minor),
      variant !== undefined
        ? {
            priceDeltaMinor: variant.price_delta_minor !== null ? Number(variant.price_delta_minor) : null,
            absolutePriceMinor:
              variant.absolute_price_minor !== null ? Number(variant.absolute_price_minor) : null,
          }
        : null,
      modCheck.selectedModifiers,
    );
    const lineTotalMinor = unitPriceMinor * line.qty;
    const taxRateBps = item.tax_rate_bps ?? 0;
    const taxInclusive = item.inclusive_override ?? (taxMode === 'inclusive');
    const breakdown = computeLineTaxBreakdown(lineTotalMinor, taxRateBps, taxInclusive);

    subtotalMinor += breakdown.netMinor;
    taxMinor += breakdown.taxMinor;
    totalMinor += breakdown.grossMinor;
    if (item.requires_age_check) {
      requiresAgeCheck = true;
    }

    const combinedAllergens = new Set(allergensByItem.get(line.itemId) ?? []);
    for (const mod of modCheck.selectedModifiers) {
      for (const ov of modOverridesById.get(mod.id) ?? []) {
        combinedAllergens.add(ov);
      }
    }

    availableCartItemIds.push(line.cartItemId);
    computedLines.push({
      cartItemId: line.cartItemId,
      participantId: line.participantId,
      addedByName: line.addedByName,
      itemId: line.itemId,
      name: displayName,
      variantId: line.variantId,
      variantName: variant?.name ?? null,
      qty: line.qty,
      unitPriceMinor,
      lineTotalMinor,
      taxRateBps,
      taxInclusive,
      requiresAgeCheck: item.requires_age_check,
      isAvailable: item.is_available,
      stationId: item.station_id,
      prepTimeS: item.prep_time_s,
      allergens: [...combinedAllergens].sort(),
      notes: line.notes,
      modifiers: modCheck.selectedModifiers.map((m) => ({
        id: m.id,
        name: m.name,
        priceDeltaMinor: m.priceDeltaMinor,
        isAvailable: m.isAvailable,
      })),
    });
  }

  return {
    cartId: cart.id,
    cartVersion: cart.version,
    currency,
    taxMode,
    sessionLocale: sess.locale,
    sessionDefaultLocale: sess.default_locale,
    sessionStatus: sess.status,
    tableStatus: sess.table_status,
    maxOpenOrdersPerSession: sess.max_open_orders_per_session,
    orderCooldownS: sess.order_cooldown_s,
    lines: computedLines,
    issues,
    unavailableCartItemIds,
    availableCartItemIds,
    pricing: { subtotalMinor, taxMinor, totalMinor, requiresAgeCheck },
  };
}

async function loadSessionOrders(
  client: pg.PoolClient,
  sessionId: string,
): Promise<OrderSummary[]> {
  const ordersRes = await client.query<{
    id: string;
    number: string;
    round_no: number;
    status: z.infer<typeof OrderSummarySchema>['status'];
    currency: string;
    placed_at: Date;
    confirmed_at: Date | null;
    rejected_reason: string | null;
  }>(
    `SELECT id, number, round_no, status, currency, placed_at, confirmed_at, rejected_reason
     FROM orders
     WHERE session_id = $1
     ORDER BY placed_at DESC, id DESC`,
    [sessionId],
  );
  if (ordersRes.rows.length === 0) {
    return [];
  }

  const orderIds = ordersRes.rows.map((o) => o.id);
  const [itemsRes, queueRes] = await Promise.all([
    client.query<{
      id: string;
      order_id: string;
      item_id: string;
      name_snapshot: string;
      variant_name: string | null;
      qty: number;
      unit_price_minor: string;
      line_total_minor: string;
      tax_rate_bps: number;
      tax_inclusive: boolean;
      status: z.infer<typeof OrderSummarySchema>['items'][number]['status'];
      requires_age_check: boolean;
      allergen_snapshot: string[];
      notes: string | null;
      station_id: string | null;
      prep_target_s: number;
    }>(
      `SELECT id, order_id, item_id, name_snapshot, variant_name, qty,
              unit_price_minor::text, line_total_minor::text, tax_rate_bps,
              tax_inclusive, status, requires_age_check, allergen_snapshot, notes,
              station_id, prep_target_s
       FROM order_items
       WHERE order_id = ANY($1::uuid[])
       ORDER BY created_at ASC, id ASC`,
      [orderIds],
    ),
    client.query<{ station_id: string | null; queued_count: number }>(
      `SELECT oi.station_id, COUNT(*)::int AS queued_count
       FROM order_items oi
       JOIN orders o ON o.id = oi.order_id
       WHERE o.venue_id = (SELECT venue_id FROM table_sessions WHERE id = $1 LIMIT 1)
         AND oi.status IN ('fired', 'preparing')
       GROUP BY oi.station_id`,
      [sessionId],
    ),
  ]);
  const loadByStation = new Map<string, number>();
  for (const q of queueRes.rows) {
    loadByStation.set(q.station_id ?? 'expo', q.queued_count);
  }

  const oiIds = itemsRes.rows.map((oi) => oi.id);
  const modsRes =
    oiIds.length > 0
      ? await client.query<{
          order_item_id: string;
          name_snapshot: string;
          price_delta_minor: string;
        }>(
          `SELECT order_item_id, name_snapshot, price_delta_minor::text
           FROM order_item_modifiers
           WHERE order_item_id = ANY($1::uuid[])`,
          [oiIds],
        )
      : { rows: [] };

  const modsByOi = new Map<string, Array<{ name: string; priceDeltaMinor: number }>>();
  for (const m of modsRes.rows) {
    const arr = modsByOi.get(m.order_item_id) ?? [];
    arr.push({ name: m.name_snapshot, priceDeltaMinor: Number(m.price_delta_minor) });
    modsByOi.set(m.order_item_id, arr);
  }

  const itemsByOrder = new Map<string, OrderSummary['items']>();
  const etaSecondsByOrder = new Map<string, number>();
  for (const oi of itemsRes.rows) {
    const arr = itemsByOrder.get(oi.order_id) ?? [];
    arr.push({
      id: oi.id,
      itemId: oi.item_id,
      name: oi.name_snapshot,
      variantName: oi.variant_name,
      qty: oi.qty,
      unitPriceMinor: Number(oi.unit_price_minor),
      lineTotalMinor: Number(oi.line_total_minor),
      taxRateBps: oi.tax_rate_bps,
      taxInclusive: oi.tax_inclusive,
      status: oi.status,
      requiresAgeCheck: oi.requires_age_check,
      allergens: oi.allergen_snapshot,
      notes: oi.notes,
      modifiers: modsByOi.get(oi.id) ?? [],
    });
    itemsByOrder.set(oi.order_id, arr);
    const stationBacklog = loadByStation.get(oi.station_id ?? 'expo') ?? 0;
    const itemEtaS = oi.prep_target_s + Math.min(20, stationBacklog) * 120;
    etaSecondsByOrder.set(
      oi.order_id,
      Math.max(etaSecondsByOrder.get(oi.order_id) ?? 0, itemEtaS),
    );
  }

  return ordersRes.rows.map((o) => {
    const items = itemsByOrder.get(o.id) ?? [];
    let subtotalMinor = 0;
    let taxMinor = 0;
    let totalMinor = 0;
    for (const it of items) {
      if (it.status === 'voided') {
        continue;
      }
      const b = computeLineTaxBreakdown(it.lineTotalMinor, it.taxRateBps, it.taxInclusive);
      subtotalMinor += b.netMinor;
      taxMinor += b.taxMinor;
      totalMinor += b.grossMinor;
    }
    const isActiveOrder = o.status === 'submitted' || o.status === 'confirmed' || o.status === 'in_progress';
    const rawEtaS = etaSecondsByOrder.get(o.id) ?? 600;
    return {
      id: o.id,
      number: o.number,
      roundNo: o.round_no,
      status: o.status,
      subtotalMinor,
      taxMinor,
      totalMinor,
      currency: o.currency.trim(),
      placedAt: o.placed_at.toISOString(),
      confirmedAt: o.confirmed_at?.toISOString() ?? null,
      rejectedReason: o.rejected_reason,
      canCancel: o.status === 'submitted',
      etaMinutes: isActiveOrder ? Math.max(1, Math.ceil(rawEtaS / 60)) : null,
      items,
    };
  });
}

export function registerGuestOrderingRoutes(app: FastifyInstance, pool: pg.Pool): void {
  const typed = app.withTypeProvider<ZodTypeProvider>();

  typed.get(
    '/v1/guest/cart',
    {
      config: { auth: { kind: 'guest' } },
      schema: {
        tags: ['guest-ordering'],
        summary: 'Get live shared table cart, server-computed pricing, and placed orders',
        response: { 200: GuestCartStateResponseSchema },
      },
    },
    async (request) => {
      const guest = requireGuest(request, 'Unauthorized');

      return withTenantDb(pool, guest.tenantId, async (client) => {
        const [computed, orders] = await Promise.all([
          computeCartState(client, guest),
          loadSessionOrders(client, guest.sessionId),
        ]);
        return {
          cartId: computed.cartId,
          version: computed.cartVersion,
          currency: computed.currency,
          taxMode: computed.taxMode,
          items: computed.lines.map((l) => ({
            id: l.cartItemId,
            participantId: l.participantId,
            addedByName: l.addedByName,
            itemId: l.itemId,
            name: l.name,
            variantId: l.variantId,
            variantName: l.variantName,
            qty: l.qty,
            unitPriceMinor: l.unitPriceMinor,
            lineTotalMinor: l.lineTotalMinor,
            taxRateBps: l.taxRateBps,
            taxInclusive: l.taxInclusive,
            requiresAgeCheck: l.requiresAgeCheck,
            isAvailable: l.isAvailable,
            modifiers: l.modifiers,
            notes: l.notes,
          })),
          pricing: computed.pricing,
          orders,
        };
      });
    },
  );

  typed.put(
    '/v1/guest/cart/items',
    {
      config: { auth: { kind: 'guest' } },
      schema: {
        tags: ['guest-ordering'],
        summary: 'Add or update an item in the shared table cart (real-time synced)',
        body: z.object({
          cartItemId: UuidSchema.optional(),
          itemId: UuidSchema,
          variantId: UuidSchema.nullable().optional(),
          modifierIds: z.array(UuidSchema).max(30).default([]),
          qty: z.number().int().min(1).max(99),
          notes: z.string().trim().max(240).nullable().optional(),
          expectedCartVersion: z.number().int().positive().optional(),
        }),
        response: {
          200: z.object({
            cartId: UuidSchema,
            cartItemId: UuidSchema,
            version: z.number().int().positive(),
          }),
        },
      },
    },
    async (request) => {
      const guest = requireGuest(request, 'Unauthorized');

      const b = request.body;
      const sortedMods = [...b.modifierIds].sort();
      const rawIdem = request.headers['idempotency-key'];
      const lineIdemKey =
        typeof rawIdem === 'string' && rawIdem.trim().length > 0 ? rawIdem.trim() : uuidv7();

      return withTenantDb(pool, guest.tenantId, async (client) => {
        const sessRes = await client.query<{ status: string }>(
          `SELECT status FROM table_sessions WHERE id = $1 LIMIT 1 FOR UPDATE`,
          [guest.sessionId],
        );
        const sess = sessRes.rows[0];
        if (sess === undefined || !['open', 'ordering', 'paying'].includes(sess.status)) {
          throw new AppError({
            code: ErrorCode.CONFLICT_STATE_TRANSITION,
            httpStatus: 409,
            message: 'Session is not open for cart updates',
          });
        }

        const cart = await ensureActiveCart(client, guest.tenantId, guest.sessionId);
        if (b.expectedCartVersion !== undefined && cart.version !== b.expectedCartVersion) {
          throw new AppError({
            code: ErrorCode.CONFLICT_VERSION_MISMATCH,
            httpStatus: 409,
            message: 'Cart changed while editing; please review updates',
            details: { currentVersion: cart.version },
          });
        }

        const itemRes = await client.query<{
          id: string;
          is_available: boolean;
          stock_mode: string;
          stock_count: number | null;
          max_per_order: number | null;
          deleted_at: Date | null;
        }>(
          `SELECT id, is_available, stock_mode, stock_count, max_per_order, deleted_at
           FROM menu_items WHERE id = $1 AND venue_id = $2 LIMIT 1`,
          [b.itemId, guest.venueId],
        );
        const item = itemRes.rows[0];
        if (item === undefined || item.deleted_at !== null) {
          throw new AppError({
            code: ErrorCode.RESOURCE_NOT_FOUND,
            httpStatus: 404,
            message: 'Menu item not found',
          });
        }
        if (!item.is_available || (item.stock_mode === 'finite' && (item.stock_count ?? 0) < b.qty)) {
          throw new AppError({
            code: ErrorCode.CONFLICT_STOCK_UNAVAILABLE,
            httpStatus: 409,
            message: 'Requested item quantity is unavailable',
          });
        }
        if (item.max_per_order !== null && b.qty > item.max_per_order) {
          throw new AppError({
            code: ErrorCode.VALIDATION_ERROR,
            httpStatus: 400,
            message: `Maximum quantity per order is ${item.max_per_order}`,
          });
        }

        const variantsRes = await client.query<{ id: string; is_default: boolean }>(
          `SELECT id, is_default FROM item_variants WHERE item_id = $1 ORDER BY sort ASC`,
          [item.id],
        );
        let resolvedVariantId: string | null = b.variantId ?? null;
        if (resolvedVariantId !== null) {
          if (!variantsRes.rows.some((v) => v.id === resolvedVariantId)) {
            throw new AppError({
              code: ErrorCode.VALIDATION_ERROR,
              httpStatus: 400,
              message: 'Selected variant does not belong to this dish',
            });
          }
        } else {
          resolvedVariantId = variantsRes.rows.find((v) => v.is_default)?.id ?? null;
        }

        const [groupsRes, modsRes] = await Promise.all([
          client.query<{
            group_id: string;
            name: string;
            min_select: number;
            max_select: number;
            required: boolean;
          }>(
            `SELECT mg.id AS group_id, mg.name, mg.min_select, mg.max_select, mg.required
             FROM item_modifier_groups img
             JOIN modifier_groups mg ON mg.id = img.group_id
             WHERE img.item_id = $1`,
            [item.id],
          ),
          client.query<{
            id: string;
            group_id: string;
            name: string;
            price_delta_minor: string;
            is_available: boolean;
          }>(
            `SELECT m.id, m.group_id, m.name, m.price_delta_minor::text, m.is_available
             FROM modifiers m
             JOIN item_modifier_groups img ON img.group_id = m.group_id
             WHERE img.item_id = $1`,
            [item.id],
          ),
        ]);

        const attachedGroups: AttachedModifierGroup[] = groupsRes.rows.map((g) => ({
          id: g.group_id,
          name: g.name,
          minSelect: g.min_select,
          maxSelect: g.max_select,
          required: g.required,
          modifiers: modsRes.rows
            .filter((m) => m.group_id === g.group_id)
            .map((m) => ({
              id: m.id,
              groupId: m.group_id,
              name: m.name,
              priceDeltaMinor: Number(m.price_delta_minor),
              isAvailable: m.is_available,
            })),
        }));

        const modCheck = validateModifierSelections(attachedGroups, sortedMods, item.id, 'dish');
        if (!modCheck.valid) {
          throw new AppError({
            code: ErrorCode.VALIDATION_ERROR,
            httpStatus: 400,
            message: modCheck.issues[0]?.message ?? 'Invalid modifier selection',
            details: { issues: modCheck.issues },
          });
        }

        let targetCartItemId = b.cartItemId;
        if (targetCartItemId !== undefined) {
          const upd = await client.query<{ id: string }>(
            `UPDATE cart_items SET
               item_id = $3,
               variant_id = $4,
               modifier_ids = $5::uuid[],
               qty = $6,
               notes = $7,
               updated_at = NOW()
             WHERE id = $1 AND cart_id = $2
             RETURNING id`,
            [
              targetCartItemId,
              cart.id,
              item.id,
              resolvedVariantId,
              sortedMods,
              b.qty,
              b.notes ?? null,
            ],
          );
          if (upd.rows.length === 0) {
            throw new AppError({
              code: ErrorCode.RESOURCE_NOT_FOUND,
              httpStatus: 404,
              message: 'Cart item not found',
            });
          }
        } else {
          // Merge identical item/variant/modifiers/notes for the same participant
          const dupRes = await client.query<{ id: string; qty: number }>(
            `SELECT id, qty FROM cart_items
             WHERE cart_id = $1 AND participant_id = $2 AND item_id = $3
               AND variant_id IS NOT DISTINCT FROM $4
               AND modifier_ids = $5::uuid[]
               AND COALESCE(notes, '') = COALESCE($6, '')
             LIMIT 1`,
            [cart.id, guest.participantId, item.id, resolvedVariantId, sortedMods, b.notes ?? null],
          );
          const dup = dupRes.rows[0];
          if (dup !== undefined) {
            const combinedQty = dup.qty + b.qty;
            if (item.max_per_order !== null && combinedQty > item.max_per_order) {
              throw new AppError({
                code: ErrorCode.VALIDATION_ERROR,
                httpStatus: 400,
                message: `Maximum quantity per order is ${item.max_per_order}`,
              });
            }
            targetCartItemId = dup.id;
            await client.query(
              `UPDATE cart_items SET qty = $2, updated_at = NOW() WHERE id = $1`,
              [dup.id, combinedQty],
            );
          } else {
            targetCartItemId = uuidv7();
            await client.query(
              `INSERT INTO cart_items (id, tenant_id, cart_id, participant_id, item_id, variant_id, qty, modifier_ids, notes, idempotency_key)
               VALUES ($1, $2, $3, $4, $5, $6, $7, $8::uuid[], $9, $10)`,
              [
                targetCartItemId,
                guest.tenantId,
                cart.id,
                guest.participantId,
                item.id,
                resolvedVariantId,
                b.qty,
                sortedMods,
                b.notes ?? null,
                lineIdemKey,
              ],
            );
          }
        }

        const nextVersion = cart.version + 1;
        await client.query(`UPDATE carts SET version = $2, updated_at = NOW() WHERE id = $1`, [
          cart.id,
          nextVersion,
        ]);
        await client.query(`UPDATE table_sessions SET updated_at = NOW() WHERE id = $1`, [
          guest.sessionId,
        ]);
        await client.query(
          `INSERT INTO outbox_events (id, tenant_id, venue_id, room, type, payload)
           VALUES ($1, $2, $3, $4, 'cart.updated', $5::jsonb)`,
          [
            uuidv7(),
            guest.tenantId,
            guest.venueId,
            `session:${guest.sessionId}`,
            JSON.stringify({ sessionId: guest.sessionId, cartVersion: nextVersion }),
          ],
        );

        return {
          cartId: cart.id,
          cartItemId: targetCartItemId,
          version: nextVersion,
        };
      });
    },
  );

  typed.delete(
    '/v1/guest/cart/items/:id',
    {
      config: { auth: { kind: 'guest' } },
      schema: {
        tags: ['guest-ordering'],
        summary: 'Remove a line from the shared table cart',
        params: z.object({ id: UuidSchema }),
        response: {
          200: z.object({ removed: z.literal(true), version: z.number().int().positive() }),
        },
      },
    },
    async (request) => {
      const guest = requireGuest(request, 'Unauthorized');

      return withTenantDb(pool, guest.tenantId, async (client) => {
        const cart = await ensureActiveCart(client, guest.tenantId, guest.sessionId);
        const del = await client.query(
          `DELETE FROM cart_items WHERE id = $1 AND cart_id = $2`,
          [request.params.id, cart.id],
        );
        if ((del.rowCount ?? 0) === 0) {
          throw new AppError({
            code: ErrorCode.RESOURCE_NOT_FOUND,
            httpStatus: 404,
            message: 'Cart item not found',
          });
        }

        const nextVersion = cart.version + 1;
        await client.query(`UPDATE carts SET version = $2, updated_at = NOW() WHERE id = $1`, [
          cart.id,
          nextVersion,
        ]);
        await client.query(
          `INSERT INTO outbox_events (id, tenant_id, venue_id, room, type, payload)
           VALUES ($1, $2, $3, $4, 'cart.updated', $5::jsonb)`,
          [
            uuidv7(),
            guest.tenantId,
            guest.venueId,
            `session:${guest.sessionId}`,
            JSON.stringify({ sessionId: guest.sessionId, cartVersion: nextVersion }),
          ],
        );

        return { removed: true as const, version: nextVersion };
      });
    },
  );

  typed.post(
    '/v1/guest/cart/validate',
    {
      config: { auth: { kind: 'guest' } },
      schema: {
        tags: ['guest-ordering'],
        summary: 'Validate active cart items against stock, availability, age checks, and pricing',
        response: { 200: GuestCartValidateResponseSchema },
      },
    },
    async (request) => {
      const guest = requireGuest(request, 'Unauthorized');

      return withTenantDb(pool, guest.tenantId, async (client) => {
        const computed = await computeCartState(client, guest);
        const issues = [...computed.issues];

        if (computed.pricing.requiresAgeCheck) {
          issues.push({
            code: 'age_confirmation_required',
            message: 'Age confirmation (21+) required before submitting alcohol items.',
          });
        }

        const openCntRes = await client.query<{ cnt: number }>(
          `SELECT count(*)::int AS cnt FROM orders
           WHERE session_id = $1 AND status IN ('submitted', 'confirmed', 'in_progress', 'ready')`,
          [guest.sessionId],
        );
        if ((openCntRes.rows[0]?.cnt ?? 0) >= computed.maxOpenOrdersPerSession) {
          issues.push({
            code: 'max_open_orders_reached',
            message: 'Maximum active orders reached for this table session.',
          });
        }

        return {
          valid: issues.length === 0 && computed.lines.length > 0,
          cartVersion: computed.cartVersion,
          issues,
          pricing: {
            ...computed.pricing,
            currency: computed.currency,
          },
        };
      });
    },
  );

  typed.post(
    '/v1/guest/orders',
    {
      config: { auth: { kind: 'guest' } },
      schema: {
        tags: ['guest-ordering'],
        summary: 'Submit the active table cart as a new server-priced order (idempotent)',
        body: GuestOrderCreateSchema,
        response: { 201: OrderSummarySchema },
      },
    },
    async (request, reply) => {
      const guest = requireGuest(request, 'Unauthorized');

      const b = request.body;
      const summary = await withTenantDb(pool, guest.tenantId, async (client) => {
        await client.query(`SELECT id FROM table_sessions WHERE id = $1 LIMIT 1 FOR UPDATE`, [
          guest.sessionId,
        ]);
        const computed = await computeCartState(client, guest, b.items);

        if (b.expectedCartVersion !== undefined && computed.cartVersion !== b.expectedCartVersion) {
          throw new AppError({
            code: ErrorCode.CONFLICT_VERSION_MISMATCH,
            httpStatus: 409,
            message: 'Your shared cart was updated; please review and retry',
            details: { currentVersion: computed.cartVersion },
          });
        }

        const totalLineCount = computed.lines.length + computed.unavailableCartItemIds.length;
        if (totalLineCount === 0) {
          throw new AppError({
            code: ErrorCode.VALIDATION_ERROR,
            httpStatus: 400,
            message: 'Cannot submit an empty cart',
          });
        }

        if (computed.unavailableCartItemIds.length > 0 || computed.issues.length > 0) {
          throw new AppError({
            code: ErrorCode.CONFLICT_STOCK_UNAVAILABLE,
            httpStatus: 409,
            message:
              computed.issues[0]?.message ?? 'Some items in your cart are no longer available',
            details: {
              issues: computed.issues,
              unavailableCartItemIds: computed.unavailableCartItemIds,
              availableCartItemIds: computed.availableCartItemIds,
            },
          });
        }

        if (computed.pricing.requiresAgeCheck && !b.ageConfirmed) {
          throw new AppError({
            code: ErrorCode.VALIDATION_ERROR,
            httpStatus: 400,
            message: 'Please confirm you meet the legal drinking age requirement (21+).',
            details: { code: 'AGE_CONFIRMATION_REQUIRED' },
          });
        }

        const [openCntRes, lastOrderRes, bizDateRes] = await Promise.all([
          client.query<{ cnt: number }>(
            `SELECT count(*)::int AS cnt FROM orders
             WHERE session_id = $1 AND status IN ('submitted', 'confirmed', 'in_progress', 'ready')`,
            [guest.sessionId],
          ),
          client.query<{ elapsed_s: number }>(
            `SELECT EXTRACT(EPOCH FROM (NOW() - placed_at))::float8 AS elapsed_s
             FROM orders
             WHERE session_id = $1 AND status NOT IN ('cancelled', 'rejected')
             ORDER BY placed_at DESC
             LIMIT 1`,
            [guest.sessionId],
          ),
          client.query<{ biz_date: string; timezone: string }>(
            `SELECT (NOW() AT TIME ZONE timezone)::date::text AS biz_date, timezone
             FROM venues WHERE id = $1 LIMIT 1`,
            [guest.venueId],
          ),
        ]);

        if ((openCntRes.rows[0]?.cnt ?? 0) >= computed.maxOpenOrdersPerSession) {
          throw new AppError({
            code: ErrorCode.CONFLICT_STATE_TRANSITION,
            httpStatus: 409,
            message: 'Maximum open orders reached for this table.',
          });
        }

        const lastElapsed = lastOrderRes.rows[0]?.elapsed_s;
        if (lastElapsed !== undefined && lastElapsed < computed.orderCooldownS) {
          const retryAfter = Math.max(1, Math.ceil(computed.orderCooldownS - lastElapsed));
          throw new AppError({
            code: ErrorCode.RATE_LIMIT_EXCEEDED,
            httpStatus: 429,
            message: `Please wait ${retryAfter}s before placing another order.`,
            details: { retryAfterSeconds: retryAfter },
            retryable: true,
          });
        }

        // Atomic finite stock decrement ordered deterministically by itemId
        const qtyToDecrementByItem = new Map<string, number>();
        for (const line of computed.lines) {
          qtyToDecrementByItem.set(line.itemId, (qtyToDecrementByItem.get(line.itemId) ?? 0) + line.qty);
        }
        const sortedItemIds = [...qtyToDecrementByItem.keys()].sort();
        const depletedItemIds: string[] = [];

        for (const itemId of sortedItemIds) {
          const need = qtyToDecrementByItem.get(itemId) ?? 0;
          const itemMeta = await client.query<{ stock_mode: string }>(
            `SELECT stock_mode FROM menu_items WHERE id = $1 LIMIT 1 FOR UPDATE`,
            [itemId],
          );
          if (itemMeta.rows[0]?.stock_mode === 'finite') {
            const dec = await client.query<{ stock_count: number; is_available: boolean }>(
              `UPDATE menu_items SET
                 stock_count = stock_count - $2,
                 is_available = CASE WHEN stock_count - $2 <= 0 THEN false ELSE is_available END,
                 updated_at = NOW()
               WHERE id = $1 AND stock_mode = 'finite' AND is_available = true AND stock_count >= $2
               RETURNING stock_count, is_available`,
              [itemId, need],
            );
            const row = dec.rows[0];
            if (row === undefined) {
              throw new AppError({
                code: ErrorCode.CONFLICT_STOCK_UNAVAILABLE,
                httpStatus: 409,
                message: 'Stock ran out while placing your order; please review cart.',
                details: {
                  itemId,
                  unavailableCartItemIds: computed.lines
                    .filter((l) => l.itemId === itemId)
                    .map((l) => l.cartItemId),
                  availableCartItemIds: computed.lines
                    .filter((l) => l.itemId !== itemId)
                    .map((l) => l.cartItemId),
                },
              });
            }
            if (!row.is_available) {
              depletedItemIds.push(itemId);
            }
          }
        }

        const bizDate = bizDateRes.rows[0]?.biz_date ?? new Date().toISOString().slice(0, 10);
        await client.query(`SELECT pg_advisory_xact_lock(hashtext($1::text))`, [
          `${guest.venueId}:${bizDate}`,
        ]);

        const [numRes, roundRes] = await Promise.all([
          client.query<{ max_num: number }>(
            `SELECT COALESCE(MAX(NULLIF(regexp_replace(number, '[^0-9]', '', 'g'), '')::int), 0) AS max_num
             FROM orders WHERE venue_id = $1 AND business_date = $2::date`,
            [guest.venueId, bizDate],
          ),
          client.query<{ cnt: number }>(
            `SELECT count(*)::int AS cnt FROM orders WHERE session_id = $1`,
            [guest.sessionId],
          ),
        ]);

        const orderId = uuidv7();
        const orderNumber = formatOrderNumber((numRes.rows[0]?.max_num ?? 0) + 1);
        const roundNo = (roundRes.rows[0]?.cnt ?? 0) + 1;
        const linesSubtotal = computed.lines.reduce((acc, l) => acc + l.lineTotalMinor, 0);

        const orderInsert = await client.query<{ placed_at: Date }>(
          `INSERT INTO orders (
             id, tenant_id, session_id, venue_id, number, business_date, round_no,
             status, placed_by_participant_id, subtotal_minor, currency
           ) VALUES ($1, $2, $3, $4, $5, $6::date, $7, 'submitted', $8, $9, $10)
           RETURNING placed_at`,
          [
            orderId,
            guest.tenantId,
            guest.sessionId,
            guest.venueId,
            orderNumber,
            bizDate,
            roundNo,
            guest.participantId,
            linesSubtotal,
            computed.currency,
          ],
        );

        const createdItems: OrderSummary['items'] = [];
        for (const line of computed.lines) {
          const oiId = uuidv7();
          await client.query(
            `INSERT INTO order_items (
               id, tenant_id, venue_id, order_id, item_id, name_snapshot, variant_name,
               unit_price_minor, tax_rate_bps, tax_inclusive, qty, line_total_minor,
               currency, notes, station_id, course, status, prep_target_s,
               requires_age_check, allergen_snapshot
             ) VALUES (
               $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, 1, 'pending', $16, $17, $18::text[]
             )`,
            [
              oiId,
              guest.tenantId,
              guest.venueId,
              orderId,
              line.itemId,
              line.name,
              line.variantName,
              line.unitPriceMinor,
              line.taxRateBps,
              line.taxInclusive,
              line.qty,
              line.lineTotalMinor,
              computed.currency,
              line.notes,
              line.stationId,
              line.prepTimeS,
              line.requiresAgeCheck,
              [...line.allergens],
            ],
          );
          for (const mod of line.modifiers) {
            await client.query(
              `INSERT INTO order_item_modifiers (id, tenant_id, order_item_id, name_snapshot, price_delta_minor)
               VALUES ($1, $2, $3, $4, $5)`,
              [uuidv7(), guest.tenantId, oiId, mod.name, mod.priceDeltaMinor],
            );
          }
          createdItems.push({
            id: oiId,
            itemId: line.itemId,
            name: line.name,
            variantName: line.variantName,
            qty: line.qty,
            unitPriceMinor: line.unitPriceMinor,
            lineTotalMinor: line.lineTotalMinor,
            taxRateBps: line.taxRateBps,
            taxInclusive: line.taxInclusive,
            status: 'pending',
            requiresAgeCheck: line.requiresAgeCheck,
            allergens: [...line.allergens],
            notes: line.notes,
            modifiers: line.modifiers.map((m) => ({ name: m.name, priceDeltaMinor: m.priceDeltaMinor })),
          });
        }

        if (computed.sessionStatus === 'open') {
          const sessTrans = transitionTableSession('open', { type: 'ADD_FIRST_ITEM' });
          if (!sessTrans.ok) {
            throw new AppError({
              code: ErrorCode.CONFLICT_STATE_TRANSITION,
              httpStatus: 409,
              message: sessTrans.error.reason,
            });
          }
          await client.query(
            `UPDATE table_sessions SET status = $2, updated_at = NOW() WHERE id = $1`,
            [guest.sessionId, sessTrans.state],
          );
        }

        // Clear cart atomically & increment cart version
        const nextCartVersion = computed.cartVersion + 1;
        await client.query(`DELETE FROM cart_items WHERE cart_id = $1`, [computed.cartId]);
        await client.query(`UPDATE carts SET version = $2, updated_at = NOW() WHERE id = $1`, [
          computed.cartId,
          nextCartVersion,
        ]);

        await client.query(
          `INSERT INTO order_events (id, tenant_id, order_id, actor_id, actor_type, event_type, from_state, to_state, meta)
           VALUES ($1, $2, $3, $4, 'guest', 'order.submitted', NULL, 'submitted', $5::jsonb)`,
          [
            uuidv7(),
            guest.tenantId,
            orderId,
            guest.participantId,
            JSON.stringify({ roundNo, itemCount: createdItems.length }),
          ],
        );

        // Emit outbox events cleanly
        const submittedPayload = JSON.stringify({
          orderId,
          sessionId: guest.sessionId,
          number: orderNumber,
          roundNo,
        });
        await client.query(
          `INSERT INTO outbox_events (id, tenant_id, venue_id, room, type, payload) VALUES
             ($1, $2, $3, $4, 'cart.updated', $5::jsonb),
             ($6, $2, $3, $4, 'order.submitted', $7::jsonb),
             ($8, $2, $3, $9, 'order.submitted', $7::jsonb)`,
          [
            uuidv7(),
            guest.tenantId,
            guest.venueId,
            `session:${guest.sessionId}`,
            JSON.stringify({ sessionId: guest.sessionId, cartVersion: nextCartVersion }),
            uuidv7(),
            submittedPayload,
            uuidv7(),
            `venue:${guest.venueId}:orders`,
          ],
        );

        for (const depId of depletedItemIds) {
          await client.query(
            `INSERT INTO outbox_events (id, tenant_id, venue_id, room, type, payload)
             VALUES ($1, $2, $3, $4, 'menu.availability_changed', $5::jsonb)`,
            [
              uuidv7(),
              guest.tenantId,
              guest.venueId,
              `venue:${guest.venueId}:menu`,
              JSON.stringify({ itemId: depId, isAvailable: false }),
            ],
          );
        }

        // Auto-accept evaluation with optional value threshold & category allowlist
        let finalStatus: z.infer<typeof OrderSummarySchema>['status'] = 'submitted';
        let confirmedAt: Date | null = null;
        const vsRes = await client.query<{ order_mode: string; features: Record<string, unknown> | null }>(
          `SELECT order_mode, features FROM venue_settings WHERE venue_id = $1 LIMIT 1`,
          [guest.venueId],
        );
        const vsRow = vsRes.rows[0];
        if (vsRow?.order_mode === 'auto_accept') {
          const feat = vsRow.features ?? {};
          const maxAutoMinor =
            typeof feat['autoAcceptMaxMinor'] === 'number' ? feat['autoAcceptMaxMinor'] : null;
          const allowedCategoryIds = Array.isArray(feat['autoAcceptCategoryIds'])
            ? feat['autoAcceptCategoryIds'].filter((c): c is string => typeof c === 'string')
            : null;
          let categoriesOk = true;
          if (allowedCategoryIds !== null && allowedCategoryIds.length > 0 && computed.lines.length > 0) {
            const orderedCatRes = await client.query<{ category_id: string }>(
              `SELECT category_id FROM menu_items WHERE id = ANY($1::uuid[])`,
              [computed.lines.map((l) => l.itemId)],
            );
            const allowedSet = new Set(allowedCategoryIds);
            categoriesOk = orderedCatRes.rows.every((r) => allowedSet.has(r.category_id));
          }
          const withinValueThreshold =
            maxAutoMinor === null || computed.pricing.totalMinor <= maxAutoMinor;
          if (categoriesOk && withinValueThreshold) {
            const confTrans = transitionOrder('submitted', { type: 'CONFIRM' });
            if (confTrans.ok) {
              finalStatus = confTrans.state;
              const updConf = await client.query<{ confirmed_at: Date }>(
                `UPDATE orders SET status = $2, confirmed_at = NOW(), updated_at = NOW() WHERE id = $1 RETURNING confirmed_at`,
                [orderId, finalStatus],
              );
              confirmedAt = updConf.rows[0]?.confirmed_at ?? new Date();
              await firePendingOrderItems(client, {
                tenantId: guest.tenantId,
                venueId: guest.venueId,
                sessionId: guest.sessionId,
                orderId,
              });
              await client.query(
                `INSERT INTO order_events (id, tenant_id, order_id, actor_id, actor_type, event_type, from_state, to_state)
                 VALUES ($1, $2, $3, NULL, 'system', 'order.confirmed', 'submitted', 'confirmed')`,
                [uuidv7(), guest.tenantId, orderId],
              );
              await client.query(
                `INSERT INTO outbox_events (id, tenant_id, venue_id, room, type, payload)
                 VALUES ($1, $2, $3, $4, 'order.confirmed', $5::jsonb)`,
                [
                  uuidv7(),
                  guest.tenantId,
                  guest.venueId,
                  `session:${guest.sessionId}`,
                  JSON.stringify({ orderId, sessionId: guest.sessionId, number: orderNumber, autoAccepted: true }),
                ],
              );
            }
          }
        }

        const maxPrepS = computed.lines.reduce((mx, l) => Math.max(mx, l.prepTimeS), 300);
        const placedAt = orderInsert.rows[0]?.placed_at ?? new Date();
        return {
          id: orderId,
          number: orderNumber,
          roundNo,
          status: finalStatus,
          subtotalMinor: computed.pricing.subtotalMinor,
          taxMinor: computed.pricing.taxMinor,
          totalMinor: computed.pricing.totalMinor,
          currency: computed.currency,
          placedAt: placedAt.toISOString(),
          confirmedAt: confirmedAt?.toISOString() ?? null,
          rejectedReason: null,
          canCancel: finalStatus === 'submitted',
          etaMinutes: Math.max(1, Math.ceil(maxPrepS / 60)),
          items: createdItems,
        };
      });

      return reply.code(201).send(summary);
    },
  );

  typed.post(
    '/v1/guest/orders/:id/cancel',
    {
      config: { auth: { kind: 'guest' } },
      schema: {
        tags: ['guest-ordering'],
        summary: 'Cancel a guest order while it is still unconfirmed (submitted)',
        params: z.object({ id: UuidSchema }),
        response: { 200: z.object({ id: UuidSchema, status: OrderStatusSchema }) },
      },
    },
    async (request) => {
      const guest = requireGuest(request, 'Unauthorized');

      return withTenantDb(pool, guest.tenantId, async (client) => {
        const oRes = await client.query<{ id: string; status: string }>(
          `SELECT id, status FROM orders WHERE id = $1 AND session_id = $2 LIMIT 1 FOR UPDATE`,
          [request.params.id, guest.sessionId],
        );
        const order = oRes.rows[0];
        if (order === undefined) {
          throw new AppError({ code: ErrorCode.RESOURCE_NOT_FOUND, httpStatus: 404, message: 'Order not found' });
        }

        const orderTrans = transitionOrder(OrderStatusSchema.parse(order.status), {
          type: 'CANCEL_BY_GUEST',
        });
        if (!orderTrans.ok) {
          throw new AppError({
            code: ErrorCode.CONFLICT_STATE_TRANSITION,
            httpStatus: 409,
            message: orderTrans.error.reason,
          });
        }
        const nextStatus = orderTrans.state;

        const oiRes = await client.query<{ item_id: string; qty: number }>(
          `SELECT item_id, qty FROM order_items WHERE order_id = $1`,
          [order.id],
        );
        for (const oi of oiRes.rows) {
          await client.query(
            `UPDATE menu_items
             SET stock_count = stock_count + $2, is_available = true, updated_at = NOW()
             WHERE id = $1 AND stock_mode = 'finite'`,
            [oi.item_id, oi.qty],
          );
        }

        await client.query(
          `UPDATE orders SET status = $2, version = version + 1, updated_at = NOW() WHERE id = $1`,
          [order.id, nextStatus],
        );

        await client.query(
          `INSERT INTO order_events (id, tenant_id, order_id, actor_id, actor_type, event_type, from_state, to_state, meta)
           VALUES ($1, $2, $3, $4, 'guest', 'order.cancelled', $5, 'cancelled', '{}'::jsonb)`,
          [uuidv7(), guest.tenantId, order.id, guest.participantId, order.status],
        );

        const cancelPayload = JSON.stringify({ orderId: order.id });
        await client.query(
          `INSERT INTO outbox_events (id, tenant_id, venue_id, room, type, payload) VALUES
             ($1, $2, $3, $4, 'order.cancelled', $5::jsonb),
             ($6, $2, $3, $7, 'order.cancelled', $5::jsonb)`,
          [
            uuidv7(),
            guest.tenantId,
            guest.venueId,
            `session:${guest.sessionId}`,
            cancelPayload,
            uuidv7(),
            `venue:${guest.venueId}:orders`,
          ],
        );

        return { id: order.id, status: nextStatus };
      });
    },
  );
}
