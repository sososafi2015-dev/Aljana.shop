import {
  getStoredActivities,
  saveActivities,
  getActiveTenantIdFromStorage,
  recordDeletedActivityId,
  getDeletedActivityIds,
} from '../storage';
import type { ActivityItem, CurrentAdminSession } from '../types';
import { firestoreSyncService } from '../services/firestoreSyncService';
import { buildBearerAuthHeaders, getEffectiveAuthTokenForTenant, getMasterAuthToken } from '../authSessionClient';
import { getFirebaseIdTokenHeader } from '../firebase';
import { parseTimestampMs, recordLocalMutationTimestamp } from '../utils/mediaPersistenceGuard';
import { dedupeInFlight } from '../utils/cacheSyncManager';

function getAdminHeader(_session?: CurrentAdminSession | null, tenantId?: string): Record<string, string> {
  const activeTenant = tenantId || getActiveTenantIdFromStorage() || 'tenant_nour';
  return buildBearerAuthHeaders({
    tenantId: activeTenant,
    includeTenantHeader: true,
  });
}

async function getAdminWriteHeaders(session?: CurrentAdminSession | null, tenantId?: string): Promise<Record<string, string>> {
  const firebaseHeaders = await getFirebaseIdTokenHeader().catch(() => ({}));
  return {
    ...getAdminHeader(session, tenantId),
    ...firebaseHeaders,
  };
}

/**
 * Append new gallery photos to an existing activity's field documentation gallery
 * and persist immediately to local storage, backend database, and Cloud Firestore.
 */
export async function apiAddGalleryPhotos(
  activityId: string,
  newImageUrls: string[],
  session?: CurrentAdminSession | null,
  tenantId?: string
): Promise<{
  success: boolean;
  galleryImages: string[];
  message: string;
  activity?: ActivityItem;
}> {
  const activeTenant = tenantId || getActiveTenantIdFromStorage() || 'tenant_nour';
  const cleanUrls = (Array.isArray(newImageUrls) ? newImageUrls : []).filter(
    (u) => typeof u === 'string' && u.trim().length > 0
  );

  if (cleanUrls.length === 0) {
    return {
      success: false,
      galleryImages: [],
      message: 'لم يتم توفير روابط صور صالحة للحفظ.',
    };
  }

  // 1. Persist to Backend API (/api/activities/:id/gallery) first so unauthorized/expired sessions fail cleanly
  const currentActivities = getStoredActivities(activeTenant);
  const actIndex = currentActivities.findIndex((a) => a.id === activityId);
  let localUpdatedGallery: string[] = [...cleanUrls];

  if (actIndex !== -1) {
    const act = currentActivities[actIndex];
    const existing = Array.isArray(act.galleryImages) ? [...act.galleryImages] : [];
    const merged = [...existing];
    for (const url of cleanUrls) {
      if (!merged.includes(url)) {
        merged.push(url);
      }
    }
    localUpdatedGallery = merged;
  }

  try {
    const res = await fetch(
      `/api/activities/${encodeURIComponent(activityId)}/gallery?tenantId=${encodeURIComponent(activeTenant)}`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(await getAdminWriteHeaders(session, activeTenant)),
        },
        body: JSON.stringify({
          images: cleanUrls,
          tenantId: activeTenant,
        }),
      }
    );

    if (res.ok) {
      const data = await res.json();
      if (data.success && data.activity) {
        const latestActivities = getStoredActivities(activeTenant).map((a) =>
          a.id === activityId ? data.activity : a
        );
        recordLocalMutationTimestamp(`tenant:${activeTenant}:activities`, data.activity.updatedAt || Date.now());
        saveActivities(latestActivities, true, activeTenant);
        await firestoreSyncService.syncActivitiesToFirestore(activeTenant, latestActivities).catch(() => {});
        return {
          success: true,
          galleryImages: data.galleryImages || localUpdatedGallery,
          message: 'تم رفع وحفظ الصور الإضافية في قاعدة البيانات بنجاح.',
          activity: data.activity,
        };
      }
    } else {
      const errData = await res.json().catch(() => ({}));
      if (res.status === 401) {
        if (typeof window !== 'undefined') {
          window.dispatchEvent(new CustomEvent('syomax-auth-expired', { detail: { tenantId: activeTenant } }));
        }
        throw new Error(errData.error || 'غير مصرح: يلزم تسجيل الدخول كمسؤول.');
      }
      if (res.status === 403) {
        throw new Error(errData.error || 'غير مصرح لك بإضافة صور إلى المعرض.');
      }
      throw new Error(errData.error || `تعذر حفظ الصور الإضافية (${res.status})`);
    }
  } catch (err: any) {
    console.warn('[activitiesApi] POST /gallery failed:', err);
    throw err;
  }

  return {
    success: false,
    galleryImages: localUpdatedGallery,
    message: 'تعذر تأكيد حفظ الصور الإضافية في قاعدة البيانات السحابية.',
    activity: actIndex !== -1 ? currentActivities[actIndex] : undefined,
  };
}

