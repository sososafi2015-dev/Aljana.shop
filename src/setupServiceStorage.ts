import type {
  PlatformSetupServiceConfig,
  PlatformSetupServiceItem,
  PlatformSetupServiceRequest,
  SetupServicePaymentStatus,
  SetupServiceExecutionStatus,
} from './types';
import { ensurePermanentImageUrl } from './api/imageApi';
import { collection } from 'firebase/firestore';
import { db, auth, getFirebaseIdTokenHeader, getFreshQuerySnap } from './firebase';
import { getEffectiveAuthTokenForTenant, getMasterAuthToken } from './authSessionClient';
import { dedupeInFlight, registerCacheResetter } from './utils/cacheSyncManager';
import {
  extractSettingsEpochMs,
  fetchFirestoreSetupServiceConfigDoc,
  normalizeTimestampToIso,
  syncSetupServiceRequestToFirestore,
  verifyFirebaseAdminSession,
  writeSetupServiceConfigToFirestoreAndVerify,
} from './utils/paymentFirestoreSync';

async function saveDocToFirestore(collectionName: string, docId: string, data: any): Promise<void> {
  if (!auth.currentUser?.emailVerified) return;
  if (collectionName === 'setup_service_requests') {
    await syncSetupServiceRequestToFirestore(data);
    return;
  }
  if (collectionName === 'platform_setup_service' && docId === 'config') {
    await writeSetupServiceConfigToFirestoreAndVerify(
      data as PlatformSetupServiceConfig,
      String(data?.updatedBy || auth.currentUser?.displayName || 'الإدارة العامة للمنصة')
    );
  }
}

async function listDocsFromFirestore<T = any>(collectionName: string): Promise<T[]> {
  const snap = await getFreshQuerySnap(collection(db, collectionName));
  const items: T[] = [];
  snap.forEach((d) => items.push(d.data() as T));
  return items;
}

const CONFIG_STORAGE_KEY = 'chayef_platform_setup_service_config_v1';
const REQUESTS_STORAGE_KEY = 'chayef_platform_setup_service_requests_v1';
export const DEFAULT_SETUP_SERVICE_BASELINE_ISO = '2026-12-10T00:00:00.000Z';
export const DEFAULT_SETUP_SERVICE_BASELINE_VERSION = 4;

export const DEFAULT_SETUP_SERVICE_ITEMS: PlatformSetupServiceItem[] = [
  {
    id: 'item_interface',
    title: 'إعداد الواجهة الإلكترونية',
    description: 'تصميم وتجهيز واجهة خاصة بجمعيتك تعكس هويتها وأهدافها.',
  },
  {
    id: 'item_info',
    title: 'إضافة معلومات الجمعية',
    description: 'إدخال الاسم الرسمي للجمعية، والشعار، والعنوان، ومعلومات التواصل، والحساب البنكي.',
  },
  {
    id: 'item_card',
    title: 'تجهيز بطاقة الانخراط',
    description: 'تنسيق وإعداد بطاقة انخراط احترافية خاصة بأعضاء الجمعية.',
  },
  {
    id: 'item_stamps',
    title: 'إعداد الأختام والتوقيعات',
    description: 'إضافة ختم الجمعية وختم رئيس الجمعية، وتجهيزهما للاستخدام ضمن الوثائق والنماذج المتاحة على المنصة.',
  },
  {
    id: 'item_sections',
    title: 'تنظيم أقسام المنصة',
    description: 'إعداد الأقسام المختلفة وترتيبها بما يتناسب مع احتياجات الجمعية ويسهّل إدارة شؤونها.',
  },
  {
    id: 'item_activities',
    title: 'إضافة الأنشطة والمشاريع',
    description: 'إدخال أنشطة الجمعية ومشاريعها التنموية والاجتماعية، إذا كانت متوفرة لدى الجمعية.',
  },
  {
    id: 'item_board',
    title: 'إضافة أعضاء مكتب الجمعية',
    description: 'تسجيل بيانات أعضاء المكتب المسير وتنظيم معلوماتهم وفقًا للبيانات المقدمة.',
  },
  {
    id: 'item_members',
    title: 'إضافة المنخرطين',
    description: 'إدخال بيانات المنخرطين الحاليين في الجمعية، إذا توفرت قوائمهم ومعلوماتهم.',
  },
];

