import {
  type BankTransferInstructions,
  type BillView,
  type EventEnvelope,
  type FeedbackCategory,
  type GameMode,
  type GameRoomView,
  type GameType,
  type GuestCartStateResponse,
  type GuestLoyaltySummary,
  type GuestReceiptStatus,
  type GuestRedeemResult,
  type GuestReviewResult,
  type GuestWifiView,
  type LeaderboardEntry,
  type OrderSummary,
  type PaymentMethodName,
  type PublicMenuItem,
  type PublicMenuResponse,
  type PublicModifierGroup,
  type PublicReceiptView,
  type PublicVenueResponse,
  type ServiceRequestType,
  type ServiceRequestView,
  type SessionResolveResponse,
  type SplitMode,
  type SupportedLocale,
} from '@tableflow/shared';

export type PublicVenue = PublicVenueResponse;
export type PublicMenu = PublicMenuResponse;
export type {
  BillView,
  FeedbackCategory,
  GameMode,
  GameRoomView,
  GameType,
  GuestLoyaltySummary,
  GuestReceiptStatus,
  GuestRedeemResult,
  GuestReviewResult,
  GuestWifiView,
  LeaderboardEntry,
  PaymentMethodName,
  PublicMenuItem,
  PublicModifierGroup,
  PublicReceiptView,
  SplitMode,
};
export type SessionResolveResult = SessionResolveResponse;
export type GuestCartState = GuestCartStateResponse;

export interface ApiErrorPayload {
  readonly status: number;
  readonly code?: string;
  readonly message: string;
  readonly details?: {
    readonly unavailableCartItemIds?: readonly string[];
    readonly availableCartItemIds?: readonly string[];
    readonly code?: string;
    readonly retryAfterSeconds?: number;
    readonly bill?: BillView;
  };
}

export class GuestApiError extends Error {
  readonly payload: ApiErrorPayload;

  constructor(payload: ApiErrorPayload) {
    super(payload.message);
    this.name = 'GuestApiError';
    this.payload = payload;
  }
}

export function getApiBaseUrl(
  envOverride?: Record<string, string | undefined>,
): string {
  const configured =
    envOverride !== undefined
      ? envOverride['NEXT_PUBLIC_API_URL']
      : typeof process !== 'undefined'
        ? process.env.NEXT_PUBLIC_API_URL
        : undefined;
  if (configured !== undefined && configured.length > 0) {
    return configured.replace(/\/+$/, '');
  }
  return 'http://localhost:4000';
}

async function apiFetch<T>(
  path: string,
  options: RequestInit & { token?: string | null } = {},
): Promise<T> {
  const { token, headers: rawHeaders, ...rest } = options;
  const headers = new Headers(rawHeaders);
  if (rest.body !== undefined && !headers.has('content-type')) {
    headers.set('content-type', 'application/json');
  }
  if (token !== undefined && token !== null && token.length > 0) {
    headers.set('authorization', `Bearer ${token}`);
  }

  const res = await fetch(`${getApiBaseUrl()}${path}`, {
    ...rest,
    headers,
    credentials: 'include',
  });

  if (!res.ok) {
    let parsed: { detail?: string; message?: string; code?: string; details?: Record<string, unknown> } = {};
    try {
      parsed = (await res.json()) as typeof parsed;
    } catch {
      parsed = {};
    }
    throw new GuestApiError({
      status: res.status,
      ...(parsed.code !== undefined ? { code: parsed.code } : {}),
      message: parsed.detail ?? parsed.message ?? `Request failed (${res.status})`,
      ...(parsed.details !== undefined
        ? { details: parsed.details as NonNullable<ApiErrorPayload['details']> }
        : {}),
    });
  }

  if (res.status === 204) {
    return undefined as T;
  }
  return (await res.json()) as T;
}

export async function fetchPublicVenue(venueSlug: string): Promise<PublicVenue> {
  return apiFetch<PublicVenue>(`/v1/public/venues/${encodeURIComponent(venueSlug)}`);
}

export async function fetchPublicMenu(
  venueSlug: string,
  lang: string,
  bypassCache = false,
): Promise<PublicMenu> {
  return apiFetch<PublicMenu>(
    `/v1/public/venues/${encodeURIComponent(venueSlug)}/menu?lang=${encodeURIComponent(lang)}`,
    bypassCache ? { cache: 'no-store' } : {},
  );
}

