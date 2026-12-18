import type { IncomingMessage, ServerResponse } from 'http';
import fs from 'fs';
import path from 'path';
import type { PlatformSupportSettings, SupportDonationRecord } from '../types';
import { readPayPalConfig, isOrderConfirmedByPayPal } from './paypalApiHandler';
import {
  COLD_EPOCH_ISO,
  offloadBase64ToDisk,
  readJsonFileSync,
  writeJsonFileAtomicSync,
} from './storageEngine';
import {
  getDocFromFirebaseServer,
  saveDocToFirebaseServer,
  listCollectionFromFirebaseServer,
  getActiveFirebaseAuthContext,
  authorizeSuperAdminCloudContextForCurrentRequest,
} from './firebaseServerStorage';
import {
  applyCorsAndSecurityHeaders,
  sendSecureJson,
  resolveVerifiedCaller,
  requirePlatformAdmin,
  enforceRateLimit,
  validateSafeUploadedBuffer,
} from './securityMiddleware';

const DATA_DIR = path.join(process.cwd(), 'data');
const SETTINGS_FILE = path.join(DATA_DIR, 'platform_support_settings.json');
const DONATIONS_FILE = path.join(DATA_DIR, 'platform_support_donations.json');

function validateSupportProofDataUrl(val: any): { ok: true } | { ok: false; error: string } {
  if (typeof val !== 'string' || !val.startsWith('data:')) return { ok: true };
  const commaIdx = val.indexOf(',');
  if (commaIdx === -1) return { ok: false, error: 'صيغة ملف الإثبات المرفق غير صالحة.' };
  const header = val.slice(5, commaIdx);
  const declaredMime = header.split(';')[0].trim();
  if (!header.includes(';base64')) {
    return { ok: false, error: 'يُمنع رفع مستندات نصية غير مشفرة بـ Base64.' };
  }
  const buf = Buffer.from(val.slice(commaIdx + 1), 'base64');
  const check = validateSafeUploadedBuffer(buf, declaredMime);
  if (!check.ok) return { ok: false, error: check.error };
  return { ok: true };
}

export function readSupportDonationsFromDisk(): SupportDonationRecord[] {
  ensureDataDir();
  try {
    const parsed = readJsonFileSync<any>(DONATIONS_FILE, () => []);
    return Array.isArray(parsed) ? parsed : [];
  } catch (err) {
    console.error('[platformSupportApiHandler] Error reading donations file:', err);
    return [];
  }
}

export function writeSupportDonationsToDisk(donations: SupportDonationRecord[]): void {
  ensureDataDir();
  try {
    writeJsonFileAtomicSync(DONATIONS_FILE, donations, 'platform_support');
  } catch (err) {
    console.error('[platformSupportApiHandler] Error writing donations file:', err);
  }
}

let lastSupportDonationsCloudReconcileAt = 0;

function supportDonationTimestampMs(rec?: Partial<SupportDonationRecord> & { _updatedAt?: string; updatedAt?: string }): number {
  const candidates = [rec?.reviewedAt, rec?._updatedAt, rec?.updatedAt, rec?.submittedAt, rec?.createdAt];
  let best = 0;
  for (const c of candidates) {
    if (!c) continue;
    const ms = Date.parse(String(c));
    if (Number.isFinite(ms) && ms > best) best = ms;
  }
  return best;
}

async function reconcileSupportDonationsWithCloud(force = false): Promise<SupportDonationRecord[]> {
  const local = readSupportDonationsFromDisk();
  const now = Date.now();
  if (!force && local.length > 0 && now - lastSupportDonationsCloudReconcileAt < 30000) {
    return local;
  }
  lastSupportDonationsCloudReconcileAt = now;
  try {
    const cloudDocs = await listCollectionFromFirebaseServer<SupportDonationRecord>('platform_support_donations');
    if (!Array.isArray(cloudDocs) || cloudDocs.length === 0) {
      return local;
    }
    const mergedMap = new Map<string, SupportDonationRecord>();
    for (const item of local) {
      if (item && item.id) mergedMap.set(item.id, item);
    }
    let changed = false;
    for (const cloudItem of cloudDocs) {
      if (!cloudItem || !cloudItem.id) continue;
      const existing = mergedMap.get(cloudItem.id);
      if (!existing || supportDonationTimestampMs(cloudItem as any) >= supportDonationTimestampMs(existing as any)) {
        mergedMap.set(cloudItem.id, { ...(existing || {}), ...cloudItem });
        changed = true;
      }
    }
    const merged = Array.from(mergedMap.values()).sort(
      (a, b) => supportDonationTimestampMs(b as any) - supportDonationTimestampMs(a as any)
    );
    if (changed || merged.length !== local.length) {
      writeSupportDonationsToDisk(merged);
    }
    return merged;
  } catch {
    return local;
  }
}

