import type { FastifyInstance } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import type pg from 'pg';
import { z } from 'zod';
import { AppError, ErrorCode, UuidSchema, uuidv7, type ApiEnv } from '@tableflow/shared';
import { withTenantDb } from '@tableflow/db';
import { decryptField } from '../lib/crypto.js';
import { requireGuest } from '../plugins/auth.js';

export interface GuestPrivacyDeps {
  readonly pool: pg.Pool;
  readonly env: ApiEnv;
}

const GuestPrivacyExportSchema = z.object({
  exportedAt: z.string().datetime({ offset: true }),
  participant: z.object({
    id: UuidSchema,
    sessionId: UuidSchema,
    displayName: z.string(),
    excludedAllergens: z.array(z.string()),
    joinedAt: z.string().datetime({ offset: true }),
    guestProfileId: UuidSchema.nullable(),
  }),
  profile: z
    .object({
      id: UuidSchema,
      email: z.string().nullable(),
      phone: z.string().nullable(),
      marketingConsent: z.boolean(),
      locale: z.string(),
      verifiedAt: z.string().datetime({ offset: true }).nullable(),
    })
    .nullable(),
  loyalty: z
    .object({
      pointsBalance: z.number().int(),
      lifetimePoints: z.number().int(),
      tier: z.string(),
    })
    .nullable(),
  orders: z.array(
    z.object({
      id: UuidSchema,
      number: z.string(),
      status: z.string(),
      subtotalMinor: z.number().int().nonnegative(),
      placedAt: z.string().datetime({ offset: true }),
    }),
  ),
  reviews: z.array(
    z.object({
      id: UuidSchema,
      rating: z.number().int().min(1).max(5),
      comment: z.string().nullable(),
      createdAt: z.string().datetime({ offset: true }),
    }),
  ),
});

function safeDecrypt(ciphertext: string | null, key: string): string | null {
  if (ciphertext === null || ciphertext.length === 0) {
    return null;
  }
  try {
    return decryptField(ciphertext, key);
  } catch {
    return null;
  }
}

