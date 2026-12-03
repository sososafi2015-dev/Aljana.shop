import type { IncomingMessage, ServerResponse } from 'http';
import path from 'path';
import { initialSubAdmins } from '../initialData';
import type { SubAdmin } from '../types';
import {
  DATA_DIR,
  ensureStorageDirectories,
  readJsonFileSync,
  readLargeJsonBody,
  writeJsonFileAtomicSync,
  normalizeTenantId,
} from './storageEngine';
import {
  syncTenantCollectionToFirebaseServer,
  listCollectionFromFirebaseServer,
  deleteDocFromFirebaseServer,
} from './firebaseServerStorage';
import { readTenantRecordsFromDisk, writeTenantRecordsToDisk } from './tenantRecordsApiHandler';
import {
  sendSecureJson,
  requireTenantAdmin,
  stripSecretsDeep,
} from './securityMiddleware';
import { hashPasswordScrypt } from './authCrypto';

interface SubAdminsDatabase {
  subAdmins: SubAdmin[];
  deletedSubAdminIds?: string[];
  lastUpdated: string;
}

const DB_FILE = path.join(DATA_DIR, 'subadmins_database.json');

function syncSubAdminsToTenantRecordOnDisk(subAdmins: SubAdmin[], tenantId: string = 'tenant_nour', deletedIds: string[] = []): void {
  try {
    const cleanTenant = normalizeTenantId(tenantId);
    const rec = readTenantRecordsFromDisk(cleanTenant);
    const delSet = new Set(deletedIds);
    const tenantSubs = subAdmins.filter(
      (s) => s && s.id && !delSet.has(s.id) && (!s.tenantId || normalizeTenantId(s.tenantId) === cleanTenant)
    );
    const existingSubs = Array.isArray(rec.subAdmins) ? rec.subAdmins : [];
    const map = new Map<string, SubAdmin>();
    for (const ex of existingSubs) {
      if (ex && ex.id && !delSet.has(ex.id)) {
        map.set(ex.id, ex);
      }
    }
    for (const s of tenantSubs) {
      if (s && s.id && !delSet.has(s.id)) {
        const prev = map.get(s.id);
        map.set(s.id, prev ? { ...prev, ...s } : s);
      }
    }
    rec.subAdmins = Array.from(map.values());
    writeTenantRecordsToDisk(rec, cleanTenant, false);
  } catch (err) {
    console.warn('[subAdminsApiHandler] Could not sync subAdmins to tenant record:', err);
  }
}

