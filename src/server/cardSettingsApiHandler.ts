import type { IncomingMessage, ServerResponse } from 'http';
import fs from 'fs';
import path from 'path';
import { initialMemberCardSettings } from '../initialData';
import type { MemberCardSettings } from '../types';
import {
  DATA_DIR,
  ensureStorageDirectories,
  normalizeTenantId,
  offloadBase64ToDisk,
  readJsonFileSync,
  writeJsonFileAtomicSync,
  readLargeJsonBody,
} from './storageEngine';
import {
  saveDocToFirebaseServer,
  getDocFromFirebaseServer,
  awaitPendingOffloadBackups,
  isFirestoreReadQuotaCoolingDown,
  hasPendingCloudSyncForDoc,
} from './firebaseServerStorage';
import {
  sendSecureJson,
  resolveVerifiedCaller,
  requireTenantAdmin,
  stripSecretsDeep,
  validateSafeUploadedBuffer,
} from './securityMiddleware';

const cardSettingsCloudReconcileCache = new Map<string, number>();
const CARD_RECONCILE_TTL_MS = 5 * 60_000;
const COLD_SEED_EPOCH = '1970-01-01T00:00:00.000Z';

export interface CardSettingsDatabase extends MemberCardSettings {
  tenantId?: string;
  updatedAt: string;
}

function getCardSettingsFile(tenantId?: string | null): string {
  const clean = normalizeTenantId(tenantId);
  if (clean === 'tenant_nour') {
    return path.join(DATA_DIR, 'card_settings_database.json');
  }
  return path.join(DATA_DIR, `card_settings_database_${clean}.json`);
}

export function readCardSettingsFromDisk(tenantId?: string | null): CardSettingsDatabase {
  ensureStorageDirectories();
  const cleanTenant = normalizeTenantId(tenantId);
  const filePath = getCardSettingsFile(cleanTenant);

  if (fs.existsSync(filePath)) {
    const parsed = readJsonFileSync<any>(filePath, () => null);
    if (parsed && typeof parsed === 'object') {
      return {
        ...initialMemberCardSettings,
        ...parsed,
        tenantId: cleanTenant,
        stampImageUrl: parsed.stampImageUrl ?? '',
        signatureImageUrl: parsed.signatureImageUrl ?? '',
        updatedAt: parsed.updatedAt || COLD_SEED_EPOCH,
      };
    }
  }

  return {
    ...initialMemberCardSettings,
    tenantId: cleanTenant,
    stampImageUrl: initialMemberCardSettings.stampImageUrl || '',
    signatureImageUrl: initialMemberCardSettings.signatureImageUrl || '',
    updatedAt: COLD_SEED_EPOCH,
  };
}

export function writeCardSettingsToDisk(
  settings: CardSettingsDatabase,
  tenantId?: string | null,
  syncFirestore = true
): CardSettingsDatabase {
  ensureStorageDirectories();
  const cleanTenant = normalizeTenantId(tenantId || settings.tenantId);
  const filePath = getCardSettingsFile(cleanTenant);
  const nowIso = settings.updatedAt || new Date().toISOString();
  const updated: CardSettingsDatabase = {
    ...initialMemberCardSettings,
    ...settings,
    tenantId: cleanTenant,
    stampImageUrl:
      settings.stampImageUrl && settings.stampImageUrl.startsWith('data:')
        ? offloadBase64ToDisk(settings.stampImageUrl, 'official_stamp')
        : settings.stampImageUrl ?? '',
    signatureImageUrl:
      settings.signatureImageUrl && settings.signatureImageUrl.startsWith('data:')
        ? offloadBase64ToDisk(settings.signatureImageUrl, 'president_signature')
        : settings.signatureImageUrl ?? '',
    updatedAt: nowIso,
  };
  writeJsonFileAtomicSync(filePath, updated, `card_${cleanTenant}`);
  if (nowIso !== COLD_SEED_EPOCH) {
    cardSettingsCloudReconcileCache.set(cleanTenant, Date.now());
  }

  if (syncFirestore) {
    saveDocToFirebaseServer('settings', `${cleanTenant}_member_card`, {
      ...updated,
      tenantId: cleanTenant,
      _updatedAt: nowIso,
    }).catch(() => {});
  }
  return updated;
}

