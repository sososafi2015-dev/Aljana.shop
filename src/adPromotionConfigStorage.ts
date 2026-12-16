import { useState, useEffect } from 'react';
import {
  doc,
  getDoc,
  setDoc,
  collection,
  getDocs,
  query,
  orderBy,
  limit,
  serverTimestamp,
} from 'firebase/firestore';
import type {
  AdPromotionConfig,
  AdPromotionAuditLogEntry,
  MasterAdminSession,
} from './types';
import {
  db,
  auth,
  BOOTSTRAP_ADMIN_EMAIL,
  handleFirestoreError,
  FirestoreOperationType,
  getFreshDocSnap,
  getFreshQuerySnap,
  getFirebaseIdTokenHeader,
} from './firebase';
import { getMasterAuthToken } from './authSessionClient';
import { dedupeInFlight, registerCacheResetter } from './utils/cacheSyncManager';
import {
  getPlatformPaymentSettings,
  savePlatformPaymentSettings,
  updateAdCreationFee,
} from './paymentStorage';

export const AD_PROMOTION_CONFIG_STORAGE_KEY = 'syomax_ad_promotion_config_v1';
export const AD_PROMOTION_LOGS_STORAGE_KEY = 'syomax_ad_promotion_audit_logs_v1';
export const AD_PROMOTION_CONFIG_EVENT = 'ad-promotion-config-updated';

export const DEFAULT_AD_PROMOTION_CONFIG: AdPromotionConfig = {
  id: 'config',
  adCreationFeeMad: 199,
  adCreationFeeUsd: 20,
  exchangeRate: 9.95,

  badgeText: 'خدمة الترويج والظهور المميز للمشاريع',
  mainTitle: 'إنشاء إعلان',
  subtitle: 'سيتم إظهار جمعيتك في الصفحة الأولى بواجهة المنصة في قسم تلقي التبرعات.',
  rateBadgeLabel: 'سعر الإعلان الشهري المعتمد:',
  rateAuthorityNote: 'محدد ومعتمد من الإدارة العامة للمنصة',
  formSectionTitle: 'تحديد مدة وفترة الإعلان',
  formSectionSubtitle: 'حدد تاريخ بداية ونهاية الحملة الإعلانية، أو اختر المدة بالشهور مباشرة.',
  minDurationBadge: 'الحد الأدنى: شهر واحد',

  campaignTitleLabel: 'عنوان الإعلان / الحملة الترويجية',
  campaignTitleHint: 'يظهر في تقرير الحملات والواجهة',
  campaignTitlePlaceholder: 'مثال: إعلان مشاريع جمعية النور للتنمية والتضامن',
  benefitsHeading: 'مميزات الظهور الإعلاني:',
  benefitsList: [
    'إظهار مشاريع وتبرعات الجمعية في واجهة المنصة بالصفحة الأولى.',
    'أولوية في ترتيب الظهور لجذب المحسنين والمتبرعين.',
    'شعار وبطاقة الجمعية مع رابط مباشر لصفحة جمع التبرعات.',
  ],
  rulesHeading: 'ضوابط مدة الإعلان والظهور:',
  rulesItems: [
    'مدة الإعلان محددة بالشهور فقط، ولا يسمح النظام بأي إعلان يقل عن شهر كامل (30 يوماً).',
    'يبدأ ظهور الجمعية فور تأكيد الدفع من الإدارة العامة، ويستمر طوال فترة الحملة المحددة.',
  ],
  historyHeading: 'سجل طلبات تدشين الحملات الإعلانية للجمعية',
  historyEmptyText: 'لا توجد طلبات إعلانات سابقة لهذه الجمعية حتى الآن.',
  costSummaryTitle: 'ملخص التكلفة والحساب',
  officialRateBadge: 'تسعيرة رسمية',

  primaryCtaText: 'الانتقال إلى خطوة الدفع والتدشين',
  previewButtonText: 'مشاهدة الحملة الإعلانية',
  headerPreviewButtonText: 'مشاهدة الحملة الإعلانية',
  saveDraftButtonText: 'حفظ بيانات الحملة الإعلانية',
  publicDonationsPreviewButtonText: 'معاينة قسم التبرعات في الصفحة الأولى',

  updatedAt: '2025-01-01T00:00:00.000Z',
  updatedBy: 'النظام الرئيسي',
  updatedByUid: 'system',
  version: 1,
};

