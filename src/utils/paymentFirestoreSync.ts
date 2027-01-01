import {
  doc,
  getDoc,
  getDocFromServer,
  setDoc,
  serverTimestamp,
} from 'firebase/firestore';
import {
  GoogleAuthProvider,
  signInWithPopup,
  signInWithEmailAndPassword,
  User,
} from 'firebase/auth';
import {
  db,
  auth,
  BOOTSTRAP_ADMIN_EMAIL,
  handleFirestoreError,
  FirestoreOperationType,
} from '../firebase';
import type {
  PlatformPaymentSettings,
  PlatformSupportSettings,
  CustomSupportPaymentMethod,
  PlatformSetupServiceConfig,
} from '../types';

export interface FirebaseAdminCheckResult {
  authorized: boolean;
  user: User | null;
  reason?: 'not_signed_in' | 'email_not_verified' | 'not_admin';
  message?: string;
}

function clampStr(val: unknown, maxLen: number): string {
  const s = typeof val === 'string' ? val : val == null ? '' : String(val);
  return s.length > maxLen ? s.slice(0, maxLen) : s;
}

function cleanValidId(val: unknown, fallback: string): string {
  const raw = typeof val === 'string' ? val.trim() : '';
  const cleaned = raw.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 128);
  return cleaned.length > 0 ? cleaned : fallback;
}

function cleanCountriesList(arr: unknown): string[] {
  if (!Array.isArray(arr)) return [];
  return arr
    .filter((v): v is string => typeof v === 'string' && v.trim().length > 0)
    .slice(0, 250)
    .map((v) => clampStr(v.trim(), 200));
}

export function extractSettingsEpochMs(obj: any): number {
  if (!obj || typeof obj !== 'object') return 0;
  let maxTs = 0;

  const tryParse = (val: any) => {
    if (!val) return;
    if (typeof val === 'number' && Number.isFinite(val)) {
      if (val > maxTs) maxTs = val;
      return;
    }
    if (typeof val === 'string') {
      const parsed = Date.parse(val);
      if (Number.isFinite(parsed) && parsed > maxTs) {
        maxTs = parsed;
      }
      return;
    }
    if (typeof val === 'object') {
      if (typeof val.toMillis === 'function') {
        const ms = val.toMillis();
        if (Number.isFinite(ms) && ms > maxTs) maxTs = ms;
      } else if (typeof val.seconds === 'number') {
        const ms = val.seconds * 1000;
        if (Number.isFinite(ms) && ms > maxTs) maxTs = ms;
      }
    }
  };

  tryParse(obj.updatedAt);
  tryParse(obj.lastUpdated);
  tryParse(obj._updatedAt);
  return maxTs;
}

export function normalizeTimestampToIso(val: any, fallbackIso?: string): string {
  if (!val) return fallbackIso || new Date().toISOString();
  if (typeof val === 'string') {
    const parsed = Date.parse(val);
    return Number.isFinite(parsed) ? new Date(parsed).toISOString() : fallbackIso || new Date().toISOString();
  }
  if (typeof val === 'object') {
    if (typeof val.toDate === 'function') {
      return val.toDate().toISOString();
    }
    if (typeof val.seconds === 'number') {
      return new Date(val.seconds * 1000).toISOString();
    }
  }
  return fallbackIso || new Date().toISOString();
}

export async function verifyFirebaseAdminSession(): Promise<FirebaseAdminCheckResult> {
  const user = auth.currentUser;
  if (!user) {
    return {
      authorized: false,
      user: null,
      reason: 'not_signed_in',
      message: 'يلزم ربط وتأكيد حساب المسؤول العام في Firebase أولاً قبل حفظ التعديلات في قاعدة البيانات السحابية.',
    };
  }
  if (!user.emailVerified) {
    return {
      authorized: false,
      user,
      reason: 'email_not_verified',
      message: `البريد الإلكتروني (${user.email}) غير موثق في Firebase Auth.`,
    };
  }
  if (user.email === BOOTSTRAP_ADMIN_EMAIL) {
    return { authorized: true, user };
  }
  try {
    const adminSnap = await getDocFromServer(doc(db, 'admins', user.uid)).catch(() =>
      getDoc(doc(db, 'admins', user.uid))
    );
    if (adminSnap.exists()) {
      return { authorized: true, user };
    }
  } catch {
    // Not in /admins collection or cannot read
  }
  return {
    authorized: false,
    user,
    reason: 'not_admin',
    message: `الحساب الحالي (${user.email || user.uid}) لا يملك صلاحية المسؤول العام (Super Admin) في Firebase.`,
  };
}

export async function signInFirebaseAdminWithGoogle(): Promise<FirebaseAdminCheckResult> {
  const provider = new GoogleAuthProvider();
  provider.setCustomParameters({
    prompt: 'select_account',
    login_hint: BOOTSTRAP_ADMIN_EMAIL,
  });
  await signInWithPopup(auth, provider);
  return verifyFirebaseAdminSession();
}

export async function signInFirebaseAdminWithEmail(
  email: string,
  password: string
): Promise<FirebaseAdminCheckResult> {
  await signInWithEmailAndPassword(auth, email.trim(), password);
  return verifyFirebaseAdminSession();
}

export function sanitizeBankAccountForFirestore(bank: any, includeSupportMeta = true) {
  const out: Record<string, any> = {
    enabled: Boolean(bank?.enabled ?? true),
    accountHolder: clampStr(bank?.accountHolder ?? '', 300),
    bankName: clampStr(bank?.bankName ?? '', 300),
    rib: clampStr(bank?.rib ?? '', 160),
    iban: clampStr(bank?.iban ?? '', 160),
    additionalInstructions: clampStr(bank?.additionalInstructions ?? '', 2000),
  };
  if (includeSupportMeta) {
    if (bank?.countriesMode === 'specific' || bank?.countriesMode === 'all') {
      out.countriesMode = bank.countriesMode;
    }
    if (Array.isArray(bank?.allowedCountries)) {
      out.allowedCountries = cleanCountriesList(bank.allowedCountries);
    }
  }
  return out;
}

export function sanitizeCashPlusForFirestore(cp: any, includeSupportMeta = true) {
  const out: Record<string, any> = {
    enabled: Boolean(cp?.enabled ?? true),
    beneficiaryName: clampStr(cp?.beneficiaryName ?? '', 300),
    phone: clampStr(cp?.phone ?? '', 80),
    accountOrRef: clampStr(cp?.accountOrRef ?? '', 160),
    instructions: clampStr(cp?.instructions ?? '', 2000),
  };
  if (includeSupportMeta) {
    if (cp?.countriesMode === 'specific' || cp?.countriesMode === 'all') {
      out.countriesMode = cp.countriesMode;
    }
    if (Array.isArray(cp?.allowedCountries)) {
      out.allowedCountries = cleanCountriesList(cp.allowedCountries);
    }
    if (typeof cp?.qrCodeEnabled === 'boolean') {
      out.qrCodeEnabled = cp.qrCodeEnabled;
    }
    if (typeof cp?.qrCodeUrl === 'string') {
      out.qrCodeUrl = clampStr(cp.qrCodeUrl, 200000);
    }
    if (typeof cp?.qrCodeFileName === 'string') {
      out.qrCodeFileName = clampStr(cp.qrCodeFileName, 255);
    }
    if (typeof cp?.qrCodeInstructions === 'string') {
      out.qrCodeInstructions = clampStr(cp.qrCodeInstructions, 2000);
    }
  }
  return out;
}

