import type { IncomingMessage, ServerResponse } from 'http';
import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import type { PlatformSubAdmin, PlatformPermissionKey, PlatformAdminAuditLog } from '../types';

import {
  sendSecureJson,
  requireMasterSuperAdmin,
  requirePlatformAdmin,
  enforceRateLimit,
  stripSecretsDeep,
} from './securityMiddleware';
import {
  hashPasswordScrypt,
  verifyPasswordHashServer,
  signAuthSessionToken,
} from './authCrypto';

interface PlatformSubAdminsDatabase {
  subAdmins: PlatformSubAdmin[];
  lastUpdated: string;
}

interface PlatformAuditLogsDatabase {
  logs: PlatformAdminAuditLog[];
  lastUpdated: string;
}

const DATA_DIR = path.resolve(process.cwd(), 'data');
const DB_FILE = path.join(DATA_DIR, 'platform_subadmins_database.json');
const LOGS_FILE = path.join(DATA_DIR, 'platform_admin_audit_logs.json');

// In-memory cache
let inMemorySubAdminsDb: PlatformSubAdminsDatabase | null = null;
let inMemoryAuditLogsDb: PlatformAuditLogsDatabase | null = null;

export const ALL_PLATFORM_PERMISSION_KEYS: PlatformPermissionKey[] = [
  'associations_manage',
  'associations_view',
  'associations_toggle_status',
  'tenants_requests_manage',
  'subscriptions_renewals_manage',
  'ad_campaign_requests_manage',
  'ad_campaign_approve',
  'ad_campaigns_manage',
  'donations_manage',
  'contribution_types_manage',
  'users_manage',
  'content_manage',
  'portal_settings_manage',
  'media_manage',
  'reports_view',
  'payments_manage',
  'assistant_manage',
  'audit_logs_view',
];

export function createDefaultPlatformPermissions(defaultValue = false): Record<PlatformPermissionKey, boolean> {
  const perms = {} as Record<PlatformPermissionKey, boolean>;
  for (const key of ALL_PLATFORM_PERMISSION_KEYS) {
    perms[key] = defaultValue;
  }
  return perms;
}

function ensureDataDir() {
  if (!fs.existsSync(DATA_DIR)) {
    fs.mkdirSync(DATA_DIR, { recursive: true });
  }
}

export function hashPasswordSync(password: string, salt: string): string {
  return crypto.createHash('sha256').update(`${password}:${salt}:chayef_master_admin_secret`).digest('hex');
}

export function loadPlatformSubAdminsDatabase(): PlatformSubAdminsDatabase {
  if (inMemorySubAdminsDb) {
    return inMemorySubAdminsDb;
  }
  ensureDataDir();

  try {
    if (fs.existsSync(DB_FILE)) {
      const raw = fs.readFileSync(DB_FILE, 'utf-8');
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === 'object' && Array.isArray(parsed.subAdmins)) {
        inMemorySubAdminsDb = {
          subAdmins: parsed.subAdmins,
          lastUpdated: parsed.lastUpdated || new Date().toISOString(),
        };
        return inMemorySubAdminsDb;
      }
    }
  } catch (err) {
    console.error('[PlatformSubAdminsDB] Error reading DB:', err);
  }

  inMemorySubAdminsDb = {
    subAdmins: [],
    lastUpdated: new Date().toISOString(),
  };
  savePlatformSubAdminsDatabase(inMemorySubAdminsDb);
  return inMemorySubAdminsDb;
}

export function savePlatformSubAdminsDatabase(db: PlatformSubAdminsDatabase) {
  inMemorySubAdminsDb = db;
  ensureDataDir();
  try {
    fs.writeFileSync(DB_FILE, JSON.stringify(db, null, 2), 'utf-8');
  } catch (err) {
    console.error('[PlatformSubAdminsDB] Error persisting to disk:', err);
  }
}

export function loadPlatformAuditLogsDatabase(): PlatformAuditLogsDatabase {
  if (inMemoryAuditLogsDb) {
    return inMemoryAuditLogsDb;
  }
  ensureDataDir();

  try {
    if (fs.existsSync(LOGS_FILE)) {
      const raw = fs.readFileSync(LOGS_FILE, 'utf-8');
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === 'object' && Array.isArray(parsed.logs)) {
        inMemoryAuditLogsDb = {
          logs: parsed.logs,
          lastUpdated: parsed.lastUpdated || new Date().toISOString(),
        };
        return inMemoryAuditLogsDb;
      }
    }
  } catch (err) {
    console.error('[PlatformAuditLogsDB] Error reading logs:', err);
  }

  inMemoryAuditLogsDb = {
    logs: [],
    lastUpdated: new Date().toISOString(),
  };
  savePlatformAuditLogsDatabase(inMemoryAuditLogsDb);
  return inMemoryAuditLogsDb;
}