let memoryConfigCache: AdPromotionConfig | null = null;

registerCacheResetter(() => {
  memoryConfigCache = null;
});

function normalizeTimestampValue(val: any, fallback: string): string {
  if (!val) return fallback;
  if (typeof val === 'string' && val.trim()) return val.trim();
  if (typeof val?.toDate === 'function') {
    try {
      return val.toDate().toISOString();
    } catch {
      return fallback;
    }
  }
  if (typeof val === 'object' && typeof val.seconds === 'number') {
    try {
      return new Date(val.seconds * 1000).toISOString();
    } catch {
      return fallback;
    }
  }
  return fallback;
}

function cleanStr(val: any, fallback: string, maxLen: number): string {
  if (typeof val !== 'string') return fallback;
  const trimmed = val.trim();
  if (!trimmed) return fallback;
  return trimmed.slice(0, maxLen);
}

function cleanStrArray(val: any, fallback: string[], maxItems = 12, maxLen = 500): string[] {
  if (!Array.isArray(val)) return [...fallback];
  const cleaned = val
    .map((item) => (typeof item === 'string' ? item.trim().slice(0, maxLen) : ''))
    .filter((item) => item.length > 0)
    .slice(0, maxItems);
  return cleaned.length > 0 ? cleaned : [...fallback];
}

export function sanitizeAdPromotionConfig(raw: any): AdPromotionConfig {
  if (!raw || typeof raw !== 'object') {
    return { ...DEFAULT_AD_PROMOTION_CONFIG };
  }

  const parsedMad = Number(raw.adCreationFeeMad);
  const adCreationFeeMad =
    Number.isFinite(parsedMad) && parsedMad > 0 && parsedMad <= 1000000
      ? Math.round(parsedMad * 100) / 100
      : DEFAULT_AD_PROMOTION_CONFIG.adCreationFeeMad;

  const parsedRate = Number(raw.exchangeRate);
  const exchangeRate =
    Number.isFinite(parsedRate) && parsedRate >= 0.1 && parsedRate <= 10000
      ? Math.round(parsedRate * 100) / 100
      : DEFAULT_AD_PROMOTION_CONFIG.exchangeRate;

  const parsedUsd = Number(raw.adCreationFeeUsd);
  const adCreationFeeUsd =
    Number.isFinite(parsedUsd) && parsedUsd > 0 && parsedUsd <= 1000000
      ? Math.round(parsedUsd * 100) / 100
      : Math.max(1, Math.round(adCreationFeeMad / exchangeRate));

  const parsedVersion = Number(raw.version);

  return {
    id: 'config',
    adCreationFeeMad,
    adCreationFeeUsd,
    exchangeRate,

    badgeText: cleanStr(raw.badgeText, DEFAULT_AD_PROMOTION_CONFIG.badgeText, 240),
    mainTitle: cleanStr(raw.mainTitle, DEFAULT_AD_PROMOTION_CONFIG.mainTitle, 240),
    subtitle: cleanStr(raw.subtitle, DEFAULT_AD_PROMOTION_CONFIG.subtitle, 1000),
    rateBadgeLabel: cleanStr(raw.rateBadgeLabel, DEFAULT_AD_PROMOTION_CONFIG.rateBadgeLabel, 200),
    rateAuthorityNote: cleanStr(raw.rateAuthorityNote, DEFAULT_AD_PROMOTION_CONFIG.rateAuthorityNote, 240),
    formSectionTitle: cleanStr(raw.formSectionTitle, DEFAULT_AD_PROMOTION_CONFIG.formSectionTitle, 240),
    formSectionSubtitle: cleanStr(raw.formSectionSubtitle, DEFAULT_AD_PROMOTION_CONFIG.formSectionSubtitle, 600),
    minDurationBadge: cleanStr(raw.minDurationBadge, DEFAULT_AD_PROMOTION_CONFIG.minDurationBadge, 120),

    campaignTitleLabel: cleanStr(raw.campaignTitleLabel, DEFAULT_AD_PROMOTION_CONFIG.campaignTitleLabel, 240),
    campaignTitleHint: cleanStr(raw.campaignTitleHint, DEFAULT_AD_PROMOTION_CONFIG.campaignTitleHint, 240),
    campaignTitlePlaceholder: cleanStr(raw.campaignTitlePlaceholder, DEFAULT_AD_PROMOTION_CONFIG.campaignTitlePlaceholder, 300),
    benefitsHeading: cleanStr(raw.benefitsHeading, DEFAULT_AD_PROMOTION_CONFIG.benefitsHeading, 240),
    benefitsList: cleanStrArray(raw.benefitsList, DEFAULT_AD_PROMOTION_CONFIG.benefitsList, 12, 500),
    rulesHeading: cleanStr(raw.rulesHeading, DEFAULT_AD_PROMOTION_CONFIG.rulesHeading, 240),
    rulesItems: cleanStrArray(raw.rulesItems, DEFAULT_AD_PROMOTION_CONFIG.rulesItems, 12, 500),
    historyHeading: cleanStr(raw.historyHeading, DEFAULT_AD_PROMOTION_CONFIG.historyHeading, 240),
    historyEmptyText: cleanStr(raw.historyEmptyText, DEFAULT_AD_PROMOTION_CONFIG.historyEmptyText, 400),
    costSummaryTitle: cleanStr(raw.costSummaryTitle, DEFAULT_AD_PROMOTION_CONFIG.costSummaryTitle, 200),
    officialRateBadge: cleanStr(raw.officialRateBadge, DEFAULT_AD_PROMOTION_CONFIG.officialRateBadge, 120),

    primaryCtaText: cleanStr(raw.primaryCtaText, DEFAULT_AD_PROMOTION_CONFIG.primaryCtaText, 180),
    previewButtonText: cleanStr(raw.previewButtonText, DEFAULT_AD_PROMOTION_CONFIG.previewButtonText, 180),
    headerPreviewButtonText: cleanStr(raw.headerPreviewButtonText, DEFAULT_AD_PROMOTION_CONFIG.headerPreviewButtonText, 180),
    saveDraftButtonText: cleanStr(raw.saveDraftButtonText, DEFAULT_AD_PROMOTION_CONFIG.saveDraftButtonText, 180),
    publicDonationsPreviewButtonText: cleanStr(
      raw.publicDonationsPreviewButtonText,
      DEFAULT_AD_PROMOTION_CONFIG.publicDonationsPreviewButtonText,
      180
    ),

    updatedAt: normalizeTimestampValue(raw.updatedAt, DEFAULT_AD_PROMOTION_CONFIG.updatedAt),
    updatedBy: cleanStr(raw.updatedBy, DEFAULT_AD_PROMOTION_CONFIG.updatedBy, 160),
    updatedByUid: cleanStr(raw.updatedByUid, 'system', 128),
    version: Number.isFinite(parsedVersion) && parsedVersion >= 1 ? Math.floor(parsedVersion) : 1,
  };
}

