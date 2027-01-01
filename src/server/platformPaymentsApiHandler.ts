import type { IncomingMessage, ServerResponse } from 'http';
import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import { readTenantsFromDisk, writeTenantsToDisk } from './tenantsApiHandler';
import {
  readSupportDonationsFromDisk,
  writeSupportDonationsToDisk,
  persistSupportDonationToCloud,
} from './platformSupportApiHandler';
import { getSuperAdminFirebaseOverrideAuth } from './firebaseAuthCredentials';
import {
  saveDocToFirebaseServer,
  getDocFromFirebaseServer,
  listCollectionFromFirebaseServer,
  deleteDocFromFirebaseServer,
  ensureLocalImagePersistedToCloudFirestore,
  isFirestoreReadQuotaCoolingDown,
  hasPendingCloudSyncForCollection,
} from './firebaseServerStorage';
import {
  COLD_EPOCH_ISO,
  offloadBase64ToDisk,
  readJsonFileSync,
  writeJsonFileAtomicSync,
} from './storageEngine';
import {
  applyCorsAndSecurityHeaders,
  sendSecureJson,
  resolveVerifiedCaller,
  requirePlatformAdmin,
  requireTenantAdmin,
  enforceRateLimit,
  validateSafeUploadedBuffer,
} from './securityMiddleware';
import { isOrderConfirmedByPayPal, readPayPalConfig } from './paypalApiHandler';
import { readSupportSettingsFromDisk } from './platformSupportApiHandler';
import { calculatePaymentCommission } from '../utils/paymentCommissionEngine';
import { upsertVerifiedGatewayCommissionRecord, voidCommissionRecord } from './commissionLedger';

const DATA_DIR = path.join(process.cwd(), 'data');
const PAYMENTS_FILE = path.join(DATA_DIR, 'platform_payments.json');
const SETTINGS_FILE = path.join(DATA_DIR, 'platform_payment_settings.json');

function validateDataUrlBeforeOffload(val: any): { ok: true } | { ok: false; error: string } {
  if (typeof val !== 'string' || !val.startsWith('data:')) return { ok: true };
  const commaIdx = val.indexOf(',');
  if (commaIdx === -1) return { ok: false, error: 'صيغة ملف الإثبات المرفق غير صالحة.' };
  const header = val.slice(5, commaIdx);
  const declaredMime = header.split(';')[0].trim();
  const base64Part = val.slice(commaIdx + 1);
  if (!header.includes(';base64')) {
    return { ok: false, error: 'يُمنع رفع مستندات نصية غير مشفرة بـ Base64.' };
  }
  const buf = Buffer.from(base64Part, 'base64');
  const check = validateSafeUploadedBuffer(buf, declaredMime);
  if (!check.ok) return { ok: false, error: check.error };
  return { ok: true };
}

let paymentsCloudReconcileLastTs = 0;
const PAYMENTS_RECONCILE_TTL_MS = 5 * 60_000;

function ensureDataDir() {
  if (!fs.existsSync(DATA_DIR)) {
    fs.mkdirSync(DATA_DIR, { recursive: true });
  }
}

function isValidAssociationPaymentRecord(p: any): boolean {
  if (!p || typeof p !== 'object') return false;
  if (!p.id || typeof p.id !== 'string') return false;
  if (p.type === 'platform_support' || p.type === 'support' || p.tenantId === 'platform' || p.tenantId === 'platform_support') {
    return false;
  }
  if (!p.tenantId || typeof p.tenantId !== 'string' || !p.tenantId.trim()) {
    return false;
  }
  return true;
}

function sanitizePaymentRecordForStorage(raw: any): any {
  if (!raw || typeof raw !== 'object') return raw;
  const clone = { ...raw };
  if (typeof clone.proofDocumentUrl === 'string' && clone.proofDocumentUrl.startsWith('data:')) {
    clone.proofDocumentUrl = offloadBase64ToDisk(clone.proofDocumentUrl, 'payment_proof');
  }
  return clone;
}

async function persistPaymentToCloudFirestore(payment: any): Promise<void> {
  if (!isValidAssociationPaymentRecord(payment)) return;
  const sanitized = sanitizePaymentRecordForStorage(payment);
  await saveDocToFirebaseServer('tenant_payments', sanitized.id, {
    ...sanitized,
    _updatedAt: sanitized._updatedAt || sanitized.reviewedAt || sanitized.submittedAt || new Date().toISOString(),
  });
}

export async function reconcilePaymentsFromCloudFirestore(force = false): Promise<any[]> {
  const localPayments = readPaymentsFromDisk();
  if (isFirestoreReadQuotaCoolingDown() || hasPendingCloudSyncForCollection('tenant_payments')) {
    return localPayments;
  }
  if (!force && Date.now() - paymentsCloudReconcileLastTs < PAYMENTS_RECONCILE_TTL_MS) {
    return localPayments;
  }
  paymentsCloudReconcileLastTs = Date.now();

  try {
    const cloudPayments = await listCollectionFromFirebaseServer<any>('tenant_payments');
    const mergedMap = new Map<string, any>();

    for (const lp of localPayments) {
      if (isValidAssociationPaymentRecord(lp)) {
        mergedMap.set(lp.id, lp);
      }
    }

    let changed = false;
    if (Array.isArray(cloudPayments)) {
      for (const rawCp of cloudPayments) {
        if (!isValidAssociationPaymentRecord(rawCp)) continue;
        const cp = sanitizePaymentRecordForStorage(rawCp);
        const existing = mergedMap.get(cp.id);
        if (!existing) {
          mergedMap.set(cp.id, cp);
          changed = true;
        } else {
          const cloudTs = new Date(cp._updatedAt || cp.reviewedAt || cp.paymentVerifiedAt || cp.submittedAt || cp.createdAt || 0).getTime();
          const localTs = new Date(existing._updatedAt || existing.reviewedAt || existing.paymentVerifiedAt || existing.submittedAt || existing.createdAt || 0).getTime();
          const statusPriority: Record<string, number> = { confirmed: 4, rejected: 3, verified: 2, pending: 1 };
          const cloudPri = statusPriority[cp.status] || 0;
          const localPri = statusPriority[existing.status] || 0;
          if (cloudTs > localTs || (cloudTs === localTs && cloudPri > localPri)) {
            mergedMap.set(cp.id, {
              ...existing,
              ...cp,
              proofDocumentUrl: cp.proofDocumentUrl || existing.proofDocumentUrl,
            });
            changed = true;
          }
        }
      }
    }

    // Reconcile with tenants: if a tenant is already active, mark any stale pending activation payment as confirmed
    const tenants = readTenantsFromDisk();
    const tenantMap = new Map<string, any>();
    for (const t of tenants) {
      if (t && t.id) tenantMap.set(t.id, t);
    }

    const paymentsToSyncBack: any[] = [];
    for (const [payId, pay] of mergedMap.entries()) {
      const t = tenantMap.get(pay.tenantId);
      if (t && t.status === 'active' && (!pay.type || pay.type === 'activation') && (pay.status === 'pending' || pay.status === 'verified')) {
        const nowIso = new Date().toISOString();
        const updatedPay = {
          ...pay,
          status: 'confirmed',
          paymentVerified: true,
          reviewedAt: pay.reviewedAt || t.updatedAt || nowIso,
          reviewedBy: pay.reviewedBy || 'الإدارة العامة',
          _updatedAt: nowIso,
        };
        mergedMap.set(payId, updatedPay);
        paymentsToSyncBack.push(updatedPay);
        changed = true;
      }
    }

    const mergedList = Array.from(mergedMap.values()).sort(
      (a, b) => new Date(b.submittedAt || b.createdAt || 0).getTime() - new Date(a.submittedAt || a.createdAt || 0).getTime()
    );

    if (changed) {
      writePaymentsToDisk(mergedList, false);
      if (paymentsToSyncBack.length > 0) {
        Promise.all(paymentsToSyncBack.map((p) => persistPaymentToCloudFirestore(p).catch(() => {}))).catch(() => {});
      }
    }
    return mergedList;
  } catch (err) {
    console.warn('[platformPaymentsApiHandler] Firestore payments reconciliation notice:', err);
    return localPayments;
  }
}

export function readPaymentsFromDisk(): any[] {
  ensureDataDir();
  try {
    const parsed = readJsonFileSync<any>(PAYMENTS_FILE, () => []);
    if (!Array.isArray(parsed)) return [];

    // Isolate and migrate any platform support payments to the dedicated support donations file
    const supportRecords = parsed.filter(
      (p) => p && (p.type === 'platform_support' || p.type === 'support' || p.tenantId === 'platform' || p.tenantId === 'platform_support')
    );
    if (supportRecords.length > 0) {
      try {
        const donations = readSupportDonationsFromDisk();
        const existingIds = new Set(donations.map((d) => d.id));
        let changed = false;
        for (const sp of supportRecords) {
          if (!existingIds.has(sp.id)) {
            donations.unshift({
              ...sp,
              type: 'platform_support',
              donorName: sp.donorName || sp.ownerName || 'فاعل خير / داعم للمنصة',
              donorPhone: sp.donorPhone || sp.ownerPhone || '',
            });
            existingIds.add(sp.id);
            changed = true;
          }
        }
        if (changed) {
          writeSupportDonationsToDisk(donations);
        }
      } catch (err) {
        console.error('[platformPaymentsApiHandler] Error isolating support payments:', err);
      }

      const associationPaymentsOnly = parsed.filter(isValidAssociationPaymentRecord).map(sanitizePaymentRecordForStorage);
      try {
        writeJsonFileAtomicSync(PAYMENTS_FILE, associationPaymentsOnly, 'payment_proof');
      } catch {}
      return associationPaymentsOnly;
    }

    const validOnly = parsed.filter(isValidAssociationPaymentRecord).map(sanitizePaymentRecordForStorage);
    if (validOnly.length !== parsed.length) {
      try {
        writeJsonFileAtomicSync(PAYMENTS_FILE, validOnly, 'payment_proof');
      } catch {}
    }
    return validOnly;
  } catch (err) {
    console.error('[platformPaymentsApiHandler] Error reading platform_payments.json:', err);
    return [];
  }
}

export function writePaymentsToDisk(payments: any[], syncFirestore = true): void {
  ensureDataDir();
  try {
    const associationPaymentsOnly = payments
      .filter(isValidAssociationPaymentRecord)
      .map(sanitizePaymentRecordForStorage);
    writeJsonFileAtomicSync(PAYMENTS_FILE, associationPaymentsOnly, 'payment_proof');
    paymentsCloudReconcileLastTs = Date.now();
    if (syncFirestore) {
      Promise.all(
        associationPaymentsOnly.map((p) => persistPaymentToCloudFirestore(p).catch(() => {}))
      ).catch(() => {});
    }
  } catch (err) {
    console.error('[platformPaymentsApiHandler] Error writing platform_payments.json:', err);
  }
}