export function sanitizeCreditCardForFirestore(cc: any, includeSupportMeta = true) {
  const out: Record<string, any> = {
    enabled: Boolean(cc?.enabled ?? true),
    gatewayName: clampStr(cc?.gatewayName ?? '', 300),
    instructions: clampStr(cc?.instructions ?? '', 2000),
  };
  if (typeof cc?.paymentUrl === 'string') {
    out.paymentUrl = clampStr(cc.paymentUrl, 2048);
  }
  if (includeSupportMeta) {
    if (cc?.countriesMode === 'specific' || cc?.countriesMode === 'all') {
      out.countriesMode = cc.countriesMode;
    }
    if (Array.isArray(cc?.allowedCountries)) {
      out.allowedCountries = cleanCountriesList(cc.allowedCountries);
    }
  }
  return out;
}

export function sanitizePayPalForFirestore(pp: any, includeSupportMeta = true) {
  // Strictly omit clientSecret / secret keys before Firestore persistence
  const out: Record<string, any> = {
    enabled: Boolean(pp?.enabled ?? true),
    email: clampStr(pp?.email ?? '', 254),
    instructions: clampStr(pp?.instructions ?? '', 2000),
  };
  if (typeof pp?.paymentUrl === 'string') {
    out.paymentUrl = clampStr(pp.paymentUrl, 2048);
  }
  if (typeof pp?.clientId === 'string') {
    out.clientId = clampStr(pp.clientId, 300);
  }
  if (pp?.mode === 'live' || pp?.mode === 'sandbox') {
    out.mode = pp.mode;
  }
  if (typeof pp?.isConnected === 'boolean') {
    out.isConnected = pp.isConnected;
  }
  if (includeSupportMeta) {
    if (pp?.countriesMode === 'specific' || pp?.countriesMode === 'all') {
      out.countriesMode = pp.countriesMode;
    }
    if (Array.isArray(pp?.allowedCountries)) {
      out.allowedCountries = cleanCountriesList(pp.allowedCountries);
    }
  }
  return out;
}

export function sanitizeCustomMethodsForFirestore(methods: unknown): Record<string, any>[] {
  if (!Array.isArray(methods)) return [];
  const allowedTypes = new Set(['bank', 'wallet', 'card', 'link', 'cash', 'other']);
  return methods
    .filter((m) => m && typeof m === 'object' && typeof (m as any).name === 'string' && (m as any).name.trim().length > 0)
    .slice(0, 30)
    .map((m: CustomSupportPaymentMethod, idx: number) => {
      const item: Record<string, any> = {
        id: cleanValidId(m.id, `cpm_${idx + 1}`),
        name: clampStr(m.name.trim(), 160),
        enabled: Boolean(m.enabled),
      };
      if (m.type && allowedTypes.has(m.type)) item.type = m.type;
      if (typeof m.icon === 'string' && m.icon) item.icon = clampStr(m.icon, 64);
      if (typeof m.accountName === 'string') item.accountName = clampStr(m.accountName, 200);
      if (typeof m.accountNumber === 'string') item.accountNumber = clampStr(m.accountNumber, 200);
      if (typeof m.paymentUrl === 'string') item.paymentUrl = clampStr(m.paymentUrl, 2048);
      if (typeof m.instructions === 'string') item.instructions = clampStr(m.instructions, 2000);
      if (typeof m.requiresReceipt === 'boolean') item.requiresReceipt = m.requiresReceipt;
      if (m.countriesMode === 'specific' || m.countriesMode === 'all') item.countriesMode = m.countriesMode;
      if (Array.isArray(m.allowedCountries)) item.allowedCountries = cleanCountriesList(m.allowedCountries);
      return item;
    });
}

function sanitizeSafeLogoUrlForFirestore(val: unknown): string {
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
    // reject non-http/https
  }
  return '';
}

function sanitizeHexColorForFirestore(val: unknown, fallback: string): string {
  if (typeof val !== 'string') return fallback;
  const trimmed = val.trim();
  return /^#[0-9a-fA-F]{6}$/.test(trimmed) ? trimmed.toLowerCase() : fallback;
}

export function sanitizeConfirmationPageForFirestore(cp: any): Record<string, any> {
  const src = cp && typeof cp === 'object' ? cp : {};
  const autoSecs = Number(src.autoRedirectSeconds);
  return {
    enabled: typeof src.enabled === 'boolean' ? src.enabled : true,
    title: clampStr((src.title || 'تم تأكيد نجاح عملية الدفع بنجاح').trim(), 240),
    subtitle: clampStr(
      (src.subtitle || 'تم التحقق رسمياً من معاملتك واعتمادها عبر الخادم وبوابة الدفع المعتمدة').trim(),
      400
    ),
    thankYouMessage: clampStr(
      (
        src.thankYouMessage ||
        'شكراً جزيلاً لثقتكم ومساهمتكم الكريمة في SYOMAX منصة العمل الجمعوي. تم تسجيل وتوثيق عمليتكم المالية بنجاح، ويسعدنا دائماً تقديم أفضل الخدمات لجمعيتكم والمجتمع.'
      ).trim(),
      2000
    ),
    detailsHeading: clampStr((src.detailsHeading || 'تفاصيل المعاملة المؤكدة').trim(), 160),
    footerNote: clampStr((src.footerNote || '').trim(), 500),
    returnButtonText: clampStr((src.returnButtonText || 'العودة إلى المنصة').trim(), 120),
    logoUrl: sanitizeSafeLogoUrlForFirestore(src.logoUrl),
    primaryColor: sanitizeHexColorForFirestore(src.primaryColor, '#059669'),
    backgroundColor: sanitizeHexColorForFirestore(src.backgroundColor, '#f8fafc'),
    cardColor: sanitizeHexColorForFirestore(src.cardColor, '#ffffff'),
    textColor: sanitizeHexColorForFirestore(src.textColor, '#0f172a'),
    showAmount: typeof src.showAmount === 'boolean' ? src.showAmount : true,
    showPaymentMethod: typeof src.showPaymentMethod === 'boolean' ? src.showPaymentMethod : true,
    showTransactionId: typeof src.showTransactionId === 'boolean' ? src.showTransactionId : true,
    autoRedirectEnabled: typeof src.autoRedirectEnabled === 'boolean' ? src.autoRedirectEnabled : false,
    autoRedirectSeconds: Number.isFinite(autoSecs) && autoSecs >= 3 && autoSecs <= 60 ? Math.round(autoSecs) : 8,
    updatedAt: clampStr(src.updatedAt || new Date().toISOString(), 64),
  };
}

