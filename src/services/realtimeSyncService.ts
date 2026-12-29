import {
  doc,
  collection,
  query,
  where,
  limit,
  onSnapshot,
  Unsubscribe,
} from 'firebase/firestore';
import { onAuthStateChanged } from 'firebase/auth';
import {
  db,
  auth,
  BOOTSTRAP_ADMIN_EMAIL,
  handleFirestoreError,
  FirestoreOperationType,
  isFirestoreQuotaError,
  markClientFirestoreQuotaExhausted,
} from '../firebase';
import type {
  AssociationSettings,
  ActivityItem,
  DonationCampaign,
  Member,
  BoardMember,
  FinancialOperation,
  MemberContribution,
  Poll,
  UIElementConfig,
  MemberCardSettings,
  MemberRegistrationField,
  AssociationTenant,
  PlatformAdCampaign,
  TenantPaymentRecord,
} from '../types';
import { applyRealtimePlatformIdentity } from '../api/platformIdentityApi';
import { applyRealtimePortalSettings } from '../portalSettingsStorage';
import { applyRealtimeTenants, applyRealtimeDeletedTenantIds } from '../tenantStorage';
import { applyRealtimeAdCampaigns } from '../adCampaignStorage';
import { applyRealtimeAdPromotionConfig } from '../adPromotionConfigStorage';
import {
  applyRealtimeTenantPayments,
  applyRealtimePlatformPaymentSettings,
} from '../paymentStorage';
import { applyRealtimePlatformSupportSettings } from '../platformSupportStorage';
import { applyRealtimeSetupServiceConfig } from '../setupServiceStorage';
import { applyRealtimeAssociationSectionsConfig } from '../associationSectionsStorage';
import { applyRealtimeTutorials } from '../api/tutorialsApi';
import { MAIN_PORTAL_WATCH_VIDEOS_SCOPE } from '../initialTutorials';
import {
  getDeletedActivityIds,
  recordDeletedActivityId,
  getDeletedCampaignIds,
  recordDeletedCampaignId,
  getDeletedOperationIds,
  getDeletedContributionIds,
} from '../storage';

export interface TenantRealtimeHandlers {
  onSettings?: (settings: Partial<AssociationSettings> & { _updatedAt?: string; lastUpdated?: string }) => void;
  onActivities?: (activities: ActivityItem[]) => void;
  onCampaigns?: (campaigns: DonationCampaign[]) => void;
  onMembers?: (members: Member[]) => void;
  onBoardMembers?: (boardMembers: BoardMember[]) => void;
  onOperations?: (operations: FinancialOperation[]) => void;
  onContributions?: (contributions: MemberContribution[]) => void;
  onPolls?: (polls: Poll[]) => void;
  onUIElements?: (elements: UIElementConfig[]) => void;
  onMemberCardSettings?: (cardSettings: Partial<MemberCardSettings>) => void;
  onRegistrationFields?: (fields: MemberRegistrationField[]) => void;
}

function normalizeTenantForRealtime(tenantId?: string | null): string {
  if (!tenantId || tenantId === 'portal' || tenantId === 'default' || tenantId === 'master') {
    return 'tenant_nour';
  }
  return tenantId.trim();
}

function stableSignature(data: unknown): string {
  try {
    return JSON.stringify(data);
  } catch {
    return String(Date.now());
  }
}

let lastListenerQuotaWarnAt = 0;

function reportListenerError(error: unknown, path: string): void {
  const code = (error as any)?.code || '';
  if (code === 'permission-denied' && (!auth.currentUser || !auth.currentUser.emailVerified)) {
    return;
  }
  if (isFirestoreQuotaError(error)) {
    markClientFirestoreQuotaExhausted(error);
    const now = Date.now();
    if (now - lastListenerQuotaWarnAt > 60_000) {
      lastListenerQuotaWarnAt = now;
      console.warn(
        `[RealtimeSync] Firestore quota exceeded on ${path}. Upgrade the Firestore database instance from Free Tier in Firebase Console.`
      );
    }
    return;
  }
  try {
    handleFirestoreError(error, FirestoreOperationType.GET, path);
  } catch (err) {
    console.warn(`[RealtimeSync] Listener notice on ${path}:`, err);
  }
}

function isVerifiedFirebaseSession(): boolean {
  return Boolean(auth.currentUser && auth.currentUser.emailVerified);
}

/**
 * Subscribes to global SYOMAX platform collections & documents via Cloud Firestore `onSnapshot`:
 * - `platform_identity/main` (platform name, logo, WhatsApp)
 * - `portal_settings/main` (public portal layout, texts, logo, theme)
 * - `tenants` (registered associations, branding, status)
 * - `ad_campaigns` (live promotional campaigns)
 *
 * All visitors on any domain or device receive live updates automatically without reloading or clearing cache.
 */
