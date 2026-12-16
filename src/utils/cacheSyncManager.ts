/**
 * Unified Cache, Deduplication & Firebase-First Synchronization Manager for SYOMAX.
 *
 * Guarantees:
 * 1. Firebase Firestore & Firebase Storage are the single authoritative source of truth.
 * 2. LocalStorage / sessionStorage / in-memory caches are strictly ephemeral performance caches,
 *    never authoritative databases.
 * 3. Concurrent duplicate fetches for the same resource are coalesced via `dedupeInFlight`.
 * 4. Logout / account switch / re-login cleanly clears all ephemeral in-memory caches and
 *    stale local data caches (while preserving UI preferences like language) so fresh
 *    Firebase data is always displayed across reloads, re-logins, and multiple devices.
 */

const inFlightRequests = new Map<string, Promise<unknown>>();
const cacheResetters = new Set<() => void>();

/**
 * Coalesce concurrent identical async requests into a single shared Promise.
 * Prevents duplicate network/Firestore reads when multiple components or effects mount simultaneously.
 */
export function dedupeInFlight<T>(key: string, fetcher: () => Promise<T>): Promise<T> {
  const existing = inFlightRequests.get(key) as Promise<T> | undefined;
  if (existing) {
    return existing;
  }

  const promise = Promise.resolve()
    .then(fetcher)
    .finally(() => {
      if (inFlightRequests.get(key) === promise) {
        inFlightRequests.delete(key);
      }
    });

  inFlightRequests.set(key, promise);
  return promise;
}

/**
 * Register a module's in-memory cache reset function so logout / account-switch
 * clears every module cleanly without circular imports.
 */
export function registerCacheResetter(resetter: () => void): () => void {
  cacheResetters.add(resetter);
  return () => {
    cacheResetters.delete(resetter);
  };
}

/**
 * Parse any authoritative timestamp format (Firestore Timestamp, ISO string, number)
 * into epoch milliseconds. Returns 0 if invalid/absent.
 */
export function extractAuthoritativeTimestampMs(value: unknown): number {
  if (!value) return 0;
  if (typeof value === 'number') {
    return Number.isFinite(value) && value > 0 ? value : 0;
  }
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (!trimmed) return 0;
    const asNum = Number(trimmed);
    if (Number.isFinite(asNum) && asNum > 1_000_000_000_000) return asNum;
    const parsed = Date.parse(trimmed);
    return Number.isFinite(parsed) && parsed > 0 ? parsed : 0;
  }
  if (typeof value === 'object') {
    const obj = value as Record<string, unknown>;
    if (typeof obj.toMillis === 'function') {
      try {
        const ms = (obj.toMillis as () => number)();
        return Number.isFinite(ms) && ms > 0 ? ms : 0;
      } catch {
        return 0;
      }
    }
    if (typeof obj.seconds === 'number' && Number.isFinite(obj.seconds)) {
      const nanos = typeof obj.nanoseconds === 'number' && Number.isFinite(obj.nanoseconds) ? obj.nanoseconds : 0;
      return Math.floor(obj.seconds * 1000 + nanos / 1_000_000);
    }
    if (typeof obj._seconds === 'number' && Number.isFinite(obj._seconds)) {
      const nanos = typeof obj._nanoseconds === 'number' && Number.isFinite(obj._nanoseconds) ? obj._nanoseconds : 0;
      return Math.floor(obj._seconds * 1000 + nanos / 1_000_000);
    }
    // Check common timestamp fields on records/settings objects
    const candidateFields = [
      '_updatedAt',
      'updatedAt',
      'lastUpdated',
      'modifiedAt',
      'syncedAt',
      'createdAt',
    ];
    let best = 0;
    for (const field of candidateFields) {
      if (field in obj && obj[field] !== undefined && obj[field] !== null) {
        const ms = extractAuthoritativeTimestampMs(obj[field]);
        if (ms > best) best = ms;
      }
    }
    return best;
  }
  return 0;
}

/**
 * Retrieve the current Firebase Auth ID token header (if a Firebase user is signed in)
 * so server API mutations can immediately write through to Cloud Firestore under the user's identity.
 */
export async function getOptionalFirebaseAuthHeaders(): Promise<Record<string, string>> {
  try {
    const { auth } = await import('../firebase');
    const currentUser = auth?.currentUser;
    if (!currentUser) return {};
    const token = await currentUser.getIdToken();
    return token ? { 'x-firebase-id-token': token } : {};
  } catch {
    return {};
  }
}

/**
 * Standard no-cache fetch wrapper with automatic `cache: 'no-store'` and optional
 * Firebase ID token forwarding for server-to-Firestore synchronization.
 */
export async function fetchNoCache(
  input: RequestInfo | URL,
  init: RequestInit = {},
  options: { includeFirebaseToken?: boolean } = {}
): Promise<Response> {
  const headers = new Headers(init.headers || {});
  if (!headers.has('Cache-Control')) {
    headers.set('Cache-Control', 'no-cache, no-store, must-revalidate');
  }
  if (!headers.has('Pragma')) {
    headers.set('Pragma', 'no-cache');
  }

  if (options.includeFirebaseToken && !headers.has('x-firebase-id-token')) {
    const fbHeaders = await getOptionalFirebaseAuthHeaders();
    for (const [k, v] of Object.entries(fbHeaders)) {
      headers.set(k, v);
    }
  }

  return fetch(input, {
    ...init,
    cache: 'no-store',
    credentials: init.credentials ?? 'include',
    headers,
  });
}