export async function fetchFirestorePaymentSettingsDoc(
  forceServer = true
): Promise<Record<string, any> | null> {
  const docRef = doc(db, 'platform_payment_settings', 'main');
  try {
    const snap = forceServer
      ? await getDocFromServer(docRef).catch(() => getDoc(docRef))
      : await getDoc(docRef);
    if (!snap.exists()) return null;
    const raw = snap.data();
    return {
      ...raw,
      lastUpdated: normalizeTimestampToIso(raw.updatedAt, raw.lastUpdated),
    };
  } catch (err) {
    console.warn('[paymentFirestoreSync] fetchFirestorePaymentSettingsDoc notice:', err);
    return null;
  }
}

export async function fetchFirestoreSupportSettingsDoc(
  forceServer = true
): Promise<Record<string, any> | null> {
  const docRef = doc(db, 'platform_support_settings', 'main');
  try {
    const snap = forceServer
      ? await getDocFromServer(docRef).catch(() => getDoc(docRef))
      : await getDoc(docRef);
    if (!snap.exists()) return null;
    const raw = snap.data();
    return {
      ...raw,
      lastUpdated: normalizeTimestampToIso(raw.updatedAt, raw.lastUpdated),
    };
  } catch (err) {
    console.warn('[paymentFirestoreSync] fetchFirestoreSupportSettingsDoc notice:', err);
    return null;
  }
}

export async function fetchFirestoreSetupServiceConfigDoc(
  forceServer = true
): Promise<(Record<string, any> & { _isLegacyDefault?: boolean }) | null> {
  const docRef = doc(db, 'platform_setup_service', 'config');
  try {
    const snap = forceServer
      ? await getDocFromServer(docRef).catch(() => getDoc(docRef))
      : await getDoc(docRef);
    if (!snap.exists()) return null;
    const raw = snap.data();
    return {
      ...raw,
      updatedAt: normalizeTimestampToIso(raw.updatedAt, raw._updatedAt || raw.updatedAt),
    };
  } catch (err) {
    console.warn('[paymentFirestoreSync] fetchFirestoreSetupServiceConfigDoc notice:', err);
    return null;
  }
}

export async function writeSetupServiceConfigToFirestoreAndVerify(
  config: PlatformSetupServiceConfig,
  actorName: string
): Promise<{
  ok: boolean;
  requiresFirebaseAuth?: boolean;
  data?: Record<string, any>;
  error?: string;
}> {
  const adminCheck = await verifyFirebaseAdminSession();
  if (!adminCheck.authorized || !adminCheck.user) {
    return {
      ok: false,
      requiresFirebaseAuth: true,
      error: adminCheck.message,
    };
  }

  const docRef = doc(db, 'platform_setup_service', 'config');
  try {
    const existingSnap = await getDocFromServer(docRef).catch(() => getDoc(docRef));
    const existingData = existingSnap.exists() ? existingSnap.data() : null;
    const existingCreatedAt = existingData?.createdAt || null;
    const nextFeeMad = Math.max(0.01, Math.min(1000000, Math.round(Number(config.serviceFeeMad || 100) * 100) / 100));
    const nextVersion = Math.max(
      4,
      Number(config.version || 4),
      Number(existingData?.version || 0) + 1
    );
    const nowIso = new Date().toISOString();

    const cleanItems = Array.isArray(config.serviceItems)
      ? config.serviceItems
          .filter((item) => item && typeof item.title === 'string' && item.title.trim().length > 0)
          .slice(0, 30)
          .map((item, idx) => ({
            id: cleanValidId(item.id, `item_${idx + 1}`),
            title: clampStr(item.title.trim(), 300),
            description: clampStr((item.description || '').trim(), 2000),
          }))
      : [];

    const payload: Record<string, any> = {
      id: 'config',
      serviceFeeMad: nextFeeMad,
      currency: clampStr((config.currency || 'MAD').trim(), 10) || 'MAD',
      title: clampStr((config.title || 'سنقوم بإعداد منصة جمعيتك نيابة عنك').trim(), 300),
      introText: clampStr((config.introText || '').trim(), 2000),
      servicesHeading: clampStr((config.servicesHeading || 'تشمل خدمتنا:').trim(), 240),
      serviceItems: cleanItems,
      goalText: clampStr((config.goalText || '').trim(), 600),
      updatedBy: clampStr(actorName || config.updatedBy || adminCheck.user.displayName || 'الإدارة العامة للمنصة', 160),
      updatedByUid: cleanValidId(adminCheck.user.uid, 'admin'),
      version: nextVersion,
      _updatedAt: clampStr(nowIso, 64),
      createdAt: existingCreatedAt || serverTimestamp(),
      updatedAt: serverTimestamp(),
    };

    await setDoc(docRef, payload);

    const verifiedSnap = await getDocFromServer(docRef);
    if (!verifiedSnap.exists()) {
      return {
        ok: false,
        error: 'تعذر التحقق من حفظ تسعيرة خدمة إعداد المنصة على خادم Firebase.',
      };
    }

    const verifiedData = verifiedSnap.data();
    if (Number(verifiedData.serviceFeeMad) !== nextFeeMad) {
      return {
        ok: false,
        error: 'تمت الكتابة إلى Firebase لكن التحقق المباشر أظهر عدم تطابق مبلغ الخدمة المحفوظ.',
      };
    }

    return {
      ok: true,
      data: {
        ...verifiedData,
        updatedAt: normalizeTimestampToIso(verifiedData.updatedAt, verifiedData._updatedAt || nowIso),
      },
    };
  } catch (err) {
    const translated = handleFirestoreError(
      err,
      FirestoreOperationType.WRITE,
      'platform_setup_service/config'
    );
    return {
      ok: false,
      error: translated.message,
    };
  }
}

function isBankEqual(expected: any, actual: any): boolean {
  if (!actual || typeof actual !== 'object') return false;
  return (
    Boolean(expected.enabled) === Boolean(actual.enabled) &&
    String(expected.accountHolder ?? '') === String(actual.accountHolder ?? '') &&
    String(expected.bankName ?? '') === String(actual.bankName ?? '') &&
    String(expected.rib ?? '') === String(actual.rib ?? '') &&
    String(expected.iban ?? '') === String(actual.iban ?? '') &&
    String(expected.additionalInstructions ?? '') === String(actual.additionalInstructions ?? '')
  );
}

function isCashPlusEqual(expected: any, actual: any): boolean {
  if (!actual || typeof actual !== 'object') return false;
  return (
    Boolean(expected.enabled) === Boolean(actual.enabled) &&
    String(expected.beneficiaryName ?? '') === String(actual.beneficiaryName ?? '') &&
    String(expected.phone ?? '') === String(actual.phone ?? '') &&
    String(expected.accountOrRef ?? '') === String(actual.accountOrRef ?? '') &&
    String(expected.instructions ?? '') === String(actual.instructions ?? '')
  );
}