export const DEFAULT_SETUP_SERVICE_CONFIG: PlatformSetupServiceConfig = {
  id: 'config',
  serviceFeeMad: 100,
  currency: 'MAD',
  title: 'سنقوم بإعداد منصة جمعيتك نيابة عنك',
  introText:
    'سنتولى إعداد وتجهيز واجهة منصة جمعيتك بعناية واحترافية، مع إدخال جميع معلوماتها وبياناتها الأساسية، لتكون جاهزة للاستخدام وتسهيل عملية إدارة أنشطتها وتنظيم شؤونها.',
  servicesHeading: 'تشمل خدمتنا:',
  serviceItems: DEFAULT_SETUP_SERVICE_ITEMS,
  goalText: '🤝 هدفنا هو أن نوفّر عليك الوقت والجهد، ونجعل منصة جمعيتك جاهزة للانطلاق.',
  updatedAt: DEFAULT_SETUP_SERVICE_BASELINE_ISO,
  updatedBy: 'النظام الرئيسي',
  version: DEFAULT_SETUP_SERVICE_BASELINE_VERSION,
};

let memoryConfigCache: PlatformSetupServiceConfig | null = null;
let memoryRequestsCache: PlatformSetupServiceRequest[] | null = null;
let attemptedLegacyCloudUpgrade = false;

registerCacheResetter(() => {
  memoryConfigCache = null;
  memoryRequestsCache = null;
});

export function isLegacyUntouchedDefaultSetupConfig(raw: any): boolean {
  if (!raw || typeof raw !== 'object') return false;
  const fee = Number(raw.serviceFeeMad);
  if (fee !== 150) return false;
  const updatedBy = typeof raw.updatedBy === 'string' ? raw.updatedBy.trim() : 'النظام الرئيسي';
  if (updatedBy && updatedBy !== 'النظام الرئيسي') return false;
  const ver = Number(raw.version || 1);
  if (ver > 3) return false;
  const updatedMs = extractSettingsEpochMs(raw);
  return updatedMs === 0 || updatedMs < Date.parse('2026-12-01T00:00:00.000Z');
}

function sanitizeClientSetupConfig(raw: any): PlatformSetupServiceConfig {
  if (!raw || typeof raw !== 'object') {
    return { ...DEFAULT_SETUP_SERVICE_CONFIG };
  }

  const isLegacyDefault = isLegacyUntouchedDefaultSetupConfig(raw);
  const parsedFee = isLegacyDefault ? DEFAULT_SETUP_SERVICE_CONFIG.serviceFeeMad : Number(raw.serviceFeeMad);
  const serviceFeeMad =
    Number.isFinite(parsedFee) && parsedFee > 0
      ? Math.round(parsedFee * 100) / 100
      : DEFAULT_SETUP_SERVICE_CONFIG.serviceFeeMad;

  const rawItems =
    Array.isArray(raw.serviceItems) && raw.serviceItems.length > 0
      ? raw.serviceItems
      : DEFAULT_SETUP_SERVICE_ITEMS;

  const serviceItems: PlatformSetupServiceItem[] = rawItems
    .map((item: any, idx: number) => ({
      id:
        typeof item?.id === 'string' && item.id.trim()
          ? item.id.trim()
          : `item_${idx + 1}`,
      title:
        typeof item?.title === 'string' && item.title.trim()
          ? item.title.trim()
          : DEFAULT_SETUP_SERVICE_ITEMS[idx]?.title || `خدمة ${idx + 1}`,
      description:
        typeof item?.description === 'string' && item.description.trim()
          ? item.description.trim()
          : DEFAULT_SETUP_SERVICE_ITEMS[idx]?.description || '',
    }))
    .filter((item: PlatformSetupServiceItem) => item.title.length > 0);

  const normalizedUpdatedAt = isLegacyDefault
    ? DEFAULT_SETUP_SERVICE_BASELINE_ISO
    : normalizeTimestampToIso(raw.updatedAt || raw._updatedAt, DEFAULT_SETUP_SERVICE_CONFIG.updatedAt);

  return {
    id: 'config',
    serviceFeeMad,
    currency: typeof raw.currency === 'string' && raw.currency.trim() ? raw.currency.trim() : 'MAD',
    title: typeof raw.title === 'string' && raw.title.trim() ? raw.title.trim() : DEFAULT_SETUP_SERVICE_CONFIG.title,
    introText:
      typeof raw.introText === 'string' && raw.introText.trim()
        ? raw.introText.trim()
        : DEFAULT_SETUP_SERVICE_CONFIG.introText,
    servicesHeading:
      typeof raw.servicesHeading === 'string' && raw.servicesHeading.trim()
        ? raw.servicesHeading.trim()
        : DEFAULT_SETUP_SERVICE_CONFIG.servicesHeading,
    serviceItems: serviceItems.length > 0 ? serviceItems : DEFAULT_SETUP_SERVICE_ITEMS,
    goalText:
      typeof raw.goalText === 'string' && raw.goalText.trim()
        ? raw.goalText.trim()
        : DEFAULT_SETUP_SERVICE_CONFIG.goalText,
    updatedAt: normalizedUpdatedAt,
    updatedBy:
      typeof raw.updatedBy === 'string' && raw.updatedBy
        ? raw.updatedBy
        : DEFAULT_SETUP_SERVICE_CONFIG.updatedBy,
    ...(typeof raw.updatedByUid === 'string' && raw.updatedByUid
      ? { updatedByUid: raw.updatedByUid }
      : {}),
    version: isLegacyDefault
      ? DEFAULT_SETUP_SERVICE_BASELINE_VERSION
      : typeof raw.version === 'number' && raw.version > 0
      ? raw.version
      : DEFAULT_SETUP_SERVICE_BASELINE_VERSION,
  };
}

