import type { IncomingMessage, ServerResponse } from 'http';
import fs from 'fs';
import path from 'path';
import type { ActivityItem } from '../types';
import { initialActivities } from '../initialData';
import {
  DATA_DIR,
  IMAGES_DIR,
  ensureStorageDirectories,
  normalizeTenantId,
  offloadBase64ToDisk,
  offloadEmbeddedMediaDeep,
  readJsonFileSync,
  writeJsonFileAtomicSync,
  readLargeJsonBody,
} from './storageEngine';
import {
  syncTenantCollectionToFirebaseServer,
  deleteDocFromFirebaseServer,
  fetchTenantCollectionFromFirebaseServer,
  saveDocToFirebaseServer,
  getDocFromFirebaseServer,
  awaitPendingOffloadBackups,
  restoreFileFromCloudFirestore,
  hasTenantCloudWriteCapability,
  deleteMediaUrlsFromServerAndCloud,
  isFirestoreReadQuotaCoolingDown,
  hasPendingCloudSyncForCollection,
  authorizeTenantCloudContextForCurrentRequest,
  authorizeSuperAdminCloudContextForCurrentRequest,
} from './firebaseServerStorage';
import { reconcileTenantRecordsFromCloudFirestore } from './tenantRecordsApiHandler';
import { reconcileActivityExpensesWithOperations } from '../utils/activityExpenseReconciler';
import {
  applyCorsAndSecurityHeaders,
  sendSecureJson,
  resolveVerifiedCaller,
  verifyTenantProofAccessCaller,
  requireTenantMemberOrAdmin,
  requireTenantAdmin,
  resolveContainedPath,
  stripSecretsDeep,
  validateSafeUploadedBuffer,
} from './securityMiddleware';
import {
  extractImageFilenameFromUrl,
  registerProtectedProofFile,
} from './proofAccessRegistry';
import {
  singleflight,
  shouldAllowForceReconcile,
  bumpTenantProjectionVersion,
  sendCachedPublicJson,
} from './concurrencyEngine';

const activitiesCloudReconcileCache = new Map<string, number>();
const ACTIVITIES_RECONCILE_TTL_MS = 5 * 60_000;
const COLD_SEED_EPOCH = '1970-01-01T00:00:00.000Z';

export interface ActivitiesDatabase {
  activities: ActivityItem[];
  deletedActivityIds?: string[];
  referenceVersionId: string;
  referencePublishedAt: string;
  referencePublishedBy: string;
  lastUpdated: string;
}

function getTenantActivitiesFile(tenantId?: string | null): string {
  const cleanTenant = normalizeTenantId(tenantId);
  if (cleanTenant === 'tenant_nour') {
    return path.join(DATA_DIR, 'activities_database.json');
  }
  return path.join(DATA_DIR, `activities_database_${cleanTenant}.json`);
}

function sanitizeActivityMedia(activity: ActivityItem, tenantId?: string): ActivityItem {
  if (!activity || typeof activity !== 'object') return activity;
  const clone: ActivityItem = offloadEmbeddedMediaDeep({ ...activity }, 'activity');

  if (typeof clone.coverImage === 'string' && clone.coverImage.startsWith('data:')) {
    clone.coverImage = offloadBase64ToDisk(clone.coverImage, 'activity_cover');
  }
  if (Array.isArray(clone.galleryImages)) {
    clone.galleryImages = clone.galleryImages.map((img) =>
      typeof img === 'string' && img.startsWith('data:') ? offloadBase64ToDisk(img, 'activity_gallery') : img
    );
  }
  if (typeof clone.proofDocumentUrl === 'string' && clone.proofDocumentUrl.startsWith('data:')) {
    clone.proofDocumentUrl = offloadBase64ToDisk(clone.proofDocumentUrl, 'activity_proof');
  }
  if (clone.proofAttachment && typeof clone.proofAttachment.url === 'string' && clone.proofAttachment.url.startsWith('data:')) {
    clone.proofAttachment = {
      ...clone.proofAttachment,
      url: offloadBase64ToDisk(clone.proofAttachment.url, 'activity_proof'),
    };
  }
  if (tenantId) {
    if (typeof clone.proofDocumentUrl === 'string' && clone.proofDocumentUrl.includes('/api/images/')) {
      registerProtectedProofFile(clone.proofDocumentUrl, tenantId);
    }
    if (clone.proofAttachment?.url && clone.proofAttachment.url.includes('/api/images/')) {
      registerProtectedProofFile(clone.proofAttachment.url, tenantId);
    }
  }
  if (clone.videoMetadata && typeof clone.videoMetadata.thumbnailUrl === 'string' && clone.videoMetadata.thumbnailUrl.startsWith('data:')) {
    clone.videoMetadata = {
      ...clone.videoMetadata,
      thumbnailUrl: offloadBase64ToDisk(clone.videoMetadata.thumbnailUrl, 'activity_video_thumb'),
    };
  }
  clone.isActive = activity.isActive !== false && (activity as any).isActive !== 'false';
  return clone;
}

function redactActivityProof(activity: ActivityItem): ActivityItem {
  if (!activity || typeof activity !== 'object') return activity;
  const { proofDocumentUrl: _proofDocumentUrl, proofAttachment: _proofAttachment, ...rest } = activity as any;
  return rest as ActivityItem;
}

const PROOF_FORBIDDEN_EXT_REGEX = /\.(svg|svgz|html?|xhtml|xml|js|mjs|cjs|php\d?|phtml|exe|sh)$/i;

function getProofMimeFromExt(ext: string, fallbackType?: string): string {
  const e = ext.toLowerCase();
  if (e === '.png') return 'image/png';
  if (e === '.webp') return 'image/webp';
  if (e === '.gif') return 'image/gif';
  if (e === '.pdf') return 'application/pdf';
  if (e === '.docx') return 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
  if (e === '.doc') return 'application/msword';
  if (e === '.jpg' || e === '.jpeg') return 'image/jpeg';
  if (fallbackType && /^(image|application)\//.test(fallbackType)) {
    return fallbackType.split(';')[0].trim();
  }
  return 'application/octet-stream';
}