export async function writePaymentSettingsToFirestoreAndVerify(
  settings: PlatformPaymentSettings,
  actorName: string
): Promise<{
  ok: boolean;
  requiresFirebaseAuth?: boolean;
  data?: Record<string, any>;
  error?: string;
}> {
  const adminCheck = await verifyFirebaseAdminSession();
  if (!adminCheck.authorized || !adminCheck.user) {
    return {
      ok: false,
      requiresFirebaseAuth: true,
      error: adminCheck.message,
    };
  }

  const docRef = doc(db, 'platform_payment_settings', 'main');
  try {
    const existingSnap = await getDocFromServer(docRef).catch(() => getDoc(docRef));
    const existingData = existingSnap.exists() ? existingSnap.data() : null;
    const existingCreatedAt = existingData?.createdAt || null;
    const nextVersion = Math.max(1, Number(existingData?.version || 0) + 1);
    const nowIso = settings.lastUpdated || new Date().toISOString();

    const bankPayload = sanitizeBankAccountForFirestore(settings.bankAccount, true);
    const cihBankPayload = sanitizeBankAccountForFirestore(
      settings.cihBankAccount || {
        enabled: true,
        accountHolder: 'youssef rebbahi',
        bankName: 'سياش بنك (CIH Bank)',
        rib: '230590387709621103240016',
        iban: 'MA6423059038770621103240016',
        additionalInstructions: settings.bankAccount?.additionalInstructions || '',
        countriesMode: 'all',
        allowedCountries: [],
      },
      true
    );
    const cashPlusPayload = sanitizeCashPlusForFirestore(settings.cashPlus, true);
    const creditCardPayload = sanitizeCreditCardForFirestore(settings.creditCard, true);
    const paypalPayload = sanitizePayPalForFirestore(settings.paypal, true);

    const madFee = Number(settings.activationFeeMad) > 0 ? Math.min(1000000, Number(settings.activationFeeMad)) : 180;
    const usdFee = Number(settings.activationFeeUsd) > 0 ? Math.min(1000000, Number(settings.activationFeeUsd)) : 18;
    const adMad = Number(settings.adCreationFeeMad) > 0 ? Math.min(1000000, Number(settings.adCreationFeeMad)) : 199;
    const adUsd = Number(settings.adCreationFeeUsd) > 0 ? Math.min(1000000, Number(settings.adCreationFeeUsd)) : 20;
    const rate =
      Number(settings.exchangeRate) >= 0.1 && Number(settings.exchangeRate) <= 10000
        ? Number(settings.exchangeRate)
        : 10;

    const payload: Record<string, any> = {
      id: 'main',
      activationFeeMad: madFee,
      activationFeeUsd: usdFee,
      adCreationFeeMad: adMad,
      adCreationFeeUsd: adUsd,
      exchangeRate: rate,
      activationNoticeText: clampStr(settings.activationNoticeText || '', 2000),
      bankAccount: bankPayload,
      cihBankAccount: cihBankPayload,
      cashPlus: cashPlusPayload,
      creditCard: creditCardPayload,
      paypal: paypalPayload,
      _unifiedBankMigrationV3: true,
      lastUpdated: clampStr(nowIso, 64),
      updatedBy: clampStr(actorName || adminCheck.user.displayName || 'الإدارة العامة للمنصة', 160),
      updatedByUid: cleanValidId(adminCheck.user.uid, 'admin'),
      version: nextVersion,
      createdAt: existingCreatedAt || serverTimestamp(),
      updatedAt: serverTimestamp(),
    };

    await setDoc(docRef, payload);

    // Immediate read-back from Cloud Firestore server (bypass cache)
    const verifiedSnap = await getDocFromServer(docRef);
    if (!verifiedSnap.exists()) {
      return {
        ok: false,
        error: 'تعذر التحقق من وجود مستند إعدادات الدفع على خادم Firebase بعد الحفظ.',
      };
    }

    const verifiedData = verifiedSnap.data();
    if (
      !isBankEqual(bankPayload, verifiedData.bankAccount) ||
      !isBankEqual(cihBankPayload, verifiedData.cihBankAccount) ||
      !isCashPlusEqual(cashPlusPayload, verifiedData.cashPlus)
    ) {
      return {
        ok: false,
        error: 'تمت الكتابة إلى Firebase لكن التحقق المباشر من الخادم أظهر عدم تطابق البيانات المحفوظة.',
      };
    }

    return {
      ok: true,
      data: {
        ...verifiedData,
        lastUpdated: normalizeTimestampToIso(verifiedData.updatedAt, verifiedData.lastUpdated),
      },
    };
  } catch (err) {
    const translated = handleFirestoreError(
      err,
      FirestoreOperationType.WRITE,
      'platform_payment_settings/main'
    );
    return {
      ok: false,
      error: translated.message,
    };
  }
}

