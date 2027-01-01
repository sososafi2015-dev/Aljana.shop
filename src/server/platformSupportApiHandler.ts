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
  ensureLocalImagePersistedToCloudFirestore,
} from './firebaseServerStorage';
import { getSuperAdminFirebaseOverrideAuth } from './firebaseAuthCredentials';
import {
  applyCorsAndSecurityHeaders,
  sendSecureJson,
  resolveVerifiedCaller,
  requirePlatformAdmin,
  enforceRateLimit,
  validateSafeUploadedBuffer,
} from './securityMiddleware';
import { calculatePaymentCommission } from '../utils/paymentCommissionEngine';
import { upsertVerifiedGatewayCommissionRecord, voidCommissionRecord } from './commissionLedger';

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

export async function persistSupportDonationToCloud(donation: SupportDonationRecord): Promise<boolean> {
  if (!donation?.id) return false;
  const ctx = getActiveFirebaseAuthContext();
  const hasActiveMasterToken = Boolean(
    ctx.firebaseIdToken &&
      ctx.uid &&
      ctx.emailVerified &&
      ctx.verifiedAdminRole === 'master_super_admin'
  );
  let overrideAuth: { idToken: string; uid: string; isSuperAdminOverride: true } | undefined;
  if (!hasActiveMasterToken) {
    const saAuth = await getSuperAdminFirebaseOverrideAuth().catch(() => undefined);
    if (saAuth?.idToken && saAuth?.uid) {
      overrideAuth = {
        idToken: saAuth.idToken,
        uid: saAuth.uid,
        isSuperAdminOverride: true,
      };
    }
  }
  const resolvedDonorUid =
    overrideAuth?.uid ||
    (hasActiveMasterToken ? ctx.uid : undefined) ||
    (donation as any).donorUid ||
    'super_admin';

  return saveDocToFirebaseServer(
    'platform_support_donations',
    donation.id,
    {
      ...donation,
      id: donation.id,
      donorUid: resolvedDonorUid,
      _updatedAt: new Date().toISOString(),
    },
    overrideAuth
  ).catch(() => false);
}

export const DEFAULT_PAYMENT_CONFIRMATION_PAGE_SETTINGS = {
  enabled: true,
  title: 'تم تأكيد نجاح عملية الدفع بنجاح',
  subtitle: 'تم التحقق رسمياً من معاملتك واعتمادها عبر الخادم وبوابة الدفع المعتمدة',
  thankYouMessage:
    'شكراً جزيلاً لثقتكم ومساهمتكم الكريمة في SYOMAX منصة العمل الجمعوي. تم تسجيل وتوثيق عمليتكم المالية بنجاح، ويسعدنا دائماً تقديم أفضل الخدمات لجمعيتكم والمجتمع.',
  detailsHeading: 'تفاصيل المعاملة المؤكدة',
  footerNote: 'معاملة إلكترونية موثقة ومحمية بالكامل عبر خادم المنصة وبوابة PayPal الرسمية.',
  returnButtonText: 'العودة إلى المنصة',
  logoUrl: '',
  primaryColor: '#059669',
  backgroundColor: '#f8fafc',
  cardColor: '#ffffff',
  textColor: '#0f172a',
  showAmount: true,
  showPaymentMethod: true,
  showTransactionId: true,
  autoRedirectEnabled: false,
  autoRedirectSeconds: 8,
};

function sanitizeServerHexColor(val: unknown, fallback: string): string {
  if (typeof val !== 'string') return fallback;
  const trimmed = val.trim();
  return /^#[0-9a-fA-F]{6}$/.test(trimmed) ? trimmed.toLowerCase() : fallback;
}

function sanitizeServerLogoUrl(val: unknown): string {
  if (typeof val !== 'string') return '';
  const trimmed = val.trim();
  if (!trimmed || trimmed.length > 2048) return '';
  if (trimmed.startsWith('/') && !trimmed.startsWith('//') && !trimmed.includes('\\')) {
    return trimmed;
  }
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol === 'https:' || parsed.protocol === 'http:') {
      return parsed.toString();
    }
  } catch {
    // invalid URL
  }
  return '';
}

