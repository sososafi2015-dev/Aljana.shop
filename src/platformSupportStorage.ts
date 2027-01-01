import {
  PlatformSupportSettings,
  CustomSupportPaymentMethod,
  SupportDonationRecord,
  PaymentConfirmationPageSettings,
} from './types';
import { loadData, saveData } from './storage';
import { getMasterAuthToken } from './authSessionClient';
import { getFirebaseIdTokenHeader } from './firebase';
import { dedupeInFlight } from './utils/cacheSyncManager';
import { PAYMENT_CONFIRMATION_ROUTE_PATH } from './utils/paymentReturnState';
import {
  extractSettingsEpochMs,
  fetchFirestoreSupportSettingsDoc,
  fetchFirestorePaymentSettingsDoc,
  writeSupportSettingsToFirestoreAndVerify,
  writePaymentSettingsToFirestoreAndVerify,
} from './utils/paymentFirestoreSync';

export const PLATFORM_SUPPORT_STORAGE_KEY = 'chayef_platform_support_settings_v1';
export const PLATFORM_SUPPORT_DONATIONS_STORAGE_KEY = 'chayef_platform_support_donations_v1';

export interface SubmitPlatformSupportInput {
  supporterName?: string;
  supporterPhone?: string;
  amount: number;
  currency: string;
  country?: string;
  paymentMethod: string;
  proofDocumentUrl?: string;
  proofFileName?: string;
  cardLast4?: string;
  notes?: string;
  transactionReference?: string;
}