/**
 * Delete a single image from an activity's field documentation gallery
 */
export async function apiDeleteSingleGalleryPhoto(
  activityId: string,
  imageIndex: number,
  imageUrl?: string,
  session?: CurrentAdminSession | null,
  tenantId?: string
): Promise<{
  success: boolean;
  galleryImages: string[];
  message: string;
  activity?: ActivityItem;
}> {
  const activeTenant = tenantId || getActiveTenantIdFromStorage() || 'tenant_nour';
  const currentActivities = getStoredActivities(activeTenant);
  const actIndex = currentActivities.findIndex((a) => a.id === activityId);

  let expectedGallery: string[] = [];
  if (actIndex !== -1) {
    const act = currentActivities[actIndex];
    const original = Array.isArray(act.galleryImages) ? [...act.galleryImages] : [];
    expectedGallery = original.filter((img, idx) => {
      if (imageUrl) return img !== imageUrl;
      return idx !== imageIndex;
    });
  }

  // 1. Authoritatively delete via Backend API FIRST (never mutate local cache if unauthorized)
  const res = await fetch(
    `/api/activities/${encodeURIComponent(activityId)}/gallery?tenantId=${encodeURIComponent(activeTenant)}`,
    {
      method: 'DELETE',
      headers: {
        'Content-Type': 'application/json',
        ...(await getAdminWriteHeaders(session, activeTenant)),
      },
      body: JSON.stringify({
        index: imageIndex,
        imageUrl,
        tenantId: activeTenant,
      }),
    }
  );

  if (res.ok) {
    const data = await res.json();
    if (data.success && data.activity) {
      const latestActivities = getStoredActivities(activeTenant).map((a) =>
        a.id === activityId ? data.activity : a
      );
      recordLocalMutationTimestamp(`tenant:${activeTenant}:activities`, data.activity.updatedAt || Date.now());
      saveActivities(latestActivities, true, activeTenant);
      await firestoreSyncService.syncActivitiesToFirestore(activeTenant, latestActivities).catch(() => {});
      return {
        success: true,
        galleryImages: data.galleryImages || expectedGallery,
        message: data.message || 'تم حذف الصورة بنجاح',
        activity: data.activity,
      };
    }
  }

  const errData = await res.json().catch(() => ({}));
  if (res.status === 401) {
    if (typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent('syomax-auth-expired', { detail: { tenantId: activeTenant } }));
    }
    throw new Error(errData.error || 'غير مصرح: يلزم تسجيل الدخول كمسؤول.');
  }
  if (res.status === 403) {
    throw new Error(errData.error || 'غير مصرح لك بحذف صور المعرض الإضافية.');
  }
  throw new Error(errData.error || `تعذر حذف الصورة من الخادم (${res.status})`);
}

/**
 * Delete all photos from an activity's field documentation gallery
 */
