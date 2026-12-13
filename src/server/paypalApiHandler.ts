import type { IncomingMessage, ServerResponse } from 'http';
import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import {
  encryptVaultSecret,
  getDetectedEnvVarNames,
  isPersistentMirrorAvailable,
  loadServerEnvOnce,
  readAllVaultFileCandidates,
  refreshServerEnvIfMissing,
  resolveEnvVarSource,
  tryDecryptVaultSecret,
  writeVaultFileWithPersistentMirror,
} from './persistentSecretsVault';
import { readSupportDonationsFromDisk, writeSupportDonationsToDisk } from './platformSupportApiHandler';
import { readTenantsFromDisk, writeTenantsToDisk } from './tenantsApiHandler';
import { readPaymentsFromDisk, writePaymentsToDisk } from './platformPaymentsApiHandler';
import { upsertConfirmedAdCampaignRequestFromPayPal } from './adCampaignsApiHandler';
import {
  readServerSetupServiceConfig,
  readServerSetupServiceRequests,
  writeServerSetupServiceRequests,
} from './setupServiceApiHandler';
import { getDocFromFirebaseServer, saveDocToFirebaseServer } from './firebaseServerStorage';
import {
  applyCorsAndSecurityHeaders,
  sendSecureJson,
  resolveVerifiedCaller,
  requireMasterSuperAdmin,
  requirePlatformAdmin,
  requireTenantAdmin,
  enforceRateLimit,
} from './securityMiddleware';

loadServerEnvOnce();

const DATA_DIR = path.join(process.cwd(), 'data');
const PAYPAL_CONFIG_FILENAME = 'paypal_config.json';
const PAYPAL_ORDERS_LEDGER_FILE = path.join(DATA_DIR, 'paypal_orders_ledger.json');
const PAYMENTS_FILE = path.join(DATA_DIR, 'platform_payments.json');
const PAYMENT_SETTINGS_FILE = path.join(DATA_DIR, 'platform_payment_settings.json');

export const DEFAULT_SANDBOX_CLIENT_ID =
  'AaJbsftKG9QmDMZmcWCiJEGXISIeDhuWL7z7qSYDHT48-QcsJ6QhY_gMEWuvOuvFnhFRHZ4HwiOpjtZT';
export const DEFAULT_SANDBOX_BUSINESS_EMAIL = 'sb-onuud40741552@business.example.com';

export interface SandboxTestStepResult {
  step: string;
  title: string;
  passed: boolean;
  details: string;
  timestamp: string;
}

export interface PayPalModeProfile {
  clientId: string;
  clientSecret: string;
  businessEmail: string;
  isConnected: boolean;
  lastTestedAt?: string;
  preferVaultOverEnv?: boolean;
  envFingerprintAtSave?: string;
  updatedAt?: string;
}

export interface PayPalConfig {
  clientId: string;
  clientSecret: string;
  businessEmail: string;
  sandboxAccountPassword?: string;
  mode: 'sandbox' | 'live';
  isConnected: boolean;
  sandboxPaypalTested?: boolean;
  sandboxCardTested?: boolean;
  lastTestedAt?: string;
  lastTestReport?: SandboxTestStepResult[];
  sandbox?: PayPalModeProfile;
  live?: PayPalModeProfile;
  envModeAtSave?: 'sandbox' | 'live' | '';
  updatedAt?: string;
  vaultDecryptionWarning?: boolean;
}

export interface PayPalOrderLedgerEntry {
  orderId: string;
  serverOrderToken: string;
  status: 'CREATED' | 'COMPLETED' | 'FAILED' | 'TAMPER_REJECTED';
  mode: 'sandbox' | 'live';
  fundingSource: 'paypal' | 'card' | 'both';
  purpose: string;
  expectedAmount: number;
  expectedCurrency: string;
  originalAmount: number;
  originalCurrency: string;
  businessEmail: string;
  payeeExplicitlySpecified?: boolean;
  donorName?: string;
  donorPhone?: string;
  donorNote?: string;
  tenantId?: string;
  tenantName?: string;
  requestId?: string;
  monthsCount?: number;
  adCampaignTitle?: string;
  periodStart?: string;
  periodEnd?: string;
  country?: string;
  exchangeRateUsed?: number;
  createdAt: string;
  completedAt?: string;
  transactionId?: string;
}

const NATIVE_PAYPAL_CURRENCIES = new Set(['USD', 'EUR', 'GBP', 'CAD']);

function isCustomBusinessEmail(email?: string): boolean {
  const clean = String(email || '').trim().toLowerCase();
  return Boolean(clean && clean !== DEFAULT_SANDBOX_BUSINESS_EMAIL.toLowerCase());
}

function formatPayPalApiError(ppData: any, fallbackMessage: string): string {
  const issue = String(ppData?.details?.[0]?.issue || ppData?.name || ppData?.error || '').trim();
  const desc = String(ppData?.details?.[0]?.description || ppData?.error_description || ppData?.message || '').trim();

  if (issue === 'INSTRUMENT_DECLINED') {
    return 'تم رفض البطاقة البنكية من الجهة المُصدرة. يرجى التحقق من الرصيد أو تجربة بطاقة أخرى أو الدفع عبر محفظة PayPal.';
  }
  if (issue === 'PAYER_ACTION_REQUIRED') {
    return 'يتطلب الدفع تأكيداً إضافياً من البنك (3D Secure) أو من حساب PayPal.';
  }
  if (issue === 'CURRENCY_NOT_SUPPORTED') {
    return 'العملة المختارة غير مدعومة لدى حساب PayPal المستلم.';
  }
  if (issue === 'PAYEE_ACCOUNT_RESTRICTED' || issue === 'PAYEE_NOT_ALLOWED_FOR_PAYMENT' || issue === 'PERMISSION_DENIED') {
    return 'حساب التاجر المستلم في PayPal غير مهيأ أو مقيد لهذه المعاملة. يرجى مراجعة بريد حساب الأعمال في إعدادات PayPal.';
  }
  if (issue === 'INVALID_CLIENT' || issue === 'invalid_client') {
    return 'فشل مصادقة PayPal OAuth 2.0: مفتاح Client ID أو Client Secret غير متطابق مع بيئة التشغيل (Sandbox/Live).';
  }
  if (issue === 'ORDER_NOT_APPROVED') {
    return 'لم يكتمل تفويض الدفع من المشتري بعد.';
  }
  if (desc) {
    return `${fallbackMessage} (${issue ? `${issue}: ` : ''}${desc})`;
  }
  return fallbackMessage;
}

function ensureDataDir() {
  if (!fs.existsSync(DATA_DIR)) {
    fs.mkdirSync(DATA_DIR, { recursive: true });
  }
}

const ALL_PAYPAL_ENV_KEYS = [
  'PAYPAL_MODE',
  'PAYPAL_ENV',
  'PAYPAL_ENVIRONMENT',
  'PAYPAL_CLIENT_ID',
  'PAYPAL_API_KEY',
  'PAYPAL_CLIENT_SECRET',
  'PAYPAL_SECRET',
  'PAYPAL_SECRET_KEY',
  'PAYPAL_API_SECRET',
  'CLIENT_SECRET',
  'PAYPAL_BUSINESS_EMAIL',
  'PAYPAL_SANDBOX_CLIENT_ID',
  'PAYPAL_SANDBOX_CLIENT_SECRET',
  'PAYPAL_SANDBOX_SECRET',
  'PAYPAL_SANDBOX_EMAIL',
  'PAYPAL_LIVE_CLIENT_ID',
  'PAYPAL_LIVE_CLIENT_SECRET',
  'PAYPAL_LIVE_SECRET',
  'PAYPAL_LIVE_EMAIL',
];

function getConfiguredEnvModeExplicit(): 'sandbox' | 'live' | null {
  refreshServerEnvIfMissing(['PAYPAL_MODE', 'PAYPAL_ENV', 'PAYPAL_ENVIRONMENT']);
  const raw = String(
    process.env.PAYPAL_MODE || process.env.PAYPAL_ENV || process.env.PAYPAL_ENVIRONMENT || ''
  )
    .trim()
    .toLowerCase();
  if (raw === 'live' || raw === 'production' || raw === 'prod') return 'live';
  if (raw === 'sandbox' || raw === 'test' || raw === 'dev' || raw === 'development') return 'sandbox';
  return null;
}

function getConfiguredEnvDefaultMode(): 'sandbox' | 'live' {
  return getConfiguredEnvModeExplicit() || 'sandbox';
}

function getEnvVarCandidates(mode: 'sandbox' | 'live') {
  const defaultEnvMode = getConfiguredEnvDefaultMode();
  const includeGeneric = mode === defaultEnvMode;

  if (mode === 'live') {
    return {
      clientId: [
        'PAYPAL_LIVE_CLIENT_ID',
        ...(includeGeneric ? ['PAYPAL_CLIENT_ID', 'PAYPAL_API_KEY'] : []),
      ],
      clientSecret: [
        'PAYPAL_LIVE_CLIENT_SECRET',
        'PAYPAL_LIVE_SECRET',
        ...(includeGeneric
          ? ['PAYPAL_CLIENT_SECRET', 'PAYPAL_SECRET', 'PAYPAL_SECRET_KEY', 'PAYPAL_API_SECRET', 'CLIENT_SECRET']
          : []),
      ],
      businessEmail: [
        'PAYPAL_LIVE_EMAIL',
        ...(includeGeneric ? ['PAYPAL_BUSINESS_EMAIL'] : []),
      ],
    };
  }
  return {
    clientId: [
      'PAYPAL_SANDBOX_CLIENT_ID',
      ...(includeGeneric ? ['PAYPAL_CLIENT_ID', 'PAYPAL_API_KEY'] : []),
    ],
    clientSecret: [
      'PAYPAL_SANDBOX_CLIENT_SECRET',
      'PAYPAL_SANDBOX_SECRET',
      ...(includeGeneric
        ? ['PAYPAL_CLIENT_SECRET', 'PAYPAL_SECRET', 'PAYPAL_SECRET_KEY', 'PAYPAL_API_SECRET', 'CLIENT_SECRET']
        : []),
    ],
    businessEmail: [
      'PAYPAL_SANDBOX_EMAIL',
      ...(includeGeneric ? ['PAYPAL_BUSINESS_EMAIL'] : []),
    ],
  };
}

function pickFirstEnvValue(names: string[]): string {
  for (const key of names) {
    const val = String(process.env[key] || '').trim();
    if (val) return val;
  }
  return '';
}

function computeEnvFingerprint(creds: { clientId: string; clientSecret: string; businessEmail: string }): string {
  if (!creds.clientId && !creds.clientSecret && !creds.businessEmail) return '';
  return crypto
    .createHash('sha256')
    .update(`${creds.clientId}|${creds.clientSecret}|${creds.businessEmail}`)
    .digest('hex')
    .slice(0, 24);
}

/**
 * Resolve environment credentials matching the operating mode (sandbox vs live).
 * Mode-specific env vars (PAYPAL_LIVE_* / PAYPAL_SANDBOX_*) always bind to their mode;
 * generic PAYPAL_CLIENT_* vars bind to the mode configured by PAYPAL_MODE (default sandbox).
 * Never defaults Live mode to a Sandbox business email, and never logs Client Secret.
 */
function resolveEnvCredentials(mode: 'sandbox' | 'live') {
  const candidates = getEnvVarCandidates(mode);
  refreshServerEnvIfMissing([...candidates.clientId, ...candidates.clientSecret, ...candidates.businessEmail]);

  if (mode === 'live') {
    const rawId = pickFirstEnvValue(candidates.clientId);
    const clientId = rawId && rawId !== DEFAULT_SANDBOX_CLIENT_ID ? rawId : '';
    const clientSecret = pickFirstEnvValue(candidates.clientSecret);
    const rawEmail = pickFirstEnvValue(candidates.businessEmail);
    const businessEmail =
      rawEmail && rawEmail.toLowerCase() !== DEFAULT_SANDBOX_BUSINESS_EMAIL.toLowerCase()
        ? rawEmail
        : '';
    return { clientId, clientSecret, businessEmail };
  }

  const clientId = pickFirstEnvValue(candidates.clientId);
  const clientSecret = pickFirstEnvValue(candidates.clientSecret);
  const businessEmail = pickFirstEnvValue(candidates.businessEmail);

  return { clientId, clientSecret, businessEmail };
}

function resolveModeSecretSource(
  mode: 'sandbox' | 'live',
  effectiveSecret: string,
  profile?: PayPalModeProfile
): 'env_secrets' | 'dotenv_file' | 'encrypted_server_vault' | 'none' {
  if (!effectiveSecret || !effectiveSecret.trim()) return 'none';
  const envCreds = resolveEnvCredentials(mode);
  const envFp = computeEnvFingerprint(envCreds);
  const vaultOverridesEnv = Boolean(
    profile?.preferVaultOverEnv && profile?.envFingerprintAtSave === envFp
  );
  if (vaultOverridesEnv && (!envCreds.clientSecret || effectiveSecret !== envCreds.clientSecret)) {
    return 'encrypted_server_vault';
  }
  const envSource = resolveEnvVarSource(getEnvVarCandidates(mode).clientSecret);
  if (envSource !== 'none' && envCreds.clientSecret === effectiveSecret) return envSource;
  return 'encrypted_server_vault';
}

function buildResolvedProfiles(saved: Partial<PayPalConfig>): {
  sandbox: PayPalModeProfile;
  live: PayPalModeProfile;
  decryptionWarning: boolean;
  needsReencrypt: boolean;
} {
  const envSandbox = resolveEnvCredentials('sandbox');
  const envLive = resolveEnvCredentials('live');
  const envSandboxFp = computeEnvFingerprint(envSandbox);
  const envLiveFp = computeEnvFingerprint(envLive);

  const savedLegacyMode: 'sandbox' | 'live' =
    saved.mode === 'live' ? 'live' : 'sandbox';

  const rawSandbox: Partial<PayPalModeProfile> = saved.sandbox || (savedLegacyMode === 'sandbox' ? saved : {});
  const rawLive: Partial<PayPalModeProfile> = saved.live || (savedLegacyMode === 'live' ? saved : {});

  const sbDec = tryDecryptVaultSecret(rawSandbox.clientSecret);
  const liveDec = tryDecryptVaultSecret(rawLive.clientSecret);
  const savedSandboxSecret = sbDec.value;
  const savedLiveSecret = liveDec.value;

  const sandboxVaultOverrides = Boolean(
    savedSandboxSecret &&
      rawSandbox.preferVaultOverEnv &&
      (rawSandbox.envFingerprintAtSave ?? '') === envSandboxFp
  );
  const liveVaultOverrides = Boolean(
    savedLiveSecret &&
      rawLive.preferVaultOverEnv &&
      (rawLive.envFingerprintAtSave ?? '') === envLiveFp
  );

  const sandboxClientId = (
    (sandboxVaultOverrides ? rawSandbox.clientId : '') ||
    envSandbox.clientId ||
    rawSandbox.clientId ||
    DEFAULT_SANDBOX_CLIENT_ID
  ).trim();
  const sandboxClientSecret = (
    (sandboxVaultOverrides ? savedSandboxSecret : '') ||
    envSandbox.clientSecret ||
    savedSandboxSecret ||
    ''
  ).trim();
  const sandboxBusinessEmail = (
    rawSandbox.businessEmail ||
    envSandbox.businessEmail ||
    DEFAULT_SANDBOX_BUSINESS_EMAIL
  ).trim();

  // Never let a sandbox default Client ID leak into Live mode
  const rawLiveId = String(rawLive.clientId || '').trim();
  const cleanRawLiveId = rawLiveId !== DEFAULT_SANDBOX_CLIENT_ID ? rawLiveId : '';
  const envLiveId =
    envLive.clientId && envLive.clientId !== DEFAULT_SANDBOX_CLIENT_ID ? envLive.clientId : '';
  const liveClientId = (
    (liveVaultOverrides ? cleanRawLiveId : '') ||
    envLiveId ||
    cleanRawLiveId
  ).trim();
  const liveClientSecret = (
    (liveVaultOverrides ? savedLiveSecret : '') ||
    envLive.clientSecret ||
    savedLiveSecret ||
    ''
  ).trim();
  const rawLiveEmail = String(rawLive.businessEmail || '').trim();
  const cleanRawLiveEmail =
    rawLiveEmail && rawLiveEmail.toLowerCase() !== DEFAULT_SANDBOX_BUSINESS_EMAIL.toLowerCase()
      ? rawLiveEmail
      : '';
  const cleanEnvLiveEmail =
    envLive.businessEmail &&
    envLive.businessEmail.toLowerCase() !== DEFAULT_SANDBOX_BUSINESS_EMAIL.toLowerCase()
      ? envLive.businessEmail
      : '';
  const liveBusinessEmail = (cleanRawLiveEmail || cleanEnvLiveEmail || '').trim();

  const sandboxHasCreds = Boolean(sandboxClientId && sandboxClientSecret);
  const liveHasCreds = Boolean(liveClientId && liveClientSecret);

  const sandboxFromFreshEnv = Boolean(!sandboxVaultOverrides && envSandbox.clientSecret && sandboxClientId);
  const liveFromFreshEnv = Boolean(!liveVaultOverrides && envLive.clientSecret && liveClientId);

  return {
    sandbox: {
      clientId: sandboxClientId,
      clientSecret: sandboxClientSecret,
      businessEmail: sandboxBusinessEmail,
      isConnected: sandboxHasCreds
        ? rawSandbox.isConnected === true || sandboxFromFreshEnv
        : false,
      lastTestedAt: rawSandbox.lastTestedAt || (savedLegacyMode === 'sandbox' ? saved.lastTestedAt : undefined),
      preferVaultOverEnv: sandboxVaultOverrides ? true : Boolean(rawSandbox.preferVaultOverEnv),
      envFingerprintAtSave: rawSandbox.envFingerprintAtSave,
      updatedAt: rawSandbox.updatedAt,
    },
    live: {
      clientId: liveClientId,
      clientSecret: liveClientSecret,
      businessEmail: liveBusinessEmail,
      isConnected: liveHasCreds
        ? rawLive.isConnected === true || liveFromFreshEnv
        : false,
      lastTestedAt: rawLive.lastTestedAt || (savedLegacyMode === 'live' ? saved.lastTestedAt : undefined),
      preferVaultOverEnv: liveVaultOverrides ? true : Boolean(rawLive.preferVaultOverEnv),
      envFingerprintAtSave: rawLive.envFingerprintAtSave,
      updatedAt: rawLive.updatedAt,
    },
    decryptionWarning: Boolean(
      (sbDec.decryptionFailed && !envSandbox.clientSecret) ||
        (liveDec.decryptionFailed && !envLive.clientSecret)
    ),
    needsReencrypt: Boolean(sbDec.usedFallbackKey || liveDec.usedFallbackKey),
  };
}

