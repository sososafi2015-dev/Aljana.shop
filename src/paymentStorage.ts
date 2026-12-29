import { PlatformPaymentSettings, TenantPaymentRecord, PaymentMethod, PaymentStatus, PaymentType, AssociationTenant, PlatformAdCampaign, SupportedCurrency } from './types';
export type { PlatformPaymentSettings, TenantPaymentRecord, PaymentMethod, PaymentStatus, PaymentType };
import { loadData, saveData } from './storage';
import { getAllTenants, saveAllTenants, getTenantById, getActiveTenantId } from './tenantStorage';
import { saveAdCampaign, createOrUpdateAdCampaignRequest } from './adCampaignStorage';
import {
  getPlatformSupportSettings,
  normalizePlatformSupportSettings,
  savePlatformSupportSettingsPermanent,
  PLATFORM_SUPPORT_STORAGE_KEY,
  submitPlatformSupportDonation,
  confirmPlatformSupportDonation,
} from './platformSupportStorage';
import { auth, db, getFirebaseIdTokenHeader, getFreshQuerySnap } from './firebase';
import { doc, getDoc, setDoc, collection, getDocs, deleteDoc } from 'firebase/firestore';
import { getMasterAuthToken, getEffectiveAuthTokenForTenant } from './authSessionClient';
import { dedupeInFlight } from './utils/cacheSyncManager';
import {
  extractSettingsEpochMs,
  fetchFirestorePaymentSettingsDoc,
  fetchFirestoreSupportSettingsDoc,
  writePaymentSettingsToFirestoreAndVerify,
  verifyFirebaseAdminSession,
} from './utils/paymentFirestoreSync';

export const PAYMENT_STORAGE_KEYS = {
  SETTINGS: 'chayef_platform_payment_settings_v1',
  PAYMENTS: 'chayef_platform_payments_v1',
};

export const DEFAULT_ACTIVATION_NOTICE_TEXT =
  'لا يُسمح بالدخول إلى لوحة التحكم أو استخدام واجهة المنصة أو عرضها للعموم قبل تسديد مبلغ الاشتراك المطلوب والحصول على موافقة الإدارة العامة.';

export const defaultPlatformPaymentSettings: PlatformPaymentSettings = {
  activationFeeMad: 180,
  activationFeeUsd: 18,
  activationNoticeText: DEFAULT_ACTIVATION_NOTICE_TEXT,
  adCreationFeeMad: 199,
  adCreationFeeUsd: 20,
  exchangeRate: 10,
  bankAccount: {
    enabled: true,
    accountHolder: 'youssef rebbahi',
    bankName: 'التجاري وفا بنك (Attijariwafa Bank)',
    rib: '007590000708570030085640',
    iban: 'MA64007590000708570030085640',
    additionalInstructions: 'يرجى كتابة اسم الجمعية أو «دعم المنصة» في خانة موضوع التحويل البنكي، ثم إرفاق صورة أو ملف PDF لإشعار التحويل.',
    countriesMode: 'all',
    allowedCountries: [],
  },
  cihBankAccount: {
    enabled: true,
    accountHolder: 'youssef rebbahi',
    bankName: 'سياش بنك (CIH Bank)',
    rib: '230590387709621103240016',
    iban: 'MA6423059038770621103240016',
    additionalInstructions: 'يرجى كتابة اسم الجمعية أو «دعم المنصة» في خانة موضوع التحويل البنكي، ثم إرفاق صورة أو ملف PDF لإشعار التحويل.',
    countriesMode: 'all',
    allowedCountries: [],
  },
  cashPlus: {
    enabled: true,
    beneficiaryName: 'youssef rebbahi',
    phone: '0718861646',
    accountOrRef: 'E76X7N6A',
    instructions: 'يمكنكم التوجه لأقرب وكالة كاش بليس بالمغرب وتقديم رقم الهاتف أو رقم المرجع أعلاه، ثم رفع صورة واضحة لوصل الإيداع من معرض الهاتف أو مدير الملفات وإرفاقه هنا.',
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
    countriesMode: 'all',
    allowedCountries: [],
  },
  paypal: {
    enabled: true,
    email: '',
    instructions: 'إتمام عملية الدفع الآمن عبر حساب PayPal أو البطاقات الدولية المعتمدة من أي دولة حول العالم.',
    clientId: '',
    mode: 'live',
    countriesMode: 'all',
    allowedCountries: [],
  },
  _unifiedBankMigrationV3: true,
  lastUpdated: '1970-01-01T00:00:00.000Z',
  updatedBy: 'الإدارة العامة',
};

function pickStr(val: unknown, fallback: string): string {
  return typeof val === 'string' ? val : fallback;
}

function cleanBrand(val: string): string {
  return val
    .replace(/\byoux\b/gi, 'SYOMAX')
    .replace(/\bsyoumax\b/gi, 'SYOMAX')
    .replace(/\bAljana\b/gi, 'SYOMAX');
}

export function normalizePlatformPaymentSettings(raw: any): PlatformPaymentSettings {
  const src = raw && typeof raw === 'object' ? raw : {};
  const needsLegacyV3Upgrade =
    src._unifiedBankMigrationV3 !== true &&
    (!src.cihBankAccount ||
      /007\s*780|2305\s*9038|CP-8849201|835780030017096516760223|\+212\s*661-234567|SMART ASSOC SARL|SYOMAX منصة العمل الجمعوي/i.test(
        JSON.stringify({ bank: src.bankAccount, cash: src.cashPlus })
      ));

  const def = defaultPlatformPaymentSettings;
  const defCih = def.cihBankAccount!;
  const srcBank = src.bankAccount || {};
  const srcCih = src.cihBankAccount || {};
  const srcCash = src.cashPlus || {};
  const srcCard = src.creditCard || {};
  const srcPaypal = src.paypal || {};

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
        accountHolder: cleanBrand(pickStr(srcBank.accountHolder, def.bankAccount.accountHolder)),
        bankName: pickStr(srcBank.bankName, def.bankAccount.bankName),
        rib: pickStr(srcBank.rib, def.bankAccount.rib),
        iban: pickStr(srcBank.iban, def.bankAccount.iban),
        additionalInstructions: pickStr(srcBank.additionalInstructions, def.bankAccount.additionalInstructions),
        countriesMode: srcBank.countriesMode === 'specific' ? ('specific' as const) : ('all' as const),
        allowedCountries: Array.isArray(srcBank.allowedCountries) ? srcBank.allowedCountries : [],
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
        accountHolder: cleanBrand(pickStr(srcCih.accountHolder, defCih.accountHolder)),
        bankName: pickStr(srcCih.bankName, defCih.bankName),
        rib: pickStr(srcCih.rib, defCih.rib),
        iban: pickStr(srcCih.iban, defCih.iban),
        additionalInstructions: pickStr(srcCih.additionalInstructions, defCih.additionalInstructions),
        countriesMode: srcCih.countriesMode === 'specific' ? ('specific' as const) : ('all' as const),
        allowedCountries: Array.isArray(srcCih.allowedCountries) ? srcCih.allowedCountries : [],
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
        beneficiaryName: cleanBrand(pickStr(srcCash.beneficiaryName, def.cashPlus.beneficiaryName)),
        phone: pickStr(srcCash.phone, def.cashPlus.phone),
        accountOrRef: pickStr(srcCash.accountOrRef, def.cashPlus.accountOrRef),
        instructions: pickStr(srcCash.instructions, def.cashPlus.instructions),
        countriesMode: srcCash.countriesMode === 'all' ? ('all' as const) : ('specific' as const),
        allowedCountries:
          Array.isArray(srcCash.allowedCountries) && srcCash.allowedCountries.length > 0
            ? srcCash.allowedCountries
            : def.cashPlus.allowedCountries || ['المغرب'],
        qrCodeEnabled: typeof srcCash.qrCodeEnabled === 'boolean' ? srcCash.qrCodeEnabled : false,
        qrCodeUrl: typeof srcCash.qrCodeUrl === 'string' ? srcCash.qrCodeUrl : '',
        qrCodeFileName: typeof srcCash.qrCodeFileName === 'string' ? srcCash.qrCodeFileName : '',
        qrCodeInstructions: pickStr(srcCash.qrCodeInstructions, def.cashPlus.qrCodeInstructions || ''),
      };

  return {
    ...def,
    ...src,
    _unifiedBankMigrationV3: true,
    activationFeeMad: Number(src.activationFeeMad) > 0 ? Number(src.activationFeeMad) : def.activationFeeMad,
    activationFeeUsd: Number(src.activationFeeUsd) > 0 ? Number(src.activationFeeUsd) : def.activationFeeUsd,
    adCreationFeeMad: Number(src.adCreationFeeMad) > 0 ? Number(src.adCreationFeeMad) : def.adCreationFeeMad,
    adCreationFeeUsd: Number(src.adCreationFeeUsd) > 0 ? Number(src.adCreationFeeUsd) : def.adCreationFeeUsd,
    exchangeRate: Number(src.exchangeRate) >= 0.1 ? Number(src.exchangeRate) : def.exchangeRate,
    activationNoticeText:
      typeof src.activationNoticeText === 'string' && src.activationNoticeText.trim().length > 0
        ? src.activationNoticeText
        : DEFAULT_ACTIVATION_NOTICE_TEXT,
    bankAccount: normalizedBank,
    cihBankAccount: normalizedCihBank,
    cashPlus: normalizedCash,
    creditCard: {
      ...def.creditCard,
      ...srcCard,
      enabled: typeof srcCard.enabled === 'boolean' ? srcCard.enabled : def.creditCard.enabled,
      gatewayName: pickStr(srcCard.gatewayName, def.creditCard.gatewayName),
      paymentUrl: typeof srcCard.paymentUrl === 'string' ? srcCard.paymentUrl : '',
      instructions: pickStr(srcCard.instructions, def.creditCard.instructions),
      countriesMode: srcCard.countriesMode === 'specific' ? 'specific' : 'all',
      allowedCountries: Array.isArray(srcCard.allowedCountries) ? srcCard.allowedCountries : [],
    },
    paypal: {
      ...def.paypal,
      ...srcPaypal,
      enabled: typeof srcPaypal.enabled === 'boolean' ? srcPaypal.enabled : def.paypal.enabled,
      email: pickStr(srcPaypal.email, def.paypal.email),
      paymentUrl: typeof srcPaypal.paymentUrl === 'string' ? srcPaypal.paymentUrl : '',
      instructions: pickStr(srcPaypal.instructions, def.paypal.instructions),
      clientId: typeof srcPaypal.clientId === 'string' ? srcPaypal.clientId : '',
      mode: srcPaypal.mode === 'sandbox' ? 'sandbox' : 'live',
      isConnected: typeof srcPaypal.isConnected === 'boolean' ? srcPaypal.isConnected : undefined,
      countriesMode: srcPaypal.countriesMode === 'specific' ? 'specific' : 'all',
      allowedCountries: Array.isArray(srcPaypal.allowedCountries) ? srcPaypal.allowedCountries : [],
    },
    lastUpdated: typeof src.lastUpdated === 'string' ? src.lastUpdated : def.lastUpdated,
    updatedBy: typeof src.updatedBy === 'string' ? src.updatedBy : def.updatedBy,
  };
}