function sanitizeServerConfirmationPageSettings(raw: any) {
  const src = raw && typeof raw === 'object' ? raw : {};
  const def = DEFAULT_PAYMENT_CONFIRMATION_PAGE_SETTINGS;
  const autoSecs = Number(src.autoRedirectSeconds);
  return {
    enabled: typeof src.enabled === 'boolean' ? src.enabled : def.enabled,
    title: typeof src.title === 'string' && src.title.trim() ? src.title.trim().slice(0, 240) : def.title,
    subtitle: typeof src.subtitle === 'string' ? src.subtitle.trim().slice(0, 400) : def.subtitle,
    thankYouMessage:
      typeof src.thankYouMessage === 'string' && src.thankYouMessage.trim()
        ? src.thankYouMessage.trim().slice(0, 2000)
        : def.thankYouMessage,
    detailsHeading:
      typeof src.detailsHeading === 'string' && src.detailsHeading.trim()
        ? src.detailsHeading.trim().slice(0, 160)
        : def.detailsHeading,
    footerNote:
      typeof src.footerNote === 'string' ? src.footerNote.trim().slice(0, 500) : def.footerNote,
    returnButtonText:
      typeof src.returnButtonText === 'string' && src.returnButtonText.trim()
        ? src.returnButtonText.trim().slice(0, 120)
        : def.returnButtonText,
    logoUrl: sanitizeServerLogoUrl(src.logoUrl),
    primaryColor: sanitizeServerHexColor(src.primaryColor, def.primaryColor),
    backgroundColor: sanitizeServerHexColor(src.backgroundColor, def.backgroundColor),
    cardColor: sanitizeServerHexColor(src.cardColor, def.cardColor),
    textColor: sanitizeServerHexColor(src.textColor, def.textColor),
    showAmount: typeof src.showAmount === 'boolean' ? src.showAmount : true,
    showPaymentMethod: typeof src.showPaymentMethod === 'boolean' ? src.showPaymentMethod : true,
    showTransactionId: typeof src.showTransactionId === 'boolean' ? src.showTransactionId : true,
    autoRedirectEnabled:
      typeof src.autoRedirectEnabled === 'boolean' ? src.autoRedirectEnabled : def.autoRedirectEnabled,
    autoRedirectSeconds:
      Number.isFinite(autoSecs) && autoSecs >= 3 && autoSecs <= 60 ? Math.round(autoSecs) : def.autoRedirectSeconds,
    updatedAt: typeof src.updatedAt === 'string' ? src.updatedAt : undefined,
  };
}