export async function writeSupportSettingsToFirestoreAndVerify(
  settings: PlatformSupportSettings,
  actorName: string
): Promise<{
  ok: boolean;
  requiresFirebaseAuth?: boolean;
  data?: Record<string, any>;
  error?: string;
}> {
  const adminCheck = await verifyFirebaseAdminSession();
  if (!adminCheck.authorized || !adminCheck.user) {
    return {
      ok: false,
      requiresFirebaseAuth: true,
      error: adminCheck.message,
    };
  }

  const docRef = doc(db, 'platform_support_settings', 'main');
  try {
    const existingSnap = await getDocFromServer(docRef).catch(() => getDoc(docRef));
    const existingData = existingSnap.exists() ? existingSnap.data() : null;
    const existingCreatedAt = existingData?.createdAt || null;
    const nextVersion = Math.max(1, Number(existingData?.version || 0) + 1);
    const nowIso = settings.lastUpdated || new Date().toISOString();

    const bankPayload = sanitizeBankAccountForFirestore(settings.bankAccount, true);
    const cihBankPayload = sanitizeBankAccountForFirestore(
      settings.cihBankAccount || {
        enabled: true,
        accountHolder: 'youssef rebbahi',
        bankName: 'سياش بنك (CIH Bank)',
        rib: '230590387709621103240016',
        iban: 'MA6423059038770621103240016',
        additionalInstructions: settings.bankAccount?.additionalInstructions || '',
        countriesMode: 'all',
        allowedCountries: [],
      },
      true
    );
    const cashPlusPayload = sanitizeCashPlusForFirestore(settings.cashPlus, true);
    const creditCardPayload = sanitizeCreditCardForFirestore(settings.creditCard, true);
    const paypalPayload = sanitizePayPalForFirestore(settings.paypal, true);
    const customMethodsPayload = sanitizeCustomMethodsForFirestore(settings.customMethods);
    const confirmationPagePayload = sanitizeConfirmationPageForFirestore(settings.confirmationPage);

    const cleanPresetList = (list: unknown, fallback: number[]) => {
      if (!Array.isArray(list) || list.length === 0) return fallback;
      const cleaned = list
        .map((n) => Number(n))
        .filter((n) => Number.isFinite(n) && n >= 0 && n <= 10000000)
        .slice(0, 50);
      return cleaned.length > 0 ? cleaned : fallback;
    };

    const payload: Record<string, any> = {
      id: 'main',
      enabled: true,
      title: 'دعم المنصة',
      presetAmountsMad: cleanPresetList(settings.presetAmountsMad, [100, 200, 300, 500, 1000]),
      presetAmountsUsd: cleanPresetList(settings.presetAmountsUsd, [10, 20, 30, 50, 100]),
      allowCustomAmount: Boolean(settings.allowCustomAmount ?? true),
      minCustomAmountMad: Math.max(0, Math.min(1000000, Number(settings.minCustomAmountMad ?? 50))),
      minCustomAmountUsd: Math.max(0, Math.min(1000000, Number(settings.minCustomAmountUsd ?? 5))),
      bankAccount: bankPayload,
      cihBankAccount: cihBankPayload,
      cashPlus: cashPlusPayload,
      creditCard: creditCardPayload,
      paypal: paypalPayload,
      customMethods: customMethodsPayload,
      confirmationPage: confirmationPagePayload,
      _unifiedBankMigrationV3: true,
      lastUpdated: clampStr(nowIso, 64),
      updatedBy: clampStr(actorName || adminCheck.user.displayName || 'الإدارة العامة للمنصة', 160),
      updatedByUid: cleanValidId(adminCheck.user.uid, 'admin'),
      version: nextVersion,
      createdAt: existingCreatedAt || serverTimestamp(),
      updatedAt: serverTimestamp(),
    };

    await setDoc(docRef, payload);

    // Immediate read-back from Cloud Firestore server (bypass cache)
    const verifiedSnap = await getDocFromServer(docRef);
    if (!verifiedSnap.exists()) {
      return {
        ok: false,
        error: 'تعذر التحقق من وجود مستند إعدادات دعم المنصة على خادم Firebase بعد الحفظ.',
      };
    }

    const verifiedData = verifiedSnap.data();
    if (
      !isBankEqual(bankPayload, verifiedData.bankAccount) ||
      !isBankEqual(cihBankPayload, verifiedData.cihBankAccount) ||
      !isCashPlusEqual(cashPlusPayload, verifiedData.cashPlus)
    ) {
      return {
        ok: false,
        error: 'تمت الكتابة إلى Firebase لكن التحقق المباشر من الخادم أظهر عدم تطابق معلومات الحساب البنكي أو Cash Plus.',
      };
    }

    return {
      ok: true,
      data: {
        ...verifiedData,
        lastUpdated: normalizeTimestampToIso(verifiedData.updatedAt, verifiedData.lastUpdated),
      },
    };
  } catch (err) {
    const translated = handleFirestoreError(
      err,
      FirestoreOperationType.WRITE,
      'platform_support_settings/main'
    );
    return {
      ok: false,
      error: translated.message,
    };
  }
}

const SECRET_KEYS = new Set([
  'passwordHash',
  'passwordSalt',
  'plainPassword',
  'password',
  'adminPin',
  'clientSecret',
  'apiKey',
  'apiSecret',
  'hostingerPassword',
  'isAdmin',
]);

function stripSecretsAndUndefined<T extends Record<string, any>>(input: T): Record<string, any> {
  const out: Record<string, any> = {};
  for (const [k, v] of Object.entries(input || {})) {
    if (SECRET_KEYS.has(k) || v === undefined) continue;
    out[k] = v;
  }
  return out;
}

export async function syncTenantPaymentToFirestore(
  payment: Record<string, any>
): Promise<boolean> {
  const user = auth.currentUser;
  if (!user || !user.emailVerified || !payment?.id || !payment?.tenantId) return false;
  const paymentId = cleanValidId(payment.id, '');
  const tenantId = cleanValidId(payment.tenantId, '');
  if (!paymentId || !tenantId) return false;

  const isPrivilegedStatus = payment.status !== 'pending';
  if (isPrivilegedStatus) {
    const adminCheck = await verifyFirebaseAdminSession();
    if (!adminCheck.authorized) return false;
  }

  try {
    const docRef = doc(db, 'tenant_payments', paymentId);
    const existingSnap = await getDocFromServer(docRef).catch(() => getDoc(docRef));
    const existingData = existingSnap.exists() ? existingSnap.data() : null;
    const nowIso = new Date().toISOString();

    const allowedKeys = [
      'id', 'tenantId', 'tenantName', 'tenantSlug', 'ownerUid', 'ownerId', 'ownerName', 'ownerPhone',
      'country', 'amount', 'currency', 'paidAmount', 'paidCurrency', 'type', 'paymentMethod',
      'receiptImageUrl', 'proofDocumentUrl', 'proofFileName', 'status', 'paymentVerified',
      'paymentVerifiedAt', 'paymentVerifiedBy', 'reviewedAt', 'reviewedBy', 'rejectionReason',
      'periodStart', 'periodEnd', 'monthsCount', 'adCampaignTitle', 'adCampaignRequestId',
      'adCampaignId', 'paypalOrderId', 'transactionId', 'transactionReference', 'mode',
      'adminNotes', 'statusHistory', 'submittedAt', '_updatedAt',
    ];

    const payload: Record<string, any> = {};
    for (const key of allowedKeys) {
      if (payment[key] !== undefined && !SECRET_KEYS.has(key)) {
        payload[key] = payment[key];
      }
    }
    payload.id = paymentId;
    payload.tenantId = tenantId;
    payload.ownerUid = existingData?.ownerUid || cleanValidId(user.uid, user.uid);
    payload.amount = Math.max(0.01, Number(payment.amount) || 1);
    payload.status = ['pending', 'verified', 'confirmed', 'approved', 'rejected'].includes(payment.status)
      ? payment.status
      : 'pending';
    payload._updatedAt = nowIso;
    payload.createdAt = existingData?.createdAt || serverTimestamp();
    payload.updatedAt = serverTimestamp();

    await setDoc(docRef, stripSecretsAndUndefined(payload));
    return true;
  } catch {
    return false;
  }
}

