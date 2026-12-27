import type { IncomingMessage, ServerResponse } from 'http';
import fs from 'fs';
import path from 'path';
import type { TutorialVideo } from '../types';
import {
  initialTutorialVideos,
  initialMainPortalWatchVideos,
  MAIN_PORTAL_WATCH_VIDEOS_SCOPE,
} from '../initialTutorials';
import {
  DATA_DIR as DB_DIR,
  COLD_EPOCH_ISO,
  ensureStorageDirectories,
  readJsonFileSync,
  readLargeJsonBody,
  writeJsonFileAtomicSync,
} from './storageEngine';
import {
  getDocFromFirebaseServer,
  saveDocToFirebaseServer,
} from './firebaseServerStorage';
import {
  sendSecureJson,
  requirePlatformAdmin,
} from './securityMiddleware';

export { initialTutorialVideos, initialMainPortalWatchVideos, MAIN_PORTAL_WATCH_VIDEOS_SCOPE };

function sanitizeTutorialMediaUrl(raw?: string): string {
  const val = String(raw || '').trim();
  if (!val) return '';
  if (val.startsWith('/api/') || val.startsWith('/')) {
    return val;
  }
  try {
    const parsed = new URL(val);
    if (parsed.protocol === 'https:' || parsed.protocol === 'http:') {
      return val;
    }
  } catch {}
  return '';
}

interface TutorialsDatabase {
  version: number;
  tenantId?: string;
  tutorials: TutorialVideo[];
  lastUpdated: string;
  isCustomized?: boolean;
}

ensureStorageDirectories();

// In-memory cache per tenant/scope for fast access
const inMemoryTutorialsDbMap = new Map<string, TutorialsDatabase>();

function getCleanTenantId(tenantId?: string): string {
  const clean = (tenantId || 'tenant_nour').replace(/[^a-zA-Z0-9_\-]/g, '').trim();
  return clean || 'tenant_nour';
}

function isMainPortalWatchScope(tenantId?: string): boolean {
  return getCleanTenantId(tenantId) === MAIN_PORTAL_WATCH_VIDEOS_SCOPE;
}

function getDbFile(tenantId?: string): string {
  const clean = getCleanTenantId(tenantId);
  if (clean === MAIN_PORTAL_WATCH_VIDEOS_SCOPE) {
    return path.join(DB_DIR, 'main_portal_watch_videos_database.json');
  }
  if (clean === 'tenant_nour' || clean === 'portal') {
    return path.join(DB_DIR, 'tutorials_database.json');
  }
  return path.join(DB_DIR, `tutorials_database_${clean}.json`);
}

function getTenantIdFromRequest(req: IncomingMessage, parsedUrl?: URL): string {
  const hTenant = (req.headers['x-tenant-id'] as string | undefined)?.trim();
  if (hTenant) return hTenant;
  if (parsedUrl) {
    const qTenant = parsedUrl.searchParams.get('tenantId')?.trim();
    if (qTenant) return qTenant;
  }
  return 'tenant_nour';
}

const tutorialsCloudReconcileTs = new Map<string, number>();
const TUTORIALS_RECONCILE_TTL_MS = 5 * 60_000;

function getFirestoreDocIdForTutorials(tenantId?: string): string {
  return isMainPortalWatchScope(tenantId) ? 'main_portal_watch_videos' : 'platform_tutorials';
}

