import {
  doc,
  getDoc,
  setDoc,
  deleteDoc,
  onSnapshot,
  serverTimestamp,
  type Unsubscribe,
} from 'firebase/firestore';
import type {
  AssistantApiKeyConnectionStatus,
  AssistantApiKeyStatus,
  AssistantCategoryKey,
  AssistantChatMessage,
  AssistantConfig,
  AssistantContextInfo,
  AssistantKbEntry,
  AssistantTutorialVideo,
} from '../types';
import {
  DEFAULT_ASSISTANT_CONFIG,
  type AssistantCategoryMeta,
} from '../data/officialAssistantKnowledgeBase';
import { buildBearerAuthHeaders } from '../authSessionClient';
import {
  auth,
  db,
  FirestoreOperationType,
  getFirebaseIdTokenHeader,
  handleFirestoreError,
} from '../firebase';

export const ASSISTANT_KB_UPDATED_EVENT = 'syomax-assistant-kb-updated';
export const ASSISTANT_CONFIG_CACHE_KEY = 'syomax_assistant_config_cache_v1';

export interface PublicAssistantInfo {
  config: AssistantConfig;
  categories: AssistantCategoryMeta[];
  publishedCount: number;
  kbVersion: number;
}

export interface AdminAssistantKbPayload {
  config: AssistantConfig;
  entries: AssistantKbEntry[];
  categories: AssistantCategoryMeta[];
  stats: {
    total: number;
    published: number;
    draft: number;
  };
}

export interface AssistantChatResponse {
  reply: string;
  sources: Array<{ id: string; title: string; category: AssistantCategoryKey; appPath?: string }>;
  isFallback: boolean;
  isSecurityNotice: boolean;
  tutorialVideo?: AssistantTutorialVideo;
  kbVersion: number;
  mode: 'live' | 'sandbox_draft' | 'sandbox_live';
  entriesUsedCount: number;
}

export function normalizeAssistantConfig(raw: any): AssistantConfig {
  if (!raw || typeof raw !== 'object') {
    return { ...DEFAULT_ASSISTANT_CONFIG };
  }
  const rawName =
    typeof raw.assistantName === 'string' && raw.assistantName.trim()
      ? raw.assistantName.trim()
      : DEFAULT_ASSISTANT_CONFIG.assistantName;
  const assistantName =
    rawName === 'مساعد SYOMAX الذكي' ? DEFAULT_ASSISTANT_CONFIG.assistantName : rawName;

  const rawWelcome =
    typeof raw.welcomeMessageAr === 'string' && raw.welcomeMessageAr.trim()
      ? raw.welcomeMessageAr.trim().replace(/مساعد SYOMAX الذكي/g, 'مساعدك الذكي')
      : DEFAULT_ASSISTANT_CONFIG.welcomeMessageAr;

  const rawOffTopic =
    typeof raw.offTopicMessageAr === 'string' && raw.offTopicMessageAr.trim()
      ? raw.offTopicMessageAr.trim().replace(/مساعد SYOMAX الذكي/g, 'مساعدك الذكي')
      : DEFAULT_ASSISTANT_CONFIG.offTopicMessageAr;

  return {
    id: 'main',
    assistantName: assistantName.slice(0, 120),
    enabled: typeof raw.enabled === 'boolean' ? raw.enabled : true,
    welcomeMessageAr: rawWelcome.slice(0, 1000),
    fallbackMessageAr:
      typeof raw.fallbackMessageAr === 'string' && raw.fallbackMessageAr.trim()
        ? raw.fallbackMessageAr.trim().slice(0, 1000)
        : DEFAULT_ASSISTANT_CONFIG.fallbackMessageAr,
    offTopicMessageAr: rawOffTopic.slice(0, 1000),
    supportNoteAr:
      typeof raw.supportNoteAr === 'string'
        ? raw.supportNoteAr.trim().slice(0, 1000)
        : DEFAULT_ASSISTANT_CONFIG.supportNoteAr,
    kbVersion: Math.max(1, Number(raw.kbVersion) || 1),
    lastPublishedAt:
      typeof raw.lastPublishedAt === 'string'
        ? raw.lastPublishedAt
        : DEFAULT_ASSISTANT_CONFIG.lastPublishedAt,
    updatedAt:
      typeof raw.updatedAt === 'string'
        ? raw.updatedAt
        : new Date().toISOString(),
    updatedBy:
      typeof raw.updatedBy === 'string'
        ? raw.updatedBy
        : DEFAULT_ASSISTANT_CONFIG.updatedBy,
  };
}