export const DEFAULT_PAYMENT_CONFIRMATION_PAGE_SETTINGS: PaymentConfirmationPageSettings = {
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

export function sanitizeHexColor(val: unknown, fallback: string): string {
  if (typeof val !== 'string') return fallback;
  const trimmed = val.trim();
  return /^#[0-9a-fA-F]{6}$/.test(trimmed) ? trimmed.toLowerCase() : fallback;
}

export function sanitizeConfirmationLogoUrl(val: unknown): string {
  if (typeof val !== 'string') return '';
  const trimmed = val.trim();
  if (!trimmed) return '';
  if (trimmed.length > 2048) return '';
  // Allow only safe relative upload/asset paths or https/http URLs (never javascript:, data:text/html, or svg)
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

export function normalizeConfirmationPageSettings(raw: any): PaymentConfirmationPageSettings {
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
    logoUrl: sanitizeConfirmationLogoUrl(src.logoUrl),
    primaryColor: sanitizeHexColor(src.primaryColor, def.primaryColor),
    backgroundColor: sanitizeHexColor(src.backgroundColor, def.backgroundColor),
    cardColor: sanitizeHexColor(src.cardColor, def.cardColor),
    textColor: sanitizeHexColor(src.textColor, def.textColor),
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

export function getPaymentConfirmationPageUrl(): string {
  if (typeof window !== 'undefined' && window.location?.origin) {
    return `${window.location.origin}${PAYMENT_CONFIRMATION_ROUTE_PATH}`;
  }
  return PAYMENT_CONFIRMATION_ROUTE_PATH;
}

export const defaultPlatformSupportSettings: PlatformSupportSettings = {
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
    instructions: 'معاملة إلكترونية فورية وآمنة 100% لدعم استمرارية وتطوير SYOMAX منصة العمل الجمعوي.',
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
  lastUpdated: '1970-01-01T00:00:00.000Z',
  updatedBy: 'الإدارة العامة',
};

function pickStr(primaryVal: unknown, fallbackVal: string): string {
  return typeof primaryVal === 'string' ? primaryVal : fallbackVal;
}

function cleanBrandText(val: string): string {
  return val
    .replace(/\byoux\b/gi, 'SYOMAX')
    .replace(/\bsyoumax\b/gi, 'SYOMAX')
    .replace(/\bAljana\b/gi, 'SYOMAX');
}

export function normalizePlatformSupportSettings(raw: any): PlatformSupportSettings {
  const src = raw && typeof raw === 'object' ? raw : {};
  const needsLegacyV3Upgrade =
    src._unifiedBankMigrationV3 !== true &&
    (!src.cihBankAccount ||
      /007\s*780|2305\s*9038|CP-8849201|835780030017096516760223|\+212\s*661-234567|SMART ASSOC SARL|SYOMAX منصة العمل الجمعوي/i.test(
        JSON.stringify({ bank: src.bankAccount, cash: src.cashPlus })
      ));

  const srcBank = src.bankAccount || {};
  const srcCih = src.cihBankAccount || {};
  const srcCash = src.cashPlus || {};
  const srcCard = src.creditCard || {};
  const srcPaypal = src.paypal || {};
  const def = defaultPlatformSupportSettings;
  const defCih = def.cihBankAccount!;

  const normalizedBank = needsLegacyV3Upgrade
    ? {
        ...def.bankAccount,
        enabled: typeof srcBank.enabled === 'boolean' ? srcBank.enabled : def.bankAccount.enabled,
        additionalInstructions: pickStr(srcBank.additionalInstructions, def.bankAccount.additionalInstructions),
        countriesMode: 'all' as const,
        allowedCountries: [],
      }
    : {
        ...def.bankAccount,
        ...srcBank,
        enabled: typeof srcBank.enabled === 'boolean' ? srcBank.enabled : def.bankAccount.enabled,
        accountHolder: cleanBrandText(pickStr(srcBank.accountHolder, def.bankAccount.accountHolder)),
        bankName: pickStr(srcBank.bankName, def.bankAccount.bankName),
        rib: pickStr(srcBank.rib, def.bankAccount.rib),
        iban: pickStr(srcBank.iban, def.bankAccount.iban),
        additionalInstructions: pickStr(srcBank.additionalInstructions, def.bankAccount.additionalInstructions),
        countriesMode: srcBank.countriesMode || 'all',
        allowedCountries: Array.isArray(srcBank.allowedCountries)
          ? srcBank.allowedCountries
          : def.bankAccount.allowedCountries,
      };

  const normalizedCihBank = needsLegacyV3Upgrade
    ? {
        ...defCih,
        enabled: true,
        countriesMode: 'all' as const,
        allowedCountries: [],
      }
    : {
        ...defCih,
        ...srcCih,
        enabled: typeof srcCih.enabled === 'boolean' ? srcCih.enabled : defCih.enabled,
        accountHolder: cleanBrandText(pickStr(srcCih.accountHolder, defCih.accountHolder)),
        bankName: pickStr(srcCih.bankName, defCih.bankName),
        rib: pickStr(srcCih.rib, defCih.rib),
        iban: pickStr(srcCih.iban, defCih.iban),
        additionalInstructions: pickStr(srcCih.additionalInstructions, defCih.additionalInstructions),
        countriesMode: srcCih.countriesMode || 'all',
        allowedCountries: Array.isArray(srcCih.allowedCountries)
          ? srcCih.allowedCountries
          : defCih.allowedCountries,
      };

  const normalizedCash = needsLegacyV3Upgrade
    ? {
        ...def.cashPlus,
        enabled: typeof srcCash.enabled === 'boolean' ? srcCash.enabled : def.cashPlus.enabled,
        instructions: pickStr(srcCash.instructions, def.cashPlus.instructions),
        qrCodeEnabled: typeof srcCash.qrCodeEnabled === 'boolean' ? srcCash.qrCodeEnabled : false,
        qrCodeUrl: typeof srcCash.qrCodeUrl === 'string' ? srcCash.qrCodeUrl : '',
        qrCodeFileName: typeof srcCash.qrCodeFileName === 'string' ? srcCash.qrCodeFileName : '',
        qrCodeInstructions: pickStr(srcCash.qrCodeInstructions, def.cashPlus.qrCodeInstructions || ''),
        countriesMode: 'specific' as const,
        allowedCountries: ['المغرب'],
      }
    : {
        ...def.cashPlus,
        ...srcCash,
        enabled: typeof srcCash.enabled === 'boolean' ? srcCash.enabled : def.cashPlus.enabled,
        beneficiaryName: cleanBrandText(pickStr(srcCash.beneficiaryName, def.cashPlus.beneficiaryName)),
        phone: pickStr(srcCash.phone, def.cashPlus.phone),
        accountOrRef: pickStr(srcCash.accountOrRef, def.cashPlus.accountOrRef),
        instructions: pickStr(srcCash.instructions, def.cashPlus.instructions),
        qrCodeEnabled: typeof srcCash.qrCodeEnabled === 'boolean' ? srcCash.qrCodeEnabled : false,
        qrCodeUrl: typeof srcCash.qrCodeUrl === 'string' ? srcCash.qrCodeUrl : '',
        qrCodeFileName: typeof srcCash.qrCodeFileName === 'string' ? srcCash.qrCodeFileName : '',
        qrCodeInstructions: pickStr(srcCash.qrCodeInstructions, def.cashPlus.qrCodeInstructions || ''),
        countriesMode: srcCash.countriesMode || 'specific',
        allowedCountries: Array.isArray(srcCash.allowedCountries)
          ? srcCash.allowedCountries
          : def.cashPlus.allowedCountries,
      };

  return {
    ...def,
    ...src,
    _unifiedBankMigrationV3: true,
    presetAmountsMad:
      Array.isArray(src.presetAmountsMad) && src.presetAmountsMad.length > 0
        ? src.presetAmountsMad
        : def.presetAmountsMad,
    presetAmountsUsd:
      Array.isArray(src.presetAmountsUsd) && src.presetAmountsUsd.length > 0
        ? src.presetAmountsUsd
        : def.presetAmountsUsd,
    allowCustomAmount: typeof src.allowCustomAmount === 'boolean' ? src.allowCustomAmount : true,
    minCustomAmountMad: typeof src.minCustomAmountMad === 'number' ? src.minCustomAmountMad : def.minCustomAmountMad,
    minCustomAmountUsd: typeof src.minCustomAmountUsd === 'number' ? src.minCustomAmountUsd : def.minCustomAmountUsd,
    bankAccount: normalizedBank,
    cihBankAccount: normalizedCihBank,
    cashPlus: normalizedCash,
    creditCard: {
      ...def.creditCard,
      ...srcCard,
      enabled: typeof srcCard.enabled === 'boolean' ? srcCard.enabled : def.creditCard.enabled,
      gatewayName: pickStr(srcCard.gatewayName, def.creditCard.gatewayName),
      paymentUrl: typeof srcCard.paymentUrl === 'string' ? srcCard.paymentUrl : '',
      instructions: cleanBrandText(pickStr(srcCard.instructions, def.creditCard.instructions)),
      countriesMode: srcCard.countriesMode || 'all',
      allowedCountries: Array.isArray(srcCard.allowedCountries)
        ? srcCard.allowedCountries
        : def.creditCard.allowedCountries,
    },
    paypal: {
      ...def.paypal,
      ...srcPaypal,
      enabled: typeof srcPaypal.enabled === 'boolean' ? srcPaypal.enabled : def.paypal.enabled,
      email: pickStr(srcPaypal.email, def.paypal.email),
      paymentUrl: typeof srcPaypal.paymentUrl === 'string' ? srcPaypal.paymentUrl : '',
      instructions: cleanBrandText(pickStr(srcPaypal.instructions, def.paypal.instructions)),
      clientId: pickStr(srcPaypal.clientId, def.paypal.clientId || ''),
      mode: srcPaypal.mode === 'sandbox' ? 'sandbox' : 'live',
      isConnected: typeof srcPaypal.isConnected === 'boolean' ? srcPaypal.isConnected : def.paypal.isConnected,
      countriesMode: srcPaypal.countriesMode || 'all',
      allowedCountries: Array.isArray(srcPaypal.allowedCountries)
        ? srcPaypal.allowedCountries
        : def.paypal.allowedCountries,
    },
    customMethods: Array.isArray(src.customMethods)
      ? src.customMethods.map((m: CustomSupportPaymentMethod) => ({
          ...m,
          countriesMode: m.countriesMode || 'all',
          allowedCountries: Array.isArray(m.allowedCountries) ? m.allowedCountries : [],
        }))
      : [],
    confirmationPage: normalizeConfirmationPageSettings(src.confirmationPage),
    lastUpdated: typeof src.lastUpdated === 'string' ? src.lastUpdated : def.lastUpdated,
    updatedBy: typeof src.updatedBy === 'string' ? src.updatedBy : def.updatedBy,
  };
}

/**
 * Returns the current platform support settings from local cache (hydrated from Firestore).
 */
export function getPlatformSupportSettings(): PlatformSupportSettings {
  const loaded = loadData<PlatformSupportSettings>(PLATFORM_SUPPORT_STORAGE_KEY, defaultPlatformSupportSettings);
  return normalizePlatformSupportSettings(loaded);
}

/**
 * Applies an incoming Cloud Firestore snapshot (`platform_support_settings/main`) to local cache & UI
 * strictly guarded by timestamp so older payloads never overwrite newer saved edits.
 */
export function applyRealtimePlatformSupportSettings(remoteData: Record<string, any>): void {
  if (!remoteData || typeof remoteData !== 'object') return;
  const local = getPlatformSupportSettings();
  const localTs = extractSettingsEpochMs(local);
  const remoteTs = extractSettingsEpochMs(remoteData);
  const localVer = Number((local as any).version || 0);
  const remoteVer = Number(remoteData.version || 0);

  if (localTs > 0 && remoteTs > 0 && remoteTs < localTs && remoteVer <= localVer) {
    return;
  }

  const normalized = normalizePlatformSupportSettings({
    ...remoteData,
    lastUpdated:
      remoteTs > 0 ? new Date(remoteTs).toISOString() : remoteData.lastUpdated || new Date().toISOString(),
  });

  saveData(PLATFORM_SUPPORT_STORAGE_KEY, normalized);
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent('platform-support-settings-updated', { detail: normalized }));
  }
}

/**
 * Synchronizes platform support settings strictly from Cloud Firestore (primary source of truth)
 * and backend storage, never allowing older disk defaults to overwrite newer Firestore edits.
 */
export async function syncPlatformSupportSettingsFromBackend(
  forceServer = true
): Promise<PlatformSupportSettings> {
  return dedupeInFlight(`platform_support_settings:${forceServer ? 'server' : 'default'}`, async () => {
  let firestoreSupport: Record<string, any> | null = null;
  let firestorePayment: Record<string, any> | null = null;
  let backendSupport: Record<string, any> | null = null;

  await Promise.all([
    fetchFirestoreSupportSettingsDoc(forceServer)
      .then((docData) => {
        firestoreSupport = docData;
      })
      .catch(() => {}),
    fetchFirestorePaymentSettingsDoc(forceServer)
      .then((docData) => {
        firestorePayment = docData;
      })
      .catch(() => {}),
    fetch(`/api/platform-support/settings?_t=${Date.now()}`, {
      cache: 'no-store',
      headers: { 'Cache-Control': 'no-cache' },
    })
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => {
        if (data && data.success && data.settings) {
          backendSupport = data.settings;
        }
      })
      .catch(() => {}),
  ]);

  const currentLocal = getPlatformSupportSettings();
  const localTs = extractSettingsEpochMs(currentLocal);
  const fsSupportTs = extractSettingsEpochMs(firestoreSupport);
  const fsPaymentTs = extractSettingsEpochMs(firestorePayment);
  const backendTs = extractSettingsEpochMs(backendSupport);

  // Cloud Firestore is authoritative whenever its timestamp >= backend disk JSON & local cache
  let chosenRaw: any = currentLocal;
  let chosenTs = localTs;

  if (backendSupport && backendTs > chosenTs && fsSupportTs === 0) {
    chosenRaw = backendSupport;
    chosenTs = backendTs;
  }
  if (firestoreSupport && (fsSupportTs >= chosenTs || chosenTs === 0 || backendTs > fsSupportTs === false)) {
    if (fsSupportTs >= backendTs && fsSupportTs >= localTs) {
      chosenRaw = firestoreSupport;
      chosenTs = fsSupportTs;
    } else if (backendSupport && backendTs > fsSupportTs && fsSupportTs === 0) {
      chosenRaw = backendSupport;
      chosenTs = backendTs;
    } else if (fsSupportTs > 0 && fsSupportTs >= localTs) {
      chosenRaw = firestoreSupport;
      chosenTs = fsSupportTs;
    }
  }

  let normalized = normalizePlatformSupportSettings(chosenRaw);

  // If platform_payment_settings/main in Firestore has newer unified Bank/CashPlus edits, reflect them
  if (firestorePayment && fsPaymentTs > chosenTs) {
    normalized = normalizePlatformSupportSettings({
      ...normalized,
      bankAccount: {
        ...normalized.bankAccount,
        ...(firestorePayment.bankAccount || {}),
      },
      cihBankAccount: {
        ...(normalized.cihBankAccount || defaultPlatformSupportSettings.cihBankAccount),
        ...(firestorePayment.cihBankAccount || {}),
      },
      cashPlus: {
        ...normalized.cashPlus,
        ...(firestorePayment.cashPlus || {}),
      },
      creditCard: {
        ...normalized.creditCard,
        ...(firestorePayment.creditCard || {}),
      },
      paypal: {
        ...normalized.paypal,
        ...(firestorePayment.paypal || {}),
        clientId: firestorePayment.paypal?.clientId || normalized.paypal.clientId,
        mode: firestorePayment.paypal?.mode || normalized.paypal.mode,
        isConnected: firestorePayment.paypal?.isConnected ?? normalized.paypal.isConnected,
      },
      _unifiedBankMigrationV3: Boolean(
        (firestorePayment as any)._unifiedBankMigrationV3 || normalized._unifiedBankMigrationV3
      ),
      lastUpdated: firestorePayment.lastUpdated || new Date(fsPaymentTs).toISOString(),
    });
  }

  // Always overlay live authoritative server PayPal gateway state (clientId, mode, isConnected, businessEmail)
  // because PayPal API credentials live exclusively on the server vault/env and are never stored in Firestore.
  if (backendSupport?.paypal) {
    const srvPp = backendSupport.paypal;
    normalized = normalizePlatformSupportSettings({
      ...normalized,
      paypal: {
        ...normalized.paypal,
        clientId: srvPp.clientId || normalized.paypal.clientId,
        mode: srvPp.mode === 'sandbox' ? 'sandbox' : 'live',
        isConnected: Boolean(srvPp.isConnected),
        email: (srvPp.isConnected && srvPp.email) ? srvPp.email : (normalized.paypal.email || srvPp.email),
      },
    });
  }

  saveData(PLATFORM_SUPPORT_STORAGE_KEY, normalized);
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent('platform-support-settings-updated', { detail: normalized }));
  }
  return normalized;
  });
}

