'use client';

import dynamic from 'next/dynamic';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { Socket } from 'socket.io-client';
import {
  formatMinorCurrency,
  fuzzyMatchesQuery,
  getLocaleDirection,
  translate,
  uuidv7,
} from '@tableflow/shared/client';
import type {
  BillView,
  EventEnvelope,
  FeedbackCategory,
  GameMode,
  GameRoomView,
  GameType,
  GuestLoyaltySummary,
  GuestReceiptStatus,
  GuestWifiView,
  LeaderboardEntry,
  PaymentMethodName,
  ServiceRequestType,
  SplitMode,
  SupportedLocale,
} from '@tableflow/shared';
import { Button } from '@tableflow/ui';
import {
  cancelGuestOrder,
  claimGuestBillLine,
  createGuestGameRoom,
  createGuestPaymentIntent,
  createHostJoinRequest,
  eraseGuestPrivacyData,
  fetchGuestBill,
  fetchGuestCartState,
  fetchGuestGameRoom,
  fetchGuestLeaderboard,
  fetchGuestPrivacyExport,
  fetchGuestReceiptStatus,
  fetchGuestRewards,
  fetchGuestSessionSnapshot,
  fetchGuestWifi,
  fetchPublicMenu,
  fetchPublicVenue,
  getApiBaseUrl,
  GuestApiError,
  joinGuestGameRoom,
  listGuestGameRooms,
  makeGuestGameMove,
  optInGuestLoyalty,
  redeemGuestReward,
  registerGuestPushSubscription,
  removeGuestCartItem,
  resolveTableSession,
  sendServiceRequest,
  setGuestReceiptEmail,
  simulateMockWebhookCapture,
  submitGuestFeedback,
  submitGuestOrder,
  submitGuestReview,
  syncGuestRoomEvents,
  trackGoogleReviewClick,
  updateGuestParticipant,
  upsertGuestCartItem,
  verifySessionStaffCode,
  type ApiErrorPayload,
  type GuestCartState,
  type GuestSessionSnapshot,
  type PublicMenu,
  type PublicMenuItem,
  type PublicVenue,
  type SessionResolveResult,
} from '../lib/guest-api';
import {
  clearOfflineCartQueue,
  enqueueOfflineCartMutation,
  readOfflineCartQueue,
  readOfflineValue,
  writeOfflineValue,
} from '../lib/offline-store';

const BillAndPaySheet = dynamic(
  () => import('./BillAndPaySheet').then((m) => m.BillAndPaySheet),
  { ssr: false },
);
const CallWaiterSheet = dynamic(
  () => import('./CallWaiterSheet').then((m) => m.CallWaiterSheet),
  { ssr: false },
);
const CartAndOrdersDrawer = dynamic(
  () => import('./CartAndOrdersDrawer').then((m) => m.CartAndOrdersDrawer),
  { ssr: false },
);
const EngageSheet = dynamic(
  () => import('./EngageSheet').then((m) => m.EngageSheet),
  { ssr: false },
);
const ItemDetailSheet = dynamic(
  () => import('./ItemDetailSheet').then((m) => m.ItemDetailSheet),
  { ssr: false },
);
const ReceiptAndReviewSheet = dynamic(
  () => import('./ReceiptAndReviewSheet').then((m) => m.ReceiptAndReviewSheet),
  { ssr: false },
);

const COMMON_ALLERGENS = [
  'peanuts',
  'nuts',
  'milk',
  'gluten',
  'egg',
  'soy',
  'sesame',
  'shellfish',
  'sulphites',
] as const;

type DietaryFilter = 'all' | 'veg' | 'vegan' | 'halal' | 'gluten_free';

interface GuestDiningAppProps {
  readonly venueSlug: string;
  readonly tableCode: string;
  readonly qrSig: string;
  readonly initialLocale?: string;
  readonly initialVenue?: PublicVenue | null;
  readonly initialMenu?: PublicMenu | null;
}