export function getCachedAssistantConfig(): AssistantConfig | null {
  if (typeof window === 'undefined') return null;
  try {
    const raw = window.localStorage.getItem(ASSISTANT_CONFIG_CACHE_KEY);
    if (!raw) return null;
    return normalizeAssistantConfig(JSON.parse(raw));
  } catch {
    return null;
  }
}

export function saveCachedAssistantConfig(config: AssistantConfig): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(ASSISTANT_CONFIG_CACHE_KEY, JSON.stringify(config));
  } catch {}
}

export function notifyAssistantKbUpdated(kbVersion?: number, config?: AssistantConfig): void {
  if (config) {
    saveCachedAssistantConfig(config);
  }
  if (typeof window !== 'undefined') {
    window.dispatchEvent(
      new CustomEvent(ASSISTANT_KB_UPDATED_EVENT, {
        detail: { kbVersion, config, at: Date.now() },
      })
    );
  }
}

/**
 * Real-time subscription to `assistant_config/main` in Firebase Firestore
 * plus cross-tab/local event sync so toggling visibility hides or shows the
 * assistant across all open interfaces immediately.
 */
export function subscribeAssistantConfigRealtime(
  onConfig: (config: AssistantConfig, source: 'firestore' | 'local') => void
): () => void {
  const unsubscribers: Array<() => void> = [];

  try {
    const ref = doc(db, 'assistant_config', 'main');
    const unsubFirestore: Unsubscribe = onSnapshot(
      ref,
      (snap) => {
        if (!snap.exists()) return;
        const normalized = normalizeAssistantConfig(snap.data());
        saveCachedAssistantConfig(normalized);
        onConfig(normalized, 'firestore');
      },
      (error) => {
        const code = (error as any)?.code || '';
        if (code !== 'permission-denied') {
          try {
            handleFirestoreError(error, FirestoreOperationType.GET, 'assistant_config/main');
          } catch {}
        }
      }
    );
    unsubscribers.push(unsubFirestore);
  } catch (err) {
    console.warn('[Assistant Realtime] Firestore listener init notice:', err);
  }

  if (typeof window !== 'undefined') {
    const handleCustomEvent = (ev: Event) => {
      const detail = (ev as CustomEvent)?.detail;
      if (detail?.config) {
        onConfig(normalizeAssistantConfig(detail.config), 'local');
      }
    };
    const handleStorage = (ev: StorageEvent) => {
      if (ev.key === ASSISTANT_CONFIG_CACHE_KEY && ev.newValue) {
        try {
          onConfig(normalizeAssistantConfig(JSON.parse(ev.newValue)), 'local');
        } catch {}
      }
    };
    window.addEventListener(ASSISTANT_KB_UPDATED_EVENT, handleCustomEvent);
    window.addEventListener('storage', handleStorage);
    unsubscribers.push(() => {
      window.removeEventListener(ASSISTANT_KB_UPDATED_EVENT, handleCustomEvent);
      window.removeEventListener('storage', handleStorage);
    });
  }

  return () => {
    unsubscribers.forEach((fn) => {
      try {
        fn();
      } catch {}
    });
  };
}

export async function apiFetchPublicAssistantInfo(): Promise<PublicAssistantInfo> {
  const res = await fetch('/api/assistant/public-kb', {
    method: 'GET',
    headers: { Accept: 'application/json' },
  });
  if (!res.ok) {
    throw new Error('تعذر تحميل إعدادات المساعد الذكي.');
  }
  const data = await res.json();
  const normalizedConfig = normalizeAssistantConfig(data.config || DEFAULT_ASSISTANT_CONFIG);
  return {
    config: normalizedConfig,
    categories: Array.isArray(data.categories) ? data.categories : [],
    publishedCount: Number(data.publishedCount) || 0,
    kbVersion: Number(data.kbVersion) || normalizedConfig.kbVersion,
  };
}