function broadcastConfigUpdated(config: PlatformSetupServiceConfig) {
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent('setup-service-config-updated', { detail: config }));
  }
}

function saveConfigCacheAndBroadcast(config: PlatformSetupServiceConfig) {
  memoryConfigCache = config;
  try {
    localStorage.setItem(CONFIG_STORAGE_KEY, JSON.stringify(config));
  } catch {}
  broadcastConfigUpdated(config);
}

function broadcastRequestsUpdated(requests: PlatformSetupServiceRequest[]) {
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent('setup-service-requests-updated', { detail: requests }));
  }
}

export function applyRealtimeSetupServiceConfig(rawData: Record<string, any>): void {
  if (!rawData || typeof rawData !== 'object') return;
  const incoming = sanitizeClientSetupConfig(rawData);
  const current = getSetupServiceConfigSync();

  const incomingTime = Date.parse(incoming.updatedAt || '') || 0;
  const currentTime = Date.parse(current.updatedAt || '') || 0;

  if (
    incomingTime >= currentTime ||
    incoming.version > current.version ||
    !memoryConfigCache
  ) {
    saveConfigCacheAndBroadcast(incoming);
  }
}

export function getSetupServiceConfigSync(): PlatformSetupServiceConfig {
  if (memoryConfigCache) {
    return memoryConfigCache;
  }
  try {
    const raw = localStorage.getItem(CONFIG_STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      const clean = sanitizeClientSetupConfig(parsed);
      memoryConfigCache = clean;
      if (isLegacyUntouchedDefaultSetupConfig(parsed)) {
        try {
          localStorage.setItem(CONFIG_STORAGE_KEY, JSON.stringify(clean));
        } catch {}
      }
      return memoryConfigCache;
    }
  } catch (e) {
    console.warn('Failed to read setup service config from localStorage:', e);
  }
  return { ...DEFAULT_SETUP_SERVICE_CONFIG };
}

