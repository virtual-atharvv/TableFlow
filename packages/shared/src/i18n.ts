import { z } from 'zod';
import { CLIENT_MESSAGES, getLocaleDirection, translate } from './client.js';

export const SupportedLocaleSchema = z.enum(['en', 'hi']);
export type SupportedLocale = z.infer<typeof SupportedLocaleSchema>;

export { getLocaleDirection, translate };

export function listMessageKeys(): readonly string[] {
  return Object.keys(CLIENT_MESSAGES.en);
}

export function formatVenueDateTime(
  isoUtc: string | Date,
  locale: string,
  timeZone: string,
): string {
  const date = typeof isoUtc === 'string' ? new Date(isoUtc) : isoUtc;
  return new Intl.DateTimeFormat(locale, {
    timeZone,
    dateStyle: 'medium',
    timeStyle: 'short',
  }).format(date);
}

const HTML_ESCAPE_MAP: Readonly<Record<string, string>> = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#39;',
};

export function escapeHtml(text: string): string {
  return text.replace(/[&<>"']/g, (ch) => HTML_ESCAPE_MAP[ch] ?? ch);
}

/**
 * Expands UI strings ~35% with accented markers to detect layout clipping/overflow during testing.
 */
export function pseudoLocalize(text: string): string {
  const map: Record<string, string> = {
    a: 'á',
    e: 'é',
    i: 'í',
    o: 'ó',
    u: 'ú',
    A: 'Á',
    E: 'É',
    I: 'Í',
    O: 'Ó',
    U: 'Ú',
  };
  const transformed = Array.from(text, (ch) => map[ch] ?? ch).join('');
  return `[!! ${transformed} !!]`;
}