export async function apiSendAssistantChat(params: {
  message: string;
  history: AssistantChatMessage[];
  context: AssistantContextInfo;
  mode?: 'live' | 'sandbox_draft' | 'sandbox_live';
}): Promise<AssistantChatResponse> {
  const isSandbox = params.mode === 'sandbox_draft' || params.mode === 'sandbox_live';
  const firebaseHeaders = await getFirebaseIdTokenHeader();
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    ...buildBearerAuthHeaders({
      masterOnly: isSandbox,
      tenantId: params.context.tenantId,
      includeTenantHeader: Boolean(params.context.tenantId),
    }),
    ...firebaseHeaders,
  };

  const res = await fetch('/api/assistant/chat', {
    method: 'POST',
    headers,
    body: JSON.stringify({
      message: params.message,
      history: params.history.slice(-8).map((m) => ({
        role: m.role,
        content: m.content,
      })),
      context: params.context,
      mode: params.mode || 'live',
    }),
  });

  const data = await res.json().catch(() => ({}));
  if (!res.ok || !data?.ok) {
    throw new Error(data?.error || 'تعذر الحصول على رد من المساعد الذكي حالياً.');
  }

  const rawVideo = data.tutorialVideo;
  const tutorialVideo: AssistantTutorialVideo | undefined =
    rawVideo &&
    typeof rawVideo === 'object' &&
    typeof rawVideo.url === 'string' &&
    rawVideo.url.startsWith('https://')
      ? {
          url: String(rawVideo.url).slice(0, 300),
          videoId: String(rawVideo.videoId || '').slice(0, 64),
          thumbnailUrl: String(rawVideo.thumbnailUrl || '').slice(0, 300),
          promptText: String(rawVideo.promptText || '').slice(0, 300),
          topic: rawVideo.topic,
        }
      : undefined;

  return {
    reply: String(data.reply || ''),
    sources: Array.isArray(data.sources) ? data.sources : [],
    isFallback: Boolean(data.isFallback),
    isSecurityNotice: Boolean(data.isSecurityNotice),
    tutorialVideo,
    kbVersion: Number(data.kbVersion) || 1,
    mode: data.mode || 'live',
    entriesUsedCount: Number(data.entriesUsedCount) || 0,
  };
}

// ============================================================================
// General Admin KB CRUD & Instant Publish APIs
// ============================================================================
async function buildMasterHeaders(): Promise<Record<string, string>> {
  const fb = await getFirebaseIdTokenHeader();
  return {
    'Content-Type': 'application/json',
    ...buildBearerAuthHeaders({ masterOnly: true }),
    ...fb,
  };
}

