export type SupportedLocale = 'en' | 'hi';
export { computeUnitPriceWithModifiers } from './ordering.js';

let lastTimestampMs = 0;
let sequenceCounter = 0;

/**
 * Generates an RFC-9562 time-sortable UUIDv7 string using CSPRNG bytes.
 */
export function uuidv7(nowMs: number = Date.now()): string {
  const ts = Math.max(0, Math.floor(nowMs));
  if (ts > lastTimestampMs) {
    lastTimestampMs = ts;
    sequenceCounter = 0;
  } else {
    sequenceCounter = (sequenceCounter + 1) & 0x0fff;
    if (sequenceCounter === 0) {
      lastTimestampMs += 1;
    }
  }

  const effectiveTs = lastTimestampMs;
  const bytes = new Uint8Array(16);
  globalThis.crypto.getRandomValues(bytes);

  bytes[0] = Math.floor(effectiveTs / 2 ** 40) & 0xff;
  bytes[1] = Math.floor(effectiveTs / 2 ** 32) & 0xff;
  bytes[2] = (effectiveTs >>> 24) & 0xff;
  bytes[3] = (effectiveTs >>> 16) & 0xff;
  bytes[4] = (effectiveTs >>> 8) & 0xff;
  bytes[5] = effectiveTs & 0xff;

  bytes[6] = 0x70 | ((sequenceCounter >>> 8) & 0x0f);
  bytes[7] = sequenceCounter & 0xff;

  const b8 = bytes[8] ?? 0;
  bytes[8] = (b8 & 0x3f) | 0x80;

  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20, 32)}`;
}

export const CURRENCY_EXPONENTS: Readonly<Record<string, number>> = {
  BHD: 3,
  IQD: 3,
  JOD: 3,
  KWD: 3,
  LYD: 3,
  OMR: 3,
  TND: 3,
  BIF: 0,
  CLP: 0,
  DJF: 0,
  GNF: 0,
  ISK: 0,
  JPY: 0,
  KMF: 0,
  KRW: 0,
  PYG: 0,
  RWF: 0,
  UGX: 0,
  VND: 0,
  VUV: 0,
  XAF: 0,
  XOF: 0,
  XPF: 0,
  AED: 2,
  AUD: 2,
  CAD: 2,
  CHF: 2,
  CNY: 2,
  EUR: 2,
  GBP: 2,
  HKD: 2,
  IDR: 2,
  INR: 2,
  MYR: 2,
  NZD: 2,
  PHP: 2,
  QAR: 2,
  SAR: 2,
  SGD: 2,
  THB: 2,
  TRY: 2,
  TWD: 2,
  USD: 2,
  ZAR: 2,
};

export function getCurrencyExponent(currency: string): number {
  const upper = currency.toUpperCase();
  const exp = CURRENCY_EXPONENTS[upper];
  return exp !== undefined ? exp : 2;
}

export function formatMinorCurrency(
  amountMinor: number,
  currency: string,
  locale = 'en-IN',
): string {
  if (!Number.isSafeInteger(amountMinor)) {
    throw new RangeError('amountMinor must be a safe integer in minor units');
  }
  const code = currency.toUpperCase();
  const exponent = getCurrencyExponent(code);
  const major = amountMinor / 10 ** exponent;
  return new Intl.NumberFormat(locale, {
    style: 'currency',
    currency: code,
    minimumFractionDigits: exponent,
    maximumFractionDigits: exponent,
  }).format(major);
}

const RTL_LOCALES = new Set(['ar', 'he', 'ur', 'fa', 'ps', 'dv']);

export function getLocaleDirection(locale: string): 'ltr' | 'rtl' {
  const base = locale.split(/[-_]/)[0]?.toLowerCase() ?? 'en';
  return RTL_LOCALES.has(base) ? 'rtl' : 'ltr';
}

export const CLIENT_MESSAGES: Record<SupportedLocale, Record<string, string>> = {
  en: {
    'common.loading': 'Loading…',
    'common.retry': 'Retry',
    'common.offline': 'You are offline. Showing saved menu.',
    'common.close': 'Close',
    'common.save': 'Save',
    'guest.callWaiter': 'Call waiter',
    'guest.tableLabel': 'Table {table}',
    'guest.allergenDisclaimer':
      'Allergen info is provided in good faith; please inform your server of severe allergies.',
    'order.status.submitted': 'Sent to staff',
    'order.status.confirmed': 'Confirmed',
    'order.status.in_progress': 'Cooking',
    'order.status.ready': 'Ready',
    'order.status.completed': 'Served',
    'guest.cart': 'Table Cart',
    'guest.addToCart': 'Add to cart',
    'guest.placeOrder': 'Place order',
    'guest.cancelOrder': 'Cancel order',
    'guest.emptyCart': 'Your shared table cart is empty.',
    'guest.searchPlaceholder': 'Search dishes or ingredients…',
    'guest.ageCheckNotice': 'This order contains 21+ beverages. Staff will verify ID.',
    'guest.payBill': 'Pay / Split Bill',
    'guest.receiptAndReview': 'Receipt & Review',
    'guest.wifiAndGames': 'Wi-Fi & Games',
    'guest.reviewPrompt': 'How was your experience today?',
    'guest.googleShare': 'Share on Google',
    'admin.deals': 'Deals & Simulator',
    'admin.reports': 'Reports & CSV',
    'admin.settings': 'Settings & Flags',
    'admin.auditLog': 'Audit Log',
  },
  hi: {
    'common.loading': 'लोड हो रहा है…',
    'common.retry': 'पुनः प्रयास करें',
    'common.offline': 'आप ऑफ़लाइन हैं। सहेजा गया मेनू दिखाया जा रहा है।',
    'common.close': 'बंद करें',
    'common.save': 'सहेजें',
    'guest.callWaiter': 'वेटर बुलाएँ',
    'guest.tableLabel': 'टेबल {table}',
    'guest.allergenDisclaimer':
      'एलर्जी की जानकारी सद्भावना में दी गई है; गंभीर एलर्जी होने पर कृपया स्टाफ को बताएँ।',
    'order.status.submitted': 'स्टाफ को भेजा गया',
    'order.status.confirmed': 'पुष्टि हो गई',
    'order.status.in_progress': 'पक रहा है',
    'order.status.ready': 'तैयार है',
    'order.status.completed': 'परोसा गया',
    'guest.cart': 'टेबल कार्ट',
    'guest.addToCart': 'कार्ट में जोड़ें',
    'guest.placeOrder': 'ऑर्डर भेजें',
    'guest.cancelOrder': 'ऑर्डर रद्द करें',
    'guest.emptyCart': 'आपका साझा टेबल कार्ट खाली है।',
    'guest.searchPlaceholder': 'व्यंजन या सामग्री खोजें…',
    'guest.ageCheckNotice': 'इस ऑर्डर में 21+ पेय शामिल हैं। स्टाफ आईडी जाँच करेगा।',
    'guest.payBill': 'बिल / भुगतान',
    'guest.receiptAndReview': 'रसीद और समीक्षा',
    'guest.wifiAndGames': 'वाई-फ़ाई और गेम्स',
    'guest.reviewPrompt': 'आज आपका अनुभव कैसा रहा?',
    'guest.googleShare': 'Google पर साझा करें',
    'admin.deals': 'ऑफ़र और सिम्युलेटर',
    'admin.reports': 'रिपोर्ट और CSV',
    'admin.settings': 'सेटिंग्स और फ़्लैग्स',
    'admin.auditLog': 'ऑडिट लॉग',
  },
};

export function translate(
  locale: string,
  key: string,
  params?: Record<string, string | number>,
): string {
  const dict = (CLIENT_MESSAGES as Record<string, Record<string, string> | undefined>)[locale];
  const fallback = CLIENT_MESSAGES.en;
  let template = dict?.[key] ?? fallback[key] ?? key;

  if (params !== undefined) {
    for (const [paramKey, paramValue] of Object.entries(params)) {
      template = template.replaceAll(`{${paramKey}}`, String(paramValue));
    }
  }
  return template;
}

export function computeRoundUpTipMinor(
  amountMinor: number,
  baseTipMinor: number,
  roundUpToMinor?: number,
): number {
  const cleanAmount = Math.max(0, Math.round(amountMinor));
  const cleanBaseTip = Math.max(0, Math.round(baseTipMinor));
  if (roundUpToMinor === undefined || roundUpToMinor <= 1) {
    return cleanBaseTip;
  }
  const subtotal = cleanAmount + cleanBaseTip;
  const remainder = subtotal % roundUpToMinor;
  if (remainder === 0) {
    return cleanBaseTip;
  }
  return cleanBaseTip + (roundUpToMinor - remainder);
}

function buildTrigramsClient(text: string): Set<string> {
  const normalized = `  ${text.toLowerCase().trim()} `;
  const set = new Set<string>();
  for (let i = 0; i <= normalized.length - 3; i += 1) {
    set.add(normalized.slice(i, i + 3));
  }
  return set;
}

export function fuzzyMatchesQuery(
  query: string,
  ...fields: readonly (string | null | undefined)[]
): boolean {
  const q = query.trim().toLowerCase();
  if (q.length === 0) {
    return true;
  }
  const haystack = fields
    .filter((f): f is string => typeof f === 'string' && f.length > 0)
    .join(' ')
    .toLowerCase();
  if (haystack.includes(q)) {
    return true;
  }
  if (q.length < 3) {
    return false;
  }
  const qTri = buildTrigramsClient(q);
  const words = haystack.split(/\s+/).filter((w) => w.length >= 2);
  for (const word of words) {
    const wTri = buildTrigramsClient(word);
    let overlap = 0;
    for (const tri of qTri) {
      if (wTri.has(tri)) {
        overlap += 1;
      }
    }
    const union = qTri.size + wTri.size - overlap;
    if (union > 0 && overlap / union >= 0.25) {
      return true;
    }
  }
  return false;
}