export function savePlatformAuditLogsDatabase(db: PlatformAuditLogsDatabase) {
  inMemoryAuditLogsDb = db;
  ensureDataDir();
  try {
    fs.writeFileSync(LOGS_FILE, JSON.stringify(db, null, 2), 'utf-8');
  } catch (err) {
    console.error('[PlatformAuditLogsDB] Error persisting logs to disk:', err);
  }
}

export function appendPlatformAuditLog(log: Omit<PlatformAdminAuditLog, 'id' | 'timestamp'>): PlatformAdminAuditLog {
  const db = loadPlatformAuditLogsDatabase();
  const newEntry: PlatformAdminAuditLog = {
    ...log,
    id: `log-${Date.now()}-${Math.random().toString(36).substring(2, 7)}`,
    timestamp: new Date().toISOString(),
  };
  db.logs = [newEntry, ...db.logs.slice(0, 499)];
  db.lastUpdated = new Date().toISOString();
  savePlatformAuditLogsDatabase(db);
  return newEntry;
}

function readBody(req: IncomingMessage): Promise<any> {
  return new Promise((resolve, reject) => {
    let data = '';
    req.on('data', (chunk) => {
      data += chunk;
      if (data.length > 5 * 1024 * 1024) {
        reject(new Error('Payload too large'));
      }
    });
    req.on('end', () => {
      if (!data.trim()) {
        resolve({});
        return;
      }
      try {
        resolve(JSON.parse(data));
      } catch (err) {
        reject(err);
      }
    });
    req.on('error', reject);
  });
}

function sendJson(res: ServerResponse, statusCode: number, data: any, req?: IncomingMessage) {
  sendSecureJson(req, res, statusCode, data);
}

function verifySubAdminPassword(inputPassword: string, admin: PlatformSubAdmin): boolean {
  if (!inputPassword || !admin.passwordHash) return false;
  if (verifyPasswordHashServer(inputPassword, admin.passwordHash, admin.passwordSalt).valid) {
    return true;
  }
  if (admin.passwordSalt) {
    const legacy = hashPasswordSync(inputPassword, admin.passwordSalt);
    if (legacy.length === admin.passwordHash.length) {
      return crypto.timingSafeEqual(Buffer.from(legacy, 'utf8'), Buffer.from(admin.passwordHash, 'utf8'));
    }
  }
  return false;
}