function loadDatabase(tenantId?: string): TutorialsDatabase {
  const cleanTenant = getCleanTenantId(tenantId);

  if (isMainPortalWatchScope(cleanTenant)) {
    const watchDbFile = getDbFile(MAIN_PORTAL_WATCH_VIDEOS_SCOPE);
    try {
      const parsed = readJsonFileSync<TutorialsDatabase | null>(watchDbFile, null);
      if (parsed && Array.isArray(parsed.tutorials)) {
        const dbObj: TutorialsDatabase = {
          version: parsed.version || 1,
          tenantId: MAIN_PORTAL_WATCH_VIDEOS_SCOPE,
          tutorials: parsed.tutorials,
          lastUpdated: parsed.lastUpdated || COLD_EPOCH_ISO,
          isCustomized: parsed.isCustomized === true,
        };
        inMemoryTutorialsDbMap.set(MAIN_PORTAL_WATCH_VIDEOS_SCOPE, dbObj);
        return dbObj;
      }
    } catch (err) {
      console.error(`[TutorialsAPI] Failed reading watch videos db file ${watchDbFile}:`, err);
    }

    const cachedWatch = inMemoryTutorialsDbMap.get(MAIN_PORTAL_WATCH_VIDEOS_SCOPE);
    if (cachedWatch) return cachedWatch;

    const freshWatchDb: TutorialsDatabase = {
      version: 1,
      tenantId: MAIN_PORTAL_WATCH_VIDEOS_SCOPE,
      tutorials: JSON.parse(JSON.stringify(initialMainPortalWatchVideos)),
      lastUpdated: COLD_EPOCH_ISO,
      isCustomized: false,
    };

    try {
      writeJsonFileAtomicSync(watchDbFile, freshWatchDb, 'tutorial_thumb');
      inMemoryTutorialsDbMap.set(MAIN_PORTAL_WATCH_VIDEOS_SCOPE, freshWatchDb);
    } catch {}
    return freshWatchDb;
  }

  const masterFile = getDbFile('tenant_nour');
  const dbFile = getDbFile(cleanTenant);

  try {
    const parsedMaster = readJsonFileSync<TutorialsDatabase | null>(masterFile, null);
    if (parsedMaster && Array.isArray(parsedMaster.tutorials)) {
      const dbObj: TutorialsDatabase = {
        version: parsedMaster.version || 1,
        tenantId: cleanTenant,
        tutorials: parsedMaster.tutorials,
        lastUpdated: parsedMaster.lastUpdated || COLD_EPOCH_ISO,
        isCustomized: parsedMaster.isCustomized === true,
      };
      inMemoryTutorialsDbMap.set(cleanTenant, dbObj);
      return dbObj;
    }
    const parsedTenant = readJsonFileSync<TutorialsDatabase | null>(dbFile, null);
    if (parsedTenant && Array.isArray(parsedTenant.tutorials)) {
      inMemoryTutorialsDbMap.set(cleanTenant, parsedTenant);
      return parsedTenant;
    }
  } catch (err) {
    console.error(`[TutorialsAPI] Failed reading db file ${dbFile}:`, err);
  }

  const cached = inMemoryTutorialsDbMap.get(cleanTenant);
  if (cached) return cached;

  const freshDb: TutorialsDatabase = {
    version: 1,
    tenantId: cleanTenant,
    tutorials: JSON.parse(JSON.stringify(initialTutorialVideos)),
    lastUpdated: COLD_EPOCH_ISO,
    isCustomized: false,
  };

  try {
    writeJsonFileAtomicSync(masterFile, freshDb, 'tutorial_thumb');
    inMemoryTutorialsDbMap.set(cleanTenant, freshDb);
  } catch {}
  return freshDb;
}