export async function fetchSetupServiceConfigFromServer(): Promise<PlatformSetupServiceConfig> {
  return dedupeInFlight('setup_service_config', async () => {
    let serverConfig: PlatformSetupServiceConfig | null = null;
    let firestoreConfig: PlatformSetupServiceConfig | null = null;
    let rawFirestoreDoc: Record<string, any> | null = null;

    await Promise.all([
      fetch(`/api/setup-service/config?_t=${Date.now()}`, {
        method: 'GET',
        headers: { Accept: 'application/json', 'Cache-Control': 'no-cache' },
        cache: 'no-store',
      })
        .then((res) => (res.ok ? res.json() : null))
        .then((data) => {
          if (data && data.config) {
            serverConfig = sanitizeClientSetupConfig(data.config);
          }
        })
        .catch((err) => {
          console.warn('Failed to fetch setup service config from API, trying Firestore:', err);
        }),
      fetchFirestoreSetupServiceConfigDoc(true)
        .then((docData) => {
          rawFirestoreDoc = docData;
          if (rawFirestoreDoc && typeof rawFirestoreDoc.serviceFeeMad === 'number' && rawFirestoreDoc.serviceFeeMad > 0) {
            firestoreConfig = sanitizeClientSetupConfig(rawFirestoreDoc);
          }
        })
        .catch((err) => {
          console.warn('Failed to fetch setup service config from Firestore:', err);
        }),
    ]);

    let authoritative: PlatformSetupServiceConfig | null = null;
    if (serverConfig && firestoreConfig) {
      const serverTime = Date.parse((serverConfig as PlatformSetupServiceConfig).updatedAt || '') || 0;
      const fsTime = Date.parse((firestoreConfig as PlatformSetupServiceConfig).updatedAt || '') || 0;
      if (
        fsTime >= serverTime ||
        (fsTime === serverTime && (firestoreConfig as PlatformSetupServiceConfig).version >= (serverConfig as PlatformSetupServiceConfig).version)
      ) {
        authoritative = firestoreConfig;
      } else {
        authoritative = serverConfig;
      }
    } else {
      authoritative = firestoreConfig || serverConfig;
    }

    // If a verified Firebase Admin is signed in and Firestore still holds the legacy 150 MAD doc,
    // upgrade Firestore in the background so future loads/deploys read 100 MAD directly from Firestore.
    if (
      !attemptedLegacyCloudUpgrade &&
      rawFirestoreDoc &&
      isLegacyUntouchedDefaultSetupConfig(rawFirestoreDoc)
    ) {
      attemptedLegacyCloudUpgrade = true;
      verifyFirebaseAdminSession()
        .then(async (adminCheck) => {
          if (!adminCheck.authorized) return;
          const target = authoritative || DEFAULT_SETUP_SERVICE_CONFIG;
          await writeSetupServiceConfigToFirestoreAndVerify(target, target.updatedBy || 'النظام الرئيسي');
        })
        .catch(() => {});
    }

    if (authoritative) {
      saveConfigCacheAndBroadcast(authoritative);
      return authoritative;
    }

    return getSetupServiceConfigSync();
  });
}

export async function saveSetupServiceConfigPermanent(
  configInput: Partial<PlatformSetupServiceConfig>,
  updatedBy = 'الإدارة العامة للمنصة'
): Promise<{
  ok: boolean;
  config: PlatformSetupServiceConfig;
  savedToFirestore?: boolean;
  requiresFirebaseAuth?: boolean;
  error?: string;
}> {
  const feeNum = Number(configInput.serviceFeeMad);
  if (!Number.isFinite(feeNum) || feeNum <= 0) {
    return {
      ok: false,
      config: getSetupServiceConfigSync(),
      savedToFirestore: false,
      error: 'يرجى إدخال مبلغ صحيح وأكبر من صفر لرسوم الخدمة (لا يُسمح بالقيم غير الصالحة أو الصفرية أو السالبة).',
    };
  }

  const current = getSetupServiceConfigSync();
  const payload: PlatformSetupServiceConfig = sanitizeClientSetupConfig({
    ...current,
    ...configInput,
    id: 'config',
    serviceFeeMad: Math.round(feeNum * 100) / 100,
    updatedAt: new Date().toISOString(),
    updatedBy,
    version: Math.max(
      DEFAULT_SETUP_SERVICE_BASELINE_VERSION + 1,
      (current.version || DEFAULT_SETUP_SERVICE_BASELINE_VERSION) + 1
    ),
  });

  try {
    const masterToken = getMasterAuthToken();
    const fbHeaders = await getFirebaseIdTokenHeader().catch(() => ({}));
    const res = await fetch('/api/setup-service/config', {
      method: 'PUT',
      headers: {
        'Content-Type': 'application/json',
        ...(masterToken ? { Authorization: `Bearer ${masterToken}` } : {}),
        ...fbHeaders,
      },
      body: JSON.stringify({ config: payload, updatedBy }),
    });

    const data = await res.json();
    if (!res.ok || !data?.ok) {
      return {
        ok: false,
        config: current,
        savedToFirestore: false,
        error: data?.error || 'تعذر حفظ التعديلات في قاعدة البيانات.',
      };
    }

    const serverSavedConfig = sanitizeClientSetupConfig(data.config || payload);

    // Persist permanently to Cloud Firestore and verify read-back when Firebase Admin session is active
    let savedToFirestore = false;
    let requiresFirebaseAuth = false;
    try {
      const fsResult = await writeSetupServiceConfigToFirestoreAndVerify(
        serverSavedConfig,
        updatedBy
      );
      savedToFirestore = fsResult.ok;
      requiresFirebaseAuth = Boolean(fsResult.requiresFirebaseAuth);
      if (!fsResult.ok && !fsResult.requiresFirebaseAuth) {
        console.warn('Client Firestore sync warning for setup service config:', fsResult.error);
      }
    } catch (cloudErr) {
      console.warn('Client Firestore sync warning for setup service config:', cloudErr);
    }

    // Read-after-write verification from server + Firestore
    const verified = await fetchSetupServiceConfigFromServer();
    if (Number(verified.serviceFeeMad) !== Number(payload.serviceFeeMad)) {
      return {
        ok: false,
        config: verified,
        savedToFirestore,
        requiresFirebaseAuth,
        error: 'فشل التحقق من مطابقة البيانات المحفوظة في قاعدة البيانات.',
      };
    }

    saveConfigCacheAndBroadcast(verified);

    return { ok: true, config: verified, savedToFirestore, requiresFirebaseAuth };
  } catch (err: any) {
    console.error('Error saving setup service config:', err);
    return {
      ok: false,
      config: current,
      savedToFirestore: false,
      error: err?.message || 'حدث خطأ أثناء الاتصال بقاعدة البيانات لحفظ التعديلات.',
    };
  }
}