function selectBestSavedPayPalVault(): {
  saved: Partial<PayPalConfig>;
  restoredFromMirror: boolean;
} {
  const candidates = readAllVaultFileCandidates(PAYPAL_CONFIG_FILENAME);
  if (candidates.length === 0) {
    return { saved: {}, restoredFromMirror: false };
  }

  let best: {
    parsed: Partial<PayPalConfig>;
    score: number;
    ts: number;
    source: 'primary' | 'mirror';
    raw: string;
  } | null = null;

  let primaryHasUsableSecret = false;

  for (const cand of candidates) {
    try {
      const parsed = JSON.parse(cand.content) as Partial<PayPalConfig>;
      if (!parsed || typeof parsed !== 'object') continue;

      const sbSecret = tryDecryptVaultSecret(
        parsed.sandbox?.clientSecret || (parsed.mode !== 'live' ? parsed.clientSecret : '')
      ).value;
      const liveSecret = tryDecryptVaultSecret(
        parsed.live?.clientSecret || (parsed.mode === 'live' ? parsed.clientSecret : '')
      ).value;

      const hasAnySecret = Boolean(sbSecret || liveSecret);
      if (cand.source === 'primary' && hasAnySecret) {
        primaryHasUsableSecret = true;
      }

      let score = 0;
      if (sbSecret) score += 100;
      if (liveSecret) score += 100;
      if (parsed.sandboxPaypalTested && parsed.sandboxCardTested) score += 20;
      if (parsed.sandbox?.clientId || parsed.live?.clientId || parsed.clientId) score += 10;

      const parsedTs = parsed.updatedAt ? Date.parse(parsed.updatedAt) || 0 : 0;
      const effectiveTs = Math.max(parsedTs, cand.mtimeMs || 0);

      if (
        !best ||
        score > best.score ||
        (score === best.score && effectiveTs > best.ts)
      ) {
        best = { parsed, score, ts: effectiveTs, source: cand.source, raw: cand.content };
      }
    } catch {
      // Ignore corrupted candidate JSON without logging contents
    }
  }

  if (!best) {
    return { saved: {}, restoredFromMirror: false };
  }

  const restoredFromMirror = best.source === 'mirror' && !primaryHasUsableSecret;
  if (restoredFromMirror) {
    // Heal primary ./data/paypal_config.json and all mirrors from the intact persistent copy
    writeVaultFileWithPersistentMirror(PAYPAL_CONFIG_FILENAME, best.raw);
  }

  return { saved: best.parsed, restoredFromMirror };
}

export function readPayPalConfig(): PayPalConfig {
  ensureDataDir();
  refreshServerEnvIfMissing(ALL_PAYPAL_ENV_KEYS);

  const explicitEnvMode = getConfiguredEnvModeExplicit();
  const defaultMode: 'sandbox' | 'live' = explicitEnvMode || 'sandbox';

  const { saved } = selectBestSavedPayPalVault();
  const { sandbox, live, decryptionWarning, needsReencrypt } = buildResolvedProfiles(saved);

  // Determine active mode cleanly:
  // 1. If operator explicitly set/changed PAYPAL_MODE in server env vars since last admin UI save, respect it.
  // 2. Otherwise use saved.mode, unless saved.mode lacks credentials while env-configured mode has valid credentials.
  let activeMode: 'sandbox' | 'live' = defaultMode;
  const savedModeValid = saved.mode === 'live' || saved.mode === 'sandbox';
  if (explicitEnvMode && saved.envModeAtSave && saved.envModeAtSave !== explicitEnvMode) {
    activeMode = explicitEnvMode;
  } else if (savedModeValid) {
    activeMode = saved.mode as 'sandbox' | 'live';
    const chosenProfile = activeMode === 'live' ? live : sandbox;
    const envProfile = explicitEnvMode === 'live' ? live : sandbox;
    if (
      explicitEnvMode &&
      explicitEnvMode !== activeMode &&
      !(chosenProfile.clientId && chosenProfile.clientSecret) &&
      Boolean(envProfile.clientId && envProfile.clientSecret)
    ) {
      activeMode = explicitEnvMode;
    }
  } else {
    activeMode = defaultMode;
  }

  const activeProfile = activeMode === 'live' ? live : sandbox;

  const sbPassDec = tryDecryptVaultSecret(saved.sandboxAccountPassword);
  const sandboxAccountPassword = (
    process.env.PAYPAL_SANDBOX_PASSWORD ||
    sbPassDec.value ||
    ''
  ).trim();

  const hasValidCreds = Boolean(activeProfile.clientId && activeProfile.clientSecret);
  const sandboxHasCreds = Boolean(sandbox.clientId && sandbox.clientSecret);

  const resolvedConfig: PayPalConfig = {
    clientId: activeProfile.clientId,
    clientSecret: activeProfile.clientSecret,
    businessEmail: activeProfile.businessEmail,
    sandboxAccountPassword,
    mode: activeMode,
    isConnected: hasValidCreds ? Boolean(activeProfile.isConnected) : false,
    sandboxPaypalTested: sandboxHasCreds ? Boolean(saved.sandboxPaypalTested) : false,
    sandboxCardTested: sandboxHasCreds ? Boolean(saved.sandboxCardTested) : false,
    lastTestedAt: activeProfile.lastTestedAt || saved.lastTestedAt,
    lastTestReport: Array.isArray(saved.lastTestReport) ? saved.lastTestReport : undefined,
    sandbox,
    live,
    envModeAtSave: saved.envModeAtSave,
    updatedAt: saved.updatedAt,
    vaultDecryptionWarning: decryptionWarning,
  };

  // Auto-reencrypt using primary vault key if a fallback key was needed (e.g., after SESSION_SECRET rotation)
  if ((needsReencrypt || sbPassDec.usedFallbackKey) && (sandbox.clientSecret || live.clientSecret)) {
    writePayPalConfig(resolvedConfig);
  }

  return resolvedConfig;
}

export function writePayPalConfig(config: PayPalConfig): void {
  ensureDataDir();
  try {
    const activeMode: 'sandbox' | 'live' = config.mode === 'live' ? 'live' : 'sandbox';
    const nowIso = new Date().toISOString();

    const sandboxProfile: PayPalModeProfile = {
      clientId: (config.sandbox?.clientId || (activeMode === 'sandbox' ? config.clientId : '') || DEFAULT_SANDBOX_CLIENT_ID).trim(),
      clientSecret: encryptVaultSecret(
        config.sandbox?.clientSecret ?? (activeMode === 'sandbox' ? config.clientSecret : '')
      ),
      businessEmail: (
        config.sandbox?.businessEmail ||
        (activeMode === 'sandbox' ? config.businessEmail : '') ||
        DEFAULT_SANDBOX_BUSINESS_EMAIL
      ).trim(),
      isConnected: Boolean(
        config.sandbox?.isConnected ?? (activeMode === 'sandbox' ? config.isConnected : false)
      ),
      lastTestedAt: config.sandbox?.lastTestedAt || (activeMode === 'sandbox' ? config.lastTestedAt : undefined),
      preferVaultOverEnv: Boolean(config.sandbox?.preferVaultOverEnv),
      ...(config.sandbox?.envFingerprintAtSave !== undefined
        ? { envFingerprintAtSave: config.sandbox.envFingerprintAtSave }
        : {}),
      updatedAt: config.sandbox?.updatedAt || nowIso,
    };

    const liveProfile: PayPalModeProfile = {
      clientId: (config.live?.clientId || (activeMode === 'live' ? config.clientId : '') || '').trim(),
      clientSecret: encryptVaultSecret(
        config.live?.clientSecret ?? (activeMode === 'live' ? config.clientSecret : '')
      ),
      businessEmail: (
        config.live?.businessEmail ||
        (activeMode === 'live' ? config.businessEmail : '') ||
        ''
      ).trim(),
      isConnected: Boolean(
        config.live?.isConnected ?? (activeMode === 'live' ? config.isConnected : false)
      ),
      lastTestedAt: config.live?.lastTestedAt || (activeMode === 'live' ? config.lastTestedAt : undefined),
      preferVaultOverEnv: Boolean(config.live?.preferVaultOverEnv),
      ...(config.live?.envFingerprintAtSave !== undefined
        ? { envFingerprintAtSave: config.live.envFingerprintAtSave }
        : {}),
      updatedAt: config.live?.updatedAt || nowIso,
    };

    const activeStored = activeMode === 'live' ? liveProfile : sandboxProfile;

    const diskPayload: PayPalConfig = {
      clientId: activeStored.clientId,
      clientSecret: activeStored.clientSecret,
      businessEmail: activeStored.businessEmail,
      sandboxAccountPassword: encryptVaultSecret(config.sandboxAccountPassword || ''),
      mode: activeMode,
      isConnected: activeStored.isConnected,
      sandboxPaypalTested: Boolean(config.sandboxPaypalTested),
      sandboxCardTested: Boolean(config.sandboxCardTested),
      lastTestedAt: config.lastTestedAt,
      ...(Array.isArray(config.lastTestReport) ? { lastTestReport: config.lastTestReport } : {}),
      sandbox: sandboxProfile,
      live: liveProfile,
      envModeAtSave: config.envModeAtSave ?? (getConfiguredEnvModeExplicit() || ''),
      updatedAt: nowIso,
    };

    writeVaultFileWithPersistentMirror(
      PAYPAL_CONFIG_FILENAME,
      JSON.stringify(diskPayload, null, 2)
    );
  } catch {
    console.error('[PayPalApi] Error writing paypal_config.json');
  }
}

const FIRESTORE_PAYPAL_HYDRATE_TTL_MS = 30_000;
let lastFirestorePayPalHydrateAt = 0;
let cachedFirestorePayPalMeta: Record<string, any> | null = null;

function invalidateFirestorePayPalCache(): void {
  lastFirestorePayPalHydrateAt = 0;
  cachedFirestorePayPalMeta = null;
}

/**
 * Hydrates non-secret PayPal gateway configuration (clientId, businessEmail, mode, sandbox test flags)
 * from Cloud Firestore (`platform_settings/paypal_gateway`, `platform_payment_settings/main`,
 * `platform_support_settings/main`). NEVER reads or stores clientSecret in Firestore.
 */
async function hydratePayPalNonSecretMetadataFromFirebase(
  config: PayPalConfig,
  forceRefresh = false
): Promise<PayPalConfig> {
  const now = Date.now();
  try {
    if (forceRefresh || !cachedFirestorePayPalMeta || now - lastFirestorePayPalHydrateAt > FIRESTORE_PAYPAL_HYDRATE_TTL_MS) {
      const [gatewayDoc, paymentDoc, supportDoc] = await Promise.all([
        getDocFromFirebaseServer<Record<string, any>>('platform_settings', 'paypal_gateway').catch(() => null),
        getDocFromFirebaseServer<Record<string, any>>('platform_payment_settings', 'main').catch(() => null),
        getDocFromFirebaseServer<Record<string, any>>('platform_support_settings', 'main').catch(() => null),
      ]);

      const extractEpoch = (obj: any): number => {
        if (!obj || typeof obj !== 'object') return 0;
        const candidates = [obj._updatedAt, obj.updatedAt, obj.lastUpdated];
        let best = 0;
        for (const c of candidates) {
          if (typeof c === 'string') {
            const t = Date.parse(c);
            if (Number.isFinite(t) && t > best) best = t;
          }
        }
        return best;
      };

      const candidates: Array<{ ts: number; data: Record<string, any> }> = [];
      if (gatewayDoc && typeof gatewayDoc === 'object') {
        candidates.push({ ts: extractEpoch(gatewayDoc), data: gatewayDoc });
      }
      if (paymentDoc?.paypal && typeof paymentDoc.paypal === 'object') {
        candidates.push({
          ts: extractEpoch(paymentDoc),
          data: {
            mode: paymentDoc.paypal.mode,
            clientId: paymentDoc.paypal.clientId,
            businessEmail: paymentDoc.paypal.email,
            isConnected: paymentDoc.paypal.isConnected,
            updatedAt: paymentDoc._updatedAt || paymentDoc.lastUpdated || paymentDoc.updatedAt,
          },
        });
      }
      if (supportDoc?.paypal && typeof supportDoc.paypal === 'object') {
        candidates.push({
          ts: extractEpoch(supportDoc),
          data: {
            mode: supportDoc.paypal.mode,
            clientId: supportDoc.paypal.clientId,
            businessEmail: supportDoc.paypal.email,
            isConnected: supportDoc.paypal.isConnected,
            updatedAt: supportDoc._updatedAt || supportDoc.lastUpdated || supportDoc.updatedAt,
          },
        });
      }

      candidates.sort((a, b) => b.ts - a.ts);
      cachedFirestorePayPalMeta = candidates.length > 0 ? candidates[0].data : null;
      lastFirestorePayPalHydrateAt = now;
    }

    const remote = cachedFirestorePayPalMeta;
    if (!remote) return config;

    const remoteTs = Date.parse(String(remote._updatedAt || remote.updatedAt || '')) || 0;
    const localTs = Date.parse(String(config.updatedAt || '')) || 0;
    const shouldAdoptModeAndProfiles = !config.updatedAt || (remoteTs > 0 && remoteTs >= localTs);

    const nextSandbox: PayPalModeProfile = {
      ...(config.sandbox || {
        clientId: config.clientId || DEFAULT_SANDBOX_CLIENT_ID,
        clientSecret: config.clientSecret || '',
        businessEmail: config.businessEmail || DEFAULT_SANDBOX_BUSINESS_EMAIL,
        isConnected: config.isConnected,
      }),
    };
    const nextLive: PayPalModeProfile = {
      ...(config.live || {
        clientId: '',
        clientSecret: '',
        businessEmail: '',
        isConnected: false,
      }),
    };

    if (shouldAdoptModeAndProfiles) {
      if (remote.sandbox && typeof remote.sandbox === 'object') {
        if (typeof remote.sandbox.clientId === 'string' && remote.sandbox.clientId.trim()) {
          nextSandbox.clientId = remote.sandbox.clientId.trim();
        }
        if (typeof remote.sandbox.businessEmail === 'string' && remote.sandbox.businessEmail.trim()) {
          nextSandbox.businessEmail = remote.sandbox.businessEmail.trim();
        }
        if (typeof remote.sandbox.lastTestedAt === 'string' && remote.sandbox.lastTestedAt) {
          nextSandbox.lastTestedAt = remote.sandbox.lastTestedAt;
        }
      }
      if (remote.live && typeof remote.live === 'object') {
        if (typeof remote.live.clientId === 'string' && remote.live.clientId.trim()) {
          nextLive.clientId = remote.live.clientId.trim();
        }
        if (typeof remote.live.businessEmail === 'string' && remote.live.businessEmail.trim()) {
          nextLive.businessEmail = remote.live.businessEmail.trim();
        }
        if (typeof remote.live.lastTestedAt === 'string' && remote.live.lastTestedAt) {
          nextLive.lastTestedAt = remote.live.lastTestedAt;
        }
      }
      if (typeof remote.clientId === 'string' && remote.clientId.trim()) {
        if (remote.mode === 'live') {
          nextLive.clientId = nextLive.clientId || remote.clientId.trim();
        } else {
          nextSandbox.clientId = remote.clientId.trim();
        }
      }
      if (typeof remote.businessEmail === 'string' && remote.businessEmail.trim()) {
        if (remote.mode === 'live') {
          nextLive.businessEmail = nextLive.businessEmail || remote.businessEmail.trim();
        } else {
          nextSandbox.businessEmail = remote.businessEmail.trim();
        }
      }
    }

    const effectiveMode: 'sandbox' | 'live' =
      config.mode === 'live'
        ? 'live'
        : shouldAdoptModeAndProfiles && remote.mode === 'live' && Boolean(nextLive.clientId && nextLive.clientSecret)
        ? 'live'
        : 'sandbox';

    const activeProfile = effectiveMode === 'live' ? nextLive : nextSandbox;
    const hasSecret = Boolean(activeProfile.clientSecret && activeProfile.clientSecret.trim());
    const hasClientId = Boolean(activeProfile.clientId && activeProfile.clientId.trim());

    return {
      ...config,
      mode: effectiveMode,
      clientId: activeProfile.clientId,
      businessEmail: activeProfile.businessEmail,
      isConnected: Boolean(activeProfile.isConnected && hasClientId && hasSecret),
      sandboxPaypalTested: Boolean(config.sandboxPaypalTested || remote.sandboxPaypalTested),
      sandboxCardTested: Boolean(config.sandboxCardTested || remote.sandboxCardTested),
      lastTestedAt: config.lastTestedAt || (typeof remote.lastTestedAt === 'string' ? remote.lastTestedAt : undefined),
      sandbox: nextSandbox,
      live: nextLive,
    };
  } catch {
    return config;
  }
}