export async function apiDeleteAllGalleryPhotos(
  activityId: string,
  session?: CurrentAdminSession | null,
  tenantId?: string
): Promise<{
  success: boolean;
  galleryImages: string[];
  message: string;
  activity?: ActivityItem;
}> {
  const activeTenant = tenantId || getActiveTenantIdFromStorage() || 'tenant_nour';

  const res = await fetch(
    `/api/activities/${encodeURIComponent(activityId)}/gallery?all=true&tenantId=${encodeURIComponent(activeTenant)}`,
    {
      method: 'DELETE',
      headers: {
        'Content-Type': 'application/json',
        ...(await getAdminWriteHeaders(session, activeTenant)),
      },
      body: JSON.stringify({
        all: true,
        tenantId: activeTenant,
      }),
    }
  );

  if (res.ok) {
    const data = await res.json();
    if (data.success && data.activity) {
      const latestActivities = getStoredActivities(activeTenant).map((a) =>
        a.id === activityId ? data.activity : a
      );
      recordLocalMutationTimestamp(`tenant:${activeTenant}:activities`, data.activity.updatedAt || Date.now());
      saveActivities(latestActivities, true, activeTenant);
      await firestoreSyncService.syncActivitiesToFirestore(activeTenant, latestActivities).catch(() => {});
      return {
        success: true,
        galleryImages: [],
        message: data.message || 'تم حذف جميع صور التوثيق الميداني بنجاح.',
        activity: data.activity,
      };
    }
  }

  const errData = await res.json().catch(() => ({}));
  if (res.status === 401) {
    if (typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent('syomax-auth-expired', { detail: { tenantId: activeTenant } }));
    }
    throw new Error(errData.error || 'غير مصرح: يلزم تسجيل الدخول كمسؤول.');
  }
  if (res.status === 403) {
    throw new Error(errData.error || 'غير مصرح لك بحذف صور المعرض الإضافية.');
  }
  throw new Error(errData.error || `تعذر حذف صور المعرض من الخادم (${res.status})`);
}

/**
 * Authoritatively delete an activity from both backend database and local storage.
 * Strictly guarantees that:
 * 1. The deletion is verified by the backend before declaring success.
 * 2. Associated files are cleaned up.
 * 3. Deleted activity ID is tombstoned so it never returns on refresh or synchronization.
 */
export async function apiDeleteActivity(
  activityId: string,
  session?: CurrentAdminSession | null,
  tenantId?: string
): Promise<{
  success: boolean;
  message?: string;
  error?: string;
  activities?: ActivityItem[];
  deletedActivityId?: string;
}> {
  const rawTenant = tenantId || getActiveTenantIdFromStorage() || 'tenant_nour';
  const activeTenant = !rawTenant || rawTenant === 'portal' ? 'tenant_nour' : rawTenant;
  const url = `/api/activities/${encodeURIComponent(activityId)}?tenantId=${encodeURIComponent(activeTenant)}`;

  try {
    const res = await fetch(url, {
      method: 'DELETE',
      cache: 'no-store',
      headers: {
        'Content-Type': 'application/json',
        'Cache-Control': 'no-cache, no-store, must-revalidate',
        'x-tenant-id': activeTenant,
        ...(await getAdminWriteHeaders(session, activeTenant)),
      },
    });

    const data = await res.json().catch(() => null);

    if (res.ok && data && data.success) {
      // Record tombstone in persistent storage & merge any server tombstones
      recordDeletedActivityId(activityId, activeTenant);
      if (Array.isArray(data.deletedActivityIds)) {
        for (const delId of data.deletedActivityIds) {
          if (delId) recordDeletedActivityId(String(delId), activeTenant);
        }
      }
      const deletedIds = getDeletedActivityIds(activeTenant);
      const deletedSet = new Set(deletedIds);
      recordLocalMutationTimestamp(`tenant:${activeTenant}:activities`, Date.now());

      // Save authoritative list locally WITHOUT triggering a slow redundant full-collection Firestore sync
      const authoritativeList: ActivityItem[] = (
        Array.isArray(data.activities) ? data.activities : getStoredActivities(activeTenant)
      ).filter((a: ActivityItem) => a && a.id && a.id !== activityId && !deletedSet.has(a.id));
      saveActivities(authoritativeList, false, activeTenant);

      // If server did not have cloud write capability (e.g. client-only Firebase session), await direct client Firestore deletion + meta tombstone
      if (data.cloudPersisted === false) {
        await firestoreSyncService
          .deleteActivityFromFirestore(activeTenant, activityId, authoritativeList, deletedIds)
          .catch(() => {});
      } else {
        firestoreSyncService
          .deleteActivityFromFirestore(activeTenant, activityId, authoritativeList, deletedIds)
          .catch(() => {});
      }

      return {
        success: true,
        message: data.message || 'تم حذف النشاط بنجاح من قاعدة البيانات.',
        activities: authoritativeList,
        deletedActivityId: activityId,
      };
    } else {
      const errMsg =
        data?.error ||
        (res.status === 403
          ? 'مرفوض أمنياً: ليس لديك صلاحية حذف الأنشطة.'
          : res.status === 401
          ? 'غير مصرح لك: يرجى تسجيل الدخول كمسؤول أولاً.'
          : 'فشلت عملية حذف النشاط من قاعدة البيانات.');
      return {
        success: false,
        error: errMsg,
      };
    }
  } catch (err: any) {
    console.error('[activitiesApi] Network error deleting activity:', err);
    return {
      success: false,
      error: 'تعذر الاتصال بالخادم لحذف النشاط. يرجى التحقق من الاتصال والمحاولة مجددًا.',
    };
  }
}