async function reconcileTutorialsFromCloudFirestore(
  tenantId?: string,
  force = false
): Promise<TutorialsDatabase> {
  const cleanTenant = getCleanTenantId(tenantId);
  const localDb = loadDatabase(cleanTenant);
  const docId = getFirestoreDocIdForTutorials(cleanTenant);
  const isColdLocal = !localDb.isCustomized || localDb.lastUpdated === COLD_EPOCH_ISO;
  const lastCheck = tutorialsCloudReconcileTs.get(docId) || 0;
  if (!force && !isColdLocal && Date.now() - lastCheck < TUTORIALS_RECONCILE_TTL_MS) {
    return localDb;
  }
  tutorialsCloudReconcileTs.set(docId, Date.now());

  try {
    const cloudDoc = await getDocFromFirebaseServer<any>('portal_settings', docId);
    if (cloudDoc && Array.isArray(cloudDoc.tutorials)) {
      const cloudTs = Date.parse(String(cloudDoc.lastUpdated || cloudDoc._updatedAt || cloudDoc.updatedAt || '')) || 0;
      const localTs = isColdLocal ? 0 : Date.parse(String(localDb.lastUpdated || '')) || 0;
      const cloudCustomized = cloudDoc.isCustomized === true || cloudTs > 0;
      if ((isColdLocal && cloudCustomized) || cloudTs > localTs) {
        const reconciled: TutorialsDatabase = {
          version: Math.max((localDb.version || 1) + 1, Number(cloudDoc.version) || 1),
          tenantId: cleanTenant,
          tutorials: cloudDoc.tutorials,
          lastUpdated: cloudDoc.lastUpdated || cloudDoc._updatedAt || cloudDoc.updatedAt || new Date().toISOString(),
          isCustomized: true,
        };
        saveDatabase(reconciled, cleanTenant, reconciled.lastUpdated);
        return reconciled;
      }
    }
  } catch (err) {
    console.warn('[TutorialsAPI] Cloud Firestore reconcile notice:', err);
  }

  return localDb;
}

async function persistTutorialsToCloudFirestore(
  db: TutorialsDatabase,
  tenantId?: string
): Promise<boolean> {
  const docId = getFirestoreDocIdForTutorials(tenantId);
  const ok = await saveDocToFirebaseServer('portal_settings', docId, {
    id: docId,
    tutorials: db.tutorials,
    version: db.version || 1,
    lastUpdated: db.lastUpdated,
    _updatedAt: db.lastUpdated,
    isCustomized: true,
  }).catch(() => false);
  tutorialsCloudReconcileTs.set(docId, Date.now());
  return ok;
}

function saveDatabase(db: TutorialsDatabase, tenantId?: string, explicitLastUpdated?: string): boolean {
  const cleanTenant = getCleanTenantId(tenantId);
  const dbFile = getDbFile(cleanTenant);

  try {
    db.lastUpdated = explicitLastUpdated || new Date().toISOString();
    db.isCustomized = true;
    const sanitizedDb = writeJsonFileAtomicSync(dbFile, db, 'tutorial_thumb');
    db.tutorials = sanitizedDb.tutorials;
    inMemoryTutorialsDbMap.set(cleanTenant, sanitizedDb);

    if (isMainPortalWatchScope(cleanTenant)) {
      return true;
    }

    const masterFile = getDbFile('tenant_nour');
    if (dbFile !== masterFile) {
      const masterDb: TutorialsDatabase = {
        version: (sanitizedDb.version || 1) + 1,
        tenantId: 'tenant_nour',
        tutorials: JSON.parse(JSON.stringify(sanitizedDb.tutorials)),
        lastUpdated: sanitizedDb.lastUpdated,
        isCustomized: true,
      };
      writeJsonFileAtomicSync(masterFile, masterDb, 'tutorial_thumb');
      inMemoryTutorialsDbMap.set('tenant_nour', masterDb);
      inMemoryTutorialsDbMap.set('portal', masterDb);
    }

    try {
      if (fs.existsSync(DB_DIR)) {
        const files = fs.readdirSync(DB_DIR);
        for (const file of files) {
          if (
            file.startsWith('tutorials_database_') &&
            file.endsWith('.json') &&
            !file.includes(MAIN_PORTAL_WATCH_VIDEOS_SCOPE)
          ) {
            const otherTenantPath = path.join(DB_DIR, file);
            const otherTenantMatch = file.match(/^tutorials_database_(.+)\.json$/);
            const otherTenantId = otherTenantMatch ? otherTenantMatch[1] : '';
            if (otherTenantId === MAIN_PORTAL_WATCH_VIDEOS_SCOPE) continue;
            const syncedDb: TutorialsDatabase = {
              version: (sanitizedDb.version || 1) + 1,
              tenantId: otherTenantId || cleanTenant,
              tutorials: JSON.parse(JSON.stringify(sanitizedDb.tutorials)),
              lastUpdated: sanitizedDb.lastUpdated,
              isCustomized: true,
            };
            writeJsonFileAtomicSync(otherTenantPath, syncedDb, 'tutorial_thumb');
            if (otherTenantId) {
              inMemoryTutorialsDbMap.set(otherTenantId, syncedDb);
            }
          }
        }
      }
      for (const [key] of inMemoryTutorialsDbMap.entries()) {
        if (key !== cleanTenant && key !== MAIN_PORTAL_WATCH_VIDEOS_SCOPE) {
          inMemoryTutorialsDbMap.set(key, {
            version: (sanitizedDb.version || 1) + 1,
            tenantId: key,
            tutorials: JSON.parse(JSON.stringify(sanitizedDb.tutorials)),
            lastUpdated: sanitizedDb.lastUpdated,
            isCustomized: true,
          });
        }
      }
    } catch (propagateErr) {
      console.warn('[TutorialsAPI] Could not propagate global tutorials to tenants:', propagateErr);
    }

    return true;
  } catch (err) {
    console.error(`[TutorialsAPI] Error writing db file ${dbFile}:`, err);
    return false;
  }
}