export function subscribePlatformRealtime(): Unsubscribe {
  const unsubscribers: Unsubscribe[] = [];
  const lastSignatures = new Map<string, string>();

  const shouldEmit = (key: string, payload: unknown): boolean => {
    const sig = stableSignature(payload);
    if (lastSignatures.get(key) === sig) return false;
    lastSignatures.set(key, sig);
    return true;
  };

  // 1. Platform Identity (name, logo, WhatsApp)
  unsubscribers.push(
    onSnapshot(
      doc(db, 'platform_identity', 'main'),
      (snap) => {
        if (!snap.exists()) return;
        const data = snap.data() as Record<string, any>;
        if (!shouldEmit('platform_identity', data)) return;
        applyRealtimePlatformIdentity(data);
      },
      (error) => reportListenerError(error, 'platform_identity/main')
    )
  );

  // 2. Portal Settings (home page texts, visibility, logo, theme)
  unsubscribers.push(
    onSnapshot(
      doc(db, 'portal_settings', 'main'),
      (snap) => {
        if (!snap.exists()) return;
        const data = snap.data() as Record<string, any>;
        if (!shouldEmit('portal_settings', data)) return;
        applyRealtimePortalSettings(data);
      },
      (error) => reportListenerError(error, 'portal_settings/main')
    )
  );

  // 2b. Watch Videos (شاهد شرح بالفيديو كيفية استخدام المنصة) & Platform Tutorials live sync
  unsubscribers.push(
    onSnapshot(
      doc(db, 'portal_settings', MAIN_PORTAL_WATCH_VIDEOS_SCOPE),
      (snap) => {
        if (!snap.exists()) return;
        const data = snap.data() as Record<string, any>;
        if (!Array.isArray(data?.tutorials)) return;
        if (!shouldEmit('main_portal_watch_videos', data.tutorials)) return;
        applyRealtimeTutorials(
          data.tutorials,
          String(data.lastUpdated || data._updatedAt || new Date().toISOString()),
          MAIN_PORTAL_WATCH_VIDEOS_SCOPE
        );
      },
      (error) => reportListenerError(error, `portal_settings/${MAIN_PORTAL_WATCH_VIDEOS_SCOPE}`)
    )
  );

  unsubscribers.push(
    onSnapshot(
      doc(db, 'portal_settings', 'platform_tutorials'),
      (snap) => {
        if (!snap.exists()) return;
        const data = snap.data() as Record<string, any>;
        if (!Array.isArray(data?.tutorials)) return;
        if (!shouldEmit('platform_tutorials', data.tutorials)) return;
        applyRealtimeTutorials(
          data.tutorials,
          String(data.lastUpdated || data._updatedAt || new Date().toISOString()),
          'platform_tutorials'
        );
      },
      (error) => reportListenerError(error, 'portal_settings/platform_tutorials')
    )
  );

  // 3a. Deleted Tenants Registry (ensures all open devices immediately purge permanently deleted associations)
  unsubscribers.push(
    onSnapshot(
      doc(db, 'settings', 'deleted_tenants_registry'),
      (snap) => {
        if (snap.metadata.fromCache && !snap.metadata.hasPendingWrites) return;
        if (!snap.exists()) return;
        const data = snap.data() as { deletedTenantIds?: string[] };
        const ids = Array.isArray(data?.deletedTenantIds)
          ? data.deletedTenantIds.filter((id): id is string => typeof id === 'string' && id.trim().length > 0)
          : [];
        if (ids.length === 0) return;
        if (!shouldEmit('deleted_tenants_registry', ids)) return;
        applyRealtimeDeletedTenantIds(ids);
      },
      (error) => reportListenerError(error, 'settings/deleted_tenants_registry')
    )
  );

  // 3b. Tenants Collection (associations directory, logos, banners, activation status)
  unsubscribers.push(
    onSnapshot(
      query(collection(db, 'tenants'), limit(300)),
      (snap) => {
        if (snap.metadata.fromCache && !snap.metadata.hasPendingWrites) return;
        if (snap.empty) return;
        const tenantsList: AssociationTenant[] = [];
        snap.forEach((docSnap) => {
          const raw = docSnap.data() as Record<string, any>;
          if (raw && raw.id) {
            const cleaned: Record<string, any> = { ...raw };
            delete cleaned.totalBalance;
            delete cleaned.currentBalance;
            delete cleaned.operationalBalance;
            if (cleaned.stats && typeof cleaned.stats === 'object') {
              const s = { ...cleaned.stats };
              delete s.totalBalance;
              cleaned.stats = s;
            }
            tenantsList.push(cleaned as AssociationTenant);
          }
        });
        if (tenantsList.length === 0) return;
        if (!shouldEmit('tenants', tenantsList)) return;
        applyRealtimeTenants(tenantsList, { authoritative: !snap.metadata.fromCache });
      },
      (error) => reportListenerError(error, 'tenants')
    )
  );

  // 4. Live Ad Campaigns & 5. Live Tenant Payments — auth-reactive so delayed Firebase Auth
  // restoration or login/logout dynamically attaches/detaches protected listeners.
  let authScopedUnsubs: Unsubscribe[] = [];
  let lastAuthScopeKey = '';
  let adCampaignsSawData = false;
  let tenantPaymentsSawData = false;

  const detachAuthScopedListeners = () => {
    for (const u of authScopedUnsubs) {
      try {
        u();
      } catch {}
    }
    authScopedUnsubs = [];
  };

  const attachAuthScopedListeners = () => {
    const isVerified = isVerifiedFirebaseSession();
    const isBootstrapAdminSession = Boolean(
      auth.currentUser?.email === BOOTSTRAP_ADMIN_EMAIL && auth.currentUser?.emailVerified
    );
    const scopeKey = `${auth.currentUser?.uid || 'anon'}:${isVerified}:${isBootstrapAdminSession}`;
    if (scopeKey === lastAuthScopeKey && authScopedUnsubs.length > 0) return;
    lastAuthScopeKey = scopeKey;
    detachAuthScopedListeners();

    const adCampaignsQuery = isBootstrapAdminSession
      ? query(collection(db, 'ad_campaigns'), limit(100))
      : query(collection(db, 'ad_campaigns'), where('isActive', '==', true), limit(100));

    authScopedUnsubs.push(
      onSnapshot(
        adCampaignsQuery,
        (snap) => {
          const list: PlatformAdCampaign[] = [];
          snap.forEach((docSnap) => {
            const data = docSnap.data() as PlatformAdCampaign;
            if (data && data.id) {
              list.push(data);
            }
          });
          if (list.length > 0) {
            adCampaignsSawData = true;
          } else if (!adCampaignsSawData) {
            return;
          }
          list.sort((a, b) => (a.priorityOrder || 99) - (b.priorityOrder || 99));
          if (!shouldEmit('ad_campaigns', list)) return;
          applyRealtimeAdCampaigns(list);
        },
        (error) => reportListenerError(error, 'ad_campaigns')
      )
    );

    if (isVerified) {
      authScopedUnsubs.push(
        onSnapshot(
          query(collection(db, 'tenant_payments'), limit(300)),
          (snap) => {
            const list: TenantPaymentRecord[] = [];
            snap.forEach((docSnap) => {
              const data = docSnap.data() as TenantPaymentRecord;
              if (data && (data.id || docSnap.id) && data.tenantId) {
                list.push({ ...data, id: data.id || docSnap.id });
              }
            });
            if (list.length > 0) {
              tenantPaymentsSawData = true;
            } else if (!tenantPaymentsSawData) {
              return;
            }
            list.sort(
              (a, b) =>
                new Date(b.submittedAt || b.createdAt || 0).getTime() -
                new Date(a.submittedAt || a.createdAt || 0).getTime()
            );
            if (!shouldEmit('tenant_payments', list)) return;
            applyRealtimeTenantPayments(list);
          },
          (error) => reportListenerError(error, 'tenant_payments')
        )
      );
    }
  };

  // 4b. Ad Promotion Section Central Config (price, titles, copy, button labels)
  unsubscribers.push(
    onSnapshot(
      doc(db, 'platform_ad_promotion', 'config'),
      (snap) => {
        if (!snap.exists()) return;
        const data = snap.data() as Record<string, any>;
        if (!shouldEmit('platform_ad_promotion', data)) return;
        applyRealtimeAdPromotionConfig(data);
      },
      (error) => reportListenerError(error, 'platform_ad_promotion/config')
    )
  );

  // 4c. Central Platform Payment Settings (Bank Account, Cash Plus, Fees)
  unsubscribers.push(
    onSnapshot(
      doc(db, 'platform_payment_settings', 'main'),
      (snap) => {
        if (!snap.exists()) return;
        const data = snap.data() as Record<string, any>;
        if (!shouldEmit('platform_payment_settings', data)) return;
        applyRealtimePlatformPaymentSettings(data);
      },
      (error) => reportListenerError(error, 'platform_payment_settings/main')
    )
  );

  // 4d. Central Platform Support Settings (Bank Account, Cash Plus, QR, Custom Methods)
  unsubscribers.push(
    onSnapshot(
      doc(db, 'platform_support_settings', 'main'),
      (snap) => {
        if (!snap.exists()) return;
        const data = snap.data() as Record<string, any>;
        if (!shouldEmit('platform_support_settings', data)) return;
        applyRealtimePlatformSupportSettings(data);
      },
      (error) => reportListenerError(error, 'platform_support_settings/main')
    )
  );

  // 4e. Assisted Platform Setup Service Config (Default 100 MAD pricing & section texts)
  unsubscribers.push(
    onSnapshot(
      doc(db, 'platform_setup_service', 'config'),
      (snap) => {
        if (!snap.exists()) return;
        const data = snap.data() as Record<string, any>;
        if (!shouldEmit('platform_setup_service', data)) return;
        applyRealtimeSetupServiceConfig(data);
      },
      (error) => reportListenerError(error, 'platform_setup_service/config')
    )
  );

  // 4f. Association Dashboard Sections Global Visibility Config (Live across all devices)
  unsubscribers.push(
    onSnapshot(
      doc(db, 'portal_settings', 'association_sections_config'),
      (snap) => {
        if (!snap.exists()) return;
        const data = snap.data() as Record<string, any>;
        if (!shouldEmit('portal_settings/association_sections_config', data)) return;
        applyRealtimeAssociationSectionsConfig(data);
      },
      (error) => reportListenerError(error, 'portal_settings/association_sections_config')
    )
  );

  // Attach initial auth-scoped listeners and re-evaluate whenever Firebase Auth changes
  attachAuthScopedListeners();
  const unsubAuth = onAuthStateChanged(auth, () => {
    attachAuthScopedListeners();
  });

  return () => {
    try {
      unsubAuth();
    } catch {}
    detachAuthScopedListeners();
    for (const unsub of unsubscribers) {
      try {
        unsub();
      } catch {}
    }
    lastSignatures.clear();
  };
}

