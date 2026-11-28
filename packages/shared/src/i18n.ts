import { z } from 'zod';

export const SupportedLocaleSchema = z.enum(['en', 'hi']);
export type SupportedLocale = z.infer<typeof SupportedLocaleSchema>;

const MESSAGES: Record<SupportedLocale, Record<string, string>> = {
  en: {
    'common.loading': 'Loading…',
    'common.retry': 'Retry',
    'common.offline': 'You are offline. Showing saved menu.',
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
  },
  hi: {
    'common.loading': 'लोड हो रहा है…',
    'common.retry': 'पुनः प्रयास करें',
    'common.offline': 'आप ऑफ़लाइन हैं। सहेजा गया मेनू दिखाया जा रहा है।',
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
  },
};

export function translate(
  locale: SupportedLocale,
  key: string,
  params?: Record<string, string | number>,
): string {
  const dict = MESSAGES[locale];
  const fallback = MESSAGES.en;
  let template = dict[key] ?? fallback[key] ?? key;

  if (params !== undefined) {
    for (const [paramKey, paramValue] of Object.entries(params)) {
      template = template.replaceAll(`{${paramKey}}`, String(paramValue));
    }
  }
  return template;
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