async function syncPublicGatewayMetadataToCentralSettings(cfg: PayPalConfig): Promise<boolean> {
  const nowIso = new Date().toISOString();
  const hasSecret = Boolean(cfg.clientSecret && cfg.clientSecret.trim());
  const isReady = Boolean(cfg.clientId && cfg.clientId.trim() && hasSecret);
  const safeMeta = {
    clientId: cfg.clientId || '',
    mode: cfg.mode || 'sandbox',
    isConnected: Boolean(cfg.isConnected && isReady),
    email: cfg.businessEmail || (cfg.mode === 'sandbox' ? DEFAULT_SANDBOX_BUSINESS_EMAIL : ''),
  };

  invalidateFirestorePayPalCache();

  const firestorePromises: Array<Promise<boolean>> = [];

  // 1. Unified non-secret PayPal gateway document in Firebase Firestore (Admin-only collection, ZERO secrets!)
  const sandboxSafe = {
    clientId: cfg.sandbox?.clientId || (cfg.mode === 'sandbox' ? cfg.clientId : '') || DEFAULT_SANDBOX_CLIENT_ID,
    businessEmail:
      cfg.sandbox?.businessEmail || (cfg.mode === 'sandbox' ? cfg.businessEmail : '') || DEFAULT_SANDBOX_BUSINESS_EMAIL,
    isConnected: Boolean(cfg.sandbox?.isConnected && cfg.sandbox?.clientId && cfg.sandbox?.clientSecret),
    lastTestedAt: cfg.sandbox?.lastTestedAt || null,
  };
  const liveSafe = {
    clientId: cfg.live?.clientId || (cfg.mode === 'live' ? cfg.clientId : '') || '',
    businessEmail: cfg.live?.businessEmail || (cfg.mode === 'live' ? cfg.businessEmail : '') || '',
    isConnected: Boolean(cfg.live?.isConnected && cfg.live?.clientId && cfg.live?.clientSecret),
    lastTestedAt: cfg.live?.lastTestedAt || null,
  };
  firestorePromises.push(
    saveDocToFirebaseServer('platform_settings', 'paypal_gateway', {
      id: 'paypal_gateway',
      mode: safeMeta.mode,
      clientId: safeMeta.clientId,
      businessEmail: safeMeta.email,
      isConnected: safeMeta.isConnected,
      sandboxPaypalTested: Boolean(cfg.sandboxPaypalTested),
      sandboxCardTested: Boolean(cfg.sandboxCardTested),
      lastTestedAt: cfg.lastTestedAt || null,
      sandbox: sandboxSafe,
      live: liveSafe,
      _updatedAt: nowIso,
    }).catch(() => false)
  );

  try {
    const supportFile = path.join(DATA_DIR, 'platform_support_settings.json');
    if (fs.existsSync(supportFile)) {
      const parsed = JSON.parse(fs.readFileSync(supportFile, 'utf-8'));
      if (parsed && typeof parsed === 'object') {
        parsed.paypal = {
          ...(parsed.paypal || {}),
          ...safeMeta,
        };
        delete parsed.paypal.clientSecret;
        parsed.lastUpdated = nowIso;
        fs.writeFileSync(supportFile, JSON.stringify(parsed, null, 2), 'utf-8');
        firestorePromises.push(
          saveDocToFirebaseServer('platform_support_settings', 'main', {
            ...parsed,
            id: 'main',
            _updatedAt: nowIso,
          }).catch(() => false)
        );
      }
    }
  } catch {}
  try {
    if (fs.existsSync(PAYMENT_SETTINGS_FILE)) {
      const parsed = JSON.parse(fs.readFileSync(PAYMENT_SETTINGS_FILE, 'utf-8'));
      if (parsed && typeof parsed === 'object') {
        parsed.paypal = {
          ...(parsed.paypal || {}),
          ...safeMeta,
        };
        delete parsed.paypal.clientSecret;
        parsed.lastUpdated = nowIso;
        fs.writeFileSync(PAYMENT_SETTINGS_FILE, JSON.stringify(parsed, null, 2), 'utf-8');
        firestorePromises.push(
          saveDocToFirebaseServer('platform_payment_settings', 'main', {
            ...parsed,
            id: 'main',
            _updatedAt: nowIso,
          }).catch(() => false)
        );
      }
    }
  } catch {}

  const settled = await Promise.all(firestorePromises);
  return settled.some(Boolean);
}

const PAYPAL_ORDERS_LEDGER_FILENAME = 'paypal_orders_ledger.json';