export function getPlatformPaymentSettings(): PlatformPaymentSettings {
  const loaded = loadData<PlatformPaymentSettings & { _feeMigratedV2?: boolean }>(
    PAYMENT_STORAGE_KEYS.SETTINGS,
    defaultPlatformPaymentSettings
  );
  // Migrate legacy uncustomized default fees (199 MAD / 20 or 19 USD) to the new official defaults (180 MAD / 18 USD)
  if (
    !loaded._feeMigratedV2 &&
    (loaded.activationFeeMad === 199 || !loaded.activationFeeMad) &&
    (loaded.activationFeeUsd === 20 || loaded.activationFeeUsd === 19 || !loaded.activationFeeUsd)
  ) {
    loaded.activationFeeMad = 180;
    loaded.activationFeeUsd = 18;
    loaded.exchangeRate = 10;
    loaded._feeMigratedV2 = true;
    try {
      saveData(PAYMENT_STORAGE_KEYS.SETTINGS, loaded);
    } catch {}
  }

  const supportSettings = getPlatformSupportSettings();
  const loadedTs = extractSettingsEpochMs(loaded);
  const supportTs = extractSettingsEpochMs(supportSettings);

  // If supportSettings is newer, adopt all central payment methods; otherwise still enrich central fields
  if (supportTs > loadedTs) {
    return normalizePlatformPaymentSettings({
      ...loaded,
      bankAccount: {
        ...loaded.bankAccount,
        ...supportSettings.bankAccount,
      },
      cihBankAccount: {
        ...(loaded.cihBankAccount || defaultPlatformPaymentSettings.cihBankAccount),
        ...(supportSettings.cihBankAccount || {}),
      },
      cashPlus: {
        ...loaded.cashPlus,
        ...supportSettings.cashPlus,
      },
      creditCard: {
        ...loaded.creditCard,
        ...supportSettings.creditCard,
      },
      paypal: {
        ...loaded.paypal,
        ...supportSettings.paypal,
      },
      _unifiedBankMigrationV3: Boolean(
        (loaded as any)._unifiedBankMigrationV3 && (supportSettings as any)._unifiedBankMigrationV3
      ),
      lastUpdated: supportSettings.lastUpdated || loaded.lastUpdated,
    });
  }

  return normalizePlatformPaymentSettings({
    ...loaded,
    cihBankAccount: loaded.cihBankAccount || supportSettings.cihBankAccount || defaultPlatformPaymentSettings.cihBankAccount,
    creditCard: {
      ...supportSettings.creditCard,
      ...(loaded.creditCard || {}),
      paymentUrl: (loaded.creditCard as any)?.paymentUrl || supportSettings.creditCard?.paymentUrl || '',
      countriesMode: (loaded.creditCard as any)?.countriesMode || supportSettings.creditCard?.countriesMode || 'all',
      allowedCountries: Array.isArray((loaded.creditCard as any)?.allowedCountries) && (loaded.creditCard as any).allowedCountries.length > 0
        ? (loaded.creditCard as any).allowedCountries
        : (supportSettings.creditCard?.allowedCountries || []),
    },
    paypal: {
      ...supportSettings.paypal,
      ...(loaded.paypal || {}),
      email: loaded.paypal?.email || supportSettings.paypal?.email,
      paymentUrl: (loaded.paypal as any)?.paymentUrl || supportSettings.paypal?.paymentUrl || '',
      clientId: (loaded.paypal as any)?.clientId || supportSettings.paypal?.clientId || '',
      mode: (loaded.paypal as any)?.mode || supportSettings.paypal?.mode || 'live',
      isConnected: (loaded.paypal as any)?.isConnected ?? supportSettings.paypal?.isConnected,
      countriesMode: (loaded.paypal as any)?.countriesMode || supportSettings.paypal?.countriesMode || 'all',
      allowedCountries: Array.isArray((loaded.paypal as any)?.allowedCountries) && (loaded.paypal as any).allowedCountries.length > 0
        ? (loaded.paypal as any).allowedCountries
        : (supportSettings.paypal?.allowedCountries || []),
    },
  });
}

/**
 * Applies a Cloud Firestore snapshot (`platform_payment_settings/main`) in real time across devices & tabs.
 */
export function applyRealtimePlatformPaymentSettings(remoteData: Record<string, any>): void {
  if (!remoteData || typeof remoteData !== 'object') return;
  const local = getPlatformPaymentSettings();
  const localTs = extractSettingsEpochMs(local);
  const remoteTs = extractSettingsEpochMs(remoteData);
  const localVer = Number((local as any).version || 0);
  const remoteVer = Number(remoteData.version || 0);

  if (localTs > 0 && remoteTs > 0 && remoteTs < localTs && remoteVer <= localVer) {
    return;
  }

  const normalized = normalizePlatformPaymentSettings({
    ...remoteData,
    lastUpdated:
      remoteTs > 0 ? new Date(remoteTs).toISOString() : remoteData.lastUpdated || new Date().toISOString(),
  });

  saveData(PAYMENT_STORAGE_KEYS.SETTINGS, { ...normalized, _feeMigratedV2: true, _unifiedBankMigrationV3: true });

  // Also keep support settings cache aligned if incoming timestamp is newer
  const currentSupport = getPlatformSupportSettings();
  if (remoteTs >= extractSettingsEpochMs(currentSupport)) {
    const syncedSupport = normalizePlatformSupportSettings({
      ...currentSupport,
      bankAccount: {
        ...currentSupport.bankAccount,
        ...normalized.bankAccount,
        countriesMode: normalized.bankAccount?.countriesMode || currentSupport.bankAccount?.countriesMode || 'all',
        allowedCountries:
          normalized.bankAccount?.allowedCountries ?? currentSupport.bankAccount?.allowedCountries ?? [],
      },
      cihBankAccount: {
        ...(currentSupport.cihBankAccount || defaultPlatformPaymentSettings.cihBankAccount),
        ...(normalized.cihBankAccount || {}),
        countriesMode:
          normalized.cihBankAccount?.countriesMode || currentSupport.cihBankAccount?.countriesMode || 'all',
        allowedCountries:
          normalized.cihBankAccount?.allowedCountries ?? currentSupport.cihBankAccount?.allowedCountries ?? [],
      },
      cashPlus: {
        ...currentSupport.cashPlus,
        ...normalized.cashPlus,
        countriesMode: normalized.cashPlus?.countriesMode || currentSupport.cashPlus?.countriesMode || 'specific',
        allowedCountries:
          normalized.cashPlus?.allowedCountries ?? currentSupport.cashPlus?.allowedCountries ?? ['المغرب'],
        qrCodeEnabled: remoteData.cashPlus?.qrCodeEnabled ?? currentSupport.cashPlus?.qrCodeEnabled,
        qrCodeUrl: remoteData.cashPlus?.qrCodeUrl ?? currentSupport.cashPlus?.qrCodeUrl,
        qrCodeFileName: remoteData.cashPlus?.qrCodeFileName ?? currentSupport.cashPlus?.qrCodeFileName,
        qrCodeInstructions:
          remoteData.cashPlus?.qrCodeInstructions ?? currentSupport.cashPlus?.qrCodeInstructions,
      },
      creditCard: {
        ...currentSupport.creditCard,
        ...normalized.creditCard,
      },
      paypal: {
        ...currentSupport.paypal,
        ...normalized.paypal,
      },
      _unifiedBankMigrationV3: true,
      lastUpdated: normalized.lastUpdated,
    });
    saveData(PLATFORM_SUPPORT_STORAGE_KEY, syncedSupport);
    if (typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent('platform-support-settings-updated', { detail: syncedSupport }));
    }
  }

  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent('platform-payment-settings-updated', { detail: normalized }));
    window.dispatchEvent(new CustomEvent('ad-creation-fee-updated', { detail: normalized }));
  }
}

/**
 * Permanently persists payment settings (including Bank Account & Cash Plus) to Cloud Firestore,
 * verifies persistence via `getDocFromServer`, keeps `platform_support_settings/main` synchronized,
 * and updates local cache + backend disk ONLY after Firestore confirmation.
 */
