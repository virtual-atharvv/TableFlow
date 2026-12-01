import { randomBytes } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import type pg from 'pg';
import { z } from 'zod';
import {
  AdminFloorCreateSchema,
  AdminSectionCreateSchema,
  AdminTableCreateSchema,
  AdminTablePatchSchema,
  AppError,
  ErrorCode,
  Permission,
  UuidSchema,
  escapeHtml,
  uuidv7,
  type ApiEnv,
} from '@tableflow/shared';
import { withTenantDb } from '@tableflow/db';
import { decryptField, encryptField } from '../lib/crypto.js';
import { buildTableQrUrl, computeQrSignature, renderQrSvg } from '../lib/qr.js';
import { requireActor, requireStaff } from '../plugins/auth.js';

function escapePdfText(raw: string): string {
  return raw.replace(/[^\x20-\x7e]/g, ' ').replaceAll('\\', '\\\\').replaceAll('(', '\\(').replaceAll(')', '\\)');
}

function buildQrSheetPdfBuffer(
  cards: ReadonlyArray<{ code: string; label: string; venueName: string; url: string }>,
): Buffer {
  const venueHeader = cards[0]?.venueName ?? 'TableFlow Venue';
  const CARDS_PER_PAGE = 22;
  const pageChunks: Array<typeof cards> = [];
  for (let i = 0; i < cards.length; i += CARDS_PER_PAGE) {
    pageChunks.push(cards.slice(i, i + CARDS_PER_PAGE));
  }
  if (pageChunks.length === 0) {
    pageChunks.push([]);
  }

  // Object layout: 1 = Catalog, 2 = Pages, 3 = Font, then pairs of (Page, Content) per page
  const pageCount = pageChunks.length;
  const pageObjIds: number[] = [];
  const dynamicObjs: string[] = [];

  for (let p = 0; p < pageCount; p += 1) {
    const chunk = pageChunks[p] ?? [];
    const pageId = 4 + p * 2;
    const contentId = pageId + 1;
    pageObjIds.push(pageId);

    const linesText: string[] = [
      `${venueHeader} — Printable Table QR Sheet (Page ${p + 1}/${pageCount})`,
      '------------------------------------------------------------',
      ...chunk.flatMap((c) => [`${c.label} (${c.code})`, `  URL: ${c.url}`]),
    ];

    const ops = ['BT', '/F1 10 Tf', '40 780 Td', '14 TL'];
    linesText.forEach((line, idx) => {
      const escaped = escapePdfText(line);
      ops.push(idx === 0 ? `(${escaped}) Tj` : `T* (${escaped}) Tj`);
    });
    ops.push('ET');
    const stream = ops.join('\n');

    dynamicObjs.push(
      `${pageId} 0 obj << /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Contents ${contentId} 0 R /Resources << /Font << /F1 3 0 R >> >> >> endobj`,
      `${contentId} 0 obj << /Length ${Buffer.byteLength(stream, 'utf8')} >>\nstream\n${stream}\nendstream\nendobj`,
    );
  }

  const objects: string[] = [
    '1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj',
    `2 0 obj << /Type /Pages /Kids [${pageObjIds.map((id) => `${id} 0 R`).join(' ')}] /Count ${pageCount} >> endobj`,
    '3 0 obj << /Type /Font /Subtype /Type1 /BaseFont /Helvetica >> endobj',
    ...dynamicObjs,
  ];

  let body = '%PDF-1.4\n';
  const offsets: number[] = [0];
  for (const obj of objects) {
    offsets.push(Buffer.byteLength(body, 'utf8'));
    body += `${obj}\n`;
  }
  const xrefPos = Buffer.byteLength(body, 'utf8');
  body += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (let i = 1; i <= objects.length; i += 1) {
    body += `${String(offsets[i]).padStart(10, '0')} 00000 n \n`;
  }
  body += `trailer << /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefPos}\n%%EOF\n`;
  return Buffer.from(body, 'utf8');
}