export async function syncSetupServiceRequestToFirestore(
  request: Record<string, any>
): Promise<boolean> {
  const user = auth.currentUser;
  if (!user || !user.emailVerified || !request?.id || !request?.tenantId) return false;
  const reqId = cleanValidId(request.id, '');
  const tenantId = cleanValidId(request.tenantId, '');
  if (!reqId || !tenantId) return false;

  const isPrivileged =
    request.paymentStatus === 'verified' ||
    request.paymentStatus === 'paid' ||
    request.paymentStatus === 'rejected' ||
    request.serviceStatus !== 'pending';
  if (isPrivileged) {
    const adminCheck = await verifyFirebaseAdminSession();
    if (!adminCheck.authorized) return false;
  }

  try {
    const docRef = doc(db, 'setup_service_requests', reqId);
    const existingSnap = await getDocFromServer(docRef).catch(() => getDoc(docRef));
    const existingData = existingSnap.exists() ? existingSnap.data() : null;
    const nowIso = new Date().toISOString();

    const allowedKeys = [
      'id', 'tenantId', 'tenantName', 'tenantSlug', 'tenantCity', 'tenantCountry',
      'ownerUid', 'ownerId', 'ownerName', 'ownerPhone', 'amount', 'currency',
      'paymentMethod', 'paymentMethodLabel', 'proofDocumentUrl', 'proofFileName',
      'transactionReference', 'paypalOrderId', 'transactionId', 'notes',
      'paymentStatus', 'serviceStatus', 'submittedAt', 'reviewedAt', 'reviewedBy',
      'rejectionReason', 'adminNotes', 'completedAt', '_updatedAt',
    ];

    const payload: Record<string, any> = {};
    for (const key of allowedKeys) {
      if (request[key] !== undefined && !SECRET_KEYS.has(key)) {
        payload[key] = request[key];
      }
    }
    payload.id = reqId;
    payload.tenantId = tenantId;
    payload.ownerUid = existingData?.ownerUid || cleanValidId(user.uid, user.uid);
    payload.amount = Math.max(0.01, Number(request.amount) || 100);
    payload.paymentStatus = ['pending', 'pending_review', 'verified', 'paid', 'rejected'].includes(request.paymentStatus)
      ? request.paymentStatus
      : 'pending';
    payload.serviceStatus = ['pending', 'in_progress', 'completed', 'cancelled'].includes(request.serviceStatus)
      ? request.serviceStatus
      : 'pending';
    payload._updatedAt = nowIso;
    payload.createdAt = existingData?.createdAt || serverTimestamp();
    payload.updatedAt = serverTimestamp();

    await setDoc(docRef, stripSecretsAndUndefined(payload));
    return true;
  } catch {
    return false;
  }
}

export async function syncAdCampaignRequestToFirestore(
  request: Record<string, any>
): Promise<boolean> {
  const user = auth.currentUser;
  if (!user || !user.emailVerified || !request?.id || !request?.tenantId) return false;
  const reqId = cleanValidId(request.id, '');
  const tenantId = cleanValidId(request.tenantId, '');
  if (!reqId || !tenantId) return false;

  const isPrivileged = request.status !== 'pending_payment' || request.paymentStatus !== 'unpaid';
  if (isPrivileged) {
    const adminCheck = await verifyFirebaseAdminSession();
    if (!adminCheck.authorized) return false;
  }

  try {
    const docRef = doc(db, 'ad_campaign_requests', reqId);
    const existingSnap = await getDocFromServer(docRef).catch(() => getDoc(docRef));
    const existingData = existingSnap.exists() ? existingSnap.data() : null;
    const nowIso = new Date().toISOString();

    const allowedKeys = [
      'id', 'tenantId', 'ownerUid', 'tenantName', 'tenantSlug', 'tenantLogoUrl',
      'tenantCity', 'tenantCountry', 'ownerId', 'ownerName', 'ownerPhone',
      'campaignTitle', 'campaignDescription', 'monthsCount', 'startDate', 'endDate',
      'requestedPriorityOrder', 'amount', 'currency', 'monthlyRate', 'status',
      'paymentStatus', 'paymentId', 'paymentMethod', 'paymentReference',
      'paypalOrderId', 'transactionId', 'paymentSubmittedAt', 'paymentAmount',
      'paymentCurrency', 'proofDocumentUrl', 'proofFileName', 'reviewedAt',
      'reviewedBy', 'approvedCampaignId', 'rejectionReason', '_updatedAt',
    ];

    const payload: Record<string, any> = {};
    for (const key of allowedKeys) {
      if (request[key] !== undefined && !SECRET_KEYS.has(key)) {
        payload[key] = request[key];
      }
    }
    payload.id = reqId;
    payload.tenantId = tenantId;
    payload.ownerUid = existingData?.ownerUid || cleanValidId(user.uid, user.uid);
    payload.campaignTitle = clampStr(request.campaignTitle || 'حملة إعلانية', 300);
    payload.monthsCount = Math.max(1, Math.min(36, Number(request.monthsCount) || 1));
    payload.amount = Math.max(0.01, Number(request.amount) || 1);
    payload.status = ['pending_payment', 'paid_pending_review', 'approved', 'rejected'].includes(request.status)
      ? request.status
      : 'pending_payment';
    payload.paymentStatus = ['unpaid', 'pending_verification', 'confirmed', 'failed'].includes(request.paymentStatus)
      ? request.paymentStatus
      : 'unpaid';
    payload._updatedAt = nowIso;
    payload.createdAt = existingData?.createdAt || serverTimestamp();
    payload.updatedAt = serverTimestamp();

    await setDoc(docRef, stripSecretsAndUndefined(payload));
    return true;
  } catch {
    return false;
  }
}

export async function syncTenantStatusToFirestore(
  tenant: Record<string, any>
): Promise<boolean> {
  const user = auth.currentUser;
  if (!user || !user.emailVerified || !tenant?.id) return false;
  const adminCheck = await verifyFirebaseAdminSession();
  if (!adminCheck.authorized) return false;

  const tenantId = cleanValidId(tenant.id, '');
  if (!tenantId) return false;

  try {
    const docRef = doc(db, 'tenants', tenantId);
    const existingSnap = await getDocFromServer(docRef).catch(() => getDoc(docRef));
    const existingData = existingSnap.exists() ? existingSnap.data() : null;
    const nowIso = new Date().toISOString();

    const allowedKeys = [
      'id', 'tenantId', 'ownerUid', 'name', 'slug', 'subdomain', 'status',
      'city', 'country', 'logo', 'logoUrl', 'banner', 'bannerImageUrl',
      'ownerId', 'ownerName', 'ownerPhone', 'paymentVerified', 'paymentVerifiedAt',
      'paymentVerifiedBy', 'subscriptionStartedAt', 'subscriptionExpiresAt',
      'lastRenewalPaymentId', 'lastRenewalDate', 'activationFeePaid',
      'activationFeeCurrency', 'activationFeeDate', 'isTemplate', '_updatedAt',
    ];

    const payload: Record<string, any> = {};
    for (const key of allowedKeys) {
      if (tenant[key] !== undefined && !SECRET_KEYS.has(key)) {
        payload[key] = tenant[key];
      }
    }
    payload.id = tenantId;
    payload.tenantId = tenantId;
    payload.ownerUid = existingData?.ownerUid || cleanValidId(user.uid, user.uid);
    payload.name = clampStr(tenant.name || existingData?.name || 'جمعية', 200);
    payload.status = ['active', 'pending', 'pending_activation', 'pending_subscription', 'suspended'].includes(tenant.status)
      ? tenant.status
      : 'pending_activation';
    payload._updatedAt = nowIso;
    payload.createdAt = existingData?.createdAt || serverTimestamp();
    payload.updatedAt = serverTimestamp();

    await setDoc(docRef, stripSecretsAndUndefined(payload));
    return true;
  } catch {
    return false;
  }
}