export async function savePlatformPaymentSettingsPermanent(
  settings: PlatformPaymentSettings,
  updatedBy = 'الإدارة العامة للمنصة',
  options?: { skipSupportSync?: boolean }
): Promise<{
  ok: boolean;
  savedToFirestore: boolean;
  requiresFirebaseAuth?: boolean;
  settings: PlatformPaymentSettings;
  error?: string;
}> {
  const candidate = normalizePlatformPaymentSettings({
    ...settings,
    activationFeeMad: Number(settings.activationFeeMad) > 0 ? Number(settings.activationFeeMad) : 180,
    activationFeeUsd: Number(settings.activationFeeUsd) > 0 ? Number(settings.activationFeeUsd) : 18,
    activationNoticeText: (settings.activationNoticeText || '').trim() || DEFAULT_ACTIVATION_NOTICE_TEXT,
    lastUpdated: new Date().toISOString(),
    updatedBy,
  });

  // 1. Write to Cloud Firestore & verify directly from server (`getDocFromServer`)
  const fsRes = await writePaymentSettingsToFirestoreAndVerify(candidate, updatedBy);
  if (!fsRes.ok || !fsRes.data) {
    return {
      ok: false,
      savedToFirestore: false,
      requiresFirebaseAuth: fsRes.requiresFirebaseAuth,
      settings: getPlatformPaymentSettings(),
      error: fsRes.error || 'تعذر تأكيد حفظ إعدادات الدفع في قاعدة بيانات Firebase Firestore.',
    };
  }

  const confirmed = normalizePlatformPaymentSettings({
    ...candidate,
    ...fsRes.data,
  });

  // 2. Synchronize Bank Account, Cash Plus, Credit Card, and PayPal into `platform_support_settings/main`
  if (!options?.skipSupportSync) {
    const existingSupportDoc = await fetchFirestoreSupportSettingsDoc(true);
    const currentSupport = existingSupportDoc
      ? normalizePlatformSupportSettings(existingSupportDoc)
      : getPlatformSupportSettings();

    const updatedSupport = normalizePlatformSupportSettings({
      ...currentSupport,
      bankAccount: {
        ...currentSupport.bankAccount,
        ...confirmed.bankAccount,
        countriesMode: confirmed.bankAccount?.countriesMode || currentSupport.bankAccount?.countriesMode || 'all',
        allowedCountries: confirmed.bankAccount?.allowedCountries ?? currentSupport.bankAccount?.allowedCountries ?? [],
      },
      cihBankAccount: {
        ...(currentSupport.cihBankAccount || defaultPlatformPaymentSettings.cihBankAccount),
        ...(confirmed.cihBankAccount || {}),
        countriesMode: confirmed.cihBankAccount?.countriesMode || currentSupport.cihBankAccount?.countriesMode || 'all',
        allowedCountries:
          confirmed.cihBankAccount?.allowedCountries ?? currentSupport.cihBankAccount?.allowedCountries ?? [],
      },
      cashPlus: {
        ...currentSupport.cashPlus,
        ...confirmed.cashPlus,
        countriesMode: confirmed.cashPlus?.countriesMode || currentSupport.cashPlus?.countriesMode || 'specific',
        allowedCountries: confirmed.cashPlus?.allowedCountries ?? currentSupport.cashPlus?.allowedCountries ?? ['المغرب'],
        qrCodeEnabled: confirmed.cashPlus?.qrCodeEnabled ?? currentSupport.cashPlus?.qrCodeEnabled,
        qrCodeUrl: confirmed.cashPlus?.qrCodeUrl ?? currentSupport.cashPlus?.qrCodeUrl,
        qrCodeFileName: confirmed.cashPlus?.qrCodeFileName ?? currentSupport.cashPlus?.qrCodeFileName,
        qrCodeInstructions: confirmed.cashPlus?.qrCodeInstructions ?? currentSupport.cashPlus?.qrCodeInstructions,
      },
      creditCard: {
        ...currentSupport.creditCard,
        ...confirmed.creditCard,
        countriesMode: confirmed.creditCard?.countriesMode || currentSupport.creditCard?.countriesMode || 'all',
        allowedCountries: confirmed.creditCard?.allowedCountries ?? currentSupport.creditCard?.allowedCountries ?? [],
      },
      paypal: {
        ...currentSupport.paypal,
        ...confirmed.paypal,
        clientId: currentSupport.paypal?.clientId,
        mode: currentSupport.paypal?.mode,
        isConnected: currentSupport.paypal?.isConnected,
        paymentUrl: currentSupport.paypal?.paymentUrl,
        countriesMode: confirmed.paypal?.countriesMode || currentSupport.paypal?.countriesMode || 'all',
        allowedCountries: confirmed.paypal?.allowedCountries ?? currentSupport.paypal?.allowedCountries ?? [],
      },
      _unifiedBankMigrationV3: true,
    });

    const supportSyncRes = await savePlatformSupportSettingsPermanent(
      updatedSupport,
      updatedBy,
      { skipPaymentSync: true }
    );

    if (!supportSyncRes.ok) {
      return {
        ok: false,
        savedToFirestore: false,
        requiresFirebaseAuth: supportSyncRes.requiresFirebaseAuth,
        settings: confirmed,
        error:
          supportSyncRes.error ||
          'تم حفظ إعدادات التفعيل، لكن تعذر توحيد ومزامنة معلومات البنك وCash Plus مع مستند الدعم في Firebase.',
      };
    }
  }

  // 3. Mirror verified settings to backend Express disk storage (if master admin JWT exists)
  const masterToken = getMasterAuthToken();
  if (masterToken) {
    try {
      const fbHeaders = await getFirebaseIdTokenHeader().catch(() => ({}));
      await fetch('/api/platform-payments/settings', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${masterToken}`,
          ...fbHeaders,
        },
        body: JSON.stringify({ ...confirmed, _feeMigratedV2: true }),
      });
    } catch (err) {
      console.warn('[paymentStorage] Backend mirror sync notice:', err);
    }
  }

  // 4. Persist to local cache and emit UI events ONLY after confirmed Firestore persistence
  saveData(PAYMENT_STORAGE_KEYS.SETTINGS, { ...confirmed, _feeMigratedV2: true });
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent('platform-payment-settings-updated', { detail: confirmed }));
    window.dispatchEvent(new CustomEvent('ad-creation-fee-updated', { detail: confirmed }));
  }

  return {
    ok: true,
    savedToFirestore: true,
    settings: confirmed,
  };
}

/**
 * Internal cache-only updater retained for backward compatibility where permanent async writes run separately.
 */
export function savePlatformPaymentSettings(settings: PlatformPaymentSettings): void {
  const updated = normalizePlatformPaymentSettings({
    ...settings,
    activationFeeMad: Number(settings.activationFeeMad) > 0 ? Number(settings.activationFeeMad) : 180,
    activationFeeUsd: Number(settings.activationFeeUsd) > 0 ? Number(settings.activationFeeUsd) : 18,
    activationNoticeText: (settings.activationNoticeText || '').trim() || DEFAULT_ACTIVATION_NOTICE_TEXT,
    lastUpdated: settings.lastUpdated || new Date().toISOString(),
  });
  saveData(PAYMENT_STORAGE_KEYS.SETTINGS, { ...updated, _feeMigratedV2: true });

  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent('platform-payment-settings-updated', { detail: updated }));
    window.dispatchEvent(new CustomEvent('ad-creation-fee-updated', { detail: updated }));
  }
}

/**
 * Fetches platform payment settings directly from Cloud Firestore (`getDocFromServer`) and backend,
 * ensuring Cloud Firestore is the primary unified source of truth and stale defaults never overwrite saved edits.
 */
export async function syncPlatformPaymentSettingsFromBackend(
  forceServer = true
): Promise<PlatformPaymentSettings> {
  return dedupeInFlight(`platform_payment_settings:${forceServer ? 'server' : 'default'}`, async () => {
  let backendSettings: any = null;
  let firestorePayment: any = null;
  let firestoreSupport: any = null;

  await Promise.all([
    fetch(`/api/platform-payments/settings?_t=${Date.now()}`, {
      cache: 'no-store',
      headers: { 'Cache-Control': 'no-cache' },
    })
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => {
        if (data && data.success && data.settings) {
          backendSettings = data.settings;
        }
      })
      .catch(() => {}),
    fetchFirestorePaymentSettingsDoc(forceServer)
      .then((docData) => {
        firestorePayment = docData;
      })
      .catch(() => {}),
    fetchFirestoreSupportSettingsDoc(forceServer)
      .then((docData) => {
        firestoreSupport = docData;
      })
      .catch(() => {}),
  ]);

  const currentLocal = getPlatformPaymentSettings();
  const localTs = extractSettingsEpochMs(currentLocal);
  const backendTs = extractSettingsEpochMs(backendSettings);
  const fsPayTs = extractSettingsEpochMs(firestorePayment);
  const fsSupTs = extractSettingsEpochMs(firestoreSupport);

  // Cloud Firestore wins whenever its timestamp >= backend & local
  let primaryRaw: any = currentLocal;
  let chosenTs = localTs;

  if (backendSettings && backendTs > chosenTs && fsPayTs === 0) {
    primaryRaw = backendSettings;
    chosenTs = backendTs;
  }
  if (firestorePayment && fsPayTs >= backendTs && fsPayTs >= chosenTs) {
    primaryRaw = firestorePayment;
    chosenTs = fsPayTs;
  } else if (firestorePayment && fsPayTs > 0 && chosenTs === 0) {
    primaryRaw = firestorePayment;
    chosenTs = fsPayTs;
  }

  let merged = normalizePlatformPaymentSettings(primaryRaw);

  // Always align central PayPal & Credit Card gateway metadata (clientId, mode, isConnected, countries) with central source
  const centralGateway = firestoreSupport || backendSettings;
  if (centralGateway) {
    merged = normalizePlatformPaymentSettings({
      ...merged,
      creditCard: {
        ...(centralGateway.creditCard || {}),
        ...(fsSupTs > chosenTs ? (firestoreSupport?.creditCard || {}) : (merged.creditCard || {})),
        paymentUrl: (fsSupTs > chosenTs ? firestoreSupport?.creditCard?.paymentUrl : merged.creditCard?.paymentUrl) || centralGateway.creditCard?.paymentUrl || '',
        countriesMode: (merged.creditCard as any)?.countriesMode || centralGateway.creditCard?.countriesMode || 'all',
        allowedCountries: (merged.creditCard as any)?.allowedCountries?.length
          ? (merged.creditCard as any).allowedCountries
          : (centralGateway.creditCard?.allowedCountries || []),
      },
      paypal: {
        ...(centralGateway.paypal || {}),
        ...(fsSupTs > chosenTs ? (firestoreSupport?.paypal || {}) : (merged.paypal || {})),
        clientId: backendSettings?.paypal?.clientId || (merged.paypal as any)?.clientId || firestoreSupport?.paypal?.clientId || '',
        mode: backendSettings?.paypal?.mode || (merged.paypal as any)?.mode || firestoreSupport?.paypal?.mode || 'live',
        isConnected: backendSettings?.paypal?.isConnected ?? (merged.paypal as any)?.isConnected ?? firestoreSupport?.paypal?.isConnected,
        countriesMode: (merged.paypal as any)?.countriesMode || centralGateway.paypal?.countriesMode || 'all',
        allowedCountries: (merged.paypal as any)?.allowedCountries?.length
          ? (merged.paypal as any).allowedCountries
          : (centralGateway.paypal?.allowedCountries || []),
      },
    });
  }

  // If platform_support_settings/main in Firestore was updated even more recently, apply its payment methods
  if (firestoreSupport && fsSupTs > chosenTs) {
    merged = normalizePlatformPaymentSettings({
      ...merged,
      bankAccount: {
        ...merged.bankAccount,
        ...(firestoreSupport.bankAccount || {}),
      },
      cihBankAccount: {
        ...(merged.cihBankAccount || defaultPlatformPaymentSettings.cihBankAccount),
        ...(firestoreSupport.cihBankAccount || {}),
      },
      cashPlus: {
        ...merged.cashPlus,
        ...(firestoreSupport.cashPlus || {}),
      },
      creditCard: {
        ...merged.creditCard,
        ...(firestoreSupport.creditCard || {}),
      },
      paypal: {
        ...merged.paypal,
        ...(firestoreSupport.paypal || {}),
      },
      _unifiedBankMigrationV3: Boolean(
        (merged as any)._unifiedBankMigrationV3 || (firestoreSupport as any)._unifiedBankMigrationV3
      ),
      lastUpdated: firestoreSupport.lastUpdated || new Date(fsSupTs).toISOString(),
    });
  }

  // Always overlay live authoritative server PayPal gateway metadata (clientId, mode, isConnected, businessEmail)
  // because PayPal API credentials live exclusively on the server vault/env and are never stored in Firestore.
  if (backendSettings?.paypal) {
    const srvPp = backendSettings.paypal;
    merged = normalizePlatformPaymentSettings({
      ...merged,
      paypal: {
        ...merged.paypal,
        clientId: srvPp.clientId || (merged.paypal as any)?.clientId,
        mode: srvPp.mode === 'sandbox' ? 'sandbox' : 'live',
        isConnected: Boolean(srvPp.isConnected),
        email: (srvPp.isConnected && srvPp.email) ? srvPp.email : (merged.paypal.email || srvPp.email),
      },
    });
  }

  saveData(PAYMENT_STORAGE_KEYS.SETTINGS, { ...merged, _feeMigratedV2: true, _unifiedBankMigrationV3: true });
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent('platform-payment-settings-updated', { detail: merged }));
  }
  return merged;
  });
}

/**
 * Updates specifically the activation notice text displayed at the top of the payment/activation screen
 * while strictly preserving the latest Bank Account & Cash Plus details from Firestore.
 */
export async function updatePlatformActivationNoticeText(
  noticeText: string,
  updatedBy: string = 'المدير العام للمنصة'
): Promise<PlatformPaymentSettings> {
  const latest = await syncPlatformPaymentSettingsFromBackend(true).catch(() => getPlatformPaymentSettings());
  const cleanedText = (noticeText || '').trim() || DEFAULT_ACTIVATION_NOTICE_TEXT;

  const updated: PlatformPaymentSettings = {
    ...latest,
    activationNoticeText: cleanedText,
    lastUpdated: new Date().toISOString(),
    updatedBy,
  };

  const fsCheck = await verifyFirebaseAdminSession();
  if (fsCheck.authorized) {
    const res = await savePlatformPaymentSettingsPermanent(updated, updatedBy, { skipSupportSync: true });
    if (res.ok) return res.settings;
    throw new Error(res.error || 'تعذر حفظ نص التنبيه في قاعدة بيانات Firebase.');
  }

  savePlatformPaymentSettings(updated);
  const masterToken = getMasterAuthToken();
  if (masterToken) {
    const fbHeaders = await getFirebaseIdTokenHeader().catch(() => ({}));
    await fetch('/api/platform-payments/settings', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${masterToken}`,
        ...fbHeaders,
      },
      body: JSON.stringify(updated),
    });
  }

  return updated;
}

/**
 * Updates specifically the platform activation fee (MAD and optional USD) by the Super Admin
 * while preserving the latest Bank Account & Cash Plus details from Firestore.
 */