function buildSafeContentDisposition(disposition: 'inline' | 'attachment', rawFileName: string, fallbackExt: string): string {
  const cleaned = path
    .basename(String(rawFileName || ''))
    .replace(/[\r\n"\\/;]/g, '_')
    .trim();
  const baseName = cleaned || `proof-document${fallbackExt || ''}`;
  const asciiFallback = baseName.replace(/[^\x20-\x7E]/g, '_') || `proof-document${fallbackExt || ''}`;
  return `${disposition}; filename="${asciiFallback}"; filename*=UTF-8''${encodeURIComponent(baseName)}`;
}

export function getMasterActivitiesOnServer(): {
  activities: ActivityItem[];
  referenceVersionId: string;
  referencePublishedAt: string;
  referencePublishedBy: string;
} {
  const masterFile = path.join(DATA_DIR, 'activities_database.json');
  if (fs.existsSync(masterFile)) {
    const parsed = readJsonFileSync<ActivitiesDatabase | null>(masterFile, () => null);
    if (parsed && Array.isArray(parsed.activities) && parsed.activities.length > 0) {
      return {
        activities: parsed.activities.map((a) => sanitizeActivityMedia(a, 'tenant_nour')),
        referenceVersionId: parsed.referenceVersionId || 'v1.0.0',
        referencePublishedAt: parsed.referencePublishedAt || new Date().toISOString(),
        referencePublishedBy: parsed.referencePublishedBy || 'إدارة جمعية النور للتنمية والتضامن (النموذج المعتمد)',
      };
    }
  }

  return {
    activities: [...initialActivities],
    referenceVersionId: 'v1.0.0',
    referencePublishedAt: new Date().toISOString(),
    referencePublishedBy: 'إدارة جمعية النور للتنمية والتضامن (النموذج المعتمد)',
  };
}

export function cloneReferenceActivitiesForServerTenant(tenantId: string): ActivityItem[] {
  const cleanTenant = normalizeTenantId(tenantId);
  const master = getMasterActivitiesOnServer();

  return master.activities.map((act, idx) => {
    const newId = `act_${cleanTenant}_${idx + 1}`;
    return {
      ...act,
      id: newId,
      // Strict financial isolation: new associations start with 0 spent expenses
      spentAmount: 0,
      financialOperationId: undefined,
      videoMetadata: act.videoMetadata
        ? {
            ...act.videoMetadata,
            activityId: newId,
          }
        : undefined,
      isActive: act.isActive !== false,
      isFeatured: act.isFeatured ?? (idx === 0),
    };
  });
}

export function loadActivitiesDatabase(tenantId?: string | null): ActivitiesDatabase {
  ensureStorageDirectories();
  const cleanTenant = normalizeTenantId(tenantId);
  const dbFile = getTenantActivitiesFile(cleanTenant);

  if (fs.existsSync(dbFile)) {
    const parsed = readJsonFileSync<ActivitiesDatabase | null>(dbFile, () => null);
    if (parsed && Array.isArray(parsed.activities)) {
      // If a non-master tenant's database exists on disk with 0 activities and was never explicitly updated,
      // keep cold epoch so Cloud Firestore reconciliation runs first instead of overwriting cloud data.
      if (cleanTenant !== 'tenant_nour' && parsed.activities.length === 0 && parsed.lastUpdated === COLD_SEED_EPOCH) {
        const cloned = cloneReferenceActivitiesForServerTenant(cleanTenant);
        const master = getMasterActivitiesOnServer();
        const seededDb: ActivitiesDatabase = {
          activities: cloned,
          referenceVersionId: master.referenceVersionId,
          referencePublishedAt: master.referencePublishedAt,
          referencePublishedBy: master.referencePublishedBy,
          lastUpdated: COLD_SEED_EPOCH,
        };
        saveActivitiesDatabase(seededDb, cleanTenant, false, false);
        return seededDb;
      }

      return {
        activities: parsed.activities.map((a) => sanitizeActivityMedia(a, cleanTenant)),
        deletedActivityIds: Array.isArray(parsed.deletedActivityIds)
          ? parsed.deletedActivityIds.filter(Boolean).map(String)
          : [],
        referenceVersionId: parsed.referenceVersionId || 'v1.0.0',
        referencePublishedAt: parsed.referencePublishedAt || new Date().toISOString(),
        referencePublishedBy: parsed.referencePublishedBy || 'إدارة جمعية النور للتنمية والتضامن',
        lastUpdated: parsed.lastUpdated || COLD_SEED_EPOCH,
      };
    }
  }

  // Cold start / missing disk file: initialize locally with epoch timestamp and do NOT overwrite Cloud Firestore
  const master = getMasterActivitiesOnServer();
  const activitiesToSave =
    cleanTenant === 'tenant_nour'
      ? master.activities
      : cloneReferenceActivitiesForServerTenant(cleanTenant);

  const defaultDb: ActivitiesDatabase = {
    activities: activitiesToSave,
    referenceVersionId: master.referenceVersionId,
    referencePublishedAt: master.referencePublishedAt,
    referencePublishedBy: master.referencePublishedBy,
    lastUpdated: COLD_SEED_EPOCH,
  };

  saveActivitiesDatabase(defaultDb, cleanTenant, false, false);
  return defaultDb;
}

export function initializeTenantActivities(tenantId: string): ActivitiesDatabase {
  const cleanTenant = normalizeTenantId(tenantId);
  return loadActivitiesDatabase(cleanTenant);
}

export function saveActivitiesDatabase(
  db: ActivitiesDatabase,
  tenantId?: string | null,
  syncFirestore = true,
  reconcileDeletions = true
): void {
  const cleanTenant = normalizeTenantId(tenantId);
  const dbFile = getTenantActivitiesFile(cleanTenant);
  const sanitizedActivities = Array.isArray(db.activities)
    ? db.activities.map((a) => sanitizeActivityMedia(a, cleanTenant))
    : [];
  const cleanDb: ActivitiesDatabase = {
    ...db,
    activities: sanitizedActivities,
    lastUpdated: db.lastUpdated || new Date().toISOString(),
  };

  writeJsonFileAtomicSync(dbFile, cleanDb, 'activity');
  bumpTenantProjectionVersion(cleanTenant);
  if (cleanDb.lastUpdated !== COLD_SEED_EPOCH) {
    activitiesCloudReconcileCache.set(cleanTenant, Date.now());
  }

  // Mirror activities (including galleryImages & deletions) permanently to Cloud Firestore without restricted proof documents
  if (syncFirestore) {
    const deletedActivityIds = Array.isArray(cleanDb.deletedActivityIds)
      ? Array.from(new Set(cleanDb.deletedActivityIds.filter(Boolean)))
      : [];
    syncTenantCollectionToFirebaseServer(
      'activities',
      cleanTenant,
      sanitizedActivities.map(redactActivityProof),
      deletedActivityIds,
      {
        reconcileDeletions,
      }
    ).catch(() => {});
    saveDocToFirebaseServer('settings', `${cleanTenant}_activities_meta`, {
      tenantId: cleanTenant,
      lastUpdated: cleanDb.lastUpdated,
      _updatedAt: cleanDb.lastUpdated,
      count: sanitizedActivities.length,
      deletedActivityIds,
    }).catch(() => {});
  }
}

async function persistActivitiesDatabaseAndCloud(
  db: ActivitiesDatabase,
  tenantId?: string | null,
  removedIds: string[] = [],
  reconcileDeletions = true
): Promise<ActivitiesDatabase & { cloudPersisted: boolean }> {
  const cleanTenant = normalizeTenantId(tenantId);
  const nowIso = db.lastUpdated && db.lastUpdated !== COLD_SEED_EPOCH ? db.lastUpdated : new Date().toISOString();
  const deletedSet = new Set<string>([
    ...(Array.isArray(db.deletedActivityIds) ? db.deletedActivityIds : []),
    ...(Array.isArray(removedIds) ? removedIds : []),
  ].filter(Boolean));
  const sanitizedActivities = Array.isArray(db.activities)
    ? db.activities
        .filter((a) => a && a.id && !deletedSet.has(a.id))
        .map((a) => ({
          ...sanitizeActivityMedia(a, cleanTenant),
          tenantId: cleanTenant,
          associationId: cleanTenant,
        }))
    : [];
  const deletedActivityIds = Array.from(deletedSet);
  const cleanDb: ActivitiesDatabase = {
    ...db,
    activities: sanitizedActivities,
    deletedActivityIds,
    lastUpdated: nowIso,
  };

  saveActivitiesDatabase(cleanDb, cleanTenant, false, false);
  activitiesCloudReconcileCache.set(cleanTenant, Date.now());

  await awaitPendingOffloadBackups();
  const [syncOk, metaOk] = await Promise.all([
    syncTenantCollectionToFirebaseServer(
      'activities',
      cleanTenant,
      sanitizedActivities.map(redactActivityProof),
      deletedActivityIds,
      {
        reconcileDeletions,
      }
    ),
    saveDocToFirebaseServer('settings', `${cleanTenant}_activities_meta`, {
      tenantId: cleanTenant,
      lastUpdated: nowIso,
      _updatedAt: nowIso,
      count: sanitizedActivities.length,
      deletedActivityIds,
    }),
  ]);

  const cloudPersisted = Boolean(syncOk && metaOk);
  if (!cloudPersisted && hasTenantCloudWriteCapability(cleanTenant)) {
    const err = new Error('تعذر حفظ تعديلات الأنشطة في قاعدة البيانات السحابية. يرجى إعادة المحاولة.') as Error & {
      statusCode?: number;
    };
    err.statusCode = 502;
    throw err;
  }

  return { ...cleanDb, cloudPersisted };
}

async function applyServerExpenseReconciliation(
  db: ActivitiesDatabase,
  cleanTenant: string
): Promise<ActivitiesDatabase> {
  try {
    if (!Array.isArray(db.activities) || db.activities.length === 0) {
      return db;
    }
    const tenantRecords = await reconcileTenantRecordsFromCloudFirestore(cleanTenant, false);
    const { activities: reconciledActivities, didChange } = reconcileActivityExpensesWithOperations(
      db.activities,
      tenantRecords.operations || [],
      cleanTenant
    );
    if (!didChange) {
      return db;
    }
    const updatedDb: ActivitiesDatabase = {
      ...db,
      activities: reconciledActivities.map((a) => sanitizeActivityMedia(a, cleanTenant)),
      lastUpdated:
        db.lastUpdated && db.lastUpdated !== COLD_SEED_EPOCH
          ? db.lastUpdated
          : new Date().toISOString(),
    };
    const canSyncCloud = hasTenantCloudWriteCapability(cleanTenant);
    saveActivitiesDatabase(updatedDb, cleanTenant, canSyncCloud, false);
    return updatedDb;
  } catch {
    return db;
  }
}

async function reconcileActivitiesFromCloudFirestore(
  tenantId: string,
  force = false
): Promise<ActivitiesDatabase> {
  const cleanTenant = normalizeTenantId(tenantId);
  const localDb = loadActivitiesDatabase(cleanTenant);
  const isColdLocal = localDb.lastUpdated === COLD_SEED_EPOCH;
  if (isFirestoreReadQuotaCoolingDown()) {
    return applyServerExpenseReconciliation(localDb, cleanTenant);
  }
  if (hasPendingCloudSyncForCollection('activities', cleanTenant) && !isColdLocal) {
    return applyServerExpenseReconciliation(localDb, cleanTenant);
  }
  const lastCheck = activitiesCloudReconcileCache.get(cleanTenant) || 0;
  if (!force && !isColdLocal && Date.now() - lastCheck < ACTIVITIES_RECONCILE_TTL_MS) {
    return applyServerExpenseReconciliation(localDb, cleanTenant);
  }

  return singleflight(`reconcile:activities:${cleanTenant}`, async () => {
    const freshLocal = loadActivitiesDatabase(cleanTenant);
    const freshIsCold = freshLocal.lastUpdated === COLD_SEED_EPOCH;
    if (isFirestoreReadQuotaCoolingDown()) {
      return applyServerExpenseReconciliation(freshLocal, cleanTenant);
    }
    const prevCheck = activitiesCloudReconcileCache.get(cleanTenant) || 0;
    if (!force && !freshIsCold && Date.now() - prevCheck < ACTIVITIES_RECONCILE_TTL_MS) {
      return applyServerExpenseReconciliation(freshLocal, cleanTenant);
    }
    activitiesCloudReconcileCache.set(cleanTenant, Date.now());

    try {
      const [cloudActivities, cloudMeta] = await Promise.all([
        fetchTenantCollectionFromFirebaseServer<ActivityItem>('activities', cleanTenant),
        getDocFromFirebaseServer<any>('settings', `${cleanTenant}_activities_meta`),
      ]);

    const mergedDeletedSet = new Set<string>(Array.isArray(localDb.deletedActivityIds) ? localDb.deletedActivityIds : []);
    let deletedGrew = false;
    if (cloudMeta && Array.isArray(cloudMeta.deletedActivityIds)) {
      for (const dId of cloudMeta.deletedActivityIds) {
        if (dId && !mergedDeletedSet.has(String(dId))) {
          mergedDeletedSet.add(String(dId));
          deletedGrew = true;
        }
      }
    }

    const localTs = isColdLocal ? 0 : new Date(localDb.lastUpdated || 0).getTime();
    let maxCloudTs = cloudMeta
      ? new Date(cloudMeta._updatedAt || cloudMeta.lastUpdated || 0).getTime()
      : 0;

    if (Array.isArray(cloudActivities)) {
      for (const act of cloudActivities) {
        const ts = new Date((act as any)._updatedAt || (act as any).updatedAt || (act as any).createdAt || act.date || 0).getTime();
        if (ts > maxCloudTs) maxCloudTs = ts;
      }
    }

    const hasCloudActivities = Array.isArray(cloudActivities) && cloudActivities.length > 0;
    const hasAuthoritativeMeta = Boolean(cloudMeta && (cloudMeta._updatedAt || cloudMeta.lastUpdated));

    if ((hasCloudActivities || hasAuthoritativeMeta) && (isColdLocal || maxCloudTs > localTs || deletedGrew)) {
      const localProofMap = new Map<
        string,
        { proofDocumentUrl?: string; proofAttachment?: ActivityItem['proofAttachment'] }
      >();
      for (const localAct of localDb.activities || []) {
        if (localAct?.id) {
          localProofMap.set(localAct.id, {
            proofDocumentUrl: localAct.proofDocumentUrl,
            proofAttachment: localAct.proofAttachment,
          });
        }
      }
      const cleaned = (cloudActivities || [])
        .filter((a) => a && a.id && !mergedDeletedSet.has(a.id))
        .map((a) => {
          const localProof = localProofMap.get(a.id);
          const merged: ActivityItem = {
            ...a,
            proofDocumentUrl: a.proofDocumentUrl || localProof?.proofDocumentUrl,
            proofAttachment: a.proofAttachment || localProof?.proofAttachment,
          };
          return sanitizeActivityMedia(merged, cleanTenant);
        })
        .sort((a, b) => new Date(b.date || (b as any).createdAt || 0).getTime() - new Date(a.date || (a as any).createdAt || 0).getTime());
      const reconciledDb: ActivitiesDatabase = {
        ...localDb,
        activities: cleaned,
        deletedActivityIds: Array.from(mergedDeletedSet),
        lastUpdated: maxCloudTs > 0 ? new Date(maxCloudTs).toISOString() : new Date().toISOString(),
      };
      saveActivitiesDatabase(reconciledDb, cleanTenant, false, false);
      return applyServerExpenseReconciliation(reconciledDb, cleanTenant);
    }
    if (deletedGrew) {
      const filteredLocal: ActivitiesDatabase = {
        ...localDb,
        activities: (localDb.activities || []).filter((a) => a && a.id && !mergedDeletedSet.has(a.id)),
        deletedActivityIds: Array.from(mergedDeletedSet),
      };
      saveActivitiesDatabase(filteredLocal, cleanTenant, false, false);
      return applyServerExpenseReconciliation(filteredLocal, cleanTenant);
    }
    } catch {}

    return applyServerExpenseReconciliation(freshLocal, cleanTenant);
  });
}

function sendJson(res: ServerResponse, statusCode: number, data: any, req?: IncomingMessage) {
  sendSecureJson(req, res, statusCode, stripSecretsDeep(data));
}

function validateEmbeddedMediaUrl(rawUrl: any): string | null {
  if (typeof rawUrl !== 'string' || !rawUrl.startsWith('data:')) return null;
  const commaIdx = rawUrl.indexOf(',');
  if (commaIdx === -1) return 'صيغة الملف المرفق غير صالحة.';
  const header = rawUrl.slice(0, commaIdx);
  const b64 = rawUrl.slice(commaIdx + 1);
  const mimeMatch = header.match(/^data:([^;]+);base64$/i);
  if (!mimeMatch || !b64) return 'صيغة البيانات Base64 غير صالحة.';
  const buf = Buffer.from(b64, 'base64');
  const check = validateSafeUploadedBuffer(buf, mimeMatch[1], '', { allowVideo: false });
  if (!check.ok) return check.error;
  return null;
}

export async function handleActivitiesApi(
  req: IncomingMessage,
  res: ServerResponse,
  url: string
): Promise<boolean> {
  if (!url.startsWith('/api/activities')) {
    return false;
  }

  if (req.method === 'OPTIONS') {
    applyCorsAndSecurityHeaders(req, res, { isApi: true });
    res.statusCode = 204;
    res.end();
    return true;
  }

  let parsedUrl: URL;
  try {
    parsedUrl = new URL(url, `http://${req.headers.host || 'localhost'}`);
  } catch {
    parsedUrl = new URL('http://localhost' + url);
  }
  const headerTenant = (req.headers['x-tenant-id'] as string | undefined)?.trim();
  const queryTenant = parsedUrl.searchParams.get('tenantId')?.trim();
  const tenantId = normalizeTenantId(headerTenant || queryTenant);

  const cleanPath = url.split('?')[0];

  const forceCloud = parsedUrl.searchParams.get('force') === 'true';

  // 1. GET /api/activities (Public showcase for association portal; proof documents redacted for non-authorized callers)
  if (req.method === 'GET' && cleanPath === '/api/activities') {
    const verifiedViewer = verifyTenantProofAccessCaller(req, tenantId);
    const effectiveForce = shouldAllowForceReconcile(
      `activities:${tenantId}`,
      forceCloud,
      Boolean(verifiedViewer),
      15_000
    );
    const db = await reconcileActivitiesFromCloudFirestore(tenantId, effectiveForce);
    if (!verifiedViewer) {
      const cacheKey = `activities:pub:${tenantId}:${db.lastUpdated || '0'}:${db.activities.length}:${(db.deletedActivityIds || []).length}`;
      return sendCachedPublicJson(
        req,
        res,
        cacheKey,
        () =>
          stripSecretsDeep({
            success: true,
            tenantId,
            activities: db.activities.map(redactActivityProof),
            deletedActivityIds: db.deletedActivityIds || [],
            proofAccessGranted: false,
            referenceVersionId: db.referenceVersionId,
            referencePublishedAt: db.referencePublishedAt,
            referencePublishedBy: db.referencePublishedBy,
            lastUpdated: db.lastUpdated,
          }),
        20_000
      );
    }
    sendJson(
      res,
      200,
      {
        success: true,
        tenantId,
        activities: db.activities,
        deletedActivityIds: db.deletedActivityIds || [],
        proofAccessGranted: true,
        referenceVersionId: db.referenceVersionId,
        referencePublishedAt: db.referencePublishedAt,
        referencePublishedBy: db.referencePublishedBy,
        lastUpdated: db.lastUpdated,
      },
      req
    );
    return true;
  }

  // 1b. GET /api/activities/:id/proof (Restricted proof document preview/download for active members & authorized admins only)
  const proofPathMatch = cleanPath.match(/^\/api\/activities\/([^/]+)\/proof$/);
  if (req.method === 'GET' && proofPathMatch) {
    const caller = requireTenantMemberOrAdmin(req, res, tenantId);
    if (!caller) return true;

    const activityId = decodeURIComponent(proofPathMatch[1]);
    const db = await reconcileActivitiesFromCloudFirestore(tenantId, forceCloud);
    const act = db.activities.find((a) => a && a.id === activityId);
    if (!act) {
      sendJson(res, 404, { success: false, error: 'النشاط غير موجود.' }, req);
      return true;
    }

    const proofUrl = String(act.proofAttachment?.url || act.proofDocumentUrl || '').trim();
    if (!proofUrl) {
      sendJson(res, 404, { success: false, error: 'لا توجد وثيقة إثبات مرفقة لهذا النشاط.' }, req);
      return true;
    }

    const wantsDownload =
      parsedUrl.searchParams.get('download') === '1' ||
      parsedUrl.searchParams.get('download') === 'true';
    const disposition: 'inline' | 'attachment' = wantsDownload ? 'attachment' : 'inline';
    const attachmentName = String(act.proofAttachment?.name || '').trim();

    const localFilename = extractImageFilenameFromUrl(proofUrl);
    if (localFilename) {
      const filePath = resolveContainedPath(IMAGES_DIR, localFilename);
      if (!filePath) {
        sendJson(res, 400, { success: false, error: 'مسار الوثيقة غير صالح.' }, req);
        return true;
      }
      const safeFilename = path.basename(filePath);
      if (PROOF_FORBIDDEN_EXT_REGEX.test(safeFilename)) {
        sendJson(res, 403, { success: false, error: 'نوع الملف غير مسموح به.' }, req);
        return true;
      }

      if (!fs.existsSync(filePath)) {
        const restored = await restoreFileFromCloudFirestore(safeFilename, IMAGES_DIR);
        if (!restored || !fs.existsSync(filePath)) {
          sendJson(res, 404, { success: false, error: 'تعذر العثور على ملف وثيقة الإثبات على الخادم.' }, req);
          return true;
        }
      }

      try {
        const stat = fs.statSync(filePath);
        const ext = path.extname(safeFilename);
        const mime = getProofMimeFromExt(ext, act.proofAttachment?.type);
        res.statusCode = 200;
        applyCorsAndSecurityHeaders(req, res, { isBinaryAsset: true });
        res.setHeader('Content-Type', mime);
        res.setHeader('Content-Length', stat.size);
        res.setHeader('Cache-Control', 'private, no-store, must-revalidate');
        res.setHeader('Pragma', 'no-cache');
        res.setHeader(
          'Content-Disposition',
          buildSafeContentDisposition(disposition, attachmentName || safeFilename, ext)
        );
        fs.createReadStream(filePath).pipe(res);
        return true;
      } catch {
        sendJson(res, 500, { success: false, error: 'تعذر قراءة ملف وثيقة الإثبات.' }, req);
        return true;
      }
    }

    if (proofUrl.startsWith('data:')) {
      const commaIdx = proofUrl.indexOf(',');
      const header = commaIdx !== -1 ? proofUrl.slice(0, commaIdx) : '';
      const b64 = commaIdx !== -1 ? proofUrl.slice(commaIdx + 1) : '';
      const mimeMatch = header.match(/^data:([^;]+);base64$/i);
      if (!mimeMatch || !b64) {
        sendJson(res, 400, { success: false, error: 'صيغة وثيقة الإثبات غير صالحة.' }, req);
        return true;
      }
      const buffer = Buffer.from(b64, 'base64');
      const check = validateSafeUploadedBuffer(buffer, mimeMatch[1], attachmentName, { allowVideo: false });
      if (!check.ok || !check.mime) {
        sendJson(res, 400, { success: false, error: check.error || 'ملف وثيقة الإثبات غير آمن.' }, req);
        return true;
      }
      res.statusCode = 200;
      applyCorsAndSecurityHeaders(req, res, { isBinaryAsset: true });
      res.setHeader('Content-Type', check.mime);
      res.setHeader('Content-Length', buffer.length);
      res.setHeader('Cache-Control', 'private, no-store, must-revalidate');
      res.setHeader('Pragma', 'no-cache');
      res.setHeader(
        'Content-Disposition',
        buildSafeContentDisposition(disposition, attachmentName, check.ext || '')
      );
      res.end(buffer);
      return true;
    }

    if (proofUrl.startsWith('https://') || proofUrl.startsWith('http://')) {
      sendJson(
        res,
        200,
        {
          success: true,
          externalUrl: proofUrl,
          fileName: attachmentName || 'proof-document',
          mimeType: act.proofAttachment?.type || '',
        },
        req
      );
      return true;
    }

    sendJson(res, 404, { success: false, error: 'رابط وثيقة الإثبات غير مدعوم.' }, req);
    return true;
  }

  // 2. POST /api/activities/sync or PUT /api/activities
  if (
    (req.method === 'POST' && cleanPath === '/api/activities/sync') ||
    (req.method === 'PUT' && cleanPath === '/api/activities') ||
    (req.method === 'POST' && cleanPath === '/api/activities')
  ) {
    if (!resolveVerifiedCaller(req)) {
      sendJson(res, 401, { success: false, error: 'غير مصرح: يلزم تسجيل الدخول كمسؤول للوصول إلى هذا الإجراء.' }, req);
      return true;
    }
    try {
      const body = await readLargeJsonBody(req);
      const targetTenant = normalizeTenantId(body.tenantId || tenantId);
      const caller = requireTenantAdmin(req, res, targetTenant, {
        section: 'activities',
        action: body.activity && !Array.isArray(body.activities) ? 'canAdd' : 'canEdit',
        allowPlatformSubAdminPermission: 'content_manage',
      });
      if (!caller) return true;
      if (caller.role === 'master_super_admin' || caller.role === 'platform_sub_admin') {
        authorizeSuperAdminCloudContextForCurrentRequest();
      }
      authorizeTenantCloudContextForCurrentRequest(targetTenant);

      const targetDb = await reconcileActivitiesFromCloudFirestore(targetTenant, false);

      // Single activity create/upsert support
      if (body.activity && typeof body.activity === 'object' && !Array.isArray(body.activities)) {
        const mediaErr =
          validateEmbeddedMediaUrl(body.activity.coverImage) ||
          validateEmbeddedMediaUrl(body.activity.proofDocumentUrl) ||
          (Array.isArray(body.activity.galleryImages)
            ? body.activity.galleryImages.map(validateEmbeddedMediaUrl).find(Boolean) || null
            : null);
        if (mediaErr) {
          sendJson(res, 400, { success: false, error: mediaErr }, req);
          return true;
        }

        const nowIso = new Date().toISOString();
        const incomingAct = sanitizeActivityMedia({ ...body.activity, updatedAt: nowIso } as ActivityItem, targetTenant);
        if (!incomingAct.id) {
          incomingAct.id = `act-${Date.now()}`;
        }
        const idx = targetDb.activities.findIndex((a) => a.id === incomingAct.id);
        if (idx >= 0) {
          const prev = targetDb.activities[idx];
          targetDb.activities[idx] = {
            ...prev,
            ...incomingAct,
            coverImage: incomingAct.coverImage !== undefined ? incomingAct.coverImage : prev.coverImage,
            galleryImages: incomingAct.galleryImages !== undefined ? incomingAct.galleryImages : prev.galleryImages,
            videoUrl: incomingAct.videoUrl !== undefined ? incomingAct.videoUrl : prev.videoUrl,
            videoMetadata: incomingAct.videoMetadata !== undefined ? incomingAct.videoMetadata : prev.videoMetadata,
            proofDocumentUrl: incomingAct.proofDocumentUrl !== undefined ? incomingAct.proofDocumentUrl : prev.proofDocumentUrl,
            proofAttachment: incomingAct.proofAttachment !== undefined ? incomingAct.proofAttachment : prev.proofAttachment,
            updatedAt: nowIso,
          } as ActivityItem;
        } else {
          targetDb.activities.unshift(incomingAct);
        }
        targetDb.lastUpdated = nowIso;
        const savedDb = await persistActivitiesDatabaseAndCloud(targetDb, targetTenant, [], false);

        sendJson(
          res,
          200,
          {
            success: true,
            cloudPersisted: savedDb.cloudPersisted,
            tenantId: targetTenant,
            activity: savedDb.activities.find((a) => a.id === incomingAct.id) || incomingAct,
            activities: savedDb.activities,
            lastUpdated: savedDb.lastUpdated,
          },
          req
        );
        return true;
      }

      if (!Array.isArray(body.activities)) {
        sendJson(res, 400, { success: false, error: 'Invalid activities array' }, req);
        return true;
      }

      const deletedSet = new Set<string>(Array.isArray(targetDb.deletedActivityIds) ? targetDb.deletedActivityIds : []);
      if (Array.isArray(body.deletedActivityIds)) {
        for (const dId of body.deletedActivityIds) {
          if (dId) deletedSet.add(String(dId));
        }
      }
      targetDb.deletedActivityIds = Array.from(deletedSet);

      const prevById = new Map(targetDb.activities.map((a) => [a.id, a]));
      const nowIso = new Date().toISOString();
      targetDb.activities = body.activities
        .filter((a: ActivityItem) => a && a.id && !deletedSet.has(a.id))
        .map((a: ActivityItem) => {
          const sanitized = sanitizeActivityMedia(
            { ...a, updatedAt: (a as any)?.updatedAt || nowIso } as ActivityItem,
            targetTenant
          );
          const prev = prevById.get(sanitized.id);
          if (!prev) return sanitized;
          return {
            ...prev,
            ...sanitized,
            financialOperationId:
              sanitized.financialOperationId !== undefined
                ? sanitized.financialOperationId
                : prev.financialOperationId,
            spentAmountZeroExplicit:
              sanitized.spentAmountZeroExplicit !== undefined
                ? sanitized.spentAmountZeroExplicit
                : prev.spentAmountZeroExplicit,
            coverImage: sanitized.coverImage !== undefined ? sanitized.coverImage : prev.coverImage,
            galleryImages: sanitized.galleryImages !== undefined ? sanitized.galleryImages : prev.galleryImages,
            videoUrl: sanitized.videoUrl !== undefined ? sanitized.videoUrl : prev.videoUrl,
            videoMetadata: sanitized.videoMetadata !== undefined ? sanitized.videoMetadata : prev.videoMetadata,
            proofDocumentUrl: sanitized.proofDocumentUrl !== undefined ? sanitized.proofDocumentUrl : prev.proofDocumentUrl,
            proofAttachment: sanitized.proofAttachment !== undefined ? sanitized.proofAttachment : prev.proofAttachment,
          };
        });
      targetDb.lastUpdated = nowIso;
      if (body.referenceVersionId) {
        targetDb.referenceVersionId = body.referenceVersionId;
      }
      if (body.referencePublishedBy) {
        targetDb.referencePublishedBy = body.referencePublishedBy;
      }

      const savedDb = await persistActivitiesDatabaseAndCloud(targetDb, targetTenant, targetDb.deletedActivityIds, true);

      sendJson(
        res,
        200,
        {
          success: true,
          cloudPersisted: savedDb.cloudPersisted,
          tenantId: targetTenant,
          activities: savedDb.activities,
          lastUpdated: savedDb.lastUpdated,
        },
        req
      );
      return true;
    } catch (err: any) {
      sendJson(
        res,
        err?.statusCode || 500,
        { success: false, cloudPersisted: false, error: err?.message || 'Failed to sync activities' },
        req
      );
      return true;
    }
  }

  // 3. POST /api/activities/publish-reference
  if (req.method === 'POST' && cleanPath === '/api/activities/publish-reference') {
    const caller = requireTenantAdmin(req, res, 'tenant_nour', {
      section: 'activities',
      action: 'canEdit',
      allowPlatformSubAdminPermission: 'content_manage',
    });
    if (!caller) return true;

    try {
      const body = await readLargeJsonBody(req);
      const masterDb = await reconcileActivitiesFromCloudFirestore('tenant_nour', true);
      if (Array.isArray(body.activities)) {
        masterDb.activities = body.activities.map((a: ActivityItem) => sanitizeActivityMedia(a, 'tenant_nour'));
      }
      const nextNum =
        (parseInt((masterDb.referenceVersionId || 'v1.0.0').replace(/[^0-9]/g, ''), 10) || 100) + 1;
      const major = Math.floor(nextNum / 100);
      const minor = Math.floor((nextNum % 100) / 10);
      const patch = nextNum % 10;

      masterDb.referenceVersionId = body.versionId || `v${major}.${minor}.${patch}`;
      masterDb.referencePublishedAt = new Date().toISOString();
      masterDb.referencePublishedBy =
        caller.displayName || body.publishedBy || 'إدارة جمعية النور للتنمية والتضامن (النموذج المعتمد)';
      masterDb.lastUpdated = new Date().toISOString();

      const savedMaster = await persistActivitiesDatabaseAndCloud(masterDb, 'tenant_nour', [], true);

      sendJson(
        res,
        200,
        {
          success: true,
          cloudPersisted: savedMaster.cloudPersisted,
          referenceVersionId: savedMaster.referenceVersionId,
          referencePublishedAt: savedMaster.referencePublishedAt,
          referencePublishedBy: savedMaster.referencePublishedBy,
          activitiesCount: savedMaster.activities.length,
        },
        req
      );
      return true;
    } catch (err: any) {
      sendJson(
        res,
        err?.statusCode || 500,
        { success: false, cloudPersisted: false, error: err?.message || 'Failed to publish reference' },
        req
      );
      return true;
    }
  }

  // 3b. POST / PATCH / PUT /api/activities/:id/status -> Toggle show/hide visibility permanently
  const statusPathMatch = cleanPath.match(/^\/api\/activities\/([^/]+)\/status$/);
  if ((req.method === 'POST' || req.method === 'PATCH' || req.method === 'PUT') && statusPathMatch) {
    if (!resolveVerifiedCaller(req)) {
      sendJson(res, 401, { success: false, error: 'غير مصرح: يلزم تسجيل الدخول كمسؤول.' }, req);
      return true;
    }
    try {
      const activityId = decodeURIComponent(statusPathMatch[1]);
      const body = await readLargeJsonBody(req);
      const targetTenant = normalizeTenantId(body.tenantId || tenantId);
      const caller = requireTenantAdmin(req, res, targetTenant, {
        section: 'activities',
        action: 'canEdit',
        allowPlatformSubAdminPermission: 'content_manage',
      });
      if (!caller) return true;

      const targetDb = await reconcileActivitiesFromCloudFirestore(targetTenant, false);
      const actIndex = targetDb.activities.findIndex((a) => a.id === activityId);

      if (actIndex === -1) {
        sendJson(res, 404, { success: false, error: 'Activity not found' }, req);
        return true;
      }

      const currentAct = targetDb.activities[actIndex];
      const nextIsActive =
        typeof body.isActive === 'boolean'
          ? body.isActive
          : body.isActive === 'false'
          ? false
          : body.isActive === 'true'
          ? true
          : !(currentAct.isActive !== false && (currentAct as any).isActive !== 'false');

      const nowIso = new Date().toISOString();
      targetDb.activities[actIndex] = {
        ...currentAct,
        isActive: nextIsActive,
        updatedAt: nowIso,
      } as ActivityItem;
      targetDb.lastUpdated = nowIso;
      const savedDb = await persistActivitiesDatabaseAndCloud(targetDb, targetTenant, [], true);

      sendJson(
        res,
        200,
        {
          success: true,
          cloudPersisted: savedDb.cloudPersisted,
          tenantId: targetTenant,
          activityId,
          isActive: nextIsActive,
          activity: savedDb.activities[actIndex],
          activities: savedDb.activities,
          lastUpdated: savedDb.lastUpdated,
        },
        req
      );
      return true;
    } catch (err: any) {
      sendJson(
        res,
        err?.statusCode || 500,
        { success: false, cloudPersisted: false, error: err?.message || 'Failed to update activity visibility status' },
        req
      );
      return true;
    }
  }

  // 4. POST /api/activities/:id/gallery -> Append additional gallery images to an existing activity
  const galleryPathMatch = cleanPath.match(/^\/api\/activities\/([^/]+)\/gallery$/);
  if (req.method === 'POST' && galleryPathMatch) {
    if (!resolveVerifiedCaller(req)) {
      sendJson(res, 401, { success: false, error: 'غير مصرح: يلزم تسجيل الدخول كمسؤول.' }, req);
      return true;
    }
    try {
      const activityId = decodeURIComponent(galleryPathMatch[1]);
      const body = await readLargeJsonBody(req);
      const targetTenant = normalizeTenantId(body.tenantId || tenantId);
      const caller = requireTenantAdmin(req, res, targetTenant, {
        section: 'activities',
        action: 'canEdit',
        allowPlatformSubAdminPermission: 'content_manage',
      });
      if (!caller) return true;

      const targetDb = await reconcileActivitiesFromCloudFirestore(targetTenant, false);
      const actIndex = targetDb.activities.findIndex((a) => a.id === activityId);

      if (actIndex === -1) {
        sendJson(res, 404, { success: false, error: 'Activity not found' }, req);
        return true;
      }

      const incomingImagesRaw: string[] = Array.isArray(body.images)
        ? body.images
        : Array.isArray(body.galleryImages)
        ? body.galleryImages
        : typeof body.imageUrl === 'string'
        ? [body.imageUrl]
        : [];

      const invalidMediaErr = incomingImagesRaw.map(validateEmbeddedMediaUrl).find(Boolean);
      if (invalidMediaErr) {
        sendJson(res, 400, { success: false, error: invalidMediaErr }, req);
        return true;
      }

      const sanitizedNewImages = incomingImagesRaw
        .filter((img) => typeof img === 'string' && img.trim().length > 0)
        .map((img) => (img.startsWith('data:') ? offloadBase64ToDisk(img, 'activity_gallery') : img))
        .filter(Boolean);

      const existingGallery = Array.isArray(targetDb.activities[actIndex].galleryImages)
        ? [...targetDb.activities[actIndex].galleryImages!]
        : [];

      // Append new images while preserving all existing images in order
      const mergedGallery = [...existingGallery];
      for (const img of sanitizedNewImages) {
        if (!mergedGallery.includes(img)) {
          mergedGallery.push(img);
        }
      }

      const currentCover = targetDb.activities[actIndex].coverImage;
      const updatedCover = currentCover || (mergedGallery.length > 0 ? mergedGallery[0] : '');
      const nowIso = new Date().toISOString();

      targetDb.activities[actIndex] = {
        ...targetDb.activities[actIndex],
        coverImage: updatedCover,
        galleryImages: mergedGallery,
        updatedAt: nowIso,
      } as ActivityItem;
      targetDb.lastUpdated = nowIso;
      const savedDb = await persistActivitiesDatabaseAndCloud(targetDb, targetTenant, [], true);

      sendJson(
        res,
        200,
        {
          success: true,
          cloudPersisted: savedDb.cloudPersisted,
          tenantId: targetTenant,
          activityId,
          galleryImages: mergedGallery,
          activity: savedDb.activities[actIndex],
          activities: savedDb.activities,
          lastUpdated: savedDb.lastUpdated,
        },
        req
      );
      return true;
    } catch (err: any) {
      sendJson(
        res,
        err?.statusCode || 500,
        { success: false, cloudPersisted: false, error: err?.message || 'Failed to append gallery images' },
        req
      );
      return true;
    }
  }

  // 4b. DELETE /api/activities/:id/gallery -> Delete ALL or SINGLE gallery image for an activity
  if (req.method === 'DELETE' && galleryPathMatch) {
    if (!resolveVerifiedCaller(req)) {
      sendJson(res, 401, { success: false, error: 'غير مصرح: يلزم تسجيل الدخول كمسؤول.' }, req);
      return true;
    }
    const activityId = decodeURIComponent(galleryPathMatch[1]);
    let body: any = {};
    try {
      body = await readLargeJsonBody(req);
    } catch {
      body = {};
    }
    const targetTenant = normalizeTenantId(body?.tenantId || tenantId);
    const caller = requireTenantAdmin(req, res, targetTenant, {
      section: 'activities',
      action: 'canEdit',
      allowPlatformSubAdminPermission: 'content_manage',
    });
    if (!caller) return true;

    const targetDb = await reconcileActivitiesFromCloudFirestore(targetTenant, false);
    const actIndex = targetDb.activities.findIndex((a) => a.id === activityId);

    if (actIndex === -1) {
      sendJson(res, 404, { success: false, error: 'Activity not found' }, req);
      return true;
    }

    const isDeleteAll =
      parsedUrl.searchParams.get('all') === 'true' ||
      body?.all === true;

    const nowIso = new Date().toISOString();

    if (!isDeleteAll && (typeof body?.index === 'number' || typeof body?.imageUrl === 'string')) {
      const currentGallery = Array.isArray(targetDb.activities[actIndex].galleryImages)
        ? [...targetDb.activities[actIndex].galleryImages!]
        : [];
      const targetIndex = typeof body.index === 'number' ? body.index : -1;
      const targetUrl = typeof body.imageUrl === 'string' ? body.imageUrl : undefined;

      const updatedGallery = currentGallery.filter((img, idx) => {
        if (targetUrl) return img !== targetUrl;
        return idx !== targetIndex;
      });

      const removedPhotoUrl = targetUrl || (targetIndex >= 0 ? currentGallery[targetIndex] : undefined);
      let updatedCover = targetDb.activities[actIndex].coverImage;
      if (
        (targetUrl && updatedCover === targetUrl) ||
        (targetIndex >= 0 && currentGallery[targetIndex] && updatedCover === currentGallery[targetIndex])
      ) {
        updatedCover = updatedGallery.length > 0 ? updatedGallery[0] : '';
      }

      targetDb.activities[actIndex] = {
        ...targetDb.activities[actIndex],
        coverImage: updatedCover,
        galleryImages: updatedGallery,
        updatedAt: nowIso,
      } as ActivityItem;
      targetDb.lastUpdated = nowIso;
      try {
        const savedDb = await persistActivitiesDatabaseAndCloud(targetDb, targetTenant, [], true);
        if (removedPhotoUrl) {
          await deleteMediaUrlsFromServerAndCloud([removedPhotoUrl], targetTenant).catch(() => {});
        }
        sendJson(
          res,
          200,
          {
            success: true,
            cloudPersisted: savedDb.cloudPersisted,
            activityId,
            galleryImages: updatedGallery,
            activity: savedDb.activities[actIndex],
          },
          req
        );
      } catch (err: any) {
        sendJson(
          res,
          err?.statusCode || 500,
          { success: false, cloudPersisted: false, error: err?.message || 'تعذر حفظ حذف الصورة في قاعدة البيانات السحابية.' },
          req
        );
      }
      return true;
    }

    const allGalleryToDelete = Array.isArray(targetDb.activities[actIndex].galleryImages)
      ? [...targetDb.activities[actIndex].galleryImages!]
      : [];
    targetDb.activities[actIndex] = {
      ...targetDb.activities[actIndex],
      galleryImages: [],
      updatedAt: nowIso,
    } as ActivityItem;
    targetDb.lastUpdated = nowIso;
    try {
      const savedDb = await persistActivitiesDatabaseAndCloud(targetDb, targetTenant, [], true);
      if (allGalleryToDelete.length > 0) {
        await deleteMediaUrlsFromServerAndCloud(allGalleryToDelete, targetTenant).catch(() => {});
      }
      sendJson(
        res,
        200,
        {
          success: true,
          cloudPersisted: savedDb.cloudPersisted,
          activityId,
          galleryImages: [],
          activity: savedDb.activities[actIndex],
        },
        req
      );
    } catch (err: any) {
      sendJson(
        res,
        err?.statusCode || 500,
        { success: false, cloudPersisted: false, error: err?.message || 'تعذر حفظ مسح المعرض في قاعدة البيانات السحابية.' },
        req
      );
    }
    return true;
  }

  // 5. DELETE /api/activities/:id/gallery/:index -> Delete a SINGLE gallery image
  const deleteSingleMatch = cleanPath.match(/^\/api\/activities\/([^/]+)\/gallery\/(\d+)$/);
  if (req.method === 'DELETE' && deleteSingleMatch) {
    const caller = requireTenantAdmin(req, res, tenantId, {
      section: 'activities',
      action: 'canDelete',
      allowPlatformSubAdminPermission: 'content_manage',
    });
    if (!caller) return true;

    const activityId = decodeURIComponent(deleteSingleMatch[1]);
    const targetIndex = parseInt(deleteSingleMatch[2], 10);
    const db = await reconcileActivitiesFromCloudFirestore(tenantId, false);

    const actIndex = db.activities.findIndex((a) => a.id === activityId);
    if (actIndex === -1) {
      sendJson(res, 404, { success: false, error: 'Activity not found' }, req);
      return true;
    }

    const currentGallery = Array.isArray(db.activities[actIndex].galleryImages)
      ? [...db.activities[actIndex].galleryImages!]
      : [];

    if (targetIndex < 0 || targetIndex >= currentGallery.length) {
      sendJson(res, 400, { success: false, error: 'Invalid gallery image index' }, req);
      return true;
    }

    const removedUrl = currentGallery[targetIndex];
    const updatedGallery = currentGallery.filter((_, idx) => idx !== targetIndex);

    let updatedCover = db.activities[actIndex].coverImage;
    if (updatedCover === removedUrl) {
      updatedCover = updatedGallery.length > 0 ? updatedGallery[0] : '';
    }

    const nowIso = new Date().toISOString();
    db.activities[actIndex] = {
      ...db.activities[actIndex],
      coverImage: updatedCover,
      galleryImages: updatedGallery,
      updatedAt: nowIso,
    } as ActivityItem;
    db.lastUpdated = nowIso;
    try {
      const savedDb = await persistActivitiesDatabaseAndCloud(db, tenantId, [], true);
      if (removedUrl) {
        await deleteMediaUrlsFromServerAndCloud([removedUrl], tenantId).catch(() => {});
      }
      sendJson(
        res,
        200,
        {
          success: true,
          cloudPersisted: savedDb.cloudPersisted,
          activityId,
          removedIndex: targetIndex,
          removedUrl,
          galleryImages: updatedGallery,
          activity: savedDb.activities[actIndex],
        },
        req
      );
    } catch (err: any) {
      sendJson(
        res,
        err?.statusCode || 500,
        { success: false, cloudPersisted: false, error: err?.message || 'تعذر حفظ حذف الصورة في قاعدة البيانات السحابية.' },
        req
      );
    }
    return true;
  }

  // 6. DELETE /api/activities/:id -> Immediately & permanently delete an activity from Firestore + disk (O(1))
  const deleteActivityMatch = cleanPath.match(/^\/api\/activities\/([^/]+)$/);
  if (req.method === 'DELETE' && deleteActivityMatch) {
    const activityId = decodeURIComponent(deleteActivityMatch[1]);
    if (activityId === 'sync' || activityId === 'publish-reference') {
      return false;
    }

    const caller = requireTenantAdmin(req, res, tenantId, {
      section: 'activities',
      action: 'canDelete',
      allowPlatformSubAdminPermission: 'content_manage',
    });
    if (!caller) return true;

    if (caller.role === 'master_super_admin' || caller.role === 'platform_sub_admin') {
      authorizeSuperAdminCloudContextForCurrentRequest();
    }
    authorizeTenantCloudContextForCurrentRequest(tenantId);

    const prevDb = loadActivitiesDatabase(tenantId);
    const db: ActivitiesDatabase = {
      ...prevDb,
      activities: Array.isArray(prevDb.activities) ? [...prevDb.activities] : [],
      deletedActivityIds: Array.isArray(prevDb.deletedActivityIds) ? [...prevDb.deletedActivityIds] : [],
    };
    const deletedSet = new Set<string>(db.deletedActivityIds || []);
    deletedSet.add(activityId);
    const nextDeletedActivityIds = Array.from(deletedSet);

    const actIndex = db.activities.findIndex((a) => a.id === activityId);
    const deletedActivity = actIndex !== -1 ? db.activities[actIndex] : undefined;
    const mediaUrlsToDelete: Array<string | undefined> = deletedActivity
      ? [
          deletedActivity.coverImage,
          ...(Array.isArray(deletedActivity.galleryImages) ? deletedActivity.galleryImages : []),
          deletedActivity.videoUrl,
          deletedActivity.videoMetadata?.thumbnailUrl,
          deletedActivity.proofDocumentUrl,
          deletedActivity.proofAttachment?.url,
        ]
      : [];

    const nowIso = new Date().toISOString();
    const nextDb: ActivitiesDatabase = {
      ...db,
      activities: db.activities.filter((a) => a && a.id && !deletedSet.has(a.id)),
      deletedActivityIds: nextDeletedActivityIds,
      lastUpdated: nowIso,
    };

    try {
      // Direct O(1) Firestore deletion + tombstone metadata update in parallel (no slow full-collection scan)
      const primaryDocId = `${tenantId}_${activityId}`.replace(/[^a-zA-Z0-9_.-]/g, '_').slice(0, 160);
      const legacyPortalDocId =
        tenantId === 'tenant_nour'
          ? `portal_${activityId}`.replace(/[^a-zA-Z0-9_.-]/g, '_').slice(0, 160)
          : null;

      const cloudTasks: Promise<boolean>[] = [
        deleteDocFromFirebaseServer('activities', primaryDocId, tenantId).catch(() => false),
        saveDocToFirebaseServer('settings', `${tenantId}_activities_meta`, {
          tenantId,
          lastUpdated: nowIso,
          _updatedAt: nowIso,
          count: nextDb.activities.length,
          deletedActivityIds: nextDeletedActivityIds,
        }).catch(() => false),
      ];
      if (legacyPortalDocId && legacyPortalDocId !== primaryDocId) {
        cloudTasks.push(
          deleteDocFromFirebaseServer('activities', legacyPortalDocId, tenantId).catch(() => true)
        );
      }

      const [docDeletedOk, metaSavedOk] = await Promise.all(cloudTasks);
      const cloudPersisted = Boolean(docDeletedOk && metaSavedOk);

      if (!cloudPersisted && hasTenantCloudWriteCapability(tenantId)) {
        sendJson(
          res,
          502,
          {
            success: false,
            cloudPersisted: false,
            error: 'تعذر حذف النشاط من قاعدة البيانات السحابية (Firebase Firestore). يرجى المحاولة مرة أخرى.',
          },
          req
        );
        return true;
      }

      // Commit atomically to disk and invalidate caches ONLY after cloud deletion is verified
      saveActivitiesDatabase(nextDb, tenantId, false, false);
      activitiesCloudReconcileCache.set(tenantId, Date.now());

      // Clean up orphaned media files in the background without blocking deletion latency
      if (mediaUrlsToDelete.filter(Boolean).length > 0) {
        deleteMediaUrlsFromServerAndCloud(mediaUrlsToDelete, tenantId).catch(() => {});
      }

      sendJson(
        res,
        200,
        {
          success: true,
          cloudPersisted,
          deletedId: activityId,
          ...(deletedActivity ? { deletedActivity } : {}),
          activities: nextDb.activities,
          deletedActivityIds: nextDeletedActivityIds,
          lastUpdated: nextDb.lastUpdated,
          message: 'تم حذف النشاط وملفاته نهائيًا من قاعدة البيانات بنجاح.',
        },
        req
      );
    } catch (err: any) {
      sendJson(
        res,
        err?.statusCode || 500,
        {
          success: false,
          cloudPersisted: false,
          error: err?.message || 'فشل حذف النشاط من قاعدة البيانات على الخادم.',
        },
        req
      );
    }
    return true;
  }

  return false;
}