export async function resolveTableSession(input: {
  venueSlug: string;
  tableCode: string;
  k: string;
  displayName?: string;
  joinCode?: string;
}): Promise<SessionResolveResult> {
  return apiFetch<SessionResolveResult>('/v1/guest/sessions/resolve', {
    method: 'POST',
    body: JSON.stringify(input),
  });
}

export async function verifySessionStaffCode(
  sessionId: string,
  code: string,
  displayName?: string,
): Promise<SessionResolveResult> {
  return apiFetch<SessionResolveResult>(`/v1/guest/sessions/${encodeURIComponent(sessionId)}/code`, {
    method: 'POST',
    body: JSON.stringify({ code, ...(displayName !== undefined ? { displayName } : {}) }),
  });
}

export async function createHostJoinRequest(
  sessionId: string,
  displayName: string,
): Promise<{ requestId: string; status: 'pending' }> {
  return apiFetch(`/v1/guest/sessions/${encodeURIComponent(sessionId)}/join-requests`, {
    method: 'POST',
    body: JSON.stringify({ displayName }),
  });
}

export interface GuestSessionSnapshot {
  readonly session: {
    readonly id: string;
    readonly code: string;
    readonly status: string;
    readonly locale: string;
    readonly version: number;
  };
  readonly table: { readonly id: string; readonly code: string; readonly label: string } | null;
  readonly currentParticipantId: string;
  readonly participants: ReadonlyArray<{
    readonly id: string;
    readonly display_name: string;
    readonly is_host: boolean;
    readonly excluded_allergens: readonly string[];
  }>;
}

export async function fetchGuestSessionSnapshot(token?: string | null): Promise<GuestSessionSnapshot> {
  return apiFetch<GuestSessionSnapshot>('/v1/guest/session', token !== undefined && token !== null ? { token } : {});
}

export async function updateGuestParticipant(
  token: string,
  patch: {
    displayName?: string;
    locale?: string;
    excludedAllergens?: readonly string[];
  },
): Promise<{ updated: true }> {
  return apiFetch('/v1/guest/participant', {
    method: 'PATCH',
    token,
    body: JSON.stringify(patch),
  });
}

export async function fetchGuestCartState(token?: string | null): Promise<GuestCartState> {
  return apiFetch<GuestCartState>('/v1/guest/cart', token !== undefined && token !== null ? { token } : {});
}

export async function upsertGuestCartItem(
  token: string,
  input: {
    cartItemId?: string;
    itemId: string;
    variantId?: string | null;
    modifierIds?: readonly string[];
    qty: number;
    notes?: string | null;
  },
  idempotencyKey?: string,
): Promise<{ cartId: string; cartItemId: string; version: number }> {
  return apiFetch('/v1/guest/cart/items', {
    method: 'PUT',
    token,
    ...(idempotencyKey !== undefined ? { headers: { 'idempotency-key': idempotencyKey } } : {}),
    body: JSON.stringify(input),
  });
}

export async function removeGuestCartItem(
  token: string,
  cartItemId: string,
): Promise<{ removed: true; version: number }> {
  return apiFetch(`/v1/guest/cart/items/${encodeURIComponent(cartItemId)}`, {
    method: 'DELETE',
    token,
  });
}

export async function submitGuestOrder(
  token: string,
  input: { ageConfirmed: boolean; expectedCartVersion?: number },
  idempotencyKey: string,
): Promise<OrderSummary> {
  return apiFetch<OrderSummary>('/v1/guest/orders', {
    method: 'POST',
    token,
    headers: { 'idempotency-key': idempotencyKey },
    body: JSON.stringify(input),
  });
}

export async function cancelGuestOrder(
  token: string,
  orderId: string,
): Promise<{ id: string; status: string }> {
  return apiFetch(`/v1/guest/orders/${encodeURIComponent(orderId)}/cancel`, {
    method: 'POST',
    token,
    body: JSON.stringify({}),
  });
}

export async function syncGuestRoomEvents(
  token: string,
  room: string,
  sinceSeq: number,
): Promise<{ room: string; events: readonly EventEnvelope[] }> {
  return apiFetch(
    `/v1/sync?room=${encodeURIComponent(room)}&sinceSeq=${encodeURIComponent(String(sinceSeq))}`,
    { token },
  );
}