async function persistCardSettingsAndCloud(
  settings: CardSettingsDatabase,
  tenantId?: string | null
): Promise<CardSettingsDatabase> {
  const cleanTenant = normalizeTenantId(tenantId || settings.tenantId);
  const saved = writeCardSettingsToDisk(settings, cleanTenant, false);
  await Promise.all([
    awaitPendingOffloadBackups(),
    saveDocToFirebaseServer('settings', `${cleanTenant}_member_card`, {
      ...saved,
      tenantId: cleanTenant,
      _updatedAt: saved.updatedAt,
    }),
  ]);
  return saved;
}

async function reconcileCardSettingsFromCloudFirestore(
  tenantId: string,
  force = false
): Promise<CardSettingsDatabase> {
  const cleanTenant = normalizeTenantId(tenantId);
  const localSettings = readCardSettingsFromDisk(cleanTenant);
  const isColdLocal = localSettings.updatedAt === COLD_SEED_EPOCH;
  if (isFirestoreReadQuotaCoolingDown()) {
    return localSettings;
  }
  if (hasPendingCloudSyncForDoc('settings', `${cleanTenant}_member_card`) && !isColdLocal) {
    return localSettings;
  }
  const lastCheck = cardSettingsCloudReconcileCache.get(cleanTenant) || 0;
  if (!force && !isColdLocal && Date.now() - lastCheck < CARD_RECONCILE_TTL_MS) {
    return localSettings;
  }
  cardSettingsCloudReconcileCache.set(cleanTenant, Date.now());

  try {
    const cloudDoc = await getDocFromFirebaseServer<any>('settings', `${cleanTenant}_member_card`);
    if (cloudDoc && typeof cloudDoc === 'object') {
      const cloudTs = new Date(cloudDoc._updatedAt || cloudDoc.updatedAt || 0).getTime();
      const localTs = isColdLocal ? 0 : new Date(localSettings.updatedAt || 0).getTime();
      if (isColdLocal || cloudTs > localTs) {
        const { _updatedAt, ...rest } = cloudDoc;
        return writeCardSettingsToDisk(
          {
            ...localSettings,
            ...rest,
            updatedAt: cloudDoc._updatedAt || cloudDoc.updatedAt || new Date().toISOString(),
          },
          cleanTenant,
          false
        );
      }
    }
  } catch {}
  return localSettings;
}

function sendJson(res: ServerResponse, statusCode: number, data: any, req?: IncomingMessage): boolean {
  sendSecureJson(req, res, statusCode, stripSecretsDeep(data));
  return true;
}

function validateCardDataUrl(rawUrl: any): string | null {
  if (typeof rawUrl !== 'string' || !rawUrl.startsWith('data:')) return null;
  const commaIdx = rawUrl.indexOf(',');
  if (commaIdx === -1) return 'صيغة الصورة غير صالحة.';
  const header = rawUrl.slice(0, commaIdx);
  const b64 = rawUrl.slice(commaIdx + 1);
  const mimeMatch = header.match(/^data:([^;]+);base64$/i);
  if (!mimeMatch || !b64) return 'صيغة البيانات Base64 غير صالحة.';
  const buf = Buffer.from(b64, 'base64');
  const check = validateSafeUploadedBuffer(buf, mimeMatch[1], '', { allowVideo: false });
  if (!check.ok || check.kind !== 'image') {
    return check.ok ? 'يُسمح فقط برفع الصور الآمنة (JPG, PNG, WEBP, GIF).' : check.error;
  }
  return null;
}