const defaultServerPaymentSettings = {
  activationFeeMad: 180,
  activationFeeUsd: 18,
  activationNoticeText:
    'لا يُسمح بالدخول إلى لوحة التحكم أو استخدام واجهة المنصة أو عرضها للعموم قبل تسديد مبلغ الاشتراك المطلوب والحصول على موافقة الإدارة العامة.',
  adCreationFeeMad: 199,
  adCreationFeeUsd: 20,
  exchangeRate: 10,
  bankAccount: {
    enabled: true,
    accountHolder: 'youssef rebbahi',
    bankName: 'التجاري وفا بنك (Attijariwafa Bank)',
    rib: '007590000708570030085640',
    iban: 'MA64007590000708570030085640',
    additionalInstructions:
      'يرجى كتابة اسم الجمعية أو «دعم المنصة» في خانة موضوع التحويل البنكي، ثم إرفاق صورة أو ملف PDF لإشعار التحويل.',
    countriesMode: 'all',
    allowedCountries: [] as string[],
  },
  cihBankAccount: {
    enabled: true,
    accountHolder: 'youssef rebbahi',
    bankName: 'سياش بنك (CIH Bank)',
    rib: '230590387709621103240016',
    iban: 'MA6423059038770621103240016',
    additionalInstructions:
      'يرجى كتابة اسم الجمعية أو «دعم المنصة» في خانة موضوع التحويل البنكي، ثم إرفاق صورة أو ملف PDF لإشعار التحويل.',
    countriesMode: 'all',
    allowedCountries: [] as string[],
  },
  cashPlus: {
    enabled: true,
    beneficiaryName: 'youssef rebbahi',
    phone: '0718861646',
    accountOrRef: 'E76X7N6A',
    instructions:
      'يمكنكم التوجه لأقرب وكالة كاش بليس بالمغرب وتقديم رقم الهاتف أو رقم المرجع أعلاه، ثم رفع صورة واضحة لوصل الإيداع من معرض الهاتف أو مدير الملفات وإرفاقه هنا.',
    countriesMode: 'specific',
    allowedCountries: ['المغرب'],
    qrCodeEnabled: false,
    qrCodeUrl: '',
    qrCodeFileName: '',
    qrCodeInstructions: 'امسح رمز الاستجابة السريعة (QR Code) عبر تطبيق كاش بليس لإتمام التحويل فوراً وبكل سهولة.',
  },
  creditCard: {
    enabled: true,
    gatewayName: 'بوابة البطاقات البنكية الآمنة (CMI / Visa & Mastercard 3D-Secure)',
    instructions: 'معاملة إلكترونية فورية ومؤمنة 100% بتشفير SSL عالي الأمان لبطاقات الائتمان المغربية والدولية.',
  },
  paypal: {
    enabled: true,
    email: '',
    mode: 'live',
    instructions: 'إتمام عملية الدفع الآمن عبر حساب PayPal أو البطاقات الدولية المعتمدة من أي دولة حول العالم.',
  },
  _unifiedBankMigrationV3: true,
  lastUpdated: COLD_EPOCH_ISO,
  updatedBy: 'الإدارة العامة للمنصة',
};

function pickStrField(inVal: any, baseVal: any, defVal: string): string {
  if (typeof inVal === 'string') return inVal;
  if (typeof baseVal === 'string') return baseVal;
  return defVal;
}

function isLegacyUnmigratedPaymentDoc(obj: any): boolean {
  if (!obj || typeof obj !== 'object') return false;
  if (obj._unifiedBankMigrationV3 === true) return false;
  if (!obj.cihBankAccount) return true;
  return /007\s*780|2305\s*9038|CP-8849201|835780030017096516760223|\+212\s*661-234567|SMART ASSOC SARL|SYOMAX منصة العمل الجمعوي/i.test(
    JSON.stringify({ bank: obj.bankAccount, cash: obj.cashPlus })
  );
}

function mergePaymentSettingsSafe(base: any, incoming: any): any {
  const defBank = defaultServerPaymentSettings.bankAccount;
  const defCih = defaultServerPaymentSettings.cihBankAccount;
  const defCash = defaultServerPaymentSettings.cashPlus;
  const defCard = defaultServerPaymentSettings.creditCard;
  const defPaypal = defaultServerPaymentSettings.paypal;
  const baseBank = base?.bankAccount || {};
  const inBank = incoming?.bankAccount || {};
  const baseCih = base?.cihBankAccount || {};
  const inCih = incoming?.cihBankAccount || {};
  const baseCash = base?.cashPlus || {};
  const inCash = incoming?.cashPlus || {};
  const baseCard = base?.creditCard || {};
  const inCard = incoming?.creditCard || {};
  const basePaypal = base?.paypal || {};
  const inPaypal = incoming?.paypal || {};

  const upgradeIncomingFromLegacy = isLegacyUnmigratedPaymentDoc(incoming);

  const mergedBank = upgradeIncomingFromLegacy
    ? {
        ...defBank,
        enabled: inBank.enabled ?? baseBank.enabled ?? defBank.enabled,
        additionalInstructions: pickStrField(inBank.additionalInstructions, baseBank.additionalInstructions, defBank.additionalInstructions),
        countriesMode: 'all',
        allowedCountries: [],
      }
    : {
        ...defBank,
        ...baseBank,
        ...inBank,
        enabled: inBank.enabled ?? baseBank.enabled ?? defBank.enabled,
        accountHolder: pickStrField(inBank.accountHolder, baseBank.accountHolder, defBank.accountHolder),
        bankName: pickStrField(inBank.bankName, baseBank.bankName, defBank.bankName),
        rib: pickStrField(inBank.rib, baseBank.rib, defBank.rib),
        iban: pickStrField(inBank.iban, baseBank.iban, defBank.iban),
        additionalInstructions: pickStrField(
          inBank.additionalInstructions,
          baseBank.additionalInstructions,
          defBank.additionalInstructions
        ),
        countriesMode: inBank.countriesMode || baseBank.countriesMode || 'all',
        allowedCountries: Array.isArray(inBank.allowedCountries)
          ? inBank.allowedCountries
          : (Array.isArray(baseBank.allowedCountries) ? baseBank.allowedCountries : []),
      };

  const mergedCih = upgradeIncomingFromLegacy
    ? {
        ...defCih,
        enabled: true,
        countriesMode: 'all',
        allowedCountries: [],
      }
    : {
        ...defCih,
        ...baseCih,
        ...inCih,
        enabled: inCih.enabled ?? baseCih.enabled ?? defCih.enabled,
        accountHolder: pickStrField(inCih.accountHolder, baseCih.accountHolder, defCih.accountHolder),
        bankName: pickStrField(inCih.bankName, baseCih.bankName, defCih.bankName),
        rib: pickStrField(inCih.rib, baseCih.rib, defCih.rib),
        iban: pickStrField(inCih.iban, baseCih.iban, defCih.iban),
        additionalInstructions: pickStrField(
          inCih.additionalInstructions,
          baseCih.additionalInstructions,
          defCih.additionalInstructions
        ),
        countriesMode: inCih.countriesMode || baseCih.countriesMode || 'all',
        allowedCountries: Array.isArray(inCih.allowedCountries)
          ? inCih.allowedCountries
          : (Array.isArray(baseCih.allowedCountries) ? baseCih.allowedCountries : []),
      };

  const mergedCash = upgradeIncomingFromLegacy
    ? {
        ...defCash,
        enabled: inCash.enabled ?? baseCash.enabled ?? defCash.enabled,
        instructions: pickStrField(inCash.instructions, baseCash.instructions, defCash.instructions),
        qrCodeEnabled: inCash.qrCodeEnabled ?? baseCash.qrCodeEnabled ?? false,
        qrCodeUrl: inCash.qrCodeUrl ?? baseCash.qrCodeUrl ?? '',
        qrCodeFileName: inCash.qrCodeFileName ?? baseCash.qrCodeFileName ?? '',
        qrCodeInstructions: inCash.qrCodeInstructions ?? baseCash.qrCodeInstructions ?? defCash.qrCodeInstructions,
        countriesMode: 'specific',
        allowedCountries: ['المغرب'],
      }
    : {
        ...defCash,
        ...baseCash,
        ...inCash,
        enabled: inCash.enabled ?? baseCash.enabled ?? defCash.enabled,
        beneficiaryName: pickStrField(inCash.beneficiaryName, baseCash.beneficiaryName, defCash.beneficiaryName),
        phone: pickStrField(inCash.phone, baseCash.phone, defCash.phone),
        accountOrRef: pickStrField(inCash.accountOrRef, baseCash.accountOrRef, defCash.accountOrRef),
        instructions: pickStrField(inCash.instructions, baseCash.instructions, defCash.instructions),
        countriesMode: inCash.countriesMode || baseCash.countriesMode || 'specific',
        allowedCountries: Array.isArray(inCash.allowedCountries) && inCash.allowedCountries.length > 0
          ? inCash.allowedCountries
          : (Array.isArray(baseCash.allowedCountries) && baseCash.allowedCountries.length > 0
              ? baseCash.allowedCountries
              : ['المغرب']),
        qrCodeEnabled: inCash.qrCodeEnabled ?? baseCash.qrCodeEnabled ?? false,
        qrCodeUrl: inCash.qrCodeUrl ?? baseCash.qrCodeUrl ?? '',
        qrCodeFileName: inCash.qrCodeFileName ?? baseCash.qrCodeFileName ?? '',
        qrCodeInstructions: inCash.qrCodeInstructions ?? baseCash.qrCodeInstructions ?? defCash.qrCodeInstructions,
      };

  return {
    ...defaultServerPaymentSettings,
    ...(base || {}),
    ...(incoming || {}),
    _unifiedBankMigrationV3: true,
    activationNoticeText:
      (incoming?.activationNoticeText && String(incoming.activationNoticeText).trim()) ||
      (base?.activationNoticeText && String(base.activationNoticeText).trim()) ||
      defaultServerPaymentSettings.activationNoticeText,
    bankAccount: mergedBank,
    cihBankAccount: mergedCih,
    cashPlus: mergedCash,
    creditCard: {
      ...defCard,
      ...baseCard,
      ...inCard,
      enabled: inCard.enabled ?? baseCard.enabled ?? defCard.enabled,
      gatewayName: pickStrField(inCard.gatewayName, baseCard.gatewayName, defCard.gatewayName),
      paymentUrl: pickStrField(inCard.paymentUrl, baseCard.paymentUrl, ''),
      instructions: pickStrField(inCard.instructions, baseCard.instructions, defCard.instructions),
      ...(inCard.countriesMode || baseCard.countriesMode
        ? { countriesMode: inCard.countriesMode || baseCard.countriesMode }
        : {}),
      ...(Array.isArray(inCard.allowedCountries) || Array.isArray(baseCard.allowedCountries)
        ? { allowedCountries: inCard.allowedCountries || baseCard.allowedCountries }
        : {}),
    },
    paypal: (() => {
      const mergedPaypal: Record<string, any> = {
        ...defPaypal,
        ...basePaypal,
        ...inPaypal,
        enabled: inPaypal.enabled ?? basePaypal.enabled ?? defPaypal.enabled,
        email: pickStrField(inPaypal.email, basePaypal.email, defPaypal.email),
        paymentUrl: pickStrField(inPaypal.paymentUrl, basePaypal.paymentUrl, ''),
        instructions: pickStrField(inPaypal.instructions, basePaypal.instructions, defPaypal.instructions),
        ...(inPaypal.clientId || basePaypal.clientId ? { clientId: inPaypal.clientId || basePaypal.clientId } : {}),
        ...(inPaypal.mode || basePaypal.mode ? { mode: inPaypal.mode || basePaypal.mode } : {}),
        ...(typeof (inPaypal.isConnected ?? basePaypal.isConnected) === 'boolean'
          ? { isConnected: inPaypal.isConnected ?? basePaypal.isConnected }
          : {}),
        ...(inPaypal.countriesMode || basePaypal.countriesMode
          ? { countriesMode: inPaypal.countriesMode || basePaypal.countriesMode }
          : {}),
        ...(Array.isArray(inPaypal.allowedCountries) || Array.isArray(basePaypal.allowedCountries)
          ? { allowedCountries: inPaypal.allowedCountries || basePaypal.allowedCountries }
          : {}),
      };
      delete mergedPaypal.clientSecret;
      delete mergedPaypal.apiSecret;
      delete mergedPaypal.sandboxAccountPassword;
      return mergedPaypal;
    })(),
  };
}