export async function sendServiceRequest(
  token: string,
  type: ServiceRequestType,
  note: string | null,
): Promise<ServiceRequestView & { coalesced: boolean }> {
  return apiFetch('/v1/guest/service-requests', {
    method: 'POST',
    token,
    body: JSON.stringify({ type, ...(note !== null ? { note } : {}) }),
  });
}

export async function fetchGuestBill(token: string): Promise<BillView> {
  return apiFetch('/v1/guest/bill', { token });
}

export async function claimGuestBillLine(
  token: string,
  billLineId: string,
  action: 'claim' | 'release',
): Promise<BillView> {
  return apiFetch('/v1/guest/bill/claim', {
    method: 'POST',
    token,
    body: JSON.stringify({ billLineId, action }),
  });
}

export interface GuestPaymentIntentResult {
  readonly payment: {
    readonly id: string;
    readonly billId: string;
    readonly method: string;
    readonly provider: string;
    readonly providerRef: string | null;
    readonly amountMinor: number;
    readonly tipMinor: number;
    readonly status: string;
    readonly clientSecret: string | null;
    readonly transferInstructions?: BankTransferInstructions;
  };
  readonly bill: BillView;
}

export async function createGuestPaymentIntent(
  token: string,
  input: {
    readonly method: PaymentMethodName;
    readonly mode: SplitMode;
    readonly ways?: number;
    readonly lineIds?: readonly string[];
    readonly customAmountMinor?: number;
    readonly tipMinor: number;
    readonly roundUpToMinor?: number;
    readonly tipRecipientUserId?: string;
    readonly billVersion: number;
  },
  idempotencyKey: string,
): Promise<GuestPaymentIntentResult> {
  return apiFetch('/v1/guest/bill/payments/intent', {
    method: 'POST',
    token,
    headers: { 'idempotency-key': idempotencyKey },
    body: JSON.stringify(input),
  });
}

export async function simulateMockWebhookCapture(
  providerRef: string,
  eventId: string,
): Promise<{ received: boolean; duplicate: boolean; status: string }> {
  return apiFetch('/v1/webhooks/mock', {
    method: 'POST',
    body: JSON.stringify({
      eventId,
      type: 'payment.captured',
      providerRef,
      status: 'captured',
    }),
  });
}

export async function fetchGuestReceiptStatus(token: string): Promise<GuestReceiptStatus> {
  return apiFetch('/v1/guest/receipt', { token });
}

export async function setGuestReceiptEmail(
  token: string,
  input: {
    readonly email: string;
    readonly marketingConsent: boolean;
    readonly locale?: SupportedLocale | undefined;
  },
): Promise<GuestReceiptStatus> {
  return apiFetch('/v1/guest/receipt-email', {
    method: 'POST',
    token,
    body: JSON.stringify(input),
  });
}

export async function fetchPublicReceipt(tokenParam: string): Promise<PublicReceiptView> {
  return apiFetch(`/v1/r/${encodeURIComponent(tokenParam)}`);
}

export async function submitGuestReview(
  token: string,
  rating: number,
  comment: string | null,
): Promise<GuestReviewResult> {
  return apiFetch('/v1/guest/reviews', {
    method: 'POST',
    token,
    body: JSON.stringify({ rating, ...(comment !== null ? { comment } : {}) }),
  });
}

export async function trackGoogleReviewClick(token: string): Promise<{ tracked: boolean }> {
  return apiFetch('/v1/guest/reviews/google-click', {
    method: 'POST',
    token,
    body: JSON.stringify({}),
  });
}

export async function submitGuestFeedback(
  token: string,
  input: {
    readonly category: FeedbackCategory;
    readonly message: string;
    readonly contactOk: boolean;
  },
): Promise<{ id: string; category: string; createdAt: string }> {
  return apiFetch('/v1/guest/feedback', {
    method: 'POST',
    token,
    body: JSON.stringify(input),
  });
}

export async function fetchGuestWifi(token: string): Promise<GuestWifiView> {
  return apiFetch('/v1/guest/wifi', { token });
}