function readBody(req: IncomingMessage): Promise<any> {
  return readLargeJsonBody(req);
}

function sendJson(res: ServerResponse, statusCode: number, data: any, req?: IncomingMessage) {
  sendSecureJson(req, res, statusCode, data);
}

/**
 * Tutorials API Request Handler
 */
export async function handleTutorialsApi(
  req: IncomingMessage,
  res: ServerResponse,
  _url?: string
): Promise<boolean> {
  const url = req.url || '';
  if (!url.startsWith('/api/tutorials')) {
    return false;
  }

  // Handle CORS Preflight
  if (req.method === 'OPTIONS') {
    sendJson(res, 204, {}, req);
    return true;
  }

  const parsedUrl = new URL(url, 'http://localhost');
  const pathname = parsedUrl.pathname;
  const tenantId = getTenantIdFromRequest(req, parsedUrl);

  // 1. GET /api/tutorials -> List all tutorials (Available for viewing to all associations and visitors)
  if (pathname === '/api/tutorials' && req.method === 'GET') {
    const forceCloud = parsedUrl.searchParams.get('force') === 'true';
    const db = await reconcileTutorialsFromCloudFirestore(tenantId, forceCloud);
    sendJson(res, 200, {
      success: true,
      tutorials: db.tutorials,
      tenantId: db.tenantId || tenantId,
      lastUpdated: db.lastUpdated,
      isCustomized: Boolean(db.isCustomized),
    }, req);
    return true;
  }

  // 1b. PUT or POST /api/tutorials/sync (or /api/tutorials/save-all) -> Bulk save & verify all tutorials
  if (
    (pathname === '/api/tutorials/sync' || pathname === '/api/tutorials/save-all') &&
    (req.method === 'PUT' || req.method === 'POST')
  ) {
    const caller = requirePlatformAdmin(req, res, 'content_manage');
    if (!caller) return true;

    try {
      const body = await readBody(req);
      if (!body || !Array.isArray(body.tutorials)) {
        sendJson(res, 400, {
          success: false,
          error: 'بيانات قائمة الفيديوهات غير صالحة للحفظ.',
        }, req);
        return true;
      }

      const currentDb = loadDatabase(tenantId);
      const seenIds = new Set<string>();
      const normalizedTutorials: TutorialVideo[] = [];

      body.tutorials.forEach((rawItem: any, idx: number) => {
        if (!rawItem || typeof rawItem !== 'object') return;
        const title = String(rawItem.title || '').trim();
        const videoUrl = sanitizeTutorialMediaUrl(rawItem.videoUrl);
        if (!title || !videoUrl) return;

        const id = String(rawItem.id || `tut-${Date.now()}-${idx}`).trim();
        if (seenIds.has(id)) return;
        seenIds.add(id);

        const rawThumbInput =
          typeof rawItem.thumbnailUrl === 'string' && rawItem.thumbnailUrl.trim() !== ''
            ? rawItem.thumbnailUrl
            : typeof rawItem.coverImage === 'string' && rawItem.coverImage.trim() !== ''
            ? rawItem.coverImage
            : '';
        const cleanThumbRaw = rawThumbInput ? sanitizeTutorialMediaUrl(rawThumbInput) : '';
        const cleanThumb = cleanThumbRaw || undefined;

        normalizedTutorials.push({
          id,
          title,
          description: rawItem.description !== undefined ? String(rawItem.description || '').trim() : '',
          sourceType: rawItem.sourceType === 'upload' ? 'upload' : 'url',
          videoUrl,
          originalFilename: rawItem.originalFilename ? String(rawItem.originalFilename) : undefined,
          fileSize: rawItem.fileSize ? Number(rawItem.fileSize) : undefined,
          duration: rawItem.duration ? String(rawItem.duration).trim() : undefined,
          thumbnailUrl: cleanThumb,
          aspectRatio:
            rawItem.aspectRatio === 'portrait' || rawItem.aspectRatio === 'landscape' || rawItem.aspectRatio === 'auto'
              ? rawItem.aspectRatio
              : undefined,
          createdAt: rawItem.createdAt || new Date().toISOString(),
          updatedAt: rawItem.updatedAt || new Date().toISOString(),
          tenantId: getCleanTenantId(tenantId),
          addedBy: caller.displayName || 'أدمن المنصة الرئيسية',
          order: idx + 1,
        });
      });

      const updatedDb: TutorialsDatabase = {
        version: (currentDb.version || 1) + 1,
        tenantId: getCleanTenantId(tenantId),
        tutorials: normalizedTutorials,
        lastUpdated: body.lastUpdated || new Date().toISOString(),
        isCustomized: true,
      };

      const savedOk = saveDatabase(updatedDb, tenantId, updatedDb.lastUpdated);
      if (!savedOk) {
        sendJson(res, 500, {
          success: false,
          error: 'تعذر كتابة التعديلات في قاعدة البيانات الدائمة.',
        }, req);
        return true;
      }

      const verifiedDb = loadDatabase(tenantId);
      const cloudPersisted = await persistTutorialsToCloudFirestore(verifiedDb, tenantId);

      sendJson(res, 200, {
        success: true,
        cloudPersisted,
        message: 'تم حفظ التعديلات بنجاح',
        tutorials: verifiedDb.tutorials,
        lastUpdated: verifiedDb.lastUpdated,
        isCustomized: true,
      }, req);
      return true;
    } catch (err: any) {
      console.error('[TutorialsAPI] Error syncing tutorials:', err);
      sendJson(res, 500, {
        success: false,
        error: 'حدث خطأ أثناء حفظ التعديلات في قاعدة البيانات.',
      }, req);
      return true;
    }
  }

  // 2. POST /api/tutorials -> Add a new tutorial video (Platform Admin ONLY)
  if (pathname === '/api/tutorials' && req.method === 'POST') {
    const caller = requirePlatformAdmin(req, res, 'content_manage');
    if (!caller) return true;

    try {
      const body = await readBody(req);
      const title = (body.title || '').trim();
      const rawVideoUrl = (body.videoUrl || '').trim();
      const videoUrl = sanitizeTutorialMediaUrl(rawVideoUrl);
      const sourceType = body.sourceType === 'upload' ? 'upload' : 'url';

      if (!title) {
        sendJson(res, 400, {
          success: false,
          error: 'حقل عنوان الفيديو إلزامي ولا يمكن تركه فارغاً.',
        }, req);
        return true;
      }

      if (!videoUrl) {
        sendJson(res, 400, {
          success: false,
          error: 'يرجى إدخال رابط فيديو صالح (HTTP/HTTPS أو مسار منصة آمن) أو رفع ملف فيديو.',
        }, req);
        return true;
      }

      const db = loadDatabase(tenantId);
      const rawThumbInput =
        typeof body.thumbnailUrl === 'string' && body.thumbnailUrl.trim() !== ''
          ? body.thumbnailUrl
          : typeof body.coverImage === 'string' && body.coverImage.trim() !== ''
          ? body.coverImage
          : '';
      const cleanThumbRaw = rawThumbInput ? sanitizeTutorialMediaUrl(rawThumbInput) : '';
      const cleanThumbnail = cleanThumbRaw || undefined;

      const newTutorial: TutorialVideo = {
        id: body.id && String(body.id).trim() ? String(body.id).trim() : `tut-${Date.now()}-${Math.random().toString(36).substring(2, 7)}`,
        title,
        description: (body.description || '').trim(),
        sourceType,
        videoUrl,
        originalFilename: body.originalFilename || undefined,
        fileSize: body.fileSize ? Number(body.fileSize) : undefined,
        duration: body.duration ? String(body.duration).trim() : undefined,
        thumbnailUrl: cleanThumbnail,
        aspectRatio: body.aspectRatio || undefined,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
        tenantId: getCleanTenantId(tenantId),
        addedBy: caller.displayName || 'أدمن المنصة الرئيسية',
        order: 1,
      };

      db.tutorials = [newTutorial, ...db.tutorials.filter((t) => t.id !== newTutorial.id)];
      db.tutorials.forEach((item, idx) => {
        item.order = idx + 1;
      });

      const savedOk = saveDatabase(db, tenantId);
      if (!savedOk) {
        sendJson(res, 500, {
          success: false,
          error: 'تعذر كتابة بيانات الفيديو في قاعدة البيانات الدائمة.',
        }, req);
        return true;
      }

      const verifiedDb = loadDatabase(tenantId);
      const cloudPersisted = await persistTutorialsToCloudFirestore(verifiedDb, tenantId);
      const persistedNew = verifiedDb.tutorials.find((t) => t.id === newTutorial.id) || newTutorial;

      sendJson(res, 201, {
        success: true,
        cloudPersisted,
        message: 'تمت إضافة فيديو الشرح التعليمي بنجاح وحفظه بشكل دائم.',
        tutorial: persistedNew,
        tutorials: verifiedDb.tutorials,
        lastUpdated: verifiedDb.lastUpdated,
      }, req);
      return true;
    } catch (err: any) {
      console.error('[TutorialsAPI] Error creating tutorial:', err);
      sendJson(res, 500, {
        success: false,
        error: 'حدث خطأ أثناء حفظ الفيديو التعليمي.',
      }, req);
      return true;
    }
  }

  // 2b. PUT /api/tutorials/reorder -> Reorder all tutorials (Platform Admin ONLY)
  if (pathname === '/api/tutorials/reorder' && req.method === 'PUT') {
    const caller = requirePlatformAdmin(req, res, 'content_manage');
    if (!caller) return true;

    try {
      const body = await readBody(req);
      const orderedIds: string[] = Array.isArray(body.orderedIds) ? body.orderedIds : [];
      if (!orderedIds.length) {
        sendJson(res, 400, {
          success: false,
          error: 'قائمة ترتيب الفيديوهات مطلوبة.',
        }, req);
        return true;
      }

      const db = loadDatabase(tenantId);
      const idMap = new Map(db.tutorials.map((t) => [t.id, t]));
      const newTutorialsList: TutorialVideo[] = [];

      orderedIds.forEach((id, idx) => {
        const item = idMap.get(id);
        if (item) {
          newTutorialsList.push({
            ...item,
            order: idx + 1,
            updatedAt: new Date().toISOString(),
          });
          idMap.delete(id);
        }
      });

      idMap.forEach((remaining) => {
        newTutorialsList.push({
          ...remaining,
          order: newTutorialsList.length + 1,
        });
      });

      db.tutorials = newTutorialsList;
      const savedOk = saveDatabase(db, tenantId);
      if (!savedOk) {
        sendJson(res, 500, {
          success: false,
          error: 'تعذر حفظ ترتيب الفيديوهات في قاعدة البيانات.',
        }, req);
        return true;
      }

      const verifiedDb = loadDatabase(tenantId);
      const cloudPersisted = await persistTutorialsToCloudFirestore(verifiedDb, tenantId);
      sendJson(res, 200, {
        success: true,
        cloudPersisted,
        message: 'تم تحديث ترتيب فيديوهات الشرح بنجاح.',
        tutorials: verifiedDb.tutorials,
        lastUpdated: verifiedDb.lastUpdated,
      }, req);
      return true;
    } catch (err: any) {
      console.error('[TutorialsAPI] Error reordering tutorials:', err);
      sendJson(res, 500, {
        success: false,
        error: 'حدث خطأ أثناء إعادة ترتيب الفيديوهات.',
      }, req);
      return true;
    }
  }

  // 3. PUT /api/tutorials/:id -> Edit an existing tutorial video in-place (Platform Admin ONLY)
  const putMatch = pathname.match(/^\/api\/tutorials\/([^/]+)$/);
  if (putMatch && putMatch[1] !== 'reorder' && putMatch[1] !== 'sync' && putMatch[1] !== 'save-all' && (req.method === 'PUT' || req.method === 'PATCH')) {
    const caller = requirePlatformAdmin(req, res, 'content_manage');
    if (!caller) return true;

    const videoId = decodeURIComponent(putMatch[1]).trim();
    try {
      const body = await readBody(req);
      const title = body.title !== undefined ? (body.title || '').trim() : undefined;
      const rawVideoUrl = body.videoUrl !== undefined ? (body.videoUrl || '').trim() : undefined;
      const videoUrl = rawVideoUrl !== undefined ? sanitizeTutorialMediaUrl(rawVideoUrl) : undefined;

      if (title !== undefined && !title) {
        sendJson(res, 400, {
          success: false,
          error: 'حقل عنوان الفيديو إلزامي ولا يمكن تركه فارغاً.',
        }, req);
        return true;
      }

      if (rawVideoUrl !== undefined && !videoUrl) {
        sendJson(res, 400, {
          success: false,
          error: 'حقل رابط الفيديو غير صالح أو فارغ (يُسمح فقط بروابط HTTP/HTTPS أو مسارات آمنة).',
        }, req);
        return true;
      }

      const db = loadDatabase(tenantId);
      const index = db.tutorials.findIndex((t) => t.id === videoId);

      if (index === -1) {
        sendJson(res, 404, {
          success: false,
          error: `فيديو الشرح بالمعرف «${videoId}» غير موجود في قاعدة البيانات.`,
        }, req);
        return true;
      }

      const current = db.tutorials[index];
      const incomingThumbField =
        body.thumbnailUrl !== undefined
          ? body.thumbnailUrl
          : body.coverImage !== undefined
          ? body.coverImage
          : undefined;
      const resolvedThumbnailUrl =
        incomingThumbField !== undefined
          ? (typeof incomingThumbField === 'string' && incomingThumbField.trim() !== ''
              ? sanitizeTutorialMediaUrl(incomingThumbField) || undefined
              : undefined)
          : current.thumbnailUrl;

      const resolvedDuration =
        body.duration !== undefined
          ? (typeof body.duration === 'string' && body.duration.trim() !== ''
              ? body.duration.trim()
              : undefined)
          : current.duration;

      const updated: TutorialVideo = {
        ...current,
        id: current.id,
        title: title !== undefined ? title : current.title,
        description: body.description !== undefined ? (body.description || '').trim() : current.description,
        sourceType: body.sourceType ? (body.sourceType === 'upload' ? 'upload' : 'url') : current.sourceType,
        videoUrl: videoUrl !== undefined && videoUrl !== '' ? videoUrl : current.videoUrl,
        originalFilename: body.originalFilename !== undefined ? body.originalFilename : current.originalFilename,
        fileSize: body.fileSize !== undefined ? Number(body.fileSize) : current.fileSize,
        duration: resolvedDuration,
        thumbnailUrl: resolvedThumbnailUrl,
        aspectRatio: body.aspectRatio !== undefined ? body.aspectRatio : current.aspectRatio,
        updatedAt: new Date().toISOString(),
      };

      db.tutorials[index] = updated;
      const seenIds = new Set<string>();
      db.tutorials = db.tutorials.filter((item) => {
        if (seenIds.has(item.id)) return false;
        seenIds.add(item.id);
        return true;
      });

      const savedOk = saveDatabase(db, tenantId);
      if (!savedOk) {
        sendJson(res, 500, {
          success: false,
          error: 'تعذر حفظ التعديلات في قاعدة البيانات الدائمة.',
        }, req);
        return true;
      }

      const verifiedDb = loadDatabase(tenantId);
      const cloudPersisted = await persistTutorialsToCloudFirestore(verifiedDb, tenantId);
      const persistedTutorial = verifiedDb.tutorials.find((t) => t.id === videoId) || updated;

      sendJson(res, 200, {
        success: true,
        cloudPersisted,
        message: 'تم حفظ التعديلات بنجاح',
        tutorial: persistedTutorial,
        tutorials: verifiedDb.tutorials,
        lastUpdated: verifiedDb.lastUpdated,
        isCustomized: true,
      }, req);
      return true;
    } catch (err: any) {
      console.error('[TutorialsAPI] Error updating tutorial:', err);
      sendJson(res, 500, {
        success: false,
        error: 'حدث خطأ أثناء تعديل الفيديو.',
      }, req);
      return true;
    }
  }

  // 4. DELETE /api/tutorials/:id -> Delete a tutorial video (Platform Admin ONLY)
  const deleteMatch = pathname.match(/^\/api\/tutorials\/([^/]+)$/);
  if (deleteMatch && req.method === 'DELETE') {
    const caller = requirePlatformAdmin(req, res, 'content_manage');
    if (!caller) return true;

    const videoId = decodeURIComponent(deleteMatch[1]).trim();
    try {
      const db = loadDatabase(tenantId);
      const index = db.tutorials.findIndex((t) => t.id === videoId);

      if (index === -1) {
        saveDatabase(db, tenantId);
        const verifiedDb = loadDatabase(tenantId);
        sendJson(res, 200, {
          success: true,
          message: 'تم حذف فيديو الشرح التعليمي بنجاح من قاعدة البيانات.',
          id: videoId,
          tutorials: verifiedDb.tutorials,
          lastUpdated: verifiedDb.lastUpdated,
          isCustomized: true,
        }, req);
        return true;
      }

      const removed = db.tutorials.splice(index, 1)[0];
      db.tutorials.forEach((item, idx) => {
        item.order = idx + 1;
      });
      saveDatabase(db, tenantId);
      const verifiedDb = loadDatabase(tenantId);
      const cloudPersisted = await persistTutorialsToCloudFirestore(verifiedDb, tenantId);

      sendJson(res, 200, {
        success: true,
        cloudPersisted,
        message: 'تم حذف فيديو الشرح التعليمي بنجاح من قاعدة البيانات.',
        id: videoId,
        title: removed.title,
        tutorials: verifiedDb.tutorials,
        lastUpdated: verifiedDb.lastUpdated,
        isCustomized: true,
      }, req);
      return true;
    } catch (err: any) {
      console.error('[TutorialsAPI] Error deleting tutorial:', err);
      sendJson(res, 500, {
        success: false,
        error: 'حدث خطأ أثناء حذف الفيديو.',
      }, req);
      return true;
    }
  }

  sendJson(res, 404, {
    success: false,
    error: 'مسار إدارة الفيديوهات التعليمية غير موجود.',
  }, req);
  return true;
}