function enrichSettingsWithCentralPayPalAndCard(settings: any): any {
  try {
    const supportSettings = readSupportSettingsFromDisk();
    const ppConfig = readPayPalConfig();
    const supportTs = supportSettings?.lastUpdated ? new Date(supportSettings.lastUpdated).getTime() : 0;
    const payTs = settings?.lastUpdated ? new Date(settings.lastUpdated).getTime() : 0;
    const preferSupport = supportTs > payTs;

    const baseCard: Record<string, any> = settings?.creditCard || {};
    const supCard: Record<string, any> = supportSettings?.creditCard || {};
    const basePp: Record<string, any> = settings?.paypal || {};
    const supPp: Record<string, any> = supportSettings?.paypal || {};

    const mergedCard = {
      ...baseCard,
      ...(preferSupport ? supCard : {}),
      enabled: preferSupport
        ? (supCard.enabled ?? baseCard.enabled ?? true)
        : (baseCard.enabled ?? supCard.enabled ?? true),
      gatewayName: (preferSupport ? supCard.gatewayName : baseCard.gatewayName) || supCard.gatewayName || baseCard.gatewayName || defaultServerPaymentSettings.creditCard.gatewayName,
      paymentUrl: (preferSupport ? supCard.paymentUrl : baseCard.paymentUrl) || supCard.paymentUrl || baseCard.paymentUrl || '',
      instructions: (preferSupport ? supCard.instructions : baseCard.instructions) || supCard.instructions || baseCard.instructions || defaultServerPaymentSettings.creditCard.instructions,
      countriesMode: baseCard.countriesMode || supCard.countriesMode || 'all',
      allowedCountries: Array.isArray(baseCard.allowedCountries)
        ? baseCard.allowedCountries
        : (Array.isArray(supCard.allowedCountries) ? supCard.allowedCountries : []),
    };

    const resolvedMode = ppConfig.mode || 'live';
    const candidateEmail =
      ppConfig.businessEmail ||
      (preferSupport ? supPp.email : basePp.email) ||
      supPp.email ||
      basePp.email ||
      defaultServerPaymentSettings.paypal.email;
    const isSandboxEmail =
      /@business\.example\.com$/i.test(String(candidateEmail || '').trim()) ||
      /^sb-/i.test(String(candidateEmail || '').trim());

    const rawPp: Record<string, any> = {
      ...basePp,
      ...(preferSupport ? supPp : {}),
      enabled: preferSupport
        ? (supPp.enabled ?? basePp.enabled ?? true)
        : (basePp.enabled ?? supPp.enabled ?? true),
      email: resolvedMode === 'live' && isSandboxEmail ? '' : candidateEmail,
      paymentUrl: (preferSupport ? supPp.paymentUrl : basePp.paymentUrl) || supPp.paymentUrl || basePp.paymentUrl || '',
      instructions: (preferSupport ? supPp.instructions : basePp.instructions) || supPp.instructions || basePp.instructions || defaultServerPaymentSettings.paypal.instructions,
      clientId: ppConfig.clientId || '',
      mode: resolvedMode,
      isConnected: Boolean(ppConfig.isConnected && ppConfig.clientId && ppConfig.clientSecret),
      countriesMode: basePp.countriesMode || supPp.countriesMode || 'all',
      allowedCountries: Array.isArray(basePp.allowedCountries)
        ? basePp.allowedCountries
        : (Array.isArray(supPp.allowedCountries) ? supPp.allowedCountries : []),
    };
    delete rawPp.clientSecret;

    return {
      ...settings,
      creditCard: mergedCard,
      paypal: rawPp,
    };
  } catch {
    return settings;
  }
}

function readSettingsFromDisk(): any {
  ensureDataDir();
  try {
    const parsed = readJsonFileSync<any>(SETTINGS_FILE, null);
    if (parsed && typeof parsed === 'object') {
      return mergePaymentSettingsSafe(defaultServerPaymentSettings, parsed);
    }
    return { ...defaultServerPaymentSettings };
  } catch (err) {
    console.error('[platformPaymentsApiHandler] Error reading platform_payment_settings.json:', err);
    return { ...defaultServerPaymentSettings };
  }
}