export async function fetchGuestRewards(token: string): Promise<GuestLoyaltySummary> {
  return apiFetch('/v1/guest/rewards', { token });
}

export async function optInGuestLoyalty(
  token: string,
  input: { readonly email?: string; readonly phone?: string; readonly marketingConsent?: boolean },
): Promise<GuestLoyaltySummary> {
  return apiFetch('/v1/guest/loyalty/opt-in', {
    method: 'POST',
    token,
    body: JSON.stringify(input),
  });
}

export async function redeemGuestReward(
  token: string,
  rewardId: string,
): Promise<GuestRedeemResult> {
  return apiFetch(`/v1/guest/rewards/${encodeURIComponent(rewardId)}/redeem`, {
    method: 'POST',
    token,
    body: JSON.stringify({}),
  });
}

export async function createGuestGameRoom(
  token: string,
  gameType: GameType,
  mode: GameMode,
): Promise<GameRoomView> {
  return apiFetch('/v1/guest/games/rooms', {
    method: 'POST',
    token,
    body: JSON.stringify({ gameType, mode }),
  });
}

export async function listGuestGameRooms(
  token: string,
): Promise<{ readonly rooms: readonly GameRoomView[] }> {
  return apiFetch('/v1/guest/games/rooms', { token });
}

export async function fetchGuestGameRoom(
  token: string,
  roomId: string,
): Promise<GameRoomView> {
  return apiFetch(`/v1/guest/games/${encodeURIComponent(roomId)}`, { token });
}

export async function joinGuestGameRoom(
  token: string,
  roomId: string,
): Promise<GameRoomView> {
  return apiFetch(`/v1/guest/games/${encodeURIComponent(roomId)}/join`, {
    method: 'POST',
    token,
    body: JSON.stringify({}),
  });
}

export async function makeGuestGameMove(
  token: string,
  roomId: string,
  move: Record<string, unknown>,
): Promise<GameRoomView> {
  return apiFetch(`/v1/guest/games/${encodeURIComponent(roomId)}/move`, {
    method: 'POST',
    token,
    body: JSON.stringify({ move }),
  });
}

export async function fetchGuestLeaderboard(
  token: string,
): Promise<{ readonly entries: readonly LeaderboardEntry[] }> {
  return apiFetch('/v1/guest/games/leaderboard', { token });
}

export interface GuestPrivacyExportData {
  readonly exportedAt: string;
  readonly participant: {
    readonly id: string;
    readonly sessionId: string;
    readonly displayName: string;
    readonly excludedAllergens: readonly string[];
    readonly joinedAt: string;
    readonly guestProfileId: string | null;
  };
  readonly profile: {
    readonly id: string;
    readonly email: string | null;
    readonly phone: string | null;
    readonly marketingConsent: boolean;
    readonly locale: string;
    readonly verifiedAt: string | null;
  } | null;
  readonly loyalty: {
    readonly pointsBalance: number;
    readonly lifetimePoints: number;
    readonly tier: string;
  } | null;
  readonly orders: ReadonlyArray<{
    readonly id: string;
    readonly number: string;
    readonly status: string;
    readonly subtotalMinor: number;
    readonly placedAt: string;
  }>;
  readonly reviews: ReadonlyArray<{
    readonly id: string;
    readonly rating: number;
    readonly comment: string | null;
    readonly createdAt: string;
  }>;
}

export async function fetchGuestPrivacyExport(token: string): Promise<GuestPrivacyExportData> {
  return apiFetch<GuestPrivacyExportData>('/v1/guest/privacy/export', { token });
}

export async function eraseGuestPrivacyData(token: string): Promise<{
  readonly erased: true;
  readonly participantId: string;
  readonly anonymizedProfileId: string | null;
  readonly clearedReceiptEmails: number;
}> {
  return apiFetch('/v1/guest/privacy/erase', {
    method: 'POST',
    token,
    body: JSON.stringify({}),
  });
}

export async function registerGuestPushSubscription(
  token: string,
  sub: { readonly endpoint: string; readonly keys: { readonly p256dh: string; readonly auth: string } },
): Promise<{ readonly id: string; readonly sessionId: string; readonly actorKind: 'guest' }> {
  return apiFetch('/v1/guest/push/subscriptions', {
    method: 'POST',
    token,
    body: JSON.stringify(sub),
  });
}