export function loadSubAdminsDatabase(): SubAdminsDatabase {
  ensureStorageDirectories();
  const parsed = readJsonFileSync<SubAdminsDatabase | null>(DB_FILE, null);
  const deletedIds = Array.isArray(parsed?.deletedSubAdminIds) ? parsed!.deletedSubAdminIds! : [];
  const delSet = new Set(deletedIds);

  const map = new Map<string, SubAdmin>();
  let changed = false;

  // 1. Seed with initialSubAdmins (unless explicitly deleted)
  for (const seed of Array.isArray(initialSubAdmins) ? initialSubAdmins : []) {
    if (seed && seed.id && !delSet.has(seed.id)) {
      map.set(seed.id, { ...seed, tenantId: seed.tenantId || 'tenant_nour' });
    }
  }

  // 2. Merge from tenant_nour records on disk if any
  try {
    const nourRec = readTenantRecordsFromDisk('tenant_nour');
    if (Array.isArray(nourRec.subAdmins)) {
      for (const s of nourRec.subAdmins) {
        if (s && s.id && !delSet.has(s.id)) {
          const prev = map.get(s.id);
          map.set(s.id, prev ? { ...prev, ...s } : { ...s, tenantId: s.tenantId || 'tenant_nour' });
        }
      }
    }
  } catch {}

  // 3. Merge from subadmins_database.json
  if (parsed && typeof parsed === 'object' && Array.isArray(parsed.subAdmins)) {
    for (const adm of parsed.subAdmins) {
      if (!adm || !adm.id || delSet.has(adm.id)) continue;
      let enriched = { ...adm, tenantId: adm.tenantId || 'tenant_nour' };
      if (!enriched.username) {
        const found = initialSubAdmins.find((i) => i.id === adm.id);
        if (found?.username) {
          enriched = { ...enriched, username: found.username };
          changed = true;
        }
      }
      const prev = map.get(enriched.id);
      map.set(enriched.id, prev ? { ...prev, ...enriched } : enriched);
    }
    const mergedList = Array.from(map.values());
    if (changed || mergedList.length !== parsed.subAdmins.length) {
      const updatedDb: SubAdminsDatabase = {
        subAdmins: mergedList,
        deletedSubAdminIds: deletedIds,
        lastUpdated: new Date().toISOString(),
      };
      writeJsonFileAtomicSync(DB_FILE, updatedDb);
      syncSubAdminsToTenantRecordOnDisk(mergedList, 'tenant_nour', deletedIds);
      return updatedDb;
    }
    return {
      subAdmins: mergedList,
      deletedSubAdminIds: deletedIds,
      lastUpdated: parsed.lastUpdated || new Date().toISOString(),
    };
  }

  const seeded: SubAdminsDatabase = {
    subAdmins: Array.from(map.values()),
    deletedSubAdminIds: deletedIds,
    lastUpdated: new Date().toISOString(),
  };

  saveSubAdminsDatabase(seeded);
  syncSubAdminsToTenantRecordOnDisk(seeded.subAdmins, 'tenant_nour', deletedIds);
  return seeded;
}

export function saveSubAdminsDatabase(db: SubAdminsDatabase): boolean {
  return Boolean(writeJsonFileAtomicSync(DB_FILE, db));
}

let firestoreHydrationPromise: Promise<SubAdmin[]> | null = null;
export async function hydrateSubAdminsFromFirestore(): Promise<SubAdmin[]> {
  if (firestoreHydrationPromise) return firestoreHydrationPromise;
  firestoreHydrationPromise = (async () => {
    try {
      const db = loadSubAdminsDatabase();
      const delSet = new Set(db.deletedSubAdminIds || []);
      const cloudDocs = await listCollectionFromFirebaseServer<SubAdmin>('sub_admins');
      if (!Array.isArray(cloudDocs) || cloudDocs.length === 0) {
        return db.subAdmins;
      }
      const map = new Map<string, SubAdmin>();
      for (const local of db.subAdmins) {
        if (local && local.id && !delSet.has(local.id)) {
          map.set(local.id, local);
        }
      }
      let addedOrUpdated = false;
      const touchedTenants = new Set<string>(['tenant_nour']);
      for (const docItem of cloudDocs) {
        if (!docItem || !docItem.id || delSet.has(docItem.id)) continue;
        const cleanTenant = normalizeTenantId(docItem.tenantId || docItem.associationId || 'tenant_nour');
        touchedTenants.add(cleanTenant);
        const existing = map.get(docItem.id);
        if (!existing) {
          map.set(docItem.id, { ...docItem, tenantId: cleanTenant });
          addedOrUpdated = true;
        } else if (!existing.username && docItem.username) {
          map.set(docItem.id, { ...existing, ...docItem, tenantId: cleanTenant });
          addedOrUpdated = true;
        }
      }
      const finalSubs = Array.from(map.values());
      if (addedOrUpdated) {
        db.subAdmins = finalSubs;
        db.lastUpdated = new Date().toISOString();
        saveSubAdminsDatabase(db);
        for (const tId of touchedTenants) {
          syncSubAdminsToTenantRecordOnDisk(finalSubs, tId, db.deletedSubAdminIds || []);
        }
      }
      return finalSubs;
    } catch (err) {
      console.warn('[subAdminsApiHandler] hydrateSubAdminsFromFirestore warning:', err);
      return loadSubAdminsDatabase().subAdmins;
    } finally {
      setTimeout(() => {
        firestoreHydrationPromise = null;
      }, 5000);
    }
  })();
  return firestoreHydrationPromise;
}

