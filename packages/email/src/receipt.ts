import {
  escapeHtml,
  formatMinorCurrency,
  formatVenueDateTime,
  type PublicReceiptView,
} from '@tableflow/shared';
import type { EmailAttachment } from './index.js';

function escapePdfText(text: string): string {
  // Strip non-printable or non-Latin1 characters for standard PDF Type1 Helvetica encoding
  return text
    .replace(/[^\x20-\x7e]/g, ' ')
    .replaceAll('\\', '\\\\')
    .replaceAll('(', '\\(')
    .replaceAll(')', '\\)');
}

/**
 * Generates a compact, valid PDF 1.4 tax receipt document using Type1 Helvetica without Chromium dependencies.
 */
export function generateReceiptPdfBuffer(receipt: PublicReceiptView): Buffer {
  const issuedStr = formatVenueDateTime(receipt.issuedAt, 'en', receipt.timezone);
  const linesText: string[] = [
    `${receipt.venueName} - Tax Receipt`,
    `Receipt #: ${receipt.receiptNumber} | Table: ${receipt.tableLabel} (${receipt.tableCode})`,
    `Date: ${issuedStr}`,
    ...Object.entries(receipt.taxIds).map(([k, v]) => `${k.toUpperCase()}: ${v}`),
    ...(receipt.venueAddress !== null ? [`Address: ${receipt.venueAddress}`] : []),
    '------------------------------------------------------------',
    ...receipt.lines.map(
      (l) =>
        `${l.qty}x ${l.description}  ${formatMinorCurrency(l.amountMinor, receipt.currency)}`,
    ),
    '------------------------------------------------------------',
    `Subtotal: ${formatMinorCurrency(receipt.subtotalMinor, receipt.currency)}`,
    ...(receipt.discountMinor > 0
      ? [`Discount: -${formatMinorCurrency(receipt.discountMinor, receipt.currency)}`]
      : []),
    ...(receipt.serviceChargeMinor > 0
      ? [`Service Charge: ${formatMinorCurrency(receipt.serviceChargeMinor, receipt.currency)}`]
      : []),
    `Tax: ${formatMinorCurrency(receipt.taxMinor, receipt.currency)}`,
    ...(receipt.taxBreakdown ?? []).map(
      (tb) => `  GST/VAT @ ${(tb.rateBps / 100).toFixed(2).replace(/\.00$/, '')}%: ${formatMinorCurrency(tb.taxMinor, receipt.currency)}`,
    ),
    ...(receipt.tipMinor > 0
      ? [`Tip: ${formatMinorCurrency(receipt.tipMinor, receipt.currency)}`]
      : []),
    `Total: ${formatMinorCurrency(receipt.totalMinor, receipt.currency)}`,
    `Paid: ${formatMinorCurrency(receipt.paidMinor, receipt.currency)}`,
    ...(receipt.receiptFooter !== null ? ['', receipt.receiptFooter] : []),
  ];

  const streamOps = ['BT', '/F1 11 Tf', '50 760 Td', '14 TL'];
  linesText.forEach((line, idx) => {
    const safe = escapePdfText(line);
    if (idx === 0) {
      streamOps.push(`(${safe}) Tj`);
    } else {
      streamOps.push(`T* (${safe}) Tj`);
    }
  });
  streamOps.push('ET');
  const contentStream = `${streamOps.join('\n')}\n`;

  const objects: string[] = [
    '1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n',
    '2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n',
    '3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>\nendobj\n',
    '4 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>\nendobj\n',
    `5 0 obj\n<< /Length ${Buffer.byteLength(contentStream, 'utf8')} >>\nstream\n${contentStream}endstream\nendobj\n`,
  ];

  const chunks: string[] = ['%PDF-1.4\n'];
  const offsets: number[] = [0];
  let currentOffset = Buffer.byteLength(chunks[0] ?? '', 'utf8');

  for (const obj of objects) {
    offsets.push(currentOffset);
    chunks.push(obj);
    currentOffset += Buffer.byteLength(obj, 'utf8');
  }

  const xrefOffset = currentOffset;
  chunks.push(`xref\n0 ${objects.length + 1}\n`);
  chunks.push('0000000000 65535 f \n');
  for (let i = 1; i < offsets.length; i += 1) {
    const off = offsets[i] ?? 0;
    chunks.push(`${String(off).padStart(10, '0')} 00000 n \n`);
  }
  chunks.push(`trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`);

  return Buffer.from(chunks.join(''), 'utf8');
}