/**
 * Toggle activity visibility (show/hide) permanently in backend database and Firebase Firestore
 * while preserving all activity photos, gallery images, videos, and metadata.
 */
export async function apiToggleActivityStatus(
  activityId: string,
  isActive: boolean,
  session?: CurrentAdminSession | null,
  tenantId?: string
): Promise<{
  success: boolean;
  isActive: boolean;
  activity?: ActivityItem;
  activities?: ActivityItem[];
  error?: string;
}> {
  const activeTenant = tenantId || getActiveTenantIdFromStorage() || 'tenant_nour';
  const cleanTenant = !activeTenant || activeTenant === 'portal' ? 'tenant_nour' : activeTenant;
  const nowIso = new Date().toISOString();

  // 1. Optimistically update local storage immediately
  const currentLocal = getStoredActivities(cleanTenant);
  const optimisticList = currentLocal.map((a) =>
    a.id === activityId ? ({ ...a, isActive, updatedAt: nowIso } as ActivityItem) : a
  );
  saveActivities(optimisticList, true, cleanTenant);

  try {
    const res = await fetch(
      `/api/activities/${encodeURIComponent(activityId)}/status?tenantId=${encodeURIComponent(cleanTenant)}`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-tenant-id': cleanTenant,
          ...(await getAdminWriteHeaders(session, cleanTenant)),
        },
        body: JSON.stringify({ isActive, tenantId: cleanTenant }),
      }
    );

    if (res.ok) {
      const data = await res.json();
      if (data && data.success && data.cloudPersisted !== false) {
        const authoritativeList: ActivityItem[] = Array.isArray(data.activities)
          ? data.activities
          : optimisticList;
        recordLocalMutationTimestamp(`tenant:${cleanTenant}:activities`, data.lastUpdated || Date.now());
        saveActivities(authoritativeList, true, cleanTenant);
        await firestoreSyncService.syncActivitiesToFirestore(cleanTenant, authoritativeList).catch(() => {});
        return {
          success: true,
          isActive: Boolean(data.isActive ?? isActive),
          activity: data.activity,
          activities: authoritativeList,
        };
      }
    } else if (res.status === 401 || res.status === 403 || res.status === 502) {
      const errData = await res.json().catch(() => ({}));
      saveActivities(currentLocal, true, cleanTenant);
      return {
        success: false,
        isActive: !isActive,
        activities: currentLocal,
        error: errData.error || 'تعذر حفظ تغيير حالة النشاط في قاعدة البيانات السحابية.',
      };
    }
  } catch (err) {
    console.warn('[activitiesApi] Fallback to full sync for status toggle:', err);
  }

  // Fallback to full sync + Firestore sync
  const syncRes = await apiSyncActivities(optimisticList, session, cleanTenant);
  if (!syncRes.success) {
    saveActivities(currentLocal, true, cleanTenant);
    return {
      success: false,
      isActive: !isActive,
      activities: currentLocal,
      error: syncRes.error || 'تعذر حفظ تغيير حالة النشاط في قاعدة البيانات السحابية.',
    };
  }
  await firestoreSyncService.syncActivitiesToFirestore(cleanTenant, syncRes.activities || optimisticList).catch(() => {});
  return {
    success: true,
    isActive,
    activities: syncRes.activities || optimisticList,
  };
}