export interface PayPalGatewayFirestoreMetadata {
  mode: 'sandbox' | 'live';
  clientId: string;
  businessEmail: string;
  webhookId?: string;
  isConnected: boolean;
  sandboxPaypalTested?: boolean;
  sandboxCardTested?: boolean;
  livePaypalTested?: boolean;
  liveCardTested?: boolean;
  liveVerifiedAt?: string | null;
  lastTestedAt?: string | null;
  sandbox?: {
    clientId: string;
    businessEmail: string;
    webhookId?: string;
    isConnected: boolean;
    lastTestedAt?: string | null;
  };
  live?: {
    clientId: string;
    businessEmail: string;
    webhookId?: string;
    isConnected: boolean;
    lastTestedAt?: string | null;
  };
}

/**
 * Reads unified non-secret PayPal gateway metadata directly from Cloud Firestore.
 * Never reads or stores API Secrets or account passwords in Firestore.
 */
export async function fetchFirestorePayPalGatewayDoc(
  forceServer = true
): Promise<(PayPalGatewayFirestoreMetadata & { updatedAt?: string }) | null> {
  try {
    const gatewayRef = doc(db, 'platform_settings', 'paypal_gateway');
    const gatewaySnap = forceServer
      ? await getDocFromServer(gatewayRef).catch(() => getDoc(gatewayRef).catch(() => null))
      : await getDoc(gatewayRef).catch(() => null);
    if (gatewaySnap && gatewaySnap.exists()) {
      const raw = gatewaySnap.data();
      return {
        mode: raw.mode === 'sandbox' ? 'sandbox' : 'live',
        clientId: clampStr(raw.clientId || '', 300),
        businessEmail: clampStr(raw.businessEmail || '', 254),
        webhookId: clampStr(raw.webhookId || '', 120),
        isConnected: Boolean(raw.isConnected),
        sandboxPaypalTested: Boolean(raw.sandboxPaypalTested),
        sandboxCardTested: Boolean(raw.sandboxCardTested),
        livePaypalTested: Boolean(raw.livePaypalTested),
        liveCardTested: Boolean(raw.liveCardTested),
        liveVerifiedAt: typeof raw.liveVerifiedAt === 'string' ? raw.liveVerifiedAt : null,
        lastTestedAt: typeof raw.lastTestedAt === 'string' ? raw.lastTestedAt : null,
        sandbox: raw.sandbox && typeof raw.sandbox === 'object'
          ? {
              clientId: clampStr(raw.sandbox.clientId || '', 300),
              businessEmail: clampStr(raw.sandbox.businessEmail || '', 254),
              webhookId: clampStr(raw.sandbox.webhookId || '', 120),
              isConnected: Boolean(raw.sandbox.isConnected),
              lastTestedAt: typeof raw.sandbox.lastTestedAt === 'string' ? raw.sandbox.lastTestedAt : null,
            }
          : undefined,
        live: raw.live && typeof raw.live === 'object'
          ? {
              clientId: clampStr(raw.live.clientId || '', 300),
              businessEmail: clampStr(raw.live.businessEmail || '', 254),
              webhookId: clampStr(raw.live.webhookId || '', 120),
              isConnected: Boolean(raw.live.isConnected),
              lastTestedAt: typeof raw.live.lastTestedAt === 'string' ? raw.live.lastTestedAt : null,
            }
          : undefined,
        updatedAt: normalizeTimestampToIso(raw.updatedAt, raw._updatedAt),
      };
    }
  } catch {
    // Fall back to main payment/support settings documents readable by all verified users
  }

  const [payDoc, supDoc] = await Promise.all([
    fetchFirestorePaymentSettingsDoc(forceServer),
    fetchFirestoreSupportSettingsDoc(forceServer),
  ]);
  const chosen =
    extractSettingsEpochMs(supDoc) >= extractSettingsEpochMs(payDoc)
      ? supDoc || payDoc
      : payDoc || supDoc;
  if (!chosen?.paypal || typeof chosen.paypal !== 'object') return null;

  return {
    mode: chosen.paypal.mode === 'sandbox' ? 'sandbox' : 'live',
    clientId: clampStr(chosen.paypal.clientId || '', 300),
    businessEmail: clampStr(chosen.paypal.email || '', 254),
    isConnected: Boolean(chosen.paypal.isConnected),
    updatedAt: chosen.lastUpdated,
  };
}

/**
 * Persists strictly non-secret PayPal gateway metadata to Cloud Firestore as the permanent unified source:
 * 1. `platform_settings/paypal_gateway` (central gateway metadata)
 * 2. `platform_payment_settings/main` (activation, renewals, ad campaigns, setup service)
 * 3. `platform_support_settings/main` (platform support donations)
 * Strictly omits API Secrets / passwords and verifies read-back from Firestore server.
 */