// Hydrate from Cloud Firestore on server startup
setTimeout(() => {
  hydrateSubAdminsFromFirestore().catch(() => {});
}, 1000);

function readBody(req: IncomingMessage): Promise<any> {
  return readLargeJsonBody(req);
}

function sendJson(res: ServerResponse, statusCode: number, data: any, req?: IncomingMessage) {
  sendSecureJson(req, res, statusCode, data);
}

export async function handleSubAdminsApi(req: IncomingMessage, res: ServerResponse): Promise<boolean> {
  const url = req.url || '';
  if (!url.startsWith('/api/subadmins')) {
    return false;
  }

  // Handle CORS preflight
  if (req.method === 'OPTIONS') {
    sendJson(res, 204, {}, req);
    return true;
  }

  const db = loadSubAdminsDatabase();
  const parsedUrl = new URL(url, 'http://localhost:3000');
  const pathname = parsedUrl.pathname;
  const reqTenantId = normalizeTenantId(
    (req.headers['x-tenant-id'] as string) ||
      parsedUrl.searchParams.get('tenantId') ||
      'tenant_nour'
  );

  // 1. GET /api/subadmins - Require authenticated Tenant Admin (or authorized SubAdmin/Master) & return sanitized tenant-scoped list
  if (req.method === 'GET' && (pathname === '/api/subadmins' || pathname === '/api/subadmins/')) {
    const caller = requireTenantAdmin(req, res, reqTenantId, {
      section: 'subAdmins',
      action: 'canView',
    });
    if (!caller) return true;

    await hydrateSubAdminsFromFirestore().catch(() => {});
    const freshDb = loadSubAdminsDatabase();
    const scoped = freshDb.subAdmins.filter(
      (s) => normalizeTenantId(s.tenantId || s.associationId || 'tenant_nour') === reqTenantId
    );
    sendJson(res, 200, {
      success: true,
      subAdmins: stripSecretsDeep(scoped),
      lastUpdated: freshDb.lastUpdated,
    }, req);
    return true;
  }

  // 2. POST /api/subadmins/sync - Non-destructive bulk synchronization
  if (req.method === 'POST' && pathname === '/api/subadmins/sync') {
    const caller = requireTenantAdmin(req, res, reqTenantId, {
      section: 'subAdmins',
      action: 'canEdit',
    });
    if (!caller) return true;

    try {
      const body = await readBody(req);
      const targetTenant = normalizeTenantId(body?.tenantId || reqTenantId);
      if (caller.role !== 'master_super_admin' && caller.role !== 'platform_sub_admin' && caller.tenantId !== targetTenant) {
        sendJson(res, 403, { success: false, error: 'ممنوع: غير مصرح بمزامنة مشرفي جمعية أخرى.' }, req);
        return true;
      }

      const incomingList = Array.isArray(body) ? body : body.subAdmins;
      if (!Array.isArray(incomingList)) {
        sendJson(res, 400, { success: false, error: 'قائمة حسابات الأدمن غير صالحة' }, req);
        return true;
      }

      const delSet = new Set(db.deletedSubAdminIds || []);
      const map = new Map<string, SubAdmin>();

      for (const existing of db.subAdmins) {
        if (existing && existing.id && !delSet.has(existing.id)) {
          map.set(existing.id, existing);
        }
      }

      for (const item of incomingList) {
        if (!item || !item.id || delSet.has(item.id)) continue;
        const prev = map.get(item.id);
        if (prev && normalizeTenantId(prev.tenantId || 'tenant_nour') !== targetTenant) {
          continue;
        }
        const candidate: any = prev
          ? { ...prev, ...item, id: prev.id, tenantId: targetTenant }
          : { ...item, tenantId: targetTenant };

        // Hash plaintext passwords server-side; never persist plainPassword
        const rawPass = String(item.newPassword || item.password || item.plainPassword || '').trim();
        if (rawPass && rawPass.length >= 4) {
          const hashed = hashPasswordScrypt(rawPass);
          candidate.passwordHash = hashed.hash;
          candidate.passwordSalt = hashed.salt;
        } else if (prev) {
          candidate.passwordHash = prev.passwordHash;
          candidate.passwordSalt = prev.passwordSalt;
        }
        delete candidate.plainPassword;
        delete candidate.password;
        delete candidate.newPassword;

        map.set(item.id, candidate);
      }

      db.subAdmins = Array.from(map.values());
      db.lastUpdated = new Date().toISOString();
      saveSubAdminsDatabase(db);
      syncSubAdminsToTenantRecordOnDisk(db.subAdmins, targetTenant, db.deletedSubAdminIds || []);
      await syncTenantCollectionToFirebaseServer('sub_admins', targetTenant, stripSecretsDeep(db.subAdmins)).catch(() => {});

      const scoped = db.subAdmins.filter((s) => normalizeTenantId(s.tenantId || 'tenant_nour') === targetTenant);
      sendJson(res, 200, {
        success: true,
        message: 'تمت مزامنة حسابات الأدمن في قاعدة البيانات بنجاح',
        subAdmins: stripSecretsDeep(scoped),
        lastUpdated: db.lastUpdated,
      }, req);
      return true;
    } catch (err: any) {
      sendJson(res, 500, { success: false, error: err?.message || 'خطأ في معالجة طلب المزامنة' }, req);
      return true;
    }
  }

  // 3. DELETE /api/subadmins/:id - Permanent deletion from database
  if (req.method === 'DELETE' && pathname.startsWith('/api/subadmins/')) {
    const adminId = decodeURIComponent(pathname.replace('/api/subadmins/', '')).trim();

    if (!adminId) {
      sendJson(res, 400, { success: false, error: 'معرف الأدمن غير محدد' }, req);
      return true;
    }

    if (adminId === 'main_admin' || adminId === 'super_admin' || adminId.startsWith('super-')) {
      sendJson(res, 403, {
        success: false,
        error: 'محظور أمنياً: لا يمكن حذف حساب الأدمن الرئيسي نهائياً.',
      }, req);
      return true;
    }

    const targetSub = db.subAdmins.find((a) => a.id === adminId);
    const targetTenant = normalizeTenantId(targetSub?.tenantId || reqTenantId);
    const caller = requireTenantAdmin(req, res, targetTenant, {
      section: 'subAdmins',
      action: 'canDelete',
    });
    if (!caller) return true;

    if (caller.role === 'sub_admin' && caller.subjectId === adminId) {
      sendJson(res, 403, {
        success: false,
        error: 'محظور أمنياً: لا يمكن للأدمن من الدرجة الثانية حذف حسابه بنفسه.',
      }, req);
      return true;
    }

    db.subAdmins = db.subAdmins.filter((a) => a.id !== adminId);
    db.deletedSubAdminIds = Array.from(new Set([...(db.deletedSubAdminIds || []), adminId]));
    db.lastUpdated = new Date().toISOString();
    saveSubAdminsDatabase(db);
    syncSubAdminsToTenantRecordOnDisk(db.subAdmins, targetTenant, db.deletedSubAdminIds);
    await deleteDocFromFirebaseServer('sub_admins', `${targetTenant}_${adminId}`.replace(/[^a-zA-Z0-9_.-]/g, '_')).catch(() => {});

    const scoped = db.subAdmins.filter((s) => normalizeTenantId(s.tenantId || 'tenant_nour') === targetTenant);
    sendJson(res, 200, {
      success: true,
      message: 'تم حذف حساب الأدمن من قاعدة البيانات نهائياً.',
      subAdmins: stripSecretsDeep(scoped),
      lastUpdated: db.lastUpdated,
      deletedId: adminId,
    }, req);
    return true;
  }

  // 4. PATCH /api/subadmins/:id/status - Toggle active/disabled status
  if (req.method === 'PATCH' && pathname.includes('/status')) {
    const parts = pathname.split('/');
    const adminId = decodeURIComponent(parts[3] || '').trim();

    if (!adminId) {
      sendJson(res, 400, { success: false, error: 'معرف الأدمن غير محدد' }, req);
      return true;
    }

    const targetSub = db.subAdmins.find((a) => a.id === adminId);
    if (!targetSub) {
      sendJson(res, 404, { success: false, error: 'لم يتم العثور على حساب الأدمن المحدد' }, req);
      return true;
    }

    const targetTenant = normalizeTenantId(targetSub.tenantId || reqTenantId);
    const caller = requireTenantAdmin(req, res, targetTenant, {
      section: 'subAdmins',
      action: 'canEdit',
    });
    if (!caller) return true;

    if (caller.role === 'sub_admin' && caller.subjectId === adminId) {
      sendJson(res, 403, {
        success: false,
        error: 'محظور أمنياً: لا يمكن للأدمن المساعد تغيير حالة حسابه بنفسه.',
      }, req);
      return true;
    }

    try {
      const body = await readBody(req);
      const newStatus: 'active' | 'inactive' = body.status === 'active' ? 'active' : 'inactive';
      const nowIso = new Date().toISOString();

      db.subAdmins = db.subAdmins.map((a) =>
        a.id === adminId
          ? {
              ...a,
              status: newStatus,
              credentialsUpdatedAt: nowIso,
              updatedAt: nowIso,
            }
          : a
      );

      db.lastUpdated = nowIso;
      saveSubAdminsDatabase(db);
      syncSubAdminsToTenantRecordOnDisk(db.subAdmins, targetTenant, db.deletedSubAdminIds || []);
      await syncTenantCollectionToFirebaseServer('sub_admins', targetTenant, stripSecretsDeep(db.subAdmins)).catch(() => {});

      const scoped = db.subAdmins.filter((s) => normalizeTenantId(s.tenantId || 'tenant_nour') === targetTenant);
      sendJson(res, 200, {
        success: true,
        message: newStatus === 'active' ? 'تم تفعيل الأدمن بنجاح.' : 'تم تعطيل الأدمن بنجاح.',
        status: newStatus,
        subAdmins: stripSecretsDeep(scoped),
        lastUpdated: db.lastUpdated,
      }, req);
      return true;
    } catch (err: any) {
      sendJson(res, 500, { success: false, error: err?.message || 'خطأ في تعديل حالة الأدمن' }, req);
      return true;
    }
  }

  // 5. POST /api/subadmins - Create new sub-admin
  if (req.method === 'POST' && (pathname === '/api/subadmins' || pathname === '/api/subadmins/')) {
    try {
      const body = await readBody(req);
      const newAdmin: any = body.subAdmin || body;
      const tenantId = normalizeTenantId(newAdmin?.tenantId || body?.tenantId || reqTenantId);
      const caller = requireTenantAdmin(req, res, tenantId, {
        section: 'subAdmins',
        action: 'canAdd',
      });
      if (!caller) return true;

      if (!newAdmin || !newAdmin.fullName || !newAdmin.phone) {
        sendJson(res, 400, { success: false, error: 'بيانات الأدمن غير مكتملة (الاسم الكامل ورقم الهاتف إلزاميان)' }, req);
        return true;
      }

      const cleanPhone = (newAdmin.phone || '').trim().replace(/[\s\-\.\(\)]/g, '');
      const existingPhone = db.subAdmins.find(
        (a) =>
          a.id !== newAdmin.id &&
          normalizeTenantId(a.tenantId || 'tenant_nour') === tenantId &&
          a.phone.replace(/[\s\-\.\(\)]/g, '') === cleanPhone
      );
      if (existingPhone) {
        sendJson(res, 400, { success: false, error: 'يوجد بالفعل حساب أدمن مسجل بهذا الرقم في هذه الجمعية.' }, req);
        return true;
      }

      const cleanUsername = (newAdmin.username || '').trim();
      if (cleanUsername) {
        const existingUsername = db.subAdmins.find(
          (a) =>
            a.id !== newAdmin.id &&
            a.username &&
            a.username.trim().toLowerCase() === cleanUsername.toLowerCase()
        );
        if (existingUsername) {
          sendJson(res, 400, { success: false, error: 'اسم المستخدم هذا مستخدم بالفعل من طرف حساب آخر في قاعدة البيانات.' }, req);
          return true;
        }
      }

      const rawPass = String(newAdmin.newPassword || newAdmin.password || newAdmin.plainPassword || '').trim();
      let passwordHash = '';
      let passwordSalt = '';
      if (rawPass) {
        if (rawPass.length < 4) {
          sendJson(res, 400, { success: false, error: 'يجب أن لا تقل كلمة المرور عن 4 خانات.' }, req);
          return true;
        }
        const hashed = hashPasswordScrypt(rawPass);
        passwordHash = hashed.hash;
        passwordSalt = hashed.salt;
      }

      const nowIso = new Date().toISOString();
      const adminToSave: SubAdmin & { tenantId?: string } = {
        ...newAdmin,
        id: newAdmin.id || `subadmin-${Date.now()}`,
        fullName: newAdmin.fullName.trim(),
        username: cleanUsername || undefined,
        phone: cleanPhone,
        ...(passwordHash ? { passwordHash, passwordSalt } : {}),
        status: newAdmin.status === 'inactive' ? 'inactive' : 'active',
        createdAt: newAdmin.createdAt || nowIso,
        permissions: newAdmin.permissions || ({} as any),
        tenantId,
      };
      delete (adminToSave as any).plainPassword;
      delete (adminToSave as any).password;
      delete (adminToSave as any).newPassword;

      if (Array.isArray(db.deletedSubAdminIds) && db.deletedSubAdminIds.includes(adminToSave.id)) {
        db.deletedSubAdminIds = db.deletedSubAdminIds.filter((id) => id !== adminToSave.id);
      }

      const existingIdx = db.subAdmins.findIndex((a) => a.id === adminToSave.id);
      if (existingIdx >= 0) {
        if (!passwordHash && db.subAdmins[existingIdx].passwordHash) {
          adminToSave.passwordHash = db.subAdmins[existingIdx].passwordHash;
          adminToSave.passwordSalt = db.subAdmins[existingIdx].passwordSalt;
        }
        db.subAdmins[existingIdx] = adminToSave;
      } else {
        db.subAdmins = [adminToSave, ...db.subAdmins];
      }
      db.lastUpdated = nowIso;
      saveSubAdminsDatabase(db);
      syncSubAdminsToTenantRecordOnDisk(db.subAdmins, tenantId, db.deletedSubAdminIds || []);
      await syncTenantCollectionToFirebaseServer('sub_admins', tenantId, stripSecretsDeep(db.subAdmins)).catch(() => {});

      const scoped = db.subAdmins.filter((s) => normalizeTenantId(s.tenantId || 'tenant_nour') === tenantId);
      sendJson(res, 201, {
        success: true,
        message: `تم إنشاء حساب الأدمن «${adminToSave.fullName}» في قاعدة البيانات بنجاح.`,
        subAdmin: stripSecretsDeep(adminToSave),
        subAdmins: stripSecretsDeep(scoped),
        lastUpdated: db.lastUpdated,
      }, req);
      return true;
    } catch (err: any) {
      sendJson(res, 500, { success: false, error: err?.message || 'خطأ في إنشاء حساب الأدمن' }, req);
      return true;
    }
  }

  // 6. PUT /api/subadmins/:id or PUT /api/subadmins - Update existing sub-admin
  if (req.method === 'PUT') {
    try {
      const body = await readBody(req);
      const incoming: any = body.subAdmin || body;
      const urlId = pathname.replace('/api/subadmins', '').replace(/^\//, '');
      const targetId = urlId || incoming.id;

      if (!targetId) {
        sendJson(res, 400, { success: false, error: 'معرف الأدمن غير محدد' }, req);
        return true;
      }

      const existingTarget = db.subAdmins.find((a) => a.id === targetId);
      const tenantId = normalizeTenantId(existingTarget?.tenantId || incoming.tenantId || reqTenantId);
      const caller = requireTenantAdmin(req, res, tenantId, {
        section: 'subAdmins',
        action: 'canEdit',
      });
      if (!caller) return true;

      if (caller.role === 'sub_admin' && caller.subjectId === targetId && incoming.permissions !== undefined) {
        sendJson(res, 403, { success: false, error: 'ممنوع: لا يمكن للأدمن المساعد تعديل صلاحياته بنفسه.' }, req);
        return true;
      }

      if (incoming.username) {
        const cleanIncomingUser = incoming.username.trim();
        const existingUsername = db.subAdmins.find(
          (a) => a.id !== targetId && a.username && a.username.trim().toLowerCase() === cleanIncomingUser.toLowerCase()
        );
        if (existingUsername) {
          sendJson(res, 400, { success: false, error: 'اسم المستخدم هذا مستخدم بالفعل من طرف حساب آخر في قاعدة البيانات.' }, req);
          return true;
        }
      }

      const nowIso = new Date().toISOString();
      const rawPass = String(incoming.newPassword || incoming.password || incoming.plainPassword || '').trim();
      let hashedCreds: { hash: string; salt: string } | null = null;
      if (rawPass) {
        if (rawPass.length < 4) {
          sendJson(res, 400, { success: false, error: 'يجب أن لا تقل كلمة المرور عن 4 خانات.' }, req);
          return true;
        }
        hashedCreds = hashPasswordScrypt(rawPass);
      }

      let found = false;
      db.subAdmins = db.subAdmins.map((a) => {
        if (a.id === targetId) {
          found = true;
          const next: any = {
            ...a,
            ...incoming,
            id: a.id,
            createdAt: a.createdAt,
            username: incoming.username !== undefined ? (incoming.username ? incoming.username.trim() : undefined) : a.username,
            permissions: incoming.permissions !== undefined ? incoming.permissions : a.permissions,
            tenantId: a.tenantId || tenantId,
            passwordHash: hashedCreds ? hashedCreds.hash : a.passwordHash,
            passwordSalt: hashedCreds ? hashedCreds.salt : a.passwordSalt,
            updatedAt: nowIso,
            ...(hashedCreds || (incoming.status && incoming.status !== a.status) ? { credentialsUpdatedAt: nowIso } : {}),
          };
          delete next.plainPassword;
          delete next.password;
          delete next.newPassword;
          return next;
        }
        return a;
      });

      if (!found) {
        const upserted: any = {
          ...incoming,
          id: targetId,
          createdAt: incoming.createdAt || nowIso,
          tenantId,
          ...(hashedCreds ? { passwordHash: hashedCreds.hash, passwordSalt: hashedCreds.salt } : {}),
          updatedAt: nowIso,
        };
        delete upserted.plainPassword;
        delete upserted.password;
        delete upserted.newPassword;
        db.subAdmins = [upserted, ...db.subAdmins];
      }

      db.lastUpdated = nowIso;
      saveSubAdminsDatabase(db);
      syncSubAdminsToTenantRecordOnDisk(db.subAdmins, tenantId, db.deletedSubAdminIds || []);
      await syncTenantCollectionToFirebaseServer('sub_admins', tenantId, stripSecretsDeep(db.subAdmins)).catch(() => {});

      const scoped = db.subAdmins.filter((s) => normalizeTenantId(s.tenantId || 'tenant_nour') === tenantId);
      sendJson(res, 200, {
        success: true,
        message: 'تم تحديث بيانات الأدمن في قاعدة البيانات بنجاح.',
        subAdmins: stripSecretsDeep(scoped),
        lastUpdated: db.lastUpdated,
      }, req);
      return true;
    } catch (err: any) {
      sendJson(res, 500, { success: false, error: err?.message || 'خطأ في تحديث حساب الأدمن' }, req);
      return true;
    }
  }

  return false;
}