function saveCacheAndBroadcast(config: AdPromotionConfig): void {
  memoryConfigCache = config;
  if (typeof window !== 'undefined') {
    try {
      localStorage.setItem(AD_PROMOTION_CONFIG_STORAGE_KEY, JSON.stringify(config));
    } catch {}
    window.dispatchEvent(new CustomEvent(AD_PROMOTION_CONFIG_EVENT, { detail: config }));
  }
}

export function getAdPromotionConfigSync(): AdPromotionConfig {
  if (memoryConfigCache) {
    return memoryConfigCache;
  }
  if (typeof window !== 'undefined') {
    try {
      const raw = localStorage.getItem(AD_PROMOTION_CONFIG_STORAGE_KEY);
      if (raw) {
        const parsed = sanitizeAdPromotionConfig(JSON.parse(raw));
        memoryConfigCache = parsed;
        return parsed;
      }
    } catch {}
  }
  const paymentSettings = getPlatformPaymentSettings();
  return sanitizeAdPromotionConfig({
    ...DEFAULT_AD_PROMOTION_CONFIG,
    adCreationFeeMad: paymentSettings.adCreationFeeMad || DEFAULT_AD_PROMOTION_CONFIG.adCreationFeeMad,
    adCreationFeeUsd: paymentSettings.adCreationFeeUsd || DEFAULT_AD_PROMOTION_CONFIG.adCreationFeeUsd,
    exchangeRate: paymentSettings.exchangeRate || DEFAULT_AD_PROMOTION_CONFIG.exchangeRate,
  });
}