/**
 * Permanently persists Platform Support settings (including Bank Account & Cash Plus) directly to Cloud Firestore,
 * verifies persistence via `getDocFromServer`, keeps `platform_payment_settings/main` synchronized,
 * and updates local cache + backend disk ONLY after Firestore confirms the save.
 */
export async function savePlatformSupportSettingsPermanent(
  settings: PlatformSupportSettings,
  updatedBy = 'الإدارة العامة للمنصة',
  options?: { skipPaymentSync?: boolean }
): Promise<{
  ok: boolean;
  savedToFirestore: boolean;
  requiresFirebaseAuth?: boolean;
  settings: PlatformSupportSettings;
  error?: string;
}> {
  const { clientSecret: _stripSecret, ...safePaypal } = (settings.paypal || {}) as any;
  const candidate = normalizePlatformSupportSettings({
    ...settings,
    paypal: safePaypal,
    lastUpdated: new Date().toISOString(),
    updatedBy,
  });

  // 1. Write & verify in Cloud Firestore (`platform_support_settings/main`)
  const fsSupportRes = await writeSupportSettingsToFirestoreAndVerify(candidate, updatedBy);
  if (!fsSupportRes.ok || !fsSupportRes.data) {
    return {
      ok: false,
      savedToFirestore: false,
      requiresFirebaseAuth: fsSupportRes.requiresFirebaseAuth,
      settings: getPlatformSupportSettings(),
      error: fsSupportRes.error || 'تعذر تأكيد حفظ التعديلات في قاعدة بيانات Firebase Firestore.',
    };
  }

  const confirmedSupport = normalizePlatformSupportSettings({
    ...candidate,
    ...fsSupportRes.data,
  });

  // 2. Keep `platform_payment_settings/main` unified in Firestore so Bank & Cash Plus match platform-wide
  if (!options?.skipPaymentSync) {
    const existingPaymentDoc = await fetchFirestorePaymentSettingsDoc(true);
    const localPaymentRaw = loadData<any>('chayef_platform_payment_settings_v1', {});
    const basePayment = existingPaymentDoc || localPaymentRaw || {};
    const mergedPaymentPayload: any = {
      activationFeeMad: Number(basePayment.activationFeeMad) > 0 ? Number(basePayment.activationFeeMad) : 180,
      activationFeeUsd: Number(basePayment.activationFeeUsd) > 0 ? Number(basePayment.activationFeeUsd) : 18,
      adCreationFeeMad: Number(basePayment.adCreationFeeMad) > 0 ? Number(basePayment.adCreationFeeMad) : 199,
      adCreationFeeUsd: Number(basePayment.adCreationFeeUsd) > 0 ? Number(basePayment.adCreationFeeUsd) : 20,
      exchangeRate: Number(basePayment.exchangeRate) >= 0.1 ? Number(basePayment.exchangeRate) : 10,
      activationNoticeText:
        basePayment.activationNoticeText ||
        'لا يُسمح بالدخول إلى لوحة التحكم أو استخدام واجهة المنصة أو عرضها للعموم قبل تسديد مبلغ الاشتراك المطلوب والحصول على موافقة الإدارة العامة.',
      bankAccount: confirmedSupport.bankAccount,
      cihBankAccount: confirmedSupport.cihBankAccount,
      cashPlus: confirmedSupport.cashPlus,
      creditCard: confirmedSupport.creditCard,
      paypal: confirmedSupport.paypal,
      _unifiedBankMigrationV3: true,
      lastUpdated: confirmedSupport.lastUpdated || new Date().toISOString(),
      updatedBy,
    };

    const fsPaySyncRes = await writePaymentSettingsToFirestoreAndVerify(mergedPaymentPayload, updatedBy);
    if (!fsPaySyncRes.ok || !fsPaySyncRes.data) {
      return {
        ok: false,
        savedToFirestore: false,
        requiresFirebaseAuth: fsPaySyncRes.requiresFirebaseAuth,
        settings: confirmedSupport,
        error:
          fsPaySyncRes.error ||
          'تم حفظ بيانات الدعم، لكن تعذر مزامنة معلومات الدفع الموحدة مع مستند platform_payment_settings في Firebase.',
      };
    }

    const syncedPaymentData = {
      ...mergedPaymentPayload,
      ...fsPaySyncRes.data,
    };
    saveData('chayef_platform_payment_settings_v1', syncedPaymentData);
    if (typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent('platform-payment-settings-updated', { detail: syncedPaymentData }));
    }
  }

  // 3. Mirror verified Firestore settings to backend disk if master admin token is active
  const masterToken = getMasterAuthToken();
  if (masterToken) {
    try {
      const fbHeaders = await getFirebaseIdTokenHeader().catch(() => ({}));
      await fetch('/api/platform-support/settings', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${masterToken}`,
          ...fbHeaders,
        },
        body: JSON.stringify(confirmedSupport),
      });
    } catch (err) {
      console.warn('[platformSupportStorage] Backend mirror sync notice:', err);
    }
  }

  // 4. Commit to local cache & notify live UI components ONLY after confirmed Firestore save
  saveData(PLATFORM_SUPPORT_STORAGE_KEY, confirmedSupport);
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent('platform-support-settings-updated', { detail: confirmedSupport }));
  }

  return {
    ok: true,
    savedToFirestore: true,
    settings: confirmedSupport,
  };
}

/**
 * Legacy synchronous wrapper retained for internal cache synchronization (never fakes Firestore persistence).
 */
export function savePlatformSupportSettings(settings: PlatformSupportSettings, updatedBy = 'الإدارة العامة للمنصة'): void {
  const updated = normalizePlatformSupportSettings({
    ...settings,
    lastUpdated: settings.lastUpdated || new Date().toISOString(),
    updatedBy,
  });

  saveData(PLATFORM_SUPPORT_STORAGE_KEY, updated);

  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent('platform-support-settings-updated', { detail: updated }));
  }
}

// Initial client-side sync from Cloud Firestore & backend (timestamp-guarded)
if (typeof window !== 'undefined') {
  syncPlatformSupportSettingsFromBackend(true).catch(() => {});
}

// ==================== PLATFORM SUPPORT DONATIONS STORAGE & ACCOUNT ====================

/**
 * Returns all platform support donations from persistent local storage.
 * Completely isolated from any association's ledger or balance.
 */
export function getAllPlatformSupportDonations(): SupportDonationRecord[] {
  return loadData<SupportDonationRecord[]>(PLATFORM_SUPPORT_DONATIONS_STORAGE_KEY, []);
}

/**
 * Persists all platform support donations and broadcasts the change.
 */
export function saveAllPlatformSupportDonations(donations: SupportDonationRecord[]): void {
  // Prune oversized data URLs for old history (> 5 items) to prevent local storage quota bloat
  const sanitized = donations.map((d, idx) => {
    if (idx > 4 && d.proofDocumentUrl && d.proofDocumentUrl.startsWith('data:') && d.proofDocumentUrl.length > 50000) {
      return { ...d, proofDocumentUrl: '' };
    }
    return d;
  });

  saveData(PLATFORM_SUPPORT_DONATIONS_STORAGE_KEY, sanitized);

  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent('platform-support-donations-changed', { detail: sanitized }));
  }

  // Sync to backend asynchronously (Master Admin only; public donations POST directly to /donations)
  const masterToken = getMasterAuthToken();
  if (masterToken) {
    getFirebaseIdTokenHeader()
      .catch(() => ({}))
      .then((fbHeaders) =>
        fetch('/api/platform-support/donations/sync', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${masterToken}`,
            ...fbHeaders,
          },
          body: JSON.stringify({ donations: sanitized }),
        })
      )
      .catch(() => {});
  }
}