async function persistSupportDonationToCloud(donation: SupportDonationRecord): Promise<boolean> {
  if (!donation?.id) return false;
  const ctx = getActiveFirebaseAuthContext();
  return saveDocToFirebaseServer('platform_support_donations', donation.id, {
    ...donation,
    id: donation.id,
    donorUid: (donation as any).donorUid || ctx.uid || 'super_admin',
    _updatedAt: new Date().toISOString(),
  }).catch(() => false);
}

export const DEFAULT_PLATFORM_SUPPORT_SETTINGS: PlatformSupportSettings = {
  presetAmountsMad: [100, 200, 300, 400, 500, 600, 1000, 1500, 2000, 3000, 4000, 5000],
  presetAmountsUsd: [10, 20, 30, 40, 50, 60, 100, 150, 200, 300, 400, 500],
  allowCustomAmount: true,
  minCustomAmountMad: 50,
  minCustomAmountUsd: 5,
  bankAccount: {
    enabled: true,
    accountHolder: 'SYOMAX منصة العمل الجمعوي - حساب دعم المنصة (SMART ASSOC SARL)',
    bankName: 'التجاري وفا بنك (Attijariwafa Bank)',
    rib: '007 780 0001234567890123 45',
    iban: 'MA64007780000123456789012345',
    additionalInstructions: 'يرجى كتابة «دعم المنصة» أو «رسوم الإعلان» في خانة موضوع التحويل البنكي، ثم إرفاق صورة الوصل من المعرض.',
    countriesMode: 'all',
    allowedCountries: ['المغرب'],
  },
  cashPlus: {
    enabled: true,
    beneficiaryName: 'SYOMAX منصة العمل الجمعوي (صندوق دعم وتطوير المنصة)',
    phone: '+212 661-234567',
    accountOrRef: 'CP-8849201',
    instructions: 'يمكنكم التوجه لأقرب وكالة كاش بليس بالمغرب وتقديم رقم الهاتف أو رقم المرجع، أو مسح رمز QR Code للدفع الفوري.',
    countriesMode: 'all',
    allowedCountries: ['المغرب'],
    qrCodeEnabled: false,
    qrCodeUrl: '',
    qrCodeFileName: '',
    qrCodeInstructions: 'امسح رمز الاستجابة السريعة (QR Code) عبر تطبيق كاش بليس لإتمام التحويل والدعم فوراً وبكل سهولة.',
  },
  creditCard: {
    enabled: true,
    gatewayName: 'بوابة البطاقات البنكية المباشرة (Visa / Mastercard / CMI)',
    instructions: 'معاملة إلكترونية فورية وآمنة 100% لدعم استمرارية وتطوير SYOMAX منصة العمل الجمعوي والإعلانات.',
    countriesMode: 'all',
    allowedCountries: [],
  },
  paypal: {
    enabled: true,
    email: '',
    paymentUrl: '',
    instructions: 'الدفع المباشر والآمن عبر حساب PayPal أو البطاقات البنكية الدولية لدعم برامج وتطوير SYOMAX منصة العمل الجمعوي.',
    clientId: '',
    mode: 'live',
    isConnected: false,
    countriesMode: 'all',
    allowedCountries: [],
  },
  customMethods: [],
  lastUpdated: COLD_EPOCH_ISO,
  updatedBy: 'الإدارة العامة للمنصة',
};

function ensureDataDir() {
  if (!fs.existsSync(DATA_DIR)) {
    fs.mkdirSync(DATA_DIR, { recursive: true });
  }
}