export function applyRealtimeAdPromotionConfig(incoming: unknown): void {
  if (!incoming || typeof incoming !== 'object') return;
  const clean = sanitizeAdPromotionConfig(incoming);
  const current = getAdPromotionConfigSync();
  const incTime = Date.parse(clean.updatedAt || '') || 0;
  const curTime = Date.parse(current.updatedAt || '') || 0;

  if (clean.version >= current.version || incTime >= curTime) {
    saveCacheAndBroadcast(clean);

    // Keep local payment settings cache aligned with authoritative price
    try {
      const ps = getPlatformPaymentSettings();
      if (
        Number(ps.adCreationFeeMad) !== Number(clean.adCreationFeeMad) ||
        Number(ps.adCreationFeeUsd) !== Number(clean.adCreationFeeUsd)
      ) {
        const mergedPs = {
          ...ps,
          adCreationFeeMad: clean.adCreationFeeMad,
          adCreationFeeUsd: clean.adCreationFeeUsd,
          exchangeRate: clean.exchangeRate,
        };
        localStorage.setItem('chayef_platform_payment_settings_v1', JSON.stringify(mergedPs));
        window.dispatchEvent(new CustomEvent('ad-creation-fee-updated', { detail: mergedPs }));
        window.dispatchEvent(new CustomEvent('platform-payment-settings-updated', { detail: mergedPs }));
      }
    } catch {}
  }
}

export async function fetchAdPromotionConfigFromServer(): Promise<AdPromotionConfig> {
  return dedupeInFlight('ad_promotion_config', async () => {
    let serverConfig: AdPromotionConfig | null = null;
    let firestoreConfig: AdPromotionConfig | null = null;

    await Promise.all([
      fetch(`/api/ad-promotion/config?_t=${Date.now()}`, {
        method: 'GET',
        headers: { Accept: 'application/json', 'Cache-Control': 'no-cache' },
        cache: 'no-store',
      })
        .then((res) => (res.ok ? res.json() : null))
        .then((data) => {
          if (data?.success && data?.config) {
            serverConfig = sanitizeAdPromotionConfig(data.config);
          }
        })
        .catch((err) => {
          console.warn('[adPromotionConfigStorage] API fetch warning:', err);
        }),
      getFreshDocSnap(doc(db, 'platform_ad_promotion', 'config'))
        .then((snap) => {
          if (snap.exists()) {
            firestoreConfig = sanitizeAdPromotionConfig(snap.data());
          }
        })
        .catch((fsErr) => {
          console.warn('[adPromotionConfigStorage] Firestore fetch notice:', fsErr);
        }),
    ]);

    let authoritative: AdPromotionConfig | null = null;
    if (serverConfig && firestoreConfig) {
      const serverTime = Date.parse((serverConfig as AdPromotionConfig).updatedAt || '') || 0;
      const fsTime = Date.parse((firestoreConfig as AdPromotionConfig).updatedAt || '') || 0;
      if (fsTime >= serverTime || (fsTime === serverTime && (firestoreConfig as AdPromotionConfig).version >= (serverConfig as AdPromotionConfig).version)) {
        authoritative = firestoreConfig;
      } else {
        authoritative = serverConfig;
      }
    } else {
      authoritative = firestoreConfig || serverConfig;
    }

    if (authoritative) {
      // Reconcile if PlatformAdCreationFeeAdmin updated payment settings more recently
      try {
        const ps = getPlatformPaymentSettings();
        const psTime = Date.parse(ps.lastUpdated || '') || 0;
        const cfgTime = Date.parse(authoritative.updatedAt || '') || 0;
        if (psTime > cfgTime + 2000 && Number(ps.adCreationFeeMad) > 0) {
          authoritative = sanitizeAdPromotionConfig({
            ...authoritative,
            adCreationFeeMad: ps.adCreationFeeMad,
            adCreationFeeUsd: ps.adCreationFeeUsd || authoritative.adCreationFeeUsd,
            exchangeRate: ps.exchangeRate || authoritative.exchangeRate,
          });
        }
      } catch {}

      saveCacheAndBroadcast(authoritative);
      return authoritative;
    }

    return getAdPromotionConfigSync();
  });
}

function isVerifiedFirebaseAdmin(): boolean {
  const user = auth.currentUser;
  if (!user || !user.emailVerified) return false;
  return true;
}