export function registerGuestPrivacyRoutes(app: FastifyInstance, deps: GuestPrivacyDeps): void {
  const typed = app.withTypeProvider<ZodTypeProvider>();

  typed.get(
    '/v1/guest/privacy/export',
    {
      config: { auth: { kind: 'guest' } },
      schema: {
        tags: ['guest-privacy'],
        summary: 'GDPR/DPDP self-service export of guest session & linked loyalty/profile data',
        response: { 200: GuestPrivacyExportSchema },
      },
    },
    async (request) => {
      const guest = requireGuest(request, 'Unauthorized');

      return withTenantDb(deps.pool, guest.tenantId, async (client) => {
        const pRes = await client.query<{
          id: string;
          session_id: string;
          display_name: string;
          excluded_allergens: string[] | null;
          joined_at: Date;
          guest_profile_id: string | null;
        }>(
          `SELECT id, session_id, display_name, excluded_allergens, joined_at, guest_profile_id
           FROM session_participants
           WHERE id = $1 AND session_id = $2
           LIMIT 1`,
          [guest.participantId, guest.sessionId],
        );
        const participant = pRes.rows[0];
        if (participant === undefined) {
          throw new AppError({
            code: ErrorCode.RESOURCE_NOT_FOUND,
            httpStatus: 404,
            message: 'Guest participant not found',
          });
        }

        let profile: z.infer<typeof GuestPrivacyExportSchema>['profile'] = null;
        let loyalty: z.infer<typeof GuestPrivacyExportSchema>['loyalty'] = null;

        if (participant.guest_profile_id !== null) {
          const gpRes = await client.query<{
            id: string;
            email_enc: string | null;
            phone_enc: string | null;
            marketing_consent: boolean;
            locale: string;
            verified_at: Date | null;
          }>(
            `SELECT id, email_enc, phone_enc, marketing_consent, locale, verified_at
             FROM guest_profiles WHERE id = $1 LIMIT 1`,
            [participant.guest_profile_id],
          );
          const gp = gpRes.rows[0];
          if (gp !== undefined) {
            profile = {
              id: gp.id,
              email: safeDecrypt(gp.email_enc, deps.env.DATA_ENCRYPTION_KEY),
              phone: safeDecrypt(gp.phone_enc, deps.env.DATA_ENCRYPTION_KEY),
              marketingConsent: gp.marketing_consent,
              locale: gp.locale,
              verifiedAt: gp.verified_at?.toISOString() ?? null,
            };
          }

          const loyRes = await client.query<{
            points_balance: number;
            lifetime_points: number;
            tier: string;
          }>(
            `SELECT points_balance, lifetime_points, tier
             FROM loyalty_accounts WHERE guest_profile_id = $1 LIMIT 1`,
            [participant.guest_profile_id],
          );
          const loy = loyRes.rows[0];
          if (loy !== undefined) {
            loyalty = {
              pointsBalance: loy.points_balance,
              lifetimePoints: loy.lifetime_points,
              tier: loy.tier,
            };
          }
        }

        const [ordersRes, reviewsRes] = await Promise.all([
          client.query<{
            id: string;
            number: string;
            status: string;
            subtotal_minor: string;
            placed_at: Date;
          }>(
            `SELECT id, number, status, subtotal_minor::text, placed_at
             FROM orders
             WHERE session_id = $1
             ORDER BY placed_at ASC`,
            [guest.sessionId],
          ),
          client.query<{
            id: string;
            rating: number;
            comment: string | null;
            created_at: Date;
          }>(
            `SELECT id, rating, comment, created_at
             FROM reviews
             WHERE session_id = $1
             ORDER BY created_at ASC`,
            [guest.sessionId],
          ),
        ]);

        await client.query(
          `INSERT INTO audit_logs (id, tenant_id, actor_id, actor_type, action, entity, entity_id, after_json, ip)
           VALUES ($1, $2, $3, 'guest', 'guest.data_export', 'session_participant', $4, $5::jsonb, $6)`,
          [
            uuidv7(),
            guest.tenantId,
            guest.participantId,
            guest.participantId,
            JSON.stringify({ sessionId: guest.sessionId, hasProfile: profile !== null }),
            request.ip,
          ],
        );

        return {
          exportedAt: new Date().toISOString(),
          participant: {
            id: participant.id,
            sessionId: participant.session_id,
            displayName: participant.display_name,
            excludedAllergens: participant.excluded_allergens ?? [],
            joinedAt: participant.joined_at.toISOString(),
            guestProfileId: participant.guest_profile_id,
          },
          profile,
          loyalty,
          orders: ordersRes.rows.map((o) => ({
            id: o.id,
            number: o.number,
            status: o.status,
            subtotalMinor: Number(o.subtotal_minor),
            placedAt: o.placed_at.toISOString(),
          })),
          reviews: reviewsRes.rows.map((r) => ({
            id: r.id,
            rating: r.rating,
            comment: r.comment,
            createdAt: r.created_at.toISOString(),
          })),
        };
      });
    },
  );

  typed.post(
    '/v1/guest/privacy/erase',
    {
      config: { auth: { kind: 'guest' } },
      schema: {
        tags: ['guest-privacy'],
        summary: 'GDPR/DPDP erasure of guest PII while preserving immutable financial ledgers',
        response: {
          200: z.object({
            erased: z.literal(true),
            participantId: UuidSchema,
            anonymizedProfileId: UuidSchema.nullable(),
            clearedReceiptEmails: z.number().int().nonnegative(),
          }),
        },
      },
    },
    async (request) => {
      const guest = requireGuest(request, 'Unauthorized');

      return withTenantDb(deps.pool, guest.tenantId, async (client) => {
        const pRes = await client.query<{ id: string; guest_profile_id: string | null }>(
          `SELECT id, guest_profile_id FROM session_participants WHERE id = $1 AND session_id = $2 LIMIT 1 FOR UPDATE`,
          [guest.participantId, guest.sessionId],
        );
        const participant = pRes.rows[0];
        if (participant === undefined) {
          throw new AppError({
            code: ErrorCode.RESOURCE_NOT_FOUND,
            httpStatus: 404,
            message: 'Guest participant not found',
          });
        }

        await client.query(
          `UPDATE session_participants
           SET display_name = 'Deleted Guest', excluded_allergens = ARRAY[]::TEXT[]
           WHERE id = $1`,
          [participant.id],
        );

        let anonymizedProfileId: string | null = null;
        if (participant.guest_profile_id !== null) {
          anonymizedProfileId = participant.guest_profile_id;
          await client.query(
            `UPDATE guest_profiles
             SET email_enc = NULL,
                 email_blind_index = NULL,
                 phone_enc = NULL,
                 phone_blind_index = NULL,
                 marketing_consent = false,
                 verified_at = NULL,
                 updated_at = NOW()
             WHERE id = $1`,
            [anonymizedProfileId],
          );
          await client.query(
            `UPDATE session_participants
             SET display_name = 'Deleted Guest', excluded_allergens = ARRAY[]::TEXT[]
             WHERE guest_profile_id = $1`,
            [anonymizedProfileId],
          );
        }

        const rcpUpd = await client.query(
          `UPDATE receipts SET email_enc = NULL WHERE session_id = $1 AND email_enc IS NOT NULL`,
          [guest.sessionId],
        );

        await client.query(
          `INSERT INTO audit_logs (id, tenant_id, actor_id, actor_type, action, entity, entity_id, after_json, ip)
           VALUES ($1, $2, $3, 'guest', 'guest.data_erase', 'session_participant', $4, $5::jsonb, $6)`,
          [
            uuidv7(),
            guest.tenantId,
            guest.participantId,
            guest.participantId,
            JSON.stringify({ anonymizedProfileId, clearedReceiptEmails: rcpUpd.rowCount ?? 0 }),
            request.ip,
          ],
        );

        return {
          erased: true as const,
          participantId: participant.id,
          anonymizedProfileId,
          clearedReceiptEmails: rcpUpd.rowCount ?? 0,
        };
      });
    },
  );
}