export function GuestDiningApp({
  venueSlug,
  tableCode,
  qrSig,
  initialLocale = 'en',
  initialVenue = null,
  initialMenu = null,
}: GuestDiningAppProps) {
  const [locale, setLocale] = useState<string>(initialLocale);
  const [venue, setVenue] = useState<PublicVenue | null>(initialVenue);
  const [menu, setMenu] = useState<PublicMenu | null>(initialMenu);
  const [guestToken, setGuestToken] = useState<string | null>(null);
  const [sessionState, setSessionState] = useState<SessionResolveResult | null>(null);
  const [sessionSnap, setSessionSnap] = useState<GuestSessionSnapshot | null>(null);
  const [cart, setCart] = useState<GuestCartState | null>(null);

  const [bootError, setBootError] = useState<string | null>(null);
  const [loading, setLoading] = useState(initialVenue === null || initialMenu === null);
  const [isOffline, setIsOffline] = useState(false);

  const [staffCodeInput, setStaffCodeInput] = useState('');
  const [joinNameInput, setJoinNameInput] = useState('');
  const [joinStatusMsg, setJoinStatusMsg] = useState<string | null>(null);

  const [search, setSearch] = useState('');
  const [dietary, setDietary] = useState<DietaryFilter>('all');
  const [maxSpice, setMaxSpice] = useState<number>(5);
  const [sortMode, setSortMode] = useState<'recommended' | 'price_asc' | 'price_desc'>('recommended');
  const [excludedAllergens, setExcludedAllergens] = useState<string[]>([]);
  const [allergenDisplayMode, setAllergenDisplayMode] = useState<'hide' | 'flag'>('hide');
  const [pushOptInDone, setPushOptInDone] = useState(false);
  const [selectedCategoryId, setSelectedCategoryId] = useState<string>('all');

  const [activeItem, setActiveItem] = useState<PublicMenuItem | null>(null);
  const [cartOpen, setCartOpen] = useState(false);
  const [billOpen, setBillOpen] = useState(false);
  const [bill, setBill] = useState<BillView | null>(null);
  const [receiptOpen, setReceiptOpen] = useState(false);
  const [receiptStatus, setReceiptStatus] = useState<GuestReceiptStatus | null>(null);
  const [engageOpen, setEngageOpen] = useState(false);
  const [wifiState, setWifiState] = useState<GuestWifiView | null>(null);
  const [loyaltyState, setLoyaltyState] = useState<GuestLoyaltySummary | null>(null);
  const [gameRooms, setGameRooms] = useState<readonly GameRoomView[]>([]);
  const [activeGameRoom, setActiveGameRoom] = useState<GameRoomView | null>(null);
  const [leaderboard, setLeaderboard] = useState<readonly LeaderboardEntry[]>([]);
  const [waiterOpen, setWaiterOpen] = useState(false);

  const hydrateEngage = useCallback(async (token: string) => {
    try {
      const [w, rw, rms, lb] = await Promise.all([
        fetchGuestWifi(token),
        fetchGuestRewards(token),
        listGuestGameRooms(token),
        fetchGuestLeaderboard(token),
      ]);
      setWifiState(w);
      setLoyaltyState(rw);
      setGameRooms(rms.rooms);
      setLeaderboard(lb.entries);
    } catch {
      // ignore if engagement endpoints unavailable in standalone mocks
    }
  }, []);
  const [waiterStatusMsg, setWaiterStatusMsg] = useState<string | null>(null);
  const [submitError, setSubmitError] = useState<ApiErrorPayload | null>(null);

  const pendingOrderIdemRef = useRef<string>(uuidv7());
  const pendingPayIdemRef = useRef<string>(uuidv7());
  const lastSeqRef = useRef<Record<string, number>>({});

  const refreshBill = useCallback(async (token: string) => {
    try {
      const nextBill = await fetchGuestBill(token);
      setBill(nextBill);
    } catch {
      // ignore if bill endpoint unavailable in legacy mocks
    }
  }, []);

  const refreshCartAndSession = useCallback(
    async (token: string) => {
      const [nextSnap, nextCart] = await Promise.all([
        fetchGuestSessionSnapshot(token),
        fetchGuestCartState(token),
      ]);
      setSessionSnap(nextSnap);
      setCart(nextCart);
      const me = nextSnap.participants.find((p) => p.id === nextSnap.currentParticipantId);
      if (me !== undefined) {
        setExcludedAllergens([...me.excluded_allergens]);
      }
      await refreshBill(token);
    },
    [refreshBill],
  );

  const hydrateCatalog = useCallback(
    async (slug: string, lang: string, bypassCache = false) => {
      const cacheKey = `tf_menu_cache_${slug}_${lang}`;
      try {
        const [v, m] = await Promise.all([
          fetchPublicVenue(slug),
          fetchPublicMenu(slug, lang, bypassCache),
        ]);
        setVenue(v);
        setMenu(m);
        setIsOffline(false);
        await writeOfflineValue(`tf_venue_cache_${slug}`, v);
        await writeOfflineValue(cacheKey, m);
      } catch (err) {
        const [cachedV, cachedM] = await Promise.all([
          readOfflineValue<PublicVenue>(`tf_venue_cache_${slug}`),
          readOfflineValue<PublicMenu>(cacheKey),
        ]);
        if (cachedV !== null && cachedM !== null) {
          setVenue(cachedV);
          setMenu(cachedM);
          setIsOffline(true);
        } else {
          throw err;
        }
      }
    },
    [],
  );

  const hasSsrCatalogRef = useRef(initialVenue !== null && initialMenu !== null);

  // Initial boot: resolve table session + load venue + load menu
  useEffect(() => {
    let active = true;
    const boot = async () => {
      if (!hasSsrCatalogRef.current) {
        setLoading(true);
      } else if (initialVenue !== null && initialMenu !== null) {
        void writeOfflineValue(`tf_venue_cache_${venueSlug}`, initialVenue);
        void writeOfflineValue(`tf_menu_cache_${venueSlug}_${initialLocale}`, initialMenu);
      }
      setBootError(null);
      try {
        const catalogPromise = hasSsrCatalogRef.current
          ? Promise.resolve()
          : hydrateCatalog(venueSlug, initialLocale);

        if (qrSig.length > 0) {
          const [, resolved] = await Promise.all([
            catalogPromise,
            resolveTableSession({ venueSlug, tableCode, k: qrSig }),
          ]);
          if (!active) {
            return;
          }
          setSessionState(resolved);
          if (resolved.status === 'joined' && resolved.guestToken !== undefined) {
            setGuestToken(resolved.guestToken);
            await refreshCartAndSession(resolved.guestToken);
          }
        } else {
          await catalogPromise;
          try {
            const snap = await fetchGuestSessionSnapshot(null);
            if (!active) {
              return;
            }
            if (snap.table?.code === tableCode) {
              setSessionSnap(snap);
              setGuestToken('');
              const c = await fetchGuestCartState(null);
              setCart(c);
            } else {
              setBootError('Scan your printed table QR code to start ordering.');
            }
          } catch {
            if (active) {
              setBootError('Scan your printed table QR code to start ordering.');
            }
          }
        }
      } catch (err) {
        if (!active) {
          return;
        }
        setBootError(err instanceof Error ? err.message : 'Unable to load table session.');
      } finally {
        if (active) {
          setLoading(false);
        }
      }
    };
    void boot();
    return () => {
      active = false;
    };
  }, [hydrateCatalog, initialLocale, qrSig, refreshCartAndSession, tableCode, venueSlug]);

  // Reload localized menu cleanly on language switch
  const handleLocaleSwitch = async (nextLocale: SupportedLocale) => {
    setLocale(nextLocale);
    try {
      await hydrateCatalog(venueSlug, nextLocale);
      if (guestToken !== null) {
        await updateGuestParticipant(guestToken, { locale: nextLocale });
        await refreshCartAndSession(guestToken);
      }
    } catch {
      // stay on fallback catalog cleanly
    }
  };

  const activeGameRoomId = activeGameRoom?.id ?? null;
  const socketRef = useRef<Socket | null>(null);
  const activeGameRoomIdRef = useRef<string | null>(activeGameRoomId);
  activeGameRoomIdRef.current = activeGameRoomId;
  const hydrateEngageRef = useRef(hydrateEngage);
  hydrateEngageRef.current = hydrateEngage;
  const sessionId = sessionSnap?.session.id ?? null;
  const venueId = venue?.id ?? null;
  const localeRef = useRef(locale);
  localeRef.current = locale;
  const venueSlugRef = useRef(venueSlug);
  venueSlugRef.current = venueSlug;
  const hydrateCatalogRef = useRef(hydrateCatalog);
  hydrateCatalogRef.current = hydrateCatalog;
  const refreshCartAndSessionRef = useRef(refreshCartAndSession);
  refreshCartAndSessionRef.current = refreshCartAndSession;

  // Offline / online queue flush
  useEffect(() => {
    const handleOnline = () => {
      setIsOffline(false);
      if (guestToken === null || sessionId === null) {
        return;
      }
      void (async () => {
        const queued = await readOfflineCartQueue(sessionId);
        for (const q of queued) {
          await upsertGuestCartItem(
            guestToken,
            {
              itemId: q.itemId,
              variantId: q.variantId,
              modifierIds: q.modifierIds,
              qty: q.qty,
              notes: q.notes,
            },
            q.id,
          );
        }
        if (queued.length > 0) {
          await clearOfflineCartQueue(sessionId);
          await refreshCartAndSessionRef.current(guestToken);
        }
      })();
    };
    const handleOffline = () => { setIsOffline(true); };
    window.addEventListener('online', handleOnline);
    window.addEventListener('offline', handleOffline);
    return () => {
      window.removeEventListener('online', handleOnline);
      window.removeEventListener('offline', handleOffline);
    };
  }, [guestToken, sessionId]);

  // Socket.IO realtime subscription & /v1/sync reconnect recovery (lazy-loaded after boot)
  useEffect(() => {
    if (guestToken === null || sessionId === null || venueId === null) {
      return;
    }
    let cancelled = false;
    let activeSocket: Socket | null = null;
    const sessionRoom = `session:${sessionId}`;
    const menuRoom = `venue:${venueId}:menu`;

    void import('socket.io-client').then(({ io }) => {
      if (cancelled) {
        return;
      }
      const socket: Socket = io(getApiBaseUrl(), {
        auth: guestToken.length > 0 ? { guestToken } : {},
        withCredentials: true,
        transports: ['websocket'],
        autoConnect: true,
      });
      activeSocket = socket;
      socketRef.current = socket;

      const resyncRooms = async () => {
        try {
          let menuNeedsRefresh = false;
          for (const room of [sessionRoom, menuRoom]) {
            const synced = await syncGuestRoomEvents(
              guestToken,
              room,
              lastSeqRef.current[room] ?? 0,
            );
            const maxSeq = synced.events.reduce((m, e) => Math.max(m, e.seq), 0);
            if (maxSeq > 0) {
              lastSeqRef.current[room] = Math.max(lastSeqRef.current[room] ?? 0, maxSeq);
            }
            if (
              room === menuRoom &&
              synced.events.some(
                (e) => e.type === 'menu.availability_changed' || e.type === 'menu.published',
              )
            ) {
              menuNeedsRefresh = true;
            }
          }
          await Promise.all([
            refreshCartAndSessionRef.current(guestToken),
            ...(menuNeedsRefresh
              ? [hydrateCatalogRef.current(venueSlugRef.current, localeRef.current, true)]
              : []),
          ]);
        } catch {
          // silent resync fallback
        }
      };

      socket.on('connect', () => {
        socket.emit('room:join', sessionRoom);
        socket.emit('room:join', menuRoom, () => {
          void hydrateCatalogRef.current(venueSlugRef.current, localeRef.current, true);
        });
        if (activeGameRoomIdRef.current !== null) {
          socket.emit('room:join', `game:${activeGameRoomIdRef.current}`);
        }
        void resyncRooms();
      });

      socket.on('event', (ev: EventEnvelope) => {
        lastSeqRef.current[ev.room] = Math.max(lastSeqRef.current[ev.room] ?? 0, ev.seq);
        if (ev.type === 'menu.availability_changed' || ev.type === 'menu.published') {
          void hydrateCatalogRef.current(venueSlugRef.current, localeRef.current, true);
        }
        if (
          ev.type === 'cart.updated' ||
          ev.type.startsWith('order.') ||
          ev.type.startsWith('bill.') ||
          ev.type.startsWith('payment.') ||
          ev.type === 'session.closed'
        ) {
          void refreshCartAndSessionRef.current(guestToken);
        }
        if (ev.type === 'game.lobby' || ev.type === 'game.state' || ev.type === 'game.finished') {
          const payload = ev.payload as { roomId?: unknown } | undefined;
          const roomId = typeof payload?.roomId === 'string' ? payload.roomId : activeGameRoomIdRef.current;
          if (roomId !== null) {
            void fetchGuestGameRoom(guestToken, roomId)
              .then((rm) => {
                if (activeGameRoomIdRef.current === roomId) {
                  setActiveGameRoom(rm);
                }
              })
              .catch(() => {
                // ignore transient room sync errors
              });
          }
          if (ev.type === 'game.lobby' || ev.type === 'game.finished') {
            void hydrateEngageRef.current(guestToken);
          }
        }
        if (ev.type === 'service_request.acknowledged') {
          setWaiterStatusMsg('Your server acknowledged your request and is on the way.');
        }
        if (ev.type === 'service_request.resolved') {
          setWaiterStatusMsg('Assistance request resolved.');
        }
      });
    });

    return () => {
      cancelled = true;
      if (activeSocket !== null) {
        if (socketRef.current === activeSocket) {
          socketRef.current = null;
        }
        activeSocket.disconnect();
      }
    };
  }, [guestToken, sessionId, venueId]);

  useEffect(() => {
    if (activeGameRoomId === null || socketRef.current === null) {
      return;
    }
    const sock = socketRef.current;
    sock.emit('room:join', `game:${activeGameRoomId}`);
    if (activeGameRoom?.status !== 'active' || activeGameRoom.mode === 'solo') {
      return;
    }
    sock.emit('game:heartbeat', { roomId: activeGameRoomId });
    const heartbeatTimer = setInterval(() => {
      sock.emit('game:heartbeat', { roomId: activeGameRoomId });
    }, 5000);
    return () => {
      clearInterval(heartbeatTimer);
    };
  }, [activeGameRoomId, activeGameRoom?.status, activeGameRoom?.mode]);

  const toggleAllergenExclusion = async (code: string) => {
    const next = excludedAllergens.includes(code)
      ? excludedAllergens.filter((c) => c !== code)
      : [...excludedAllergens, code];
    setExcludedAllergens(next);
    if (guestToken !== null) {
      await updateGuestParticipant(guestToken, { excludedAllergens: next });
    }
  };

  const handleAddToCart = async (selection: {
    readonly itemId: string;
    readonly variantId: string | null;
    readonly modifierIds: readonly string[];
    readonly qty: number;
    readonly notes: string | null;
  }) => {
    if (guestToken === null || sessionSnap === null) {
      return;
    }
    const idem = uuidv7();
    try {
      await upsertGuestCartItem(guestToken, selection, idem);
      setIsOffline(false);
      await refreshCartAndSession(guestToken);
    } catch (err) {
      if (err instanceof GuestApiError) {
        throw err;
      }
      await enqueueOfflineCartMutation(sessionSnap.session.id, {
        id: idem,
        ...selection,
      });
      setIsOffline(true);
    }
  };

  const handleUpdateCartQty = async (
    cartItemId: string,
    itemId: string,
    variantId: string | null,
    modifierIds: readonly string[],
    qty: number,
    notes: string | null,
  ) => {
    if (guestToken === null) {
      return;
    }
    await upsertGuestCartItem(guestToken, {
      cartItemId,
      itemId,
      variantId,
      modifierIds,
      qty,
      notes,
    });
    await refreshCartAndSession(guestToken);
  };

  const handleRemoveCartItem = async (cartItemId: string) => {
    if (guestToken === null) {
      return;
    }
    await removeGuestCartItem(guestToken, cartItemId);
    await refreshCartAndSession(guestToken);
  };

  const handleSubmitOrder = async (ageConfirmed: boolean) => {
    if (guestToken === null || cart === null) {
      return;
    }
    setSubmitError(null);
    try {
      await submitGuestOrder(
        guestToken,
        { ageConfirmed, expectedCartVersion: cart.version },
        pendingOrderIdemRef.current,
      );
      pendingOrderIdemRef.current = uuidv7();
      await refreshCartAndSession(guestToken);
    } catch (err) {
      if (err instanceof GuestApiError) {
        if (err.payload.status >= 400 && err.payload.status < 500) {
          pendingOrderIdemRef.current = uuidv7();
        }
        setSubmitError(err.payload);
      } else {
        setSubmitError({ status: 500, message: 'Failed to submit order' });
      }
    }
  };

  const handleRemoveUnavailableAndRetry = async (
    unavailableIds: readonly string[],
    ageConfirmed: boolean,
  ) => {
    if (guestToken === null) {
      return;
    }
    for (const id of unavailableIds) {
      await removeGuestCartItem(guestToken, id);
    }
    await refreshCartAndSession(guestToken);
    setSubmitError(null);
    pendingOrderIdemRef.current = uuidv7();
    await submitGuestOrder(guestToken, { ageConfirmed }, pendingOrderIdemRef.current);
    pendingOrderIdemRef.current = uuidv7();
    await refreshCartAndSession(guestToken);
  };

  const handleCancelOrder = async (orderId: string) => {
    if (guestToken === null) {
      return;
    }
    await cancelGuestOrder(guestToken, orderId);
    await refreshCartAndSession(guestToken);
  };

  const handleVerifyStaffCode = async (e: React.FormEvent) => {
    e.preventDefault();
    if (sessionState === null) {
      return;
    }
    try {
      const joined = await verifySessionStaffCode(
        sessionState.sessionId,
        staffCodeInput,
        joinNameInput.trim().length > 0 ? joinNameInput.trim() : undefined,
      );
      setSessionState(joined);
      if (joined.guestToken !== undefined) {
        setGuestToken(joined.guestToken);
        await refreshCartAndSession(joined.guestToken);
      }
    } catch (err) {
      setJoinStatusMsg(err instanceof Error ? err.message : 'Invalid join code');
    }
  };

  const handleSendJoinRequest = async (e: React.FormEvent) => {
    e.preventDefault();
    if (sessionState === null) {
      return;
    }
    await createHostJoinRequest(
      sessionState.sessionId,
      joinNameInput.trim().length > 0 ? joinNameInput.trim() : 'Table Guest',
    );
    setJoinStatusMsg('Request sent to your table host. Ask them to tap Approve!');
  };

  const allCategories = useMemo(
    () => (menu?.menus ?? []).flatMap((m) => m.categories),
    [menu],
  );

  const allMenuItems = useMemo(
    () => allCategories.flatMap((c) => c.items),
    [allCategories],
  );

  const rejectedOrders = useMemo(
    () => cart?.orders.filter((o) => o.status === 'rejected') ?? [],
    [cart?.orders],
  );

  const filteredCategories = useMemo(() => {
    const q = search.trim().toLowerCase();
    const excludedSet = new Set(excludedAllergens);

    return allCategories
      .filter((c) => selectedCategoryId === 'all' || c.id === selectedCategoryId)
      .map((cat) => {
        const filtered = cat.items.filter((item) => {
          if (
            q.length > 0 &&
            !fuzzyMatchesQuery(q, item.name, item.description, ...item.badges)
          ) {
            return false;
          }
          if (dietary === 'veg' && !item.dietary.vegetarian) {
            return false;
          }
          if (dietary === 'vegan' && !item.dietary.vegan) {
            return false;
          }
          if (dietary === 'halal' && !item.dietary.halal) {
            return false;
          }
          if (dietary === 'gluten_free' && !item.dietary.glutenFree) {
            return false;
          }
          if (item.spiceLevel > maxSpice) {
            return false;
          }
          if (
            allergenDisplayMode === 'hide' &&
            excludedSet.size > 0 &&
            item.allergens.some((a) => excludedSet.has(a.code.toLowerCase()))
          ) {
            return false;
          }
          return true;
        });
        const sorted =
          sortMode === 'price_asc'
            ? [...filtered].sort((a, b) => a.basePriceMinor - b.basePriceMinor)
            : sortMode === 'price_desc'
              ? [...filtered].sort((a, b) => b.basePriceMinor - a.basePriceMinor)
              : filtered;
        return { ...cat, items: sorted };
      })
      .filter((cat) => cat.items.length > 0);
  }, [allCategories, allergenDisplayMode, dietary, excludedAllergens, maxSpice, search, selectedCategoryId, sortMode]);

  const primaryColor =
    typeof venue?.brandTheme['primary'] === 'string' ? venue.brandTheme['primary'] : '#b45309';

  if (loading) {
    return (
      <main style={{ maxWidth: '520px', margin: '0 auto', padding: '24px' }}>
        <p role="status">{translate(locale, 'common.loading')}</p>
      </main>
    );
  }

  if (bootError !== null) {
    return (
      <main style={{ maxWidth: '520px', margin: '0 auto', padding: '24px' }}>
        <h1>{venue?.name ?? 'TableFlow Dining'}</h1>
        <p role="alert">{bootError}</p>
      </main>
    );
  }

  if (sessionState?.status === 'requires_staff_code') {
    return (
      <main style={{ maxWidth: '520px', margin: '0 auto', padding: '24px' }}>
        <h1>{venue?.name ?? 'TableFlow Dining'}</h1>
        <p>{translate(locale, 'guest.tableLabel', { table: tableCode })}</p>
        {sessionState.geofenceWarning === true ? (
          <p role="note">Outside venue perimeter — enter your server&apos;s 4-character table code.</p>
        ) : null}
        <form onSubmit={(e) => void handleVerifyStaffCode(e)}>
          <label htmlFor="join-code-input" style={{ display: 'block', marginBottom: '6px' }}>
            4-character Table Code
          </label>
          <input
            id="join-code-input"
            value={staffCodeInput}
            maxLength={4}
            required
            onChange={(e) => { setStaffCodeInput(e.target.value.toUpperCase()); }}
            style={{ padding: '10px', width: '100%', boxSizing: 'border-box', marginBottom: '10px' }}
          />
          <Button type="submit" variant="primary">
            Join Table
          </Button>
          {joinStatusMsg !== null ? <p role="alert">{joinStatusMsg}</p> : null}
        </form>
      </main>
    );
  }

  if (sessionState?.status === 'requires_host_approval') {
    return (
      <main style={{ maxWidth: '520px', margin: '0 auto', padding: '24px' }}>
        <h1>{venue?.name ?? 'TableFlow Dining'}</h1>
        <p>Table {tableCode} already has a host. Send a quick request to join their cart.</p>
        <form onSubmit={(e) => void handleSendJoinRequest(e)}>
          <label htmlFor="guest-name-input" style={{ display: 'block', marginBottom: '6px' }}>
            Your Name
          </label>
          <input
            id="guest-name-input"
            value={joinNameInput}
            onChange={(e) => { setJoinNameInput(e.target.value); }}
            placeholder="e.g. Priya"
            style={{ padding: '10px', width: '100%', boxSizing: 'border-box', marginBottom: '10px' }}
          />
          <Button type="submit" variant="primary">
            Request Host Approval
          </Button>
          {joinStatusMsg !== null ? <p role="status">{joinStatusMsg}</p> : null}
        </form>
      </main>
    );
  }

  const totalCartItems = cart?.items.reduce((sum, i) => sum + i.qty, 0) ?? 0;

  return (
    <div dir={getLocaleDirection(locale)} style={{ paddingBottom: '92px' }}>
      <main
        style={{
          maxWidth: '560px',
          margin: '0 auto',
          padding: '16px',
          boxSizing: 'border-box',
        }}
      >
        <header
          style={{
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
            gap: '8px',
            paddingBottom: '12px',
            borderBottom: `3px solid ${primaryColor}`,
          }}
        >
          <div>
            <h1 style={{ margin: 0, fontSize: '1.25rem' }}>{venue?.name ?? 'Menu'}</h1>
            <div style={{ display: 'flex', gap: '8px', alignItems: 'center', marginTop: '4px', fontSize: '0.85rem' }}>
              <span>{translate(locale, 'guest.tableLabel', { table: tableCode })}</span>
              {sessionSnap !== null ? (
                <span
                  style={{
                    backgroundColor: '#f1f5f9',
                    padding: '2px 8px',
                    borderRadius: '999px',
                    fontWeight: 700,
                  }}
                >
                  Code: {sessionSnap.session.code}
                </span>
              ) : null}
            </div>
          </div>

          <div style={{ display: 'flex', gap: '8px', alignItems: 'center', flexWrap: 'wrap' }}>
            <Button
              variant="secondary"
              aria-label="Toggle language"
              onClick={() => void handleLocaleSwitch(locale === 'en' ? 'hi' : 'en')}
            >
              {locale === 'en' ? 'हिन्दी' : 'EN'}
            </Button>
            {guestToken !== null ? (
              <Button
                variant="secondary"
                onClick={() => {
                  void hydrateEngage(guestToken);
                  setEngageOpen(true);
                }}
              >
                Wi-Fi & Games
              </Button>
            ) : null}
            <Button
              variant="secondary"
              onClick={() => {
                setWaiterOpen(true);
              }}
            >
              {translate(locale, 'guest.callWaiter')}
            </Button>
            {guestToken !== null && typeof navigator !== 'undefined' && 'serviceWorker' in navigator && !pushOptInDone ? (
              <Button
                variant="secondary"
                onClick={() => {
                  void navigator.serviceWorker
                    .register('/sw.js')
                    .then(async (reg) => {
                      const sub = await reg.pushManager.getSubscription();
                      const json = sub?.toJSON();
                      if (json?.endpoint !== undefined && json.keys?.['p256dh'] !== undefined && json.keys['auth'] !== undefined) {
                        await registerGuestPushSubscription(guestToken, {
                          endpoint: json.endpoint,
                          keys: { p256dh: json.keys['p256dh'], auth: json.keys['auth'] },
                        });
                      }
                      setPushOptInDone(true);
                    })
                    .catch(() => {
                      setPushOptInDone(true);
                    });
                }}
              >
                Alerts
              </Button>
            ) : null}
          </div>
        </header>

        {cart !== null && cart.orders.length > 0 ? (
          (() => {
            const latestOrder = cart.orders[0];
            if (latestOrder === undefined) {
              return null;
            }
            const etaText =
              latestOrder.etaMinutes !== undefined && latestOrder.etaMinutes !== null
                ? ` · ~${latestOrder.etaMinutes} min`
                : '';
            return (
              <div
                role="status"
                aria-label="Active order status"
                style={{
                  marginTop: '8px',
                  padding: '8px 12px',
                  borderRadius: '999px',
                  backgroundColor: '#eff6ff',
                  border: '1px solid #bfdbfe',
                  color: '#1e3a8a',
                  fontSize: '0.84rem',
                  fontWeight: 600,
                }}
              >
                Order {latestOrder.number} · {latestOrder.status.replace('_', ' ')}
                {etaText}
              </div>
            );
          })()
        ) : null}

        {waiterStatusMsg !== null && !waiterOpen ? (
          <div
            role="status"
            style={{
              marginTop: '10px',
              padding: '10px',
              borderRadius: '8px',
              backgroundColor: '#dcfce7',
              color: '#166534',
              fontSize: '0.9rem',
              fontWeight: 600,
            }}
          >
            {waiterStatusMsg}
          </div>
        ) : null}

        {rejectedOrders.length > 0 ? (
          <div
            role="alert"
            style={{
              marginTop: '10px',
              padding: '10px',
              borderRadius: '8px',
              backgroundColor: '#fef2f2',
              border: '1px solid #fecaca',
              color: '#991b1b',
              fontSize: '0.9rem',
              display: 'flex',
              justifyContent: 'space-between',
              alignItems: 'center',
              gap: '8px',
              flexWrap: 'wrap',
            }}
          >
            <span>
              Order {rejectedOrders[0]?.number} was rejected:{' '}
              {rejectedOrders[0]?.rejectedReason ?? 'Unavailable'} — see suggested alternatives.
            </span>
            <Button variant="secondary" onClick={() => { setCartOpen(true); }}>
              View Alternatives
            </Button>
          </div>
        ) : null}

        {isOffline ? (
          <div
            role="status"
            style={{
              marginTop: '10px',
              padding: '10px',
              borderRadius: '8px',
              backgroundColor: '#fef3c7',
              color: '#92400e',
              fontSize: '0.9rem',
            }}
          >
            {translate(locale, 'common.offline')}
          </div>
        ) : null}

        <p
          style={{
            marginTop: '10px',
            padding: '8px 10px',
            borderRadius: '8px',
            backgroundColor: '#f8fafc',
            fontSize: '0.82rem',
            color: 'var(--tf-color-text-muted)',
          }}
        >
          {translate(locale, 'guest.allergenDisclaimer')}
        </p>

        {menu !== null && (menu.upcomingSchedules?.length ?? 0) > 0 ? (
          <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap', marginTop: '8px' }}>
            {menu.upcomingSchedules?.map((s) => (
              <span
                key={`${s.menuName}-${s.nextOpenLabel}`}
                style={{
                  padding: '6px 10px',
                  borderRadius: '8px',
                  backgroundColor: '#f1f5f9',
                  fontSize: '0.8rem',
                  color: '#334155',
                }}
              >
                {s.menuName}: {s.nextOpenLabel}
              </span>
            ))}
          </div>
        ) : null}

        {menu !== null && menu.deals.length > 0 ? (
          <div style={{ display: 'flex', gap: '8px', overflowX: 'auto', marginTop: '8px' }}>
            {menu.deals.map((d) => (
              <div
                key={d.id}
                style={{
                  padding: '8px 12px',
                  borderRadius: '10px',
                  backgroundColor: '#fffbeb',
                  border: '1px solid #fde68a',
                  fontSize: '0.85rem',
                  fontWeight: 600,
                  whiteSpace: 'nowrap',
                }}
              >
                ★ {d.name}
              </div>
            ))}
          </div>
        ) : null}

        <section aria-label="Search and dietary filters" style={{ marginTop: '14px' }}>
          <label htmlFor="menu-search" style={{ position: 'absolute', left: '-9999px' }}>
            Search dishes
          </label>
          <input
            id="menu-search"
            type="search"
            value={search}
            onChange={(e) => { setSearch(e.target.value); }}
            placeholder={translate(locale, 'guest.searchPlaceholder')}
            style={{
              width: '100%',
              boxSizing: 'border-box',
              padding: '10px 12px',
              borderRadius: '10px',
              border: '1px solid var(--tf-color-border)',
              minHeight: '44px',
            }}
          />

          <div style={{ display: 'flex', flexWrap: 'wrap', gap: '6px', marginTop: '10px' }}>
            {(
              [
                ['all', 'All'],
                ['veg', 'Veg'],
                ['vegan', 'Vegan'],
                ['halal', 'Halal'],
                ['gluten_free', 'GF'],
              ] as const
            ).map(([val, label]) => (
              <Button
                key={val}
                variant={dietary === val ? 'primary' : 'secondary'}
                onClick={() => { setDietary(val); }}
              >
                {label}
              </Button>
            ))}

            <label style={{ display: 'flex', alignItems: 'center', gap: '6px', fontSize: '0.85rem', marginLeft: 'auto' }}>
              Max Spice:
              <select
                aria-label="Maximum spice level"
                value={maxSpice}
                onChange={(e) => { setMaxSpice(Number(e.target.value)); }}
                style={{ minHeight: '44px', borderRadius: '8px', padding: '0 8px' }}
              >
                <option value={5}>Any (0–5)</option>
                <option value={3}>Medium (≤3)</option>
                <option value={1}>Mild (≤1)</option>
              </select>
            </label>

            <label style={{ display: 'flex', alignItems: 'center', gap: '6px', fontSize: '0.85rem' }}>
              Sort:
              <select
                aria-label="Sort dishes"
                value={sortMode}
                onChange={(e) => {
                  const val = e.target.value;
                  setSortMode(val === 'price_asc' || val === 'price_desc' ? val : 'recommended');
                }}
                style={{ minHeight: '44px', borderRadius: '8px', padding: '0 8px' }}
              >
                <option value="recommended">Recommended</option>
                <option value="price_asc">Price: Low to High</option>
                <option value="price_desc">Price: High to Low</option>
              </select>
            </label>
          </div>

          <details style={{ marginTop: '10px' }}>
            <summary style={{ cursor: 'pointer', fontSize: '0.88rem', fontWeight: 600 }}>
              Exclude allergens ({excludedAllergens.length} selected)
            </summary>
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: '6px', marginTop: '8px', alignItems: 'center' }}>
              <label style={{ display: 'flex', alignItems: 'center', gap: '4px', fontSize: '0.8rem' }}>
                <input
                  type="checkbox"
                  checked={allergenDisplayMode === 'flag'}
                  onChange={(e) => {
                    setAllergenDisplayMode(e.target.checked ? 'flag' : 'hide');
                  }}
                />
                Flag with warning instead of hiding
              </label>
              {COMMON_ALLERGENS.map((code) => {
                const active = excludedAllergens.includes(code);
                return (
                  <Button
                    key={code}
                    variant={active ? 'primary' : 'secondary'}
                    aria-pressed={active}
                    onClick={() => void toggleAllergenExclusion(code)}
                  >
                    No {code}
                  </Button>
                );
              })}
            </div>
          </details>
        </section>

        <nav
          aria-label="Menu categories"
          style={{ display: 'flex', gap: '6px', overflowX: 'auto', marginTop: '14px', paddingBottom: '4px' }}
        >
          <Button
            variant={selectedCategoryId === 'all' ? 'primary' : 'secondary'}
            onClick={() => { setSelectedCategoryId('all'); }}
          >
            All Categories
          </Button>
          {allCategories.map((cat) => (
            <Button
              key={cat.id}
              variant={selectedCategoryId === cat.id ? 'primary' : 'secondary'}
              onClick={() => { setSelectedCategoryId(cat.id); }}
            >
              {cat.name}
            </Button>
          ))}
        </nav>

        <section aria-label="Dish catalog" style={{ marginTop: '16px' }}>
          {filteredCategories.length === 0 ? (
            <p>No dishes match your active filters.</p>
          ) : (
            filteredCategories.map((cat) => (
              <div key={cat.id} style={{ marginBottom: '22px' }}>
                <h2 style={{ margin: '0 0 10px', fontSize: '1.1rem' }}>{cat.name}</h2>
                <div style={{ display: 'grid', gap: '10px' }}>
                  {cat.items.map((item) => (
                    <article
                      key={item.id}
                      style={{
                        border: '1px solid var(--tf-color-border)',
                        borderRadius: '12px',
                        padding: '12px',
                        opacity: item.isAvailable ? 1 : 0.6,
                        display: 'flex',
                        justifyContent: 'space-between',
                        gap: '12px',
                        alignItems: 'center',
                      }}
                    >
                      <div style={{ flex: 1 }}>
                        <div style={{ display: 'flex', alignItems: 'center', gap: '6px', flexWrap: 'wrap' }}>
                          <strong>{item.name}</strong>
                          {item.dietary.vegetarian ? <span>● Veg</span> : null}
                          {item.requiresAgeCheck ? <span style={{ fontWeight: 700 }}>21+</span> : null}
                          {item.spiceLevel > 0 ? <span>{'🌶'.repeat(Math.min(3, item.spiceLevel))}</span> : null}
                        </div>
                        <p style={{ margin: '4px 0', fontSize: '0.86rem', color: 'var(--tf-color-text-muted)' }}>
                          {item.description}
                        </p>
                        <div style={{ fontWeight: 700, fontSize: '0.95rem' }}>
                          {formatMinorCurrency(item.basePriceMinor, item.currency)}
                        </div>
                      </div>
                      <Button
                        variant={item.isAvailable ? 'primary' : 'secondary'}
                        disabled={!item.isAvailable}
                        onClick={() => { setActiveItem(item); }}
                      >
                        {item.isAvailable ? 'Select' : 'Sold out'}
                      </Button>
                    </article>
                  ))}
                </div>
              </div>
            ))
          )}
        </section>

        <div
          style={{
            marginTop: '24px',
            paddingTop: '12px',
            borderTop: '1px solid var(--tf-color-border)',
            fontSize: '0.8rem',
            color: 'var(--tf-color-text-muted)',
            display: 'flex',
            justifyContent: 'space-between',
            flexWrap: 'wrap',
            gap: '8px',
          }}
        >
          <span>TableFlow Dining</span>
          <a href="/privacy" style={{ color: 'var(--tf-color-text-muted)' }}>
            Privacy Notice &amp; Terms
          </a>
        </div>
      </main>

      {cart !== null ? (
        <footer
          aria-label="Cart and billing bar"
          style={{
            position: 'fixed',
            bottom: 0,
            left: 0,
            right: 0,
            zIndex: 30,
            backgroundColor: 'var(--tf-color-surface)',
            borderTop: '1px solid var(--tf-color-border)',
            padding: '10px 16px',
          }}
        >
          <div style={{ maxWidth: '560px', margin: '0 auto', display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '12px' }}>
            <div>
              <strong>
                {totalCartItems} item{totalCartItems === 1 ? '' : 's'}
              </strong>{' '}
              · {formatMinorCurrency(cart.pricing.totalMinor, cart.currency)}
              {cart.orders.length > 0 ? ` · ${cart.orders.length} active order(s)` : ''}
            </div>
            <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
              {bill !== null && (bill.paidMinor > 0 || bill.status === 'paid') ? (
                <Button
                  variant="secondary"
                  onClick={() => {
                    if (guestToken !== null) {
                      void fetchGuestReceiptStatus(guestToken)
                        .then((st) => {
                          setReceiptStatus(st);
                          setReceiptOpen(true);
                        })
                        .catch(() => {
                          // ignore if unavailable
                        });
                    }
                  }}
                >
                  Receipt & Review
                </Button>
              ) : null}
              <Button
                variant="secondary"
                onClick={() => {
                  if (guestToken !== null) {
                    void refreshBill(guestToken);
                  }
                  setBillOpen(true);
                }}
              >
                Pay / Split Bill
              </Button>
              <Button variant="primary" onClick={() => { setCartOpen(true); }}>
                View Cart & Orders
              </Button>
            </div>
          </div>
        </footer>
      ) : null}

      {receiptOpen && receiptStatus !== null && guestToken !== null ? (
        <ReceiptAndReviewSheet
          receiptStatus={receiptStatus}
          locale={locale === 'hi' ? 'hi' : 'en'}
          onClose={() => {
            setReceiptOpen(false);
          }}
          onSaveEmail={async (email, marketingConsent, loc) => {
            const st = await setGuestReceiptEmail(guestToken, {
              email,
              marketingConsent,
              locale: loc,
            });
            setReceiptStatus(st);
            return st;
          }}
          onSubmitReview={async (stars, note) => submitGuestReview(guestToken, stars, note)}
          onTrackGoogleClick={async () => {
            await trackGoogleReviewClick(guestToken).catch(() => undefined);
          }}
          onSubmitFeedback={async (category: FeedbackCategory, message: string, contactOk: boolean) => {
            await submitGuestFeedback(guestToken, { category, message, contactOk });
          }}
        />
      ) : null}

      {billOpen && bill !== null && sessionSnap !== null && guestToken !== null ? (
        <BillAndPaySheet
          bill={bill}
          currentParticipantId={sessionSnap.currentParticipantId}
          onClose={() => {
            setBillOpen(false);
          }}
          onToggleClaim={async (billLineId, action) => {
            const updated = await claimGuestBillLine(guestToken, billLineId, action);
            setBill(updated);
          }}
          onCreatePaymentIntent={async (input: {
            readonly method: PaymentMethodName;
            readonly mode: SplitMode;
            readonly ways?: number;
            readonly lineIds?: readonly string[];
            readonly customAmountMinor?: number;
            readonly tipMinor: number;
            readonly roundUpToMinor?: number;
            readonly billVersion: number;
          }) => {
            try {
              const res = await createGuestPaymentIntent(guestToken, input, pendingPayIdemRef.current);
              pendingPayIdemRef.current = uuidv7();
              setBill(res.bill);
              return res;
            } catch (err) {
              if (err instanceof GuestApiError) {
                if (err.payload.status >= 400 && err.payload.status < 500) {
                  pendingPayIdemRef.current = uuidv7();
                }
                if (err.payload.status === 409 && err.payload.details?.bill !== undefined) {
                  setBill(err.payload.details.bill);
                }
              }
              throw err;
            }
          }}
          onCompleteMockPayment={async (providerRef) => {
            await simulateMockWebhookCapture(providerRef, `evt_ui_${uuidv7()}`);
            await refreshCartAndSession(guestToken);
          }}
        />
      ) : null}

      {activeItem !== null && menu !== null ? (
        <ItemDetailSheet
          item={activeItem}
          modifierGroups={menu.modifierGroups}
          excludedAllergens={excludedAllergens}
          currency={venue?.currency ?? 'INR'}
          locale={locale === 'hi' ? 'hi' : 'en'}
          onClose={() => { setActiveItem(null); }}
          onAdd={handleAddToCart}
        />
      ) : null}

      {cartOpen && cart !== null ? (
        <CartAndOrdersDrawer
          cart={cart}
          locale={locale}
          allMenuItems={allMenuItems}
          submitError={submitError}
          onClose={() => { setCartOpen(false); }}
          onUpdateQty={handleUpdateCartQty}
          onRemoveItem={handleRemoveCartItem}
          onSubmitOrder={handleSubmitOrder}
          onRemoveUnavailableAndRetry={handleRemoveUnavailableAndRetry}
          onCancelOrder={handleCancelOrder}
          onSelectAlternative={(altItem) => {
            setCartOpen(false);
            setActiveItem(altItem);
          }}
        />
      ) : null}

      {waiterOpen && guestToken !== null ? (
        <CallWaiterSheet
          activeStatusMsg={waiterStatusMsg}
          onClose={() => {
            setWaiterOpen(false);
          }}
          onSend={async (reqType: ServiceRequestType, note: string | null) => {
            const res = await sendServiceRequest(guestToken, reqType, note);
            setWaiterStatusMsg(
              res.coalesced
                ? 'Request already open — your server has been reminded.'
                : 'Server notified! Help is on the way.',
            );
          }}
        />
      ) : null}

      {engageOpen && guestToken !== null ? (
        <EngageSheet
          wifi={wifiState}
          loyalty={loyaltyState}
          rooms={gameRooms}
          activeRoom={activeGameRoom}
          leaderboard={leaderboard}
          myParticipantId={sessionState?.participantId ?? null}
          onClose={() => {
            setEngageOpen(false);
          }}
          onRefreshWifi={async () => {
            const w = await fetchGuestWifi(guestToken);
            setWifiState(w);
          }}
          onOptInLoyalty={async (email) => {
            const nextL = await optInGuestLoyalty(guestToken, { email, marketingConsent: true });
            setLoyaltyState(nextL);
          }}
          onRedeemReward={async (rewardId) => {
            const res = await redeemGuestReward(guestToken, rewardId);
            await Promise.all([hydrateEngage(guestToken), refreshBill(guestToken)]);
            return res;
          }}
          onStartGame={async (gameType: GameType, mode: GameMode) => {
            const rm = await createGuestGameRoom(guestToken, gameType, mode);
            setActiveGameRoom(rm);
            await hydrateEngage(guestToken);
          }}
          onJoinGame={async (roomId) => {
            const rm = await joinGuestGameRoom(guestToken, roomId);
            setActiveGameRoom(rm);
            await hydrateEngage(guestToken);
          }}
          onMakeMove={async (roomId, move) => {
            const rm = await makeGuestGameMove(guestToken, roomId, move);
            setActiveGameRoom(rm);
            if (rm.status === 'finished') {
              await hydrateEngage(guestToken);
            }
          }}
          onExportPrivacyData={() => fetchGuestPrivacyExport(guestToken)}
          onErasePrivacyData={async () => {
            await eraseGuestPrivacyData(guestToken);
            await hydrateEngage(guestToken);
          }}
        />
      ) : null}
    </div>
  );
}