function buildFirestoreAdPromotionPayload(config: AdPromotionConfig, existingCreatedAt: any) {
  return {
    id: 'config',
    adCreationFeeMad: config.adCreationFeeMad,
    adCreationFeeUsd: config.adCreationFeeUsd,
    exchangeRate: config.exchangeRate,

    badgeText: config.badgeText,
    mainTitle: config.mainTitle,
    subtitle: config.subtitle,
    rateBadgeLabel: config.rateBadgeLabel,
    rateAuthorityNote: config.rateAuthorityNote,
    formSectionTitle: config.formSectionTitle,
    formSectionSubtitle: config.formSectionSubtitle,
    minDurationBadge: config.minDurationBadge,

    campaignTitleLabel: config.campaignTitleLabel,
    campaignTitleHint: config.campaignTitleHint,
    campaignTitlePlaceholder: config.campaignTitlePlaceholder,
    benefitsHeading: config.benefitsHeading,
    benefitsList: config.benefitsList,
    rulesHeading: config.rulesHeading,
    rulesItems: config.rulesItems,
    historyHeading: config.historyHeading,
    historyEmptyText: config.historyEmptyText,
    costSummaryTitle: config.costSummaryTitle,
    officialRateBadge: config.officialRateBadge,

    primaryCtaText: config.primaryCtaText,
    previewButtonText: config.previewButtonText,
    headerPreviewButtonText: config.headerPreviewButtonText,
    saveDraftButtonText: config.saveDraftButtonText,
    publicDonationsPreviewButtonText: config.publicDonationsPreviewButtonText,

    updatedBy: config.updatedBy,
    updatedByUid: config.updatedByUid || 'master_super_admin',
    version: config.version,
    createdAt: existingCreatedAt || serverTimestamp(),
    updatedAt: serverTimestamp(),
  };
}

export function isSuperAdminSession(session?: MasterAdminSession | null): boolean {
  if (!session) return false;
  return session.role === 'super_admin' || session.isMaster === true;
}