export async function apiAdminFetchAssistantKb(): Promise<AdminAssistantKbPayload> {
  const res = await fetch('/api/assistant/admin/kb', {
    method: 'GET',
    headers: await buildMasterHeaders(),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || !data?.ok) {
    throw new Error(data?.error || 'تعذر تحميل قاعدة معرفة المساعد الذكي.');
  }
  return {
    config: data.config,
    entries: Array.isArray(data.entries) ? data.entries : [],
    categories: Array.isArray(data.categories) ? data.categories : [],
    stats: data.stats || { total: 0, published: 0, draft: 0 },
  };
}

export async function apiAdminCreateKbEntry(
  payload: Omit<AssistantKbEntry, 'id' | 'createdAt' | 'updatedAt' | 'updatedBy'>
): Promise<{ entry: AssistantKbEntry; config: AssistantConfig }> {
  const res = await fetch('/api/assistant/admin/entry', {
    method: 'POST',
    headers: await buildMasterHeaders(),
    body: JSON.stringify(payload),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || !data?.ok) {
    throw new Error(data?.error || 'تعذر إضافة المقال إلى قاعدة المعرفة.');
  }
  await syncEntryToFirestoreIfSuperAdmin(data.entry).catch(() => {});
  await syncConfigToFirestoreIfSuperAdmin(data.config).catch(() => {});
  notifyAssistantKbUpdated(data.config?.kbVersion);
  return { entry: data.entry, config: data.config };
}

export async function apiAdminUpdateKbEntry(
  id: string,
  payload: Partial<Omit<AssistantKbEntry, 'id' | 'createdAt'>>
): Promise<{ entry: AssistantKbEntry; config: AssistantConfig }> {
  const res = await fetch(`/api/assistant/admin/entry/${encodeURIComponent(id)}`, {
    method: 'PUT',
    headers: await buildMasterHeaders(),
    body: JSON.stringify(payload),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || !data?.ok) {
    throw new Error(data?.error || 'تعذر تحديث المقال في قاعدة المعرفة.');
  }
  await syncEntryToFirestoreIfSuperAdmin(data.entry).catch(() => {});
  await syncConfigToFirestoreIfSuperAdmin(data.config).catch(() => {});
  notifyAssistantKbUpdated(data.config?.kbVersion);
  return { entry: data.entry, config: data.config };
}

export async function apiAdminDeleteKbEntry(
  id: string
): Promise<{ deletedId: string; config: AssistantConfig }> {
  const res = await fetch(`/api/assistant/admin/entry/${encodeURIComponent(id)}`, {
    method: 'DELETE',
    headers: await buildMasterHeaders(),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || !data?.ok) {
    throw new Error(data?.error || 'تعذر حذف المقال من قاعدة المعرفة.');
  }
  await deleteEntryFromFirestoreIfSuperAdmin(id).catch(() => {});
  await syncConfigToFirestoreIfSuperAdmin(data.config).catch(() => {});
  notifyAssistantKbUpdated(data.config?.kbVersion);
  return { deletedId: data.deletedId, config: data.config };
}

export async function apiAdminPublishAssistantKb(entryIds?: string[]): Promise<{
  publishedNow: number;
  config: AssistantConfig;
  entries: AssistantKbEntry[];
  message: string;
}> {
  const res = await fetch('/api/assistant/admin/publish', {
    method: 'POST',
    headers: await buildMasterHeaders(),
    body: JSON.stringify({ entryIds }),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || !data?.ok) {
    throw new Error(data?.error || 'تعذر نشر تحديثات قاعدة المعرفة.');
  }
  if (Array.isArray(data.entries)) {
    for (const entry of data.entries) {
      await syncEntryToFirestoreIfSuperAdmin(entry).catch(() => {});
    }
  }
  await syncConfigToFirestoreIfSuperAdmin(data.config).catch(() => {});
  notifyAssistantKbUpdated(data.config?.kbVersion);
  return {
    publishedNow: Number(data.publishedNow) || 0,
    config: data.config,
    entries: Array.isArray(data.entries) ? data.entries : [],
    message: data.message || 'تم نشر التحديثات بنجاح.',
  };
}

export async function apiAdminUpdateAssistantConfig(
  payload: Partial<AssistantConfig>
): Promise<{ config: AssistantConfig; firestoreSynced: boolean }> {
  const res = await fetch('/api/assistant/admin/config', {
    method: 'PUT',
    headers: await buildMasterHeaders(),
    body: JSON.stringify(payload),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || !data?.ok) {
    throw new Error(data?.error || 'تعذر تحديث إعدادات المساعد الذكي.');
  }
  const normalized = normalizeAssistantConfig(data.config);
  const firestoreSynced = await syncConfigToFirestoreIfSuperAdmin(normalized).catch(() => false);
  notifyAssistantKbUpdated(normalized.kbVersion, normalized);
  return { config: normalized, firestoreSynced };
}

/**
 * Super Admin exclusive immediate visibility toggle.
 * Persists to backend + Firebase Firestore (`assistant_config/main`) for instant global sync.
 */
export async function apiSuperAdminSetAssistantVisibility(
  enabled: boolean
): Promise<{ config: AssistantConfig; firestoreSynced: boolean }> {
  return apiAdminUpdateAssistantConfig({ enabled });
}

// ============================================================================
// Super Admin Exclusive Server-Side API Key & Env Management (Zero Browser Storage)
// ============================================================================
export interface AssistantApiKeyActionResult {
  ok: boolean;
  verified?: boolean;
  connectionStatus?: AssistantApiKeyConnectionStatus;
  latencyMs?: number;
  verifiedModel?: string | null;
  persistedToMirror?: boolean;
  storageVerified?: boolean;
  cloudVaultSynced?: boolean;
  gcpSecretManagerSynced?: boolean;
  testedSavedKey?: boolean;
  message: string;
  apiKeyStatus?: AssistantApiKeyStatus;
}

export async function apiSuperAdminGetAssistantApiKeyStatus(): Promise<AssistantApiKeyStatus> {
  const res = await fetch('/api/assistant/admin/api-key', {
    method: 'GET',
    cache: 'no-store',
    headers: await buildMasterHeaders(),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || !data?.ok || !data?.apiKeyStatus) {
    throw new Error(data?.error || 'تعذر تحميل حالة مفتاح API من الخادم.');
  }
  return data.apiKeyStatus as AssistantApiKeyStatus;
}

export async function apiSuperAdminSaveAssistantApiKey(
  apiKey: string
): Promise<AssistantApiKeyActionResult> {
  const res = await fetch('/api/assistant/admin/api-key', {
    method: 'POST',
    headers: await buildMasterHeaders(),
    body: JSON.stringify({ apiKey: apiKey.trim() }),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || !data?.ok) {
    const err = new Error(data?.error || 'تعذر حفظ مفتاح API أو التحقق منه على الخادم.') as Error & {
      apiKeyStatus?: AssistantApiKeyStatus;
      connectionStatus?: AssistantApiKeyConnectionStatus;
    };
    if (data?.apiKeyStatus) err.apiKeyStatus = data.apiKeyStatus;
    if (data?.connectionStatus) err.connectionStatus = data.connectionStatus;
    throw err;
  }
  return {
    ok: true,
    verified: Boolean(data.verified),
    connectionStatus: data.connectionStatus,
    latencyMs: typeof data.latencyMs === 'number' ? data.latencyMs : undefined,
    verifiedModel: data.verifiedModel ?? null,
    persistedToMirror: Boolean(data.persistedToMirror),
    storageVerified: data.storageVerified !== false,
    cloudVaultSynced: Boolean(data.cloudVaultSynced),
    gcpSecretManagerSynced: Boolean(data.gcpSecretManagerSynced),
    message: data.message || 'تم حفظ مفتاح API بنجاح في متغير البيئة على الخادم.',
    apiKeyStatus: data.apiKeyStatus as AssistantApiKeyStatus,
  };
}

export async function apiSuperAdminVerifyAssistantApiKey(
  candidateApiKey?: string
): Promise<AssistantApiKeyActionResult> {
  const payload =
    typeof candidateApiKey === 'string' && candidateApiKey.trim()
      ? { apiKey: candidateApiKey.trim() }
      : {};
  const res = await fetch('/api/assistant/admin/api-key/verify', {
    method: 'POST',
    headers: await buildMasterHeaders(),
    body: JSON.stringify(payload),
  });
  const data = await res.json().catch(() => ({}));
  return {
    ok: Boolean(res.ok && data?.ok),
    verified: Boolean(data?.verified),
    connectionStatus: data?.connectionStatus,
    latencyMs: typeof data?.latencyMs === 'number' ? data.latencyMs : undefined,
    verifiedModel: data?.verifiedModel ?? null,
    testedSavedKey: Boolean(data?.testedSavedKey),
    message:
      data?.message ||
      data?.error ||
      (res.ok ? 'تم التحقق من الاتصال بنجاح.' : 'فشل التحقق من صحة مفتاح API.'),
    apiKeyStatus: data?.apiKeyStatus as AssistantApiKeyStatus | undefined,
  };
}

export async function apiSuperAdminDeleteAssistantApiKey(): Promise<AssistantApiKeyActionResult> {
  const res = await fetch('/api/assistant/admin/api-key', {
    method: 'DELETE',
    headers: await buildMasterHeaders(),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || !data?.ok) {
    throw new Error(data?.error || 'تعذر حذف مفتاح API من الخادم.');
  }
  return {
    ok: true,
    message: data.message || 'تم حذف مفتاح API بنجاح.',
    apiKeyStatus: data.apiKeyStatus as AssistantApiKeyStatus,
  };
}

// ============================================================================
// Cloud Firestore Synchronization (Strict Rule & Error Handler Compliance)
// ============================================================================
async function syncEntryToFirestoreIfSuperAdmin(entry: AssistantKbEntry): Promise<void> {
  const user = auth.currentUser;
  if (!user || !user.emailVerified) return;
  const docId = entry.id.replace(/[^a-zA-Z0-9_\-]/g, '_').slice(0, 128);
  const ref = doc(db, 'assistant_kb_entries', docId);
  try {
    const existing = await getDoc(ref).catch(() => null);
    const createdAt = existing?.exists() ? existing.data()?.createdAt : serverTimestamp();
    const payload: Record<string, any> = {
      id: docId,
      title: entry.title.slice(0, 300),
      content: entry.content.slice(0, 12000),
      category: entry.category,
      entryType: entry.entryType,
      audience: entry.audience,
      keywords: (entry.keywords || []).slice(0, 30),
      status: entry.status,
      priority: Math.max(0, Math.min(100, Number(entry.priority) || 50)),
      createdAt,
      updatedAt: serverTimestamp(),
    };
    if (entry.appPath) payload.appPath = entry.appPath.slice(0, 300);
    if (entry.updatedBy) payload.updatedBy = entry.updatedBy.slice(0, 160);
    await setDoc(ref, payload);
  } catch (err) {
    // Non-blocking sync notice when caller is non-Firebase secondary admin
    console.warn('[Assistant Firestore Sync] KB entry notice:', err);
  }
}

async function deleteEntryFromFirestoreIfSuperAdmin(id: string): Promise<void> {
  const user = auth.currentUser;
  if (!user || !user.emailVerified) return;
  const docId = id.replace(/[^a-zA-Z0-9_\-]/g, '_').slice(0, 128);
  try {
    await deleteDoc(doc(db, 'assistant_kb_entries', docId));
  } catch (err) {
    console.warn('[Assistant Firestore Sync] Delete entry notice:', err);
  }
}

export async function syncConfigToFirestoreIfSuperAdmin(
  config: AssistantConfig
): Promise<boolean> {
  const user = auth.currentUser;
  if (!user || !user.emailVerified) return false;
  const ref = doc(db, 'assistant_config', 'main');
  try {
    const existing = await getDoc(ref).catch(() => null);
    const createdAt = existing?.exists() ? existing.data()?.createdAt : serverTimestamp();
    const normalized = normalizeAssistantConfig(config);
    await setDoc(ref, {
      id: 'main',
      assistantName: normalized.assistantName.slice(0, 120),
      enabled: Boolean(normalized.enabled),
      welcomeMessageAr: normalized.welcomeMessageAr.slice(0, 1000),
      fallbackMessageAr: normalized.fallbackMessageAr.slice(0, 1000),
      offTopicMessageAr: normalized.offTopicMessageAr.slice(0, 1000),
      supportNoteAr: (normalized.supportNoteAr || '').slice(0, 1000),
      kbVersion: Math.max(1, Number(normalized.kbVersion) || 1),
      lastPublishedAt: (normalized.lastPublishedAt || new Date().toISOString()).slice(0, 64),
      updatedBy: (normalized.updatedBy || 'Super Admin').slice(0, 160),
      createdAt,
      updatedAt: serverTimestamp(),
    });
    return true;
  } catch (err) {
    try {
      handleFirestoreError(err, FirestoreOperationType.WRITE, 'assistant_config/main');
    } catch {}
    return false;
  }
}

// ============================================================================
// Privacy-Isolated Conversation Persistence (Scoped by Tenant + User Role)
// ============================================================================
function getLocalConversationKey(scopeTenantId: string, userRole: string): string {
  const safeTenant = (scopeTenantId || 'portal').replace(/[^a-zA-Z0-9_\-]/g, '_');
  const safeRole = (userRole || 'visitor').replace(/[^a-zA-Z0-9_\-]/g, '_');
  return `syomax_assistant_chat_v1_${safeTenant}_${safeRole}`;
}

function sanitizeStoredMessages(messages: AssistantChatMessage[]): AssistantChatMessage[] {
  return messages.slice(-40).map((m) => ({
    id: String(m.id || '').slice(0, 64),
    role: m.role === 'assistant' ? 'assistant' : 'user',
    content: String(m.content || '').slice(0, 4000),
    timestamp: String(m.timestamp || new Date().toISOString()).slice(0, 64),
    sources: Array.isArray(m.sources) ? m.sources.slice(0, 3) : undefined,
    isFallback: Boolean(m.isFallback),
    isSecurityNotice: Boolean(m.isSecurityNotice),
    tutorialVideo:
      m.tutorialVideo &&
      typeof m.tutorialVideo.url === 'string' &&
      m.tutorialVideo.url.startsWith('https://')
        ? {
            url: String(m.tutorialVideo.url).slice(0, 300),
            videoId: String(m.tutorialVideo.videoId || '').slice(0, 64),
            thumbnailUrl: String(m.tutorialVideo.thumbnailUrl || '').slice(0, 300),
            promptText: String(m.tutorialVideo.promptText || '').slice(0, 300),
            topic: m.tutorialVideo.topic,
          }
        : undefined,
  }));
}

export function loadScopedConversationLocal(
  scopeTenantId: string,
  userRole: string
): AssistantChatMessage[] {
  if (typeof window === 'undefined') return [];
  try {
    const key = getLocalConversationKey(scopeTenantId, userRole);
    const raw = window.sessionStorage.getItem(key);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? sanitizeStoredMessages(parsed) : [];
  } catch {
    return [];
  }
}

export function saveScopedConversationLocal(
  scopeTenantId: string,
  userRole: string,
  messages: AssistantChatMessage[]
): void {
  if (typeof window === 'undefined') return;
  try {
    const key = getLocalConversationKey(scopeTenantId, userRole);
    window.sessionStorage.setItem(key, JSON.stringify(sanitizeStoredMessages(messages)));
  } catch {}
}

export function clearScopedConversationLocal(scopeTenantId: string, userRole: string): void {
  if (typeof window === 'undefined') return;
  try {
    const key = getLocalConversationKey(scopeTenantId, userRole);
    window.sessionStorage.removeItem(key);
  } catch {}
}

export async function syncConversationToFirestoreIfAuthenticated(params: {
  tenantId: string;
  userRole: AssistantContextInfo['userRole'];
  messages: AssistantChatMessage[];
}): Promise<void> {
  const user = auth.currentUser;
  if (!user || !user.emailVerified) return;
  const safeTenant = (params.tenantId || 'portal').replace(/[^a-zA-Z0-9_\-]/g, '_').slice(0, 64);
  const convId = `conv_${user.uid.slice(0, 40)}_${safeTenant}`.replace(/[^a-zA-Z0-9_\-]/g, '_').slice(0, 128);
  const ref = doc(db, 'assistant_conversations', convId);
  try {
    const existing = await getDoc(ref).catch(() => null);
    const sanitizedMsgs = sanitizeStoredMessages(params.messages).map((m) => ({
      id: m.id,
      role: m.role,
      content: m.content,
      timestamp: m.timestamp,
    }));
    if (existing?.exists()) {
      await setDoc(
        ref,
        {
          ...existing.data(),
          userRole: params.userRole,
          messages: sanitizedMsgs,
          updatedAt: serverTimestamp(),
        },
        { merge: true }
      );
    } else {
      await setDoc(ref, {
        id: convId,
        ownerUid: user.uid,
        tenantId: safeTenant,
        userRole: params.userRole,
        messages: sanitizedMsgs,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    }
  } catch (error) {
    // Log structured Firestore error without interrupting user conversation flow
    try {
      handleFirestoreError(error, FirestoreOperationType.WRITE, `assistant_conversations/${convId}`);
    } catch {}
  }
}