export function registerAdminFloorRoutes(
  app: FastifyInstance,
  pool: pg.Pool,
  env: ApiEnv,
): void {
  const typed = app.withTypeProvider<ZodTypeProvider>();

  typed.get(
    '/v1/admin/floors',
    {
      config: { auth: { kind: 'staff', permissions: [Permission.TABLE_MANAGE] } },
      schema: {
        tags: ['admin-floor'],
        summary: 'Get floors, sections, tables, and active QR signatures for venue',
        querystring: z.object({ venueId: UuidSchema.optional() }),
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
          throw new AppError({ code: ErrorCode.RESOURCE_NOT_FOUND, httpStatus: 404, message: 'Venue not found' });
        }

        const venueRes = await client.query<{ slug: string; name: string }>(
          `SELECT slug, name FROM venues WHERE id = $1 LIMIT 1`,
          [targetVenueId],
        );
        const venue = venueRes.rows[0];
        if (venue === undefined) {
          throw new AppError({ code: ErrorCode.RESOURCE_NOT_FOUND, httpStatus: 404, message: 'Venue not found' });
        }

        const [floors, sections, tables, qrKeys] = await Promise.all([
          client.query(
            `SELECT id, name, sort, layout FROM floors WHERE venue_id = $1 ORDER BY sort ASC, name ASC`,
            [targetVenueId],
          ),
          client.query(
            `SELECT id, name, color FROM sections WHERE venue_id = $1 ORDER BY name ASC`,
            [targetVenueId],
          ),
          client.query<{
            id: string;
            floor_id: string;
            code: string;
            label: string;
            seats: number;
            shape: string;
            x: number;
            y: number;
            w: number;
            h: number;
            rotation: number;
            section_id: string | null;
            status: string;
          }>(
            `SELECT id, floor_id, code, label, seats, shape, x, y, w, h, rotation, section_id, status
             FROM tables WHERE venue_id = $1 ORDER BY code ASC`,
            [targetVenueId],
          ),
          client.query<{ table_id: string; key_version: number; secret_enc: string }>(
            `SELECT DISTINCT ON (table_id) table_id, key_version, secret_enc
             FROM table_qr_keys
             WHERE active = true
             ORDER BY table_id, key_version DESC`,
          ),
        ]);

        const keyByTable = new Map<string, { version: number; sig: string }>();
        for (const k of qrKeys.rows) {
          const plainSecret = decryptField(k.secret_enc, env.QR_KEY_ENCRYPTION_KEY);
          const sig = computeQrSignature(plainSecret, targetVenueId, k.table_id, k.key_version);
          keyByTable.set(k.table_id, { version: k.key_version, sig });
        }

        return {
          venueId: targetVenueId,
          venueSlug: venue.slug,
          venueName: venue.name,
          floors: floors.rows,
          sections: sections.rows,
          tables: tables.rows.map((t) => {
            const qr = keyByTable.get(t.id);
            return {
              ...t,
              qrKeyVersion: qr?.version ?? null,
              qrUrl:
                qr !== undefined
                  ? buildTableQrUrl(env.GUEST_PUBLIC_URL, venue.slug, t.code, qr.sig, {
                      mode: env.GUEST_URL_MODE,
                      baseDomain: env.APP_BASE_DOMAIN,
                    })
                  : null,
            };
          }),
        };
      });
    },
  );

  typed.post(
    '/v1/admin/floors',
    {
      config: { auth: { kind: 'staff', permissions: [Permission.TABLE_MANAGE] } },
      schema: {
        tags: ['admin-floor'],
        summary: 'Create a floor',
        body: AdminFloorCreateSchema,
        response: { 201: z.object({ id: UuidSchema }) },
      },
    },
    async (request, reply) => {
      const actor = requireActor(request);
      const id = uuidv7();
      await withTenantDb(pool, actor.tenantId, async (client) => {
        await client.query(
          `INSERT INTO floors (id, tenant_id, venue_id, name, sort, layout) VALUES ($1, $2, $3, $4, $5, '{"width":1000,"height":600}'::jsonb)`,
          [id, actor.tenantId, request.body.venueId, request.body.name, request.body.sort],
        );
      });
      return reply.code(201).send({ id });
    },
  );

  typed.post(
    '/v1/admin/sections',
    {
      config: { auth: { kind: 'staff', permissions: [Permission.TABLE_MANAGE] } },
      schema: {
        tags: ['admin-floor'],
        summary: 'Create a waiter section',
        body: AdminSectionCreateSchema,
        response: { 201: z.object({ id: UuidSchema }) },
      },
    },
    async (request, reply) => {
      const actor = requireActor(request);
      const id = uuidv7();
      await withTenantDb(pool, actor.tenantId, async (client) => {
        await client.query(
          `INSERT INTO sections (id, tenant_id, venue_id, name, color) VALUES ($1, $2, $3, $4, $5)`,
          [id, actor.tenantId, request.body.venueId, request.body.name, request.body.color],
        );
      });
      return reply.code(201).send({ id });
    },
  );

  typed.post(
    '/v1/admin/tables',
    {
      config: { auth: { kind: 'staff', permissions: [Permission.TABLE_MANAGE] } },
      schema: {
        tags: ['admin-floor'],
        summary: 'Create a table and initialize its active QR key',
        body: AdminTableCreateSchema,
        response: { 201: z.object({ id: UuidSchema, qrKeyVersion: z.number().int() }) },
      },
    },
    async (request, reply) => {
      const actor = requireActor(request);
      const id = uuidv7();
      const b = request.body;
      const secretEnc = encryptField(randomBytes(32).toString('base64url'), env.QR_KEY_ENCRYPTION_KEY);

      await withTenantDb(pool, actor.tenantId, async (client) => {
        await client.query(
          `INSERT INTO tables (id, tenant_id, floor_id, venue_id, code, label, seats, shape, x, y, w, h, rotation, section_id)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14)`,
          [
            id,
            actor.tenantId,
            b.floorId,
            b.venueId,
            b.code,
            b.label,
            b.seats,
            b.shape,
            b.x,
            b.y,
            b.w,
            b.h,
            b.rotation,
            b.sectionId ?? null,
          ],
        );
        await client.query(
          `INSERT INTO table_qr_keys (id, tenant_id, table_id, key_version, secret_enc, active)
           VALUES ($1, $2, $3, 1, $4, true)`,
          [uuidv7(), actor.tenantId, id, secretEnc],
        );
      });

      return reply.code(201).send({ id, qrKeyVersion: 1 });
    },
  );

  typed.patch(
    '/v1/admin/tables/:id',
    {
      config: { auth: { kind: 'staff', permissions: [Permission.TABLE_MANAGE] } },
      schema: {
        tags: ['admin-floor'],
        summary: 'Update table geometry, section, or status',
        params: z.object({ id: UuidSchema }),
        body: AdminTablePatchSchema,
        response: { 200: z.object({ updated: z.literal(true) }) },
      },
    },
    async (request) => {
      const actor = requireActor(request);
      const b = request.body;
      await withTenantDb(pool, actor.tenantId, async (client) => {
        const res = await client.query<{ venue_id: string; prev_status: string; next_status: string }>(
          `UPDATE tables SET
             label = COALESCE($2, label),
             seats = COALESCE($3, seats),
             shape = COALESCE($4, shape),
             x = COALESCE($5, x),
             y = COALESCE($6, y),
             w = COALESCE($7, w),
             h = COALESCE($8, h),
             rotation = COALESCE($9, rotation),
             section_id = COALESCE($10, section_id),
             status = COALESCE($11, status),
             updated_at = NOW()
           WHERE id = $1
           RETURNING venue_id, status AS next_status, status AS prev_status`,
          [
            request.params.id,
            b.label ?? null,
            b.seats ?? null,
            b.shape ?? null,
            b.x ?? null,
            b.y ?? null,
            b.w ?? null,
            b.h ?? null,
            b.rotation ?? null,
            b.sectionId ?? null,
            b.status ?? null,
          ],
        );
        if (res.rows.length === 0) {
          throw new AppError({ code: ErrorCode.RESOURCE_NOT_FOUND, httpStatus: 404, message: 'Table not found' });
        }
      });
      return { updated: true as const };
    },
  );

  typed.post(
    '/v1/admin/tables/:id/qr/rotate',
    {
      config: { auth: { kind: 'staff', permissions: [Permission.TABLE_MANAGE] } },
      schema: {
        tags: ['admin-floor'],
        summary: 'Rotate table QR HMAC key (invalidates old printed QRs)',
        params: z.object({ id: UuidSchema }),
        response: {
          200: z.object({
            tableId: UuidSchema,
            keyVersion: z.number().int().positive(),
            qrUrl: z.string(),
          }),
        },
      },
    },
    async (request) => {
      const actor = requireStaff(request, { httpStatus: 401, message: 'Unauthorized' });

      const secretPlain = randomBytes(32).toString('base64url');
      const secretEnc = encryptField(secretPlain, env.QR_KEY_ENCRYPTION_KEY);

      return withTenantDb(pool, actor.tenantId, async (client) => {
        const tableRes = await client.query<{ id: string; venue_id: string; code: string; slug: string }>(
          `SELECT t.id, t.venue_id, t.code, v.slug
           FROM tables t JOIN venues v ON v.id = t.venue_id
           WHERE t.id = $1 LIMIT 1`,
          [request.params.id],
        );
        const table = tableRes.rows[0];
        if (table === undefined) {
          throw new AppError({ code: ErrorCode.RESOURCE_NOT_FOUND, httpStatus: 404, message: 'Table not found' });
        }

        const maxVerRes = await client.query<{ max_ver: number }>(
          `SELECT COALESCE(MAX(key_version), 0)::int AS max_ver FROM table_qr_keys WHERE table_id = $1`,
          [table.id],
        );
        const nextVersion = (maxVerRes.rows[0]?.max_ver ?? 0) + 1;

        await client.query(
          `UPDATE table_qr_keys SET active = false, rotated_at = NOW() WHERE table_id = $1 AND active = true`,
          [table.id],
        );
        await client.query(
          `INSERT INTO table_qr_keys (id, tenant_id, table_id, key_version, secret_enc, active)
           VALUES ($1, $2, $3, $4, $5, true)`,
          [uuidv7(), actor.tenantId, table.id, nextVersion, secretEnc],
        );
        await client.query(
          `INSERT INTO audit_logs (id, tenant_id, actor_id, actor_type, action, entity, entity_id, after_json, ip)
           VALUES ($1, $2, $3, 'staff', 'qr.rotate', 'table', $4, $5::jsonb, $6)`,
          [
            uuidv7(),
            actor.tenantId,
            actor.userId,
            table.id,
            JSON.stringify({ keyVersion: nextVersion }),
            request.ip,
          ],
        );

        const sig = computeQrSignature(secretPlain, table.venue_id, table.id, nextVersion);
        return {
          tableId: table.id,
          keyVersion: nextVersion,
          qrUrl: buildTableQrUrl(env.GUEST_PUBLIC_URL, table.slug, table.code, sig, {
            mode: env.GUEST_URL_MODE,
            baseDomain: env.APP_BASE_DOMAIN,
          }),
        };
      });
    },
  );

  typed.get(
    '/v1/admin/qr/sheet',
    {
      config: { auth: { kind: 'staff', permissions: [Permission.TABLE_MANAGE] } },
      schema: {
        tags: ['admin-floor'],
        summary: 'Generate printable A4 HTML/SVG or PDF QR sheet for all venue tables',
        querystring: z.object({
          venueId: UuidSchema.optional(),
          format: z.enum(['html', 'pdf']).default('html'),
          template: z.enum(['grid', 'table_tent']).default('grid'),
        }),
      },
    },
    async (request, reply) => {
      const actor = requireActor(request);

      const cards = await withTenantDb(pool, actor.tenantId, async (client) => {
        let targetVenueId = request.query.venueId ?? actor.venueId;
        if (targetVenueId === null) {
          const vRes = await client.query<{ id: string }>(
            `SELECT id FROM venues ORDER BY created_at ASC LIMIT 1`,
          );
          targetVenueId = vRes.rows[0]?.id ?? null;
        }
        if (targetVenueId === null) {
          throw new AppError({ code: ErrorCode.RESOURCE_NOT_FOUND, httpStatus: 404, message: 'Venue not found' });
        }
        const venueExists = await client.query<{ id: string }>(
          `SELECT id FROM venues WHERE id = $1 LIMIT 1`,
          [targetVenueId],
        );
        if (venueExists.rows[0] === undefined) {
          throw new AppError({ code: ErrorCode.RESOURCE_NOT_FOUND, httpStatus: 404, message: 'Venue not found' });
        }
        const res = await client.query<{
          table_id: string;
          code: string;
          label: string;
          venue_slug: string;
          venue_name: string;
          key_version: number;
          secret_enc: string;
        }>(
          `SELECT t.id AS table_id, t.code, t.label, v.slug AS venue_slug, v.name AS venue_name,
                  qk.key_version, qk.secret_enc
           FROM tables t
           JOIN venues v ON v.id = t.venue_id
           JOIN LATERAL (
             SELECT key_version, secret_enc FROM table_qr_keys
             WHERE table_id = t.id AND active = true
             ORDER BY key_version DESC LIMIT 1
           ) qk ON true
           WHERE t.venue_id = $1
           ORDER BY t.code ASC`,
          [targetVenueId],
        );

        const out: Array<{ code: string; label: string; venueName: string; url: string; svg: string }> = [];
        for (const r of res.rows) {
          const secretPlain = decryptField(r.secret_enc, env.QR_KEY_ENCRYPTION_KEY);
          const sig = computeQrSignature(secretPlain, targetVenueId, r.table_id, r.key_version);
          const url = buildTableQrUrl(env.GUEST_PUBLIC_URL, r.venue_slug, r.code, sig, {
            mode: env.GUEST_URL_MODE,
            baseDomain: env.APP_BASE_DOMAIN,
          });
          const svg = await renderQrSvg(url);
          out.push({ code: r.code, label: r.label, venueName: r.venue_name, url, svg });
        }
        return out;
      });

      if (request.query.format === 'pdf') {
        const pdf = buildQrSheetPdfBuffer(cards);
        return reply
          .header('content-type', 'application/pdf')
          .header('content-disposition', 'inline; filename="tableflow-qr-sheet.pdf"')
          .send(pdf);
      }

      const isTableTent = request.query.template === 'table_tent';
      const htmlCards = cards
        .map((c) =>
          isTableTent
            ? `
          <div class="tent-card">
            <div class="tent-half tent-back">
              <div class="venue">${escapeHtml(c.venueName)}</div>
              <div class="label">${escapeHtml(c.label)} (${escapeHtml(c.code)})</div>
            </div>
            <div class="fold-line">--- FOLD HERE ---</div>
            <div class="tent-half tent-front">
              <div class="venue">${escapeHtml(c.venueName)}</div>
              <div class="qr">${c.svg}</div>
              <div class="label">${escapeHtml(c.label)} (${escapeHtml(c.code)})</div>
              <div class="hint">Scan to view menu, order &amp; pay</div>
            </div>
          </div>`
            : `
          <div class="card">
            <div class="venue">${escapeHtml(c.venueName)}</div>
            <div class="qr">${c.svg}</div>
            <div class="label">${escapeHtml(c.label)} (${escapeHtml(c.code)})</div>
            <div class="hint">Scan to view menu, order &amp; pay</div>
          </div>`,
        )
        .join('\n');

      const html = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<title>TableFlow Printable QR ${isTableTent ? 'Table Tents' : 'Sheet'}</title>
<style>
  @page { size: A4; margin: 12mm; }
  body { font-family: system-ui, sans-serif; margin: 0; padding: 16px; }
  .grid { display: grid; grid-template-columns: ${isTableTent ? 'repeat(2, 1fr)' : 'repeat(3, 1fr)'}; gap: 16px; }
  .card, .tent-card { border: 2px solid #0f172a; border-radius: 12px; padding: 12px; text-align: center; page-break-inside: avoid; }
  .tent-half { padding: 10px 6px; }
  .tent-back { transform: rotate(180deg); opacity: 0.9; }
  .fold-line { border-top: 1px dashed #64748b; margin: 8px 0; font-size: 9px; color: #64748b; letter-spacing: 1px; }
  .venue { font-weight: 700; font-size: 14px; margin-bottom: 6px; }
  .label { font-weight: 700; font-size: 18px; margin-top: 6px; }
  .hint { font-size: 11px; color: #475569; margin-top: 4px; }
</style>
</head>
<body>
  <div class="grid">${htmlCards}</div>
</body>
</html>`;

      return reply.header('content-type', 'text/html; charset=utf-8').send(html);
    },
  );
}