export function readSupportSettingsFromDisk(): PlatformSupportSettings {
  ensureDataDir();

  try {
    const parsed = readJsonFileSync<any>(SETTINGS_FILE, null);
    if (parsed && typeof parsed === 'object') {
      const ppConfig = readPayPalConfig();

      return {
        ...DEFAULT_PLATFORM_SUPPORT_SETTINGS,
        ...parsed,
        bankAccount: {
          ...DEFAULT_PLATFORM_SUPPORT_SETTINGS.bankAccount,
          ...(parsed.bankAccount || {}),
        },
        cashPlus: {
          ...DEFAULT_PLATFORM_SUPPORT_SETTINGS.cashPlus,
          ...(parsed.cashPlus || {}),
        },
        creditCard: {
          ...DEFAULT_PLATFORM_SUPPORT_SETTINGS.creditCard,
          ...(parsed.creditCard || {}),
        },
        paypal: (() => {
          const resolvedMode = ppConfig.mode || 'live';
          const candidateEmail =
            ppConfig.businessEmail || parsed.paypal?.email || DEFAULT_PLATFORM_SUPPORT_SETTINGS.paypal.email;
          const isSandboxEmail =
            /@business\.example\.com$/i.test(String(candidateEmail || '').trim()) ||
            /^sb-/i.test(String(candidateEmail || '').trim());
          return {
            ...DEFAULT_PLATFORM_SUPPORT_SETTINGS.paypal,
            ...(parsed.paypal || {}),
            clientId: ppConfig.clientId || '',
            mode: resolvedMode,
            isConnected: Boolean(ppConfig.isConnected && ppConfig.clientId && ppConfig.clientSecret),
            email: resolvedMode === 'live' && isSandboxEmail ? '' : candidateEmail,
          };
        })(),
        customMethods: Array.isArray(parsed.customMethods) ? parsed.customMethods : [],
      };
    }
  } catch (err) {
    console.error('[platformSupportApiHandler] Error reading settings file:', err);
  }

  const ppConfig = readPayPalConfig();
  const initialMode = ppConfig.mode || 'live';
  const initialEmail = ppConfig.businessEmail || DEFAULT_PLATFORM_SUPPORT_SETTINGS.paypal.email;
  const isInitialSandboxEmail =
    /@business\.example\.com$/i.test(String(initialEmail || '').trim()) ||
    /^sb-/i.test(String(initialEmail || '').trim());
  return {
    ...DEFAULT_PLATFORM_SUPPORT_SETTINGS,
    paypal: {
      ...DEFAULT_PLATFORM_SUPPORT_SETTINGS.paypal,
      clientId: ppConfig.clientId || '',
      mode: initialMode,
      isConnected: Boolean(ppConfig.isConnected && ppConfig.clientId && ppConfig.clientSecret),
      email: initialMode === 'live' && isInitialSandboxEmail ? '' : initialEmail,
    },
  };
}

export function writeSupportSettingsToDisk(settings: PlatformSupportSettings): void {
  ensureDataDir();
  try {
    writeJsonFileAtomicSync(SETTINGS_FILE, settings, 'platform_support');
  } catch (err) {
    console.error('[platformSupportApiHandler] Error writing settings file:', err);
  }
}