export async function updatePlatformActivationFee(
  amountMad: number,
  amountUsd?: number,
  updatedBy: string = 'المدير العام للمنصة'
): Promise<PlatformPaymentSettings> {
  const latest = await syncPlatformPaymentSettingsFromBackend(true).catch(() => getPlatformPaymentSettings());
  const validMad = Math.max(1, Math.round(amountMad));
  const rate = latest.exchangeRate || 10;
  const validUsd = amountUsd !== undefined && amountUsd > 0 ? Math.round(amountUsd) : Math.max(1, Math.round(validMad / rate));

  const updated: PlatformPaymentSettings = {
    ...latest,
    activationFeeMad: validMad,
    activationFeeUsd: validUsd,
    lastUpdated: new Date().toISOString(),
    updatedBy,
  };

  const fsCheck = await verifyFirebaseAdminSession();
  if (fsCheck.authorized) {
    const res = await savePlatformPaymentSettingsPermanent(updated, updatedBy, { skipSupportSync: true });
    if (res.ok) return res.settings;
    throw new Error(res.error || 'تعذر حفظ مبلغ التفعيل في قاعدة بيانات Firebase.');
  }

  savePlatformPaymentSettings(updated);
  const masterToken = getMasterAuthToken();
  if (masterToken) {
    const fbHeaders = await getFirebaseIdTokenHeader().catch(() => ({}));
    await fetch('/api/platform-payments/settings', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${masterToken}`,
        ...fbHeaders,
      },
      body: JSON.stringify(updated),
    });
  }

  return updated;
}

/**
 * Updates specifically the ad creation and promotion fee (MAD and optional USD) by the General Administration
 * while preserving the latest Bank Account & Cash Plus details from Firestore.
 */
export async function updateAdCreationFee(
  amountMad: number,
  amountUsd?: number,
  updatedBy: string = 'المدير العام للمنصة'
): Promise<PlatformPaymentSettings> {
  const latest = await syncPlatformPaymentSettingsFromBackend(true).catch(() => getPlatformPaymentSettings());
  const validMad = Math.max(1, Math.round(amountMad));
  const rate = latest.exchangeRate || 9.95;
  const validUsd = amountUsd !== undefined && amountUsd > 0 ? Math.round(amountUsd) : Math.max(1, Math.round(validMad / rate));

  const updated: PlatformPaymentSettings = {
    ...latest,
    adCreationFeeMad: validMad,
    adCreationFeeUsd: validUsd,
    lastUpdated: new Date().toISOString(),
    updatedBy,
  };

  const fsCheck = await verifyFirebaseAdminSession();
  if (fsCheck.authorized) {
    const res = await savePlatformPaymentSettingsPermanent(updated, updatedBy, { skipSupportSync: true });
    if (!res.ok) {
      throw new Error(res.error || 'تعذر حفظ رسوم الإعلان في قاعدة بيانات Firebase.');
    }
  } else {
    savePlatformPaymentSettings(updated);
  }

  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent('ad-creation-fee-updated', { detail: updated }));
  }

  const masterToken = getMasterAuthToken();
  if (masterToken) {
    const fbHeaders = await getFirebaseIdTokenHeader().catch(() => ({}));
    try {
      await fetch('/api/platform-payments/settings', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${masterToken}`,
          ...fbHeaders,
        },
        body: JSON.stringify(updated),
      });
    } catch (err) {
      console.warn('[paymentStorage] updateAdCreationFee backend sync warning:', err);
    }

    try {
      await fetch('/api/ad-campaigns/settings', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${masterToken}`,
          ...fbHeaders,
        },
        body: JSON.stringify(updated),
      });
    } catch {}
  }

  return updated;
}

function isValidClientTenantPayment(p: any): p is TenantPaymentRecord {
  if (!p || typeof p !== 'object') return false;
  if (!p.id || typeof p.id !== 'string') return false;
  if (!p.tenantId || typeof p.tenantId !== 'string' || !p.tenantId.trim()) return false;
  if ((p.type as string) === 'platform_support' || (p.type as string) === 'support' || p.tenantId === 'platform' || p.tenantId === 'platform_support') {
    return false;
  }
  return true;
}

export function getAllTenantPayments(): TenantPaymentRecord[] {
  const all = loadData<TenantPaymentRecord[]>(PAYMENT_STORAGE_KEYS.PAYMENTS, []);
  // Strictly isolate valid association payments only
  return (all || []).filter(isValidClientTenantPayment);
}

/**
 * Zero-loop real-time updater invoked by Cloud Firestore `onSnapshot` listener on `tenant_payments`
 */
export function applyRealtimeTenantPayments(incomingPayments: TenantPaymentRecord[]): void {
  if (!Array.isArray(incomingPayments)) return;
  const validIncoming = incomingPayments.filter(isValidClientTenantPayment);
  const current = getAllTenantPayments();
  const map = new Map<string, TenantPaymentRecord>();

  for (const p of validIncoming) {
    map.set(p.id, p);
  }
  // Preserve any very recently created local payment (last 15s) that might still be in-flight
  const nowMs = Date.now();
  for (const localP of current) {
    if (!map.has(localP.id)) {
      const createdMs = new Date(localP.submittedAt || localP.createdAt || 0).getTime();
      if (nowMs - createdMs < 15000) {
        map.set(localP.id, localP);
      }
    } else {
      const remoteP = map.get(localP.id)!;
      if (!remoteP.proofDocumentUrl && localP.proofDocumentUrl) {
        map.set(localP.id, { ...remoteP, proofDocumentUrl: localP.proofDocumentUrl });
      }
    }
  }

  const merged = Array.from(map.values()).sort(
    (a, b) => new Date(b.submittedAt || b.createdAt || 0).getTime() - new Date(a.submittedAt || a.createdAt || 0).getTime()
  );

  saveData(PAYMENT_STORAGE_KEYS.PAYMENTS, merged);
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent('chayef-payments-changed', { detail: merged }));
  }
}

export function saveAllTenantPayments(payments: TenantPaymentRecord[]): void {
  // Ensure payments don't hoard unlimited megabytes of data URLs in local storage
  const optimized = payments
    .filter(isValidClientTenantPayment)
    .map((p, index) => {
      // Keep full proofDocumentUrl for recent 5 payments, but prune large dataUrls (> 50KB) for older history
      if (index > 4 && p.proofDocumentUrl && p.proofDocumentUrl.startsWith('data:') && p.proofDocumentUrl.length > 50000) {
        return {
          ...p,
          proofDocumentUrl: '',
        };
      }
      return p;
    });

  saveData(PAYMENT_STORAGE_KEYS.PAYMENTS, optimized);

  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent('chayef-payments-changed', { detail: optimized }));
  }

  // Sync with backend API asynchronously (Master Admin only)
  const masterToken = getMasterAuthToken();
  if (masterToken) {
    getFirebaseIdTokenHeader()
      .catch(() => ({}))
      .then((fbHeaders) =>
        fetch('/api/platform-payments/sync', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'Authorization': `Bearer ${masterToken}`,
            ...fbHeaders,
          },
          body: JSON.stringify({ payments: optimized }),
        })
      )
      .catch(() => {});
  }
}

/**
 * Fetches all platform payments directly from backend database & Cloud Firestore (`tenant_payments`)
 * treating remote Firebase/server records as authoritative.
 */
export async function syncPaymentsFromBackend(force = false): Promise<TenantPaymentRecord[]> {
  return dedupeInFlight(`tenant_payments:${force ? 'force' : 'normal'}`, async () => {
    const remoteMap = new Map<string, TenantPaymentRecord>();
    const statusPriority: Record<string, number> = { confirmed: 4, rejected: 3, verified: 2, pending: 1 };

    const upsertRemote = (p: any) => {
      if (!isValidClientTenantPayment(p)) return;
      const existing = remoteMap.get(p.id);
      if (!existing) {
        remoteMap.set(p.id, p);
        return;
      }
      const incTs = new Date((p as any)._updatedAt || p.reviewedAt || p.paymentVerifiedAt || p.submittedAt || p.createdAt || 0).getTime();
      const prevTs = new Date((existing as any)._updatedAt || existing.reviewedAt || existing.paymentVerifiedAt || existing.submittedAt || existing.createdAt || 0).getTime();
      const incPri = statusPriority[p.status] || 0;
      const prevPri = statusPriority[existing.status] || 0;
      if (incTs >= prevTs || incPri > prevPri) {
        remoteMap.set(p.id, {
          ...existing,
          ...p,
          status: p.status || existing.status,
          proofDocumentUrl: p.proofDocumentUrl || existing.proofDocumentUrl,
        });
      }
    };

    let serverResponded = false;
    let firestoreResponded = false;

    // 1. Fetch from server backend when authenticated (Master Admin or active tenant)
    try {
      const activeTenant = getActiveTenantId();
      const authToken = getMasterAuthToken() || getEffectiveAuthTokenForTenant(activeTenant);
      if (authToken) {
        const queryStr = force ? `?force=true&_t=${Date.now()}` : `?_t=${Date.now()}`;
        const fetchHeaders: Record<string, string> = {
          'Authorization': `Bearer ${authToken}`,
          'Cache-Control': 'no-cache',
        };
        if (activeTenant && activeTenant !== 'portal') {
          fetchHeaders['x-tenant-id'] = activeTenant;
        }
        const res = await fetch(`/api/platform-payments${queryStr}`, {
          cache: 'no-store',
          headers: fetchHeaders,
        });
        if (res.ok) {
          const data = await res.json();
          if (data && Array.isArray(data.payments)) {
            serverResponded = true;
            for (const p of data.payments) {
              upsertRemote(p);
            }
          }
        }
      }
    } catch (e) {
      console.warn('[paymentStorage] syncPaymentsFromBackend API failed:', e);
    }

    // 2. Read directly from Cloud Firestore `tenant_payments` server-first when authenticated
    if (auth.currentUser?.emailVerified) {
      try {
        const snap = await getFreshQuerySnap(collection(db, 'tenant_payments'));
        firestoreResponded = true;
        snap.forEach((docSnap) => {
          const data = docSnap.data() as TenantPaymentRecord;
          upsertRemote({ ...data, id: data.id || docSnap.id });
        });
      } catch (fsErr) {
        console.warn('[paymentStorage] Firestore tenant_payments direct sync warning:', fsErr);
      }
    }

    const currentAll = getAllTenantPayments();
    if (!serverResponded && !firestoreResponded) {
      return currentAll;
    }

    // Preserve only brand-new in-flight local payments (<15s old) or local proof URL fallback
    const nowMs = Date.now();
    for (const localP of currentAll) {
      if (!isValidClientTenantPayment(localP)) continue;
      if (!remoteMap.has(localP.id)) {
        const createdMs = new Date(localP.submittedAt || localP.createdAt || 0).getTime();
        if (createdMs > 0 && nowMs - createdMs < 15_000) {
          remoteMap.set(localP.id, localP);
        }
      } else {
        const remoteP = remoteMap.get(localP.id)!;
        if (!remoteP.proofDocumentUrl && localP.proofDocumentUrl) {
          remoteMap.set(localP.id, { ...remoteP, proofDocumentUrl: localP.proofDocumentUrl });
        }
      }
    }

    const merged = Array.from(remoteMap.values()).sort(
      (a, b) => new Date(b.submittedAt || b.createdAt || 0).getTime() - new Date(a.submittedAt || a.createdAt || 0).getTime()
    );

    if (JSON.stringify(currentAll) !== JSON.stringify(merged)) {
      saveData(PAYMENT_STORAGE_KEYS.PAYMENTS, merged);
      if (typeof window !== 'undefined') {
        window.dispatchEvent(new CustomEvent('chayef-payments-changed', { detail: merged }));
      }
    }
    return merged;
  });
}

export function getPaymentsByTenantId(tenantId: string): TenantPaymentRecord[] {
  if (!tenantId || tenantId === 'platform' || tenantId === 'platform_support') return [];
  const all = getAllTenantPayments();
  return all
    .filter((p) => p.tenantId === tenantId && (p.type as string) !== 'platform_support' && (p.type as string) !== 'support')
    .sort((a, b) => new Date(b.submittedAt || b.createdAt).getTime() - new Date(a.submittedAt || a.createdAt).getTime());
}

export function getLatestPaymentForTenant(tenantId: string): TenantPaymentRecord | null {
  const list = getPaymentsByTenantId(tenantId);
  return list.length > 0 ? list[0] : null;
}

/**
 * Adds 1 year (12 months) to any valid ISO date string
 */
export function addOneYear(isoDateStr: string): string {
  try {
    const d = new Date(isoDateStr);
    if (isNaN(d.getTime())) {
      const fallback = new Date();
      fallback.setFullYear(fallback.getFullYear() + 1);
      return fallback.toISOString();
    }
    const next = new Date(d.getTime());
    next.setFullYear(next.getFullYear() + 1);
    return next.toISOString();
  } catch {
    const fallback = new Date();
    fallback.setFullYear(fallback.getFullYear() + 1);
    return fallback.toISOString();
  }
}

/**
 * Computes renewal start and end dates according to business logic:
 * - If renewed before expiration: starts from current expiration date.
 * - If renewed after expiration: starts from confirmation date.
 */
export function computeRenewalDates(
  currentExpiresAtIso: string | undefined,
  confirmationDateIso: string = new Date().toISOString()
): { periodStart: string; periodEnd: string; isEarlyRenewal: boolean } {
  const confTime = new Date(confirmationDateIso).getTime();
  const currExpTime = currentExpiresAtIso ? new Date(currentExpiresAtIso).getTime() : 0;

  if (currExpTime > confTime) {
    // Renewing BEFORE expiration -> Start from current expiration date without losing days
    const periodStart = new Date(currExpTime).toISOString();
    const periodEnd = addOneYear(periodStart);
    return { periodStart, periodEnd, isEarlyRenewal: true };
  } else {
    // Renewing AFTER expiration -> Start from confirmation date
    const periodStart = confirmationDateIso;
    const periodEnd = addOneYear(periodStart);
    return { periodStart, periodEnd, isEarlyRenewal: false };
  }
}

export interface TenantSubscriptionInfo {
  tenantId: string;
  tenantName: string;
  activationFeePaid: number;
  activationFeeDate: string;
  subscriptionStartDate: string;
  subscriptionEndDate: string;
  status: 'active' | 'expiring_soon' | 'expired';
  statusLabel: string;
  statusColor: 'emerald' | 'amber' | 'red';
  remainingDays: number;
  totalDaysInPeriod: number;
  consumedPercent: number;
  currency: SupportedCurrency;
  annualFee: number;
  pendingPayment?: TenantPaymentRecord;
  lastConfirmedPayment?: TenantPaymentRecord;
  paymentsHistory: TenantPaymentRecord[];
}

/**
 * Calculates complete subscription status, start/end dates, remaining days, and history for any tenant
 */
export function getTenantSubscriptionDetails(tenant: AssociationTenant): TenantSubscriptionInfo {
  const settings = getPlatformPaymentSettings();
  const feeInfo = getActivationFeeForCountry(tenant.country, settings);
  const tenantPayments = getPaymentsByTenantId(tenant.id);

  // Find confirmed activation payment or fallback to tenant createdAt
  const confirmedPayments = tenantPayments.filter((p) => p.status === 'confirmed');
  const activationPayment = confirmedPayments.find((p) => p.type === 'activation') || confirmedPayments[confirmedPayments.length - 1];
  const lastConfirmedPayment = confirmedPayments[0];
  const pendingPayment = tenantPayments.find((p) => p.status === 'pending');

  const activationFeePaid = tenant.activationFeePaid || activationPayment?.amount || feeInfo.amount;
  const activationFeeDate = tenant.activationFeeDate || activationPayment?.submittedAt || tenant.createdAt || '2026-01-01T00:00:00.000Z';

  // Determine current subscription start date and expiration date
  let subStart = tenant.subscriptionStartedAt;
  let subEnd = tenant.subscriptionExpiresAt;

  if (!subStart || !subEnd) {
    // If not explicitly set on tenant record, derive from last confirmed payment or creation date
    if (lastConfirmedPayment && lastConfirmedPayment.periodStart && lastConfirmedPayment.periodEnd) {
      subStart = lastConfirmedPayment.periodStart;
      subEnd = lastConfirmedPayment.periodEnd;
    } else {
      // Default to 1 year from activation date / creation date
      subStart = activationFeeDate;
      subEnd = addOneYear(subStart);
    }
  }

  const nowTime = Date.now();
  const startTime = new Date(subStart).getTime();
  const endTime = new Date(subEnd).getTime();

  const totalPeriodMs = Math.max(endTime - startTime, 1000 * 60 * 60 * 24 * 365);
  const remainingMs = endTime - nowTime;
  const remainingDays = Math.ceil(remainingMs / (1000 * 60 * 60 * 24));
  const totalDaysInPeriod = Math.ceil(totalPeriodMs / (1000 * 60 * 60 * 24));

  const elapsedMs = Math.max(0, nowTime - startTime);
  const consumedPercent = Math.min(100, Math.max(0, Math.round((elapsedMs / totalPeriodMs) * 100)));

  let status: 'active' | 'expiring_soon' | 'expired' = 'active';
  let statusLabel = 'نشط';
  let statusColor: 'emerald' | 'amber' | 'red' = 'emerald';

  if (remainingDays <= 0) {
    status = 'expired';
    statusLabel = 'منتهي';
    statusColor = 'red';
  } else if (remainingDays <= 30) {
    status = 'expiring_soon';
    statusLabel = 'قريب من الانتهاء';
    statusColor = 'amber';
  } else {
    status = 'active';
    statusLabel = 'نشط';
    statusColor = 'emerald';
  }

  return {
    tenantId: tenant.id,
    tenantName: tenant.name,
    activationFeePaid,
    activationFeeDate,
    subscriptionStartDate: subStart,
    subscriptionEndDate: subEnd,
    status,
    statusLabel,
    statusColor,
    remainingDays,
    totalDaysInPeriod,
    consumedPercent,
    currency: feeInfo.currency,
    annualFee: feeInfo.amount,
    pendingPayment,
    lastConfirmedPayment,
    paymentsHistory: tenantPayments,
  };
}

/**
 * Checks if a country corresponds to Morocco
 */
export function isCountryMorocco(country: string): boolean {
  if (!country) return true;
  const c = country.trim().toLowerCase();
  return (
    c.includes('مغرب') ||
    c.includes('morocco') ||
    c.includes('maroc') ||
    c === 'ma' ||
    c.includes('🇲🇦')
  );
}

export interface CountryActivationFeeInfo {
  amount: number;
  currency: SupportedCurrency;
  formatted: string;
  currencyNameAr: string;
  currencySymbol: string;
}

/**
 * Calculates dynamic activation/renewal fee and currency based on user country and admin settings.
 * Ensures:
 * - Inside Morocco: activationFeeMad (default 180 MAD)
 * - Outside Morocco: activationFeeUsd (default 18 USD)
 */
export function getActivationFeeForCountry(country: string, settings?: PlatformPaymentSettings): CountryActivationFeeInfo {
  const s = settings || getPlatformPaymentSettings();
  const currentMad = Number(s.activationFeeMad) > 0 ? Number(s.activationFeeMad) : 180;
  const currentUsd =
    Number(s.activationFeeUsd) > 0
      ? Number(s.activationFeeUsd)
      : Math.max(1, Math.round(currentMad / (Number(s.exchangeRate) > 0 ? Number(s.exchangeRate) : 10)));

  if (!country || isCountryMorocco(country)) {
    const amount = currentMad;
    return {
      amount,
      currency: 'MAD',
      formatted: `${amount.toLocaleString()} درهم مغربي (MAD)`,
      currencyNameAr: 'درهم مغربي',
      currencySymbol: 'MAD',
    };
  }

  // Users outside Morocco: use the configured USD activation fee (default 18 USD)
  const amount = currentUsd;
  return {
    amount,
    currency: 'USD',
    formatted: `${amount.toLocaleString()} دولار أمريكي (USD)`,
    currencyNameAr: 'دولار أمريكي',
    currencySymbol: '$',
  };
}

/**
 * Calculates the monthly fee for creating and promoting an association ad based on country
 * using the central platform settings (adCreationFeeMad / adCreationFeeUsd).
 */
export function getAdCreationFeeForCountry(country: string, settings?: PlatformPaymentSettings): CountryActivationFeeInfo {
  const s = settings || getPlatformPaymentSettings();
  const currentMad = s.adCreationFeeMad !== undefined ? s.adCreationFeeMad : 199;
  const ratio = currentMad / 199;

  if (!country || isCountryMorocco(country)) {
    const amount = currentMad;
    return {
      amount,
      currency: 'MAD',
      formatted: `${amount.toLocaleString()} درهم مغربي (MAD)`,
      currencyNameAr: 'درهم مغربي',
      currencySymbol: 'MAD',
    };
  }

  const c = country.trim().toLowerCase();

  // 1. European Union countries
  if (
    c.includes('فرنسا') || c.includes('france') ||
    c.includes('إسبانيا') || c.includes('اسبانيا') || c.includes('spain') || c.includes('espagne') ||
    c.includes('ألمانيا') || c.includes('المانيا') || c.includes('germany') || c.includes('allemagne') ||
    c.includes('إيطاليا') || c.includes('ايطاليا') || c.includes('italy') || c.includes('italie') ||
    c.includes('بلجيكا') || c.includes('belgium') || c.includes('belgique') ||
    c.includes('هولندا') || c.includes('netherlands') || c.includes('pays-bas') ||
    c.includes('البرتغال') || c.includes('portugal') ||
    c.includes('سويسرا') || c.includes('switzerland') || c.includes('suisse') ||
    c.includes('سويد') || c.includes('sweden') || c.includes('suède') ||
    c.includes('نرويج') || c.includes('norway') ||
    c.includes('دانمارك') || c.includes('denmark') ||
    c.includes('فنلندا') || c.includes('finland') ||
    c.includes('أوروبا') || c.includes('اوروبا') || c.includes('europe')
  ) {
    const amount = Math.max(1, Math.round(20 * ratio));
    return {
      amount,
      currency: 'EUR',
      formatted: `${amount} يورو (EUR)`,
      currencyNameAr: 'يورو',
      currencySymbol: '€',
    };
  }

  // 2. United Kingdom (UK)
  if (c.includes('بريطانيا') || c.includes('المملكة المتحدة') || c.includes('uk') || c.includes('united kingdom') || c.includes('england') || c.includes('انجلترا') || c.includes('لندن')) {
    const amount = Math.max(1, Math.round(16 * ratio));
    return {
      amount,
      currency: 'GBP',
      formatted: `${amount} جنيه إسترليني (GBP)`,
      currencyNameAr: 'جنيه إسترليني',
      currencySymbol: '£',
    };
  }

  // 3. Saudi Arabia
  if (c.includes('سعودي') || c.includes('saudi') || c.includes('ksa') || c.includes('🇸🇦')) {
    const amount = Math.max(1, Math.round(75 * ratio));
    return {
      amount,
      currency: 'SAR',
      formatted: `${amount} ريال سعودي (SAR)`,
      currencyNameAr: 'ريال سعودي',
      currencySymbol: 'SAR',
    };
  }

  // 4. United Arab Emirates
  if (c.includes('إمارات') || c.includes('امارات') || c.includes('uae') || c.includes('emirates') || c.includes('دبي') || c.includes('أبوظبي') || c.includes('🇦🇪')) {
    const amount = Math.max(1, Math.round(75 * ratio));
    return {
      amount,
      currency: 'AED',
      formatted: `${amount} درهم إماراتي (AED)`,
      currencyNameAr: 'درهم إماراتي',
      currencySymbol: 'AED',
    };
  }

  // 5. Qatar
  if (c.includes('قطر') || c.includes('qatar') || c.includes('🇶🇦')) {
    const amount = Math.max(1, Math.round(75 * ratio));
    return {
      amount,
      currency: 'QAR',
      formatted: `${amount} ريال قطري (QAR)`,
      currencyNameAr: 'ريال قطري',
      currencySymbol: 'QAR',
    };
  }

  // 6. Kuwait
  if (c.includes('كويت') || c.includes('kuwait') || c.includes('🇰🇼')) {
    const amount = Math.max(1, Math.round(6 * ratio));
    return {
      amount,
      currency: 'KWD',
      formatted: `${amount} دينار كويتي (KWD)`,
      currencyNameAr: 'دينار كويتي',
      currencySymbol: 'KWD',
    };
  }

  // 7. Bahrain
  if (c.includes('بحرين') || c.includes('bahrain') || c.includes('🇧🇭')) {
    const amount = Math.max(1, Math.round(8 * ratio));
    return {
      amount,
      currency: 'BHD',
      formatted: `${amount} دينار بحريني (BHD)`,
      currencyNameAr: 'دينار بحريني',
      currencySymbol: 'BHD',
    };
  }

  // 8. Oman
  if (c.includes('عمان') || c.includes('عُمان') || c.includes('oman') || c.includes('🇴🇲')) {
    const amount = Math.max(1, Math.round(8 * ratio));
    return {
      amount,
      currency: 'OMR',
      formatted: `${amount} ريال عماني (OMR)`,
      currencyNameAr: 'ريال عماني',
      currencySymbol: 'OMR',
    };
  }

  // 9. Algeria
  if (c.includes('جزائر') || c.includes('algeria') || c.includes('algérie') || c.includes('🇩🇿')) {
    const amount = Math.max(100, Math.round(2700 * ratio));
    return {
      amount,
      currency: 'DZD',
      formatted: `${amount.toLocaleString()} دينار جزائري (DZD)`,
      currencyNameAr: 'دينار جزائري',
      currencySymbol: 'DZD',
    };
  }

  // 10. Tunisia
  if (c.includes('تونس') || c.includes('tunisia') || c.includes('tunisie') || c.includes('🇹🇳')) {
    const amount = Math.max(5, Math.round(60 * ratio));
    return {
      amount,
      currency: 'TND',
      formatted: `${amount} دينار تونسي (TND)`,
      currencyNameAr: 'دينار تونسي',
      currencySymbol: 'TND',
    };
  }

  // 11. Mauritania
  if (c.includes('موريتانيا') || c.includes('mauritania') || c.includes('mauritanie') || c.includes('🇲🇷')) {
    const amount = Math.max(50, Math.round(800 * ratio));
    return {
      amount,
      currency: 'MRU',
      formatted: `${amount.toLocaleString()} أوقية موريتانية (MRU)`,
      currencyNameAr: 'أوقية موريتانية',
      currencySymbol: 'MRU',
    };
  }

  // 12. Egypt
  if (c.includes('مصر') || c.includes('egypt') || c.includes('égypte') || c.includes('🇪🇬')) {
    const amount = Math.max(50, Math.round(950 * ratio));
    return {
      amount,
      currency: 'EGP',
      formatted: `${amount.toLocaleString()} جنيه مصري (EGP)`,
      currencyNameAr: 'جنيه مصري',
      currencySymbol: 'EGP',
    };
  }

  // 13. Jordan
  if (c.includes('أردن') || c.includes('اردن') || c.includes('jordan') || c.includes('🇯🇴')) {
    const amount = Math.max(1, Math.round(15 * ratio));
    return {
      amount,
      currency: 'JOD',
      formatted: `${amount} دينار أردني (JOD)`,
      currencyNameAr: 'دينار أردني',
      currencySymbol: 'JOD',
    };
  }

  // 14. Canada
  if (c.includes('كندا') || c.includes('canada') || c.includes('🇨🇦')) {
    const amount = Math.max(1, Math.round(28 * ratio));
    return {
      amount,
      currency: 'CAD',
      formatted: `${amount} دولار كندي (CAD)`,
      currencyNameAr: 'دولار كندي',
      currencySymbol: 'CAD',
    };
  }

  // 15. Turkey
  if (c.includes('تركيا') || c.includes('turkey') || c.includes('turquie') || c.includes('🇹🇷')) {
    const amount = Math.max(50, Math.round(700 * ratio));
    return {
      amount,
      currency: 'TRY',
      formatted: `${amount.toLocaleString()} ليرة تركية (TRY)`,
      currencyNameAr: 'ليرة تركية',
      currencySymbol: '₺',
    };
  }

  // Default: US Dollar
  const amount = s.adCreationFeeUsd || Math.max(1, Math.round(20 * ratio));
  return {
    amount,
    currency: 'USD',
    formatted: `$${amount} دولار أمريكي (USD)`,
    currencyNameAr: 'دولار أمريكي',
    currencySymbol: '$',
  };
}

export const calculateTenantFee = getActivationFeeForCountry;

export interface CreatePaymentInput {
  tenantId: string;
  tenantName: string;
  tenantSlug?: string;
  ownerId: string;
  ownerName: string;
  ownerPhone: string;
  amount: number;
  currency: SupportedCurrency;
  country: string;
  paymentMethod: PaymentMethod;
  proofDocumentUrl?: string;
  proofFileName?: string;
  cardLast4?: string;
  transactionReference?: string;
  adminNotes?: string;
  type?: PaymentType;
  periodStart?: string;
  periodEnd?: string;
  monthsCount?: number;
  adCampaignTitle?: string;
  adCampaignRequestId?: string;
}

/**
 * Creates a new payment, renewal, or ad campaign request and prevents duplicate pending requests of the same type for the same tenant.
 */
export function submitTenantPayment(input: CreatePaymentInput): { success: boolean; payment?: TenantPaymentRecord; error?: string } {
  const allPayments = getAllTenantPayments();
  const requestedType = input.type || 'activation';

  // Check if there is already a pending or verified payment of the same category for this tenant
  const existingPending = allPayments.find(
    (p) => p.tenantId === input.tenantId && (p.status === 'pending' || p.status === 'verified') && (
      p.type === requestedType || (requestedType !== 'ad_campaign' && p.type !== 'ad_campaign')
    )
  );

  if (existingPending) {
    return {
      success: false,
      error: requestedType === 'ad_campaign'
        ? 'توجد بالفعل حملة إعلانية قيد المراجعة والتحقق من الدفع لهذه الجمعية. يرجى انتظار رد الإدارة العامة أو إلغاء الطلب السابق.'
        : 'توجد بالفعل عملية دفع أو طلب اشتراك قيد المراجعة والتفعيل لهذه الجمعية. يرجى انتظار رد الإدارة أو إلغاء الطلب السابق.',
    };
  }

  const now = new Date().toISOString();
  const prefix = requestedType === 'ad_campaign' ? 'AD' : requestedType === 'renewal' ? 'RNW' : 'SUB';
  const refCode = input.transactionReference || `${prefix}-${Date.now().toString().slice(-6)}-${Math.floor(100 + Math.random() * 900)}`;

  const methodAr =
    input.paymentMethod === 'bank_transfer'
      ? 'تحويل بنكي (Attijariwafa Bank)'
      : input.paymentMethod === 'bank_transfer_cih'
      ? 'تحويل بنكي (CIH Bank)'
      : input.paymentMethod === 'cash_plus'
      ? 'Cash Plus'
      : input.paymentMethod === 'credit_card'
      ? 'بطاقة بنكية'
      : 'PayPal';

  const newPayment: TenantPaymentRecord = {
    id: `pay_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`,
    tenantId: input.tenantId,
    tenantName: input.tenantName,
    tenantSlug: input.tenantSlug,
    ownerId: input.ownerId,
    ownerName: input.ownerName,
    ownerPhone: input.ownerPhone,
    amount: input.amount,
    currency: input.currency,
    country: input.country,
    paymentMethod: input.paymentMethod,
    status: 'pending', // Under review
    paymentVerified: false,
    type: requestedType,
    periodStart: input.periodStart,
    periodEnd: input.periodEnd,
    monthsCount: input.monthsCount,
    adCampaignTitle: input.adCampaignTitle,
    adCampaignRequestId: input.adCampaignRequestId,
    createdAt: now,
    submittedAt: now,
    transactionReference: refCode,
    proofDocumentUrl: input.proofDocumentUrl,
    proofFileName: input.proofFileName,
    cardLast4: input.cardLast4,
    adminNotes: input.adminNotes,
    statusHistory: [
      {
        status: 'pending',
        label: requestedType === 'activation' ? 'قيد مراجعة الدفع (في انتظار التفعيل)' : 'إرسال طلب الدفع للمراجعة',
        timestamp: now,
        actor: input.ownerName,
        note: `تم إرسال وصل وتسديد مبلغ الاشتراك (${input.amount} ${input.currency}) عبر ${methodAr} - رقم المرجع: ${refCode}. انتقلت حالة الطلب إلى «قيد مراجعة الدفع» بانتظار التحقق من صحة الوصل وموافقة الإدارة العامة.`,
      },
    ],
  };

  const updatedPayments = [newPayment, ...allPayments];
  saveAllTenantPayments(updatedPayments);

  // Transition tenant platform status from 'pending_subscription' («في انتظار الاشتراك») to 'pending_activation' («في انتظار التفعيل / قيد مراجعة الدفع») after confirming payment submission
  if (requestedType === 'activation') {
    const allTenants = getAllTenants();
    const tenantIdx = allTenants.findIndex((t) => t.id === input.tenantId);
    if (tenantIdx !== -1 && allTenants[tenantIdx].status !== 'active') {
      const currentTenant = allTenants[tenantIdx];
      const existingHistory = Array.isArray(currentTenant.subscriptionStatusHistory)
        ? currentTenant.subscriptionStatusHistory
        : [
            {
              status: 'pending_subscription',
              label: 'في انتظار الدفع',
              timestamp: currentTenant.createdAt || now,
              actor: currentTenant.ownerName,
              note: 'تم إنشاء المنصة بحالة «في انتظار الدفع».',
            },
          ];
      allTenants[tenantIdx] = {
        ...currentTenant,
        status: 'pending_activation',
        paymentVerified: false,
        updatedAt: now,
        subscriptionStatusHistory: [
          ...existingHistory,
          {
            status: 'pending_activation',
            label: 'قيد مراجعة الدفع',
            timestamp: now,
            actor: input.ownerName,
            note: `تم تسديد الاشتراك وإرسال وصل الدفع (${input.amount} ${input.currency} - ${methodAr} - مرجع: ${refCode}). حالة الطلب الآن «قيد مراجعة الدفع» بانتظار تدقيق الوصل وموافقة الإدارة العامة.`,
          },
        ],
      };
      saveAllTenants(allTenants);
    }
  }

  // If this is an ad campaign payment, automatically create / link the AdCampaignRequest
  if (requestedType === 'ad_campaign') {
    try {
      const calculatedEnd = input.periodEnd || (() => {
        const d = new Date(input.periodStart || now);
        d.setMonth(d.getMonth() + (input.monthsCount || 1));
        return d.toISOString().split('T')[0];
      })();

      createOrUpdateAdCampaignRequest({
        tenantId: input.tenantId,
        tenantName: input.tenantName,
        tenantSlug: input.tenantSlug,
        ownerId: input.ownerId,
        ownerName: input.ownerName,
        ownerPhone: input.ownerPhone,
        campaignTitle: input.adCampaignTitle || `إعلان مشاريع ${input.tenantName}`,
        monthsCount: input.monthsCount || 1,
        startDate: input.periodStart || now.split('T')[0],
        endDate: calculatedEnd,
        amount: input.amount,
        currency: input.currency,
        status: 'paid_pending_review',
        paymentStatus: 'pending_verification',
        paymentId: newPayment.id,
        paymentMethod: input.paymentMethod,
        paymentReference: refCode,
        paymentSubmittedAt: now,
        paymentAmount: input.amount,
        paymentCurrency: input.currency,
        proofDocumentUrl: input.proofDocumentUrl,
        proofFileName: input.proofFileName,
        cardLast4: input.cardLast4,
        adminNotes: input.adminNotes,
      });
    } catch (e) {
      console.warn('[PaymentStorage] Failed to automatically create AdCampaignRequest:', e);
    }
  }

  try {
    const submitHeaders: Record<string, string> = {
      'Content-Type': 'application/json',
      'x-tenant-id': input.tenantId,
    };
    const tok = getEffectiveAuthTokenForTenant(input.tenantId) || getMasterAuthToken();
    if (tok) {
      submitHeaders['Authorization'] = `Bearer ${tok}`;
    }
    fetch('/api/platform-payments/submit', {
      method: 'POST',
      headers: submitHeaders,
      body: JSON.stringify(newPayment),
    }).catch(() => {});
  } catch {}

  return { success: true, payment: newPayment };
}

export interface SubmitPlatformSupportInput {
  supporterName?: string;
  supporterPhone?: string;
  amount: number;
  currency: 'MAD' | 'USD';
  country?: string;
  paymentMethod: PaymentMethod;
  proofDocumentUrl?: string;
  proofFileName?: string;
  cardLast4?: string;
  transactionReference?: string;
  notes?: string;
}

/**
 * Creates and records a donation/support payment for the platform.
 * Strictly redirects to the dedicated Platform Support Account to guarantee total segregation.
 */
export function submitPlatformSupportPayment(input: SubmitPlatformSupportInput): { success: boolean; payment?: TenantPaymentRecord; error?: string } {
  if (!input.amount || input.amount <= 0) {
    return { success: false, error: 'يرجى تحديد مبلغ دعم صحيح أكبر من الصفر.' };
  }

  // Delegate strictly to the dedicated Platform Support Donations storage
  submitPlatformSupportDonation({
    supporterName: input.supporterName,
    supporterPhone: input.supporterPhone,
    amount: input.amount,
    currency: input.currency,
    country: input.country,
    paymentMethod: input.paymentMethod,
    proofDocumentUrl: input.proofDocumentUrl,
    proofFileName: input.proofFileName,
    cardLast4: input.cardLast4,
    notes: input.notes,
    transactionReference: input.transactionReference,
  }).catch((err) => console.error('[paymentStorage] submitPlatformSupportDonation delegate error:', err));

  const refCode = input.transactionReference || `SUP-${Date.now().toString().slice(-6)}-${Math.floor(100 + Math.random() * 900)}`;
  const now = new Date().toISOString();
  const isInstant = Boolean((input as any).verifiedByPayPal && (input as any).paypalOrderId);

  const virtualTicket: TenantPaymentRecord = {
    id: `sup_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`,
    tenantId: 'platform_support',
    tenantName: 'SYOMAX منصة العمل الجمعوي (حساب دعم وتطوير المنصة)',
    tenantSlug: 'platform-support',
    ownerId: `supporter_${Date.now()}`,
    ownerName: (input.supporterName && input.supporterName.trim()) || 'فاعل خير / داعم للمنصة',
    ownerPhone: (input.supporterPhone && input.supporterPhone.trim()) || 'غير محدد',
    amount: Number(input.amount),
    currency: input.currency,
    country: input.country || (input.currency === 'MAD' ? 'المغرب' : 'دولي'),
    paymentMethod: input.paymentMethod,
    status: isInstant ? 'confirmed' : 'pending',
    type: 'platform_support',
    createdAt: now,
    submittedAt: now,
    reviewedAt: isInstant ? now : undefined,
    reviewedBy: isInstant ? 'PayPal Verified Gateway' : undefined,
    transactionReference: refCode,
    proofDocumentUrl: input.proofDocumentUrl,
    proofFileName: input.proofFileName,
    cardLast4: input.cardLast4,
    adminNotes: input.notes?.trim() || undefined,
  };

  return { success: true, payment: virtualTicket };
}

/**
 * Super Admin: Confirm payment and activate or renew tenant platform subscription or ad campaign
 */
export function confirmPaymentAndActivateTenant(paymentId: string, adminName: string = 'الإدارة العامة'): { success: boolean; error?: string } {
  // Check if this payment is a platform support donation
  confirmPlatformSupportDonation(paymentId, adminName).catch(() => {});

  const allPayments = getAllTenantPayments();
  const paymentIndex = allPayments.findIndex((p) => p.id === paymentId);

  if (paymentIndex === -1) {
    return { success: true };
  }

  const payment = allPayments[paymentIndex];

  // If this is a platform support payment, remove it from tenant payments
  if (payment.type === 'platform_support' || payment.tenantId === 'platform' || payment.tenantId === 'platform_support') {
    allPayments.splice(paymentIndex, 1);
    saveAllTenantPayments(allPayments);
    return { success: true };
  }

  // If this is an ad campaign payment, delegate to confirmAdCampaignPayment
  if (payment.type === 'ad_campaign') {
    return confirmAdCampaignPayment(paymentId, adminName);
  }

  const now = new Date().toISOString();
  const allTenants = getAllTenants();
  const tenantIndex = allTenants.findIndex((t) => t.id === payment.tenantId);

  let currentExpiresAt: string | undefined;
  if (tenantIndex !== -1) {
    currentExpiresAt = allTenants[tenantIndex].subscriptionExpiresAt;
  }

  // Calculate new subscription term:
  // - If renewing before expiry -> starts from currentExpiresAt
  // - If renewing after expiry / new activation -> starts from now
  const { periodStart, periodEnd } = computeRenewalDates(currentExpiresAt, now);

  // Update payment status to confirmed with period info and operation log
  const existingPayHistory = Array.isArray(payment.statusHistory) ? payment.statusHistory : [];
  allPayments[paymentIndex] = {
    ...payment,
    status: 'confirmed',
    paymentVerified: true,
    paymentVerifiedAt: payment.paymentVerifiedAt || now,
    paymentVerifiedBy: payment.paymentVerifiedBy || adminName,
    reviewedAt: now,
    reviewedBy: adminName,
    periodStart,
    periodEnd,
    statusHistory: [
      ...existingPayHistory,
      ...(!payment.paymentVerified
        ? [
            {
              status: 'verified' as const,
              label: 'تم التحقق من صحة الدفع',
              timestamp: now,
              actor: adminName,
              note: 'تم التحقق من استلام مبلغ الاشتراك ومطابقة بيانات الدفع.',
            },
          ]
        : []),
      {
        status: 'confirmed' as const,
        label: 'تم تفعيل المنصة والموافقة الإدارية',
        timestamp: now,
        actor: adminName,
        note: `تمت الموافقة الإدارية وتفعيل المنصة رسمياً لفترة الاشتراك (${periodStart.split('T')[0]} إلى ${periodEnd.split('T')[0]}).`,
      },
    ],
  };
  saveAllTenantPayments(allPayments);

  // Update tenant in allTenants
  if (tenantIndex !== -1) {
    const currentTenant = allTenants[tenantIndex];
    const existingTenantHistory = Array.isArray(currentTenant.subscriptionStatusHistory)
      ? currentTenant.subscriptionStatusHistory
      : [];
    allTenants[tenantIndex] = {
      ...currentTenant,
      status: 'active',
      paymentVerified: true,
      paymentVerifiedAt: currentTenant.paymentVerifiedAt || now,
      paymentVerifiedBy: currentTenant.paymentVerifiedBy || adminName,
      subscriptionStartedAt: currentTenant.subscriptionStartedAt || periodStart,
      subscriptionExpiresAt: periodEnd,
      lastRenewalPaymentId: payment.id,
      lastRenewalDate: now,
      activationFeePaid: currentTenant.activationFeePaid || payment.amount,
      activationFeeDate: currentTenant.activationFeeDate || payment.submittedAt || now,
      updatedAt: now,
      subscriptionStatusHistory: [
        ...existingTenantHistory,
        ...(!currentTenant.paymentVerified
          ? [
              {
                status: 'payment_verified' as const,
                label: 'تم التحقق من الدفع إدارياً',
                timestamp: now,
                actor: adminName,
                note: `تم التحقق من صحة دفع الاشتراك (مرجع: ${payment.transactionReference || payment.id}).`,
              },
            ]
          : []),
        {
          status: 'active' as const,
          label: 'مفعّلة',
          timestamp: now,
          actor: adminName,
          note: `تم تفعيل منصة الجمعية رسمياً من طرف الإدارة العامة بعد استيفاء شرطي التحقق من صحة الدفع والموافقة الإدارية.`,
        },
      ],
    };
    saveAllTenants(allTenants);
  }

  // Also call server backend API endpoint and persist directly to Cloud Firestore
  try {
    const masterToken = getMasterAuthToken();
    if (masterToken) {
      fetch(`/api/platform-payments/${paymentId}/confirm`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': `Bearer ${masterToken}`,
        },
        body: JSON.stringify({ adminName, periodStart, periodEnd, tenantId: payment.tenantId }),
      }).catch(() => {});
    }
  } catch {}

  try {
    const confirmedPayPayload = JSON.parse(JSON.stringify({ ...allPayments[paymentIndex], _updatedAt: now }));
    setDoc(doc(db, 'tenant_payments', paymentId), confirmedPayPayload, { merge: true }).catch(() => {});
    if (tenantIndex !== -1) {
      const activeTenantPayload = JSON.parse(JSON.stringify({ ...allTenants[tenantIndex], _updatedAt: now }));
      setDoc(doc(db, 'tenants', allTenants[tenantIndex].id), activeTenantPayload, { merge: true }).catch(() => {});
    }
  } catch {}

  return { success: true };
}

/**
 * Super Admin: Async permanent activation for ANY pending/unactivated association
 * (whether it has already uploaded a payment receipt OR just registered and is awaiting activation).
 * Awaits server API + Cloud Firestore persistence so state survives reload/logout and propagates live.
 */
export async function activatePendingTenantPlatform(input: {
  tenantId: string;
  tenantSnapshot?: Partial<AssociationTenant>;
  paymentId?: string;
  adminName?: string;
  note?: string;
  amount?: number;
  currency?: 'MAD' | 'USD';
}): Promise<{ success: boolean; error?: string; tenant?: AssociationTenant; payment?: TenantPaymentRecord }> {
  const adminName = input.adminName || 'الإدارة العامة';
  const now = new Date().toISOString();

  // 1. Optimistically update local cache immediately for instant UI response
  if (input.paymentId) {
    confirmPaymentAndActivateTenant(input.paymentId, adminName);
  } else {
    const allTenants = getAllTenants();
    const tIdx = allTenants.findIndex((t) => t.id === input.tenantId);
    const { periodStart, periodEnd } = computeRenewalDates(tIdx !== -1 ? allTenants[tIdx].subscriptionExpiresAt : undefined, now);
    if (tIdx !== -1) {
      const currentTenant = allTenants[tIdx];
      const existingHistory = Array.isArray(currentTenant.subscriptionStatusHistory)
        ? currentTenant.subscriptionStatusHistory
        : [];
      allTenants[tIdx] = {
        ...currentTenant,
        status: 'active',
        paymentVerified: true,
        paymentVerifiedAt: currentTenant.paymentVerifiedAt || now,
        paymentVerifiedBy: currentTenant.paymentVerifiedBy || adminName,
        subscriptionStartedAt: currentTenant.subscriptionStartedAt || periodStart,
        subscriptionExpiresAt: periodEnd,
        activationFeePaid: currentTenant.activationFeePaid || input.amount || 180,
        activationFeeCurrency: currentTenant.activationFeeCurrency || input.currency || 'MAD',
        activationFeeDate: currentTenant.activationFeeDate || now,
        updatedAt: now,
        subscriptionStatusHistory: [
          ...existingHistory,
          {
            status: 'active',
            label: 'مفعّلة',
            timestamp: now,
            actor: adminName,
            note: input.note || 'تم قبول طلب التفعيل وتفعيل منصة الجمعية رسمياً من طرف الإدارة العامة.',
          },
        ],
      };
      saveAllTenants(allTenants);
    }
  }

  // 2. Await authoritative server persistence (writes disk + Cloud Firestore `tenants` & `tenant_payments`)
  let serverTenant: AssociationTenant | undefined;
  let serverPayment: TenantPaymentRecord | undefined;
  try {
    const masterToken = getMasterAuthToken();
    const res = await fetch('/api/platform-payments/activate-tenant', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(masterToken ? { 'Authorization': `Bearer ${masterToken}` } : {}),
      },
      body: JSON.stringify({
        tenantId: input.tenantId,
        paymentId: input.paymentId,
        tenantSnapshot: input.tenantSnapshot,
        adminName,
        note: input.note,
        amount: input.amount,
        currency: input.currency,
      }),
    });
    const data = await res.json().catch(() => null);
    if (!res.ok || !data?.success) {
      return { success: false, error: data?.error || 'تعذر حفظ تفعيل المنصة في الخادم.' };
    }
    serverTenant = data.tenant;
    serverPayment = data.payment;
  } catch (err: any) {
    console.warn('[paymentStorage] activatePendingTenantPlatform server call warning:', err);
  }

  // 3. Ensure direct client Cloud Firestore write & local cache reconciliation
  try {
    if (serverTenant) {
      const sanitizedTenant = JSON.parse(JSON.stringify({ ...serverTenant, _updatedAt: now }));
      await setDoc(doc(db, 'tenants', serverTenant.id), sanitizedTenant, { merge: true }).catch(() => {});
      const allTenants = getAllTenants();
      const idx = allTenants.findIndex((t) => t.id === serverTenant!.id);
      if (idx !== -1) {
        allTenants[idx] = { ...allTenants[idx], ...serverTenant };
      } else {
        allTenants.unshift(serverTenant);
      }
      saveData('chayef_all_tenants_v2', allTenants);
      if (typeof window !== 'undefined') {
        window.dispatchEvent(new CustomEvent('chayef-tenants-changed', { detail: allTenants }));
      }
    }
    if (serverPayment) {
      const sanitizedPay = JSON.parse(JSON.stringify({ ...serverPayment, _updatedAt: now }));
      await setDoc(doc(db, 'tenant_payments', serverPayment.id), sanitizedPay, { merge: true }).catch(() => {});
      const allPayments = getAllTenantPayments();
      const pIdx = allPayments.findIndex((p) => p.id === serverPayment!.id);
      if (pIdx !== -1) {
        allPayments[pIdx] = { ...allPayments[pIdx], ...serverPayment };
      } else {
        allPayments.unshift(serverPayment);
      }
      saveData(PAYMENT_STORAGE_KEYS.PAYMENTS, allPayments);
      if (typeof window !== 'undefined') {
        window.dispatchEvent(new CustomEvent('chayef-payments-changed', { detail: allPayments }));
      }
    }
  } catch {}

  return { success: true, tenant: serverTenant, payment: serverPayment };
}

/**
 * Super Admin: Step 1 of Administrative Review -> Verify payment before or prior to activating the platform
 * Records the verification state in both payment record and tenant record.
 */
export function verifyTenantPayment(
  paymentId: string,
  adminName: string = 'الإدارة العامة',
  verificationNote?: string
): { success: boolean; error?: string } {
  const allPayments = getAllTenantPayments();
  const paymentIndex = allPayments.findIndex((p) => p.id === paymentId);

  if (paymentIndex === -1) {
    return { success: false, error: 'طلب الاشتراك / الدفع غير موجود.' };
  }

  const payment = allPayments[paymentIndex];
  const now = new Date().toISOString();
  const noteText = verificationNote?.trim() || 'تمت مراجعة طلب الاشتراك والتحقق من صحة الدفع ومطابقة المبلغ بنجاح. المنصة في انتظار قرار التفعيل النهائي.';

  const existingPayHistory = Array.isArray(payment.statusHistory) ? payment.statusHistory : [];
  allPayments[paymentIndex] = {
    ...payment,
    status: 'verified',
    paymentVerified: true,
    paymentVerifiedAt: now,
    paymentVerifiedBy: adminName,
    adminNotes: verificationNote?.trim() || payment.adminNotes,
    statusHistory: [
      ...existingPayHistory,
      {
        status: 'verified',
        label: 'تم التحقق من الدفع (في انتظار التفعيل الإداري)',
        timestamp: now,
        actor: adminName,
        note: noteText,
      },
    ],
  };
  saveAllTenantPayments(allPayments);

  // Also update tenant record to reflect verified payment while keeping status in 'pending_activation' until explicit activation
  const allTenants = getAllTenants();
  const tenantIndex = allTenants.findIndex((t) => t.id === payment.tenantId);
  if (tenantIndex !== -1) {
    const currentTenant = allTenants[tenantIndex];
    const existingTenantHistory = Array.isArray(currentTenant.subscriptionStatusHistory)
      ? currentTenant.subscriptionStatusHistory
      : [];
    allTenants[tenantIndex] = {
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
    saveAllTenants(allTenants);
  }

  try {
    const masterToken = getMasterAuthToken();
    if (masterToken) {
      fetch(`/api/platform-payments/${paymentId}/verify`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': `Bearer ${masterToken}`,
        },
        body: JSON.stringify({ adminName, note: noteText }),
      }).catch(() => {});
    }
  } catch {}

  try {
    const sanitizedPay = JSON.parse(JSON.stringify({ ...allPayments[paymentIndex], _updatedAt: now }));
    setDoc(doc(db, 'tenant_payments', paymentId), sanitizedPay, { merge: true }).catch(() => {});
    if (tenantIndex !== -1) {
      const sanitizedTenant = JSON.parse(JSON.stringify({ ...allTenants[tenantIndex], _updatedAt: now }));
      setDoc(doc(db, 'tenants', allTenants[tenantIndex].id), sanitizedTenant, { merge: true }).catch(() => {});
    }
  } catch {}

  return { success: true };
}

/**
 * Super Admin: Confirm an Ad Campaign Payment and automatically register/activate the ad campaign
 */
export function confirmAdCampaignPayment(
  paymentId: string,
  adminName: string = 'الإدارة العامة',
  priorityOrder: number = 1
): { success: boolean; error?: string; campaign?: PlatformAdCampaign } {
  const allPayments = getAllTenantPayments();
  const paymentIndex = allPayments.findIndex((p) => p.id === paymentId);

  if (paymentIndex === -1) {
    return { success: false, error: 'طلب دفع الحملة الإعلانية غير موجود.' };
  }

  const payment = allPayments[paymentIndex];
  const now = new Date().toISOString();
  const tenant = getTenantById(payment.tenantId);

  // Compute ad dates
  let startDate = payment.periodStart || now;
  let endDate = payment.periodEnd;
  if (!endDate) {
    const months = payment.monthsCount || 1;
    const s = new Date(startDate);
    s.setMonth(s.getMonth() + months);
    endDate = s.toISOString();
  }

  // Create or activate Ad Campaign in adCampaignStorage
  const campaign = saveAdCampaign({
    tenantId: payment.tenantId,
    tenantName: payment.tenantName,
    tenantSlug: payment.tenantSlug || tenant?.slug,
    tenantLogoUrl: tenant?.logoUrl,
    tenantCity: tenant?.city || 'المغرب',
    tenantCountry: tenant?.country || 'المغرب',
    priorityOrder: priorityOrder || 1,
    startDate,
    endDate,
    title: payment.adCampaignTitle || 'إعلان ترويجي للمشاريع بالصفحة الأولى',
    notes: `تم تأكيد دفع الإعلان (${payment.amount} ${payment.currency}) بواسطة ${adminName} - مرجع: ${payment.transactionReference}`,
    enabled: true,
    createdBy: adminName,
  });

  // Update payment record
  allPayments[paymentIndex] = {
    ...payment,
    status: 'confirmed',
    reviewedAt: now,
    reviewedBy: adminName,
    periodStart: startDate,
    periodEnd: endDate,
    adCampaignId: campaign.id,
  };
  saveAllTenantPayments(allPayments);

  // Also call server backend API endpoint
  try {
    const masterToken = getMasterAuthToken();
    if (masterToken) {
      fetch(`/api/platform-payments/${paymentId}/confirm`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': `Bearer ${masterToken}`,
        },
        body: JSON.stringify({
          adminName,
          periodStart: startDate,
          periodEnd: endDate,
          adCampaignId: campaign.id,
          type: 'ad_campaign',
        }),
      }).catch(() => {});
    }
  } catch {}

  return { success: true, campaign };
}

/**
 * Returns all ad campaign payment records for a specific tenant
 */
export function getAdCampaignPaymentsByTenant(tenantId: string): TenantPaymentRecord[] {
  const all = getAllTenantPayments();
  return all
    .filter((p) => p.tenantId === tenantId && p.type === 'ad_campaign')
    .sort((a, b) => new Date(b.submittedAt || b.createdAt).getTime() - new Date(a.submittedAt || a.createdAt).getTime());
}

/**
 * Returns all ad campaign payment records across the platform
 */
export function getAllAdCampaignPayments(): TenantPaymentRecord[] {
  const all = getAllTenantPayments();
  return all
    .filter((p) => p.type === 'ad_campaign')
    .sort((a, b) => new Date(b.submittedAt || b.createdAt).getTime() - new Date(a.submittedAt || a.createdAt).getTime());
}

/**
 * Super Admin: Reject payment with reason
 */
export function rejectTenantPayment(paymentId: string, adminName: string = 'الإدارة العامة', reason?: string): { success: boolean; error?: string } {
  const allPayments = getAllTenantPayments();
  const paymentIndex = allPayments.findIndex((p) => p.id === paymentId);

  if (paymentIndex === -1) {
    return { success: false, error: 'عملية الدفع غير موجودة.' };
  }

  const payment = allPayments[paymentIndex];
  const now = new Date().toISOString();

  const existingPayHistory = Array.isArray(payment.statusHistory) ? payment.statusHistory : [];
  const finalReason = reason || 'تعذر التحقق من صحة معلومات الدفع أو الإشعار المرفق.';

  allPayments[paymentIndex] = {
    ...payment,
    status: 'rejected',
    paymentVerified: false,
    reviewedAt: now,
    reviewedBy: adminName,
    rejectionReason: finalReason,
    statusHistory: [
      ...existingPayHistory,
      {
        status: 'rejected',
        label: 'تم رفض طلب الاشتراك / الدفع',
        timestamp: now,
        actor: adminName,
        note: `سبب الرفض: ${finalReason}`,
      },
    ],
  };
  saveAllTenantPayments(allPayments);

  // If this was an initial activation payment, return tenant status to 'pending_subscription' («في انتظار الاشتراك»)
  // because payment was rejected and the owner must submit a valid subscription payment.
  const allTenants = getAllTenants();
  const tenantIndex = allTenants.findIndex((t) => t.id === payment.tenantId);
  if (tenantIndex !== -1 && payment.type === 'activation') {
    const currentTenant = allTenants[tenantIndex];
    const existingTenantHistory = Array.isArray(currentTenant.subscriptionStatusHistory)
      ? currentTenant.subscriptionStatusHistory
      : [];
    allTenants[tenantIndex] = {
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
          note: `تم رفض عملية الدفع من طرف الإدارة. السبب: ${finalReason}. يرجى إعادة تسديد الاشتراك لتفعيل المنصة.`,
        },
      ],
    };
    saveAllTenants(allTenants);
  }

  // Also call server backend API endpoint & persist directly to Cloud Firestore
  try {
    const masterToken = getMasterAuthToken();
    if (masterToken) {
      fetch(`/api/platform-payments/${paymentId}/reject`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': `Bearer ${masterToken}`,
        },
        body: JSON.stringify({ adminName, reason: finalReason }),
      }).catch(() => {});
    }
  } catch {}

  try {
    const sanitizedPay = JSON.parse(JSON.stringify({ ...allPayments[paymentIndex], _updatedAt: now }));
    setDoc(doc(db, 'tenant_payments', paymentId), sanitizedPay, { merge: true }).catch(() => {});
    if (tenantIndex !== -1 && payment.type === 'activation') {
      const sanitizedTenant = JSON.parse(JSON.stringify({ ...allTenants[tenantIndex], _updatedAt: now }));
      setDoc(doc(db, 'tenants', allTenants[tenantIndex].id), sanitizedTenant, { merge: true }).catch(() => {});
    }
  } catch {}

  return { success: true };
}

/**
 * Tenant Owner: Cancel pending payment request
 */
export function cancelTenantPayment(paymentId: string): { success: boolean; error?: string } {
  const allPayments = getAllTenantPayments();
  const paymentIndex = allPayments.findIndex((p) => p.id === paymentId);

  if (paymentIndex === -1) {
    return { success: false, error: 'طلب الدفع غير موجود.' };
  }

  const payment = allPayments[paymentIndex];
  if (payment.status !== 'pending') {
    return { success: false, error: 'لا يمكن إلغاء طلب تمت معالجته مسبقاً.' };
  }

  // Remove the pending payment
  allPayments.splice(paymentIndex, 1);
  saveAllTenantPayments(allPayments);

  // If this was an activation payment and the tenant is not active, return status to 'pending_subscription'
  if (payment.type === 'activation') {
    const allTenants = getAllTenants();
    const tenantIndex = allTenants.findIndex((t) => t.id === payment.tenantId);
    if (tenantIndex !== -1 && allTenants[tenantIndex].status !== 'active') {
      const now = new Date().toISOString();
      const currentTenant = allTenants[tenantIndex];
      const existingTenantHistory = Array.isArray(currentTenant.subscriptionStatusHistory)
        ? currentTenant.subscriptionStatusHistory
        : [];
      allTenants[tenantIndex] = {
        ...currentTenant,
        status: 'pending_subscription',
        paymentVerified: false,
        updatedAt: now,
        subscriptionStatusHistory: [
          ...existingTenantHistory,
          {
            status: 'pending_subscription',
            label: 'في انتظار الدفع (تم إلغاء طلب الدفع)',
            timestamp: now,
            actor: currentTenant.ownerName,
            note: 'قام صاحب الجمعية بإلغاء طلب الدفع السابق لإعادة إرساله.',
          },
        ],
      };
      saveAllTenants(allTenants);
    }
  }

  try {
    const cancelHeaders: Record<string, string> = {
      'Content-Type': 'application/json',
      'x-tenant-id': payment.tenantId,
    };
    const tok = getEffectiveAuthTokenForTenant(payment.tenantId) || getMasterAuthToken();
    if (tok) {
      cancelHeaders['Authorization'] = `Bearer ${tok}`;
    }
    fetch(`/api/platform-payments/${paymentId}/cancel`, {
      method: 'POST',
      headers: cancelHeaders,
    }).catch(() => {});
  } catch {}

  try {
    deleteDoc(doc(db, 'tenant_payments', paymentId)).catch(() => {});
  } catch {}

  return { success: true };
}

/**
 * Super Admin: Directly record a subscription renewal for an association.
 * Automatically computes renewal term, updates start/expiration dates, marks status active,
 * creates a confirmed payment record, and syncs across local and server storage.
 */
export function recordDirectSubscriptionRenewal(
  tenantId: string,
  options: {
    years?: number;
    customEndDate?: string;
    customStartDate?: string;
    paymentMethod?: string;
    transactionReference?: string;
    amount?: number;
    currency?: 'MAD' | 'USD';
    notes?: string;
    adminName?: string;
  } = {}
): { success: boolean; error?: string; periodStart?: string; periodEnd?: string; tenant?: AssociationTenant } {
  const allTenants = getAllTenants();
  const tenantIndex = allTenants.findIndex((t) => t.id === tenantId);

  if (tenantIndex === -1) {
    return { success: false, error: 'الجمعية المحددة غير موجودة في النظام.' };
  }

  const currentTenant = allTenants[tenantIndex];
  const now = new Date().toISOString();
  const years = options.years || 1;
  const adminName = options.adminName || 'الإدارة العامة للمنصة';

  let periodStart = options.customStartDate;
  let periodEnd = options.customEndDate;

  if (!periodStart || !periodEnd) {
    const currentExpiresAt = currentTenant.subscriptionExpiresAt;
    const nowTime = Date.now();
    const currExpTime = currentExpiresAt ? new Date(currentExpiresAt).getTime() : 0;

    if (currExpTime > nowTime) {
      // Renewing before expiration -> extend from existing expiration date
      const d = new Date(currExpTime);
      periodStart = currentTenant.subscriptionStartedAt || d.toISOString();
      const next = new Date(d);
      next.setFullYear(next.getFullYear() + years);
      periodEnd = next.toISOString();
    } else {
      // Renewing after expiration -> new cycle begins now
      const d = new Date(nowTime);
      periodStart = d.toISOString();
      const next = new Date(d);
      next.setFullYear(next.getFullYear() + years);
      periodEnd = next.toISOString();
    }
  }

  const settings = getPlatformPaymentSettings();
  const feeInfo = getActivationFeeForCountry(currentTenant.country, settings);
  const finalAmount = options.amount !== undefined ? options.amount : feeInfo.amount * years;
  const finalCurrency = options.currency || feeInfo.currency;

  // Create confirmed payment record for history & audit
  const newPaymentId = `pay_renew_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`;
  const confirmedPaymentRecord: TenantPaymentRecord = {
    id: newPaymentId,
    tenantId: currentTenant.id,
    tenantName: currentTenant.name,
    tenantSlug: currentTenant.slug,
    ownerId: currentTenant.ownerId || '',
    ownerName: currentTenant.ownerName || 'مدير الجمعية',
    ownerPhone: currentTenant.ownerPhone || '',
    country: currentTenant.country || 'المغرب',
    amount: finalAmount,
    currency: finalCurrency,
    paymentMethod: (options.paymentMethod as any) || 'bank_transfer',
    type: 'renewal',
    status: 'confirmed',
    transactionReference: options.transactionReference || `RENEW-${Date.now().toString().slice(-6)}`,
    adminNotes: options.notes || `تجديد اشتراك سنوي مباشر بواسطة ${adminName}`,
    submittedAt: now,
    reviewedAt: now,
    reviewedBy: adminName,
    periodStart,
    periodEnd,
    createdAt: now,
  };

  const allPayments = getAllTenantPayments();
  const updatedPayments = [confirmedPaymentRecord, ...allPayments];
  saveAllTenantPayments(updatedPayments);

  // Update tenant
  const updatedTenant: AssociationTenant = {
    ...currentTenant,
    status: 'active',
    subscriptionStartedAt: periodStart,
    subscriptionExpiresAt: periodEnd,
    lastRenewalPaymentId: newPaymentId,
    lastRenewalDate: now,
    updatedAt: now,
  };

  allTenants[tenantIndex] = updatedTenant;
  saveAllTenants(allTenants);

  // Sync to server
  try {
    const tok = getMasterAuthToken() || getEffectiveAuthTokenForTenant(tenantId);
    if (tok) {
      fetch(`/api/tenants/${tenantId}`, {
        method: 'PUT',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': `Bearer ${tok}`,
          'x-tenant-id': tenantId,
        },
        body: JSON.stringify({
          status: 'active',
          subscriptionStartedAt: periodStart,
          subscriptionExpiresAt: periodEnd,
          lastRenewalPaymentId: newPaymentId,
          lastRenewalDate: now,
        }),
      }).catch(() => {});
    }
  } catch {}

  return {
    success: true,
    periodStart,
    periodEnd,
    tenant: updatedTenant,
  };
}

/**
 * Super Admin: Directly adjust / correct subscription start and end dates for a tenant.
 */
export function updateTenantSubscriptionDates(
  tenantId: string,
  startDate: string,
  endDate: string,
  options: { status?: 'active' | 'inactive'; adminName?: string } = {}
): { success: boolean; error?: string; tenant?: AssociationTenant } {
  const allTenants = getAllTenants();
  const tenantIndex = allTenants.findIndex((t) => t.id === tenantId);

  if (tenantIndex === -1) {
    return { success: false, error: 'الجمعية المحددة غير موجودة في النظام.' };
  }

  const currentTenant = allTenants[tenantIndex];
  const now = new Date().toISOString();

  const updatedTenant: AssociationTenant = {
    ...currentTenant,
    status: options.status || currentTenant.status || 'active',
    subscriptionStartedAt: startDate,
    subscriptionExpiresAt: endDate,
    updatedAt: now,
  };

  allTenants[tenantIndex] = updatedTenant;
  saveAllTenants(allTenants);

  // Sync to server
  try {
    const tok = getMasterAuthToken() || getEffectiveAuthTokenForTenant(tenantId);
    if (tok) {
      fetch(`/api/tenants/${tenantId}`, {
        method: 'PUT',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': `Bearer ${tok}`,
          'x-tenant-id': tenantId,
        },
        body: JSON.stringify({
          subscriptionStartedAt: startDate,
          subscriptionExpiresAt: endDate,
          status: updatedTenant.status,
        }),
      }).catch(() => {});
    }
  } catch {}

  return {
    success: true,
    tenant: updatedTenant,
  };
}

/**
 * Helper to fetch all associations that have remaining days <= threshold (default 20 days),
 * including expired ones (remainingDays <= 0).
 */
export function getTenantsRequiringRenewal(thresholdDays: number = 20): Array<{
  tenant: AssociationTenant;
  subInfo: TenantSubscriptionInfo;
}> {
  const allTenants = getAllTenants();
  const result: Array<{ tenant: AssociationTenant; subInfo: TenantSubscriptionInfo }> = [];

  for (const tenant of allTenants) {
    const subInfo = getTenantSubscriptionDetails(tenant);
    // Include if remaining days <= 20 (this includes expired where remainingDays <= 0)
    if (subInfo.remainingDays <= thresholdDays) {
      result.push({ tenant, subInfo });
    }
  }

  // Sort by remaining days ascending (most urgent / expired first)
  result.sort((a, b) => a.subInfo.remainingDays - b.subInfo.remainingDays);
  return result;
}