export async function saveAdPromotionConfigPermanent(
  configInput: Partial<AdPromotionConfig>,
  session?: MasterAdminSession | null,
  updatedByOverride?: string
): Promise<{
  ok: boolean;
  config: AdPromotionConfig;
  savedToFirestore: boolean;
  error?: string;
}> {
  if (!isSuperAdminSession(session) && auth.currentUser?.email !== BOOTSTRAP_ADMIN_EMAIL) {
    return {
      ok: false,
      config: getAdPromotionConfigSync(),
      savedToFirestore: false,
      error: 'غير مصرح: صلاحية تعديل إعدادات الإعلان والترويج محصورة حصرياً بالمدير العام للمنصة.',
    };
  }

  const feeMad = Number(configInput.adCreationFeeMad);
  if (!Number.isFinite(feeMad) || feeMad <= 0) {
    return {
      ok: false,
      config: getAdPromotionConfigSync(),
      savedToFirestore: false,
      error: 'يرجى إدخال سعر صحيح وأكبر من صفر للإعلان الشهري.',
    };
  }

  const current = getAdPromotionConfigSync();
  const actorName =
    updatedByOverride ||
    session?.fullName ||
    auth.currentUser?.displayName ||
    'المدير العام للمنصة';
  const actorUid =
    auth.currentUser?.uid ||
    (session?.id ? session.id.replace(/[^a-zA-Z0-9_-]/g, '_') : 'master_super_admin');

  const candidate = sanitizeAdPromotionConfig({
    ...current,
    ...configInput,
    id: 'config',
    adCreationFeeMad: Math.round(feeMad * 100) / 100,
    updatedAt: new Date().toISOString(),
    updatedBy: actorName,
    updatedByUid: actorUid,
    version: (current.version || 1) + 1,
  });

  const masterToken = getMasterAuthToken();
  if (!masterToken) {
    return {
      ok: false,
      config: current,
      savedToFirestore: false,
      error: 'انتهت جلسة المدير العام. يرجى إعادة تسجيل الدخول بالرمز السري الرئيسي للمنصة.',
    };
  }

  let serverSavedConfig: AdPromotionConfig | null = null;
  let serverAuditEntry: AdPromotionAuditLogEntry | null = null;

  try {
    const fbHeaders = await getFirebaseIdTokenHeader().catch(() => ({}));
    const res = await fetch('/api/ad-promotion/config', {
      method: 'PUT',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json',
        Authorization: `Bearer ${masterToken}`,
        ...fbHeaders,
      },
      body: JSON.stringify({
        config: candidate,
        updatedBy: actorName,
      }),
    });

    const data = await res.json();
    if (!res.ok || !data?.ok || !data?.config) {
      return {
        ok: false,
        config: current,
        savedToFirestore: false,
        error: data?.error || 'تعذر حفظ تعديلات الإعلان والترويج في الخادم.',
      };
    }

    serverSavedConfig = sanitizeAdPromotionConfig(data.config);
    serverAuditEntry = data.auditLog || null;
  } catch (err: any) {
    return {
      ok: false,
      config: current,
      savedToFirestore: false,
      error: err?.message || 'حدث خطأ في الاتصال بالخادم أثناء حفظ التعديلات.',
    };
  }

  // Persist to Cloud Firestore when an authenticated Firebase Admin user is active
  let savedToFirestore = false;
  if (isVerifiedFirebaseAdmin()) {
    const docRef = doc(db, 'platform_ad_promotion', 'config');
    try {
      const existingSnap = await getFreshDocSnap(docRef);
      const existingCreatedAt = existingSnap.exists() ? existingSnap.data()?.createdAt : null;
      const fsPayload = buildFirestoreAdPromotionPayload(serverSavedConfig, existingCreatedAt);
      await setDoc(docRef, fsPayload);
      savedToFirestore = true;

      if (serverAuditEntry && auth.currentUser?.uid) {
        const logId = serverAuditEntry.id.replace(/[^a-zA-Z0-9_-]/g, '_');
        await setDoc(doc(db, 'platform_ad_promotion_logs', logId), {
          id: logId,
          actorUid: auth.currentUser.uid,
          actorName: serverAuditEntry.actorName,
          actorRole: 'master_super_admin',
          action: serverAuditEntry.action,
          summary: serverAuditEntry.summary,
          changedFields: serverAuditEntry.changedFields.slice(0, 30),
          previousFeeMad: Number(serverAuditEntry.previousFeeMad ?? current.adCreationFeeMad),
          newFeeMad: Number(serverAuditEntry.newFeeMad ?? serverSavedConfig.adCreationFeeMad),
          createdAt: serverTimestamp(),
        }).catch((logErr) => {
          console.warn('[adPromotionConfigStorage] Audit log Firestore write notice:', logErr);
        });
      }
    } catch (fsErr) {
      const translated = handleFirestoreError(
        fsErr,
        FirestoreOperationType.WRITE,
        'platform_ad_promotion/config'
      );
      console.warn('[adPromotionConfigStorage] Firestore persistence warning:', translated.message);
      if (auth.currentUser?.email === BOOTSTRAP_ADMIN_EMAIL) {
        throw translated;
      }
    }
  }

  // Keep platform_payment_settings unified in localStorage, Firestore, and backend
  try {
    const updatedPs = await updateAdCreationFee(
      serverSavedConfig.adCreationFeeMad,
      serverSavedConfig.adCreationFeeUsd,
      actorName
    );
    savePlatformPaymentSettings({
      ...updatedPs,
      exchangeRate: serverSavedConfig.exchangeRate,
    });
  } catch (psErr) {
    console.warn('[adPromotionConfigStorage] Payment settings sync notice:', psErr);
  }

  // Read-after-write verification from backend
  const verified = await fetchAdPromotionConfigFromServer();
  saveCacheAndBroadcast(verified);

  return {
    ok: true,
    config: verified,
    savedToFirestore,
  };
}

export async function resetAdPromotionConfigPermanent(
  session?: MasterAdminSession | null
): Promise<{ ok: boolean; config: AdPromotionConfig; error?: string }> {
  const result = await saveAdPromotionConfigPermanent(
    {
      ...DEFAULT_AD_PROMOTION_CONFIG,
    },
    session,
    session?.fullName || 'المدير العام للمنصة'
  );
  return {
    ok: result.ok,
    config: result.config,
    error: result.error,
  };
}