function sendJson(res: ServerResponse, statusCode: number, data: any, req?: IncomingMessage): boolean {
  sendSecureJson(req, res, statusCode, data);
  return true;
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

export async function handlePlatformSupportApi(req: IncomingMessage, res: ServerResponse): Promise<boolean> {
  const url = req.url || '';
  if (!url.startsWith('/api/platform-support')) {
    return false;
  }

  const method = req.method || 'GET';

  if (method === 'OPTIONS') {
    res.statusCode = 204;
    applyCorsAndSecurityHeaders(req, res, { isApi: true });
    res.end();
    return true;
  }

  try {
    // GET /api/platform-support/settings (Public support payment methods & preset amounts)
    if (method === 'GET' && (url === '/api/platform-support/settings' || url.startsWith('/api/platform-support/settings?'))) {
      let settings = readSupportSettingsFromDisk();
      try {
        const cloudDoc = await getDocFromFirebaseServer<any>('platform_support_settings', 'main');
        if (cloudDoc && typeof cloudDoc === 'object') {
          const isColdDisk = !settings.lastUpdated || settings.lastUpdated === COLD_EPOCH_ISO;
          const diskTs = isColdDisk ? 0 : Date.parse(String(settings.lastUpdated || '')) || 0;
          const cloudTs = Math.max(
            Date.parse(String(cloudDoc.lastUpdated || '')) || 0,
            Date.parse(String(cloudDoc._updatedAt || '')) || 0,
            Date.parse(String(cloudDoc.updatedAt || '')) || 0
          );
          if (isColdDisk || cloudTs > diskTs) {
            const mergedCloud: PlatformSupportSettings = {
              ...settings,
              ...cloudDoc,
              bankAccount: { ...settings.bankAccount, ...(cloudDoc.bankAccount || {}) },
              cashPlus: { ...settings.cashPlus, ...(cloudDoc.cashPlus || {}) },
              creditCard: { ...settings.creditCard, ...(cloudDoc.creditCard || {}) },
              paypal: { ...settings.paypal, ...(cloudDoc.paypal || {}) },
              customMethods: Array.isArray(cloudDoc.customMethods) ? cloudDoc.customMethods : settings.customMethods,
              lastUpdated: cloudDoc.lastUpdated || cloudDoc._updatedAt || cloudDoc.updatedAt || new Date().toISOString(),
            };
            writeSupportSettingsToDisk(mergedCloud);
            settings = readSupportSettingsFromDisk();
          }
        }
      } catch (cloudErr) {
        console.warn('[platformSupportApiHandler] Firestore support settings sync notice:', cloudErr);
      }
      return sendJson(res, 200, { success: true, settings }, req);
    }

    // POST /api/platform-support/settings (Platform Admin ONLY)
    if (method === 'POST' && url === '/api/platform-support/settings') {
      const caller = requirePlatformAdmin(req, res, ['donations_manage', 'payments_manage', 'platform_support_manage']);
      if (!caller) return true;

      const body = await readBody(req);
      const current = readSupportSettingsFromDisk();
      const { clientSecret: _discardSecret, ...safeIncomingPayPal } = body.paypal || {};
      const nowIso = new Date().toISOString();
      const updated: PlatformSupportSettings = {
        ...current,
        ...body,
        bankAccount: {
          ...current.bankAccount,
          ...(body.bankAccount || {}),
        },
        cashPlus: {
          ...current.cashPlus,
          ...(body.cashPlus || {}),
        },
        creditCard: {
          ...current.creditCard,
          ...(body.creditCard || {}),
        },
        paypal: {
          ...current.paypal,
          ...safeIncomingPayPal,
        },
        customMethods: Array.isArray(body.customMethods) ? body.customMethods : current.customMethods,
        lastUpdated: nowIso,
        updatedBy: caller.displayName || body.updatedBy || 'الإدارة العامة للمنصة',
      };

      const ppConfig = readPayPalConfig();
      updated.paypal = {
        ...updated.paypal,
        clientId: ppConfig.clientId || '',
        mode: ppConfig.mode || 'live',
        isConnected: Boolean(ppConfig.isConnected && ppConfig.clientId && ppConfig.clientSecret),
      };

      writeSupportSettingsToDisk(updated);
      const cloudPersisted = await saveDocToFirebaseServer('platform_support_settings', 'main', {
        ...updated,
        id: 'main',
        _updatedAt: nowIso,
      }).catch(() => false);

      return sendJson(res, 200, { success: true, cloudPersisted, settings: updated }, req);
    }

    // ==================== PLATFORM SUPPORT DONATIONS ENDPOINTS ====================
    // 1. GET /api/platform-support/donations
    if (method === 'GET' && (url === '/api/platform-support/donations' || url.startsWith('/api/platform-support/donations?'))) {
      const caller = resolveVerifiedCaller(req);
      const isPlatformAdmin = Boolean(
        caller &&
          (caller.role === 'master_super_admin' ||
            (caller.role === 'platform_sub_admin' &&
              (caller.platformPermissions?.donations_manage ||
                caller.platformPermissions?.payments_manage ||
                caller.platformPermissions?.platform_support_manage ||
                caller.platformPermissions?.reports_view)))
      );
      if (isPlatformAdmin) {
        authorizeSuperAdminCloudContextForCurrentRequest();
      }
      const donations = await reconcileSupportDonationsWithCloud(isPlatformAdmin);

      if (isPlatformAdmin) {
        return sendJson(res, 200, {
          success: true,
          donations,
          total: donations.length,
        }, req);
      }

      // Sanitize supporter PII & payment proof/card details for non-platform callers
      const sanitizedDonations = donations.map((d) => {
        const clone: Record<string, any> = { ...d };
        delete clone.donorPhone;
        delete clone.proofDocumentUrl;
        delete clone.proofFileName;
        delete clone.cardLast4;
        delete clone.transactionReference;
        delete clone.rejectionReason;
        return clone;
      });

      return sendJson(res, 200, {
        success: true,
        donations: sanitizedDonations,
        total: sanitizedDonations.length,
      }, req);
    }

    // 2. POST /api/platform-support/donations (Public support donation submission with rate limit & server status gate)
    if (method === 'POST' && (url === '/api/platform-support/donations' || url === '/api/platform-support/donations/submit')) {
      if (!enforceRateLimit(req, res, 'platform_support_donations', 15, 15 * 60 * 1000)) return true;

      const body = await readBody(req);
      const numAmount = Number(body.amount);
      if (!Number.isFinite(numAmount) || numAmount <= 0 || numAmount > 500000) {
        return sendJson(res, 400, { success: false, error: 'مبلغ المساهمة غير صالح.' }, req);
      }

      const proofCheck = validateSupportProofDataUrl(body.proofDocumentUrl);
      if (!proofCheck.ok) {
        return sendJson(res, 400, { success: false, error: (proofCheck as any).error }, req);
      }

      let safeProofUrl = body.proofDocumentUrl;
      if (typeof safeProofUrl === 'string' && safeProofUrl.startsWith('data:')) {
        safeProofUrl = offloadBase64ToDisk(safeProofUrl, 'platform_support') || '';
      }

      const donations = readSupportDonationsFromDisk();
      const now = new Date().toISOString();
      const isVerifiedByPayPal = Boolean(body.paypalOrderId && isOrderConfirmedByPayPal(body.paypalOrderId));

      const newDonation: SupportDonationRecord = {
        id: `sup_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`,
        type: 'platform_support',
        donorName: (body.donorName && String(body.donorName).trim()) || (body.supporterName && String(body.supporterName).trim()) || 'فاعل خير / داعم للمنصة',
        donorPhone: (body.donorPhone && String(body.donorPhone).trim()) || (body.supporterPhone && String(body.supporterPhone).trim()) || undefined,
        donorNote: body.donorNote || body.notes || undefined,
        amount: numAmount,
        currency: body.currency || 'MAD',
        paidAmount: body.paidAmount ? Number(body.paidAmount) : numAmount,
        paidCurrency: body.paidCurrency || body.currency || 'MAD',
        paymentMethod: body.paymentMethod || 'other',
        paypalOrderId: body.paypalOrderId,
        transactionId: body.transactionId,
        status: isVerifiedByPayPal ? 'confirmed' : 'pending',
        mode: body.mode || readPayPalConfig().mode || 'live',
        createdAt: now,
        submittedAt: now,
        reviewedAt: isVerifiedByPayPal ? now : undefined,
        reviewedBy: isVerifiedByPayPal ? 'PayPal Verified Gateway' : undefined,
        proofDocumentUrl: safeProofUrl,
        proofFileName: body.proofFileName,
        cardLast4: body.cardLast4,
        transactionReference: body.transactionReference || `SUP-${Date.now().toString().slice(-6)}`,
        country: body.country || (body.currency === 'MAD' ? 'المغرب' : 'دولي'),
      };

      donations.unshift(newDonation);
      writeSupportDonationsToDisk(donations);
      const cloudPersisted = await persistSupportDonationToCloud(newDonation);

      return sendJson(res, 201, {
        success: true,
        cloudPersisted,
        message: 'تم تسجيل مساهمة دعم المنصة بنجاح في حساب دعم المنصة.',
        donation: newDonation,
      }, req);
    }

    // 3. POST /api/platform-support/donations/:id/confirm (Platform Admin ONLY)
    if (method === 'POST' && url.includes('/confirm') && url.startsWith('/api/platform-support/donations/')) {
      const caller = requirePlatformAdmin(req, res, ['donations_manage', 'payments_manage', 'platform_support_manage']);
      if (!caller) return true;

      const donationId = url.replace('/api/platform-support/donations/', '').replace('/confirm', '').split('?')[0];
      const adminName = caller.displayName || 'الإدارة العامة للمنصة';
      const now = new Date().toISOString();

      const donations = await reconcileSupportDonationsWithCloud(true);
      const idx = donations.findIndex((d) => d.id === donationId);

      if (idx === -1) {
        return sendJson(res, 404, { success: false, error: 'سجل عملية الدعم غير موجود.' }, req);
      }

      donations[idx] = {
        ...donations[idx],
        status: 'confirmed',
        reviewedAt: now,
        reviewedBy: adminName,
      };

      writeSupportDonationsToDisk(donations);
      const cloudPersisted = await persistSupportDonationToCloud(donations[idx]);

      return sendJson(res, 200, {
        success: true,
        cloudPersisted,
        message: 'تم تأكيد استلام دعم المنصة بنجاح وتوثيقه في حساب دعم المنصة.',
        donation: donations[idx],
      }, req);
    }

    // 4. POST /api/platform-support/donations/:id/reject (Platform Admin ONLY)
    if (method === 'POST' && url.includes('/reject') && url.startsWith('/api/platform-support/donations/')) {
      const caller = requirePlatformAdmin(req, res, ['donations_manage', 'payments_manage', 'platform_support_manage']);
      if (!caller) return true;

      const donationId = url.replace('/api/platform-support/donations/', '').replace('/reject', '').split('?')[0];
      const body = await readBody(req).catch(() => ({}));
      const adminName = caller.displayName || 'الإدارة العامة للمنصة';
      const reason = body?.reason || 'تعذر التحقق من صحة معلومات الدفع أو الإشعار المرفق.';
      const now = new Date().toISOString();

      const donations = await reconcileSupportDonationsWithCloud(true);
      const idx = donations.findIndex((d) => d.id === donationId);

      if (idx === -1) {
        return sendJson(res, 404, { success: false, error: 'سجل عملية الدعم غير موجود.' }, req);
      }

      donations[idx] = {
        ...donations[idx],
        status: 'cancelled',
        rejectionReason: reason,
        reviewedAt: now,
        reviewedBy: adminName,
      };

      writeSupportDonationsToDisk(donations);
      const cloudPersisted = await persistSupportDonationToCloud(donations[idx]);

      return sendJson(res, 200, {
        success: true,
        cloudPersisted,
        message: 'تم رفض عملية الدعم وتوثيق السبب.',
        donation: donations[idx],
      }, req);
    }

    // 5. POST /api/platform-support/donations/sync (Platform Admin ONLY)
    if (method === 'POST' && url === '/api/platform-support/donations/sync') {
      if (!requirePlatformAdmin(req, res, ['donations_manage', 'payments_manage', 'platform_support_manage'])) return true;

      const body = await readBody(req);
      if (Array.isArray(body.donations)) {
        writeSupportDonationsToDisk(body.donations);
        await Promise.all(
          body.donations.slice(0, 100).map((d: SupportDonationRecord) => persistSupportDonationToCloud(d))
        ).catch(() => {});
        return sendJson(res, 200, { success: true, count: body.donations.length }, req);
      }
      return sendJson(res, 400, { success: false, error: 'بيانات التبرعات غير صالحة.' }, req);
    }

    return sendJson(res, 404, { success: false, error: 'Endpoint not found' }, req);
  } catch (err: any) {
    console.error('[platformSupportApiHandler error]', err);
    return sendJson(res, 500, { success: false, error: err?.message || 'Internal Server Error' }, req);
  }
}