/**
 * Submits a new payment for platform support.
 * Recorded exclusively in the Platform Support Account (حساب دعم وتطوير المنصة).
 */
export async function submitPlatformSupportDonation(
  input: SubmitPlatformSupportInput & { paypalOrderId?: string; verifiedByPayPal?: boolean; mode?: 'sandbox' | 'live' }
): Promise<{ success: boolean; donation?: SupportDonationRecord; error?: string }> {
  try {
    const isVerifiedPayPal = Boolean(input.verifiedByPayPal && input.paypalOrderId);
    const now = new Date().toISOString();
    const refCode = input.transactionReference || `SUP-${Date.now().toString().slice(-6)}-${Math.floor(100 + Math.random() * 900)}`;

    const newDonation: SupportDonationRecord = {
      id: `sup_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`,
      type: 'platform_support',
      donorName: (input.supporterName && input.supporterName.trim()) || 'فاعل خير / داعم للمنصة',
      donorPhone: (input.supporterPhone && input.supporterPhone.trim()) || undefined,
      donorNote: input.notes?.trim() || undefined,
      amount: Number(input.amount),
      currency: input.currency,
      paidAmount: Number(input.amount),
      paidCurrency: input.currency,
      paymentMethod: input.paymentMethod,
      paypalOrderId: input.paypalOrderId,
      status: isVerifiedPayPal ? 'confirmed' : 'pending',
      mode: input.mode === 'sandbox' ? 'sandbox' : 'live',
      createdAt: now,
      submittedAt: now,
      reviewedAt: isVerifiedPayPal ? now : undefined,
      reviewedBy: isVerifiedPayPal ? 'PayPal Verified Gateway' : undefined,
      transactionReference: refCode,
      proofDocumentUrl: input.proofDocumentUrl,
      proofFileName: input.proofFileName,
      cardLast4: input.cardLast4,
      country: input.country || (input.currency === 'MAD' ? 'المغرب' : 'دولي'),
    };

    const masterToken = getMasterAuthToken();
    const fbHeaders = await getFirebaseIdTokenHeader().catch(() => ({}));
    const res = await fetch('/api/platform-support/donations', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(masterToken ? { Authorization: `Bearer ${masterToken}` } : {}),
        ...fbHeaders,
      },
      body: JSON.stringify(newDonation),
    });

    const data = await res.json().catch(() => null);
    if (!res.ok || !data?.success || !data?.donation) {
      return {
        success: false,
        error: data?.error || 'تعذر حفظ طلب تأكيد الدفع في قاعدة البيانات. يرجى المحاولة مرة أخرى.',
      };
    }

    const savedDonation: SupportDonationRecord = data.donation;
    const existing = getAllPlatformSupportDonations();
    const updated = [savedDonation, ...existing.filter((d) => d.id !== savedDonation.id)];
    saveAllPlatformSupportDonations(updated);

    return { success: true, donation: savedDonation };
  } catch (err: any) {
    return { success: false, error: err?.message || 'تعذر تسجيل مساهمة دعم المنصة.' };
  }
}