export const DEFAULT_PLATFORM_SUPPORT_SETTINGS: PlatformSupportSettings = {
  presetAmountsMad: [100, 200, 300, 400, 500, 600, 1000, 1500, 2000, 3000, 4000, 5000],
  presetAmountsUsd: [10, 20, 30, 40, 50, 60, 100, 150, 200, 300, 400, 500],
  allowCustomAmount: true,
  minCustomAmountMad: 50,
  minCustomAmountUsd: 5,
  bankAccount: {
    enabled: true,
    accountHolder: 'youssef rebbahi',
    bankName: 'التجاري وفا بنك (Attijariwafa Bank)',
    rib: '007590000708570030085640',
    iban: 'MA64007590000708570030085640',
    additionalInstructions: 'يرجى كتابة «دعم المنصة» أو «رسوم الإعلان» في خانة موضوع التحويل البنكي، ثم إرفاق صورة الوصل من المعرض.',
    countriesMode: 'all',
    allowedCountries: [],
  },
  cihBankAccount: {
    enabled: true,
    accountHolder: 'youssef rebbahi',
    bankName: 'سياش بنك (CIH Bank)',
    rib: '230590387709621103240016',
    iban: 'MA6423059038770621103240016',
    additionalInstructions: 'يرجى كتابة «دعم المنصة» أو «رسوم الإعلان» في خانة موضوع التحويل البنكي، ثم إرفاق صورة الوصل من المعرض.',
    countriesMode: 'all',
    allowedCountries: [],
  },
  cashPlus: {
    enabled: true,
    beneficiaryName: 'youssef rebbahi',
    phone: '0718861646',
    accountOrRef: 'E76X7N6A',
    instructions: 'يمكنكم التوجه لأقرب وكالة كاش بليس بالمغرب وتقديم رقم الهاتف أو رقم المرجع، ثم إرفاق صورة واضحة لوصل الإيداع من المعرض.',
    countriesMode: 'specific',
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
  confirmationPage: DEFAULT_PAYMENT_CONFIRMATION_PAGE_SETTINGS,
  _unifiedBankMigrationV3: true,
  lastUpdated: COLD_EPOCH_ISO,
  updatedBy: 'الإدارة العامة للمنصة',
};

function isLegacyUnmigratedSupportDoc(obj: any): boolean {
  if (!obj || typeof obj !== 'object') return false;
  if (obj._unifiedBankMigrationV3 === true) return false;
  if (!obj.cihBankAccount) return true;
  return /007\s*780|2305\s*9038|CP-8849201|835780030017096516760223|\+212\s*661-234567|SMART ASSOC SARL|SYOMAX منصة العمل الجمعوي/i.test(
    JSON.stringify({ bank: obj.bankAccount, cash: obj.cashPlus })
  );
}

function normalizeServerSupportSettings(raw: any): PlatformSupportSettings {
  const src = raw && typeof raw === 'object' ? raw : {};
  const ppConfig = readPayPalConfig();
  const upgradeLegacy = isLegacyUnmigratedSupportDoc(src);
  const srcBank = src.bankAccount || {};
  const srcCih = src.cihBankAccount || {};
  const srcCash = src.cashPlus || {};
  const def = DEFAULT_PLATFORM_SUPPORT_SETTINGS;
  const defCih = def.cihBankAccount!;

  const resolvedMode = ppConfig.mode || 'live';
  const candidateEmail =
    ppConfig.businessEmail || src.paypal?.email || def.paypal.email;
  const isSandboxEmail =
    /@business\.example\.com$/i.test(String(candidateEmail || '').trim()) ||
    /^sb-/i.test(String(candidateEmail || '').trim());

  return {
    ...def,
    ...src,
    _unifiedBankMigrationV3: true,
    bankAccount: upgradeLegacy
      ? {
          ...def.bankAccount,
          enabled: typeof srcBank.enabled === 'boolean' ? srcBank.enabled : def.bankAccount.enabled,
          additionalInstructions:
            typeof srcBank.additionalInstructions === 'string'
              ? srcBank.additionalInstructions
              : def.bankAccount.additionalInstructions,
          countriesMode: 'all',
          allowedCountries: [],
        }
      : {
          ...def.bankAccount,
          ...srcBank,
          countriesMode: srcBank.countriesMode || 'all',
          allowedCountries: Array.isArray(srcBank.allowedCountries) ? srcBank.allowedCountries : [],
        },
    cihBankAccount: upgradeLegacy
      ? {
          ...defCih,
          enabled: true,
          countriesMode: 'all',
          allowedCountries: [],
        }
      : {
          ...defCih,
          ...srcCih,
          countriesMode: srcCih.countriesMode || 'all',
          allowedCountries: Array.isArray(srcCih.allowedCountries) ? srcCih.allowedCountries : [],
        },
    cashPlus: upgradeLegacy
      ? {
          ...def.cashPlus,
          enabled: typeof srcCash.enabled === 'boolean' ? srcCash.enabled : def.cashPlus.enabled,
          instructions:
            typeof srcCash.instructions === 'string' ? srcCash.instructions : def.cashPlus.instructions,
          qrCodeEnabled: typeof srcCash.qrCodeEnabled === 'boolean' ? srcCash.qrCodeEnabled : false,
          qrCodeUrl: typeof srcCash.qrCodeUrl === 'string' ? srcCash.qrCodeUrl : '',
          qrCodeFileName: typeof srcCash.qrCodeFileName === 'string' ? srcCash.qrCodeFileName : '',
          qrCodeInstructions:
            typeof srcCash.qrCodeInstructions === 'string'
              ? srcCash.qrCodeInstructions
              : def.cashPlus.qrCodeInstructions,
          countriesMode: 'specific',
          allowedCountries: ['المغرب'],
        }
      : {
          ...def.cashPlus,
          ...srcCash,
          countriesMode: srcCash.countriesMode || 'specific',
          allowedCountries:
            Array.isArray(srcCash.allowedCountries) && srcCash.allowedCountries.length > 0
              ? srcCash.allowedCountries
              : ['المغرب'],
        },
    creditCard: {
      ...def.creditCard,
      ...(src.creditCard || {}),
    },
    paypal: {
      ...def.paypal,
      ...(src.paypal || {}),
      clientId: ppConfig.clientId || '',
      mode: resolvedMode,
      isConnected: Boolean(ppConfig.isConnected && ppConfig.clientId && ppConfig.clientSecret),
      email: resolvedMode === 'live' && isSandboxEmail ? '' : candidateEmail,
    },
    customMethods: Array.isArray(src.customMethods) ? src.customMethods : [],
    confirmationPage: sanitizeServerConfirmationPageSettings(src.confirmationPage),
  };
}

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
      return normalizeServerSupportSettings(parsed);
    }
  } catch (err) {
    console.error('[platformSupportApiHandler] Error reading settings file:', err);
  }

  return normalizeServerSupportSettings(DEFAULT_PLATFORM_SUPPORT_SETTINGS);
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
            const normalizedCloud = normalizeServerSupportSettings({
              ...settings,
              ...cloudDoc,
              lastUpdated: cloudDoc.lastUpdated || cloudDoc._updatedAt || cloudDoc.updatedAt || new Date().toISOString(),
            });
            writeSupportSettingsToDisk(normalizedCloud);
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
      const updated: PlatformSupportSettings = normalizeServerSupportSettings({
        ...current,
        ...body,
        bankAccount: {
          ...current.bankAccount,
          ...(body.bankAccount || {}),
        },
        cihBankAccount: {
          ...(current.cihBankAccount || DEFAULT_PLATFORM_SUPPORT_SETTINGS.cihBankAccount),
          ...(body.cihBankAccount || {}),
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
        confirmationPage: sanitizeServerConfirmationPageSettings(
          body.confirmationPage || current.confirmationPage
        ),
        _unifiedBankMigrationV3: true,
        lastUpdated: nowIso,
        updatedBy: caller.displayName || body.updatedBy || 'الإدارة العامة للمنصة',
      });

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

      const resolvedMethod = String(body.paymentMethod || 'other').trim();
      const isManualTransferMethod =
        resolvedMethod === 'bank_transfer' ||
        resolvedMethod === 'bank_transfer_cih' ||
        resolvedMethod === 'cash_plus';
      const rawProof = typeof body.proofDocumentUrl === 'string' ? body.proofDocumentUrl.trim() : '';

      if (isManualTransferMethod && !rawProof) {
        return sendJson(
          res,
          400,
          { success: false, error: 'يرجى إرفاق صورة إثبات التحويل البنكي أو وصل الدفع للمتابعة.' },
          req
        );
      }

      const proofCheck = validateSupportProofDataUrl(rawProof);
      if (!proofCheck.ok) {
        return sendJson(res, 400, { success: false, error: (proofCheck as any).error }, req);
      }

      let safeProofUrl = rawProof;
      if (typeof safeProofUrl === 'string' && safeProofUrl.startsWith('data:')) {
        safeProofUrl = offloadBase64ToDisk(safeProofUrl, 'support_receipt') || '';
        if (!safeProofUrl || safeProofUrl.startsWith('data:')) {
          return sendJson(res, 400, { success: false, error: 'تعذر حفظ صورة إثبات الدفع المرفقة.' }, req);
        }
      }

      const donations = readSupportDonationsFromDisk();
      const now = new Date().toISOString();
      const isVerifiedByPayPal = Boolean(body.paypalOrderId && isOrderConfirmedByPayPal(body.paypalOrderId));
      const donationStatus = isVerifiedByPayPal ? 'confirmed' : 'pending';
      const resolvedPaidAmt = body.paidAmount ? Number(body.paidAmount) : undefined;
      const resolvedPaidOrig = body.paidOriginalAmount ? Number(body.paidOriginalAmount) : undefined;
      const resolvedPaidCurr = body.paidCurrency || body.currency || 'MAD';
      const comm = calculatePaymentCommission({
        originalAmount: numAmount,
        currency: body.currency || 'MAD',
        paymentMethod: resolvedMethod,
        status: donationStatus,
        paidOriginalAmount: resolvedPaidOrig,
        paidGrossAmount: resolvedPaidAmt,
        paidCurrency: resolvedPaidCurr,
      });

      const newDonation: SupportDonationRecord = {
        id: `sup_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`,
        type: 'platform_support',
        donorName: (body.donorName && String(body.donorName).trim()) || (body.supporterName && String(body.supporterName).trim()) || 'فاعل خير / داعم للمنصة',
        donorPhone: (body.donorPhone && String(body.donorPhone).trim()) || (body.supporterPhone && String(body.supporterPhone).trim()) || undefined,
        donorNote: body.donorNote || body.notes || undefined,
        amount: numAmount,
        originalAmount: comm.originalAmount,
        currency: body.currency || 'MAD',
        paidAmount: comm.paidGrossAmount ?? resolvedPaidAmt ?? comm.grossAmount,
        paidCurrency: resolvedPaidCurr,
        paymentMethod: resolvedMethod,
        paypalOrderId: body.paypalOrderId,
        transactionId: body.transactionId,
        status: donationStatus,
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
        grossAmount: comm.grossAmount,
        commissionRate: comm.commissionRate,
        commissionAmount: comm.commissionAmount,
        netAmount: comm.netAmount,
        ...(comm.paidGrossAmount !== undefined
          ? {
              paidOriginalAmount: comm.paidOriginalAmount,
              paidGrossAmount: comm.paidGrossAmount,
              paidCommissionAmount: comm.paidCommissionAmount,
              paidNetAmount: comm.paidNetAmount,
            }
          : {}),
        commissionStatus: comm.commissionStatus,
      };

      if (comm.isCountable) {
        const commRec = await upsertVerifiedGatewayCommissionRecord({
          sourceRecordId: newDonation.id,
          purpose: 'platform_support',
          payerName: newDonation.donorName,
          paymentMethod: newDonation.paymentMethod,
          paypalOrderId: newDonation.paypalOrderId,
          transactionId: newDonation.transactionId,
          mode: newDonation.mode,
          originalAmount: comm.originalAmount,
          grossAmount: comm.grossAmount,
          currency: comm.currency,
          paidOriginalAmount: comm.paidOriginalAmount,
          paidGrossAmount: comm.paidGrossAmount,
          paidCurrency: comm.paidCurrency,
          status: 'confirmed',
        });
        if (commRec) {
          newDonation.commissionRecordId = commRec.id;
        }
      }

      donations.unshift(newDonation);
      writeSupportDonationsToDisk(donations);

      if (safeProofUrl && typeof safeProofUrl === 'string' && safeProofUrl.startsWith('/api/images/')) {
        const saAuth = await getSuperAdminFirebaseOverrideAuth().catch(() => undefined);
        await ensureLocalImagePersistedToCloudFirestore(safeProofUrl, {
          tenantId: 'portal',
          category: 'support_receipts',
          originalName: body.proofFileName,
          uploadedBy: newDonation.donorName,
          overrideAuth:
            saAuth?.idToken && saAuth?.uid
              ? { idToken: saAuth.idToken, uid: saAuth.uid, isSuperAdminOverride: true }
              : undefined,
        }).catch(() => false);
      }

      const cloudPersisted = await persistSupportDonationToCloud(newDonation);

      return sendJson(res, 201, {
        success: true,
        cloudPersisted,
        message: isVerifiedByPayPal
          ? 'تم التحقق من الدفع وتوثيق مساهمة دعم المنصة بنجاح.'
          : 'شكراً لكم! تم استلام طلب تأكيد الدفع وإثبات التحويل بنجاح، والعملية الآن قيد المراجعة الإدارية.',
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

      const targetDonation = donations[idx];
      const confirmedComm = calculatePaymentCommission({
        originalAmount: Number(targetDonation.originalAmount ?? targetDonation.amount) || 0,
        currency: targetDonation.currency || 'MAD',
        paymentMethod: targetDonation.paymentMethod,
        status: 'confirmed',
        paidOriginalAmount: targetDonation.paidOriginalAmount ?? targetDonation.paidNetAmount,
        paidGrossAmount: targetDonation.paidGrossAmount ?? targetDonation.paidAmount,
        paidCurrency: targetDonation.paidCurrency,
      });

      donations[idx] = {
        ...targetDonation,
        status: 'confirmed',
        reviewedAt: now,
        reviewedBy: adminName,
        originalAmount: confirmedComm.originalAmount,
        grossAmount: confirmedComm.grossAmount,
        commissionRate: confirmedComm.commissionRate,
        commissionAmount: confirmedComm.commissionAmount,
        netAmount: confirmedComm.netAmount,
        ...(confirmedComm.paidGrossAmount !== undefined
          ? {
              paidOriginalAmount: confirmedComm.paidOriginalAmount,
              paidGrossAmount: confirmedComm.paidGrossAmount,
              paidCommissionAmount: confirmedComm.paidCommissionAmount,
              paidNetAmount: confirmedComm.paidNetAmount,
            }
          : {}),
        commissionStatus: confirmedComm.commissionStatus,
      };

      if (confirmedComm.isCountable) {
        const commRec = await upsertVerifiedGatewayCommissionRecord({
          sourceRecordId: donations[idx].id,
          purpose: 'platform_support',
          payerName: donations[idx].donorName,
          paymentMethod: donations[idx].paymentMethod,
          paypalOrderId: donations[idx].paypalOrderId,
          transactionId: donations[idx].transactionId,
          mode: donations[idx].mode,
          originalAmount: confirmedComm.originalAmount,
          grossAmount: confirmedComm.grossAmount,
          currency: confirmedComm.currency,
          paidOriginalAmount: confirmedComm.paidOriginalAmount,
          paidGrossAmount: confirmedComm.paidGrossAmount,
          paidCurrency: confirmedComm.paidCurrency,
          status: 'confirmed',
        });
        if (commRec) {
          donations[idx].commissionRecordId = commRec.id;
        }
      }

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

      const targetDonation = donations[idx];
      const rejectedComm = calculatePaymentCommission({
        originalAmount: Number(targetDonation.originalAmount ?? targetDonation.amount) || 0,
        currency: targetDonation.currency || 'MAD',
        paymentMethod: targetDonation.paymentMethod,
        status: 'cancelled',
      });

      donations[idx] = {
        ...targetDonation,
        status: 'cancelled',
        rejectionReason: reason,
        reviewedAt: now,
        reviewedBy: adminName,
        originalAmount: rejectedComm.originalAmount,
        grossAmount: rejectedComm.grossAmount,
        commissionRate: 0,
        commissionAmount: 0,
        netAmount: 0,
        commissionStatus: rejectedComm.isEligibleMethod ? 'excluded_failed' : 'excluded_method',
      };

      await voidCommissionRecord({
        commissionId: targetDonation.commissionRecordId,
        orderId: targetDonation.paypalOrderId,
        captureId: targetDonation.transactionId,
        sourceRecordId: targetDonation.id,
        targetStatus: 'cancelled',
        reason,
        actorName: adminName,
      }).catch(() => null);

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
