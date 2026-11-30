import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  cancelGuestOrder,
  claimGuestBillLine,
  createGuestGameRoom,
  createHostJoinRequest,
  eraseGuestPrivacyData,
  fetchGuestBill,
  fetchGuestGameRoom,
  fetchGuestLeaderboard,
  fetchGuestPrivacyExport,
  fetchGuestReceiptStatus,
  fetchGuestRewards,
  fetchGuestWifi,
  fetchPublicMenu,
  fetchPublicReceipt,
  getApiBaseUrl,
  GuestApiError,
  joinGuestGameRoom,
  listGuestGameRooms,
  makeGuestGameMove,
  optInGuestLoyalty,
  redeemGuestReward,
  removeGuestCartItem,
  sendServiceRequest,
  setGuestReceiptEmail,
  simulateMockWebhookCapture,
  submitGuestFeedback,
  submitGuestReview,
  syncGuestRoomEvents,
  trackGoogleReviewClick,
  updateGuestParticipant,
  verifySessionStaffCode,
} from './guest-api.js';

afterEach(() => {
  vi.restoreAllMocks();
});

describe('guest-api catalog cache bypass, error handling & endpoint wrappers', () => {
  it('passes cache no-store when bypassCache is true in fetchPublicMenu', async () => {
    expect(getApiBaseUrl({})).toBe('http://localhost:4000');
    expect(getApiBaseUrl({ NEXT_PUBLIC_API_URL: 'http://127.0.0.1:4000/' })).toBe(
      'http://127.0.0.1:4000',
    );
    expect(getApiBaseUrl()).toMatch(/^https?:\/\//);
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ menus: [] }), { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);

    await fetchPublicMenu('spiceco', 'en', true);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const callInit = (fetchMock.mock.calls as unknown[][])[0]?.[1] as RequestInit | undefined;
    expect(callInit?.cache).toBe('no-store');
  });

  it('fetches game room state and exercises REST endpoints, 204 responses, and GuestApiError branches', async () => {
    const fetchMock = vi.fn(
      async () =>
        new Response(JSON.stringify({ id: 'room-1', gameType: 'tictactoe', status: 'active' }), {
          status: 200,
        }),
    );
    vi.stubGlobal('fetch', fetchMock);

    const rm = await fetchGuestGameRoom('tok-123', 'room-1');
    expect(rm.id).toBe('room-1');
    const url = (fetchMock.mock.calls as unknown[][])[0]?.[0];
    expect(url).toContain('/v1/guest/games/room-1');

    // 204 branch
    fetchMock.mockResolvedValueOnce(new Response(null, { status: 204 }));
    await removeGuestCartItem('tok-123', 'ci-1');

    // Remaining API wrappers
    await verifySessionStaffCode('s1', '9FXT', 'Diya');
    await createHostJoinRequest('s1', 'Diya');
    await updateGuestParticipant('tok-123', { displayName: 'Diya', excludedAllergens: ['peanuts'] });
    await cancelGuestOrder('tok-123', 'ord-1');
    await syncGuestRoomEvents('tok-123', 'session:s1', 4);
    await sendServiceRequest('tok-123', 'water', 'Cold water');
    await fetchGuestBill('tok-123');
    await claimGuestBillLine('tok-123', 'bl-1', 'claim');
    await simulateMockWebhookCapture('pi-1', 'evt-mock-1');
    await fetchGuestReceiptStatus('tok-123');
    await setGuestReceiptEmail('tok-123', { email: 'diya@example.com', marketingConsent: false, locale: 'en' });
    await fetchPublicReceipt('pub-tok');
    await submitGuestReview('tok-123', 5, 'Great!');
    await trackGoogleReviewClick('tok-123');
    await submitGuestFeedback('tok-123', { category: 'service', message: 'Thanks', contactOk: false });
    await fetchGuestWifi('tok-123');
    await fetchGuestRewards('tok-123');
    await optInGuestLoyalty('tok-123', { email: 'diya@example.com' });
    await redeemGuestReward('tok-123', 'rew-1');
    await createGuestGameRoom('tok-123', 'tictactoe', 'table');
    await listGuestGameRooms('tok-123');
    await joinGuestGameRoom('tok-123', 'room-1');
    await makeGuestGameMove('tok-123', 'room-1', { cell: 0 });
    await fetchGuestLeaderboard('tok-123');
    await fetchGuestPrivacyExport('tok-123');
    await eraseGuestPrivacyData('tok-123');

    // Error JSON vs non-JSON error body branches
    fetchMock.mockResolvedValueOnce(
      new Response(JSON.stringify({ detail: 'Nope', code: 'VALIDATION_ERROR', details: {} }), { status: 400 }),
    );
    await expect(fetchGuestWifi('tok-123')).rejects.toBeInstanceOf(GuestApiError);

    fetchMock.mockResolvedValueOnce(new Response('not-json', { status: 500 }));
    await expect(fetchGuestWifi('tok-123')).rejects.toThrow(/Request failed \(500\)/);
  });
});