export function getSetupServiceRequestsSync(tenantId?: string): PlatformSetupServiceRequest[] {
  let list: PlatformSetupServiceRequest[] = [];
  if (memoryRequestsCache) {
    list = memoryRequestsCache;
  } else {
    try {
      const raw = localStorage.getItem(REQUESTS_STORAGE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed)) {
          list = parsed;
          memoryRequestsCache = list;
        }
      }
    } catch {}
  }

  const sorted = [...list].sort(
    (a, b) => new Date(b.submittedAt || b.createdAt).getTime() - new Date(a.submittedAt || a.createdAt).getTime()
  );
  return tenantId ? sorted.filter((r) => r.tenantId === tenantId) : sorted;
}

export async function fetchSetupServiceRequestsFromServer(
  tenantId?: string
): Promise<PlatformSetupServiceRequest[]> {
  const token = tenantId ? getEffectiveAuthTokenForTenant(tenantId) : getMasterAuthToken();
  if (!token) {
    return getSetupServiceRequestsSync(tenantId);
  }
  return dedupeInFlight(`setup_service_requests:${tenantId || 'all'}`, async () => {
    try {
      const params = new URLSearchParams();
      if (tenantId) params.set('tenantId', tenantId);
      params.set('_t', String(Date.now()));
      const res = await fetch(`/api/setup-service/requests?${params.toString()}`, {
        method: 'GET',
        headers: {
          Accept: 'application/json',
          'Cache-Control': 'no-cache',
          Authorization: `Bearer ${token}`,
          ...(tenantId ? { 'x-tenant-id': tenantId } : {}),
        },
        cache: 'no-store',
      });
      if (res.ok) {
        const data = await res.json();
        if (data && Array.isArray(data.requests)) {
          if (!tenantId) {
            memoryRequestsCache = data.requests;
            try {
              localStorage.setItem(REQUESTS_STORAGE_KEY, JSON.stringify(data.requests));
            } catch {}
          }
          return data.requests;
        }
      }
    } catch (err) {
      console.warn('Failed to fetch setup service requests from server:', err);
    }

    try {
      const cloudDocs = await listDocsFromFirestore<PlatformSetupServiceRequest>('setup_service_requests');
      if (Array.isArray(cloudDocs) && cloudDocs.length > 0) {
        const sorted = cloudDocs.sort(
          (a, b) => new Date(b.submittedAt || b.createdAt).getTime() - new Date(a.submittedAt || a.createdAt).getTime()
        );
        memoryRequestsCache = sorted;
        try {
          localStorage.setItem(REQUESTS_STORAGE_KEY, JSON.stringify(sorted));
        } catch {}
        return tenantId ? sorted.filter((r) => r.tenantId === tenantId) : sorted;
      }
    } catch {}

    return getSetupServiceRequestsSync(tenantId);
  });
}