/**
 * Synchronize full activities array with server database
 */
export async function apiSyncActivities(
  activities: ActivityItem[],
  session?: CurrentAdminSession | null,
  tenantId?: string
): Promise<{ success: boolean; activities: ActivityItem[]; message?: string; error?: string }> {
  const rawTenant = tenantId || getActiveTenantIdFromStorage() || 'tenant_nour';
  const activeTenant = !rawTenant || rawTenant === 'portal' ? 'tenant_nour' : rawTenant;
  try {
    const res = await fetch(`/api/activities/sync?tenantId=${encodeURIComponent(activeTenant)}`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-tenant-id': activeTenant,
        ...(await getAdminWriteHeaders(session, activeTenant)),
      },
      body: JSON.stringify({ activities, tenantId: activeTenant }),
    });

    if (res.ok) {
      const data = await res.json();
      if (data.success && Array.isArray(data.activities) && data.cloudPersisted !== false) {
        recordLocalMutationTimestamp(`tenant:${activeTenant}:activities`, data.lastUpdated || Date.now());
        saveActivities(data.activities, true, activeTenant);
        await firestoreSyncService.syncActivitiesToFirestore(activeTenant, data.activities).catch(() => {});
        return {
          success: true,
          activities: data.activities,
          message: data.message,
        };
      }
      return {
        success: false,
        activities,
        error: data?.error || 'تعذر تأكيد حفظ الأنشطة في قاعدة البيانات السحابية.',
      };
    } else {
      const errData = await res.json().catch(() => ({}));
      return {
        success: false,
        activities,
        error: errData.error || `فشل حفظ الأنشطة في الخادم (${res.status})`,
      };
    }
  } catch (err: any) {
    console.warn('[activitiesApi] Background server sync warning:', err);
    return {
      success: false,
      activities,
      error: err?.message || 'تعذر الاتصال بالخادم لحفظ الأنشطة',
    };
  }
}

export interface ActivitiesWithMeta {
  activities: ActivityItem[];
  lastUpdated?: string;
  version?: number;
  versionId?: string;
  publishedAt?: string;
  updatedBy?: string;
  modelName?: string;
}

/**
 * Fetch latest activities from the server database with lastUpdated timestamp and version
 * Uses cache: 'no-store' to guarantee fresh reference media without stale caching.
 */