/**
 * Keys in localStorage that represent pure UI preferences (language, theme, etc.)
 * and should be preserved across logout/re-login.
 */
const PRESERVED_UI_PREFERENCE_KEYS = new Set<string>([
  'chayef_lang',
  'syomax_lang',
  'syomax_ui_lang',
  'i18nextLng',
  'app_language',
  'lang',
]);

/**
 * Prefixes/keys in localStorage that store ephemeral cached Firebase/API data,
 * tombstones, or mutation guards that MUST be cleared on logout or account switch
 * so the next login or session always loads fresh authoritative Firebase state.
 */
const EPHEMERAL_CACHE_PREFIXES = [
  'syomax_mutation_guard_v1:',
  'chayef_tenant_',
  'chayef_assoc_',
  'chayef_deleted_',
  'smart_platform_',
  'syomax_cached_',
  'syomax_cache_',
  'syomax_deleted_',
  'syomax_portal_',
  'syomax_platform_',
  'syomax_tutorials_',
  'syomax_ad_',
  'syomax_setup_',
  'syomax_support_',
  'syomax_sections_',
  'syomax_contributions_',
  'syomax_payments_',
  'syomax_tenants_',
  'deleted_activities_',
  'deleted_campaigns_',
  'deleted_members_',
  'deleted_operations_',
  'deleted_polls_',
  'deleted_subadmins_',
];

const EPHEMERAL_EXACT_KEYS = new Set<string>([
  'chayef_tenants_list',
  'chayef_tenants',
  'chayef_payments',
  'chayef_portal_settings',
  'syomax_portal_settings',
  'syomax_platform_identity',
  'syomax_tutorial_videos_v1',
  'syomax_tutorials_cache',
  'syomax_ad_campaigns',
  'syomax_ad_campaign_requests',
  'syomax_ad_promotion_config',
  'syomax_setup_service_config',
  'syomax_setup_service_requests',
  'syomax_platform_support_settings',
  'syomax_platform_support_tickets',
  'syomax_association_sections_config',
  'syomax_contribution_types',
  'syomax_platform_subadmins_v1',
]);

/**
 * Clear all ephemeral in-memory caches, in-flight request deduplication locks,
 * mutation guard timestamps, and cached localStorage data snapshots.
 *
 * NEVER deletes data from Firebase Firestore, Firebase Storage, or backend storage.
 * Preserves UI language preferences by default.
 */
export function resetAllClientCachesOnAuthChange(options?: {
  clearLocalDataCache?: boolean;
  preserveLanguage?: boolean;
}): void {
  const clearLocalDataCache = options?.clearLocalDataCache ?? true;
  const preserveLanguage = options?.preserveLanguage ?? true;

  // 1. Clear in-flight deduplication map so post-auth fetches always hit the server/Firestore fresh
  inFlightRequests.clear();

  // 2. Run all registered module-level in-memory cache resetters
  for (const resetter of cacheResetters) {
    try {
      resetter();
    } catch {
      // Never allow one resetter to abort clearing others
    }
  }

  // 3. Clear ephemeral cached data & stale mutation guards in localStorage / sessionStorage
  if (clearLocalDataCache && typeof window !== 'undefined') {
    try {
      const ls = window.localStorage;
      const keysToRemove: string[] = [];
      for (let i = 0; i < ls.length; i++) {
        const key = ls.key(i);
        if (!key) continue;
        if (preserveLanguage && PRESERVED_UI_PREFERENCE_KEYS.has(key)) continue;
        if (
          EPHEMERAL_EXACT_KEYS.has(key) ||
          EPHEMERAL_CACHE_PREFIXES.some((prefix) => key.startsWith(prefix))
        ) {
          keysToRemove.push(key);
        }
      }
      for (const key of keysToRemove) {
        try {
          ls.removeItem(key);
        } catch {
          // ignore
        }
      }
    } catch {
      // Storage may be unavailable in restricted contexts
    }

    try {
      const ss = window.sessionStorage;
      const sessionKeysToRemove: string[] = [];
      for (let i = 0; i < ss.length; i++) {
        const key = ss.key(i);
        if (!key) continue;
        if (
          key.startsWith('syomax_mutation_guard_v1:') ||
          key.startsWith('chayef_tenant_') ||
          key.startsWith('syomax_cache_')
        ) {
          sessionKeysToRemove.push(key);
        }
      }
      for (const key of sessionKeysToRemove) {
        try {
          ss.removeItem(key);
        } catch {
          // ignore
        }
      }
    } catch {
      // ignore
    }
  }
}

/**
 * Notify listeners across the app that fresh authoritative data should be hydrated
 * (e.g., immediately after login, re-authentication, or online recovery).
 */
export function dispatchAuthoritativeResyncEvent(reason: string): void {
  if (typeof window === 'undefined') return;
  try {
    window.dispatchEvent(
      new CustomEvent('syomax:authoritative-resync', {
        detail: { reason, timestamp: Date.now() },
      })
    );
  } catch {
    // ignore
  }
}