export async function submitSetupServicePaymentRequest(input: {
  tenantId: string;
  tenantName: string;
  tenantSlug?: string;
  tenantCity?: string;
  tenantCountry?: string;
  ownerId?: string;
  ownerName: string;
  ownerPhone: string;
  amount: number;
  currency?: string;
  paymentMethod: string;
  paymentMethodLabel: string;
  proofDocumentUrl?: string;
  proofFileName?: string;
  transactionReference?: string;
  notes?: string;
}): Promise<{ ok: boolean; request?: PlatformSetupServiceRequest; error?: string }> {
  try {
    let permanentProofUrl = input.proofDocumentUrl || '';
    if (permanentProofUrl && (permanentProofUrl.startsWith('data:') || permanentProofUrl.startsWith('blob:'))) {
      permanentProofUrl = await ensurePermanentImageUrl(permanentProofUrl, {
        tenantId: input.tenantId,
        category: 'setup_receipts',
        fileName: input.proofFileName || `setup_receipt_${Date.now()}.webp`,
      });
    }

    const token = getEffectiveAuthTokenForTenant(input.tenantId) || getMasterAuthToken();
    const fbHeaders = await getFirebaseIdTokenHeader().catch(() => ({}));
    const res = await fetch('/api/setup-service/requests', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-tenant-id': input.tenantId,
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
        ...fbHeaders,
      },
      body: JSON.stringify({
        request: {
          ...input,
          proofDocumentUrl: permanentProofUrl,
        },
      }),
    });

    const data = await res.json();
    if (!res.ok || !data?.ok || !data?.request) {
      return {
        ok: false,
        error: data?.error || 'تعذر تسجيل طلب الخدمة في قاعدة البيانات.',
      };
    }

    const savedReq: PlatformSetupServiceRequest = data.request;

    // Also persist to Cloud Firestore from client
    try {
      await saveDocToFirestore('setup_service_requests', savedReq.id, savedReq);
    } catch (cloudErr) {
      console.warn('Client Firestore sync warning for setup service request:', cloudErr);
    }

    const currentList = getSetupServiceRequestsSync();
    const updatedList = [savedReq, ...currentList.filter((r) => r.id !== savedReq.id)];
    memoryRequestsCache = updatedList;
    try {
      localStorage.setItem(REQUESTS_STORAGE_KEY, JSON.stringify(updatedList));
    } catch {}
    broadcastRequestsUpdated(updatedList);

    return { ok: true, request: savedReq };
  } catch (err: any) {
    console.error('Error submitting setup service request:', err);
    return {
      ok: false,
      error: err?.message || 'حدث خطأ أثناء إرسال طلب تسديد مبلغ الخدمة.',
    };
  }
}

export async function updateSetupServiceRequestStatus(input: {
  requestId: string;
  paymentStatus: SetupServicePaymentStatus;
  serviceStatus: SetupServiceExecutionStatus;
  rejectionReason?: string;
  adminNotes?: string;
  reviewedBy?: string;
}): Promise<{ ok: boolean; request?: PlatformSetupServiceRequest; error?: string }> {
  try {
    const masterToken = getMasterAuthToken();
    const fbHeaders = await getFirebaseIdTokenHeader().catch(() => ({}));
    const res = await fetch('/api/setup-service/requests/status', {
      method: 'PUT',
      headers: {
        'Content-Type': 'application/json',
        ...(masterToken ? { Authorization: `Bearer ${masterToken}` } : {}),
        ...fbHeaders,
      },
      body: JSON.stringify(input),
    });

    const data = await res.json();
    if (!res.ok || !data?.ok || !data?.request) {
      return {
        ok: false,
        error: data?.error || 'تعذر تحديث حالة الطلب.',
      };
    }

    const updatedReq: PlatformSetupServiceRequest = data.request;
    try {
      await saveDocToFirestore('setup_service_requests', updatedReq.id, updatedReq);
    } catch {}

    const currentList = getSetupServiceRequestsSync();
    const nextList = currentList.map((r) => (r.id === updatedReq.id ? updatedReq : r));
    memoryRequestsCache = nextList;
    try {
      localStorage.setItem(REQUESTS_STORAGE_KEY, JSON.stringify(nextList));
    } catch {}
    broadcastRequestsUpdated(nextList);

    return { ok: true, request: updatedReq };
  } catch (err: any) {
    console.error('Error updating setup service request status:', err);
    return {
      ok: false,
      error: err?.message || 'حدث خطأ أثناء تحديث حالة الطلب.',
    };
  }
}

export function upsertConfirmedSetupServiceRequestLocal(savedReq: PlatformSetupServiceRequest): void {
  if (!savedReq?.id) return;
  const currentList = getSetupServiceRequestsSync();
  const updatedList = [savedReq, ...currentList.filter((r) => r.id !== savedReq.id)];
  memoryRequestsCache = updatedList;
  try {
    localStorage.setItem(REQUESTS_STORAGE_KEY, JSON.stringify(updatedList));
  } catch {}
  broadcastRequestsUpdated(updatedList);
  saveDocToFirestore('setup_service_requests', savedReq.id, savedReq).catch(() => {});
}