export async function fetchAdPromotionAuditLogs(
  limitCount = 40
): Promise<AdPromotionAuditLogEntry[]> {
  const masterToken = getMasterAuthToken();
  const map = new Map<string, AdPromotionAuditLogEntry>();

  if (masterToken) {
    try {
      const res = await fetch(`/api/ad-promotion/audit-logs?limit=${limitCount}&_t=${Date.now()}`, {
        method: 'GET',
        headers: {
          Accept: 'application/json',
          Authorization: `Bearer ${masterToken}`,
        },
        cache: 'no-store',
      });
      if (res.ok) {
        const data = await res.json();
        if (Array.isArray(data?.logs)) {
          for (const entry of data.logs) {
            if (entry?.id) map.set(entry.id, entry);
          }
        }
      }
    } catch (err) {
      console.warn('[adPromotionConfigStorage] API audit logs fetch warning:', err);
    }
  }

  if (auth.currentUser?.email === BOOTSTRAP_ADMIN_EMAIL && auth.currentUser?.emailVerified) {
    try {
      const q = query(
        collection(db, 'platform_ad_promotion_logs'),
        orderBy('createdAt', 'desc'),
        limit(limitCount)
      );
      const snap = await getFreshQuerySnap(q);
      snap.forEach((d) => {
        const raw = d.data() as any;
        const id = raw.id || d.id;
        if (!map.has(id)) {
          map.set(id, {
            id,
            actorUid: raw.actorUid || '',
            actorName: raw.actorName || 'المدير العام للمنصة',
            actorRole: 'master_super_admin',
            action: raw.action === 'reset' ? 'reset' : 'update',
            summary: raw.summary || '',
            changedFields: Array.isArray(raw.changedFields) ? raw.changedFields : [],
            previousFeeMad: typeof raw.previousFeeMad === 'number' ? raw.previousFeeMad : undefined,
            newFeeMad: typeof raw.newFeeMad === 'number' ? raw.newFeeMad : undefined,
            createdAt: normalizeTimestampValue(raw.createdAt, new Date().toISOString()),
          });
        }
      });
    } catch (fsErr) {
      console.warn('[adPromotionConfigStorage] Firestore audit logs fetch notice:', fsErr);
    }
  }

  const list = Array.from(map.values()).sort(
    (a, b) => new Date(b.createdAt || 0).getTime() - new Date(a.createdAt || 0).getTime()
  );

  if (typeof window !== 'undefined' && list.length > 0) {
    try {
      localStorage.setItem(AD_PROMOTION_LOGS_STORAGE_KEY, JSON.stringify(list.slice(0, limitCount)));
    } catch {}
  }

  return list;
}

export function useAdPromotionConfig(): {
  config: AdPromotionConfig;
  isLoading: boolean;
  refetch: () => Promise<AdPromotionConfig>;
} {
  const [config, setConfig] = useState<AdPromotionConfig>(() => getAdPromotionConfigSync());
  const [isLoading, setIsLoading] = useState<boolean>(true);

  useEffect(() => {
    let mounted = true;
    fetchAdPromotionConfigFromServer()
      .then((fresh) => {
        if (mounted) {
          setConfig(fresh);
          setIsLoading(false);
        }
      })
      .catch(() => {
        if (mounted) setIsLoading(false);
      });

    const handleUpdate = (e: Event) => {
      if (!mounted) return;
      const custom = e as CustomEvent<AdPromotionConfig>;
      if (custom?.detail && typeof custom.detail === 'object' && 'mainTitle' in custom.detail) {
        setConfig(sanitizeAdPromotionConfig(custom.detail));
      } else {
        setConfig(getAdPromotionConfigSync());
      }
    };

    const handleFeeUpdate = (e: Event) => {
      if (!mounted) return;
      const custom = e as CustomEvent<any>;
      if (custom?.detail && Number(custom.detail.adCreationFeeMad) > 0) {
        setConfig((prev) =>
          sanitizeAdPromotionConfig({
            ...prev,
            adCreationFeeMad: custom.detail.adCreationFeeMad,
            adCreationFeeUsd: custom.detail.adCreationFeeUsd || prev.adCreationFeeUsd,
            exchangeRate: custom.detail.exchangeRate || prev.exchangeRate,
          })
        );
      }
    };

    window.addEventListener(AD_PROMOTION_CONFIG_EVENT, handleUpdate);
    window.addEventListener('ad-creation-fee-updated', handleFeeUpdate);
    window.addEventListener('storage', handleUpdate);

    return () => {
      mounted = false;
      window.removeEventListener(AD_PROMOTION_CONFIG_EVENT, handleUpdate);
      window.removeEventListener('ad-creation-fee-updated', handleFeeUpdate);
      window.removeEventListener('storage', handleUpdate);
    };
  }, []);

  return { config, isLoading, refetch: fetchAdPromotionConfigFromServer };
}