export async function writePayPalGatewayMetadataToFirestoreAndVerify(
  meta: PayPalGatewayFirestoreMetadata,
  actorName: string
): Promise<{
  ok: boolean;
  requiresFirebaseAuth?: boolean;
  error?: string;
}> {
  const adminCheck = await verifyFirebaseAdminSession();
  if (!adminCheck.authorized || !adminCheck.user) {
    return {
      ok: false,
      requiresFirebaseAuth: true,
      error: adminCheck.message,
    };
  }

  const nowIso = new Date().toISOString();
  const cleanMode: 'sandbox' | 'live' = meta.mode === 'sandbox' ? 'sandbox' : 'live';
  const cleanClientId = clampStr(meta.clientId || '', 300).trim();
  const cleanEmail = clampStr(meta.businessEmail || '', 254).trim();
  const cleanWebhookId = clampStr(meta.webhookId || '', 120).trim();
  const cleanConnected = Boolean(meta.isConnected);

  try {
    // 1. Write platform_settings/paypal_gateway
    const gwRef = doc(db, 'platform_settings', 'paypal_gateway');
    const existingGw = await getDocFromServer(gwRef).catch(() => getDoc(gwRef).catch(() => null));
    const existingGwData = existingGw && existingGw.exists() ? existingGw.data() : null;

    const prevSandbox =
      existingGwData?.sandbox && typeof existingGwData.sandbox === 'object'
        ? existingGwData.sandbox
        : {};
    const prevLive =
      existingGwData?.live && typeof existingGwData.live === 'object'
        ? existingGwData.live
        : {};

    const mergedSandbox = {
      clientId: clampStr(
        meta.sandbox?.clientId ??
          (cleanMode === 'sandbox' ? cleanClientId : prevSandbox.clientId || ''),
        300
      ).trim(),
      businessEmail: clampStr(
        meta.sandbox?.businessEmail ??
          (cleanMode === 'sandbox' ? cleanEmail : prevSandbox.businessEmail || ''),
        254
      ).trim(),
      webhookId: clampStr(
        meta.sandbox?.webhookId ??
          (cleanMode === 'sandbox' ? cleanWebhookId : prevSandbox.webhookId || ''),
        120
      ).trim(),
      isConnected: Boolean(
        meta.sandbox?.isConnected ??
          (cleanMode === 'sandbox' ? cleanConnected : prevSandbox.isConnected ?? false)
      ),
      lastTestedAt:
        meta.sandbox?.lastTestedAt !== undefined
          ? meta.sandbox.lastTestedAt
            ? clampStr(meta.sandbox.lastTestedAt, 64)
            : null
          : cleanMode === 'sandbox' && meta.lastTestedAt
          ? clampStr(meta.lastTestedAt, 64)
          : typeof prevSandbox.lastTestedAt === 'string'
          ? clampStr(prevSandbox.lastTestedAt, 64)
          : null,
    };

    const mergedLive = {
      clientId: clampStr(
        meta.live?.clientId ??
          (cleanMode === 'live' ? cleanClientId : prevLive.clientId || ''),
        300
      ).trim(),
      businessEmail: clampStr(
        meta.live?.businessEmail ??
          (cleanMode === 'live' ? cleanEmail : prevLive.businessEmail || ''),
        254
      ).trim(),
      webhookId: clampStr(
        meta.live?.webhookId ??
          (cleanMode === 'live' ? cleanWebhookId : prevLive.webhookId || ''),
        120
      ).trim(),
      isConnected: Boolean(
        meta.live?.isConnected ??
          (cleanMode === 'live' ? cleanConnected : prevLive.isConnected ?? false)
      ),
      lastTestedAt:
        meta.live?.lastTestedAt !== undefined
          ? meta.live.lastTestedAt
            ? clampStr(meta.live.lastTestedAt, 64)
            : null
          : cleanMode === 'live' && meta.lastTestedAt
          ? clampStr(meta.lastTestedAt, 64)
          : typeof prevLive.lastTestedAt === 'string'
          ? clampStr(prevLive.lastTestedAt, 64)
          : null,
    };

    const gwPayload: Record<string, any> = {
      id: 'paypal_gateway',
      mode: cleanMode,
      clientId: cleanClientId,
      businessEmail: cleanEmail,
      webhookId: cleanWebhookId,
      isConnected: cleanConnected,
      sandboxPaypalTested: Boolean(meta.sandboxPaypalTested ?? existingGwData?.sandboxPaypalTested),
      sandboxCardTested: Boolean(meta.sandboxCardTested ?? existingGwData?.sandboxCardTested),
      livePaypalTested: Boolean(meta.livePaypalTested ?? existingGwData?.livePaypalTested),
      liveCardTested: Boolean(meta.liveCardTested ?? existingGwData?.liveCardTested),
      liveVerifiedAt: meta.liveVerifiedAt
        ? clampStr(meta.liveVerifiedAt, 64)
        : typeof existingGwData?.liveVerifiedAt === 'string'
        ? clampStr(existingGwData.liveVerifiedAt, 64)
        : null,
      lastTestedAt: meta.lastTestedAt
        ? clampStr(meta.lastTestedAt, 64)
        : typeof existingGwData?.lastTestedAt === 'string'
        ? clampStr(existingGwData.lastTestedAt, 64)
        : null,
      sandbox: mergedSandbox,
      live: mergedLive,
      updatedBy: clampStr(actorName || adminCheck.user.displayName || 'الإدارة العامة للمنصة', 160),
      updatedByUid: cleanValidId(adminCheck.user.uid, 'admin'),
      _updatedAt: nowIso,
      createdAt: existingGwData?.createdAt || serverTimestamp(),
      updatedAt: serverTimestamp(),
    };
    await setDoc(gwRef, stripSecretsAndUndefined(gwPayload));

    // 2. Sync non-secret paypal metadata into platform_payment_settings/main if it exists
    const payRef = doc(db, 'platform_payment_settings', 'main');
    const existingPay = await getDocFromServer(payRef).catch(() => getDoc(payRef).catch(() => null));
    if (existingPay && existingPay.exists()) {
      const prevPay = existingPay.data();
      const nextPayPal = sanitizePayPalForFirestore(
        {
          ...(prevPay.paypal || {}),
          enabled: true,
          clientId: cleanClientId,
          email: cleanEmail || prevPay.paypal?.email || '',
          mode: cleanMode,
          isConnected: cleanConnected,
        },
        true
      );
      await setDoc(
        payRef,
        stripSecretsAndUndefined({
          ...prevPay,
          id: 'main',
          paypal: nextPayPal,
          lastUpdated: nowIso,
          updatedBy: clampStr(actorName || adminCheck.user.displayName || 'الإدارة العامة للمنصة', 160),
          updatedByUid: cleanValidId(adminCheck.user.uid, 'admin'),
          version: Math.max(1, Number(prevPay.version || 0) + 1),
          createdAt: prevPay.createdAt || serverTimestamp(),
          updatedAt: serverTimestamp(),
        })
      );
    }

    // 3. Sync non-secret paypal metadata into platform_support_settings/main if it exists
    const supRef = doc(db, 'platform_support_settings', 'main');
    const existingSup = await getDocFromServer(supRef).catch(() => getDoc(supRef).catch(() => null));
    if (existingSup && existingSup.exists()) {
      const prevSup = existingSup.data();
      const nextSupPayPal = sanitizePayPalForFirestore(
        {
          ...(prevSup.paypal || {}),
          enabled: true,
          clientId: cleanClientId,
          email: cleanEmail || prevSup.paypal?.email || '',
          mode: cleanMode,
          isConnected: cleanConnected,
        },
        true
      );
      await setDoc(
        supRef,
        stripSecretsAndUndefined({
          ...prevSup,
          id: 'main',
          paypal: nextSupPayPal,
          lastUpdated: nowIso,
          updatedBy: clampStr(actorName || adminCheck.user.displayName || 'الإدارة العامة للمنصة', 160),
          updatedByUid: cleanValidId(adminCheck.user.uid, 'admin'),
          version: Math.max(1, Number(prevSup.version || 0) + 1),
          createdAt: prevSup.createdAt || serverTimestamp(),
          updatedAt: serverTimestamp(),
        })
      );
    }

    // Immediate read-back from Firestore server to verify durability
    const verifiedSnap = await getDocFromServer(gwRef);
    if (!verifiedSnap.exists()) {
      return {
        ok: false,
        error: 'تعذر التحقق من حفظ إعدادات PayPal في Firebase Firestore.',
      };
    }
    const verifiedData = verifiedSnap.data();
    if (String(verifiedData.clientId || '') !== cleanClientId || verifiedData.mode !== cleanMode) {
      return {
        ok: false,
        error: 'عدم تطابق بيانات PayPal المحفوظة بعد التحقق المباشر من Firebase.',
      };
    }

    return { ok: true };
  } catch (err) {
    const translated = handleFirestoreError(
      err,
      FirestoreOperationType.WRITE,
      'platform_settings/paypal_gateway'
    );
    return {
      ok: false,
      error: translated.message,
    };
  }
}