export async function handlePlatformSubAdminsApi(req: IncomingMessage, res: ServerResponse): Promise<boolean> {
  const url = req.url || '';
  if (!url.startsWith('/api/platform-subadmins') && !url.startsWith('/api/platform-admin-audit-logs')) {
    return false;
  }

  // Handle CORS preflight
  if (req.method === 'OPTIONS') {
    sendJson(res, 204, {}, req);
    return true;
  }

  const parsedUrl = new URL(url, 'http://localhost:3000');
  const pathname = parsedUrl.pathname;

  // ==================== AUDIT LOGS ENDPOINTS ====================
  if (pathname === '/api/platform-admin-audit-logs' || pathname === '/api/platform-admin-audit-logs/') {
    if (req.method === 'GET') {
      const caller = requirePlatformAdmin(req, res, ['audit_logs_view', 'reports_view']);
      if (!caller) return true;
      const logsDb = loadPlatformAuditLogsDatabase();
      sendJson(res, 200, {
        success: true,
        logs: logsDb.logs,
        lastUpdated: logsDb.lastUpdated,
      }, req);
      return true;
    }

    if (req.method === 'POST') {
      const caller = requirePlatformAdmin(req, res);
      if (!caller) return true;
      try {
        const body = await readBody(req);
        if (!body.action || !body.targetItem) {
          sendJson(res, 400, { success: false, error: 'بيانات السجل غير مكتملة' }, req);
          return true;
        }
        const created = appendPlatformAuditLog({
          adminId: caller.subjectId,
          adminName: caller.displayName,
          adminPhone: '',
          adminRole: caller.role === 'platform_sub_admin' ? 'secondary_admin' : 'super_admin',
          action: String(body.action).slice(0, 200),
          actionKey: body.actionKey || 'settings_edit',
          targetItem: String(body.targetItem).slice(0, 300),
          result: body.result === 'failed' ? 'failed' : 'success',
          details: String(body.details || '').slice(0, 1000),
        });
        sendJson(res, 201, { success: true, log: created }, req);
        return true;
      } catch (err: any) {
        sendJson(res, 500, { success: false, error: err?.message || 'خطأ في حفظ سجل النشاط' }, req);
        return true;
      }
    }
  }

  // ==================== LOGIN ENDPOINT FOR SECONDARY ADMINS ====================
  if (req.method === 'POST' && pathname === '/api/platform-subadmins/login') {
    if (!enforceRateLimit(req, res, 'platform_subadmin_login', 15, 15 * 60_000)) {
      return true;
    }
    try {
      const body = await readBody(req);
      const phone = (body.phone || '').trim().replace(/[\s\-\.\(\)]/g, '');
      const password = (body.password || '').trim();

      if (!phone || !password) {
        sendJson(res, 400, {
          success: false,
          error: 'يرجى إدخال رقم الهاتف وكلمة المرور.',
        }, req);
        return true;
      }

      const db = loadPlatformSubAdminsDatabase();
      const admin = db.subAdmins.find((a) => a.phone.replace(/[\s\-\.\(\)]/g, '') === phone);

      if (!admin) {
        sendJson(res, 401, {
          success: false,
          error: 'رقم الهاتف أو كلمة المرور غير صحيحة.',
        }, req);
        return true;
      }

      if (admin.status === 'inactive') {
        appendPlatformAuditLog({
          adminId: admin.id,
          adminName: admin.fullName,
          adminPhone: admin.phone,
          adminRole: 'secondary_admin',
          action: 'محاولة تسجيل الدخول',
          actionKey: 'login',
          targetItem: 'لوحة الإدارة العامة للمنصة',
          result: 'failed',
          details: 'محاولة دخول مرفوضة لأن الحساب معطل حالياً من طرف الأدمين الرئيسي',
        });

        sendJson(res, 403, {
          success: false,
          error: 'حسابك الإداري معطل حالياً من طرف الأدمين الرئيسي. يرجى مراجعة إدارة المنصة.',
        }, req);
        return true;
      }

      if (!verifySubAdminPassword(password, admin)) {
        appendPlatformAuditLog({
          adminId: admin.id,
          adminName: admin.fullName,
          adminPhone: admin.phone,
          adminRole: 'secondary_admin',
          action: 'محاولة تسجيل الدخول',
          actionKey: 'login',
          targetItem: 'لوحة الإدارة العامة للمنصة',
          result: 'failed',
          details: 'كلمة مرور خاطئة',
        });

        sendJson(res, 401, {
          success: false,
          error: 'رقم الهاتف أو كلمة المرور غير صحيحة.',
        }, req);
        return true;
      }

      // Upgrade legacy hash transparently to scrypt
      if (!String(admin.passwordHash || '').startsWith('scrypt$')) {
        const upgraded = hashPasswordScrypt(password);
        admin.passwordHash = upgraded.hash;
        admin.passwordSalt = upgraded.salt;
      }
      admin.lastLoginAt = new Date().toISOString();
      delete (admin as any).plainPassword;
      savePlatformSubAdminsDatabase(db);

      appendPlatformAuditLog({
        adminId: admin.id,
        adminName: admin.fullName,
        adminPhone: admin.phone,
        adminRole: 'secondary_admin',
        action: 'تسجيل الدخول',
        actionKey: 'login',
        targetItem: 'لوحة الإدارة العامة للمنصة',
        result: 'success',
        details: 'تسجيل دخول ناجح للأدمن المساعد من الدرجة الثانية',
      });

      const authToken = signAuthSessionToken({
        role: 'platform_sub_admin',
        tenantId: '*',
        subjectId: admin.id,
        loginOrigin: 'main_portal_admin',
      });

      sendJson(res, 200, {
        success: true,
        message: `مرحباً بك يا ${admin.fullName}! تم تسجيل دخولك بنجاح.`,
        authToken,
        admin: stripSecretsDeep(admin),
      }, req);
      return true;
    } catch (err: any) {
      sendJson(res, 500, { success: false, error: err?.message || 'خطأ أثناء تسجيل الدخول' }, req);
      return true;
    }
  }

  // ==================== GET ALL PLATFORM SUB-ADMINS ====================
  if (req.method === 'GET' && (pathname === '/api/platform-subadmins' || pathname === '/api/platform-subadmins/')) {
    const caller = requirePlatformAdmin(req, res, ['users_manage', 'audit_logs_view']);
    if (!caller) return true;
    const db = loadPlatformSubAdminsDatabase();
    sendJson(res, 200, {
      success: true,
      subAdmins: stripSecretsDeep(db.subAdmins),
      lastUpdated: db.lastUpdated,
    }, req);
    return true;
  }

  // Strictly only verified Master Super Admin can create, modify, change status, or delete secondary admins
  const masterCaller = requireMasterSuperAdmin(req, res);
  if (!masterCaller) {
    return true;
  }
  const session = {
    id: masterCaller.subjectId,
    fullName: masterCaller.displayName,
  };

  const db = loadPlatformSubAdminsDatabase();

  // ==================== CREATE NEW SUB-ADMIN ====================
  if (req.method === 'POST' && (pathname === '/api/platform-subadmins' || pathname === '/api/platform-subadmins/')) {
    try {
      const body = await readBody(req);
      const fullName = (body.fullName || '').trim();
      const phone = (body.phone || '').trim().replace(/[\s\-\.\(\)]/g, '');
      const password = (body.password || '').trim();
      const status: 'active' | 'inactive' = body.status === 'inactive' ? 'inactive' : 'active';
      const notes = (body.notes || '').trim();
      const rawPerms = body.permissions || {};

      if (!fullName) {
        sendJson(res, 400, { success: false, error: 'الاسم الكامل مطلوب.' });
        return true;
      }
      if (!phone || phone.length < 8) {
        sendJson(res, 400, { success: false, error: 'رقم الهاتف غير صالح أو غير مكتمل.' }, req);
        return true;
      }
      if (!password || password.length < 4) {
        sendJson(res, 400, { success: false, error: 'كلمة المرور يجب أن لا تقل عن 4 خانات.' }, req);
        return true;
      }

      const existing = db.subAdmins.find((a) => a.phone.replace(/[\s\-\.\(\)]/g, '') === phone);
      if (existing) {
        sendJson(res, 400, { success: false, error: 'يوجد بالفعل أدمن مساعد مسجل بهذا الرقم في المنصة.' }, req);
        return true;
      }

      const perms = createDefaultPlatformPermissions(false);
      for (const key of ALL_PLATFORM_PERMISSION_KEYS) {
        if (rawPerms[key] === true) {
          perms[key] = true;
        }
      }

      const { hash: passwordHash, salt } = hashPasswordScrypt(password);
      const nowIso = new Date().toISOString();

      const newAdmin: PlatformSubAdmin = {
        id: `platform-subadmin-${Date.now()}-${Math.random().toString(36).substring(2, 6)}`,
        fullName,
        phone,
        passwordHash,
        passwordSalt: salt,
        status,
        createdAt: nowIso,
        role: 'secondary_admin',
        notes,
        permissions: perms,
      };

      db.subAdmins = [newAdmin, ...db.subAdmins];
      db.lastUpdated = nowIso;
      savePlatformSubAdminsDatabase(db);

      appendPlatformAuditLog({
        adminId: session.id,
        adminName: session.fullName,
        adminRole: 'super_admin',
        action: 'إنشاء أدمن مساعد جديد',
        actionKey: 'admin_create',
        targetItem: `${fullName} (${phone})`,
        result: 'success',
        details: `تم إنشاء حساب أدمن مساعد جديد بحالة ${status === 'active' ? 'نشط' : 'غير نشط'} ومنحه صلاحيات مخصصة.`,
      });

      sendJson(res, 201, {
        success: true,
        message: `تم إنشاء حساب الأدمن المساعد «${fullName}» بنجاح.`,
        subAdmin: stripSecretsDeep(newAdmin),
        subAdmins: stripSecretsDeep(db.subAdmins),
      }, req);
      return true;
    } catch (err: any) {
      sendJson(res, 500, { success: false, error: err?.message || 'خطأ في إنشاء حساب الأدمن' }, req);
      return true;
    }
  }

  // ==================== TOGGLE STATUS (PATCH /status) ====================
  if (req.method === 'PATCH' && pathname.includes('/status')) {
    const parts = pathname.split('/');
    const adminId = decodeURIComponent(parts[3] || '').trim();

    if (!adminId) {
      sendJson(res, 400, { success: false, error: 'معرف الأدمن غير محدد' }, req);
      return true;
    }

    try {
      const body = await readBody(req);
      const newStatus: 'active' | 'inactive' = body.status === 'active' ? 'active' : 'inactive';

      const target = db.subAdmins.find((a) => a.id === adminId);
      if (!target) {
        sendJson(res, 404, { success: false, error: 'لم يتم العثور على حساب الأدمن المحدد.' }, req);
        return true;
      }

      const nowIso = new Date().toISOString();
      target.status = newStatus;
      target.updatedAt = nowIso;
      (target as any).credentialsUpdatedAt = nowIso;
      db.lastUpdated = nowIso;
      savePlatformSubAdminsDatabase(db);

      appendPlatformAuditLog({
        adminId: session.id,
        adminName: session.fullName,
        adminRole: 'super_admin',
        action: newStatus === 'active' ? 'تفعيل حساب أدمن' : 'تعطيل حساب أدمن',
        actionKey: 'admin_status',
        targetItem: `${target.fullName} (${target.phone})`,
        result: 'success',
        details: newStatus === 'active' ? 'تمت إعادة تفعيل الحساب' : 'تم تعطيل الحساب ومنع تسجيل دخوله',
      });

      sendJson(res, 200, {
        success: true,
        message: newStatus === 'active' ? `تم تفعيل حساب «${target.fullName}» بنجاح.` : `تم تعطيل حساب «${target.fullName}» بنجاح.`,
        status: newStatus,
        subAdmins: stripSecretsDeep(db.subAdmins),
      }, req);
      return true;
    } catch (err: any) {
      sendJson(res, 500, { success: false, error: err?.message || 'خطأ في تعديل حالة الأدمن' }, req);
      return true;
    }
  }

  // ==================== UPDATE PERMISSIONS (PATCH /permissions) ====================
  if (req.method === 'PATCH' && pathname.includes('/permissions')) {
    const parts = pathname.split('/');
    const adminId = decodeURIComponent(parts[3] || '').trim();

    if (!adminId) {
      sendJson(res, 400, { success: false, error: 'معرف الأدمن غير محدد' }, req);
      return true;
    }

    try {
      const body = await readBody(req);
      const incomingPerms = body.permissions || {};

      const target = db.subAdmins.find((a) => a.id === adminId);
      if (!target) {
        sendJson(res, 404, { success: false, error: 'لم يتم العثور على حساب الأدمن المحدد.' }, req);
        return true;
      }

      const updatedPerms = { ...target.permissions };
      for (const key of ALL_PLATFORM_PERMISSION_KEYS) {
        if (typeof incomingPerms[key] === 'boolean') {
          updatedPerms[key] = incomingPerms[key];
        }
      }

      const nowIso = new Date().toISOString();
      target.permissions = updatedPerms;
      target.updatedAt = nowIso;
      db.lastUpdated = nowIso;
      savePlatformSubAdminsDatabase(db);

      const activeCount = Object.values(updatedPerms).filter(Boolean).length;
      appendPlatformAuditLog({
        adminId: session.id,
        adminName: session.fullName,
        adminRole: 'super_admin',
        action: 'تعديل صلاحيات الأدمن',
        actionKey: 'permission_change',
        targetItem: `${target.fullName} (${target.phone})`,
        result: 'success',
        details: `تم تحديث صلاحيات الأدمن (مفعل: ${activeCount} من أصل ${ALL_PLATFORM_PERMISSION_KEYS.length})`,
      });

      sendJson(res, 200, {
        success: true,
        message: `تم تحديث صلاحيات الأدمن «${target.fullName}» في قاعدة البيانات بنجاح.`,
        permissions: updatedPerms,
        subAdmins: stripSecretsDeep(db.subAdmins),
      }, req);
      return true;
    } catch (err: any) {
      sendJson(res, 500, { success: false, error: err?.message || 'خطأ في تعديل الصلاحيات' }, req);
      return true;
    }
  }

  // ==================== UPDATE SUB-ADMIN (PUT /:id) ====================
  if (req.method === 'PUT') {
    const urlId = pathname.replace('/api/platform-subadmins', '').replace(/^\//, '').split('/')[0];
    if (!urlId) {
      sendJson(res, 400, { success: false, error: 'معرف الأدمن غير محدد' }, req);
      return true;
    }

    try {
      const body = await readBody(req);
      const target = db.subAdmins.find((a) => a.id === urlId);
      if (!target) {
        sendJson(res, 404, { success: false, error: 'لم يتم العثور على حساب الأدمن لتعديله.' }, req);
        return true;
      }

      const nowIso = new Date().toISOString();
      if (body.fullName) target.fullName = body.fullName.trim();
      if (body.phone) {
        const cleanPhone = body.phone.trim().replace(/[\s\-\.\(\)]/g, '');
        const conflict = db.subAdmins.find((a) => a.id !== urlId && a.phone.replace(/[\s\-\.\(\)]/g, '') === cleanPhone);
        if (conflict) {
          sendJson(res, 400, { success: false, error: 'رقم الهاتف مستخدم مسبقاً لحساب أدمن آخر.' }, req);
          return true;
        }
        target.phone = cleanPhone;
      }
      if (body.notes !== undefined) target.notes = body.notes.trim();
      if (body.status === 'active' || body.status === 'inactive') {
        target.status = body.status;
        (target as any).credentialsUpdatedAt = nowIso;
      }

      if (body.password && body.password.trim().length >= 4) {
        const hashed = hashPasswordScrypt(body.password.trim());
        target.passwordSalt = hashed.salt;
        target.passwordHash = hashed.hash;
        delete (target as any).plainPassword;
        (target as any).credentialsUpdatedAt = nowIso;
      }

      if (body.permissions && typeof body.permissions === 'object') {
        const updatedPerms = { ...target.permissions };
        for (const key of ALL_PLATFORM_PERMISSION_KEYS) {
          if (typeof body.permissions[key] === 'boolean') {
            updatedPerms[key] = body.permissions[key];
          }
        }
        target.permissions = updatedPerms;
      }

      target.updatedAt = nowIso;
      db.lastUpdated = nowIso;
      savePlatformSubAdminsDatabase(db);

      appendPlatformAuditLog({
        adminId: session.id,
        adminName: session.fullName,
        adminRole: 'super_admin',
        action: 'تعديل بيانات أدمن مساعد',
        actionKey: 'admin_edit',
        targetItem: `${target.fullName} (${target.phone})`,
        result: 'success',
        details: 'تم تحديث بيانات الملف الشخصي والصلاحيات',
      });

      sendJson(res, 200, {
        success: true,
        message: `تم تحديث بيانات الأدمن «${target.fullName}» بنجاح.`,
        subAdmin: stripSecretsDeep(target),
        subAdmins: stripSecretsDeep(db.subAdmins),
      }, req);
      return true;
    } catch (err: any) {
      sendJson(res, 500, { success: false, error: err?.message || 'خطأ في تحديث بيانات الأدمن' }, req);
      return true;
    }
  }

  // ==================== DELETE SUB-ADMIN (DELETE /:id) ====================
  if (req.method === 'DELETE') {
    const urlId = pathname.replace('/api/platform-subadmins', '').replace(/^\//, '').split('/')[0];
    if (!urlId) {
      sendJson(res, 400, { success: false, error: 'معرف الأدمن غير محدد' }, req);
      return true;
    }

    if (urlId === 'super_admin' || urlId === 'main_admin' || urlId.startsWith('super-')) {
      sendJson(res, 403, { success: false, error: 'محظور أمنياً: لا يمكن حذف حساب الأدمين الرئيسي نهائياً.' }, req);
      return true;
    }

    const target = db.subAdmins.find((a) => a.id === urlId);
    if (!target) {
      sendJson(res, 404, { success: false, error: 'لم يتم العثور على حساب الأدمن المراد حذفه.' }, req);
      return true;
    }

    db.subAdmins = db.subAdmins.filter((a) => a.id !== urlId);
    db.lastUpdated = new Date().toISOString();
    savePlatformSubAdminsDatabase(db);

    appendPlatformAuditLog({
      adminId: session.id,
      adminName: session.fullName,
      adminRole: 'super_admin',
      action: 'حذف حساب أدمن مساعد',
      actionKey: 'admin_delete',
      targetItem: `${target.fullName} (${target.phone})`,
      result: 'success',
      details: 'تم حذف الحساب نهائياً من قاعدة بيانات المنصة',
    });

    sendJson(res, 200, {
      success: true,
      message: `تم حذف حساب الأدمن «${target.fullName}» نهائياً من قاعدة البيانات.`,
      subAdmins: stripSecretsDeep(db.subAdmins),
    }, req);
    return true;
  }

  return false;
}