const LABELS = {
  en: {
    title: 'Your Receipt',
    receiptNo: 'Receipt #',
    table: 'Table',
    items: 'Items',
    subtotal: 'Subtotal',
    discount: 'Discount',
    serviceCharge: 'Service Charge',
    tax: 'Tax',
    tip: 'Tip',
    rounding: 'Rounding',
    total: 'Total',
    paid: 'Paid',
    payments: 'Payments',
    viewOnline: 'View Online Receipt & Leave Feedback',
  },
  hi: {
    title: 'आपकी रसीद',
    receiptNo: 'रसीद संख्या',
    table: 'टेबल',
    items: 'व्यंजन',
    subtotal: 'उप-योग',
    discount: 'छूट',
    serviceCharge: 'सेवा शुल्क',
    tax: 'कर',
    tip: 'टिप',
    rounding: 'राउंडिंग',
    total: 'कुल राशि',
    paid: 'भुगतान',
    payments: 'भुगतान विवरण',
    viewOnline: 'ऑनलाइन रसीद देखें और रेटिंग दें',
  },
} as const;

export interface RenderedReceiptEmail {
  readonly subject: string;
  readonly html: string;
  readonly text: string;
  readonly attachment: EmailAttachment;
}

export function renderReceiptEmail(
  receipt: PublicReceiptView,
  publicReceiptUrl: string,
): RenderedReceiptEmail {
  const L = receipt.locale === 'hi' ? LABELS.hi : LABELS.en;
  const formattedDate = formatVenueDateTime(receipt.issuedAt, receipt.locale, receipt.timezone);
  const subject = `${L.title} · ${receipt.venueName} (${receipt.receiptNumber})`;

  const lineRowsHtml = receipt.lines
    .map(
      (l) => `<tr>
  <td style="padding:8px 0;border-bottom:1px solid #e2e8f0;">${l.qty}× ${escapeHtml(l.description)}</td>
  <td style="padding:8px 0;border-bottom:1px solid #e2e8f0;text-align:right;">${escapeHtml(formatMinorCurrency(l.amountMinor, receipt.currency))}</td>
</tr>`,
    )
    .join('\n');

  const paymentRowsHtml = receipt.payments
    .map(
      (p) =>
        `<li>${escapeHtml(p.method.toUpperCase())}: ${escapeHtml(formatMinorCurrency(p.amountMinor + p.tipMinor, receipt.currency))}</li>`,
    )
    .join('\n');

  const taxIdBadges = Object.entries(receipt.taxIds)
    .map(([k, v]) => `<span>${escapeHtml(k.toUpperCase())}: ${escapeHtml(v)}</span>`)
    .join(' · ');

  const html = `<!doctype html>
<html lang="${escapeHtml(receipt.locale)}">
<head>
<meta charset="utf-8" />
<meta name="color-scheme" content="light dark" />
<meta name="supported-color-schemes" content="light dark" />
<title>${escapeHtml(subject)}</title>
</head>
<body style="margin:0;padding:24px;background-color:#f8fafc;color:#0f172a;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',sans-serif;">
  <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="max-width:560px;margin:0 auto;background-color:#ffffff;color:#0f172a;border:1px solid #cbd5e1;border-radius:12px;padding:24px;">
    <tr><td>
      <h1 style="margin:0 0 6px;font-size:20px;">${escapeHtml(receipt.venueName)}</h1>
      <p style="margin:0 0 12px;font-size:13px;color:#475569;">${escapeHtml(L.title)} · ${escapeHtml(L.receiptNo)} ${escapeHtml(receipt.receiptNumber)} · ${escapeHtml(L.table)} ${escapeHtml(receipt.tableLabel)} (${escapeHtml(receipt.tableCode)})</p>
      <p style="margin:0 0 12px;font-size:12px;color:#475569;">${escapeHtml(formattedDate)}${taxIdBadges.length > 0 ? ` · ${taxIdBadges}` : ''}</p>
      ${receipt.venueAddress !== null ? `<p style="margin:0 0 14px;font-size:12px;color:#475569;">${escapeHtml(receipt.venueAddress)}</p>` : ''}
      <table width="100%" cellspacing="0" cellpadding="0" style="border-collapse:collapse;font-size:14px;">
        <thead>
          <tr><th align="left" style="padding:6px 0;border-bottom:2px solid #0f172a;">${escapeHtml(L.items)}</th><th align="right" style="padding:6px 0;border-bottom:2px solid #0f172a;">#</th></tr>
        </thead>
        <tbody>
          ${lineRowsHtml}
        </tbody>
      </table>
      <table width="100%" cellspacing="0" cellpadding="0" style="margin-top:14px;font-size:14px;">
        <tr><td>${escapeHtml(L.subtotal)}</td><td align="right">${escapeHtml(formatMinorCurrency(receipt.subtotalMinor, receipt.currency))}</td></tr>
        ${receipt.discountMinor > 0 ? `<tr><td>${escapeHtml(L.discount)}</td><td align="right">-${escapeHtml(formatMinorCurrency(receipt.discountMinor, receipt.currency))}</td></tr>` : ''}
        ${receipt.serviceChargeMinor > 0 ? `<tr><td>${escapeHtml(L.serviceCharge)}</td><td align="right">${escapeHtml(formatMinorCurrency(receipt.serviceChargeMinor, receipt.currency))}</td></tr>` : ''}
        <tr><td>${escapeHtml(L.tax)}</td><td align="right">${escapeHtml(formatMinorCurrency(receipt.taxMinor, receipt.currency))}</td></tr>${(receipt.taxBreakdown ?? []).map((tb) => `\n        <tr><td style="font-size:12px;color:#475569;padding-left:10px;">GST/VAT ${(tb.rateBps / 100).toFixed(2).replace(/\.00$/, '')}%</td><td align="right" style="font-size:12px;color:#475569;">${escapeHtml(formatMinorCurrency(tb.taxMinor, receipt.currency))}</td></tr>`).join('')}
        ${receipt.tipMinor > 0 ? `<tr><td>${escapeHtml(L.tip)}</td><td align="right">${escapeHtml(formatMinorCurrency(receipt.tipMinor, receipt.currency))}</td></tr>` : ''}
        ${receipt.roundingMinor !== 0 ? `<tr><td>${escapeHtml(L.rounding)}</td><td align="right">${escapeHtml(formatMinorCurrency(receipt.roundingMinor, receipt.currency))}</td></tr>` : ''}
        <tr><td style="padding-top:8px;font-weight:700;border-top:1px solid #cbd5e1;">${escapeHtml(L.total)}</td><td align="right" style="padding-top:8px;font-weight:700;border-top:1px solid #cbd5e1;">${escapeHtml(formatMinorCurrency(receipt.totalMinor, receipt.currency))}</td></tr>
        <tr><td>${escapeHtml(L.paid)}</td><td align="right">${escapeHtml(formatMinorCurrency(receipt.paidMinor, receipt.currency))}</td></tr>
      </table>
      ${receipt.payments.length > 0 ? `<p style="margin:14px 0 4px;font-size:13px;font-weight:600;">${escapeHtml(L.payments)}</p><ul style="margin:0;padding-left:18px;font-size:13px;">${paymentRowsHtml}</ul>` : ''}
      <p style="margin:18px 0 8px;">
        <a href="${escapeHtml(publicReceiptUrl)}" style="display:inline-block;padding:10px 16px;background-color:#b45309;color:#ffffff;text-decoration:none;border-radius:8px;font-weight:600;">${escapeHtml(L.viewOnline)}</a>
      </p>
      ${receipt.receiptFooter !== null ? `<p style="margin:12px 0 0;font-size:12px;color:#64748b;">${escapeHtml(receipt.receiptFooter)}</p>` : ''}
    </td></tr>
  </table>
</body>
</html>`;

  const text = [
    `${receipt.venueName} — ${L.title}`,
    `${L.receiptNo}: ${receipt.receiptNumber} | ${L.table}: ${receipt.tableLabel} (${receipt.tableCode})`,
    formattedDate,
    '',
    ...receipt.lines.map(
      (l) => `- ${l.qty}x ${l.description}: ${formatMinorCurrency(l.amountMinor, receipt.currency)}`,
    ),
    '',
    `${L.subtotal}: ${formatMinorCurrency(receipt.subtotalMinor, receipt.currency)}`,
    ...(receipt.discountMinor > 0
      ? [`${L.discount}: -${formatMinorCurrency(receipt.discountMinor, receipt.currency)}`]
      : []),
    ...(receipt.serviceChargeMinor > 0
      ? [`${L.serviceCharge}: ${formatMinorCurrency(receipt.serviceChargeMinor, receipt.currency)}`]
      : []),
    `${L.tax}: ${formatMinorCurrency(receipt.taxMinor, receipt.currency)}`,
    ...(receipt.taxBreakdown ?? []).map(
      (tb) => `  - ${(tb.rateBps / 100).toFixed(2).replace(/\.00$/, '')}%: ${formatMinorCurrency(tb.taxMinor, receipt.currency)}`,
    ),
    ...(receipt.tipMinor > 0
      ? [`${L.tip}: ${formatMinorCurrency(receipt.tipMinor, receipt.currency)}`]
      : []),
    `${L.total}: ${formatMinorCurrency(receipt.totalMinor, receipt.currency)}`,
    `${L.paid}: ${formatMinorCurrency(receipt.paidMinor, receipt.currency)}`,
    '',
    `${L.viewOnline}: ${publicReceiptUrl}`,
    ...(receipt.receiptFooter !== null ? ['', receipt.receiptFooter] : []),
  ].join('\n');

  const pdfBuffer = generateReceiptPdfBuffer(receipt);

  return {
    subject,
    html,
    text,
    attachment: {
      filename: `receipt-${receipt.receiptNumber}.pdf`,
      contentType: 'application/pdf',
      content: pdfBuffer,
    },
  };
}