/**
 * Subscribes to all live Cloud Firestore collections & documents scoped strictly to `tenantId`.
 * Automatically propagates:
 * - Association branding, logo, cover banner & info (`settings/{tenantId}`)
 * - Activities & gallery photos additions/edits/deletions (`activities`)
 * - Donation campaigns & media (`campaigns`)
 * - Members profiles & self-updates (`members`)
 * - Board members (`board_members`)
 * - Financial transparency ledger (`operations` & `contributions`)
 * - Polls & live votes (`polls`)
 * - UI visibility configuration (`ui_elements/{tenantId}`)
 * - Member card settings (`settings/{tenantId}_member_card`)
 * - Global registration fields (`settings/global_registration_fields`)
 */
export function subscribeTenantRealtime(
  tenantId: string,
  handlers: TenantRealtimeHandlers
): Unsubscribe {
  const cleanTenant = normalizeTenantForRealtime(tenantId);
  const unsubscribers: Unsubscribe[] = [];
  const lastSignatures = new Map<string, string>();
  const sawNonEmpty = new Set<string>();

  const shouldEmit = (key: string, payload: unknown): boolean => {
    const sig = stableSignature(payload);
    if (lastSignatures.get(key) === sig) return false;
    lastSignatures.set(key, sig);
    return true;
  };

  // 1. Association Settings (Name, Logo, Cover Banner, Colors, Bank Info, Tagline)
  if (handlers.onSettings) {
    const path = `settings/${cleanTenant}`;
    unsubscribers.push(
      onSnapshot(
        doc(db, 'settings', cleanTenant),
        (snap) => {
          if (snap.metadata.fromCache && !snap.metadata.hasPendingWrites) return;
          if (!snap.exists()) return;
          const data = snap.data() as Record<string, any>;
          if (!shouldEmit(path, data)) return;
          handlers.onSettings?.(data);
        },
        (error) => reportListenerError(error, path)
      )
    );
  }

  // 2. Activities & Photo Galleries (Live additions, edits, photo uploads & permanent deletions)
  if (handlers.onActivities) {
    const path = `activities[tenantId=${cleanTenant}]`;
    const q = query(collection(db, 'activities'), where('tenantId', '==', cleanTenant), limit(250));
    const metaRef = doc(db, 'settings', `${cleanTenant}_activities_meta`);

    let latestActivitiesDocs: ActivityItem[] = [];
    let activitiesCollectionLoaded = false;
    let hasActivitiesMeta = false;
    let cloudDeletedActivityIds = new Set<string>();

    const emitActivities = () => {
      if (!activitiesCollectionLoaded) return;
      const deletedIds = new Set<string>([
        ...getDeletedActivityIds(cleanTenant),
        ...Array.from(cloudDeletedActivityIds),
      ]);
      const list = latestActivitiesDocs.filter((item) => item && item.id && !deletedIds.has(item.id));
      if (list.length > 0) {
        sawNonEmpty.add(path);
      } else if (!sawNonEmpty.has(path) && !hasActivitiesMeta && deletedIds.size === 0) {
        return;
      }
      list.sort(
        (a, b) =>
          new Date(b.date || (b as any).createdAt || 0).getTime() -
          new Date(a.date || (a as any).createdAt || 0).getTime()
      );
      if (!shouldEmit(path, list)) return;
      handlers.onActivities?.(list);
    };

    unsubscribers.push(
      onSnapshot(
        metaRef,
        (snap) => {
          if (snap.metadata.fromCache && !snap.metadata.hasPendingWrites) return;
          if (!snap.exists()) return;
          hasActivitiesMeta = true;
          const data = snap.data() as { deletedActivityIds?: string[] };
          const incomingDeleted = Array.isArray(data?.deletedActivityIds)
            ? data.deletedActivityIds.filter(Boolean).map(String)
            : [];
          cloudDeletedActivityIds = new Set(incomingDeleted);
          for (const delId of incomingDeleted) {
            recordDeletedActivityId(delId, cleanTenant);
          }
          emitActivities();
        },
        (error) => reportListenerError(error, `settings/${cleanTenant}_activities_meta`)
      )
    );

    unsubscribers.push(
      onSnapshot(
        q,
        (snap) => {
          if (snap.metadata.fromCache && !snap.metadata.hasPendingWrites) return;
          activitiesCollectionLoaded = true;
          const docs: ActivityItem[] = [];
          snap.forEach((docSnap) => {
            const { proofDocumentUrl: _docUrl, proofAttachment: _att, ...publicData } = (docSnap.data() || {}) as any;
            const data = publicData as ActivityItem;
            if (data && data.id) {
              docs.push({
                ...data,
                isActive: data.isActive !== false && (data as any).isActive !== 'false',
              });
            }
          });
          latestActivitiesDocs = docs;
          emitActivities();
        },
        (error) => reportListenerError(error, path)
      )
    );
  }

  // 3. Donation Campaigns (Live cover images, videos, collected amounts, additions/permanent deletions)
  if (handlers.onCampaigns) {
    const path = `campaigns[tenantId=${cleanTenant}]`;
    const q = query(collection(db, 'campaigns'), where('tenantId', '==', cleanTenant), limit(200));
    const bundleRef = doc(db, 'settings', `${cleanTenant}_campaigns_bundle`);

    let latestCollectionDocs: DonationCampaign[] = [];
    let latestBundleCampaigns: DonationCampaign[] = [];
    let latestBundleRemovedIds: string[] = [];
    let sawBundleExists = false;

    const seedCovers = new Set([
      'https://images.unsplash.com/photo-1488521787991-ed7bbaae773c?auto=format&fit=crop&w=1200&q=80',
      'https://images.unsplash.com/photo-1541544741938-0af808871cc0?auto=format&fit=crop&w=1200&q=80',
      'https://images.unsplash.com/photo-1469571486292-0ba58a3f068b?auto=format&fit=crop&w=1200&q=80',
    ]);

    const emitMergedCampaigns = () => {
      const deletedIds = new Set([
        ...getDeletedCampaignIds(cleanTenant),
        ...latestBundleRemovedIds,
      ]);
      const byId = new Map<string, DonationCampaign>();

      const mergeCandidate = (raw: DonationCampaign) => {
        if (!raw || !raw.id || deletedIds.has(raw.id)) return;
        const incoming: DonationCampaign = {
          ...raw,
          coverImage: raw.coverImage ? String(raw.coverImage).trim() : '',
          videoUrl: raw.videoUrl && String(raw.videoUrl).trim() ? String(raw.videoUrl).trim() : undefined,
          tenantId: cleanTenant,
          associationId: cleanTenant,
        };
        const existing = byId.get(incoming.id);
        if (!existing) {
          byId.set(incoming.id, incoming);
          return;
        }
        const exTs = new Date(existing.updatedAt || existing.createdAt || 0).getTime() || 0;
        const inTs = new Date(incoming.updatedAt || incoming.createdAt || 0).getTime() || 0;
        const primary = inTs >= exTs ? incoming : existing;
        const secondary = inTs >= exTs ? existing : incoming;
        let resolvedCover = primary.coverImage || secondary.coverImage;
        if (
          (!resolvedCover || seedCovers.has(resolvedCover)) &&
          secondary.coverImage &&
          !seedCovers.has(secondary.coverImage)
        ) {
          resolvedCover = secondary.coverImage;
        }
        byId.set(incoming.id, {
          ...secondary,
          ...primary,
          coverImage: resolvedCover,
          videoUrl: primary.videoUrl || (exTs === inTs ? secondary.videoUrl : undefined),
        });
      };

      for (const c of latestBundleCampaigns) mergeCandidate(c);
      for (const c of latestCollectionDocs) mergeCandidate(c);

      const list = Array.from(byId.values());
      if (list.length > 0) {
        sawNonEmpty.add(path);
      } else if (
        !sawNonEmpty.has(path) &&
        !sawBundleExists &&
        latestBundleRemovedIds.length === 0 &&
        deletedIds.size === 0
      ) {
        return;
      }

      list.sort(
        (a, b) =>
          new Date(b.createdAt || 0).getTime() -
          new Date(a.createdAt || 0).getTime()
      );
      if (!shouldEmit(path, list)) return;
      handlers.onCampaigns?.(list);
    };

    unsubscribers.push(
      onSnapshot(
        q,
        (snap) => {
          if (snap.metadata.fromCache && !snap.metadata.hasPendingWrites) return;
          const docs: DonationCampaign[] = [];
          snap.forEach((docSnap) => {
            const data = docSnap.data() as DonationCampaign;
            if (data && data.id) {
              docs.push(data);
            }
          });
          latestCollectionDocs = docs;
          emitMergedCampaigns();
        },
        (error) => reportListenerError(error, path)
      )
    );

    unsubscribers.push(
      onSnapshot(
        bundleRef,
        (snap) => {
          if (snap.metadata.fromCache && !snap.metadata.hasPendingWrites) return;
          if (!snap.exists()) {
            latestBundleCampaigns = [];
            return;
          }
          sawBundleExists = true;
          const bData = snap.data() as { campaigns?: DonationCampaign[]; removedIds?: string[] };
          latestBundleCampaigns = Array.isArray(bData?.campaigns) ? bData.campaigns : [];
          latestBundleRemovedIds = Array.isArray(bData?.removedIds)
            ? bData.removedIds.filter(Boolean).map(String)
            : [];
          for (const remId of latestBundleRemovedIds) {
            recordDeletedCampaignId(remId, cleanTenant);
          }
          emitMergedCampaigns();
        },
        (error) => reportListenerError(error, `${path}_bundle`)
      )
    );
  }

  // 4-7 & 9. Protected tenant collections (members, board_members, operations, contributions, ui_elements)
  // Attached dynamically via onAuthStateChanged so restoring Firebase Auth after mount always subscribes live.
  // Cloud deletion tombstones from `settings/{cleanTenant}_records_meta` are tracked live to prevent resurrection.
  let hasRecordsMeta = false;
  let cloudDeletedMemberIds = new Set<string>();
  let cloudDeletedBoardIds = new Set<string>();
  let cloudDeletedOpIds = new Set<string>();
  let cloudDeletedContribIds = new Set<string>();

  let latestMembersDocs: Member[] = [];
  let membersLoaded = false;
  let latestBoardDocs: BoardMember[] = [];
  let boardLoaded = false;
  let latestOpsDocs: FinancialOperation[] = [];
  let opsLoaded = false;
  let latestContribsDocs: MemberContribution[] = [];
  let contribsLoaded = false;

  const emitMembers = () => {
    if (!handlers.onMembers || !membersLoaded) return;
    const path = `members[tenantId=${cleanTenant}]`;
    const list = latestMembersDocs.filter((m) => m && m.id && !cloudDeletedMemberIds.has(m.id));
    if (list.length > 0) {
      sawNonEmpty.add(path);
    } else if (!sawNonEmpty.has(path) && !hasRecordsMeta && cloudDeletedMemberIds.size === 0) {
      return;
    }
    if (!shouldEmit(path, list)) return;
    handlers.onMembers?.(list);
  };

  const emitBoardMembers = () => {
    if (!handlers.onBoardMembers || !boardLoaded) return;
    const path = `board_members[tenantId=${cleanTenant}]`;
    const list = latestBoardDocs.filter((b) => b && b.id && !cloudDeletedBoardIds.has(b.id));
    if (list.length > 0) {
      sawNonEmpty.add(path);
    } else if (!sawNonEmpty.has(path) && !hasRecordsMeta && cloudDeletedBoardIds.size === 0) {
      return;
    }
    if (!shouldEmit(path, list)) return;
    handlers.onBoardMembers?.(list);
  };

  const emitOperations = () => {
    if (!handlers.onOperations || !opsLoaded) return;
    const path = `operations[tenantId=${cleanTenant}]`;
    const deletedIds = new Set<string>([
      ...getDeletedOperationIds(cleanTenant),
      ...Array.from(cloudDeletedOpIds),
    ]);
    const list = latestOpsDocs.filter((op) => op && op.id && !deletedIds.has(op.id));
    if (list.length > 0) {
      sawNonEmpty.add(path);
    } else if (!sawNonEmpty.has(path) && !hasRecordsMeta && deletedIds.size === 0) {
      return;
    }
    list.sort(
      (a, b) =>
        new Date(b.date || b.createdAt || 0).getTime() -
        new Date(a.date || a.createdAt || 0).getTime()
    );
    if (!shouldEmit(path, list)) return;
    handlers.onOperations?.(list);
  };

  const emitContributions = () => {
    if (!handlers.onContributions || !contribsLoaded) return;
    const path = `contributions[tenantId=${cleanTenant}]`;
    const deletedIds = new Set<string>([
      ...getDeletedContributionIds(cleanTenant),
      ...Array.from(cloudDeletedContribIds),
    ]);
    const list = latestContribsDocs.filter((c) => c && c.id && !deletedIds.has(c.id));
    if (list.length > 0) {
      sawNonEmpty.add(path);
    } else if (!sawNonEmpty.has(path) && !hasRecordsMeta && deletedIds.size === 0) {
      return;
    }
    list.sort(
      (a, b) =>
        new Date(b.createdAt || b.date || 0).getTime() -
        new Date(a.createdAt || a.date || 0).getTime()
    );
    if (!shouldEmit(path, list)) return;
    handlers.onContributions?.(list);
  };

  if (
    handlers.onMembers ||
    handlers.onBoardMembers ||
    handlers.onOperations ||
    handlers.onContributions
  ) {
    unsubscribers.push(
      onSnapshot(
        doc(db, 'settings', `${cleanTenant}_records_meta`),
        (snap) => {
          if (snap.metadata.fromCache && !snap.metadata.hasPendingWrites) return;
          if (!snap.exists()) return;
          hasRecordsMeta = true;
          const data = snap.data() as {
            deletedMemberIds?: string[];
            deletedBoardMemberIds?: string[];
            deletedOperationIds?: string[];
            deletedContributionIds?: string[];
          };
          cloudDeletedMemberIds = new Set(
            Array.isArray(data?.deletedMemberIds) ? data.deletedMemberIds.filter(Boolean).map(String) : []
          );
          cloudDeletedBoardIds = new Set(
            Array.isArray(data?.deletedBoardMemberIds) ? data.deletedBoardMemberIds.filter(Boolean).map(String) : []
          );
          cloudDeletedOpIds = new Set(
            Array.isArray(data?.deletedOperationIds) ? data.deletedOperationIds.filter(Boolean).map(String) : []
          );
          cloudDeletedContribIds = new Set(
            Array.isArray(data?.deletedContributionIds) ? data.deletedContributionIds.filter(Boolean).map(String) : []
          );
          emitMembers();
          emitBoardMembers();
          emitOperations();
          emitContributions();
        },
        (error) => reportListenerError(error, `settings/${cleanTenant}_records_meta`)
      )
    );
  }

  let protectedUnsubs: Unsubscribe[] = [];
  let lastProtectedAuthKey = '';

  const detachProtectedListeners = () => {
    for (const u of protectedUnsubs) {
      try {
        u();
      } catch {}
    }
    protectedUnsubs = [];
  };

  const attachProtectedListeners = () => {
    const verified = isVerifiedFirebaseSession();
    const authKey = verified ? `${auth.currentUser?.uid || ''}:verified` : 'unverified';
    if (authKey === lastProtectedAuthKey) return;
    lastProtectedAuthKey = authKey;
    detachProtectedListeners();
    if (!verified) return;

    // 4. Association Members
    if (handlers.onMembers) {
      const path = `members[tenantId=${cleanTenant}]`;
      const q = query(collection(db, 'members'), where('tenantId', '==', cleanTenant), limit(500));
      protectedUnsubs.push(
        onSnapshot(
          q,
          (snap) => {
            if (snap.metadata.fromCache && !snap.metadata.hasPendingWrites) return;
            membersLoaded = true;
            const list: Member[] = [];
            snap.forEach((docSnap) => {
              const data = docSnap.data() as Member;
              if (data && data.id) {
                list.push(data);
              }
            });
            latestMembersDocs = list;
            emitMembers();
          },
          (error) => reportListenerError(error, path)
        )
      );
    }

    // 5. Board Members
    if (handlers.onBoardMembers) {
      const path = `board_members[tenantId=${cleanTenant}]`;
      const q = query(collection(db, 'board_members'), where('tenantId', '==', cleanTenant), limit(100));
      protectedUnsubs.push(
        onSnapshot(
          q,
          (snap) => {
            if (snap.metadata.fromCache && !snap.metadata.hasPendingWrites) return;
            boardLoaded = true;
            const list: BoardMember[] = [];
            snap.forEach((docSnap) => {
              const data = docSnap.data() as BoardMember;
              if (data && data.id) {
                list.push(data);
              }
            });
            latestBoardDocs = list;
            emitBoardMembers();
          },
          (error) => reportListenerError(error, path)
        )
      );
    }

    // 6. Financial Operations
    if (handlers.onOperations) {
      const path = `operations[tenantId=${cleanTenant}]`;
      const q = query(collection(db, 'operations'), where('tenantId', '==', cleanTenant), limit(500));
      protectedUnsubs.push(
        onSnapshot(
          q,
          (snap) => {
            if (snap.metadata.fromCache && !snap.metadata.hasPendingWrites) return;
            opsLoaded = true;
            const list: FinancialOperation[] = [];
            snap.forEach((docSnap) => {
              const raw = docSnap.data() as Record<string, any>;
              if (raw && raw.id) {
                const cleaned: Record<string, any> = { ...raw };
                delete cleaned.balanceAfter;
                delete cleaned.currentBalance;
                delete cleaned.operationalBalance;
                if (Array.isArray(cleaned.revisions)) {
                  cleaned.revisions = cleaned.revisions.map((r: any) => {
                    if (!r || typeof r !== 'object') return r;
                    const { balanceAfter: _omitted, ...safeRev } = r;
                    return safeRev;
                  });
                }
                list.push(cleaned as FinancialOperation);
              }
            });
            latestOpsDocs = list;
            emitOperations();
          },
          (error) => reportListenerError(error, path)
        )
      );
    }

    // 7. Member Contributions
    if (handlers.onContributions) {
      const path = `contributions[tenantId=${cleanTenant}]`;
      const q = query(collection(db, 'contributions'), where('tenantId', '==', cleanTenant), limit(500));
      protectedUnsubs.push(
        onSnapshot(
          q,
          (snap) => {
            if (snap.metadata.fromCache && !snap.metadata.hasPendingWrites) return;
            contribsLoaded = true;
            const list: MemberContribution[] = [];
            snap.forEach((docSnap) => {
              const data = docSnap.data() as MemberContribution;
              if (data && data.id) {
                list.push(data);
              }
            });
            latestContribsDocs = list;
            emitContributions();
          },
          (error) => reportListenerError(error, path)
        )
      );
    }

    // 9. UI Elements Configuration
    if (handlers.onUIElements) {
      const path = `ui_elements/${cleanTenant}`;
      protectedUnsubs.push(
        onSnapshot(
          doc(db, 'ui_elements', cleanTenant),
          (snap) => {
            if (snap.metadata.fromCache && !snap.metadata.hasPendingWrites) return;
            if (!snap.exists()) return;
            const data = snap.data() as { elements?: UIElementConfig[] };
            if (!Array.isArray(data?.elements) || data.elements.length === 0) return;
            if (!shouldEmit(path, data.elements)) return;
            handlers.onUIElements?.(data.elements);
          },
          (error) => reportListenerError(error, path)
        )
      );
    }
  };

  attachProtectedListeners();
  const unsubTenantAuth = onAuthStateChanged(auth, () => {
    attachProtectedListeners();
  });

  // 8. Polls & Live Member Voting (with cloud deletion tombstone guard)
  if (handlers.onPolls) {
    const path = `polls[tenantId=${cleanTenant}]`;
    const q = query(collection(db, 'polls'), where('tenantId', '==', cleanTenant), limit(150));
    const pollsMetaRef = doc(db, 'settings', `${cleanTenant}_polls_meta`);

    let latestPollsDocs: Poll[] = [];
    let pollsCollectionLoaded = false;
    let hasPollsMeta = false;
    let cloudDeletedPollIds = new Set<string>();

    const emitPolls = () => {
      if (!pollsCollectionLoaded) return;
      const list = latestPollsDocs.filter((p) => p && p.id && !cloudDeletedPollIds.has(p.id));
      if (list.length > 0) {
        sawNonEmpty.add(path);
      } else if (!sawNonEmpty.has(path) && !hasPollsMeta && cloudDeletedPollIds.size === 0) {
        return;
      }
      if (!shouldEmit(path, list)) return;
      handlers.onPolls?.(list);
    };

    unsubscribers.push(
      onSnapshot(
        pollsMetaRef,
        (snap) => {
          if (snap.metadata.fromCache && !snap.metadata.hasPendingWrites) return;
          if (!snap.exists()) return;
          hasPollsMeta = true;
          const data = snap.data() as { deletedPollIds?: string[] };
          cloudDeletedPollIds = new Set(
            Array.isArray(data?.deletedPollIds) ? data.deletedPollIds.filter(Boolean).map(String) : []
          );
          emitPolls();
        },
        (error) => reportListenerError(error, `settings/${cleanTenant}_polls_meta`)
      )
    );

    unsubscribers.push(
      onSnapshot(
        q,
        (snap) => {
          if (snap.metadata.fromCache && !snap.metadata.hasPendingWrites) return;
          pollsCollectionLoaded = true;
          const list: Poll[] = [];
          snap.forEach((docSnap) => {
            const data = docSnap.data() as Poll;
            if (data && data.id) {
              list.push(data);
            }
          });
          latestPollsDocs = list;
          emitPolls();
        },
        (error) => reportListenerError(error, path)
      )
    );
  }

  // 10. Member Card Settings (official stamp, signature, layout)
  if (handlers.onMemberCardSettings) {
    const path = `settings/${cleanTenant}_member_card`;
    unsubscribers.push(
      onSnapshot(
        doc(db, 'settings', `${cleanTenant}_member_card`),
        (snap) => {
          if (snap.metadata.fromCache && !snap.metadata.hasPendingWrites) return;
          if (!snap.exists()) return;
          const data = snap.data() as Partial<MemberCardSettings>;
          if (!shouldEmit(path, data)) return;
          handlers.onMemberCardSettings?.(data);
        },
        (error) => reportListenerError(error, path)
      )
    );
  }

  // 11. Global Registration Form Fields
  if (handlers.onRegistrationFields) {
    const path = 'settings/global_registration_fields';
    unsubscribers.push(
      onSnapshot(
        doc(db, 'settings', 'global_registration_fields'),
        (snap) => {
          if (!snap.exists()) return;
          const data = snap.data() as { registrationFields?: MemberRegistrationField[] };
          if (!Array.isArray(data?.registrationFields) || data.registrationFields.length === 0) return;
          if (!shouldEmit(path, data.registrationFields)) return;
          handlers.onRegistrationFields?.(data.registrationFields);
        },
        (error) => reportListenerError(error, path)
      )
    );
  }

  return () => {
    try {
      unsubTenantAuth();
    } catch {}
    detachProtectedListeners();
    for (const unsub of unsubscribers) {
      try {
        unsub();
      } catch {}
    }
    lastSignatures.clear();
    sawNonEmpty.clear();
  };
}