function writeSettingsToDisk(settings: any, preserveTimestamp = false): any {
  ensureDataDir();
  try {
    const existing = readSettingsFromDisk() || defaultServerPaymentSettings;
    const merged = mergePaymentSettingsSafe(existing, {
      ...settings,
      lastUpdated: preserveTimestamp
        ? settings.lastUpdated || existing.lastUpdated || COLD_EPOCH_ISO
        : settings.lastUpdated && settings.lastUpdated !== COLD_EPOCH_ISO
        ? settings.lastUpdated
        : new Date().toISOString(),
    });
    writeJsonFileAtomicSync(SETTINGS_FILE, merged, 'payment_settings');
    return merged;
  } catch (err) {
    console.error('[platformPaymentsApiHandler] Error writing platform_payment_settings.json:', err);
    return settings;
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
      if (data.length > 10 * 1024 * 1024) { // 10MB limit (for base64 receipts)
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

export async function handlePlatformPaymentsApi(req: IncomingMessage, res: ServerResponse): Promise<boolean> {
  const url = req.url || '';
  if (!url.startsWith('/api/platform-payments')) {
    return false;
  }

  // CORS preflight
  if (req.method === 'OPTIONS') {
    res.statusCode = 204;
    applyCorsAndSecurityHeaders(req, res, { isApi: true });
    res.end();
    return true;
  }

  const method = req.method?.toUpperCase();
  const cleanPath = url.split('?')[0];

  try {
    // 1. GET /api/platform-payments/settings (public bank details & subscription fees)
    if (method === 'GET' && cleanPath === '/api/platform-payments/settings') {
      let settings = readSettingsFromDisk();
      try {
        const cloudSettings = await getDocFromFirebaseServer<any>('platform_payment_settings', 'main');
        if (cloudSettings && typeof cloudSettings.activationFeeMad === 'number') {
          const isColdDisk = !settings?.lastUpdated || settings.lastUpdated === COLD_EPOCH_ISO;
          const diskTime = isColdDisk ? 0 : Date.parse(String(settings.lastUpdated || '')) || 0;
          const cloudTime = Math.max(
            Date.parse(String(cloudSettings.lastUpdated || '')) || 0,
            Date.parse(String(cloudSettings._updatedAt || '')) || 0,
            Date.parse(String(cloudSettings.updatedAt || '')) || 0
          );
          if (isColdDisk || cloudTime > diskTime) {
            settings = writeSettingsToDisk(
              {
                ...cloudSettings,
                lastUpdated:
                  cloudSettings.lastUpdated ||
                  cloudSettings._updatedAt ||
                  cloudSettings.updatedAt ||
                  new Date().toISOString(),
              },
              true
            );
          }
        }
      } catch (e) {
        console.warn('[platformPaymentsApiHandler] Firestore settings sync notice:', e);
      }
      settings = enrichSettingsWithCentralPayPalAndCard(settings);
      return sendJson(res, 200, { success: true, settings }, req);
    }

    // 2. POST /api/platform-payments/settings (Platform Admin ONLY)
    if (method === 'POST' && cleanPath === '/api/platform-payments/settings') {
      const caller = requirePlatformAdmin(req, res, ['payments_manage', 'subscriptions_renewals_manage']);
      if (!caller) return true;

      const body = await readBody(req);
      const { paypal: incomingPaypal, ...restBody } = body || {};
      const safePaypal = incomingPaypal && typeof incomingPaypal === 'object' ? { ...incomingPaypal } : undefined;
      if (safePaypal) {
        delete safePaypal.clientSecret;
        delete safePaypal.apiSecret;
        delete safePaypal.sandboxAccountPassword;
      }
      const nowIso = new Date().toISOString();
      const saved = writeSettingsToDisk({
        ...restBody,
        ...(safePaypal ? { paypal: safePaypal } : {}),
        lastUpdated: nowIso,
        updatedBy: caller.displayName,
      });
      let cloudPersisted = false;
      try {
        cloudPersisted = await saveDocToFirebaseServer('platform_payment_settings', 'main', {
          ...saved,
          id: 'main',
          _updatedAt: nowIso,
        });
      } catch (e) {
        console.warn('[platformPaymentsApiHandler] Firestore settings write notice:', e);
      }
      return sendJson(
        res,
        200,
        {
          success: true,
          cloudPersisted,
          settings: enrichSettingsWithCentralPayPalAndCard(saved),
          message: cloudPersisted
            ? 'تم حفظ إعدادات الدفع بنجاح في قاعدة البيانات السحابية Firestore.'
            : 'تم حفظ إعدادات الدفع على الخادم الدائم (يرجى ربط حساب Firebase لإتمام المزامنة السحابية).',
        },
        req
      );
    }

    // 3. GET /api/platform-payments (Platform Admin OR Tenant Admin scoped to own tenantId)
    if (method === 'GET' && (url === '/api/platform-payments' || url.startsWith('/api/platform-payments?'))) {
      const caller = resolveVerifiedCaller(req);
      if (!caller) {
        return sendJson(res, 401, { success: false, error: 'غير مصرح بالوصول: يلزم تسجيل الدخول لعرض سجلات المدفوعات.' }, req);
      }

      const isPlatformViewer =
        caller.role === 'master_super_admin' ||
        (caller.role === 'platform_sub_admin' &&
          Boolean(
            caller.platformPermissions?.payments_manage ||
              caller.platformPermissions?.subscriptions_renewals_manage ||
              caller.platformPermissions?.associations_view ||
              caller.platformPermissions?.reports_view
          ));

      if (!isPlatformViewer && caller.role !== 'admin' && caller.role !== 'sub_admin') {
        return sendJson(res, 403, { success: false, error: 'ممنوع: لا تملك صلاحية عرض سجلات المدفوعات.' }, req);
      }

      const forceSync = url.includes('force=true') || url.includes('refresh=true');
      let payments = await reconcilePaymentsFromCloudFirestore(forceSync);

      if (!isPlatformViewer) {
        payments = payments.filter((p) => p && p.tenantId === caller.tenantId);
      } else {
        const parsedUrl = new URL(url, 'http://localhost');
        const filterTenant = parsedUrl.searchParams.get('tenantId')?.trim();
        if (filterTenant) {
          payments = payments.filter((p) => p && p.tenantId === filterTenant);
        }
      }

      return sendJson(res, 200, { success: true, payments, total: payments.length }, req);
    }

    // 4. POST /api/platform-payments/sync (Platform Admin ONLY)
    if (method === 'POST' && cleanPath === '/api/platform-payments/sync') {
      if (!requirePlatformAdmin(req, res, ['payments_manage', 'subscriptions_renewals_manage'])) return true;

      const body = await readBody(req);
      if (Array.isArray(body.payments)) {
        const existing = await reconcilePaymentsFromCloudFirestore(false);
        const map = new Map<string, any>();
        for (const p of existing) {
          if (isValidAssociationPaymentRecord(p)) map.set(p.id, p);
        }
        for (const rawP of body.payments) {
          if (!isValidAssociationPaymentRecord(rawP)) continue;
          const p = sanitizePaymentRecordForStorage(rawP);
          const prev = map.get(p.id);
          if (!prev) {
            map.set(p.id, p);
          } else {
            const incTs = new Date(p._updatedAt || p.reviewedAt || p.paymentVerifiedAt || p.submittedAt || p.createdAt || 0).getTime();
            const prevTs = new Date(prev._updatedAt || prev.reviewedAt || prev.paymentVerifiedAt || prev.submittedAt || prev.createdAt || 0).getTime();
            if (incTs >= prevTs) {
              map.set(p.id, { ...prev, ...p, proofDocumentUrl: p.proofDocumentUrl || prev.proofDocumentUrl });
            }
          }
        }
        const merged = Array.from(map.values()).sort(
          (a, b) => new Date(b.submittedAt || b.createdAt || 0).getTime() - new Date(a.submittedAt || a.createdAt || 0).getTime()
        );
        writePaymentsToDisk(merged, true);
        return sendJson(res, 200, { success: true, count: merged.length, payments: merged }, req);
      }
      return sendJson(res, 400, { success: false, error: 'قائمة المدفوعات غير صالحة.' }, req);
    }

    // 4b. POST /api/platform-payments/activate-tenant (Platform Admin ONLY)
    if (method === 'POST' && cleanPath === '/api/platform-payments/activate-tenant') {
      const caller = requirePlatformAdmin(req, res, ['payments_manage', 'subscriptions_renewals_manage', 'associations_manage']);
      if (!caller) return true;

      const body = await readBody(req).catch(() => ({}));
      const tenantId = String(body?.tenantId || '').trim();
      const paymentId = String(body?.paymentId || '').trim();
      const adminName = caller.displayName || 'الإدارة العامة';
      const note = String(body?.note || '').trim();

      if (!tenantId) {
        return sendJson(res, 400, { success: false, error: 'معرف الجمعية (tenantId) مطلوب للتفعيل.' }, req);
      }

      const now = new Date().toISOString();
      const tenants = readTenantsFromDisk();
      const payments = await reconcilePaymentsFromCloudFirestore(true);
      const settings = readSettingsFromDisk();

      let tIdx = tenants.findIndex((t) => t && t.id === tenantId);
      const linkedPayment =
        (paymentId ? payments.find((p) => p.id === paymentId) : null) ||
        payments.find((p) => p.tenantId === tenantId && (!p.type || p.type === 'activation') && p.status !== 'rejected');

      // If tenant only existed in Firestore/payment record, reconstruct full tenant entry so activation persists cleanly
      if (tIdx === -1 && (linkedPayment || body?.tenantSnapshot)) {
        const snap = body?.tenantSnapshot || {};
        const reconstructedTenant = {
          id: tenantId,
          name: snap.name || linkedPayment?.tenantName || 'جمعية مسجلة',
          nameFr: snap.nameFr || `Association ${snap.name || linkedPayment?.tenantName || ''}`,
          nameEn: snap.nameEn || `Association ${snap.name || linkedPayment?.tenantName || ''}`,
          country: snap.country || linkedPayment?.country || 'المغرب',
          city: snap.city || 'الدار البيضاء',
          slug: snap.slug || linkedPayment?.tenantSlug || `assoc-${Date.now()}`,
          logoUrl: snap.logoUrl || 'https://images.unsplash.com/photo-1582213782179-e0d53f98f2ca?auto=format&fit=crop&w=300&q=80',
          bannerImageUrl: snap.bannerImageUrl || 'https://images.unsplash.com/photo-1593113598332-cd288d649433?auto=format&fit=crop&w=1600&q=80',
          ownerId: snap.ownerId || linkedPayment?.ownerId || `owner_${tenantId}`,
          ownerName: snap.ownerName || linkedPayment?.ownerName || 'مسؤول الجمعية',
          ownerPhone: snap.ownerPhone || linkedPayment?.ownerPhone || '',
          status: 'pending_activation',
          paymentVerified: false,
          createdAt: snap.createdAt || linkedPayment?.createdAt || now,
          updatedAt: now,
          tier: 'pro',
          monthlyFee: 180,
          isTemplate: false,
          isVisibleOnPublicPortal: false,
          enablePublicDonations:
            snap.enablePublicDonations !== undefined ? Boolean(snap.enablePublicDonations) : false,
        };
        tenants.unshift(reconstructedTenant);
        tIdx = 0;
      }

      if (tIdx === -1) {
        return sendJson(res, 404, { success: false, error: 'لم يتم العثور على الجمعية المطلوبة للتفعيل.' }, req);
      }

      const currentTenant = tenants[tIdx];
      const isMorocco = !currentTenant.country || currentTenant.country.includes('المغرب') || currentTenant.country.toLowerCase().includes('morocco');
      const expectedCurrency = isMorocco ? 'MAD' : 'USD';
      const expectedAmount = isMorocco ? (Number(settings.activationFeeMad) || 180) : (Number(settings.activationFeeUsd) || 18);

      const dStart = new Date(now);
      const periodStart = body?.periodStart || dStart.toISOString();
      const dEnd = new Date(periodStart);
      dEnd.setFullYear(dEnd.getFullYear() + 1);
      const periodEnd = body?.periodEnd || dEnd.toISOString();

      let confirmedPayment: any = null;
      const updatedPayments = [...payments];

      // Confirm all pending/verified activation payments for this tenant
      let matchedAny = false;
      for (let i = 0; i < updatedPayments.length; i++) {
        const p = updatedPayments[i];
        if (
          p &&
          ((paymentId && p.id === paymentId) ||
            (p.tenantId === tenantId && (!p.type || p.type === 'activation') && (p.status === 'pending' || p.status === 'verified')))
        ) {
          matchedAny = true;
          const existingPayHistory = Array.isArray(p.statusHistory) ? p.statusHistory : [];
          const actComm = calculatePaymentCommission({
            originalAmount: Number(p.originalAmount ?? p.amount) || expectedAmount,
            currency: p.currency || expectedCurrency,
            paymentMethod: p.paymentMethod,
            status: 'confirmed',
            paidOriginalAmount: p.paidOriginalAmount ?? p.paidNetAmount,
            paidGrossAmount: p.paidGrossAmount ?? p.paidAmount,
            paidCurrency: p.paidCurrency,
          });
          updatedPayments[i] = {
            ...p,
            status: 'confirmed',
            paymentVerified: true,
            paymentVerifiedAt: p.paymentVerifiedAt || now,
            paymentVerifiedBy: p.paymentVerifiedBy || adminName,
            reviewedAt: now,
            reviewedBy: adminName,
            periodStart,
            periodEnd,
            adminNotes: note || p.adminNotes,
            originalAmount: actComm.originalAmount,
            grossAmount: actComm.grossAmount,
            commissionRate: actComm.commissionRate,
            commissionAmount: actComm.commissionAmount,
            netAmount: actComm.netAmount,
            commissionStatus: actComm.commissionStatus,
            ...(actComm.paidGrossAmount !== undefined
              ? {
                  paidOriginalAmount: actComm.paidOriginalAmount,
                  paidGrossAmount: actComm.paidGrossAmount,
                  paidCommissionAmount: actComm.paidCommissionAmount,
                  paidNetAmount: actComm.paidNetAmount,
                }
              : {}),
            _updatedAt: now,
            statusHistory: [
              ...existingPayHistory,
              {
                status: 'confirmed',
                label: 'تم تفعيل المنصة والموافقة الإدارية',
                timestamp: now,
                actor: adminName,
                note: note || 'تمت الموافقة الإدارية وتفعيل المنصة رسمياً.',
              },
            ],
          };
          if (actComm.isCountable) {
            const commRec = await upsertVerifiedGatewayCommissionRecord({
              sourceRecordId: updatedPayments[i].id,
              purpose: (updatedPayments[i].type === 'renewal' ? 'renewal' : 'activation') as any,
              tenantId: updatedPayments[i].tenantId,
              tenantName: updatedPayments[i].tenantName,
              payerName: updatedPayments[i].ownerName,
              paymentMethod: String(updatedPayments[i].paymentMethod),
              paypalOrderId: updatedPayments[i].paypalOrderId,
              transactionId: updatedPayments[i].transactionId,
              originalAmount: actComm.originalAmount,
              grossAmount: actComm.grossAmount,
              currency: actComm.currency,
              paidOriginalAmount: actComm.paidOriginalAmount,
              paidGrossAmount: actComm.paidGrossAmount,
              paidCurrency: actComm.paidCurrency,
              status: 'confirmed',
            });
            if (commRec) updatedPayments[i].commissionRecordId = commRec.id;
          }
          confirmedPayment = updatedPayments[i];
        }
      }

      // If no payment record existed yet, create a confirmed activation record so financial/audit history is complete
      if (!matchedAny) {
        const directMethod = body?.paymentMethod || 'bank_transfer';
        const directAmount = Number(body?.amount) || expectedAmount;
        const directCurrency = body?.currency || expectedCurrency;
        const directComm = calculatePaymentCommission({
          originalAmount: directAmount,
          currency: directCurrency,
          paymentMethod: directMethod,
          status: 'confirmed',
        });
        confirmedPayment = {
          id: `pay_act_${Date.now()}_${Math.random().toString(36).substring(2, 6)}`,
          tenantId,
          tenantName: currentTenant.name,
          tenantSlug: currentTenant.slug || '',
          ownerId: currentTenant.ownerId || '',
          ownerName: currentTenant.ownerName || 'مسؤول الجمعية',
          ownerPhone: currentTenant.ownerPhone || '',
          amount: directAmount,
          originalAmount: directComm.originalAmount,
          currency: directCurrency,
          country: currentTenant.country || 'المغرب',
          paymentMethod: directMethod,
          status: 'confirmed',
          paymentVerified: true,
          paymentVerifiedAt: now,
          paymentVerifiedBy: adminName,
          type: 'activation',
          periodStart,
          periodEnd,
          createdAt: currentTenant.createdAt || now,
          submittedAt: now,
          reviewedAt: now,
          reviewedBy: adminName,
          transactionReference: `ACT-${Date.now().toString().slice(-6)}`,
          adminNotes: note || 'تفعيل إداري مباشر من لوحة الإدارة العامة للمنصة',
          grossAmount: directComm.grossAmount,
          commissionRate: directComm.commissionRate,
          commissionAmount: directComm.commissionAmount,
          netAmount: directComm.netAmount,
          commissionStatus: directComm.commissionStatus,
          _updatedAt: now,
          statusHistory: [
            {
              status: 'confirmed',
              label: 'تم تفعيل المنصة والموافقة الإدارية',
              timestamp: now,
              actor: adminName,
              note: note || 'تم قبول طلب تفعيل المنصة وتفعيلها رسمياً من طرف الإدارة العامة.',
            },
          ],
        };
        if (directComm.isCountable) {
          const commRec = await upsertVerifiedGatewayCommissionRecord({
            sourceRecordId: confirmedPayment.id,
            purpose: 'activation',
            tenantId,
            tenantName: currentTenant.name,
            payerName: confirmedPayment.ownerName,
            paymentMethod: String(directMethod),
            originalAmount: directComm.originalAmount,
            grossAmount: directComm.grossAmount,
            currency: directComm.currency,
            status: 'confirmed',
          });
          if (commRec) confirmedPayment.commissionRecordId = commRec.id;
        }
        updatedPayments.unshift(confirmedPayment);
      }

      writePaymentsToDisk(updatedPayments, false);
      if (confirmedPayment) {
        await persistPaymentToCloudFirestore(confirmedPayment).catch(() => {});
      }

      const existingTenantHistory = Array.isArray(currentTenant.subscriptionStatusHistory)
        ? currentTenant.subscriptionStatusHistory
        : [];
      const activatedTenant = {
        ...currentTenant,
        status: 'active',
        paymentVerified: true,
        paymentVerifiedAt: currentTenant.paymentVerifiedAt || now,
        paymentVerifiedBy: currentTenant.paymentVerifiedBy || adminName,
        subscriptionStartedAt: currentTenant.subscriptionStartedAt || periodStart,
        subscriptionExpiresAt: periodEnd,
        lastRenewalPaymentId: confirmedPayment?.id || currentTenant.lastRenewalPaymentId,
        lastRenewalDate: now,
        activationFeePaid: currentTenant.activationFeePaid || confirmedPayment?.amount || expectedAmount,
        activationFeeCurrency: currentTenant.activationFeeCurrency || confirmedPayment?.currency || expectedCurrency,
        activationFeeDate: currentTenant.activationFeeDate || confirmedPayment?.submittedAt || now,
        updatedAt: now,
        subscriptionStatusHistory: [
          ...existingTenantHistory,
          {
            status: 'active',
            label: 'مفعّلة',
            timestamp: now,
            actor: adminName,
            note: note || 'تم قبول طلب التفعيل وتفعيل منصة الجمعية رسمياً من طرف الإدارة العامة.',
          },
        ],
      };
      tenants[tIdx] = activatedTenant;
      writeTenantsToDisk(tenants, false);
      await saveDocToFirebaseServer('tenants', activatedTenant.id, {
        ...activatedTenant,
        _updatedAt: now,
      }).catch(() => {});

      return sendJson(res, 200, {
        success: true,
        tenant: activatedTenant,
        payment: confirmedPayment,
        periodStart,
        periodEnd,
        message: `تم تفعيل منصة «${activatedTenant.name}» بنجاح وتحديث حالتها في قاعدة البيانات.`,
      }, req);
    }

    // 5. POST /api/platform-payments/submit
    if (method === 'POST' && cleanPath === '/api/platform-payments/submit') {
      const rawBody = await readBody(req);
      const body = rawBody?.payment && typeof rawBody.payment === 'object' ? rawBody.payment : rawBody;

      // Validate proof attachment if provided as base64 data URI
      const proofCheck = validateDataUrlBeforeOffload(body.proofDocumentUrl);
      if (!proofCheck.ok) {
        return sendJson(res, 400, { success: false, error: (proofCheck as any).error }, req);
      }

      const numAmount = Number(body.amount);
      if (!Number.isFinite(numAmount) || numAmount <= 0 || numAmount > 1000000) {
        return sendJson(res, 400, { success: false, error: 'المبلغ المدخل غير صالح.' }, req);
      }

      // If a platform support payment is submitted here, divert it strictly to the platform support account!
      if (body.type === 'platform_support' || body.type === 'support' || body.tenantId === 'platform' || body.tenantId === 'platform_support') {
        if (!enforceRateLimit(req, res, 'platform_payments_support_submit', 15, 15 * 60 * 1000)) return true;

        const verifiedPayPal = Boolean(body.paypalOrderId && isOrderConfirmedByPayPal(body.paypalOrderId));
        const donations = readSupportDonationsFromDisk();
        const nowSupportIso = new Date().toISOString();
        const offloadedProofUrl =
          typeof body.proofDocumentUrl === 'string' && body.proofDocumentUrl.startsWith('data:')
            ? offloadBase64ToDisk(body.proofDocumentUrl, 'support_proof')
            : typeof body.proofDocumentUrl === 'string'
            ? body.proofDocumentUrl.trim().slice(0, 1000)
            : undefined;
        const supMethod = String(body.paymentMethod || (verifiedPayPal ? 'paypal' : 'bank_transfer')).trim().slice(0, 40);
        const supCurrency = String(body.currency || 'MAD').trim().toUpperCase().slice(0, 10);
        const supStatus = (verifiedPayPal ? 'confirmed' : 'pending') as 'confirmed' | 'pending';
        const supComm = calculatePaymentCommission({
          originalAmount: numAmount,
          currency: supCurrency,
          paymentMethod: supMethod,
          status: supStatus,
        });
        const supportRecord: any = {
          id: `sup_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`,
          type: 'platform_support' as const,
          donorName: String(body.donorName || body.supporterName || body.ownerName || 'فاعل خير / داعم للمنصة').trim().slice(0, 160),
          donorPhone: String(body.donorPhone || body.supporterPhone || body.ownerPhone || '').trim().slice(0, 40),
          donorEmail: typeof body.donorEmail === 'string' ? body.donorEmail.trim().slice(0, 160) : '',
          donorNote: typeof body.donorNote === 'string' ? body.donorNote.trim().slice(0, 1000) : '',
          amount: numAmount,
          originalAmount: supComm.originalAmount,
          currency: supCurrency,
          paymentMethod: supMethod,
          paypalOrderId: verifiedPayPal ? String(body.paypalOrderId).trim().slice(0, 120) : undefined,
          proofDocumentUrl: offloadedProofUrl,
          proofFileName: typeof body.proofFileName === 'string' ? path.basename(body.proofFileName).slice(0, 160) : undefined,
          status: supStatus,
          grossAmount: supComm.grossAmount,
          commissionRate: supComm.commissionRate,
          commissionAmount: supComm.commissionAmount,
          netAmount: supComm.netAmount,
          commissionStatus: supComm.commissionStatus,
          createdAt: nowSupportIso,
          submittedAt: nowSupportIso,
        };
        if (supComm.isCountable) {
          const commRec = await upsertVerifiedGatewayCommissionRecord({
            sourceRecordId: supportRecord.id,
            purpose: 'platform_support',
            payerName: supportRecord.donorName,
            paymentMethod: supMethod,
            paypalOrderId: supportRecord.paypalOrderId,
            originalAmount: supComm.originalAmount,
            grossAmount: supComm.grossAmount,
            currency: supComm.currency,
            status: 'confirmed',
          });
          if (commRec) supportRecord.commissionRecordId = commRec.id;
        }
        donations.unshift(supportRecord);
        writeSupportDonationsToDisk(donations);
        if (offloadedProofUrl && typeof offloadedProofUrl === 'string' && offloadedProofUrl.startsWith('/api/images/')) {
          const saAuth = await getSuperAdminFirebaseOverrideAuth().catch(() => undefined);
          await ensureLocalImagePersistedToCloudFirestore(offloadedProofUrl, {
            tenantId: 'portal',
            category: 'support_receipts',
            originalName: supportRecord.proofFileName,
            uploadedBy: supportRecord.donorName,
            overrideAuth:
              saAuth?.idToken && saAuth?.uid
                ? { idToken: saAuth.idToken, uid: saAuth.uid, isSuperAdminOverride: true }
                : undefined,
          }).catch(() => false);
        }
        const cloudPersisted = await persistSupportDonationToCloud(supportRecord);
        return sendJson(
          res,
          201,
          {
            success: true,
            cloudPersisted,
            message: verifiedPayPal
              ? 'تم التحقق من الدفع وتوثيق مساهمة دعم المنصة بنجاح.'
              : 'شكراً لكم! تم استلام طلب تأكيد الدفع وإثبات التحويل بنجاح، والعملية الآن قيد المراجعة الإدارية.',
            donation: supportRecord,
          },
          req
        );
      }

      const targetTenantId = String(body.tenantId || '').trim();
      if (!targetTenantId) {
        return sendJson(res, 400, { success: false, error: 'معرف الجمعية (tenantId) مطلوب.' }, req);
      }

      const caller = requireTenantAdmin(req, res, targetTenantId);
      if (!caller) return true;

      const isPlatformCaller =
        caller.role === 'master_super_admin' ||
        (caller.role === 'platform_sub_admin' && Boolean(caller.platformPermissions?.payments_manage));

      const now = new Date().toISOString();
      const sanitizedIncoming = { ...body };
      delete sanitizedIncoming.paymentVerifiedAt;
      delete sanitizedIncoming.paymentVerifiedBy;
      delete sanitizedIncoming.reviewedAt;
      delete sanitizedIncoming.reviewedBy;
      delete sanitizedIncoming.originalAmount;
      delete sanitizedIncoming.grossAmount;
      delete sanitizedIncoming.commissionAmount;
      delete sanitizedIncoming.commissionRate;
      delete sanitizedIncoming.netAmount;
      delete sanitizedIncoming.commissionStatus;

      const resolvedSubmitStatus = isPlatformCaller && body.status ? body.status : 'pending';
      const submitComm = calculatePaymentCommission({
        originalAmount: numAmount,
        currency: String(body.currency || 'MAD').toUpperCase(),
        paymentMethod: String(body.paymentMethod || 'bank_transfer'),
        status: resolvedSubmitStatus,
      });

      const paymentRecord = sanitizePaymentRecordForStorage({
        ...sanitizedIncoming,
        tenantId: targetTenantId,
        amount: numAmount,
        originalAmount: submitComm.originalAmount,
        id: body.id || `pay_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`,
        status: resolvedSubmitStatus,
        paymentVerified: isPlatformCaller ? Boolean(body.paymentVerified) : false,
        type: body.type || 'activation',
        grossAmount: submitComm.grossAmount,
        commissionRate: submitComm.commissionRate,
        commissionAmount: submitComm.commissionAmount,
        netAmount: submitComm.netAmount,
        commissionStatus: submitComm.commissionStatus,
        createdAt: body.createdAt || now,
        submittedAt: body.submittedAt || now,
        _updatedAt: now,
      });

      if (submitComm.isCountable) {
        const commRec = await upsertVerifiedGatewayCommissionRecord({
          sourceRecordId: paymentRecord.id,
          purpose: (paymentRecord.type || 'activation') as any,
          tenantId: targetTenantId,
          tenantName: paymentRecord.tenantName,
          payerName: paymentRecord.ownerName,
          paymentMethod: String(paymentRecord.paymentMethod),
          paypalOrderId: paymentRecord.paypalOrderId,
          transactionId: paymentRecord.transactionId,
          originalAmount: submitComm.originalAmount,
          grossAmount: submitComm.grossAmount,
          currency: submitComm.currency,
          status: 'confirmed',
        });
        if (commRec) paymentRecord.commissionRecordId = commRec.id;
      }

      const existing = await reconcilePaymentsFromCloudFirestore(false);
      const existingIdx = existing.findIndex((p) => p && p.id === paymentRecord.id);
      if (existingIdx !== -1) {
        if (!isPlatformCaller && String(existing[existingIdx].tenantId || '').trim() !== targetTenantId) {
          return sendJson(res, 403, { success: false, error: 'ممنوع: لا يمكن تعديل سجل دفع يخص جمعية أخرى.' }, req);
        }
        if (!isPlatformCaller && existing[existingIdx].status === 'confirmed') {
          return sendJson(res, 403, { success: false, error: 'لا يمكن تعديل عملية دفع مؤكدة مسبقاً.' }, req);
        }
        existing[existingIdx] = { ...existing[existingIdx], ...paymentRecord };
      } else {
        existing.unshift(paymentRecord);
      }
      writePaymentsToDisk(existing, false);
      await persistPaymentToCloudFirestore(paymentRecord).catch(() => {});
      if (paymentRecord.proofDocumentUrl && typeof paymentRecord.proofDocumentUrl === 'string') {
        await ensureLocalImagePersistedToCloudFirestore(paymentRecord.proofDocumentUrl, {
          tenantId: targetTenantId,
          category: 'receipts',
          originalName: paymentRecord.proofFileName,
          uploadedBy: paymentRecord.ownerName,
        }).catch(() => false);
      }

      // If this is an activation payment, transition tenant status from 'pending_subscription' to 'pending_activation'
      if ((!paymentRecord.type || paymentRecord.type === 'activation') && paymentRecord.tenantId) {
        const tenants = readTenantsFromDisk();
        const tIdx = tenants.findIndex((t) => t.id === paymentRecord.tenantId);
        if (tIdx !== -1 && tenants[tIdx].status !== 'active') {
          const currentTenant = tenants[tIdx];
          const existingHistory = Array.isArray(currentTenant.subscriptionStatusHistory)
            ? currentTenant.subscriptionStatusHistory
            : [];
          const updatedTenant = {
            ...currentTenant,
            status: 'pending_activation',
            paymentVerified: false,
            updatedAt: now,
            subscriptionStatusHistory: [
              ...existingHistory,
              {
                status: 'pending_activation',
                label: 'في انتظار التفعيل',
                timestamp: now,
                actor: paymentRecord.ownerName || currentTenant.ownerName,
                note: `تم إرسال تأكيد تسديد الاشتراك (${paymentRecord.amount} ${paymentRecord.currency}) وبانتظار التحقق من الدفع والتفعيل الإداري من الإدارة العامة.`,
              },
            ],
          };
          tenants[tIdx] = updatedTenant;
          writeTenantsToDisk(tenants, false);
          await saveDocToFirebaseServer('tenants', updatedTenant.id, {
            ...updatedTenant,
            _updatedAt: now,
          }).catch(() => {});
        }
      }

      return sendJson(res, 201, { success: true, payment: paymentRecord }, req);
    }

    // 5b. POST /api/platform-payments/:id/verify (Platform Admin ONLY)
    if (method === 'POST' && url.includes('/verify') && url.startsWith('/api/platform-payments/')) {
      const caller = requirePlatformAdmin(req, res, ['payments_manage', 'subscriptions_renewals_manage']);
      if (!caller) return true;

      const paymentId = url.replace('/api/platform-payments/', '').replace('/verify', '').split('?')[0];
      const body = await readBody(req).catch(() => ({}));
      const adminName = caller.displayName || 'الإدارة العامة';
      const noteText = body?.note || 'تم التحقق من صحة عملية الدفع ومطابقة المبلغ بنجاح.';
      const now = new Date().toISOString();

      const payments = await reconcilePaymentsFromCloudFirestore(true);
      const pIdx = payments.findIndex((p) => p.id === paymentId);
      let tenantId = '';

      if (pIdx !== -1) {
        const existingPayHistory = Array.isArray(payments[pIdx].statusHistory) ? payments[pIdx].statusHistory : [];
        payments[pIdx].status = 'verified';
        payments[pIdx].paymentVerified = true;
        payments[pIdx].paymentVerifiedAt = now;
        payments[pIdx].paymentVerifiedBy = adminName;
        payments[pIdx]._updatedAt = now;
        payments[pIdx].statusHistory = [
          ...existingPayHistory,
          {
            status: 'verified',
            label: 'تم التحقق من الدفع (في انتظار التفعيل الإداري)',
            timestamp: now,
            actor: adminName,
            note: noteText,
          },
        ];
        tenantId = payments[pIdx].tenantId;
        writePaymentsToDisk(payments, false);
        await persistPaymentToCloudFirestore(payments[pIdx]).catch(() => {});
      }

      if (tenantId) {
        const tenants = readTenantsFromDisk();
        const tIdx = tenants.findIndex((t) => t.id === tenantId);
        if (tIdx !== -1) {
          const currentTenant = tenants[tIdx];
          const existingTenantHistory = Array.isArray(currentTenant.subscriptionStatusHistory)
            ? currentTenant.subscriptionStatusHistory
            : [];
          const updatedTenant = {
            ...currentTenant,
            status: currentTenant.status === 'active' ? 'active' : 'pending_activation',
            paymentVerified: true,
            paymentVerifiedAt: now,
            paymentVerifiedBy: adminName,
            updatedAt: now,
            subscriptionStatusHistory: [
              ...existingTenantHistory,
              {
                status: 'payment_verified',
                label: 'تم التحقق من الدفع (بانتظار التفعيل الإداري)',
                timestamp: now,
                actor: adminName,
                note: noteText,
              },
            ],
          };
          tenants[tIdx] = updatedTenant;
          writeTenantsToDisk(tenants, false);
          await saveDocToFirebaseServer('tenants', updatedTenant.id, {
            ...updatedTenant,
            _updatedAt: now,
          }).catch(() => {});
        }
      }

      return sendJson(res, 200, {
        success: true,
        message: 'تم التحقق من صحة عملية الدفع وتوثيق الحالة بنجاح.',
      }, req);
    }

    // 6. POST /api/platform-payments/:id/confirm (Platform Admin ONLY)
    if (method === 'POST' && url.includes('/confirm') && url.startsWith('/api/platform-payments/')) {
      const caller = requirePlatformAdmin(req, res, ['payments_manage', 'subscriptions_renewals_manage']);
      if (!caller) return true;

      const paymentId = url.replace('/api/platform-payments/', '').replace('/confirm', '').split('?')[0];
      const body = await readBody(req).catch(() => ({}));
      const adminName = caller.displayName || 'الإدارة العامة';
      const now = new Date().toISOString();

      // Check if it exists in support donations first
      const donations = readSupportDonationsFromDisk();
      const dIdx = donations.findIndex((d) => d.id === paymentId);
      if (dIdx !== -1) {
        const dComm = calculatePaymentCommission({
          originalAmount: Number(donations[dIdx].originalAmount ?? donations[dIdx].amount) || 0,
          currency: donations[dIdx].currency || 'MAD',
          paymentMethod: donations[dIdx].paymentMethod,
          status: 'confirmed',
          paidOriginalAmount: donations[dIdx].paidOriginalAmount ?? donations[dIdx].paidNetAmount,
          paidGrossAmount: donations[dIdx].paidGrossAmount ?? donations[dIdx].paidAmount,
          paidCurrency: donations[dIdx].paidCurrency,
        });
        donations[dIdx].status = 'confirmed';
        donations[dIdx].reviewedAt = now;
        donations[dIdx].reviewedBy = adminName;
        donations[dIdx].originalAmount = dComm.originalAmount;
        donations[dIdx].grossAmount = dComm.grossAmount;
        donations[dIdx].commissionRate = dComm.commissionRate;
        donations[dIdx].commissionAmount = dComm.commissionAmount;
        donations[dIdx].netAmount = dComm.netAmount;
        if (dComm.paidGrossAmount !== undefined) {
          donations[dIdx].paidOriginalAmount = dComm.paidOriginalAmount;
          donations[dIdx].paidGrossAmount = dComm.paidGrossAmount;
          donations[dIdx].paidCommissionAmount = dComm.paidCommissionAmount;
          donations[dIdx].paidNetAmount = dComm.paidNetAmount;
        }
        donations[dIdx].commissionStatus = dComm.commissionStatus;
        if (dComm.isCountable) {
          const commRec = await upsertVerifiedGatewayCommissionRecord({
            sourceRecordId: donations[dIdx].id,
            purpose: 'platform_support',
            payerName: donations[dIdx].donorName,
            paymentMethod: donations[dIdx].paymentMethod,
            paypalOrderId: donations[dIdx].paypalOrderId,
            transactionId: donations[dIdx].transactionId,
            originalAmount: dComm.originalAmount,
            grossAmount: dComm.grossAmount,
            currency: dComm.currency,
            paidOriginalAmount: dComm.paidOriginalAmount,
            paidGrossAmount: dComm.paidGrossAmount,
            paidCurrency: dComm.paidCurrency,
            status: 'confirmed',
          });
          if (commRec) donations[dIdx].commissionRecordId = commRec.id;
        }
        writeSupportDonationsToDisk(donations);
        return sendJson(res, 200, {
          success: true,
          message: 'تم تأكيد استلام دعم المنصة بنجاح وتوثيقه في حساب دعم المنصة المستقل.',
        }, req);
      }

      const payments = await reconcilePaymentsFromCloudFirestore(true);
      const pIdx = payments.findIndex((p) => p.id === paymentId);

      let tenantId = body?.tenantId || '';
      let isRenewal = false;
      let paymentAmount = 180;
      let submittedDate = now;

      if (pIdx !== -1) {
        tenantId = payments[pIdx].tenantId || tenantId;
        isRenewal = payments[pIdx].type === 'renewal';
        paymentAmount = payments[pIdx].amount || 180;
        submittedDate = payments[pIdx].submittedAt || payments[pIdx].createdAt || now;
      }

      // Calculate periodStart & periodEnd
      let currentExpiresAt: string | undefined;
      const tenants = readTenantsFromDisk();
      let tIdx = tenants.findIndex((t) => t.id === tenantId);

      // If tenant only existed via payment record (legacy stub), reconstruct full tenant record so activation persists cleanly
      if (tIdx === -1 && tenantId && pIdx !== -1 && payments[pIdx].type !== 'ad_campaign') {
        const pay = payments[pIdx];
        tenants.unshift({
          id: tenantId,
          name: pay.tenantName || 'جمعية مسجلة',
          nameFr: `Association ${pay.tenantName || ''}`,
          nameEn: `Association ${pay.tenantName || ''}`,
          country: pay.country || 'المغرب',
          city: 'الدار البيضاء',
          slug: pay.tenantSlug || `assoc-${Date.now()}`,
          logoUrl: 'https://images.unsplash.com/photo-1582213782179-e0d53f98f2ca?auto=format&fit=crop&w=300&q=80',
          bannerImageUrl: 'https://images.unsplash.com/photo-1593113598332-cd288d649433?auto=format&fit=crop&w=1600&q=80',
          ownerId: pay.ownerId || `owner_${tenantId}`,
          ownerName: pay.ownerName || 'مسؤول الجمعية',
          ownerPhone: pay.ownerPhone || '',
          status: 'pending_activation',
          paymentVerified: false,
          createdAt: pay.createdAt || pay.submittedAt || now,
          updatedAt: now,
          tier: 'pro',
          monthlyFee: 180,
          isTemplate: false,
          isVisibleOnPublicPortal: false,
          enablePublicDonations: false,
        });
        tIdx = 0;
      }

      if (tIdx !== -1) {
        currentExpiresAt = tenants[tIdx].subscriptionExpiresAt;
      }

      let periodStart = body?.periodStart;
      let periodEnd = body?.periodEnd;

      const isAdCampaign = pIdx !== -1 && payments[pIdx].type === 'ad_campaign';
      const isPlatformSupport = pIdx !== -1 && (payments[pIdx].type === 'platform_support' || payments[pIdx].type === 'support' || payments[pIdx].tenantId === 'platform' || payments[pIdx].tenantId === 'platform_support');

      if (isPlatformSupport) {
        // Move to support donations and remove from tenant payments
        const spRecord = payments[pIdx];
        payments.splice(pIdx, 1);
        writePaymentsToDisk(payments, false);
        await deleteDocFromFirebaseServer('tenant_payments', spRecord.id).catch(() => {});

        const curDonations = readSupportDonationsFromDisk();
        const existingIdx = curDonations.findIndex((d) => d.id === spRecord.id);
        if (existingIdx !== -1) {
          curDonations[existingIdx].status = 'confirmed';
          curDonations[existingIdx].reviewedAt = now;
          curDonations[existingIdx].reviewedBy = adminName;
        } else {
          curDonations.unshift({
            ...spRecord,
            type: 'platform_support',
            status: 'confirmed',
            reviewedAt: now,
            reviewedBy: adminName,
          });
        }
        writeSupportDonationsToDisk(curDonations);

        return sendJson(res, 200, {
          success: true,
          message: 'تم تأكيد استلام دعم المنصة بنجاح وتوثيقه في حساب دعم المنصة.',
        }, req);
      }

      if (isAdCampaign) {
        const adStart = body?.periodStart || payments[pIdx].periodStart || now;
        const adEnd = body?.periodEnd || payments[pIdx].periodEnd || new Date(Date.now() + 30 * 24 * 60 * 60 * 1000).toISOString();
        const adComm = calculatePaymentCommission({
          originalAmount: Number(payments[pIdx].originalAmount ?? payments[pIdx].amount) || 0,
          currency: payments[pIdx].currency || 'MAD',
          paymentMethod: payments[pIdx].paymentMethod,
          status: 'confirmed',
          paidOriginalAmount: payments[pIdx].paidOriginalAmount ?? payments[pIdx].paidNetAmount,
          paidGrossAmount: payments[pIdx].paidGrossAmount ?? payments[pIdx].paidAmount,
          paidCurrency: payments[pIdx].paidCurrency,
        });
        payments[pIdx].status = 'confirmed';
        payments[pIdx].reviewedAt = now;
        payments[pIdx].reviewedBy = adminName;
        payments[pIdx].periodStart = adStart;
        payments[pIdx].periodEnd = adEnd;
        payments[pIdx].originalAmount = adComm.originalAmount;
        payments[pIdx].grossAmount = adComm.grossAmount;
        payments[pIdx].commissionRate = adComm.commissionRate;
        payments[pIdx].commissionAmount = adComm.commissionAmount;
        payments[pIdx].netAmount = adComm.netAmount;
        if (adComm.paidGrossAmount !== undefined) {
          payments[pIdx].paidOriginalAmount = adComm.paidOriginalAmount;
          payments[pIdx].paidGrossAmount = adComm.paidGrossAmount;
          payments[pIdx].paidCommissionAmount = adComm.paidCommissionAmount;
          payments[pIdx].paidNetAmount = adComm.paidNetAmount;
        }
        payments[pIdx].commissionStatus = adComm.commissionStatus;
        if (adComm.isCountable) {
          const commRec = await upsertVerifiedGatewayCommissionRecord({
            sourceRecordId: payments[pIdx].id,
            purpose: 'ad_campaign',
            tenantId: payments[pIdx].tenantId,
            tenantName: payments[pIdx].tenantName,
            payerName: payments[pIdx].ownerName,
            paymentMethod: String(payments[pIdx].paymentMethod),
            paypalOrderId: payments[pIdx].paypalOrderId,
            transactionId: payments[pIdx].transactionId,
            originalAmount: adComm.originalAmount,
            grossAmount: adComm.grossAmount,
            currency: adComm.currency,
            paidOriginalAmount: adComm.paidOriginalAmount,
            paidGrossAmount: adComm.paidGrossAmount,
            paidCurrency: adComm.paidCurrency,
            status: 'confirmed',
          });
          if (commRec) payments[pIdx].commissionRecordId = commRec.id;
        }
        payments[pIdx]._updatedAt = now;
        writePaymentsToDisk(payments, false);
        await persistPaymentToCloudFirestore(payments[pIdx]).catch(() => {});

        return sendJson(res, 200, {
          success: true,
          message: 'تم تأكيد دفع الحملة الإعلانية وتفعيلها بنجاح.',
          periodStart: adStart,
          periodEnd: adEnd,
        }, req);
      }

      if (!periodStart || !periodEnd) {
        const confTime = new Date(now).getTime();
        const currExpTime = currentExpiresAt ? new Date(currentExpiresAt).getTime() : 0;
        if (currExpTime > confTime) {
          const d = new Date(currExpTime);
          periodStart = d.toISOString();
          const next = new Date(d);
          next.setFullYear(next.getFullYear() + 1);
          periodEnd = next.toISOString();
        } else {
          const d = new Date(now);
          periodStart = d.toISOString();
          const next = new Date(d);
          next.setFullYear(next.getFullYear() + 1);
          periodEnd = next.toISOString();
        }
      }

      if (pIdx !== -1) {
        const existingPayHistory = Array.isArray(payments[pIdx].statusHistory) ? payments[pIdx].statusHistory : [];
        const payComm = calculatePaymentCommission({
          originalAmount: Number(payments[pIdx].originalAmount ?? payments[pIdx].amount) || 0,
          currency: payments[pIdx].currency || 'MAD',
          paymentMethod: payments[pIdx].paymentMethod,
          status: 'confirmed',
          paidOriginalAmount: payments[pIdx].paidOriginalAmount ?? payments[pIdx].paidNetAmount,
          paidGrossAmount: payments[pIdx].paidGrossAmount ?? payments[pIdx].paidAmount,
          paidCurrency: payments[pIdx].paidCurrency,
        });
        payments[pIdx].status = 'confirmed';
        payments[pIdx].paymentVerified = true;
        payments[pIdx].paymentVerifiedAt = payments[pIdx].paymentVerifiedAt || now;
        payments[pIdx].paymentVerifiedBy = payments[pIdx].paymentVerifiedBy || adminName;
        payments[pIdx].reviewedAt = now;
        payments[pIdx].reviewedBy = adminName;
        payments[pIdx].periodStart = periodStart;
        payments[pIdx].periodEnd = periodEnd;
        payments[pIdx].originalAmount = payComm.originalAmount;
        payments[pIdx].grossAmount = payComm.grossAmount;
        payments[pIdx].commissionRate = payComm.commissionRate;
        payments[pIdx].commissionAmount = payComm.commissionAmount;
        payments[pIdx].netAmount = payComm.netAmount;
        if (payComm.paidGrossAmount !== undefined) {
          payments[pIdx].paidOriginalAmount = payComm.paidOriginalAmount;
          payments[pIdx].paidGrossAmount = payComm.paidGrossAmount;
          payments[pIdx].paidCommissionAmount = payComm.paidCommissionAmount;
          payments[pIdx].paidNetAmount = payComm.paidNetAmount;
        }
        payments[pIdx].commissionStatus = payComm.commissionStatus;
        if (payComm.isCountable) {
          const commRec = await upsertVerifiedGatewayCommissionRecord({
            sourceRecordId: payments[pIdx].id,
            purpose: (payments[pIdx].type === 'renewal' ? 'renewal' : 'activation') as any,
            tenantId: payments[pIdx].tenantId,
            tenantName: payments[pIdx].tenantName,
            payerName: payments[pIdx].ownerName,
            paymentMethod: String(payments[pIdx].paymentMethod),
            paypalOrderId: payments[pIdx].paypalOrderId,
            transactionId: payments[pIdx].transactionId,
            originalAmount: payComm.originalAmount,
            grossAmount: payComm.grossAmount,
            currency: payComm.currency,
            paidOriginalAmount: payComm.paidOriginalAmount,
            paidGrossAmount: payComm.paidGrossAmount,
            paidCurrency: payComm.paidCurrency,
            status: 'confirmed',
          });
          if (commRec) payments[pIdx].commissionRecordId = commRec.id;
        }
        payments[pIdx]._updatedAt = now;
        payments[pIdx].statusHistory = [
          ...existingPayHistory,
          {
            status: 'confirmed',
            label: 'تم تفعيل المنصة والموافقة الإدارية',
            timestamp: now,
            actor: adminName,
            note: `تمت الموافقة الإدارية وتفعيل المنصة رسمياً.`,
          },
        ];
        writePaymentsToDisk(payments, false);
        await persistPaymentToCloudFirestore(payments[pIdx]).catch(() => {});
      }

      let activatedTenant: any = null;
      if (tIdx !== -1) {
        const currentTenant = tenants[tIdx];
        const existingTenantHistory = Array.isArray(currentTenant.subscriptionStatusHistory)
          ? currentTenant.subscriptionStatusHistory
          : [];
        activatedTenant = {
          ...currentTenant,
          status: 'active',
          paymentVerified: true,
          paymentVerifiedAt: currentTenant.paymentVerifiedAt || now,
          paymentVerifiedBy: currentTenant.paymentVerifiedBy || adminName,
          subscriptionStartedAt: currentTenant.subscriptionStartedAt || periodStart,
          subscriptionExpiresAt: periodEnd,
          lastRenewalPaymentId: paymentId,
          lastRenewalDate: now,
          activationFeePaid: currentTenant.activationFeePaid || paymentAmount,
          activationFeeDate: currentTenant.activationFeeDate || submittedDate,
          updatedAt: now,
          subscriptionStatusHistory: [
            ...existingTenantHistory,
            {
              status: 'active',
              label: 'مفعّلة',
              timestamp: now,
              actor: adminName,
              note: 'تم التحقق من صحة الدفع والموافقة الإدارية وتفعيل المنصة رسمياً.',
            },
          ],
        };
        tenants[tIdx] = activatedTenant;
        writeTenantsToDisk(tenants, false);
        await saveDocToFirebaseServer('tenants', activatedTenant.id, {
          ...activatedTenant,
          _updatedAt: now,
        }).catch(() => {});
      }

      return sendJson(res, 200, {
        success: true,
        message: 'تم تأكيد عملية الدفع وتحديث فترة الاشتراك بنجاح في قاعدة البيانات.',
        periodStart,
        periodEnd,
        tenant: activatedTenant,
        payment: pIdx !== -1 ? payments[pIdx] : undefined,
      }, req);
    }

    // 7. POST /api/platform-payments/:id/reject (Platform Admin ONLY)
    if (method === 'POST' && url.includes('/reject') && url.startsWith('/api/platform-payments/')) {
      const caller = requirePlatformAdmin(req, res, ['payments_manage', 'subscriptions_renewals_manage']);
      if (!caller) return true;

      const paymentId = url.replace('/api/platform-payments/', '').replace('/reject', '').split('?')[0];
      const body = await readBody(req).catch(() => ({}));
      const adminName = caller.displayName || 'الإدارة العامة';
      const reason = body?.reason || 'تعذر التحقق من صحة معلومات الدفع أو الإشعار المرفق.';
      const now = new Date().toISOString();

      const payments = await reconcilePaymentsFromCloudFirestore(true);
      const pIdx = payments.findIndex((p) => p.id === paymentId);

      let tenantId = '';
      let isActivation = true;
      if (pIdx !== -1) {
        const existingPayHistory = Array.isArray(payments[pIdx].statusHistory) ? payments[pIdx].statusHistory : [];
        const rejComm = calculatePaymentCommission({
          originalAmount: Number(payments[pIdx].originalAmount ?? payments[pIdx].amount) || 0,
          currency: payments[pIdx].currency || 'MAD',
          paymentMethod: payments[pIdx].paymentMethod,
          status: 'rejected',
        });
        payments[pIdx].status = 'rejected';
        payments[pIdx].paymentVerified = false;
        payments[pIdx].reviewedAt = now;
        payments[pIdx].reviewedBy = adminName;
        payments[pIdx].rejectionReason = reason;
        payments[pIdx].originalAmount = rejComm.originalAmount;
        payments[pIdx].grossAmount = rejComm.grossAmount;
        payments[pIdx].commissionRate = 0;
        payments[pIdx].commissionAmount = 0;
        payments[pIdx].netAmount = 0;
        payments[pIdx].commissionStatus = rejComm.isEligibleMethod ? 'excluded_failed' : 'excluded_method';
        payments[pIdx]._updatedAt = now;
        payments[pIdx].statusHistory = [
          ...existingPayHistory,
          {
            status: 'rejected',
            label: 'تم رفض طلب الاشتراك / الدفع',
            timestamp: now,
            actor: adminName,
            note: `سبب الرفض: ${reason}`,
          },
        ];
        await voidCommissionRecord({
          commissionId: payments[pIdx].commissionRecordId,
          orderId: payments[pIdx].paypalOrderId,
          captureId: payments[pIdx].transactionId,
          sourceRecordId: payments[pIdx].id,
          targetStatus: 'failed',
          reason,
          actorName: adminName,
        }).catch(() => null);
        tenantId = payments[pIdx].tenantId;
        isActivation = payments[pIdx].type !== 'renewal' && payments[pIdx].type !== 'ad_campaign';
        writePaymentsToDisk(payments, false);
        await persistPaymentToCloudFirestore(payments[pIdx]).catch(() => {});
      }

      if (tenantId && isActivation) {
        const tenants = readTenantsFromDisk();
        const tIdx = tenants.findIndex((t) => t.id === tenantId);
        if (tIdx !== -1 && tenants[tIdx].status !== 'active') {
          const currentTenant = tenants[tIdx];
          const existingTenantHistory = Array.isArray(currentTenant.subscriptionStatusHistory)
            ? currentTenant.subscriptionStatusHistory
            : [];
          const updatedTenant = {
            ...currentTenant,
            status: 'pending_subscription',
            paymentVerified: false,
            updatedAt: now,
            subscriptionStatusHistory: [
              ...existingTenantHistory,
              {
                status: 'rejected',
                label: 'تم رفض طلب الاشتراك (العودة إلى: في انتظار الدفع)',
                timestamp: now,
                actor: adminName,
                note: `تم رفض عملية الدفع من طرف الإدارة. السبب: ${reason}`,
              },
            ],
          };
          tenants[tIdx] = updatedTenant;
          writeTenantsToDisk(tenants, false);
          await saveDocToFirebaseServer('tenants', updatedTenant.id, {
            ...updatedTenant,
            _updatedAt: now,
          }).catch(() => {});
        }
      }

      return sendJson(res, 200, {
        success: true,
        message: 'تم رفض عملية الدفع بنجاح.',
      }, req);
    }

    // 8. POST /api/platform-payments/:id/cancel (Platform Admin OR Owning Tenant Admin)
    if (method === 'POST' && url.includes('/cancel') && url.startsWith('/api/platform-payments/')) {
      const caller = resolveVerifiedCaller(req);
      if (!caller) {
        return sendJson(res, 401, { success: false, error: 'غير مصرح بالوصول: يلزم تسجيل الدخول لإلغاء الطلب.' }, req);
      }

      const paymentId = url.replace('/api/platform-payments/', '').replace('/cancel', '').split('?')[0];
      const payments = await reconcilePaymentsFromCloudFirestore(true);
      const pIdx = payments.findIndex((p) => p.id === paymentId);

      if (pIdx !== -1) {
        const cancelledPayment = payments[pIdx];
        if (!requireTenantAdmin(req, res, cancelledPayment.tenantId, { allowPlatformSubAdminPermission: 'payments_manage' })) {
          return true;
        }
        await voidCommissionRecord({
          commissionId: cancelledPayment.commissionRecordId,
          orderId: cancelledPayment.paypalOrderId,
          captureId: cancelledPayment.transactionId,
          sourceRecordId: cancelledPayment.id,
          targetStatus: 'cancelled',
          reason: 'تم إلغاء عملية الدفع.',
          actorName: caller.displayName || 'المستخدم',
        }).catch(() => null);
        payments.splice(pIdx, 1);
        writePaymentsToDisk(payments, false);
        await deleteDocFromFirebaseServer('tenant_payments', paymentId).catch(() => {});

        if ((!cancelledPayment.type || cancelledPayment.type === 'activation') && cancelledPayment.tenantId) {
          const tenants = readTenantsFromDisk();
          const tIdx = tenants.findIndex((t) => t.id === cancelledPayment.tenantId);
          if (tIdx !== -1 && tenants[tIdx].status !== 'active') {
            const now = new Date().toISOString();
            tenants[tIdx].status = 'pending_subscription';
            tenants[tIdx].paymentVerified = false;
            tenants[tIdx].updatedAt = now;
            writeTenantsToDisk(tenants, false);
            await saveDocToFirebaseServer('tenants', tenants[tIdx].id, {
              ...tenants[tIdx],
              _updatedAt: now,
            }).catch(() => {});
          }
        }
      }

      return sendJson(res, 200, {
        success: true,
        message: 'تم إلغاء طلب الدفع بنجاح.',
      }, req);
    }

    return sendJson(res, 404, { success: false, error: 'Endpoint not found' }, req);
  } catch (err: any) {
    console.error('[platformPaymentsApiHandler error]', err);
    return sendJson(res, 500, { success: false, error: err?.message || 'Server error' }, req);
  }
}