export async function apiFetchActivitiesWithMeta(tenantId?: string): Promise<ActivitiesWithMeta | null> {
  const rawTenant = tenantId || getActiveTenantIdFromStorage() || 'tenant_nour';
  const activeTenant = !rawTenant || rawTenant === 'portal' ? 'tenant_nour' : rawTenant;
  return dedupeInFlight(`activities:${activeTenant}`, async () => {
    const hasAuthToken = Boolean(getEffectiveAuthTokenForTenant(activeTenant) || getMasterAuthToken());
    try {
      const [res, firestoreActivities] = await Promise.all([
        fetch(`/api/activities?ts=${Date.now()}&force=true&tenantId=${encodeURIComponent(activeTenant)}`, {
          method: 'GET',
          headers: {
            'Accept': 'application/json',
            'Cache-Control': 'no-cache, no-store, must-revalidate',
            ...buildBearerAuthHeaders({ tenantId: activeTenant, includeTenantHeader: true }),
          },
          cache: 'no-store',
        }).catch(() => null),
        firestoreSyncService.fetchActivitiesFromFirestore(activeTenant).catch(() => []),
      ]);

      const deletedSet = new Set<string>(getDeletedActivityIds(activeTenant));

      if (res && res.ok) {
        const data = await res.json();
        if (Array.isArray(data?.deletedActivityIds)) {
          for (const delId of data.deletedActivityIds) {
            if (delId) {
              deletedSet.add(String(delId));
              recordDeletedActivityId(String(delId), activeTenant);
            }
          }
        }
        const deletedIds = Array.from(deletedSet);
        if (data.success && Array.isArray(data.activities)) {
          const allowProofFields = Boolean(data.proofAccessGranted || hasAuthToken);
          const serverActivities: ActivityItem[] = data.activities
            .filter((a: ActivityItem) => !deletedIds.includes(a.id))
            .map((a: ActivityItem) => {
              if (!allowProofFields) {
                const { proofDocumentUrl: _docUrl, proofAttachment: _att, ...rest } = a as any;
                return {
                  ...rest,
                  isActive: a.isActive !== false && (a as any).isActive !== 'false',
                } as ActivityItem;
              }
              return {
                ...a,
                isActive: a.isActive !== false && (a as any).isActive !== 'false',
              };
            });

          // Reconcile any newly added or updated activities from Firestore that aren't in deletedIds
          if (Array.isArray(firestoreActivities) && firestoreActivities.length > 0) {
            const map = new Map<string, ActivityItem>();
            const serverDbTime = data.lastUpdated ? new Date(data.lastUpdated).getTime() : 0;
            let firestoreHadNewer = false;

            for (const a of serverActivities) {
              if (a && a.id) map.set(a.id, a);
            }
            for (const fa of firestoreActivities) {
              if (fa && fa.id && !deletedIds.includes(fa.id)) {
                const { proofDocumentUrl: _faDoc, proofAttachment: _faAtt, ...safeFa } = fa as any;
                const normalizedFa: ActivityItem = {
                  ...safeFa,
                  isActive: fa.isActive !== false && (fa as any).isActive !== 'false',
                };
                const existing = map.get(fa.id);
                if (!existing) {
                  const { _updatedAt, ...cleanFa } = normalizedFa as any;
                  map.set(fa.id, cleanFa);
                  firestoreHadNewer = true;
                } else {
                  const faItemTime = Math.max(
                    parseTimestampMs((fa as any)._updatedAt),
                    parseTimestampMs((fa as any).updatedAt)
                  );
                  const serverItemTime = Math.max(
                    parseTimestampMs((existing as any)._updatedAt),
                    parseTimestampMs((existing as any).updatedAt),
                    serverDbTime
                  );

                  if (faItemTime > 0 && faItemTime > serverItemTime) {
                    const { _updatedAt, ...cleanFa } = normalizedFa as any;
                    const preserveRecoveredExpense =
                      (Number(cleanFa.spentAmount) || 0) <= 0 &&
                      !cleanFa.spentAmountZeroExplicit &&
                      !cleanFa.financialOperationId &&
                      (Number(existing.spentAmount) || 0) > 0;
                    map.set(fa.id, {
                      ...existing,
                      ...cleanFa,
                      ...(preserveRecoveredExpense
                        ? {
                            spentAmount: existing.spentAmount,
                            financialOperationId: existing.financialOperationId,
                          }
                        : {}),
                      ...(allowProofFields && existing.proofDocumentUrl
                        ? { proofDocumentUrl: existing.proofDocumentUrl }
                        : {}),
                      ...(allowProofFields && existing.proofAttachment
                        ? { proofAttachment: existing.proofAttachment }
                        : {}),
                    });
                    if (faItemTime > serverItemTime + 500) {
                      firestoreHadNewer = true;
                    }
                  }
                }
              }
            }

            const mergedList = Array.from(map.values());
            if (firestoreHadNewer && getEffectiveAuthTokenForTenant(activeTenant)) {
              const writeHeaders = await getAdminWriteHeaders(undefined, activeTenant);
              fetch(`/api/activities/sync?tenantId=${encodeURIComponent(activeTenant)}`, {
                method: 'POST',
                headers: {
                  'Content-Type': 'application/json',
                  'x-tenant-id': activeTenant,
                  ...writeHeaders,
                },
                body: JSON.stringify({ activities: mergedList, tenantId: activeTenant }),
              }).catch(() => {});
            }

            return {
              activities: mergedList,
              lastUpdated: data.lastUpdated,
              version: data.version,
              versionId: data.versionId,
              publishedAt: data.publishedAt,
              updatedBy: data.updatedBy,
              modelName: data.modelName,
            };
          }

          return {
            activities: serverActivities,
            lastUpdated: data.lastUpdated,
            version: data.version,
            versionId: data.versionId,
            publishedAt: data.publishedAt,
            updatedBy: data.updatedBy,
            modelName: data.modelName,
          };
        }
      }

      if (Array.isArray(firestoreActivities) && firestoreActivities.length > 0) {
        return {
          activities: firestoreActivities
            .filter((a) => !deletedSet.has(a.id))
            .map((a) => {
              const { proofDocumentUrl: _docUrl, proofAttachment: _att, ...safeA } = a as any;
              return {
                ...safeA,
                isActive: a.isActive !== false && (a as any).isActive !== 'false',
              } as ActivityItem;
            }),
          lastUpdated: new Date().toISOString(),
        };
      }
    } catch (err) {
      console.warn('[activitiesApi] Failed to fetch server activities:', err);
    }
    return null;
  });
}