/**
 * Super Admin confirms a pending platform support donation (e.g. after verifying receipt).
 */
export async function confirmPlatformSupportDonation(
  id: string,
  adminName: string = 'الإدارة العامة للمنصة'
): Promise<{ success: boolean; error?: string }> {
  const donations = getAllPlatformSupportDonations();
  const idx = donations.findIndex((d) => d.id === id);

  if (idx === -1) {
    return { success: false, error: 'عملية الدعم غير موجودة.' };
  }

  const now = new Date().toISOString();
  donations[idx] = {
    ...donations[idx],
    status: 'confirmed',
    reviewedAt: now,
    reviewedBy: adminName,
  };

  saveAllPlatformSupportDonations(donations);

  const masterToken = getMasterAuthToken();
  const fbHeaders = await getFirebaseIdTokenHeader().catch(() => ({}));
  fetch(`/api/platform-support/donations/${encodeURIComponent(id)}/confirm`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      ...fbHeaders,
      ...(masterToken ? { Authorization: `Bearer ${masterToken}` } : {}),
    },
    body: JSON.stringify({ adminName }),
  }).catch(() => {});

  return { success: true };
}

/**
 * Super Admin rejects a pending platform support donation.
 */
export async function rejectPlatformSupportDonation(
  id: string,
  adminName: string = 'الإدارة العامة للمنصة',
  reason: string = 'تعذر التحقق من صحة معلومات الدفع أو الإشعار المرفق.'
): Promise<{ success: boolean; error?: string }> {
  const donations = getAllPlatformSupportDonations();
  const idx = donations.findIndex((d) => d.id === id);

  if (idx === -1) {
    return { success: false, error: 'عملية الدعم غير موجودة.' };
  }

  const now = new Date().toISOString();
  donations[idx] = {
    ...donations[idx],
    status: 'cancelled',
    rejectionReason: reason,
    reviewedAt: now,
    reviewedBy: adminName,
  };

  saveAllPlatformSupportDonations(donations);

  const masterToken = getMasterAuthToken();
  const fbHeaders = await getFirebaseIdTokenHeader().catch(() => ({}));
  fetch(`/api/platform-support/donations/${encodeURIComponent(id)}/reject`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      ...fbHeaders,
      ...(masterToken ? { Authorization: `Bearer ${masterToken}` } : {}),
    },
    body: JSON.stringify({ adminName, reason }),
  }).catch(() => {});

  return { success: true };
}