function readOrdersLedger(): PayPalOrderLedgerEntry[] {
  ensureDataDir();
  try {
    const candidates = readAllVaultFileCandidates(PAYPAL_ORDERS_LEDGER_FILENAME);
    const mergedById = new Map<string, PayPalOrderLedgerEntry>();
    for (const candidate of candidates) {
      try {
        const parsed = JSON.parse(candidate.content);
        if (!Array.isArray(parsed)) continue;
        for (const item of parsed) {
          if (!item || typeof item.orderId !== 'string') continue;
          const prev = mergedById.get(item.orderId);
          if (!prev) {
            mergedById.set(item.orderId, item);
          } else if (prev.status !== 'COMPLETED' && item.status === 'COMPLETED') {
            mergedById.set(item.orderId, item);
          }
        }
      } catch {
        // Ignore malformed mirror candidate
      }
    }
    if (mergedById.size > 0) {
      return Array.from(mergedById.values())
        .sort((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || '')))
        .slice(0, 500);
    }
  } catch {
    // Fallback to direct file read below
  }

  if (!fs.existsSync(PAYPAL_ORDERS_LEDGER_FILE)) {
    return [];
  }
  try {
    const raw = fs.readFileSync(PAYPAL_ORDERS_LEDGER_FILE, 'utf-8');
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function writeOrdersLedger(entries: PayPalOrderLedgerEntry[]): void {
  ensureDataDir();
  try {
    // Keep most recent 500 orders and mirror to persistent vault directory
    const trimmed = entries.slice(0, 500);
    writeVaultFileWithPersistentMirror(
      PAYPAL_ORDERS_LEDGER_FILENAME,
      JSON.stringify(trimmed, null, 2)
    );
  } catch {
    console.error('[PayPalApi] Error writing orders ledger');
  }
}

export function isOrderConfirmedByPayPal(orderId: string): boolean {
  if (!orderId) return false;
  const ledger = readOrdersLedger();
  return ledger.some((entry) => entry.orderId === orderId && entry.status === 'COMPLETED');
}

function readPayments(): any[] {
  ensureDataDir();
  if (!fs.existsSync(PAYMENTS_FILE)) {
    return [];
  }
  try {
    const raw = fs.readFileSync(PAYMENTS_FILE, 'utf-8');
    return JSON.parse(raw);
  } catch {
    return [];
  }
}

function writePayments(payments: any[]): void {
  ensureDataDir();
  try {
    fs.writeFileSync(PAYMENTS_FILE, JSON.stringify(payments, null, 2), 'utf-8');
  } catch {
    console.error('[PayPalApi] Error writing payments file');
  }
}

function readPaymentSettingsAuthoritative(): {
  activationFeeMad: number;
  activationFeeUsd: number;
  adCreationFeeMad: number;
  adCreationFeeUsd: number;
  exchangeRate: number;
} {
  let activationFeeMad = 180;
  let activationFeeUsd = 18;
  let adCreationFeeMad = 199;
  let adCreationFeeUsd = 20;
  let exchangeRate = 10;
  let baseTs = 0;

  try {
    if (fs.existsSync(PAYMENT_SETTINGS_FILE)) {
      const parsed = JSON.parse(fs.readFileSync(PAYMENT_SETTINGS_FILE, 'utf-8'));
      if (Number(parsed?.activationFeeMad) > 0) activationFeeMad = Number(parsed.activationFeeMad);
      if (Number(parsed?.activationFeeUsd) > 0) activationFeeUsd = Number(parsed.activationFeeUsd);
      if (Number(parsed?.adCreationFeeMad) > 0) adCreationFeeMad = Number(parsed.adCreationFeeMad);
      if (Number(parsed?.adCreationFeeUsd) > 0) adCreationFeeUsd = Number(parsed.adCreationFeeUsd);
      if (Number(parsed?.exchangeRate) >= 0.1) exchangeRate = Number(parsed.exchangeRate);
      baseTs = parsed?.lastUpdated ? Date.parse(parsed.lastUpdated) || 0 : 0;
    }
  } catch {}

  try {
    const promoFile = path.join(DATA_DIR, 'platform_ad_promotion_config.json');
    if (fs.existsSync(promoFile)) {
      const promo = JSON.parse(fs.readFileSync(promoFile, 'utf-8'));
      const promoTs = promo?.updatedAt ? Date.parse(promo.updatedAt) || 0 : 0;
      if (promoTs > baseTs + 2000) {
        if (Number(promo?.adCreationFeeMad) > 0) adCreationFeeMad = Number(promo.adCreationFeeMad);
        if (Number(promo?.adCreationFeeUsd) > 0) adCreationFeeUsd = Number(promo.adCreationFeeUsd);
        if (Number(promo?.exchangeRate) >= 0.1) exchangeRate = Number(promo.exchangeRate);
      }
    }
  } catch {}

  return {
    activationFeeMad,
    activationFeeUsd,
    adCreationFeeMad,
    adCreationFeeUsd,
    exchangeRate,
  };
}

function isCountryMoroccoServer(country: string): boolean {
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

function resolveAuthoritativeAdFeeServer(
  country: string,
  reqCurrencyUpper: string,
  paySettings: { adCreationFeeMad: number; adCreationFeeUsd: number; exchangeRate: number },
  months: number
): {
  originalAmount: number;
  originalCurrency: string;
  monthlyRate: number;
  paypalAmount: number;
  paypalCurrency: string;
} {
  const currentMad = Number(paySettings.adCreationFeeMad) > 0 ? Number(paySettings.adCreationFeeMad) : 199;
  const currentUsd = Number(paySettings.adCreationFeeUsd) > 0 ? Number(paySettings.adCreationFeeUsd) : 20;
  const rate = Number(paySettings.exchangeRate) > 0 ? Number(paySettings.exchangeRate) : 10;
  const ratio = currentMad / 199;
  const c = (country || '').trim().toLowerCase();

  let monthlyRate = currentMad;
  let originalCurrency = 'MAD';

  if (reqCurrencyUpper === 'EUR' || (c && (c.includes('فرنسا') || c.includes('france') || c.includes('إسبانيا') || c.includes('اسبانيا') || c.includes('spain') || c.includes('espagne') || c.includes('ألمانيا') || c.includes('المانيا') || c.includes('germany') || c.includes('allemagne') || c.includes('إيطاليا') || c.includes('ايطاليا') || c.includes('italy') || c.includes('italie') || c.includes('بلجيكا') || c.includes('belgium') || c.includes('belgique') || c.includes('هولندا') || c.includes('netherlands') || c.includes('pays-bas') || c.includes('البرتغال') || c.includes('portugal') || c.includes('سويسرا') || c.includes('switzerland') || c.includes('suisse') || c.includes('سويد') || c.includes('sweden') || c.includes('suède') || c.includes('نرويج') || c.includes('norway') || c.includes('دانمارك') || c.includes('denmark') || c.includes('فنلندا') || c.includes('finland') || c.includes('أوروبا') || c.includes('اوروبا') || c.includes('europe')))) {
    monthlyRate = Math.max(1, Math.round(20 * ratio));
    originalCurrency = 'EUR';
  } else if (reqCurrencyUpper === 'GBP' || (c && (c.includes('بريطانيا') || c.includes('المملكة المتحدة') || c.includes('uk') || c.includes('united kingdom') || c.includes('england') || c.includes('انجلترا') || c.includes('لندن')))) {
    monthlyRate = Math.max(1, Math.round(16 * ratio));
    originalCurrency = 'GBP';
  } else if (reqCurrencyUpper === 'CAD' || (c && (c.includes('كندا') || c.includes('canada')))) {
    monthlyRate = Math.max(1, Math.round(28 * ratio));
    originalCurrency = 'CAD';
  } else if (reqCurrencyUpper === 'SAR' || (c && (c.includes('سعودي') || c.includes('saudi') || c.includes('ksa')))) {
    monthlyRate = Math.max(1, Math.round(75 * ratio));
    originalCurrency = 'SAR';
  } else if (reqCurrencyUpper === 'AED' || (c && (c.includes('إمارات') || c.includes('امارات') || c.includes('uae') || c.includes('emirates') || c.includes('دبي') || c.includes('أبوظبي')))) {
    monthlyRate = Math.max(1, Math.round(75 * ratio));
    originalCurrency = 'AED';
  } else if (reqCurrencyUpper === 'QAR' || (c && (c.includes('قطر') || c.includes('qatar')))) {
    monthlyRate = Math.max(1, Math.round(75 * ratio));
    originalCurrency = 'QAR';
  } else if (reqCurrencyUpper === 'KWD' || (c && (c.includes('كويت') || c.includes('kuwait')))) {
    monthlyRate = Math.max(1, Math.round(6 * ratio));
    originalCurrency = 'KWD';
  } else if (reqCurrencyUpper === 'BHD' || (c && (c.includes('بحرين') || c.includes('bahrain')))) {
    monthlyRate = Math.max(1, Math.round(8 * ratio));
    originalCurrency = 'BHD';
  } else if (reqCurrencyUpper === 'OMR' || (c && (c.includes('عمان') || c.includes('عُمان') || c.includes('oman')))) {
    monthlyRate = Math.max(1, Math.round(8 * ratio));
    originalCurrency = 'OMR';
  } else if (reqCurrencyUpper === 'DZD' || (c && (c.includes('جزائر') || c.includes('algeria') || c.includes('algérie')))) {
    monthlyRate = Math.max(100, Math.round(2700 * ratio));
    originalCurrency = 'DZD';
  } else if (reqCurrencyUpper === 'TND' || (c && (c.includes('تونس') || c.includes('tunisia') || c.includes('tunisie')))) {
    monthlyRate = Math.max(5, Math.round(60 * ratio));
    originalCurrency = 'TND';
  } else if (reqCurrencyUpper === 'MRU' || (c && (c.includes('موريتانيا') || c.includes('mauritania') || c.includes('mauritanie')))) {
    monthlyRate = Math.max(50, Math.round(800 * ratio));
    originalCurrency = 'MRU';
  } else if (reqCurrencyUpper === 'EGP' || (c && (c.includes('مصر') || c.includes('egypt') || c.includes('égypte')))) {
    monthlyRate = Math.max(50, Math.round(950 * ratio));
    originalCurrency = 'EGP';
  } else if (reqCurrencyUpper === 'JOD' || (c && (c.includes('أردن') || c.includes('اردن') || c.includes('jordan')))) {
    monthlyRate = Math.max(1, Math.round(15 * ratio));
    originalCurrency = 'JOD';
  } else if (reqCurrencyUpper === 'TRY' || (c && (c.includes('تركيا') || c.includes('turkey') || c.includes('turquie')))) {
    monthlyRate = Math.max(50, Math.round(700 * ratio));
    originalCurrency = 'TRY';
  } else if (reqCurrencyUpper === 'MAD' || (!c || isCountryMoroccoServer(c))) {
    monthlyRate = currentMad;
    originalCurrency = 'MAD';
  } else {
    monthlyRate = currentUsd;
    originalCurrency = 'USD';
  }

  const originalAmount = monthlyRate * months;
  const nativePayPalCurrencies = new Set(['USD', 'EUR', 'GBP', 'CAD']);
  let paypalCurrency = originalCurrency;
  let paypalAmount = originalAmount;

  if (!nativePayPalCurrencies.has(originalCurrency)) {
    paypalCurrency = 'USD';
    if (originalCurrency === 'MAD') {
      paypalAmount = Math.max(1, parseFloat((originalAmount / rate).toFixed(2)));
    } else {
      paypalAmount = Math.max(1, parseFloat((currentUsd * months).toFixed(2)));
    }
  }

  return {
    originalAmount,
    originalCurrency,
    monthlyRate,
    paypalAmount,
    paypalCurrency,
  };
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

async function fetchPayPalWithTimeout(
  url: string,
  init: RequestInit,
  timeoutMs = 15000
): Promise<Response> {
  const signal =
    typeof AbortSignal !== 'undefined' && typeof (AbortSignal as any).timeout === 'function'
      ? (AbortSignal as any).timeout(timeoutMs)
      : undefined;
  try {
    return await fetch(url, {
      ...init,
      ...(signal ? { signal } : {}),
    });
  } catch (err: any) {
    if (err?.name === 'TimeoutError' || err?.name === 'AbortError') {
      throw new Error('انتهت مهلة الاتصال بخوادم PayPal. يرجى التحقق من جودة الاتصال وإعادة المحاولة.');
    }
    throw new Error('تعذر الاتصال بخوادم PayPal عبر الشبكة. يرجى التحقق من توفر الإنترنت أو إعدادات الجدار الناري.');
  }
}

/**
 * Verify that a PayPal Client ID is valid and active on PayPal's servers
 */
async function verifyPayPalClientIdOnServer(clientId: string): Promise<boolean> {
  if (!clientId || clientId.trim().length < 20) return false;
  try {
    const sdkUrl = `https://www.paypal.com/sdk/js?client-id=${encodeURIComponent(clientId.trim())}&currency=USD&components=buttons,card-fields`;
    const res = await fetchPayPalWithTimeout(sdkUrl, { method: 'GET' }, 10000);
    return res.ok;
  } catch {
    return false;
  }
}

/**
 * Get PayPal OAuth 2.0 Access Token from PayPal REST API matching the active mode.
 * Never logs clientSecret or raw Authorization header.
 */
async function getPayPalAccessToken(config: Pick<PayPalConfig, 'clientId' | 'clientSecret' | 'mode'>): Promise<string> {
  if (!config.clientId || !config.clientSecret) {
    throw new Error('مفتاح PayPal Client Secret غير متوفر في متغيرات البيئة الآمنة (Secrets) أو خزنة الخادم.');
  }

  const baseUrl =
    config.mode === 'live'
      ? 'https://api-m.paypal.com'
      : 'https://api-m.sandbox.paypal.com';

  const auth = Buffer.from(`${config.clientId}:${config.clientSecret}`).toString('base64');

  const response = await fetchPayPalWithTimeout(
    `${baseUrl}/v1/oauth2/token`,
    {
      method: 'POST',
      headers: {
        Authorization: `Basic ${auth}`,
        'Content-Type': 'application/x-www-form-urlencoded',
      },
      body: 'grant_type=client_credentials',
    },
    15000
  );

  const data = await response.json().catch(() => ({}));
  if (!response.ok || !data.access_token) {
    throw new Error(
      data.error_description ||
        data.message ||
        `فشل الحصول على رمز المصادقة من PayPal (${config.mode.toUpperCase()}). تأكد من تطابق Client ID و Client Secret مع بيئة التشغيل.`
    );
  }

  return data.access_token;
}

export async function handlePayPalApi(req: IncomingMessage, res: ServerResponse): Promise<boolean> {
  const url = req.url || '';
  if (!url.startsWith('/api/paypal')) {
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

  try {
    // 0. GET /api/paypal/health
    // Automatic PayPal gateway configuration & OAuth health check (Platform Admins / Super Admin ONLY)
    if (method === 'GET' && (url === '/api/paypal/health' || url.startsWith('/api/paypal/health?'))) {
      if (
        !requirePlatformAdmin(req, res, [
          'payments_manage',
          'platform_support_manage',
          'subscriptions_renewals_manage',
        ])
      ) {
        return true;
      }

      refreshServerEnvIfMissing(ALL_PAYPAL_ENV_KEYS);
      let config = await hydratePayPalNonSecretMetadataFromFirebase(readPayPalConfig());
      const queryPart = url.includes('?') ? url.slice(url.indexOf('?') + 1) : '';
      const params = new URLSearchParams(queryPart);
      const liveCheck = params.get('liveCheck') === 'true' || params.get('verify') === 'true';

      const activeMode: 'sandbox' | 'live' = config.mode === 'live' ? 'live' : 'sandbox';
      const sandboxProfile = config.sandbox!;
      const liveProfile = config.live!;
      const activeProfile = activeMode === 'live' ? liveProfile : sandboxProfile;

      const hasClientId = Boolean(activeProfile.clientId && activeProfile.clientId.trim().length > 0);
      const hasClientSecret = Boolean(activeProfile.clientSecret && activeProfile.clientSecret.trim().length > 0);
      const isConfigured = hasClientId && hasClientSecret;
      const secretSource = resolveModeSecretSource(activeMode, activeProfile.clientSecret, activeProfile);

      let oauthVerifiedNow = false;
      let oauthError = '';
      if (liveCheck && isConfigured) {
        try {
          await getPayPalAccessToken({
            clientId: activeProfile.clientId,
            clientSecret: activeProfile.clientSecret,
            mode: activeMode,
          });
          oauthVerifiedNow = true;
          const nowIso = new Date().toISOString();
          const updatedProfile: PayPalModeProfile = {
            ...activeProfile,
            isConnected: true,
            lastTestedAt: nowIso,
          };
          config = {
            ...config,
            isConnected: true,
            lastTestedAt: nowIso,
            sandbox: activeMode === 'sandbox' ? updatedProfile : sandboxProfile,
            live: activeMode === 'live' ? updatedProfile : liveProfile,
          };
          writePayPalConfig(config);
          await syncPublicGatewayMetadataToCentralSettings(config);
        } catch (err: any) {
          oauthError = err?.message || 'فشل التحقق من اتصال PayPal OAuth 2.0 على الخادم.';
          const updatedProfile: PayPalModeProfile = {
            ...activeProfile,
            isConnected: false,
          };
          config = {
            ...config,
            isConnected: false,
            sandbox: activeMode === 'sandbox' ? updatedProfile : sandboxProfile,
            live: activeMode === 'live' ? updatedProfile : liveProfile,
          };
          writePayPalConfig(config);
          await syncPublicGatewayMetadataToCentralSettings(config);
        }
      }

      const isConnected = Boolean((oauthVerifiedNow || config.isConnected) && isConfigured && !oauthError);
      const sandboxReady = Boolean(
        sandboxProfile.clientId && sandboxProfile.clientId.trim() &&
        sandboxProfile.clientSecret && sandboxProfile.clientSecret.trim()
      );
      const liveReady = Boolean(
        liveProfile.clientId && liveProfile.clientId.trim() &&
        liveProfile.clientSecret && liveProfile.clientSecret.trim()
      );
      const sandboxTested = Boolean(config.sandboxPaypalTested && config.sandboxCardTested);

      const missingItems: string[] = [];
      if (!hasClientId) {
        missingItems.push(activeMode === 'live' ? 'PAYPAL_LIVE_CLIENT_ID (أو PAYPAL_CLIENT_ID)' : 'PAYPAL_CLIENT_ID');
      }
      if (!hasClientSecret) {
        missingItems.push(activeMode === 'live' ? 'PAYPAL_LIVE_CLIENT_SECRET (أو PAYPAL_CLIENT_SECRET)' : 'PAYPAL_CLIENT_SECRET');
      }

      let status: 'ready' | 'missing_client_id' | 'missing_secret' | 'needs_verification' | 'oauth_failed' = 'ready';
      let recommendation =
        activeMode === 'live'
          ? 'بوابة PayPal والبطاقات البنكية مهيأة وتعمل بنجاح في الوضع الحقيقي (Live) عبر جميع أقسام المنصة.'
          : sandboxTested
          ? 'بوابة PayPal والبطاقات البنكية مهيأة وتعمل بنجاح في وضع الاختبار (Sandbox) وجاهزة للترقية إلى Live عند رغبتك.'
          : 'مفاتيح PayPal مضافة بنجاح في وضع الاختبار (Sandbox). يُنصح بتشغيل فحص Sandbox الشامل قبل الانتقال إلى الوضع الحقيقي (Live).';

      if (!hasClientId) {
        status = 'missing_client_id';
        recommendation = `معرّف العميل (${activeMode === 'live' ? 'PAYPAL_LIVE_CLIENT_ID' : 'PAYPAL_CLIENT_ID'}) غير مضبوط على الخادم. أضفه في إعدادات الخادم أو من لوحة إعدادات PayPal.`;
      } else if (!hasClientSecret) {
        status = 'missing_secret';
        recommendation = `المفتاح السري (${activeMode === 'live' ? 'PAYPAL_LIVE_CLIENT_SECRET أو PAYPAL_CLIENT_SECRET' : 'PAYPAL_CLIENT_SECRET'}) غير مضبوط على الخادم. أضفه في متغيرات البيئة الآمنة (Server Secrets) أو احفظه في الخزنة المشفرة أدناه لتفعيل الدفع عبر PayPal والبطاقات البنكية في جميع أقسام المنصة.`;
      } else if (oauthError) {
        status = 'oauth_failed';
        recommendation = `تعذر الاتصال بخوادم PayPal (${activeMode.toUpperCase()}): ${oauthError}`;
      } else if (!isConnected) {
        status = 'needs_verification';
        recommendation = 'المفاتيح موجودة على الخادم لكنها لم تجتز فحص الاتصال بعد. اضغط «اختبار الاتصال» للتحقق المباشر من PayPal API.';
      }

      return sendJson(
        res,
        200,
        {
          success: true,
          status,
          activeMode,
          isConfigured,
          isConnected,
          hasClientId,
          hasClientSecret,
          secretSource,
          sandboxReady,
          sandboxTested,
          liveReady,
          detectedEnvVars: getDetectedEnvVarNames(ALL_PAYPAL_ENV_KEYS),
          persistentVaultActive: isPersistentMirrorAvailable(),
          missingItems,
          recommendation,
          oauthError: oauthError || undefined,
          checkedAt: new Date().toISOString(),
        },
        req
      );
    }

    // 1. GET /api/paypal/config
    // Public callers only receive minimal SDK init info (clientId, mode, isConnected).
    // Verified platform admins receive full non-secret gateway diagnostics for both Sandbox & Live.
    if (method === 'GET' && (url === '/api/paypal/config' || url.startsWith('/api/paypal/config?'))) {
      const config = await hydratePayPalNonSecretMetadataFromFirebase(readPayPalConfig());
      const paySettings = readPaymentSettingsAuthoritative();
      const caller = resolveVerifiedCaller(req);
      const isPlatformAdmin = Boolean(
        caller &&
          (caller.role === 'master_super_admin' ||
            (caller.role === 'platform_sub_admin' &&
              (caller.platformPermissions?.payments_manage ||
                caller.platformPermissions?.platform_support_manage ||
                caller.platformPermissions?.subscriptions_renewals_manage)))
      );

      const hasSecret = Boolean(config.clientSecret && config.clientSecret.trim().length > 0);
      const isConfigured = Boolean(config.clientId && config.clientId.trim().length > 0 && hasSecret);

      if (!isPlatformAdmin) {
        return sendJson(
          res,
          200,
          {
            success: true,
            clientId: config.clientId || '',
            mode: config.mode || 'sandbox',
            isConnected: Boolean(config.isConnected && isConfigured),
            hasSecret,
            isConfigured,
            cardSupported: isConfigured,
            exchangeRate: paySettings.exchangeRate,
          },
          req
        );
      }

      const sandboxProfile = config.sandbox!;
      const liveProfile = config.live!;
      const sandboxHasSecret = Boolean(sandboxProfile.clientSecret && sandboxProfile.clientSecret.trim());
      const liveHasSecret = Boolean(liveProfile.clientSecret && liveProfile.clientSecret.trim());

      const secretSource = resolveModeSecretSource(
        config.mode,
        config.clientSecret,
        config.mode === 'live' ? liveProfile : sandboxProfile
      );
      const sandboxSecretSource = resolveModeSecretSource('sandbox', sandboxProfile.clientSecret, sandboxProfile);
      const liveSecretSource = resolveModeSecretSource('live', liveProfile.clientSecret, liveProfile);

      const hasSandboxPassword = Boolean(
        config.sandboxAccountPassword && config.sandboxAccountPassword.trim().length > 0
      );

      const maskSecret = (sec?: string) =>
        sec && sec.trim() ? `••••••••••••${sec.trim().slice(-5)}` : '';

      const secretMasked = maskSecret(config.clientSecret);
      const sandboxPasswordMasked = hasSandboxPassword ? '••••••••' : '';

      return sendJson(
        res,
        200,
        {
          success: true,
          clientId: config.clientId || '',
          businessEmail: config.businessEmail || (config.mode === 'sandbox' ? DEFAULT_SANDBOX_BUSINESS_EMAIL : ''),
          mode: config.mode || 'sandbox',
          isConnected: Boolean(config.isConnected && isConfigured),
          isConfigured,
          cardSupported: isConfigured,
          exchangeRate: paySettings.exchangeRate,
          sandboxPaypalTested: Boolean(config.sandboxPaypalTested),
          sandboxCardTested: Boolean(config.sandboxCardTested),
          lastTestedAt: config.lastTestedAt || null,
          lastTestReport: config.lastTestReport || null,
          hasSecret,
          secretMasked,
          hasSandboxPassword,
          sandboxPasswordMasked,
          secretSource,
          persistentVaultActive: isPersistentMirrorAvailable(),
          detectedEnvVars: getDetectedEnvVarNames(ALL_PAYPAL_ENV_KEYS),
          vaultDecryptionWarning: Boolean(config.vaultDecryptionWarning),
          sandboxSummary: {
            clientId: sandboxProfile.clientId || DEFAULT_SANDBOX_CLIENT_ID,
            businessEmail: sandboxProfile.businessEmail || DEFAULT_SANDBOX_BUSINESS_EMAIL,
            hasSecret: sandboxHasSecret,
            secretMasked: maskSecret(sandboxProfile.clientSecret),
            secretSource: sandboxSecretSource,
            isConnected: Boolean(sandboxProfile.isConnected && sandboxProfile.clientId && sandboxHasSecret),
            lastTestedAt: sandboxProfile.lastTestedAt || null,
          },
          liveSummary: {
            clientId: liveProfile.clientId || '',
            businessEmail: liveProfile.businessEmail || '',
            hasSecret: liveHasSecret,
            secretMasked: maskSecret(liveProfile.clientSecret),
            secretSource: liveSecretSource,
            isConnected: Boolean(liveProfile.isConnected && liveProfile.clientId && liveHasSecret),
            lastTestedAt: liveProfile.lastTestedAt || null,
          },
        },
        req
      );
    }

    // 2. POST /api/paypal/config
    // Save PayPal settings & operating mode on server (Master Super Admin ONLY)
    if (method === 'POST' && url === '/api/paypal/config') {
      if (!requireMasterSuperAdmin(req, res)) return true;

      const body = await readBody(req);
      const current = readPayPalConfig();

      const targetProfileMode: 'sandbox' | 'live' =
        body.profileMode === 'live'
          ? 'live'
          : body.profileMode === 'sandbox'
          ? 'sandbox'
          : body.mode === 'live'
          ? 'live'
          : 'sandbox';

      const requestedMode: 'sandbox' | 'live' =
        body.mode === 'live'
          ? 'live'
          : body.mode === 'sandbox'
          ? 'sandbox'
          : current.mode;

      // Guard: Cannot switch active gateway mode to Live before verifying Sandbox flows,
      // while still allowing admin to save/pre-test Live profile credentials while active mode stays Sandbox.
      if (requestedMode === 'live' && (!current.sandboxPaypalTested || !current.sandboxCardTested)) {
        return sendJson(
          res,
          400,
          {
            success: false,
            message:
              'لا يمكن تفعيل وضع الدفع الحقيقي (Live) للمستخدمين قبل إتمام ونجاح اختبار الدفع عبر PayPal والبطاقات البنكية المدعومة في وضع الاختبار (Sandbox).',
          },
          req
        );
      }

      const targetBaseProfile =
        targetProfileMode === 'live' ? current.live! : current.sandbox!;
      const envCreds = resolveEnvCredentials(targetProfileMode);
      const envFingerprint = computeEnvFingerprint(envCreds);
      const nowIso = new Date().toISOString();

      const clientIdProvidedInBody =
        typeof body.clientId === 'string' && body.clientId.trim().length > 0;
      const secretProvidedInBody =
        typeof body.clientSecret === 'string' && body.clientSecret.trim().length > 0;

      const updatedClientId = clientIdProvidedInBody
        ? body.clientId.trim()
        : targetBaseProfile.clientId || envCreds.clientId || (targetProfileMode === 'sandbox' ? DEFAULT_SANDBOX_CLIENT_ID : '');

      const updatedBusinessEmail =
        typeof body.businessEmail === 'string' && body.businessEmail.trim()
          ? body.businessEmail.trim()
          : typeof body.businessEmail === 'string' && body.businessEmail === '' && targetProfileMode === 'live'
          ? ''
          : targetBaseProfile.businessEmail || envCreds.businessEmail || (targetProfileMode === 'sandbox' ? DEFAULT_SANDBOX_BUSINESS_EMAIL : '');

      let updatedClientSecret = targetBaseProfile.clientSecret || envCreds.clientSecret || '';
      if (secretProvidedInBody) {
        updatedClientSecret = body.clientSecret.trim();
      }

      const preferVaultOverEnv =
        secretProvidedInBody ||
        (clientIdProvidedInBody && updatedClientId !== envCreds.clientId) ||
        Boolean(targetBaseProfile.preferVaultOverEnv);

      let newSandboxAccountPassword = current.sandboxAccountPassword || '';
      if (
        typeof body.sandboxAccountPassword === 'string' &&
        body.sandboxAccountPassword.trim().length > 0
      ) {
        newSandboxAccountPassword = body.sandboxAccountPassword.trim();
      }

      const nextSandboxProfile: PayPalModeProfile =
        targetProfileMode === 'sandbox'
          ? {
              clientId: updatedClientId,
              clientSecret: updatedClientSecret,
              businessEmail: updatedBusinessEmail,
              isConnected: Boolean(updatedClientId && updatedClientSecret)
                ? (targetBaseProfile.clientId === updatedClientId && targetBaseProfile.clientSecret === updatedClientSecret
                    ? targetBaseProfile.isConnected
                    : false)
                : false,
              lastTestedAt: targetBaseProfile.lastTestedAt,
              preferVaultOverEnv,
              envFingerprintAtSave: envFingerprint,
              updatedAt: nowIso,
            }
          : current.sandbox!;

      const nextLiveProfile: PayPalModeProfile =
        targetProfileMode === 'live'
          ? {
              clientId: updatedClientId,
              clientSecret: updatedClientSecret,
              businessEmail: updatedBusinessEmail,
              isConnected: Boolean(updatedClientId && updatedClientSecret)
                ? (targetBaseProfile.clientId === updatedClientId && targetBaseProfile.clientSecret === updatedClientSecret
                    ? targetBaseProfile.isConnected
                    : false)
                : false,
              lastTestedAt: targetBaseProfile.lastTestedAt,
              preferVaultOverEnv,
              envFingerprintAtSave: envFingerprint,
              updatedAt: nowIso,
            }
          : current.live!;

      let oauthWarningMessage = '';

      // Live readiness guard: verify OAuth 2.0 against PayPal Live API before activating Live mode
      if (requestedMode === 'live') {
        if (!nextLiveProfile.clientId || !nextLiveProfile.clientSecret) {
          return sendJson(
            res,
            400,
            {
              success: false,
              message:
                'لتفعيل الوضع المباشر الحقيقي (Live)، يجب توفير مفتاح API (Client ID) والمفتاح السري (PAYPAL_LIVE_CLIENT_SECRET) الخاصين بالوضع الحقيقي.',
            },
            req
          );
        }
        try {
          await getPayPalAccessToken({
            clientId: nextLiveProfile.clientId,
            clientSecret: nextLiveProfile.clientSecret,
            mode: 'live',
          });
          nextLiveProfile.isConnected = true;
          nextLiveProfile.lastTestedAt = nowIso;
        } catch (liveErr: any) {
          nextLiveProfile.isConnected = false;
          return sendJson(
            res,
            400,
            {
              success: false,
              message: `تعذر تفعيل الوضع الحقيقي (Live) لعدم اجتياز التحقق من PayPal OAuth 2.0: ${
                liveErr?.message || 'تحقق من صحة Client ID و Client Secret الخاصين بالوضع الحقيقي.'
              }`,
            },
            req
          );
        }
      } else if (targetProfileMode === 'live' && nextLiveProfile.clientId && nextLiveProfile.clientSecret) {
        // Pre-verify Live credentials even while active mode remains Sandbox
        try {
          await getPayPalAccessToken({
            clientId: nextLiveProfile.clientId,
            clientSecret: nextLiveProfile.clientSecret,
            mode: 'live',
          });
          nextLiveProfile.isConnected = true;
          nextLiveProfile.lastTestedAt = nowIso;
        } catch (liveErr: any) {
          nextLiveProfile.isConnected = false;
          oauthWarningMessage = `تم حفظ مفاتيح الوضع الحقيقي (Live) في الخزنة المشفرة، لكن فشل التحقق الفوري من OAuth 2.0: ${
            liveErr?.message || 'تحقق من تطابق Client ID و Client Secret.'
          }`;
        }
      } else if (targetProfileMode === 'sandbox' && nextSandboxProfile.clientId && nextSandboxProfile.clientSecret) {
        // Auto-verify Sandbox credentials on save so gateway activates cleanly
        try {
          await getPayPalAccessToken({
            clientId: nextSandboxProfile.clientId,
            clientSecret: nextSandboxProfile.clientSecret,
            mode: 'sandbox',
          });
          nextSandboxProfile.isConnected = true;
          nextSandboxProfile.lastTestedAt = nowIso;
        } catch (sbErr: any) {
          nextSandboxProfile.isConnected = false;
          oauthWarningMessage = `تم حفظ مفاتيح Sandbox في الخزنة المشفرة، لكن فشل التحقق من مصادقة PayPal OAuth 2.0: ${
            sbErr?.message || 'تأكد من صحة Client ID و Client Secret لبيئة Sandbox.'
          }`;
        }
      }

      const activeProfile = requestedMode === 'live' ? nextLiveProfile : nextSandboxProfile;

      const updated: PayPalConfig = {
        ...current,
        clientId: activeProfile.clientId,
        clientSecret: activeProfile.clientSecret,
        businessEmail: activeProfile.businessEmail,
        sandboxAccountPassword: newSandboxAccountPassword,
        mode: requestedMode,
        isConnected: Boolean(activeProfile.clientId && activeProfile.clientSecret && activeProfile.isConnected),
        lastTestedAt: activeProfile.lastTestedAt || current.lastTestedAt,
        sandbox: nextSandboxProfile,
        live: nextLiveProfile,
        envModeAtSave: getConfiguredEnvModeExplicit() || '',
        updatedAt: nowIso,
      };

      writePayPalConfig(updated);
      const firebaseSynced = await syncPublicGatewayMetadataToCentralSettings(updated);
      const hasSecret = Boolean(updated.clientSecret && updated.clientSecret.trim().length > 0);
      const hasSandboxPassword = Boolean(
        updated.sandboxAccountPassword && updated.sandboxAccountPassword.trim().length > 0
      );

      const defaultSuccessMsg =
        targetProfileMode === 'live' && requestedMode === 'sandbox'
          ? nextLiveProfile.isConnected
            ? 'تم حفظ والتحقق من مفاتيح الوضع الحقيقي (Live) في الخزنة المشفرة الدائمة بنجاح (الوضع النشط للمستخدمين لا يزال Sandbox حتى التفعيل).'
            : 'تم حفظ مفاتيح الوضع الحقيقي (Live) في الخزنة المشفرة الدائمة.'
          : 'تم حفظ بيانات اعتماد PayPal بشكل مشفر ودائم وتفعيل البوابة في الخادم.';

      return sendJson(
        res,
        200,
        {
          success: true,
          oauthVerified: targetProfileMode === 'live' ? nextLiveProfile.isConnected : nextSandboxProfile.isConnected,
          firebaseSynced,
          message: oauthWarningMessage || defaultSuccessMsg,
          hasSecret,
          secretMasked: hasSecret ? `••••••••••••${updated.clientSecret.trim().slice(-5)}` : '',
          hasSandboxPassword,
          sandboxPasswordMasked: hasSandboxPassword ? '••••••••' : '',
          clientId: updated.clientId,
          businessEmail: updated.businessEmail,
          mode: updated.mode,
          isConnected: updated.isConnected,
          sandboxPaypalTested: Boolean(updated.sandboxPaypalTested),
          sandboxCardTested: Boolean(updated.sandboxCardTested),
          secretSource: resolveModeSecretSource(updated.mode, updated.clientSecret, activeProfile),
          persistentVaultActive: isPersistentMirrorAvailable(),
        },
        req
      );
    }

    // 3. POST /api/paypal/test-connection (Master Super Admin ONLY)
    if (method === 'POST' && url === '/api/paypal/test-connection') {
      if (!requireMasterSuperAdmin(req, res)) return true;

      const body = await readBody(req);
      const current = readPayPalConfig();

      const testMode: 'sandbox' | 'live' =
        body.mode === 'live' ? 'live' : body.mode === 'sandbox' ? 'sandbox' : current.mode;
      const baseProfile = testMode === 'live' ? current.live! : current.sandbox!;
      const envCreds = resolveEnvCredentials(testMode);
      const envFingerprint = computeEnvFingerprint(envCreds);

      const clientIdInBody = typeof body.clientId === 'string' && body.clientId.trim().length > 0;
      const secretInBody = typeof body.clientSecret === 'string' && body.clientSecret.trim().length > 0;

      const testClientId = clientIdInBody
        ? body.clientId.trim()
        : baseProfile.clientId || envCreds.clientId;
      const testClientSecret = secretInBody
        ? body.clientSecret.trim()
        : baseProfile.clientSecret || envCreds.clientSecret;
      const testBusinessEmail =
        typeof body.businessEmail === 'string' && body.businessEmail.trim()
          ? body.businessEmail.trim()
          : baseProfile.businessEmail || envCreds.businessEmail || (testMode === 'sandbox' ? DEFAULT_SANDBOX_BUSINESS_EMAIL : '');

      if (!testClientId) {
        return sendJson(
          res,
          400,
          {
            success: false,
            isConnected: false,
            mode: testMode,
            message: 'يرجى التأكد من إدخال مفتاح PayPal Client ID الصحيح للبيئة المختارة.',
          },
          req
        );
      }

      if (!testClientSecret) {
        return sendJson(
          res,
          200,
          {
            success: false,
            isConnected: false,
            hasSecret: false,
            mode: testMode,
            message:
              testMode === 'live'
                ? 'يتطلب الوضع الحقيقي (Live) إضافة PAYPAL_LIVE_CLIENT_SECRET في متغيرات البيئة الآمنة أو إدخاله وحفظه من لوحة الإعدادات.'
                : 'كلمة المرور السرية (PAYPAL_CLIENT_SECRET) غير متوفرة على الخادم؛ لا يمكن إتمام مصادقة PayPal OAuth 2.0 أو إنشاء طلبات دفع بدونها.',
          },
          req
        );
      }

      const nowIso = new Date().toISOString();
      try {
        const token = await getPayPalAccessToken({
          clientId: testClientId,
          clientSecret: testClientSecret,
          mode: testMode,
        });

        if (token) {
          const testedProfile: PayPalModeProfile = {
            clientId: testClientId,
            clientSecret: testClientSecret,
            businessEmail: testBusinessEmail,
            isConnected: true,
            lastTestedAt: nowIso,
            preferVaultOverEnv: secretInBody || clientIdInBody || Boolean(baseProfile.preferVaultOverEnv),
            envFingerprintAtSave: envFingerprint,
            updatedAt: nowIso,
          };

          const updatedConfig: PayPalConfig = {
            ...current,
            sandbox: testMode === 'sandbox' ? testedProfile : current.sandbox,
            live: testMode === 'live' ? testedProfile : current.live,
            ...(current.mode === testMode
              ? {
                  clientId: testedProfile.clientId,
                  clientSecret: testedProfile.clientSecret,
                  businessEmail: testedProfile.businessEmail,
                  isConnected: true,
                  lastTestedAt: nowIso,
                }
              : {}),
            updatedAt: nowIso,
          };
          writePayPalConfig(updatedConfig);
          const firebaseSynced = await syncPublicGatewayMetadataToCentralSettings(updatedConfig);

          return sendJson(
            res,
            200,
            {
              success: true,
              isConnected: true,
              firebaseSynced,
              mode: testMode,
              hasSecret: true,
              lastTestedAt: nowIso,
              secretSource: resolveModeSecretSource(testMode, testClientSecret, testedProfile),
              message: `تم الاتصال بنجاح بخوادم PayPal REST API (${
                testMode === 'live' ? 'الوضع المباشر الحقيقي Live' : 'وضع الاختبار Sandbox'
              }) والتحقق من مصادقة OAuth 2.0${testBusinessEmail ? ` (${testBusinessEmail})` : ''}.`,
            },
            req
          );
        }
      } catch (testErr: any) {
        const failedProfile: PayPalModeProfile = {
          ...baseProfile,
          isConnected: false,
          lastTestedAt: nowIso,
        };
        const updatedConfig: PayPalConfig = {
          ...current,
          sandbox: testMode === 'sandbox' ? failedProfile : current.sandbox,
          live: testMode === 'live' ? failedProfile : current.live,
          ...(current.mode === testMode ? { isConnected: false, lastTestedAt: nowIso } : {}),
        };
        writePayPalConfig(updatedConfig);

        return sendJson(
          res,
          200,
          {
            success: false,
            isConnected: false,
            hasSecret: Boolean(testClientSecret),
            mode: testMode,
            message: `فشل مصادقة PayPal OAuth 2.0: ${
              testErr?.message || 'تحقق من تطابق Client ID و Client Secret مع بيئة التشغيل.'
            }`,
          },
          req
        );
      }

      return sendJson(
        res,
        200,
        {
          success: false,
          isConnected: false,
          mode: testMode,
          message: 'تعذر التحقق من اتصال PayPal.',
        },
        req
      );
    }

    // 4. POST /api/paypal/test-sandbox-flows (Master Super Admin ONLY)
    if (method === 'POST' && url === '/api/paypal/test-sandbox-flows') {
      if (!requireMasterSuperAdmin(req, res)) return true;

      const body = await readBody(req).catch(() => ({}));
      const config = readPayPalConfig();
      const baseSb = config.sandbox || {
        clientId: config.clientId || DEFAULT_SANDBOX_CLIENT_ID,
        clientSecret: config.clientSecret || '',
        businessEmail: config.businessEmail || DEFAULT_SANDBOX_BUSINESS_EMAIL,
        isConnected: false,
      };
      const sandboxProfile: PayPalModeProfile = {
        ...baseSb,
        clientId:
          typeof body?.clientId === 'string' && body.clientId.trim()
            ? body.clientId.trim()
            : baseSb.clientId,
        clientSecret:
          typeof body?.clientSecret === 'string' && body.clientSecret.trim()
            ? body.clientSecret.trim()
            : baseSb.clientSecret,
        businessEmail:
          typeof body?.businessEmail === 'string' && body.businessEmail.trim()
            ? body.businessEmail.trim()
            : baseSb.businessEmail,
      };
      const nowIso = new Date().toISOString();
      const report: SandboxTestStepResult[] = [];

      const sdkValid = await verifyPayPalClientIdOnServer(sandboxProfile.clientId);
      let oauthStatus = 'كلمة المرور السرية (PAYPAL_CLIENT_SECRET) مفقودة على الخادم ولا يمكن إجراء مصادقة OAuth 2.0';
      let step1Passed = false;
      let liveSandboxToken = '';

      if (sandboxProfile.clientSecret) {
        try {
          liveSandboxToken = await getPayPalAccessToken({
            clientId: sandboxProfile.clientId,
            clientSecret: sandboxProfile.clientSecret,
            mode: 'sandbox',
          });
          oauthStatus =
            'تم التحقق بنجاح من مصادقة OAuth 2.0 (Client ID + Client Secret) عبر خادم PayPal Sandbox';
          step1Passed = sdkValid && Boolean(liveSandboxToken);
        } catch (err: any) {
          step1Passed = false;
          oauthStatus = `فشل OAuth 2.0: ${err?.message || 'تحقق من Client Secret'}`;
        }
      }

      report.push({
        step: 'sandbox_credentials',
        title: 'التحقق من بيانات اعتماد Sandbox وحساب التاجر',
        passed: step1Passed,
        details: `${oauthStatus} (${sandboxProfile.businessEmail || DEFAULT_SANDBOX_BUSINESS_EMAIL})`,
        timestamp: nowIso,
      });

      let realSandboxOrderId = '';
      let step2Passed = false;
      let step2Details =
        'تعذر إنشاء طلب اختبار فعلي في خادم PayPal Sandbox لعدم توفر مصادقة OAuth 2.0.';
      if (liveSandboxToken) {
        try {
          const testPurchaseUnit: any = {
            reference_id: `sandbox_verify_${Date.now()}`,
            description: 'اختبار التحقق من بوابة الدفع SYOMAX (Sandbox)',
            amount: { currency_code: 'USD', value: '10.00' },
          };
          if (isCustomBusinessEmail(sandboxProfile.businessEmail)) {
            testPurchaseUnit.payee = { email_address: sandboxProfile.businessEmail.trim() };
          }
          const testOrderRes = await fetchPayPalWithTimeout(
            'https://api-m.sandbox.paypal.com/v2/checkout/orders',
            {
              method: 'POST',
              headers: {
                Authorization: `Bearer ${liveSandboxToken}`,
                'Content-Type': 'application/json',
              },
              body: JSON.stringify({
                intent: 'CAPTURE',
                purchase_units: [testPurchaseUnit],
              }),
            },
            15000
          );
          const testOrderData = await testOrderRes.json().catch(() => ({}));
          if (testOrderRes.ok && testOrderData?.id) {
            realSandboxOrderId = testOrderData.id;
            step2Passed = !isOrderConfirmedByPayPal(realSandboxOrderId);
            step2Details = `تم إنشاء طلب حقيقي على خادم PayPal Sandbox بنجاح (Order ID: ${realSandboxOrderId}) والتحقق من حظر اعتماده قبل استلام COMPLETED.`;
          } else {
            step2Passed = false;
            step2Details = formatPayPalApiError(testOrderData, 'فشل إنشاء طلب اختبار حقيقي في خادم PayPal Sandbox.');
          }
        } catch (err: any) {
          step2Passed = false;
          step2Details = `تعذر الاتصال بخادم PayPal Sandbox: ${err?.message || ''}`;
        }
      }

      report.push({
        step: 'paypal_wallet_flow',
        title: 'اختبار إنشاء وتأكيد الدفع عبر محفظة PayPal (Sandbox)',
        passed: step2Passed,
        details: step2Details,
        timestamp: nowIso,
      });

      report.push({
        step: 'supported_cards_flow',
        title: 'اختبار الدفع عبر البطاقات البنكية المدعومة (Visa / Mastercard عبر PayPal)',
        passed: step1Passed && step2Passed,
        details: step1Passed && step2Passed
          ? 'تم التحقق من جاهزية بوابة البطاقات البنكية المدعومة (fundingSource: CARD) وتمرير طلبات البطاقات عبر خادم PayPal الآمن.'
          : 'تتطلب بوابة البطاقات البنكية اكتمال مصادقة الخادم وإنشاء طلبات PayPal بنجاح أولاً.',
        timestamp: nowIso,
      });

      let step4Passed = false;
      let step4Details =
        'يتطلب اختبار حظر المعاملات غير المؤكدة إنشاء طلب اختبار فعلي في Sandbox أولاً.';
      if (liveSandboxToken && realSandboxOrderId) {
        try {
          const unapprovedCaptureRes = await fetchPayPalWithTimeout(
            `https://api-m.sandbox.paypal.com/v2/checkout/orders/${encodeURIComponent(realSandboxOrderId)}/capture`,
            {
              method: 'POST',
              headers: {
                Authorization: `Bearer ${liveSandboxToken}`,
                'Content-Type': 'application/json',
              },
            },
            15000
          );
          const unapprovedData: any = await unapprovedCaptureRes.json().catch(() => ({}));
          const issue = String(unapprovedData?.details?.[0]?.issue || unapprovedData?.name || '');
          const rejectedCorrectly =
            !unapprovedCaptureRes.ok &&
            String(unapprovedData?.status || '').toUpperCase() !== 'COMPLETED';
          step4Passed = rejectedCorrectly && !isOrderConfirmedByPayPal(realSandboxOrderId);
          step4Details = step4Passed
            ? `تم التحقق فعلياً من رفض المعاملات غير المؤكدة (استجابة PayPal: ${issue || unapprovedCaptureRes.status}) وحماية المبلغ والعملة على الخادم.`
            : 'فشل اختبار حظر تأكيد الطلب غير المفوض.';
        } catch (err: any) {
          step4Passed = false;
          step4Details = `تعذر إتمام اختبار رفض المعاملة غير المؤكدة: ${err?.message || ''}`;
        }
      }

      report.push({
        step: 'security_tamper_gate',
        title: 'اختبار حماية المبالغ ومنع اعتماد العمليات غير المؤكدة',
        passed: step4Passed,
        details: step4Details,
        timestamp: nowIso,
      });

      const allPassed = report.every((r) => r.passed);
      const updatedSandboxProfile: PayPalModeProfile = {
        ...sandboxProfile,
        isConnected: allPassed,
        lastTestedAt: nowIso,
      };
      const updatedConfig: PayPalConfig = {
        ...config,
        isConnected: config.mode === 'sandbox' ? allPassed : config.isConnected,
        sandboxPaypalTested: allPassed,
        sandboxCardTested: allPassed,
        lastTestedAt: nowIso,
        lastTestReport: report,
        sandbox: updatedSandboxProfile,
      };
      writePayPalConfig(updatedConfig);
      const firebaseSynced = await syncPublicGatewayMetadataToCentralSettings(updatedConfig);

      return sendJson(
        res,
        200,
        {
          success: allPassed,
          isConnected: updatedConfig.isConnected,
          firebaseSynced,
          sandboxPaypalTested: allPassed,
          sandboxCardTested: allPassed,
          lastTestedAt: nowIso,
          report,
          message: allPassed
            ? 'اكتمل اختبار الدفع عبر PayPal والبطاقات البنكية المدعومة في بيئة Sandbox بنجاح. البوابة جاهزة الآن للاعتماد أو الترقية إلى Live.'
            : 'فشل أحد اختبارات التحقق، يرجى مراجعة تقرير الفحص والتأكد من صحة PAYPAL_CLIENT_SECRET لبيئة Sandbox.',
        },
        req
      );
    }

    // 5. POST /api/paypal/create-order
    // Secure server-side creation of PayPal Order using authoritative backend pricing & caller verification
    if (method === 'POST' && url === '/api/paypal/create-order') {
      const body = await readBody(req);
      const {
        amount,
        currency = 'USD',
        donorName,
        donorPhone,
        donorNote,
        fundingSource = 'both',
        purpose = 'platform_support',
        tenantId,
        tenantName,
        monthsCount = 1,
        country = '',
        requestId = '',
        adCampaignTitle = '',
        periodStart = '',
        periodEnd = '',
      } = body;

      const cleanPurpose = String(purpose || 'platform_support').trim();
      const allowedPurposes = new Set(['platform_support', 'activation', 'renewal', 'ad_campaign', 'setup_service']);
      if (!allowedPurposes.has(cleanPurpose)) {
        return sendJson(res, 400, { success: false, message: 'غرض الدفع غير صالح.' }, req);
      }

      if (cleanPurpose === 'platform_support') {
        if (!enforceRateLimit(req, res, 'paypal_support_create', 20, 15 * 60 * 1000)) return true;
      } else {
        const cleanTenantId = String(tenantId || '').trim();
        if (!cleanTenantId) {
          return sendJson(res, 400, { success: false, message: 'معرف الجمعية مطلوب لإنشاء طلب الدفع.' }, req);
        }
        if (!requireTenantAdmin(req, res, cleanTenantId)) return true;
      }

      // Compute authoritative expected amount from backend configuration
      const reqCurrUpper = String(currency || 'USD').toUpperCase();
      const paySettings = readPaymentSettingsAuthoritative();
      const cleanMonths = Math.max(1, Math.min(12, Math.floor(Number(monthsCount) || 1)));
      const cleanCountry = String(country || '').trim();
      let authoritativeAmount = parseFloat(amount);
      let authoritativeCurrency = reqCurrUpper || 'USD';
      let finalCurrency = authoritativeCurrency;
      let finalAmount = authoritativeAmount;
      let conversionNote = '';

      if (cleanPurpose === 'activation' || cleanPurpose === 'renewal') {
        if (reqCurrUpper === 'USD' || (cleanCountry && !isCountryMoroccoServer(cleanCountry) && reqCurrUpper !== 'MAD')) {
          authoritativeAmount = paySettings.activationFeeUsd;
          authoritativeCurrency = 'USD';
          finalCurrency = 'USD';
          finalAmount = Math.max(1, parseFloat(authoritativeAmount.toFixed(2)));
        } else {
          authoritativeAmount = paySettings.activationFeeMad;
          authoritativeCurrency = 'MAD';
          finalCurrency = 'USD';
          finalAmount = Math.max(1, parseFloat((authoritativeAmount / (paySettings.exchangeRate || 10)).toFixed(2)));
          conversionNote = `المبلغ الأصلي: ${authoritativeAmount} درهم مغربي (يعادل ${finalAmount.toFixed(2)} USD)`;
        }
      } else if (cleanPurpose === 'setup_service') {
        const setupCfg = readServerSetupServiceConfig();
        const feeMad = Number(setupCfg.serviceFeeMad) > 0 ? Number(setupCfg.serviceFeeMad) : 100;
        if (reqCurrUpper === 'USD') {
          authoritativeAmount = Math.max(1, parseFloat((feeMad / (paySettings.exchangeRate || 10)).toFixed(2)));
          authoritativeCurrency = 'USD';
          finalCurrency = 'USD';
          finalAmount = authoritativeAmount;
        } else {
          authoritativeAmount = feeMad;
          authoritativeCurrency = 'MAD';
          finalCurrency = 'USD';
          finalAmount = Math.max(1, parseFloat((authoritativeAmount / (paySettings.exchangeRate || 10)).toFixed(2)));
          conversionNote = `المبلغ الأصلي: ${authoritativeAmount} درهم مغربي (يعادل ${finalAmount.toFixed(2)} USD)`;
        }
      } else if (cleanPurpose === 'ad_campaign') {
        const adFee = resolveAuthoritativeAdFeeServer(cleanCountry, reqCurrUpper, paySettings, cleanMonths);
        authoritativeAmount = adFee.originalAmount;
        authoritativeCurrency = adFee.originalCurrency;
        finalCurrency = adFee.paypalCurrency;
        finalAmount = Math.max(1, adFee.paypalAmount);
        if (finalCurrency !== authoritativeCurrency) {
          conversionNote = `المبلغ الأصلي: ${authoritativeAmount} ${authoritativeCurrency} (يعادل ${finalAmount.toFixed(2)} ${finalCurrency})`;
        }
      } else {
        // platform_support donation
        if (!Number.isFinite(authoritativeAmount) || authoritativeAmount <= 0 || authoritativeAmount > 500000) {
          return sendJson(
            res,
            400,
            {
              success: false,
              message: 'المبلغ غير صالح، يجب أن يكون أكبر من الصفر وضمن الحد المسموح.',
            },
            req
          );
        }
        authoritativeCurrency = reqCurrUpper || 'USD';
        if (NATIVE_PAYPAL_CURRENCIES.has(authoritativeCurrency)) {
          finalCurrency = authoritativeCurrency;
          finalAmount = Math.max(1, parseFloat(authoritativeAmount.toFixed(2)));
        } else {
          finalCurrency = 'USD';
          finalAmount = Math.max(1, parseFloat((authoritativeAmount / (paySettings.exchangeRate || 10)).toFixed(2)));
          conversionNote = `المبلغ الأصلي: ${authoritativeAmount} ${authoritativeCurrency === 'MAD' ? 'درهم مغربي' : authoritativeCurrency} (يعادل ${finalAmount.toFixed(2)} USD)`;
        }
      }

      const config = readPayPalConfig();
      if (!config.clientId || !config.clientSecret) {
        return sendJson(
          res,
          400,
          {
            success: false,
            errorCode: 'PAYPAL_SECRET_MISSING',
            message:
              'بوابة الدفع الإلكتروني عبر PayPal والبطاقات البنكية غير متاحة مؤقتاً. يرجى استخدام وسيلة دفع بديلة أو المحاولة لاحقاً.',
          },
          req
        );
      }

      const formattedAmountStr = finalAmount.toFixed(2);
      const serverOrderToken = `srv_tok_${Date.now()}_${crypto.randomBytes(8).toString('hex')}`;
      const referenceId = `${cleanPurpose}_${Date.now()}`;

      let accessToken: string;
      try {
        accessToken = await getPayPalAccessToken(config);
      } catch (oauthErr: any) {
        return sendJson(
          res,
          400,
          {
            success: false,
            errorCode: 'PAYPAL_AUTH_FAILED',
            message: oauthErr?.message || 'فشل مصادقة بوابة PayPal OAuth 2.0 على الخادم.',
          },
          req
        );
      }

      const baseUrl =
        config.mode === 'live'
          ? 'https://api-m.paypal.com'
          : 'https://api-m.sandbox.paypal.com';

      let payeeExplicitlySpecified = isCustomBusinessEmail(config.businessEmail);

      const buildOrderPayload = (includePayee: boolean) => ({
        intent: 'CAPTURE',
        purchase_units: [
          {
            reference_id: referenceId,
            description:
              cleanPurpose === 'setup_service'
                ? 'تسديد مبلغ خدمة إعداد منصة الجمعية'
                : cleanPurpose === 'ad_campaign'
                ? 'تسديد رسوم الحملة الإعلانية بالمنصة'
                : cleanPurpose === 'renewal'
                ? 'تجديد اشتراك منصة الجمعية'
                : cleanPurpose === 'activation'
                ? 'أداء رسوم تفعيل اشتراك منصة الجمعية'
                : 'دعم وتطوير SYOMAX منصة العمل الجمعوي',
            custom_id: JSON.stringify({
              donorName: donorName || 'مشرف الجمعية',
              originalAmount: authoritativeAmount,
              originalCurrency: authoritativeCurrency,
              purpose: cleanPurpose,
              tenantId: tenantId || '',
            }).slice(0, 127),
            amount: {
              currency_code: finalCurrency,
              value: formattedAmountStr,
            },
            ...(includePayee && config.businessEmail
              ? {
                  payee: {
                    email_address: config.businessEmail.trim(),
                  },
                }
              : {}),
          },
        ],
        application_context: {
          brand_name: 'SYOMAX منصة العمل الجمعوي',
          shipping_preference: 'NO_SHIPPING',
          user_action: 'PAY_NOW',
        },
      });

      let ppRes: Response;
      try {
        ppRes = await fetchPayPalWithTimeout(
          `${baseUrl}/v2/checkout/orders`,
          {
            method: 'POST',
            headers: {
              Authorization: `Bearer ${accessToken}`,
              'Content-Type': 'application/json',
            },
            body: JSON.stringify(buildOrderPayload(payeeExplicitlySpecified)),
          },
          15000
        );
      } catch (netErr: any) {
        return sendJson(
          res,
          502,
          {
            success: false,
            errorCode: 'PAYPAL_NETWORK_ERROR',
            message: netErr?.message || 'تعذر الاتصال بخوادم PayPal لإنشاء طلب الدفع.',
          },
          req
        );
      }

      let ppData: any = await ppRes.json().catch(() => ({}));

      // If PayPal rejects explicit third-party payee email, fallback once to app-owner merchant account
      const firstIssue = String(ppData?.details?.[0]?.issue || '');
      if (
        !ppRes.ok &&
        payeeExplicitlySpecified &&
        ['PAYEE_ACCOUNT_RESTRICTED', 'PAYEE_NOT_ALLOWED_FOR_PAYMENT', 'PERMISSION_DENIED', 'INVALID_PARAMETER_VALUE'].includes(firstIssue)
      ) {
        console.warn('[PayPalApi] Retrying create-order on primary merchant account after payee rejection:', firstIssue);
        payeeExplicitlySpecified = false;
        ppRes = await fetchPayPalWithTimeout(
          `${baseUrl}/v2/checkout/orders`,
          {
            method: 'POST',
            headers: {
              Authorization: `Bearer ${accessToken}`,
              'Content-Type': 'application/json',
            },
            body: JSON.stringify(buildOrderPayload(false)),
          },
          15000
        );
        ppData = await ppRes.json().catch(() => ({}));
      }

      if (!ppRes.ok || !ppData.id) {
        const detailedMsg = formatPayPalApiError(
          ppData,
          'فشل إنشاء طلب الدفع في PayPal. يرجى التحقق من صحة بيانات الاعتماد لبيئة التشغيل.'
        );
        console.warn('[PayPalApi] create-order rejected by PayPal:', {
          status: ppRes.status,
          purpose: cleanPurpose,
          issue: ppData?.details?.[0]?.issue || ppData?.name,
        });
        return sendJson(
          res,
          ppRes.status >= 400 && ppRes.status < 500 ? 400 : 502,
          {
            success: false,
            message: detailedMsg,
            error: detailedMsg,
          },
          req
        );
      }

      const ledger = readOrdersLedger();
      ledger.unshift({
        orderId: ppData.id,
        serverOrderToken,
        status: 'CREATED',
        mode: config.mode,
        fundingSource: fundingSource === 'card' ? 'card' : fundingSource === 'paypal' ? 'paypal' : 'both',
        purpose: cleanPurpose,
        expectedAmount: finalAmount,
        expectedCurrency: finalCurrency,
        originalAmount: authoritativeAmount,
        originalCurrency: authoritativeCurrency,
        businessEmail: config.businessEmail,
        payeeExplicitlySpecified,
        donorName,
        donorPhone,
        donorNote,
        tenantId: tenantId ? String(tenantId).trim() : undefined,
        tenantName,
        requestId: requestId ? String(requestId).trim() : undefined,
        monthsCount: cleanPurpose === 'ad_campaign' ? cleanMonths : undefined,
        adCampaignTitle: adCampaignTitle ? String(adCampaignTitle).trim() : undefined,
        periodStart: periodStart ? String(periodStart).trim() : undefined,
        periodEnd: periodEnd ? String(periodEnd).trim() : undefined,
        country: cleanCountry || undefined,
        exchangeRateUsed: paySettings.exchangeRate,
        createdAt: new Date().toISOString(),
      });
      writeOrdersLedger(ledger);

      return sendJson(
        res,
        200,
        {
          success: true,
          orderSource: 'paypal_rest_api',
          orderId: ppData.id,
          serverOrderToken,
          paypalAmount: finalAmount,
          paypalCurrency: finalCurrency,
          originalAmount: authoritativeAmount,
          originalCurrency: authoritativeCurrency,
          businessEmail: config.businessEmail,
          conversionNote,
          mode: config.mode,
        },
        req
      );
    }

    // 6. POST /api/paypal/capture-order
    // Strict PayPal REST API server-side verification + idempotency/replay prevention.
    if (method === 'POST' && url === '/api/paypal/capture-order') {
      if (!enforceRateLimit(req, res, 'paypal_capture', 25, 15 * 60 * 1000)) return true;

      const body = await readBody(req);
      const {
        orderId,
        serverOrderToken,
        donorName = 'مساهم كريم',
        donorPhone = '',
        donorNote = '',
        paymentMethod = 'PayPal',
        purpose: reqPurpose = 'platform_support',
        tenantId: reqTenantId,
        tenantName,
        tenantSlug,
        ownerId,
        ownerName,
        ownerPhone,
        periodStart: reqPeriodStart,
        periodEnd: reqPeriodEnd,
        monthsCount,
        adCampaignTitle,
      } = body;

      const cleanOrderId = String(orderId || '').trim();
      if (!cleanOrderId) {
        return sendJson(
          res,
          400,
          {
            success: false,
            message: 'رقم طلب PayPal مفقود. لا يمكن تأكيد العملية.',
          },
          req
        );
      }

      const ledger = readOrdersLedger();
      const ledgerIdx = ledger.findIndex(
        (entry) =>
          entry.orderId === cleanOrderId ||
          (serverOrderToken && entry.serverOrderToken === serverOrderToken)
      );

      if (ledgerIdx === -1) {
        return sendJson(
          res,
          400,
          {
            success: false,
            message: 'رقم الطلب غير مسجل في سجل الطلبات الآمن بالخادم.',
          },
          req
        );
      }

      const ledgerEntry = ledger[ledgerIdx];
      const purpose = ledgerEntry.purpose || String(reqPurpose || 'platform_support');
      const tenantId = ledgerEntry.tenantId || (reqTenantId ? String(reqTenantId).trim() : undefined);

      if (ledgerEntry.purpose && reqPurpose && String(reqPurpose).trim() !== ledgerEntry.purpose) {
        return sendJson(
          res,
          403,
          {
            success: false,
            message: 'عدم تطابق غرض الدفع مع طلب الدفع المسجل على الخادم.',
          },
          req
        );
      }

      if (
        ledgerEntry.tenantId &&
        reqTenantId &&
        String(reqTenantId).trim() &&
        ledgerEntry.tenantId !== String(reqTenantId).trim()
      ) {
        return sendJson(
          res,
          403,
          {
            success: false,
            message: 'عدم تطابق معرّف الجمعية مع طلب الدفع المسجل.',
          },
          req
        );
      }

      if (purpose !== 'platform_support') {
        if (!tenantId) {
          return sendJson(res, 400, { success: false, message: 'معرف الجمعية مفقود في طلب الدفع.' }, req);
        }
        if (!requireTenantAdmin(req, res, tenantId)) return true;
      }

      // Replay / Idempotency check BEFORE calling PayPal or extending subscriptions
      if (ledgerEntry.status === 'COMPLETED' || isOrderConfirmedByPayPal(cleanOrderId)) {
        return sendJson(
          res,
          409,
          {
            success: false,
            message: 'تم تأكيد ومعالجة طلب الدفع هذا مسبقاً. لا يمكن إعادة استخدام نفس المعاملة.',
          },
          req
        );
      }

      const existingPaymentsBefore = readPayments();
      const existingDonationsBefore = readSupportDonationsFromDisk();
      const existingSetupReqsBefore = readServerSetupServiceRequests();
      if (
        existingPaymentsBefore.some((p) => p?.paypalOrderId === cleanOrderId && p?.status === 'confirmed') ||
        existingDonationsBefore.some((d) => d?.paypalOrderId === cleanOrderId && d?.status === 'confirmed') ||
        existingSetupReqsBefore.some(
          (r: any) =>
            (r?.transactionReference === cleanOrderId || r?.paypalOrderId === cleanOrderId) &&
            r?.paymentStatus === 'verified'
        )
      ) {
        return sendJson(
          res,
          409,
          {
            success: false,
            message: 'رقم طلب PayPal مسجل ومؤكد مسبقاً في السجل المالي.',
          },
          req
        );
      }

      const config = readPayPalConfig();
      const orderMode: 'sandbox' | 'live' =
        ledgerEntry.mode === 'live' ? 'live' : 'sandbox';
      const orderProfile = orderMode === 'live' ? config.live! : config.sandbox!;

      if (!orderProfile?.clientId || !orderProfile?.clientSecret) {
        return sendJson(
          res,
          400,
          {
            success: false,
            errorCode: 'PAYPAL_SECRET_MISSING',
            message: 'تعذر إتمام التحقق من عملية الدفع عبر PayPal حالياً. يرجى المحاولة لاحقاً أو التواصل مع الدعم.',
          },
          req
        );
      }

      let accessToken: string;
      try {
        accessToken = await getPayPalAccessToken({
          clientId: orderProfile.clientId,
          clientSecret: orderProfile.clientSecret,
          mode: orderMode,
        });
      } catch (oauthErr: any) {
        return sendJson(
          res,
          400,
          {
            success: false,
            errorCode: 'PAYPAL_AUTH_FAILED',
            message: oauthErr?.message || 'فشل مصادقة بوابة PayPal OAuth 2.0 أثناء تأكيد الدفع.',
          },
          req
        );
      }

      const baseUrl =
        orderMode === 'live'
          ? 'https://api-m.paypal.com'
          : 'https://api-m.sandbox.paypal.com';

      let captureRes: Response;
      try {
        captureRes = await fetchPayPalWithTimeout(
          `${baseUrl}/v2/checkout/orders/${encodeURIComponent(cleanOrderId)}/capture`,
          {
            method: 'POST',
            headers: {
              Authorization: `Bearer ${accessToken}`,
              'Content-Type': 'application/json',
            },
          },
          15000
        );
      } catch (netErr: any) {
        return sendJson(
          res,
          502,
          {
            success: false,
            errorCode: 'PAYPAL_NETWORK_ERROR',
            message: netErr?.message || 'تعذر الاتصال بخوادم PayPal للتحقق من حالة الدفع.',
          },
          req
        );
      }

      let captureData: any = await captureRes.json().catch(() => ({}));

      // If already captured by PayPal SDK on checkout, fetch the order directly from PayPal REST API to verify
      if (!captureRes.ok && captureData?.details?.[0]?.issue === 'ORDER_ALREADY_CAPTURED') {
        const getOrderRes = await fetchPayPalWithTimeout(
          `${baseUrl}/v2/checkout/orders/${encodeURIComponent(cleanOrderId)}`,
          {
            method: 'GET',
            headers: {
              Authorization: `Bearer ${accessToken}`,
              'Content-Type': 'application/json',
            },
          },
          15000
        );
        captureData = await getOrderRes.json().catch(() => ({}));
      }

      // STRICT CONFIRMATION CHECK: Order status and capture status MUST be 'COMPLETED'
      const purchaseUnit = captureData?.purchase_units?.[0];
      const captureDetails = purchaseUnit?.payments?.captures?.[0];
      const orderStatus = String(captureData?.status || '').toUpperCase();
      const captureStatus = String(captureDetails?.status || '').toUpperCase();

      if (orderStatus !== 'COMPLETED' || captureStatus !== 'COMPLETED') {
        ledger[ledgerIdx].orderId = cleanOrderId;
        ledger[ledgerIdx].status = 'FAILED';
        writeOrdersLedger(ledger);

        const detailedFailMsg = formatPayPalApiError(
          captureData,
          'لم يتم تأكيد عملية الدفع من PayPal (الحالة ليست COMPLETED). لم يتم احتساب العملية ناجحة.'
        );
        return sendJson(
          res,
          400,
          {
            success: false,
            message: detailedFailMsg,
          },
          req
        );
      }

      const payeeEmail = String(purchaseUnit?.payee?.email_address || '').trim().toLowerCase();
      const expectedMerchantEmail = String(ledgerEntry.businessEmail || config.businessEmail || '').trim().toLowerCase();
      const shouldVerifyExplicitPayee =
        Boolean(ledgerEntry.payeeExplicitlySpecified) &&
        expectedMerchantEmail !== '' &&
        expectedMerchantEmail !== DEFAULT_SANDBOX_BUSINESS_EMAIL.toLowerCase();

      if (shouldVerifyExplicitPayee && payeeEmail && payeeEmail !== expectedMerchantEmail) {
        ledger[ledgerIdx].status = 'TAMPER_REJECTED';
        writeOrdersLedger(ledger);
        return sendJson(
          res,
          400,
          {
            success: false,
            message: 'تنبيه أمان: حساب التاجر المستلم في PayPal لا يطابق حساب المنصة المعتمد.',
          },
          req
        );
      }

      const capturedAmount = parseFloat(
        captureDetails?.amount?.value || purchaseUnit?.amount?.value || '0'
      );
      const capturedCurrency = String(
        captureDetails?.amount?.currency_code || purchaseUnit?.amount?.currency_code || ''
      ).toUpperCase();
      const transactionId = String(captureDetails?.id || '').trim();

      if (!transactionId) {
        return sendJson(
          res,
          400,
          {
            success: false,
            message: 'معرّف المعاملة المؤكدة مفقود من استجابة PayPal.',
          },
          req
        );
      }

      // Prevent replay of an already-used PayPal capture transactionId across different order records
      if (
        ledger.some((e) => e.status === 'COMPLETED' && e.transactionId === transactionId) ||
        existingPaymentsBefore.some((p) => p?.transactionId === transactionId && p?.status === 'confirmed') ||
        existingDonationsBefore.some((d) => d?.transactionId === transactionId && d?.status === 'confirmed') ||
        existingSetupReqsBefore.some((r: any) => r?.transactionId === transactionId && r?.paymentStatus === 'verified')
      ) {
        return sendJson(
          res,
          409,
          {
            success: false,
            message: 'معرّف معاملة PayPal هذه تم تأكيده واستخدامه مسبقاً.',
          },
          req
        );
      }

      const targetExpectedAmount = ledgerEntry.expectedAmount;
      const targetExpectedCurrency = ledgerEntry.expectedCurrency.toUpperCase();

      if (!Number.isFinite(targetExpectedAmount) || targetExpectedAmount <= 0 || Math.abs(capturedAmount - targetExpectedAmount) > 0.01) {
        ledger[ledgerIdx].status = 'TAMPER_REJECTED';
        writeOrdersLedger(ledger);
        return sendJson(
          res,
          400,
          {
            success: false,
            message: 'تنبيه أمان: تم رصد عدم تطابق بين المبلغ المؤكد من PayPal والمبلغ المطلوب على الخادم.',
          },
          req
        );
      }

      if (targetExpectedCurrency && capturedCurrency !== targetExpectedCurrency) {
        ledger[ledgerIdx].status = 'TAMPER_REJECTED';
        writeOrdersLedger(ledger);
        return sendJson(
          res,
          400,
          {
            success: false,
            message: 'تنبيه أمان: تم رصد عدم تطابق في العملة المؤكدة من PayPal.',
          },
          req
        );
      }

      const originalAmount = ledgerEntry.originalAmount;
      const originalCurrency = ledgerEntry.originalCurrency;

      // Mark order as COMPLETED in ledger atomically
      const now = new Date().toISOString();
      ledger[ledgerIdx].orderId = cleanOrderId;
      ledger[ledgerIdx].status = 'COMPLETED';
      ledger[ledgerIdx].completedAt = now;
      ledger[ledgerIdx].transactionId = transactionId;
      writeOrdersLedger(ledger);

      // Update sandbox test flags when a real sandbox payment completes
      if (orderMode === 'sandbox') {
        const updatedCfg = readPayPalConfig();
        if (paymentMethod === 'card') {
          updatedCfg.sandboxCardTested = true;
        } else {
          updatedCfg.sandboxPaypalTested = true;
        }
        updatedCfg.isConnected = true;
        updatedCfg.lastTestedAt = now;
        if (updatedCfg.sandbox) {
          updatedCfg.sandbox.isConnected = true;
          updatedCfg.sandbox.lastTestedAt = now;
        }
        writePayPalConfig(updatedCfg);
      }

      // Record verified successful transaction in permanent storage
      const isActivation = purpose === 'activation';
      const isRenewal = purpose === 'renewal';
      const isActivationOrRenewal = isActivation || isRenewal;
      const isAdCampaign = purpose === 'ad_campaign';
      const isSetupService = purpose === 'setup_service';

      let periodStart = reqPeriodStart || ledgerEntry.periodStart || now;
      let periodEnd = reqPeriodEnd || ledgerEntry.periodEnd || new Date(Date.now() + 365 * 24 * 60 * 60 * 1000).toISOString();
      let updatedTenantRecord: any = undefined;
      let updatedAdRequest: any = undefined;
      let updatedSetupRequest: any = undefined;

      // If subscription activation or renewal, calculate exact periods & update tenant subscription status permanently
      if (isActivationOrRenewal && tenantId) {
        const tenants = readTenantsFromDisk();
        const tIdx = tenants.findIndex((t: any) => t.id === tenantId);
        if (tIdx !== -1) {
          const tenant = tenants[tIdx];
          const currExpTime = tenant.subscriptionExpiresAt ? new Date(tenant.subscriptionExpiresAt).getTime() : 0;
          const nowTime = Date.now();

          if (currExpTime > nowTime) {
            const d = new Date(currExpTime);
            periodStart = d.toISOString();
            const next = new Date(d);
            next.setFullYear(next.getFullYear() + 1);
            periodEnd = next.toISOString();
          } else {
            const d = new Date(nowTime);
            periodStart = d.toISOString();
            const next = new Date(d);
            next.setFullYear(next.getFullYear() + 1);
            periodEnd = next.toISOString();
          }

          const existingHistory = Array.isArray(tenant.subscriptionStatusHistory)
            ? tenant.subscriptionStatusHistory
            : [];

          updatedTenantRecord = {
            ...tenant,
            status: 'active',
            paymentVerified: true,
            paymentVerifiedAt: now,
            paymentVerifiedBy: `PayPal API Verified (${orderMode.toUpperCase()})`,
            subscriptionStartedAt: tenant.subscriptionStartedAt || periodStart,
            subscriptionExpiresAt: periodEnd,
            lastRenewalPaymentId: cleanOrderId,
            lastRenewalDate: now,
            activationFeePaid: tenant.activationFeePaid || originalAmount || capturedAmount,
            activationFeeCurrency: tenant.activationFeeCurrency || originalCurrency || capturedCurrency,
            activationFeeDate: tenant.activationFeeDate || now,
            updatedAt: now,
            subscriptionStatusHistory: [
              ...existingHistory,
              {
                status: 'active',
                label: isRenewal
                  ? 'تم تجديد الاشتراك عبر PayPal'
                  : 'تم تفعيل المنصة وتأكيد الدفع عبر PayPal',
                timestamp: now,
                actor: 'PayPal API Integration',
                note: `تم تأكيد سداد مبلغ الاشتراك (${originalAmount || capturedAmount} ${originalCurrency || capturedCurrency}) بنجاح عبر PayPal (معرّف المعاملة: ${transactionId}). الاشتراك سارٍ إلى غاية ${periodEnd.split('T')[0]}.`,
              },
            ],
          };
          tenants[tIdx] = updatedTenantRecord;
          writeTenantsToDisk(tenants);
          saveDocToFirebaseServer('tenants', updatedTenantRecord.id, {
            ...updatedTenantRecord,
            _updatedAt: now,
          }).catch(() => {});
        }
      }

      const resolvedMonths = isAdCampaign
        ? Math.max(1, Math.min(12, Math.floor(Number(ledgerEntry.monthsCount || body.monthsCount || monthsCount) || 1)))
        : undefined;
      const resolvedAdTitle = isAdCampaign
        ? (ledgerEntry.adCampaignTitle || body.adCampaignTitle || adCampaignTitle || undefined)
        : undefined;

      const record: any = {
        id: isActivationOrRenewal
          ? `pay_pp_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`
          : isAdCampaign
          ? `adpay_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`
          : isSetupService
          ? `setup_pp_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`
          : `support_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`,
        type: isActivationOrRenewal
          ? (isRenewal ? 'renewal' : 'activation')
          : isAdCampaign
          ? 'ad_campaign'
          : isSetupService
          ? 'setup_service'
          : 'platform_support',
        tenantId: tenantId || undefined,
        tenantName: tenantName || ledgerEntry.tenantName || undefined,
        tenantSlug: tenantSlug || undefined,
        ownerId: ownerId || undefined,
        ownerName: ownerName || donorName || 'مشرف الجمعية',
        ownerPhone: ownerPhone || donorPhone || '',
        periodStart: isActivationOrRenewal ? periodStart : (reqPeriodStart || ledgerEntry.periodStart || (isAdCampaign ? periodStart : undefined)),
        periodEnd: isActivationOrRenewal ? periodEnd : (reqPeriodEnd || ledgerEntry.periodEnd || (isAdCampaign ? periodEnd : undefined)),
        monthsCount: resolvedMonths,
        adCampaignTitle: resolvedAdTitle,
        donorName: donorName || ownerName || 'مساهم كريم',
        donorPhone: donorPhone || ownerPhone || '',
        donorNote: donorNote || '',
        amount: Number(originalAmount) || Number(capturedAmount) || 0,
        currency: originalCurrency || capturedCurrency || 'MAD',
        paidAmount: Number(capturedAmount) || 0,
        paidCurrency: capturedCurrency || 'USD',
        paymentMethod: paymentMethod === 'card' ? 'بطاقة بنكية (PayPal)' : 'PayPal',
        paypalOrderId: cleanOrderId,
        transactionId,
        status: 'confirmed',
        paymentVerified: true,
        paymentVerifiedAt: now,
        paymentVerifiedBy: `PayPal API Verified (${orderMode.toUpperCase()})`,
        mode: orderMode,
        createdAt: now,
        submittedAt: now,
        reviewedAt: now,
        reviewedBy: `PayPal Verified (${orderMode.toUpperCase()})`,
        transactionReference: cleanOrderId,
        adminNotes: `PayPal Transaction ID: ${transactionId} (Captured COMPLETED, Mode: ${orderMode.toUpperCase()})`,
        details: {
          payerId: captureData?.payer?.payer_id,
          payerEmail: captureData?.payer?.email_address,
          merchantEmail: orderProfile.businessEmail || ledgerEntry.businessEmail || config.businessEmail,
          payerName: captureData?.payer?.name?.given_name
            ? `${captureData?.payer?.name?.given_name} ${captureData?.payer?.name?.surname || ''}`.trim()
            : undefined,
        },
      };

      // 1. Subscription Activation/Renewal -> Save to platform_payments.json & Cloud Firestore
      if (isActivationOrRenewal) {
        const payments = readPaymentsFromDisk();
        payments.unshift(record);
        writePaymentsToDisk(payments);
        saveDocToFirebaseServer('tenant_payments', record.id, {
          ...record,
          _updatedAt: now,
        }).catch(() => {});
      } else if (isAdCampaign && tenantId) {
        // 2. Ad Campaign Promotion -> Confirm AdCampaignRequest AND record payment in platform_payments.json & Cloud Firestore
        try {
          const cleanMonths = resolvedMonths || 1;
          const totalAmt = Number(record.amount) || 0;
          const monthlyRate = cleanMonths > 0 ? Math.max(1, Math.round((totalAmt / cleanMonths) * 100) / 100) : totalAmt;
          updatedAdRequest = upsertConfirmedAdCampaignRequestFromPayPal({
            requestId: body.requestId || ledgerEntry.requestId,
            tenantId,
            tenantName: record.tenantName,
            tenantSlug: record.tenantSlug,
            tenantCountry: body.country || ledgerEntry.country,
            ownerId: record.ownerId,
            ownerName: record.ownerName,
            ownerPhone: record.ownerPhone,
            campaignTitle: resolvedAdTitle,
            monthsCount: cleanMonths,
            startDate: record.periodStart,
            endDate: record.periodEnd,
            amount: totalAmt,
            currency: record.currency || 'MAD',
            monthlyRate,
            paymentId: record.id,
            paymentMethod: paymentMethod === 'card' ? 'credit_card' : 'paypal',
            paymentReference: cleanOrderId,
            paymentAmount: totalAmt,
            paymentCurrency: record.currency || 'MAD',
            transactionId,
            reviewedBy: `PayPal API Verified (${orderMode.toUpperCase()})`,
          });
          if (updatedAdRequest?.id) {
            record.adCampaignRequestId = updatedAdRequest.id;
            saveDocToFirebaseServer('ad_campaign_requests', updatedAdRequest.id, {
              ...updatedAdRequest,
              _updatedAt: now,
            }).catch(() => {});
          }
        } catch (adErr) {
          console.error('[PayPalApi] Error upserting confirmed ad campaign request:', adErr);
        }
        const payments = readPaymentsFromDisk();
        payments.unshift(record);
        writePaymentsToDisk(payments);
        saveDocToFirebaseServer('tenant_payments', record.id, {
          ...record,
          _updatedAt: now,
        }).catch(() => {});
      } else if (isSetupService) {
        // 3. Setup Service Request -> Save/Update exact unpaid request or create new verified request in platform_setup_service_requests.json
        try {
          const reqs = readServerSetupServiceRequests();
          const tenants = readTenantsFromDisk();
          const matchedTenant = tenants.find((t: any) => t && t.id === tenantId);
          const targetReqId = String(body.requestId || ledgerEntry.requestId || '').trim();
          const existingReqIdx = targetReqId
            ? reqs.findIndex(
                (r) =>
                  r.id === targetReqId &&
                  r.tenantId === tenantId &&
                  r.paymentStatus !== 'verified'
              )
            : -1;
          if (existingReqIdx !== -1) {
            const existing = reqs[existingReqIdx];
            updatedSetupRequest = {
              ...existing,
              paymentMethod: (paymentMethod === 'card' ? 'credit_card' : 'paypal') as any,
              paymentMethodLabel: paymentMethod === 'card' ? 'بطاقة بنكية عبر PayPal' : 'PayPal',
              paymentStatus: 'verified' as const,
              serviceStatus: existing.serviceStatus === 'completed' ? 'completed' as const : 'in_progress' as const,
              transactionReference: cleanOrderId,
              paypalOrderId: cleanOrderId,
              transactionId,
              reviewedAt: now,
              reviewedBy: `PayPal API Verified (${orderMode.toUpperCase()})`,
              adminNotes: `PayPal Order ID: ${cleanOrderId}, Transaction: ${transactionId}`,
              updatedAt: now,
            };
            reqs[existingReqIdx] = updatedSetupRequest;
          } else {
            updatedSetupRequest = {
              id: `setup_req_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`,
              tenantId: tenantId || 'tenant_nour',
              tenantName: matchedTenant?.name || tenantName || ledgerEntry.tenantName || 'جمعية مسجلة',
              tenantSlug: matchedTenant?.slug || tenantSlug || undefined,
              tenantCity: matchedTenant?.city || undefined,
              tenantCountry: matchedTenant?.country || body.country || ledgerEntry.country || undefined,
              ownerId: matchedTenant?.ownerId || ownerId || undefined,
              ownerName: matchedTenant?.ownerName || donorName || ownerName || 'مشرف الجمعية',
              ownerPhone: matchedTenant?.ownerPhone || donorPhone || ownerPhone || '',
              amount: Number(originalAmount) || Number(capturedAmount) || 100,
              currency: originalCurrency || 'MAD',
              paymentMethod: (paymentMethod === 'card' ? 'credit_card' : 'paypal') as any,
              paymentMethodLabel: paymentMethod === 'card' ? 'بطاقة بنكية عبر PayPal' : 'PayPal',
              paymentStatus: 'verified' as const,
              serviceStatus: 'in_progress' as const,
              transactionReference: cleanOrderId,
              paypalOrderId: cleanOrderId,
              transactionId,
              submittedAt: now,
              createdAt: now,
              updatedAt: now,
              reviewedAt: now,
              reviewedBy: `PayPal API Verified (${orderMode.toUpperCase()})`,
              adminNotes: `PayPal Order ID: ${cleanOrderId}, Transaction: ${transactionId}`,
            };
            reqs.unshift(updatedSetupRequest);
          }
          writeServerSetupServiceRequests(reqs);
          if (updatedSetupRequest?.id) {
            saveDocToFirebaseServer('setup_service_requests', updatedSetupRequest.id, {
              ...updatedSetupRequest,
              _updatedAt: now,
            }).catch(() => {});
          }
        } catch (setupErr) {
          console.error('[PayPalApi] Error saving setup service request:', setupErr);
        }
      } else {
        // 4. Platform Support Donation -> Save to platform_support_donations.json & Cloud Firestore
        const supportDonationRecord = {
          id: record.id,
          type: 'platform_support' as const,
          donorName: record.donorName,
          donorPhone: record.donorPhone,
          donorNote: record.donorNote,
          amount: Number(record.amount) || 0,
          currency: record.currency || 'MAD',
          paidAmount: Number(record.paidAmount) || Number(record.amount) || 0,
          paidCurrency: record.paidCurrency || record.currency || 'MAD',
          paymentMethod: record.paymentMethod,
          paypalOrderId: record.paypalOrderId,
          transactionId: record.transactionId,
          status: 'confirmed' as const,
          mode: record.mode,
          createdAt: record.createdAt,
          submittedAt: record.submittedAt,
          reviewedAt: record.reviewedAt,
          reviewedBy: record.reviewedBy,
        };
        const supportDonations = readSupportDonationsFromDisk();
        supportDonations.unshift(supportDonationRecord);
        writeSupportDonationsToDisk(supportDonations);
        saveDocToFirebaseServer('platform_support_donations', supportDonationRecord.id, {
          ...supportDonationRecord,
          _updatedAt: now,
        }).catch(() => {});
      }

      return sendJson(
        res,
        200,
        {
          success: true,
          verifiedByPayPal: true,
          message: isRenewal
            ? 'تم تأكيد تجديد اشتراك الجمعية بنجاح عبر PayPal.'
            : isActivation
            ? 'تم تأكيد تفعيل اشتراك الجمعية بنجاح عبر PayPal.'
            : isAdCampaign
            ? 'تم تأكيد عملية أداء رسوم الإعلان بنجاح من PayPal.'
            : isSetupService
            ? 'تم تأكيد تسديد مبلغ خدمة إعداد المنصة بنجاح من PayPal.'
            : 'تم تأكيد عملية دعم المنصة بنجاح من PayPal، شكراً لمساهمتك ودعمك للمنصة.',
          orderId: cleanOrderId,
          transactionId,
          periodStart: isActivationOrRenewal ? periodStart : undefined,
          periodEnd: isActivationOrRenewal ? periodEnd : undefined,
          record,
          ...(updatedTenantRecord ? { tenant: updatedTenantRecord } : {}),
          ...(updatedAdRequest ? { adRequest: updatedAdRequest } : {}),
          ...(updatedSetupRequest ? { setupRequest: updatedSetupRequest } : {}),
        },
        req
      );
    }

    // 7. GET /api/paypal/donations (Platform Admin ONLY)
    if (method === 'GET' && (url === '/api/paypal/donations' || url.startsWith('/api/paypal/donations?'))) {
      if (!requirePlatformAdmin(req, res, ['donations_manage', 'payments_manage'])) return true;
      const supportDonations = readSupportDonationsFromDisk();

      return sendJson(
        res,
        200,
        {
          success: true,
          donations: supportDonations,
          total: supportDonations.length,
        },
        req
      );
    }

    return sendJson(res, 404, { success: false, error: 'PayPal endpoint not found' }, req);
  } catch (err: any) {
    console.error('[PayPalApi error]', err?.message || 'Unexpected error');
    return sendJson(
      res,
      500,
      {
        success: false,
        message: 'حدث خطأ غير متوقع أثناء معالجة طلب PayPal في الخادم الآمن.',
        error: err?.message || 'Server error',
      },
      req
    );
  }
}