export interface AuthorizedProofBlobResult {
  ok: boolean;
  blobUrl?: string;
  externalUrl?: string;
  mimeType?: string;
  fileName?: string;
  error?: string;
  status?: number;
}

function parseFilenameFromContentDisposition(headerValue: string | null): string | undefined {
  if (!headerValue) return undefined;
  const utfMatch = headerValue.match(/filename\*=UTF-8''([^;]+)/i);
  if (utfMatch && utfMatch[1]) {
    try {
      return decodeURIComponent(utfMatch[1].trim());
    } catch {}
  }
  const basicMatch = headerValue.match(/filename="?([^";]+)"?/i);
  if (basicMatch && basicMatch[1]) {
    return basicMatch[1].trim();
  }
  return undefined;
}

export async function fetchAuthorizedActivityProofBlob(params: {
  activityId?: string;
  proofUrl?: string;
  tenantId?: string;
  download?: boolean;
}): Promise<AuthorizedProofBlobResult> {
  const rawTenant = params.tenantId || getActiveTenantIdFromStorage() || 'tenant_nour';
  const activeTenant = !rawTenant || rawTenant === 'portal' ? 'tenant_nour' : rawTenant;

  let endpoint = '';
  if (params.activityId && !String(params.proofUrl || '').startsWith('data:')) {
    endpoint = `/api/activities/${encodeURIComponent(params.activityId)}/proof?tenantId=${encodeURIComponent(activeTenant)}${
      params.download ? '&download=1' : ''
    }`;
  } else if (params.proofUrl && params.proofUrl.startsWith('/api/')) {
    const sep = params.proofUrl.includes('?') ? '&' : '?';
    endpoint = `${params.proofUrl}${sep}tenantId=${encodeURIComponent(activeTenant)}${
      params.download ? '&download=1' : ''
    }`;
  } else if (params.proofUrl && (params.proofUrl.startsWith('data:') || params.proofUrl.startsWith('http://') || params.proofUrl.startsWith('https://'))) {
    return {
      ok: true,
      externalUrl: params.proofUrl,
    };
  } else {
    return {
      ok: false,
      error: 'لا توجد وثيقة إثبات صالحة للعرض.',
    };
  }

  try {
    const res = await fetch(endpoint, {
      method: 'GET',
      headers: {
        ...buildBearerAuthHeaders({ tenantId: activeTenant, includeTenantHeader: true }),
      },
      cache: 'no-store',
    });

    const contentType = String(res.headers.get('content-type') || '').toLowerCase();

    if (!res.ok) {
      let errMsg = 'غير مصرح بالوصول إلى وثيقة الإثبات.';
      if (contentType.includes('application/json')) {
        try {
          const errJson = await res.json();
          if (errJson?.error) errMsg = errJson.error;
        } catch {}
      } else if (res.status === 404) {
        errMsg = 'تعذر العثور على وثيقة الإثبات المطلوبة.';
      }
      return { ok: false, status: res.status, error: errMsg };
    }

    if (contentType.includes('application/json')) {
      const json = await res.json();
      if (json?.externalUrl) {
        return {
          ok: true,
          externalUrl: json.externalUrl,
          fileName: json.fileName,
          mimeType: json.mimeType,
        };
      }
      return { ok: false, error: json?.error || 'تعذر فتح وثيقة الإثبات.' };
    }

    const blob = await res.blob();
    const blobUrl = URL.createObjectURL(blob);
    const fileName = parseFilenameFromContentDisposition(res.headers.get('content-disposition'));
    return {
      ok: true,
      blobUrl,
      mimeType: blob.type || contentType || undefined,
      fileName,
    };
  } catch (err: any) {
    return {
      ok: false,
      error: err?.message || 'حدث خطأ أثناء تحميل وثيقة الإثبات.',
    };
  }
}