/**
 * Fetches authoritative platform support donations from server & Cloud Firestore.
 */
export async function syncPlatformSupportDonationsFromBackend(): Promise<SupportDonationRecord[]> {
  return dedupeInFlight('platform_support_donations', async () => {
    try {
      const masterToken = getMasterAuthToken();
      const headers: Record<string, string> = { 'Cache-Control': 'no-cache' };
      if (masterToken) headers['Authorization'] = `Bearer ${masterToken}`;
      const res = await fetch(`/api/platform-support/donations?_t=${Date.now()}`, {
        cache: 'no-store',
        headers,
      });
      if (res.ok) {
        const data = await res.json();
        if (data && Array.isArray(data.donations)) {
          const local = getAllPlatformSupportDonations();
          const localById = new Map(local.filter((d) => d?.id).map((d) => [d.id, d]));
          const map = new Map<string, SupportDonationRecord>();

          for (const d of data.donations) {
            if (d && d.id) {
              const localMatch = localById.get(d.id);
              map.set(d.id, {
                ...d,
                proofDocumentUrl: d.proofDocumentUrl || localMatch?.proofDocumentUrl,
              });
            }
          }

          // Preserve only brand-new (<15s) in-flight local donations
          const nowMs = Date.now();
          for (const d of local) {
            if (!d || !d.id || map.has(d.id)) continue;
            const createdMs = new Date(d.submittedAt || d.createdAt || 0).getTime();
            if (createdMs > 0 && nowMs - createdMs < 15_000) {
              map.set(d.id, d);
            }
          }

          const merged = Array.from(map.values()).sort(
            (a, b) => new Date(b.submittedAt || b.createdAt).getTime() - new Date(a.submittedAt || a.createdAt).getTime()
          );

          saveData(PLATFORM_SUPPORT_DONATIONS_STORAGE_KEY, merged);
          if (typeof window !== 'undefined') {
            window.dispatchEvent(new CustomEvent('platform-support-donations-changed', { detail: merged }));
          }
          return merged;
        }
      }
    } catch (err) {
      console.warn('[platformSupportStorage] syncPlatformSupportDonationsFromBackend failed:', err);
    }
    return getAllPlatformSupportDonations();
  });
}

// Initial client-side sync of platform support donations
if (typeof window !== 'undefined') {
  syncPlatformSupportDonationsFromBackend().catch(() => {});
}

