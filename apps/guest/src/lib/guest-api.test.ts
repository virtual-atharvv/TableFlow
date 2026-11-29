import { afterEach, describe, expect, it, vi } from 'vitest';
import { fetchGuestGameRoom, fetchPublicMenu } from './guest-api.js';

afterEach(() => {
  vi.restoreAllMocks();
});

describe('guest-api catalog cache bypass and game room helper', () => {
  it('passes cache no-store when bypassCache is true in fetchPublicMenu', async () => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ menus: [] }), { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);

    await fetchPublicMenu('spiceco', 'en', true);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const callInit = (fetchMock.mock.calls as unknown[][])[0]?.[1] as RequestInit | undefined;
    expect(callInit?.cache).toBe('no-store');
  });

  it('fetches game room state with bearer token', async () => {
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
  });
});