export async function downloadAuthorizedActivityProof(params: {
  activityId?: string;
  proofUrl?: string;
  tenantId?: string;
  fileName?: string;
}): Promise<{ ok: boolean; error?: string }> {
  const result = await fetchAuthorizedActivityProofBlob({
    activityId: params.activityId,
    proofUrl: params.proofUrl,
    tenantId: params.tenantId,
    download: true,
  });

  if (!result.ok) {
    return { ok: false, error: result.error };
  }

  const finalName = params.fileName || result.fileName || 'وثيقة-الإثبات';

  if (result.blobUrl) {
    const link = document.createElement('a');
    link.href = result.blobUrl;
    link.download = finalName;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    window.setTimeout(() => {
      try {
        URL.revokeObjectURL(result.blobUrl!);
      } catch {}
    }, 2500);
    return { ok: true };
  }

  if (result.externalUrl) {
    const link = document.createElement('a');
    link.href = result.externalUrl;
    link.download = finalName;
    link.target = '_blank';
    link.rel = 'noopener noreferrer';
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    return { ok: true };
  }

  return { ok: false, error: 'تعذر تنزيل وثيقة الإثبات.' };
}

/**
 * Explicitly publish current activities as the official reference version for all platforms
 */
export async function apiPublishReferenceVersion(
  activities: ActivityItem[],
  author = 'إدارة جمعية النور للتنمية والتضامن (النموذج المعتمد)',
  session?: CurrentAdminSession | null
): Promise<{ success: boolean; version?: number; versionId?: string; message?: string }> {
  try {
    const res = await fetch('/api/activities/publish-reference?tenantId=tenant_nour', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-tenant-id': 'tenant_nour',
        ...(await getAdminWriteHeaders(session, 'tenant_nour')),
      },
      body: JSON.stringify({ activities, author }),
    });
    if (res.ok) {
      const data = await res.json();
      if (data.success && data.cloudPersisted !== false) {
        return {
          success: true,
          version: data.version,
          versionId: data.versionId,
          message: data.message,
        };
      }
      return { success: false, message: data?.error || 'تعذر حفظ النسخة المرجعية في السحابة.' };
    }
  } catch (err) {
    console.warn('[activitiesApi] Failed to publish reference version:', err);
  }
  return { success: false, message: 'تعذر نشر النسخة المرجعية على الخادم.' };
}

/**
 * Fetch latest activities from the server database
 */
export async function apiFetchActivities(tenantId?: string): Promise<ActivityItem[] | null> {
  const result = await apiFetchActivitiesWithMeta(tenantId);
  return result ? result.activities : null;
}