export async function handleCardSettingsApi(req: IncomingMessage, res: ServerResponse): Promise<boolean> {
  const url = (req.url || '').split('?')[0];
  if (!url.startsWith('/api/card-settings')) {
    return false;
  }

  if (req.method === 'OPTIONS') {
    return sendJson(res, 204, {}, req);
  }

  let parsedUrl: URL;
  try {
    parsedUrl = new URL(req.url || '', `http://${req.headers.host || 'localhost'}`);
  } catch {
    parsedUrl = new URL('http://localhost' + (req.url || ''));
  }

  const headerTenant = (req.headers['x-tenant-id'] as string | undefined)?.trim();
  const queryTenant = parsedUrl.searchParams.get('tenantId')?.trim();
  const tenantId = normalizeTenantId(headerTenant || queryTenant);
  const method = req.method?.toUpperCase();

  try {
    const forceCloud = parsedUrl.searchParams.get('force') === 'true';

    if (method === 'GET' && url === '/api/card-settings') {
      const settings = await reconcileCardSettingsFromCloudFirestore(tenantId, forceCloud);
      return sendJson(
        res,
        200,
        {
          success: true,
          tenantId,
          settings,
        },
        req
      );
    }

    if ((method === 'POST' || method === 'PUT') && url === '/api/card-settings') {
      if (!resolveVerifiedCaller(req)) {
        return sendJson(res, 401, { success: false, error: 'غير مصرح: يلزم تسجيل الدخول كمسؤول.' }, req);
      }
      const body = await readLargeJsonBody(req);
      const targetTenant = normalizeTenantId(body.tenantId || tenantId);
      const caller = requireTenantAdmin(req, res, targetTenant, {
        section: 'memberCard',
        action: 'canEdit',
        allowPlatformSubAdminPermission: 'content_manage',
      });
      if (!caller) return true;

      const current = await reconcileCardSettingsFromCloudFirestore(targetTenant, false);
      const incoming = body.settings || body;

      let stampImageUrl = incoming.stampImageUrl !== undefined ? incoming.stampImageUrl : current.stampImageUrl;
      let signatureImageUrl = incoming.signatureImageUrl !== undefined ? incoming.signatureImageUrl : current.signatureImageUrl;

      const mediaErr = validateCardDataUrl(stampImageUrl) || validateCardDataUrl(signatureImageUrl);
      if (mediaErr) {
        return sendJson(res, 400, { success: false, error: mediaErr }, req);
      }

      if (stampImageUrl && stampImageUrl.startsWith('data:')) {
        stampImageUrl = offloadBase64ToDisk(stampImageUrl, 'official_stamp');
      }
      if (signatureImageUrl && signatureImageUrl.startsWith('data:')) {
        signatureImageUrl = offloadBase64ToDisk(signatureImageUrl, 'president_signature');
      }

      const next: CardSettingsDatabase = {
        ...current,
        ...incoming,
        tenantId: targetTenant,
        stampImageUrl,
        signatureImageUrl,
        updatedAt: new Date().toISOString(),
      };
      const saved = await persistCardSettingsAndCloud(next, targetTenant);

      return sendJson(
        res,
        200,
        {
          success: true,
          tenantId: targetTenant,
          settings: saved,
          message: 'تم حفظ إعدادات وتصميم بطاقة الانخراط بشكل دائم في قاعدة البيانات الرئيسية.',
        },
        req
      );
    }

    if (method === 'POST' && url === '/api/card-settings/stamp') {
      if (!resolveVerifiedCaller(req)) {
        return sendJson(res, 401, { success: false, error: 'غير مصرح: يلزم تسجيل الدخول كمسؤول.' }, req);
      }
      const body = await readLargeJsonBody(req);
      const targetTenant = normalizeTenantId(body.tenantId || tenantId);
      const caller = requireTenantAdmin(req, res, targetTenant, {
        section: 'memberCard',
        action: 'canEdit',
        allowPlatformSubAdminPermission: 'content_manage',
      });
      if (!caller) return true;

      let finalUrl = body.stampImageUrl || '';
      const mediaErr = validateCardDataUrl(finalUrl);
      if (mediaErr) {
        return sendJson(res, 400, { success: false, error: mediaErr }, req);
      }

      const current = await reconcileCardSettingsFromCloudFirestore(targetTenant, false);
      if (finalUrl.startsWith('data:')) {
        finalUrl = offloadBase64ToDisk(finalUrl, 'official_stamp');
      }
      const next: CardSettingsDatabase = {
        ...current,
        stampImageUrl: finalUrl,
        updatedAt: new Date().toISOString(),
      };
      const saved = await persistCardSettingsAndCloud(next, targetTenant);
      return sendJson(
        res,
        200,
        {
          success: true,
          stampImageUrl: saved.stampImageUrl,
          settings: saved,
          message: 'تم حفظ الختم الرسمي في قاعدة البيانات بنجاح.',
        },
        req
      );
    }

    if (method === 'DELETE' && url === '/api/card-settings/stamp') {
      const caller = requireTenantAdmin(req, res, tenantId, {
        section: 'memberCard',
        action: 'canDelete',
        allowPlatformSubAdminPermission: 'content_manage',
      });
      if (!caller) return true;

      const current = await reconcileCardSettingsFromCloudFirestore(tenantId, false);
      const next: CardSettingsDatabase = {
        ...current,
        stampImageUrl: '',
        updatedAt: new Date().toISOString(),
      };
      const saved = await persistCardSettingsAndCloud(next, tenantId);
      return sendJson(
        res,
        200,
        {
          success: true,
          stampImageUrl: '',
          settings: saved,
          message: 'تم حذف الختم الرسمي نهائيًا من قاعدة البيانات.',
        },
        req
      );
    }

    if (method === 'POST' && url === '/api/card-settings/signature') {
      if (!resolveVerifiedCaller(req)) {
        return sendJson(res, 401, { success: false, error: 'غير مصرح: يلزم تسجيل الدخول كمسؤول.' }, req);
      }
      const body = await readLargeJsonBody(req);
      const targetTenant = normalizeTenantId(body.tenantId || tenantId);
      const caller = requireTenantAdmin(req, res, targetTenant, {
        section: 'memberCard',
        action: 'canEdit',
        allowPlatformSubAdminPermission: 'content_manage',
      });
      if (!caller) return true;

      let finalUrl = body.signatureImageUrl || '';
      const mediaErr = validateCardDataUrl(finalUrl);
      if (mediaErr) {
        return sendJson(res, 400, { success: false, error: mediaErr }, req);
      }

      const current = await reconcileCardSettingsFromCloudFirestore(targetTenant, false);
      if (finalUrl.startsWith('data:')) {
        finalUrl = offloadBase64ToDisk(finalUrl, 'president_signature');
      }
      const next: CardSettingsDatabase = {
        ...current,
        signatureImageUrl: finalUrl,
        updatedAt: new Date().toISOString(),
      };
      const saved = await persistCardSettingsAndCloud(next, targetTenant);
      return sendJson(
        res,
        200,
        {
          success: true,
          signatureImageUrl: saved.signatureImageUrl,
          settings: saved,
          message: 'تم حفظ توقيع الرئيس في قاعدة البيانات بنجاح.',
        },
        req
      );
    }

    if (method === 'DELETE' && url === '/api/card-settings/signature') {
      const caller = requireTenantAdmin(req, res, tenantId, {
        section: 'memberCard',
        action: 'canDelete',
        allowPlatformSubAdminPermission: 'content_manage',
      });
      if (!caller) return true;

      const current = await reconcileCardSettingsFromCloudFirestore(tenantId, false);
      const next: CardSettingsDatabase = {
        ...current,
        signatureImageUrl: '',
        updatedAt: new Date().toISOString(),
      };
      const saved = await persistCardSettingsAndCloud(next, tenantId);
      return sendJson(
        res,
        200,
        {
          success: true,
          signatureImageUrl: '',
          settings: saved,
          message: 'تم حذف توقيع الرئيس نهائيًا من قاعدة البيانات.',
        },
        req
      );
    }

    return sendJson(res, 404, { success: false, error: 'Card settings endpoint not found' }, req);
  } catch (err: any) {
    console.error('[cardSettingsApiHandler] Error:', err);
    return sendJson(
      res,
      500,
      {
        success: false,
        error: err?.message || 'حدث خطأ في خادم إعدادات البطاقة.',
      },
      req
    );
  }
}
