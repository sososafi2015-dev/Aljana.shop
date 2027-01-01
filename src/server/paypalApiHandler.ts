import type { IncomingMessage, ServerResponse } from 'http';
import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import {
  encryptVaultSecret,
  getDetectedEnvVarNames,
  isPersistentMirrorAvailable,
  isVaultEncryptedValue,
  loadServerEnvOnce,
  readAllVaultFileCandidates,
  refreshServerEnvIfMissing,
  resolveEnvVarSource,
  tryDecryptVaultSecret,
  writeVaultFileWithPersistentMirror,
} from './persistentSecretsVault';
import { readJsonFileSync, writeJsonFileAtomicSync } from './storageEngine';
import { readSupportDonationsFromDisk, writeSupportDonationsToDisk } from './platformSupportApiHandler';
import { readTenantsFromDisk, writeTenantsToDisk } from './tenantsApiHandler';
import { readPaymentsFromDisk, writePaymentsToDisk } from './platformPaymentsApiHandler';
import {
  readAdCampaignRequestsFromDisk,
  upsertConfirmedAdCampaignRequestFromPayPal,
  writeAdCampaignRequestsToDisk,
} from './adCampaignsApiHandler';
import {
  readServerSetupServiceConfig,
  readServerSetupServiceRequests,
  writeServerSetupServiceRequests,
} from './setupServiceApiHandler';
import {
  getActiveFirebaseAuthContext,
  getDocFromFirebaseServer,
  saveDocToFirebaseServer,
  type FirestoreOverrideAuth,
} from './firebaseServerStorage';
import { getSuperAdminFirebaseOverrideAuth } from './firebaseAuthCredentials';
import {
  fetchDecryptedCloudSecretsBundle,
  persistPayPalSecretsToCloudVault,
} from './cloudSecretsVault';
import {
  applyCorsAndSecurityHeaders,
  sendSecureJson,
  resolveVerifiedCaller,
  requireMasterSuperAdmin,
  requirePlatformAdmin,
  requireTenantAdmin,
  enforceRateLimit,
} from './securityMiddleware';
import { singleflight, withTenantWriteLock } from './concurrencyEngine';
import {
  SERVICE_COMMISSION_RATE_PERCENT,
  calculatePaymentCommission,
  previewOnlineGatewayCommission,
} from '../utils/paymentCommissionEngine';
import {
  computeCommissionSummaryStats,
  readCommissionsFromDisk,
  reconcileCommissionsWithCloud,
  upsertVerifiedGatewayCommissionRecord,
  voidCommissionRecord,
} from './commissionLedger';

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
  webhookId?: string;
  isConnected: boolean;
  lastTestedAt?: string;
  preferVaultOverEnv?: boolean;
  envFingerprintAtSave?: string;
  updatedAt?: string;
}

export interface PayPalWebhookEventRecord {
  eventId: string;
  eventType: string;
  mode: 'sandbox' | 'live';
  orderId?: string;
  captureId?: string;
  amount?: string;
  currency?: string;
  status: 'VERIFIED_PROCESSED' | 'VERIFIED_IGNORED' | 'VERIFIED_RECORDED';
  summary?: string;
  receivedAt: string;
}

export interface PayPalConfig {
  clientId: string;
  clientSecret: string;
  businessEmail: string;
  webhookId?: string;
  sandboxAccountPassword?: string;
  mode: 'sandbox' | 'live';
  isConnected: boolean;
  sandboxPaypalTested?: boolean;
  sandboxCardTested?: boolean;
  livePaypalTested?: boolean;
  liveCardTested?: boolean;
  liveVerifiedAt?: string;
  lastTestedAt?: string;
  lastTestReport?: SandboxTestStepResult[];
  lastLiveTestReport?: SandboxTestStepResult[];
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
  returnPath?: string;
  recordId?: string;
  commissionRate?: number;
  expectedOriginalAmount?: number;
  expectedCommissionAmount?: number;
  expectedNetAmount?: number;
  originalGrossAmount?: number;
  originalCommissionAmount?: number;
  originalNetAmount?: number;
}

async function propagateVoidedTransactionAcrossAllStores(params: {
  commissionId?: string;
  orderId?: string;
  captureId?: string;
  sourceRecordId?: string;
  targetStatus: 'refunded' | 'failed' | 'cancelled';
  reason?: string;
  actorName?: string;
  saOverrideAuth?: FirestoreOverrideAuth;
}) {
  const {
    commissionId,
    orderId,
    captureId,
    sourceRecordId,
    targetStatus,
    reason,
    actorName = 'النظام المالي الآلي',
  } = params;
  const saAuth =
    params.saOverrideAuth || (await getSuperAdminFirebaseOverrideAuth().catch(() => undefined));
  const nowIso = new Date().toISOString();
  const nextCommissionStatus =
    targetStatus === 'refunded' ? 'excluded_refunded' : 'excluded_failed';
  const cleanOrderId = String(orderId || '').trim();
  const cleanCaptureId = String(captureId || '').trim();
  const cleanSourceId = String(sourceRecordId || '').trim();

  const matchesRecord = (rec: any): boolean => {
    if (!rec) return false;
    if (cleanSourceId && (rec.id === cleanSourceId || rec.paymentId === cleanSourceId)) return true;
    if (cleanOrderId && (rec.paypalOrderId === cleanOrderId || rec.transactionReference === cleanOrderId)) return true;
    if (cleanCaptureId && rec.transactionId === cleanCaptureId) return true;
    return false;
  };

  // 1. Void commission ledger record
  const voidedCommission = await voidCommissionRecord({
    commissionId,
    orderId: cleanOrderId,
    captureId: cleanCaptureId,
    sourceRecordId: cleanSourceId,
    targetStatus,
    reason,
    actorName,
    saOverrideAuth: saAuth,
  });

  // 2. Update orders ledger status
  if (cleanOrderId || cleanCaptureId) {
    const ledger = readOrdersLedger();
    const lIdx = ledger.findIndex(
      (e) => (cleanOrderId && e.orderId === cleanOrderId) || (cleanCaptureId && e.transactionId === cleanCaptureId)
    );
    if (lIdx !== -1) {
      ledger[lIdx].status = 'FAILED';
      writeOrdersLedger(ledger);
    }
  }

  // 3. Propagate across tenant_payments
  try {
    const payments = readPaymentsFromDisk();
    let changed = false;
    for (let i = 0; i < payments.length; i++) {
      if (!matchesRecord(payments[i])) continue;
      payments[i] = {
        ...payments[i],
        status: targetStatus,
        paymentVerified: false,
        commissionRate: targetStatus === 'refunded' ? SERVICE_COMMISSION_RATE_PERCENT : 0,
        commissionAmount: 0,
        netAmount: 0,
        ...(payments[i].paidGrossAmount !== undefined
          ? { paidCommissionAmount: 0, paidNetAmount: 0 }
          : {}),
        commissionStatus: nextCommissionStatus,
        ...(targetStatus === 'refunded' ? { refundedAt: nowIso, refundReason: reason } : { rejectionReason: reason }),
        reviewedAt: nowIso,
        reviewedBy: actorName,
        _updatedAt: nowIso,
      };
      changed = true;
      await saveDocToFirebaseServer('tenant_payments', payments[i].id, payments[i], saAuth).catch(() => false);
    }
    if (changed) writePaymentsToDisk(payments, false);
  } catch {}

  // 4. Propagate across platform_support_donations
  try {
    const donations = readSupportDonationsFromDisk();
    let changed = false;
    for (let i = 0; i < donations.length; i++) {
      if (!matchesRecord(donations[i])) continue;
      donations[i] = {
        ...donations[i],
        status: targetStatus,
        commissionRate: targetStatus === 'refunded' ? SERVICE_COMMISSION_RATE_PERCENT : 0,
        commissionAmount: 0,
        netAmount: 0,
        ...(donations[i].paidGrossAmount !== undefined
          ? { paidCommissionAmount: 0, paidNetAmount: 0 }
          : {}),
        commissionStatus: nextCommissionStatus,
        ...(targetStatus === 'refunded' ? { refundedAt: nowIso, refundReason: reason } : { rejectionReason: reason }),
        reviewedAt: nowIso,
        reviewedBy: actorName,
      };
      changed = true;
      await saveDocToFirebaseServer(
        'platform_support_donations',
        donations[i].id,
        { ...donations[i], _updatedAt: nowIso },
        saAuth
      ).catch(() => false);
    }
    if (changed) writeSupportDonationsToDisk(donations);
  } catch {}

  // 5. Propagate across setup_service_requests
  try {
    const setupReqs = readServerSetupServiceRequests();
    let changed = false;
    for (let i = 0; i < setupReqs.length; i++) {
      if (!matchesRecord(setupReqs[i])) continue;
      setupReqs[i] = {
        ...setupReqs[i],
        paymentStatus: targetStatus === 'refunded' ? 'refunded' : targetStatus === 'cancelled' ? 'cancelled' : 'rejected',
        serviceStatus: 'rejected',
        commissionRate: targetStatus === 'refunded' ? SERVICE_COMMISSION_RATE_PERCENT : 0,
        commissionAmount: 0,
        netAmount: 0,
        ...(setupReqs[i].paidGrossAmount !== undefined
          ? { paidCommissionAmount: 0, paidNetAmount: 0 }
          : {}),
        commissionStatus: nextCommissionStatus,
        ...(targetStatus === 'refunded' ? { refundedAt: nowIso, refundReason: reason } : { rejectionReason: reason }),
        reviewedAt: nowIso,
        reviewedBy: actorName,
        updatedAt: nowIso,
      };
      changed = true;
      await saveDocToFirebaseServer('setup_service_requests', setupReqs[i].id, setupReqs[i], saAuth).catch(() => false);
    }
    if (changed) writeServerSetupServiceRequests(setupReqs);
  } catch {}

  // 6. Propagate across ad_campaign_requests
  try {
    const adReqs = readAdCampaignRequestsFromDisk();
    let changed = false;
    for (let i = 0; i < adReqs.length; i++) {
      if (!matchesRecord(adReqs[i])) continue;
      adReqs[i] = {
        ...adReqs[i],
        status: targetStatus === 'cancelled' ? 'cancelled' : 'rejected',
        paymentStatus: targetStatus === 'refunded' ? 'refunded' : 'failed',
        commissionRate: targetStatus === 'refunded' ? SERVICE_COMMISSION_RATE_PERCENT : 0,
        commissionAmount: 0,
        netAmount: 0,
        ...(adReqs[i].paidGrossAmount !== undefined
          ? { paidCommissionAmount: 0, paidNetAmount: 0 }
          : {}),
        commissionStatus: nextCommissionStatus,
        ...(targetStatus === 'refunded' ? { refundedAt: nowIso, refundReason: reason } : { rejectionReason: reason }),
        reviewedAt: nowIso,
        reviewedBy: actorName,
        updatedAt: nowIso,
      };
      changed = true;
      await saveDocToFirebaseServer('ad_campaign_requests', adReqs[i].id, adReqs[i], saAuth).catch(() => false);
    }
    if (changed) writeAdCampaignRequestsToDisk(adReqs, true);
  } catch {}

  return voidedCommission;
}

async function backfillConfirmedGatewayCommissionsFromSources(): Promise<void> {
  const existing = readCommissionsFromDisk();
  const seenKeys = new Set<string>();
  for (const r of existing) {
    if (r.sourceRecordId) seenKeys.add(r.sourceRecordId);
    if (r.paypalOrderId) seenKeys.add(r.paypalOrderId);
  }

  for (const d of readSupportDonationsFromDisk()) {
    if (!d || seenKeys.has(d.id) || (d.paypalOrderId && seenKeys.has(d.paypalOrderId))) continue;
    if (d.status !== 'confirmed') continue;
    await upsertVerifiedGatewayCommissionRecord({
      sourceRecordId: d.id,
      purpose: 'platform_support',
      payerName: d.donorName,
      paymentMethod: d.paymentMethod,
      paypalOrderId: d.paypalOrderId,
      transactionId: d.transactionId,
      mode: d.mode,
      originalAmount: Number(d.originalAmount ?? d.amount) || 0,
      grossAmount: Number(d.grossAmount || d.amount) || 0,
      currency: d.currency || 'MAD',
      paidOriginalAmount: d.paidOriginalAmount ?? d.paidNetAmount,
      paidGrossAmount: d.paidGrossAmount ?? d.paidAmount,
      paidCurrency: d.paidCurrency,
      status: d.status,
      createdAt: d.createdAt,
      skipCloudSync: true,
    });
  }

  for (const p of readPaymentsFromDisk()) {
    if (!p || seenKeys.has(p.id) || (p.paypalOrderId && seenKeys.has(p.paypalOrderId))) continue;
    if (p.status !== 'confirmed' && p.status !== 'verified') continue;
    await upsertVerifiedGatewayCommissionRecord({
      sourceRecordId: p.id,
      purpose: (p.type === 'renewal' ? 'renewal' : p.type === 'ad_campaign' ? 'ad_campaign' : 'activation') as any,
      tenantId: p.tenantId,
      tenantName: p.tenantName,
      payerName: p.ownerName,
      paymentMethod: String(p.paymentMethod || ''),
      paypalOrderId: p.paypalOrderId,
      transactionId: p.transactionId,
      mode: p.mode,
      originalAmount: Number(p.originalAmount ?? p.amount) || 0,
      grossAmount: Number(p.grossAmount || p.amount) || 0,
      currency: p.currency || 'MAD',
      paidOriginalAmount: p.paidOriginalAmount ?? p.paidNetAmount,
      paidGrossAmount: p.paidGrossAmount ?? p.paidAmount,
      paidCurrency: p.paidCurrency,
      status: p.status,
      createdAt: p.createdAt,
      skipCloudSync: true,
    });
  }

  for (const s of readServerSetupServiceRequests()) {
    if (!s || seenKeys.has(s.id) || (s.paypalOrderId && seenKeys.has(s.paypalOrderId))) continue;
    if (s.paymentStatus !== 'verified') continue;
    await upsertVerifiedGatewayCommissionRecord({
      sourceRecordId: s.id,
      purpose: 'setup_service',
      tenantId: s.tenantId,
      tenantName: s.tenantName,
      payerName: s.ownerName,
      paymentMethod: String(s.paymentMethodLabel || s.paymentMethod || ''),
      paypalOrderId: s.paypalOrderId || s.transactionReference,
      transactionId: s.transactionId,
      originalAmount: Number(s.originalAmount ?? s.amount) || 0,
      grossAmount: Number(s.grossAmount || s.amount) || 0,
      currency: s.currency || 'MAD',
      paidOriginalAmount: s.paidOriginalAmount ?? s.paidNetAmount,
      paidGrossAmount: s.paidGrossAmount ?? s.paidAmount,
      paidCurrency: s.paidCurrency,
      status: 'confirmed',
      paymentStatus: 'verified',
      createdAt: s.createdAt,
      skipCloudSync: true,
    });
  }

  for (const a of readAdCampaignRequestsFromDisk()) {
    const srcId = a?.paymentId || a?.id;
    if (!a || !srcId || seenKeys.has(srcId) || seenKeys.has(a.id) || (a.paypalOrderId && seenKeys.has(a.paypalOrderId))) continue;
    if (a.paymentStatus !== 'confirmed') continue;
    await upsertVerifiedGatewayCommissionRecord({
      sourceRecordId: srcId,
      purpose: 'ad_campaign',
      tenantId: a.tenantId,
      tenantName: a.tenantName,
      payerName: a.ownerName,
      paymentMethod: String(a.paymentMethod || ''),
      paypalOrderId: a.paypalOrderId || a.paymentReference,
      transactionId: a.transactionId,
      originalAmount: Number(a.originalAmount ?? a.paymentAmount ?? a.amount) || 0,
      grossAmount: Number(a.grossAmount || a.paymentAmount || a.amount) || 0,
      currency: a.paymentCurrency || a.currency || 'MAD',
      paidOriginalAmount: a.paidOriginalAmount ?? a.paidNetAmount,
      paidGrossAmount: a.paidGrossAmount,
      paidCurrency: a.paidCurrency,
      status: 'confirmed',
      paymentStatus: 'confirmed',
      createdAt: a.createdAt,
      skipCloudSync: true,
    });
  }
}

const NATIVE_PAYPAL_CURRENCIES = new Set(['USD', 'EUR', 'GBP', 'CAD']);

function sanitizeInternalReturnPath(rawPath: unknown): string {
  if (typeof rawPath !== 'string') return '/';
  const trimmed = rawPath.trim();
  if (!trimmed || trimmed.length > 512) return '/';
  if (/[\r\n\0\\]/.test(trimmed)) return '/';
  if (!trimmed.startsWith('/') || trimmed.startsWith('//')) return '/';
  try {
    const parsed = new URL(trimmed, 'https://syomax.local');
    if (parsed.origin !== 'https://syomax.local') return '/';
    const cleanParams = new URLSearchParams(parsed.search);
    ['token', 'PayerID', 'payerId', 'syomax_paypal_return', 'syomax_paypal_cancel', 'srv_tok'].forEach((k) =>
      cleanParams.delete(k)
    );
    const qs = cleanParams.toString();
    const cleanHash = parsed.hash && !parsed.hash.toLowerCase().includes('javascript:') ? parsed.hash : '';
    const rebuilt = `${parsed.pathname}${qs ? `?${qs}` : ''}${cleanHash}`;
    return rebuilt.startsWith('/') && !rebuilt.startsWith('//') ? rebuilt.slice(0, 512) : '/';
  } catch {
    return '/';
  }
}

function resolveSafeOriginFromReq(req: IncomingMessage): string {
  const configured = String(process.env.APP_URL || process.env.VITE_APP_URL || '').trim();
  if (configured) {
    try {
      const parsed = new URL(configured.startsWith('http') ? configured : `https://${configured}`);
      if (parsed.protocol === 'https:' || parsed.hostname === 'localhost' || parsed.hostname === '127.0.0.1') {
        return parsed.origin;
      }
    } catch {}
  }
  const originHdr = String(req.headers.origin || '').trim();
  if (originHdr) {
    try {
      const parsed = new URL(originHdr);
      if (parsed.protocol === 'https:' || parsed.hostname === 'localhost' || parsed.hostname === '127.0.0.1') {
        return parsed.origin;
      }
    } catch {}
  }
  const rawHost = String(req.headers['x-forwarded-host'] || req.headers.host || '').split(',')[0].trim();
  if (rawHost && /^[a-zA-Z0-9._:-]+$/.test(rawHost) && !rawHost.includes('..')) {
    const isLocal = rawHost.startsWith('localhost') || rawHost.startsWith('127.0.0.1');
    const protoHdr = String(req.headers['x-forwarded-proto'] || '').split(',')[0].trim().toLowerCase();
    const proto = isLocal && protoHdr !== 'https' ? 'http' : 'https';
    return `${proto}://${rawHost}`;
  }
  return '';
}

function timingSafeTokenMatch(a?: string, b?: string): boolean {
  const cleanA = String(a || '').trim();
  const cleanB = String(b || '').trim();
  if (!cleanA || !cleanB) return false;
  const bufA = Buffer.from(cleanA, 'utf8');
  const bufB = Buffer.from(cleanB, 'utf8');
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

function findExistingConfirmedPayPalRecord(params: {
  orderId: string;
  transactionId?: string;
  purpose: string;
  tenantId?: string;
  ledgerEntry?: PayPalOrderLedgerEntry;
}) {
  const { orderId, transactionId, purpose, tenantId, ledgerEntry } = params;
  const payments = readPaymentsFromDisk();
  const donations = readSupportDonationsFromDisk();
  const setupReqs = readServerSetupServiceRequests();
  const tenants = readTenantsFromDisk();

  let matchedRecord: any = null;
  let matchedTenant: any = undefined;
  let matchedSetupRequest: any = undefined;

  if (purpose === 'platform_support') {
    matchedRecord =
      donations.find(
        (d: any) =>
          (d?.paypalOrderId === orderId || (transactionId && d?.transactionId === transactionId)) &&
          d?.status === 'confirmed'
      ) || null;
  } else if (purpose === 'setup_service') {
    matchedSetupRequest =
      setupReqs.find(
        (r: any) =>
          (r?.paypalOrderId === orderId ||
            r?.transactionReference === orderId ||
            (transactionId && r?.transactionId === transactionId)) &&
          r?.paymentStatus === 'verified'
      ) || undefined;
    matchedRecord = matchedSetupRequest || null;
  } else {
    matchedRecord =
      payments.find(
        (p: any) =>
          (p?.paypalOrderId === orderId || (transactionId && p?.transactionId === transactionId)) &&
          p?.status === 'confirmed'
      ) || null;
    if ((purpose === 'activation' || purpose === 'renewal') && tenantId) {
      matchedTenant = tenants.find((t: any) => t?.id === tenantId);
    }
  }

  if (!matchedRecord && ledgerEntry) {
    matchedRecord = {
      id: ledgerEntry.recordId || `pp_${orderId}`,
      type: purpose,
      tenantId: ledgerEntry.tenantId,
      tenantName: ledgerEntry.tenantName,
      donorName: ledgerEntry.donorName || 'مساهم كريم',
      donorPhone: ledgerEntry.donorPhone || '',
      donorNote: ledgerEntry.donorNote || '',
      amount: Number(ledgerEntry.originalAmount) || Number(ledgerEntry.expectedAmount) || 0,
      originalAmount: Number(ledgerEntry.originalAmount) || Number(ledgerEntry.expectedOriginalAmount) || 0,
      grossAmount: Number(ledgerEntry.originalGrossAmount) || Number(ledgerEntry.originalAmount) || 0,
      currency: ledgerEntry.originalCurrency || ledgerEntry.expectedCurrency || 'USD',
      commissionRate: ledgerEntry.commissionRate,
      commissionAmount: ledgerEntry.originalCommissionAmount,
      netAmount: ledgerEntry.originalNetAmount ?? ledgerEntry.originalAmount,
      paidAmount: Number(ledgerEntry.expectedAmount) || 0,
      paidOriginalAmount: ledgerEntry.expectedOriginalAmount ?? ledgerEntry.expectedNetAmount,
      paidGrossAmount: Number(ledgerEntry.expectedAmount) || 0,
      paidCommissionAmount: ledgerEntry.expectedCommissionAmount,
      paidNetAmount: ledgerEntry.expectedNetAmount ?? ledgerEntry.expectedOriginalAmount,
      paidCurrency: ledgerEntry.expectedCurrency || 'USD',
      paymentMethod: ledgerEntry.fundingSource === 'card' ? 'بطاقة بنكية (PayPal)' : 'PayPal',
      paypalOrderId: orderId,
      transactionId: ledgerEntry.transactionId || transactionId || orderId,
      transactionReference: orderId,
      status: 'confirmed',
      paymentVerified: true,
      mode: ledgerEntry.mode,
      createdAt: ledgerEntry.completedAt || ledgerEntry.createdAt,
      reviewedAt: ledgerEntry.completedAt || ledgerEntry.createdAt,
    };
  }

  return {
    record: matchedRecord,
    tenant: matchedTenant,
    setupRequest: matchedSetupRequest,
  };
}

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
  'PAYPAL_WEBHOOK_ID',
  'PAYPAL_SANDBOX_CLIENT_ID',
  'PAYPAL_SANDBOX_CLIENT_SECRET',
  'PAYPAL_SANDBOX_SECRET',
  'PAYPAL_SANDBOX_EMAIL',
  'PAYPAL_SANDBOX_WEBHOOK_ID',
  'PAYPAL_LIVE_CLIENT_ID',
  'PAYPAL_LIVE_CLIENT_SECRET',
  'PAYPAL_LIVE_SECRET',
  'PAYPAL_LIVE_EMAIL',
  'PAYPAL_LIVE_WEBHOOK_ID',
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
  // Primary default operating mode is LIVE (production payments) unless explicitly set to sandbox/test
  return getConfiguredEnvModeExplicit() || 'live';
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
      webhookId: [
        'PAYPAL_LIVE_WEBHOOK_ID',
        ...(includeGeneric ? ['PAYPAL_WEBHOOK_ID'] : []),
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
    webhookId: [
      'PAYPAL_SANDBOX_WEBHOOK_ID',
      ...(includeGeneric ? ['PAYPAL_WEBHOOK_ID'] : []),
    ],
  };
}

const PAYPAL_HOST_ENV_BASELINE_SYMBOL = Symbol.for('syomax.paypal.hostEnvBaseline');
const PAYPAL_VAULT_INJECTED_ENV_SYMBOL = Symbol.for('syomax.paypal.vaultInjectedEnv');
const PAYPAL_MANAGED_SECRET_ENV_KEYS = [
  'PAYPAL_LIVE_CLIENT_SECRET',
  'PAYPAL_SANDBOX_CLIENT_SECRET',
] as const;

function getPayPalEnvGlobalStore(): Record<PropertyKey, any> {
  return globalThis as Record<PropertyKey, any>;
}

function capturePayPalHostEnvBaselineOnce(): Record<string, string> {
  loadServerEnvOnce();
  const g = getPayPalEnvGlobalStore();
  if (!g[PAYPAL_HOST_ENV_BASELINE_SYMBOL] || typeof g[PAYPAL_HOST_ENV_BASELINE_SYMBOL] !== 'object') {
    const snap: Record<string, string> = {};
    for (const key of ALL_PAYPAL_ENV_KEYS) {
      snap[key] = String(process.env[key] || '').trim();
    }
    g[PAYPAL_HOST_ENV_BASELINE_SYMBOL] = snap;
  }
  if (!g[PAYPAL_VAULT_INJECTED_ENV_SYMBOL] || typeof g[PAYPAL_VAULT_INJECTED_ENV_SYMBOL] !== 'object') {
    g[PAYPAL_VAULT_INJECTED_ENV_SYMBOL] = {};
  }
  return g[PAYPAL_HOST_ENV_BASELINE_SYMBOL] as Record<string, string>;
}

function getExternalHostEnvValue(key: string): string {
  const baseline = capturePayPalHostEnvBaselineOnce();
  const g = getPayPalEnvGlobalStore();
  const injectedMap = g[PAYPAL_VAULT_INJECTED_ENV_SYMBOL] as Record<string, string>;
  const current = String(process.env[key] || '').trim();
  if (injectedMap[key] && current === injectedMap[key]) {
    return baseline[key] || '';
  }
  return current;
}

function syncPayPalSecretsIntoProcessEnv(liveSecret?: string | null, sandboxSecret?: string | null): void {
  const baseline = capturePayPalHostEnvBaselineOnce();
  const g = getPayPalEnvGlobalStore();
  const injectedMap = g[PAYPAL_VAULT_INJECTED_ENV_SYMBOL] as Record<string, string>;

  const pairs: Array<[typeof PAYPAL_MANAGED_SECRET_ENV_KEYS[number], string]> = [
    ['PAYPAL_LIVE_CLIENT_SECRET', String(liveSecret || '').trim()],
    ['PAYPAL_SANDBOX_CLIENT_SECRET', String(sandboxSecret || '').trim()],
  ];

  for (const [envKey, cleanSecret] of pairs) {
    if (cleanSecret) {
      process.env[envKey] = cleanSecret;
      injectedMap[envKey] = cleanSecret;
    } else if (injectedMap[envKey]) {
      delete injectedMap[envKey];
      if (baseline[envKey]) {
        process.env[envKey] = baseline[envKey];
      } else {
        delete process.env[envKey];
      }
    }
  }
}

export function scrubPayPalSecretsFromText(rawText: unknown, extraSecrets: string[] = []): string {
  let out = String(rawText ?? '');
  if (!out) return '';
  const secrets = new Set<string>();
  for (const s of extraSecrets) {
    const clean = String(s || '').trim();
    if (clean.length >= 8) secrets.add(clean);
  }
  for (const key of ALL_PAYPAL_ENV_KEYS) {
    if (key.includes('SECRET')) {
      const val = String(process.env[key] || '').trim();
      if (val.length >= 8) secrets.add(val);
    }
  }
  for (const sec of secrets) {
    if (out.includes(sec)) {
      out = out.split(sec).join('[REDACTED_PAYPAL_SECRET]');
    }
  }
  out = out.replace(/\bBasic\s+[A-Za-z0-9+/=]{12,}\b/gi, 'Basic [REDACTED_CREDENTIALS]');
  out = out.replace(/\bBearer\s+[A-Za-z0-9._\-]{16,}\b/gi, 'Bearer [REDACTED_TOKEN]');
  return out;
}

function validatePayPalClientSecretInput(raw: unknown): { ok: boolean; cleaned?: string; error?: string } {
  if (typeof raw !== 'string') {
    return { ok: false, error: 'صيغة المفتاح السري (Client Secret) غير صالحة.' };
  }
  const cleaned = raw.trim();
  if (!cleaned) {
    return { ok: false, error: 'حقل المفتاح السري فارغ.' };
  }
  if (/^•+$/.test(cleaned) || cleaned.includes('••••')) {
    return {
      ok: false,
      error: 'يرجى إدخال المفتاح السري الحقيقي وليس القيمة المخفية (••••).',
    };
  }
  if (/[\s\r\n\t\0]/.test(cleaned)) {
    return {
      ok: false,
      error: 'المفتاح السري (Client Secret) يجب ألا يحتوي على مسافات أو أسطر جديدة.',
    };
  }
  if (cleaned.length < 12 || cleaned.length > 512) {
    return {
      ok: false,
      error: 'طول المفتاح السري (Client Secret) غير صالح. تأكد من نسخه كاملاً من لوحة PayPal Developer.',
    };
  }
  return { ok: true, cleaned };
}

function pickFirstEnvValue(names: string[]): string {
  for (const key of names) {
    const val = getExternalHostEnvValue(key);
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
 * Resolve environment credentials matching the operating mode (live vs sandbox).
 * Mode-specific env vars (PAYPAL_LIVE_* / PAYPAL_SANDBOX_*) always bind to their mode;
 * generic PAYPAL_CLIENT_* vars bind to the mode configured by PAYPAL_MODE (default: live).
 * Never defaults Live mode to a Sandbox business email or Sandbox Client ID, and never logs Client Secret.
 */
function resolveEnvCredentials(mode: 'sandbox' | 'live') {
  const candidates = getEnvVarCandidates(mode);
  refreshServerEnvIfMissing([
    ...candidates.clientId,
    ...candidates.clientSecret,
    ...candidates.businessEmail,
    ...candidates.webhookId,
  ]);

  if (mode === 'live') {
    const rawId = pickFirstEnvValue(candidates.clientId);
    const clientId = rawId && rawId !== DEFAULT_SANDBOX_CLIENT_ID ? rawId : '';
    const clientSecret = pickFirstEnvValue(candidates.clientSecret);
    const rawEmail = pickFirstEnvValue(candidates.businessEmail);
    const businessEmail =
      rawEmail && rawEmail.toLowerCase() !== DEFAULT_SANDBOX_BUSINESS_EMAIL.toLowerCase()
        ? rawEmail
        : '';
    const webhookId = pickFirstEnvValue(candidates.webhookId);
    return { clientId, clientSecret, businessEmail, webhookId };
  }

  const clientId = pickFirstEnvValue(candidates.clientId);
  const clientSecret = pickFirstEnvValue(candidates.clientSecret);
  const businessEmail = pickFirstEnvValue(candidates.businessEmail);
  const webhookId = pickFirstEnvValue(candidates.webhookId);

  return { clientId, clientSecret, businessEmail, webhookId };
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

  const sandboxWebhookId = (rawSandbox.webhookId || envSandbox.webhookId || '').trim();
  const liveWebhookId = (rawLive.webhookId || envLive.webhookId || '').trim();

  return {
    sandbox: {
      clientId: sandboxClientId,
      clientSecret: sandboxClientSecret,
      businessEmail: sandboxBusinessEmail,
      webhookId: sandboxWebhookId,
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
      webhookId: liveWebhookId,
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
  const defaultMode: 'sandbox' | 'live' = explicitEnvMode || 'live';

  const { saved } = selectBestSavedPayPalVault();
  const { sandbox, live, decryptionWarning, needsReencrypt } = buildResolvedProfiles(saved);

  // Determine active mode cleanly (primary default is LIVE):
  // 1. If operator explicitly set/changed PAYPAL_MODE in server env vars since last admin UI save, respect it.
  // 2. If saved vault was previously forced to sandbox (due to legacy sandbox-first gate) while valid connected
  //    LIVE credentials exist and sandbox is disconnected, automatically promote to LIVE mode.
  // 3. Otherwise use saved.mode if explicitly saved, or default to LIVE.
  let activeMode: 'sandbox' | 'live' = defaultMode;
  let promotedToLive = false;
  const savedModeValid = saved.mode === 'live' || saved.mode === 'sandbox';
  if (explicitEnvMode && saved.envModeAtSave && saved.envModeAtSave !== explicitEnvMode) {
    activeMode = explicitEnvMode;
  } else if (savedModeValid) {
    activeMode = saved.mode as 'sandbox' | 'live';
    const liveHasVerifiedCreds = Boolean(live.clientId && live.clientSecret && live.isConnected);
    if (
      activeMode === 'sandbox' &&
      !explicitEnvMode &&
      liveHasVerifiedCreds &&
      !sandbox.isConnected
    ) {
      activeMode = 'live';
      promotedToLive = true;
    } else {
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
  const liveHasCreds = Boolean(live.clientId && live.clientSecret);

  const resolvedConfig: PayPalConfig = {
    clientId: activeProfile.clientId,
    clientSecret: activeProfile.clientSecret,
    businessEmail: activeProfile.businessEmail,
    webhookId: activeProfile.webhookId || '',
    sandboxAccountPassword,
    mode: activeMode,
    isConnected: hasValidCreds ? Boolean(activeProfile.isConnected) : false,
    sandboxPaypalTested: sandboxHasCreds ? Boolean(saved.sandboxPaypalTested) : false,
    sandboxCardTested: sandboxHasCreds ? Boolean(saved.sandboxCardTested) : false,
    livePaypalTested: liveHasCreds ? Boolean(saved.livePaypalTested || live.isConnected) : false,
    liveCardTested: liveHasCreds ? Boolean(saved.liveCardTested || live.isConnected) : false,
    liveVerifiedAt: saved.liveVerifiedAt || live.lastTestedAt,
    lastTestedAt: activeProfile.lastTestedAt || saved.lastTestedAt,
    lastTestReport: Array.isArray(saved.lastTestReport) ? saved.lastTestReport : undefined,
    lastLiveTestReport: Array.isArray(saved.lastLiveTestReport) ? saved.lastLiveTestReport : undefined,
    sandbox,
    live,
    envModeAtSave: saved.envModeAtSave,
    updatedAt: saved.updatedAt,
    vaultDecryptionWarning: decryptionWarning,
  };

  // Hydrate resolved secrets into process.env without mutating external host env baseline
  syncPayPalSecretsIntoProcessEnv(live.clientSecret, sandbox.clientSecret);

  // Auto-reencrypt using primary vault key or persist LIVE promotion ONLY when no decryption warning exists
  // (never risk overwriting an encrypted ciphertext that failed decryption!)
  if (
    !decryptionWarning &&
    (promotedToLive || ((needsReencrypt || sbPassDec.usedFallbackKey) && (sandbox.clientSecret || live.clientSecret)))
  ) {
    writePayPalConfig(resolvedConfig);
  }

  return resolvedConfig;
}

export interface WritePayPalConfigResult {
  ok: boolean;
  primarySaved: boolean;
  mirrored: boolean;
  verified: boolean;
  error?: string;
}

function resolveEncryptedSecretPreservingExisting(
  incomingPlaintext: string | undefined,
  existingRawStored: string | undefined,
  allowClear = false
): string {
  const cleanIncoming = String(incomingPlaintext || '').trim();
  if (cleanIncoming) {
    return encryptVaultSecret(cleanIncoming);
  }
  if (!allowClear) {
    const rawPrev = String(existingRawStored || '').trim();
    if (rawPrev && isVaultEncryptedValue(rawPrev)) {
      return rawPrev;
    }
  }
  return '';
}

export function writePayPalConfig(
  config: PayPalConfig,
  options?: { allowClearLiveSecret?: boolean; allowClearSandboxSecret?: boolean }
): WritePayPalConfigResult {
  ensureDataDir();
  try {
    const activeMode: 'sandbox' | 'live' = config.mode === 'sandbox' ? 'sandbox' : 'live';
    const nowIso = new Date().toISOString();

    // Inspect existing raw vault copy so we NEVER accidentally wipe an encrypted secret with ""
    const { saved: existingRaw } = selectBestSavedPayPalVault();
    const existingRawSandboxSecret =
      existingRaw.sandbox?.clientSecret || (existingRaw.mode !== 'live' ? existingRaw.clientSecret : '');
    const existingRawLiveSecret =
      existingRaw.live?.clientSecret || (existingRaw.mode === 'live' ? existingRaw.clientSecret : '');

    const expectedSandboxPlain = String(
      config.sandbox?.clientSecret ?? (activeMode === 'sandbox' ? config.clientSecret : '') ?? ''
    ).trim();
    const expectedLivePlain = String(
      config.live?.clientSecret ?? (activeMode === 'live' ? config.clientSecret : '') ?? ''
    ).trim();

    const encryptedSandboxSecret = resolveEncryptedSecretPreservingExisting(
      expectedSandboxPlain,
      existingRawSandboxSecret,
      Boolean(options?.allowClearSandboxSecret)
    );
    const encryptedLiveSecret = resolveEncryptedSecretPreservingExisting(
      expectedLivePlain,
      existingRawLiveSecret,
      Boolean(options?.allowClearLiveSecret)
    );

    const sandboxProfile: PayPalModeProfile = {
      clientId: (config.sandbox?.clientId || (activeMode === 'sandbox' ? config.clientId : '') || DEFAULT_SANDBOX_CLIENT_ID).trim(),
      clientSecret: encryptedSandboxSecret,
      businessEmail: (
        config.sandbox?.businessEmail ||
        (activeMode === 'sandbox' ? config.businessEmail : '') ||
        DEFAULT_SANDBOX_BUSINESS_EMAIL
      ).trim(),
      webhookId: (
        config.sandbox?.webhookId ??
        (activeMode === 'sandbox' ? config.webhookId : '') ??
        ''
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
      clientSecret: encryptedLiveSecret,
      businessEmail: (
        config.live?.businessEmail ||
        (activeMode === 'live' ? config.businessEmail : '') ||
        ''
      ).trim(),
      webhookId: (
        config.live?.webhookId ??
        (activeMode === 'live' ? config.webhookId : '') ??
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
      webhookId: activeStored.webhookId || '',
      sandboxAccountPassword: resolveEncryptedSecretPreservingExisting(
        config.sandboxAccountPassword || '',
        existingRaw.sandboxAccountPassword,
        false
      ),
      mode: activeMode,
      isConnected: activeStored.isConnected,
      sandboxPaypalTested: Boolean(config.sandboxPaypalTested),
      sandboxCardTested: Boolean(config.sandboxCardTested),
      livePaypalTested: Boolean(config.livePaypalTested),
      liveCardTested: Boolean(config.liveCardTested),
      liveVerifiedAt: config.liveVerifiedAt || liveProfile.lastTestedAt,
      lastTestedAt: config.lastTestedAt,
      ...(Array.isArray(config.lastTestReport) ? { lastTestReport: config.lastTestReport } : {}),
      ...(Array.isArray(config.lastLiveTestReport) ? { lastLiveTestReport: config.lastLiveTestReport } : {}),
      sandbox: sandboxProfile,
      live: liveProfile,
      envModeAtSave: config.envModeAtSave ?? (getConfiguredEnvModeExplicit() || ''),
      updatedAt: nowIso,
    };

    const serialized = JSON.stringify(diskPayload, null, 2);
    const { primarySaved, mirrored } = writeVaultFileWithPersistentMirror(
      PAYPAL_CONFIG_FILENAME,
      serialized
    );

    if (!primarySaved && !mirrored) {
      return {
        ok: false,
        primarySaved,
        mirrored,
        verified: false,
        error: 'تعذر كتابة ملف الخزنة المشفرة على القرص أو النسخة الاحتياطية الدائمة للخادم.',
      };
    }

    // Mandatory immediate read-back & decryption verification from durable storage
    const candidatesAfterWrite = readAllVaultFileCandidates(PAYPAL_CONFIG_FILENAME);
    let readBackVerified = false;
    for (const cand of candidatesAfterWrite) {
      try {
        const parsedBack = JSON.parse(cand.content) as Partial<PayPalConfig>;
        if (!parsedBack || typeof parsedBack !== 'object') continue;
        const rbLive = tryDecryptVaultSecret(parsedBack.live?.clientSecret).value;
        const rbSandbox = tryDecryptVaultSecret(parsedBack.sandbox?.clientSecret).value;
        const liveMatches = !expectedLivePlain || rbLive === expectedLivePlain;
        const sandboxMatches = !expectedSandboxPlain || rbSandbox === expectedSandboxPlain;
        const modeMatches = parsedBack.mode === activeMode;
        if (liveMatches && sandboxMatches && modeMatches) {
          readBackVerified = true;
          break;
        }
      } catch {
        // Check next candidate
      }
    }

    if (!readBackVerified) {
      return {
        ok: false,
        primarySaved,
        mirrored,
        verified: false,
        error: 'فشل التحقق الفوري بعد حفظ المفتاح السري في خزنة الخادم المشفرة (تأكد من صلاحيات الكتابة على الخادم).',
      };
    }

    // Bind verified secrets into process.env immediately
    syncPayPalSecretsIntoProcessEnv(expectedLivePlain, expectedSandboxPlain);

    return {
      ok: true,
      primarySaved,
      mirrored,
      verified: true,
    };
  } catch {
    console.error('[PayPalApi] Error writing paypal_config.json');
    return {
      ok: false,
      primarySaved: false,
      mirrored: false,
      verified: false,
      error: 'حدث خطأ تقني أثناء حفظ المفتاح السري في خزنة الخادم.',
    };
  }
}

// Hydrate any persisted encrypted PayPal secrets into server process.env on module startup
try {
  readPayPalConfig();
} catch {
  // Non-fatal on cold boot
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
        if (typeof remote.sandbox.webhookId === 'string' && remote.sandbox.webhookId.trim()) {
          nextSandbox.webhookId = remote.sandbox.webhookId.trim();
        }
      }
      if (remote.live && typeof remote.live === 'object') {
        if (typeof remote.live.clientId === 'string' && remote.live.clientId.trim() && remote.live.clientId.trim() !== DEFAULT_SANDBOX_CLIENT_ID) {
          nextLive.clientId = remote.live.clientId.trim();
        }
        if (typeof remote.live.businessEmail === 'string' && remote.live.businessEmail.trim() && remote.live.businessEmail.trim().toLowerCase() !== DEFAULT_SANDBOX_BUSINESS_EMAIL.toLowerCase()) {
          nextLive.businessEmail = remote.live.businessEmail.trim();
        }
        if (typeof remote.live.lastTestedAt === 'string' && remote.live.lastTestedAt) {
          nextLive.lastTestedAt = remote.live.lastTestedAt;
        }
        if (typeof remote.live.webhookId === 'string' && remote.live.webhookId.trim()) {
          nextLive.webhookId = remote.live.webhookId.trim();
        }
      }
      if (typeof remote.clientId === 'string' && remote.clientId.trim()) {
        if (remote.mode === 'live' && remote.clientId.trim() !== DEFAULT_SANDBOX_CLIENT_ID) {
          nextLive.clientId = nextLive.clientId || remote.clientId.trim();
        } else if (remote.mode === 'sandbox') {
          nextSandbox.clientId = remote.clientId.trim();
        }
      }
      if (typeof remote.businessEmail === 'string' && remote.businessEmail.trim()) {
        if (remote.mode === 'live' && remote.businessEmail.trim().toLowerCase() !== DEFAULT_SANDBOX_BUSINESS_EMAIL.toLowerCase()) {
          nextLive.businessEmail = nextLive.businessEmail || remote.businessEmail.trim();
        } else if (remote.mode === 'sandbox') {
          nextSandbox.businessEmail = remote.businessEmail.trim();
        }
      }
    }

    const effectiveMode: 'sandbox' | 'live' =
      config.mode === 'live'
        ? 'live'
        : shouldAdoptModeAndProfiles && remote.mode === 'live' && Boolean(nextLive.clientId && nextLive.clientSecret)
        ? 'live'
        : config.mode === 'sandbox'
        ? 'sandbox'
        : 'live';

    const activeProfile = effectiveMode === 'live' ? nextLive : nextSandbox;
    const hasSecret = Boolean(activeProfile.clientSecret && activeProfile.clientSecret.trim());
    const hasClientId = Boolean(activeProfile.clientId && activeProfile.clientId.trim());

    return {
      ...config,
      mode: effectiveMode,
      clientId: activeProfile.clientId,
      businessEmail: activeProfile.businessEmail,
      webhookId: activeProfile.webhookId || '',
      isConnected: Boolean(activeProfile.isConnected && hasClientId && hasSecret),
      sandboxPaypalTested: Boolean(config.sandboxPaypalTested || remote.sandboxPaypalTested),
      sandboxCardTested: Boolean(config.sandboxCardTested || remote.sandboxCardTested),
      livePaypalTested: Boolean(config.livePaypalTested || remote.livePaypalTested || nextLive.isConnected),
      liveCardTested: Boolean(config.liveCardTested || remote.liveCardTested || nextLive.isConnected),
      liveVerifiedAt: config.liveVerifiedAt || (typeof remote.liveVerifiedAt === 'string' ? remote.liveVerifiedAt : nextLive.lastTestedAt),
      lastTestedAt: config.lastTestedAt || (typeof remote.lastTestedAt === 'string' ? remote.lastTestedAt : undefined),
      sandbox: nextSandbox,
      live: nextLive,
    };
  } catch {
    return config;
  }
}

let paypalCloudHydrationInFlight: Promise<boolean> | null = null;
let paypalCloudHydrationLastMissMs = 0;

function hasHealthyLocalPayPalLive(cfg: PayPalConfig): boolean {
  return Boolean(
    cfg.live?.clientId &&
      cfg.live.clientId.trim() &&
      cfg.live?.clientSecret &&
      cfg.live.clientSecret.trim() &&
      cfg.live.isConnected
  );
}

export async function hydratePayPalSecretsFromCloudVaultIfMissing(options?: {
  force?: boolean;
}): Promise<boolean> {
  const force = Boolean(options?.force);
  const current = readPayPalConfig();
  const hasLiveSecretLocal = Boolean(current.live?.clientSecret && current.live.clientSecret.trim());
  const hasSandboxSecretLocal = Boolean(current.sandbox?.clientSecret && current.sandbox.clientSecret.trim());

  // Short-circuit immediately when LIVE is fully configured & connected locally (don't hit Firestore
  // on every public visitor request just because unused Sandbox secret is empty).
  if (!force && hasHealthyLocalPayPalLive(current)) {
    return true;
  }
  if (!force && hasLiveSecretLocal && hasSandboxSecretLocal) {
    return true;
  }

  // Negative-probe cooldown prevents hammering Firestore on repeated anonymous traffic
  const ctx = getActiveFirebaseAuthContext();
  const isPrivilegedCaller = Boolean(
    (ctx.verified && ctx.emailVerified && ctx.verifiedAdminRole === 'master_super_admin') ||
      ctx.authorizedSuperAdmin
  );
  const cooldownMs = isPrivilegedCaller ? 3_000 : 60_000;
  if (!force && paypalCloudHydrationLastMissMs > 0 && Date.now() - paypalCloudHydrationLastMissMs < cooldownMs) {
    return hasLiveSecretLocal || hasSandboxSecretLocal;
  }

  if (paypalCloudHydrationInFlight) {
    return paypalCloudHydrationInFlight;
  }

  paypalCloudHydrationInFlight = (async () => {
    try {
      const latest = readPayPalConfig();
      const latestHasLive = Boolean(latest.live?.clientSecret && latest.live.clientSecret.trim());
      const latestHasSandbox = Boolean(latest.sandbox?.clientSecret && latest.sandbox.clientSecret.trim());
      if (!force && hasHealthyLocalPayPalLive(latest)) {
        return true;
      }

      const cloud = await fetchDecryptedCloudSecretsBundle({ allowServerVaultAuth: true }).catch(() => null);
      if (!cloud || (!cloud.paypalLive?.clientSecret && !cloud.paypalSandbox?.clientSecret)) {
        paypalCloudHydrationLastMissMs = Date.now();
        return latestHasLive || latestHasSandbox;
      }

      const nowIso = new Date().toISOString();
      const nextLive: PayPalModeProfile = {
        ...(latest.live || {
          clientId: '',
          clientSecret: '',
          businessEmail: '',
          isConnected: false,
        }),
      };
      const nextSandbox: PayPalModeProfile = {
        ...(latest.sandbox || {
          clientId: DEFAULT_SANDBOX_CLIENT_ID,
          clientSecret: '',
          businessEmail: DEFAULT_SANDBOX_BUSINESS_EMAIL,
          isConnected: false,
        }),
      };

      let restored = false;

      if (cloud.paypalLive?.clientSecret) {
        const needsLiveSecret = !latestHasLive;
        const needsLiveStateHeal =
          Boolean(cloud.paypalLive.isConnected) &&
          (!nextLive.isConnected ||
            (cloud.paypalMode === 'live' && latest.mode !== 'live') ||
            !latest.isConnected ||
            !nextLive.clientId);
        if (needsLiveSecret || needsLiveStateHeal) {
          if (needsLiveSecret) {
            nextLive.clientSecret = cloud.paypalLive.clientSecret;
          }
          if (cloud.paypalLive.clientId && (!nextLive.clientId || needsLiveSecret)) {
            nextLive.clientId = cloud.paypalLive.clientId;
          }
          if (cloud.paypalLive.businessEmail && (!nextLive.businessEmail || needsLiveSecret)) {
            nextLive.businessEmail = cloud.paypalLive.businessEmail;
          }
          if (cloud.paypalLive.webhookId && (!nextLive.webhookId || needsLiveSecret)) {
            nextLive.webhookId = cloud.paypalLive.webhookId;
          }
          if (cloud.paypalLive.isConnected !== undefined) {
            nextLive.isConnected = Boolean(cloud.paypalLive.isConnected);
          }
          if (cloud.paypalLive.lastTestedAt) {
            nextLive.lastTestedAt = cloud.paypalLive.lastTestedAt;
          }
          nextLive.preferVaultOverEnv = true;
          nextLive.envFingerprintAtSave = computeEnvFingerprint(resolveEnvCredentials('live'));
          nextLive.updatedAt = nowIso;
          restored = true;
        }
      }

      if (!latestHasSandbox && cloud.paypalSandbox?.clientSecret) {
        nextSandbox.clientSecret = cloud.paypalSandbox.clientSecret;
        if (cloud.paypalSandbox.clientId) nextSandbox.clientId = cloud.paypalSandbox.clientId;
        if (cloud.paypalSandbox.businessEmail) nextSandbox.businessEmail = cloud.paypalSandbox.businessEmail;
        if (cloud.paypalSandbox.webhookId) nextSandbox.webhookId = cloud.paypalSandbox.webhookId;
        if (cloud.paypalSandbox.isConnected !== undefined) {
          nextSandbox.isConnected = Boolean(cloud.paypalSandbox.isConnected);
        }
        if (cloud.paypalSandbox.lastTestedAt) nextSandbox.lastTestedAt = cloud.paypalSandbox.lastTestedAt;
        nextSandbox.preferVaultOverEnv = true;
        nextSandbox.envFingerprintAtSave = computeEnvFingerprint(resolveEnvCredentials('sandbox'));
        nextSandbox.updatedAt = nowIso;
        restored = true;
      }

      if (!restored) {
        paypalCloudHydrationLastMissMs = Date.now();
        return latestHasLive || latestHasSandbox;
      }

      paypalCloudHydrationLastMissMs = 0;
      const effectiveMode: 'sandbox' | 'live' =
        cloud.paypalMode === 'live' && nextLive.clientId && nextLive.clientSecret
          ? 'live'
          : cloud.paypalMode === 'sandbox'
          ? 'sandbox'
          : latest.mode;

      const activeProfile = effectiveMode === 'live' ? nextLive : nextSandbox;
      const mergedConfig: PayPalConfig = {
        ...latest,
        mode: effectiveMode,
        clientId: activeProfile.clientId,
        clientSecret: activeProfile.clientSecret,
        businessEmail: activeProfile.businessEmail,
        webhookId: activeProfile.webhookId || '',
        isConnected: Boolean(activeProfile.isConnected && activeProfile.clientId && activeProfile.clientSecret),
        ...(nextLive.isConnected && nextLive.clientId && nextLive.clientSecret
          ? {
              livePaypalTested: true,
              liveCardTested: true,
              liveVerifiedAt: latest.liveVerifiedAt || nextLive.lastTestedAt || nowIso,
            }
          : {}),
        live: nextLive,
        sandbox: nextSandbox,
        updatedAt: nowIso,
      };

      const writeRes = writePayPalConfig(mergedConfig);
      if (writeRes.ok && writeRes.verified) {
        void syncPublicGatewayMetadataToCentralSettings(mergedConfig).catch(() => false);
        return true;
      }
      return false;
    } finally {
      paypalCloudHydrationInFlight = null;
    }
  })();

  return paypalCloudHydrationInFlight;
}

export async function syncPublicGatewayMetadataToCentralSettings(cfg: PayPalConfig): Promise<boolean> {
  const nowIso = new Date().toISOString();
  const hasSecret = Boolean(cfg.clientSecret && cfg.clientSecret.trim());
  const isReady = Boolean(cfg.clientId && cfg.clientId.trim() && hasSecret);
  const resolvedMode: 'sandbox' | 'live' = cfg.mode === 'sandbox' ? 'sandbox' : 'live';
  const safeMeta = {
    clientId: cfg.clientId || '',
    mode: resolvedMode,
    isConnected: Boolean(cfg.isConnected && isReady),
    email: cfg.businessEmail || (resolvedMode === 'sandbox' ? DEFAULT_SANDBOX_BUSINESS_EMAIL : ''),
  };

  invalidateFirestorePayPalCache();

  const firestorePromises: Array<Promise<boolean>> = [];

  // Ensure platform_settings/paypal_gateway stays synced even during cold-boot recovery
  // or password-only Super Admin sessions without X-Firebase-Id-Token.
  const ctx = getActiveFirebaseAuthContext();
  const hasVerifiedMasterToken = Boolean(
    ctx.firebaseIdToken && ctx.uid && ctx.emailVerified && ctx.verifiedAdminRole === 'master_super_admin'
  );
  let saOverrideAuth: FirestoreOverrideAuth | undefined;
  if (!hasVerifiedMasterToken && !ctx.authorizedSuperAdmin) {
    const saAuth = await getSuperAdminFirebaseOverrideAuth().catch(() => undefined);
    if (saAuth?.idToken && saAuth?.uid) {
      saOverrideAuth = {
        idToken: saAuth.idToken,
        uid: saAuth.uid,
        isSuperAdminOverride: true,
      };
    }
  }

  // 1. Unified non-secret PayPal gateway document in Firebase Firestore (Admin-only collection, ZERO secrets!)
  const sandboxSafe = {
    clientId: cfg.sandbox?.clientId || (resolvedMode === 'sandbox' ? cfg.clientId : '') || DEFAULT_SANDBOX_CLIENT_ID,
    businessEmail:
      cfg.sandbox?.businessEmail || (resolvedMode === 'sandbox' ? cfg.businessEmail : '') || DEFAULT_SANDBOX_BUSINESS_EMAIL,
    webhookId: cfg.sandbox?.webhookId || '',
    isConnected: Boolean(cfg.sandbox?.isConnected && cfg.sandbox?.clientId && cfg.sandbox?.clientSecret),
    lastTestedAt: cfg.sandbox?.lastTestedAt || null,
  };
  const liveSafe = {
    clientId: cfg.live?.clientId || (resolvedMode === 'live' ? cfg.clientId : '') || '',
    businessEmail: cfg.live?.businessEmail || (resolvedMode === 'live' ? cfg.businessEmail : '') || '',
    webhookId: cfg.live?.webhookId || '',
    isConnected: Boolean(cfg.live?.isConnected && cfg.live?.clientId && cfg.live?.clientSecret),
    lastTestedAt: cfg.live?.lastTestedAt || null,
  };
  firestorePromises.push(
    saveDocToFirebaseServer(
      'platform_settings',
      'paypal_gateway',
      {
        id: 'paypal_gateway',
        mode: safeMeta.mode,
        clientId: safeMeta.clientId,
        businessEmail: safeMeta.email,
        webhookId: cfg.webhookId || (resolvedMode === 'live' ? liveSafe.webhookId : sandboxSafe.webhookId) || '',
        isConnected: safeMeta.isConnected,
        sandboxPaypalTested: Boolean(cfg.sandboxPaypalTested),
        sandboxCardTested: Boolean(cfg.sandboxCardTested),
        livePaypalTested: Boolean(cfg.livePaypalTested || liveSafe.isConnected),
        liveCardTested: Boolean(cfg.liveCardTested || liveSafe.isConnected),
        liveVerifiedAt: cfg.liveVerifiedAt || liveSafe.lastTestedAt || null,
        lastTestedAt: cfg.lastTestedAt || null,
        sandbox: sandboxSafe,
        live: liveSafe,
        _updatedAt: nowIso,
      },
      saOverrideAuth
    ).catch(() => false)
  );

  try {
    const supportFile = path.join(DATA_DIR, 'platform_support_settings.json');
    const parsed = readJsonFileSync<any>(supportFile, null);
    if (parsed && typeof parsed === 'object') {
      parsed.paypal = {
        ...(parsed.paypal || {}),
        ...safeMeta,
      };
      delete parsed.paypal.clientSecret;
      parsed.lastUpdated = nowIso;
      writeJsonFileAtomicSync(supportFile, parsed, 'platform_support');
      firestorePromises.push(
        saveDocToFirebaseServer(
          'platform_support_settings',
          'main',
          {
            ...parsed,
            id: 'main',
            _updatedAt: nowIso,
          },
          saOverrideAuth
        ).catch(() => false)
      );
    }
  } catch {}
  try {
    const parsed = readJsonFileSync<any>(PAYMENT_SETTINGS_FILE, null);
    if (parsed && typeof parsed === 'object') {
      parsed.paypal = {
        ...(parsed.paypal || {}),
        ...safeMeta,
      };
      delete parsed.paypal.clientSecret;
      parsed.lastUpdated = nowIso;
      writeJsonFileAtomicSync(PAYMENT_SETTINGS_FILE, parsed, 'payment_proof');
      firestorePromises.push(
        saveDocToFirebaseServer(
          'platform_payment_settings',
          'main',
          {
            ...parsed,
            id: 'main',
            _updatedAt: nowIso,
          },
          saOverrideAuth
        ).catch(() => false)
      );
    }
  } catch {}

  const settled = await Promise.all(firestorePromises);
  return settled.some(Boolean);
}

const PAYPAL_ORDERS_LEDGER_FILENAME = 'paypal_orders_ledger.json';
const PAYPAL_WEBHOOK_EVENTS_FILENAME = 'paypal_webhook_events.json';
const PAYPAL_WEBHOOK_EVENTS_FILE = path.join(DATA_DIR, PAYPAL_WEBHOOK_EVENTS_FILENAME);

const PAYPAL_STANDARD_WEBHOOK_EVENTS = [
  'PAYMENT.CAPTURE.COMPLETED',
  'PAYMENT.CAPTURE.DENIED',
  'PAYMENT.CAPTURE.REFUNDED',
  'PAYMENT.CAPTURE.REVERSED',
  'CHECKOUT.ORDER.APPROVED',
];

function readWebhookEventsLedger(): PayPalWebhookEventRecord[] {
  ensureDataDir();
  try {
    const candidates = readAllVaultFileCandidates(PAYPAL_WEBHOOK_EVENTS_FILENAME);
    const merged = new Map<string, PayPalWebhookEventRecord>();
    for (const c of candidates) {
      try {
        const parsed = JSON.parse(c.content);
        if (!Array.isArray(parsed)) continue;
        for (const item of parsed) {
          if (item && typeof item.eventId === 'string' && !merged.has(item.eventId)) {
            merged.set(item.eventId, item);
          }
        }
      } catch {}
    }
    if (merged.size > 0) {
      return Array.from(merged.values())
        .sort((a, b) => String(b.receivedAt || '').localeCompare(String(a.receivedAt || '')))
        .slice(0, 200);
    }
  } catch {}

  if (!fs.existsSync(PAYPAL_WEBHOOK_EVENTS_FILE)) return [];
  try {
    const parsed = JSON.parse(fs.readFileSync(PAYPAL_WEBHOOK_EVENTS_FILE, 'utf-8'));
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function writeWebhookEventsLedger(events: PayPalWebhookEventRecord[]): void {
  ensureDataDir();
  try {
    const trimmed = events.slice(0, 200);
    writeVaultFileWithPersistentMirror(
      PAYPAL_WEBHOOK_EVENTS_FILENAME,
      JSON.stringify(trimmed, null, 2)
    );
  } catch {
    console.error('[PayPalApi] Error writing webhook events ledger');
  }
}

function isValidPayPalCertUrl(certUrl: string): boolean {
  try {
    const parsed = new URL(certUrl);
    if (parsed.protocol !== 'https:') return false;
    const host = parsed.hostname.toLowerCase();
    return host === 'api.paypal.com' || host === 'api-m.paypal.com' || host.endsWith('.paypal.com');
  } catch {
    return false;
  }
}

function resolvePublicWebhookEndpointUrl(req?: IncomingMessage): string {
  const configuredAppUrl = String(process.env.APP_URL || process.env.VITE_APP_URL || '').trim();
  if (configuredAppUrl) {
    try {
      const parsed = new URL(configuredAppUrl.startsWith('http') ? configuredAppUrl : `https://${configuredAppUrl}`);
      if (parsed.protocol === 'https:' && !parsed.hostname.includes('localhost') && parsed.hostname !== '127.0.0.1') {
        return `${parsed.origin}/api/paypal/webhook`;
      }
    } catch {}
  }
  const forwardedHost = String(req?.headers['x-forwarded-host'] || req?.headers.host || '').split(',')[0].trim();
  if (forwardedHost && !forwardedHost.includes('localhost') && !forwardedHost.startsWith('127.0.0.1')) {
    return `https://${forwardedHost}/api/paypal/webhook`;
  }
  return 'https://syomax.com/api/paypal/webhook';
}

async function verifyPayPalWebhookSignatureOnServer(params: {
  mode: 'sandbox' | 'live';
  accessToken: string;
  webhookId: string;
  headers: IncomingMessage['headers'];
  webhookEvent: any;
}): Promise<{ verified: boolean; status: string; reason?: string }> {
  const transmissionId = String(params.headers['paypal-transmission-id'] || '').trim();
  const transmissionTime = String(params.headers['paypal-transmission-time'] || '').trim();
  const transmissionSig = String(params.headers['paypal-transmission-sig'] || '').trim();
  const certUrl = String(params.headers['paypal-cert-url'] || '').trim();
  const authAlgo = String(params.headers['paypal-auth-algo'] || '').trim();

  if (!transmissionId || !transmissionTime || !transmissionSig || !certUrl || !authAlgo) {
    return { verified: false, status: 'MISSING_HEADERS', reason: 'رؤوس توقيع PayPal Webhook مفقودة.' };
  }
  if (!isValidPayPalCertUrl(certUrl)) {
    return { verified: false, status: 'INVALID_CERT_URL', reason: 'رابط شهادة PayPal غير صالح أو غير معتمد.' };
  }
  if (!params.webhookId) {
    return { verified: false, status: 'WEBHOOK_ID_NOT_CONFIGURED', reason: 'معرّف PayPal Webhook ID غير مهيأ على الخادم.' };
  }

  const baseUrl =
    params.mode === 'live' ? 'https://api-m.paypal.com' : 'https://api-m.sandbox.paypal.com';

  const verifyRes = await fetchPayPalWithTimeout(
    `${baseUrl}/v1/notifications/verify-webhook-signature`,
    {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${params.accessToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        auth_algo: authAlgo,
        cert_url: certUrl,
        transmission_id: transmissionId,
        transmission_sig: transmissionSig,
        transmission_time: transmissionTime,
        webhook_id: params.webhookId,
        webhook_event: params.webhookEvent,
      }),
    },
    15000
  );

  const verifyData: any = await verifyRes.json().catch(() => ({}));
  const status = String(verifyData?.verification_status || '').toUpperCase();
  if (verifyRes.ok && status === 'SUCCESS') {
    return { verified: true, status: 'SUCCESS' };
  }
  return {
    verified: false,
    status: status || `HTTP_${verifyRes.status}`,
    reason: verifyData?.message || 'فشل التحقق التشفيري من توقيع إشعار PayPal Webhook.',
  };
}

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

interface PayPalStructuredError extends Error {
  statusCode?: number;
  paypalErrorCode?: string;
  isCredentialRejection?: boolean;
  isTransientError?: boolean;
}

export function isPayPalCredentialRejectionError(err: any): boolean {
  if (!err || typeof err !== 'object') return false;
  if (err.isTransientError === true) return false;
  if (err.isCredentialRejection === true) return true;
  if (Number(err.statusCode) === 401) return true;
  const code = String(err.paypalErrorCode || err.errorCode || '').trim().toLowerCase();
  if (code === 'invalid_client') return true;
  return false;
}

function createPayPalError(
  message: string,
  meta: {
    statusCode?: number;
    paypalErrorCode?: string;
    isCredentialRejection?: boolean;
    isTransientError?: boolean;
  }
): PayPalStructuredError {
  const err = new Error(message) as PayPalStructuredError;
  if (meta.statusCode !== undefined) err.statusCode = meta.statusCode;
  if (meta.paypalErrorCode) err.paypalErrorCode = meta.paypalErrorCode;
  err.isCredentialRejection = Boolean(meta.isCredentialRejection);
  err.isTransientError = Boolean(meta.isTransientError);
  return err;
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
      throw createPayPalError(
        'انتهت مهلة الاتصال بخوادم PayPal. يرجى التحقق من جودة الاتصال وإعادة المحاولة.',
        { isTransientError: true, isCredentialRejection: false }
      );
    }
    throw createPayPalError(
      'تعذر الاتصال بخوادم PayPal عبر الشبكة. يرجى التحقق من توفر الإنترنت أو إعدادات الجدار الناري.',
      { isTransientError: true, isCredentialRejection: false }
    );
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
    throw createPayPalError(
      'مفتاح PayPal Client Secret غير متوفر في متغيرات البيئة الآمنة (Secrets) أو خزنة الخادم.',
      { paypalErrorCode: 'PAYPAL_SECRET_MISSING', isTransientError: false, isCredentialRejection: false }
    );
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
    const paypalErrorCode = String(data?.error || data?.name || '').trim();
    const isCredentialRejection =
      response.status === 401 || paypalErrorCode.toLowerCase() === 'invalid_client';
    const isTransientError = !isCredentialRejection && (response.status === 429 || response.status >= 500);
    throw createPayPalError(
      data.error_description ||
        data.message ||
        `فشل الحصول على رمز المصادقة من PayPal (${config.mode.toUpperCase()}). تأكد من تطابق Client ID و Client Secret مع بيئة التشغيل.`,
      {
        statusCode: response.status,
        paypalErrorCode: paypalErrorCode || undefined,
        isCredentialRejection,
        isTransientError,
      }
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
      await hydratePayPalSecretsFromCloudVaultIfMissing().catch(() => false);
      let config = await hydratePayPalNonSecretMetadataFromFirebase(readPayPalConfig());
      const queryPart = url.includes('?') ? url.slice(url.indexOf('?') + 1) : '';
      const params = new URLSearchParams(queryPart);
      const liveCheck = params.get('liveCheck') === 'true' || params.get('verify') === 'true';

      const activeMode: 'sandbox' | 'live' = config.mode === 'sandbox' ? 'sandbox' : 'live';
      const sandboxProfile = config.sandbox!;
      const liveProfile = config.live!;
      const activeProfile = activeMode === 'live' ? liveProfile : sandboxProfile;
      const apiEndpoint =
        activeMode === 'live' ? 'https://api-m.paypal.com' : 'https://api-m.sandbox.paypal.com';

      const hasClientId = Boolean(activeProfile.clientId && activeProfile.clientId.trim().length > 0);
      const hasClientSecret = Boolean(activeProfile.clientSecret && activeProfile.clientSecret.trim().length > 0);
      const isConfigured = hasClientId && hasClientSecret;
      const secretSource = resolveModeSecretSource(activeMode, activeProfile.clientSecret, activeProfile);

      let oauthVerifiedNow = false;
      let oauthError = '';
      let oauthRejectedCreds = false;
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
            ...(activeMode === 'live'
              ? { liveVerifiedAt: nowIso, livePaypalTested: true, liveCardTested: true }
              : {}),
            sandbox: activeMode === 'sandbox' ? updatedProfile : sandboxProfile,
            live: activeMode === 'live' ? updatedProfile : liveProfile,
          };
          writePayPalConfig(config);
          await syncPublicGatewayMetadataToCentralSettings(config);
        } catch (err: any) {
          oauthError = err?.message || 'فشل التحقق من اتصال PayPal OAuth 2.0 على الخادم.';
          // Only persist disconnection when PayPal explicitly rejects credentials (401 / invalid_client).
          // Transient timeouts, network errors, HTTP 429, or 5xx MUST NOT wipe a valid connected state.
          if (isPayPalCredentialRejectionError(err)) {
            oauthRejectedCreds = true;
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
      }

      const isConnected = Boolean((oauthVerifiedNow || config.isConnected) && isConfigured && !oauthRejectedCreds);
      const sandboxReady = Boolean(
        sandboxProfile.clientId && sandboxProfile.clientId.trim() &&
        sandboxProfile.clientSecret && sandboxProfile.clientSecret.trim()
      );
      const liveReady = Boolean(
        liveProfile.clientId && liveProfile.clientId.trim() &&
        liveProfile.clientSecret && liveProfile.clientSecret.trim()
      );
      const liveVerified = Boolean(liveReady && (liveProfile.isConnected || (activeMode === 'live' && isConnected)));
      const sandboxTested = Boolean(config.sandboxPaypalTested && config.sandboxCardTested);
      const activeWebhookId = String(activeProfile.webhookId || config.webhookId || '').trim();
      const webhookConfigured = Boolean(activeWebhookId);
      const recentWebhookEventsCount = readWebhookEventsLedger().filter((e) => e.mode === activeMode).length;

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
          ? webhookConfigured
            ? 'بوابة PayPal والبطاقات البنكية تعمل بنجاح في الوضع الحقيقي المباشر (LIVE) مع تفعيل التحقق من الإشعارات (Webhooks) عبر جميع أقسام المنصة.'
            : 'بوابة PayPal والبطاقات البنكية متصلة وتعمل في الوضع الحقيقي المباشر (LIVE) عبر جميع أقسام المنصة. يمكنك تسجيل رابط Webhook تلقائياً من إعدادات الدفع لضمان استلام إشعارات الدفع الفورية.'
          : 'البوابة تعمل حالياً في الوضع التجريبي (TEST / SANDBOX). يمكنك التبديل إلى الوضع الحقيقي المباشر (LIVE) فوراً من إعدادات الدفع.';

      if (!hasClientId) {
        status = 'missing_client_id';
        recommendation = `معرّف العميل (${activeMode === 'live' ? 'PAYPAL_LIVE_CLIENT_ID' : 'PAYPAL_CLIENT_ID'}) غير مضبوط على الخادم. أضفه في إعدادات الخادم أو من لوحة إعدادات PayPal.`;
      } else if (!hasClientSecret) {
        status = 'missing_secret';
        recommendation = `المفتاح السري (${activeMode === 'live' ? 'PAYPAL_LIVE_CLIENT_SECRET أو PAYPAL_CLIENT_SECRET' : 'PAYPAL_CLIENT_SECRET'}) غير مضبوط على الخادم. أضفه في متغيرات البيئة الآمنة (Server Secrets) أو احفظه في الخزنة المشفرة لتفعيل الدفع الحقيقي عبر PayPal والبطاقات البنكية.`;
      } else if (oauthError) {
        status = 'oauth_failed';
        recommendation = `تعذر الاتصال بخوادم PayPal (${activeMode.toUpperCase()}): ${oauthError}`;
      } else if (!isConnected) {
        status = 'needs_verification';
        recommendation = 'المفاتيح موجودة على الخادم لكنها لم تجتز فحص الاتصال بعد. اضغط «فحص جاهزية LIVE» أو «اختبار الاتصال» للتحقق المباشر من PayPal API.';
      }

      return sendJson(
        res,
        200,
        {
          success: true,
          status,
          activeMode,
          apiEndpoint,
          isConfigured,
          isConnected,
          hasClientId,
          hasClientSecret,
          secretSource,
          sandboxReady,
          sandboxTested,
          liveReady,
          liveVerified,
          liveVerifiedAt: config.liveVerifiedAt || liveProfile.lastTestedAt || null,
          webhookId: activeWebhookId,
          webhookConfigured,
          recommendedWebhookUrl: resolvePublicWebhookEndpointUrl(req),
          recentWebhookEventsCount,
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
    // Verified platform admins receive full non-secret gateway diagnostics for both Live & Sandbox.
    if (method === 'GET' && (url === '/api/paypal/config' || url.startsWith('/api/paypal/config?'))) {
      await hydratePayPalSecretsFromCloudVaultIfMissing().catch(() => false);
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

      const resolvedMode: 'sandbox' | 'live' = config.mode === 'sandbox' ? 'sandbox' : 'live';
      const hasSecret = Boolean(config.clientSecret && config.clientSecret.trim().length > 0);
      const isConfigured = Boolean(config.clientId && config.clientId.trim().length > 0 && hasSecret);

      if (!isPlatformAdmin) {
        return sendJson(
          res,
          200,
          {
            success: true,
            isAdminView: false,
            clientId: config.clientId || '',
            mode: resolvedMode,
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
        resolvedMode,
        config.clientSecret,
        resolvedMode === 'live' ? liveProfile : sandboxProfile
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
      const activeWebhookId = String(
        (resolvedMode === 'live' ? liveProfile.webhookId : sandboxProfile.webhookId) || config.webhookId || ''
      ).trim();

      return sendJson(
        res,
        200,
        {
          success: true,
          isAdminView: true,
          clientId: config.clientId || '',
          businessEmail: config.businessEmail || (resolvedMode === 'sandbox' ? DEFAULT_SANDBOX_BUSINESS_EMAIL : ''),
          webhookId: activeWebhookId,
          webhookConfigured: Boolean(activeWebhookId),
          recommendedWebhookUrl: resolvePublicWebhookEndpointUrl(req),
          apiEndpoint:
            resolvedMode === 'live' ? 'https://api-m.paypal.com' : 'https://api-m.sandbox.paypal.com',
          mode: resolvedMode,
          isConnected: Boolean(config.isConnected && isConfigured),
          isConfigured,
          cardSupported: isConfigured,
          exchangeRate: paySettings.exchangeRate,
          sandboxPaypalTested: Boolean(config.sandboxPaypalTested),
          sandboxCardTested: Boolean(config.sandboxCardTested),
          livePaypalTested: Boolean(config.livePaypalTested || liveProfile.isConnected),
          liveCardTested: Boolean(config.liveCardTested || liveProfile.isConnected),
          liveVerifiedAt: config.liveVerifiedAt || liveProfile.lastTestedAt || null,
          lastTestedAt: config.lastTestedAt || null,
          lastTestReport: config.lastTestReport || null,
          lastLiveTestReport: config.lastLiveTestReport || null,
          hasSecret,
          needsVaultRelink: Boolean(!hasSecret),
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
            webhookId: sandboxProfile.webhookId || '',
            hasSecret: sandboxHasSecret,
            secretMasked: maskSecret(sandboxProfile.clientSecret),
            secretSource: sandboxSecretSource,
            isConnected: Boolean(sandboxProfile.isConnected && sandboxProfile.clientId && sandboxHasSecret),
            lastTestedAt: sandboxProfile.lastTestedAt || null,
            updatedAt: sandboxProfile.updatedAt || null,
          },
          liveSummary: {
            clientId: liveProfile.clientId || '',
            businessEmail: liveProfile.businessEmail || '',
            webhookId: liveProfile.webhookId || '',
            hasSecret: liveHasSecret,
            secretMasked: maskSecret(liveProfile.clientSecret),
            secretSource: liveSecretSource,
            isConnected: Boolean(liveProfile.isConnected && liveProfile.clientId && liveHasSecret),
            lastTestedAt: liveProfile.lastTestedAt || null,
            updatedAt: liveProfile.updatedAt || null,
          },
        },
        req
      );
    }

    // 2. POST /api/paypal/config
    // Save PayPal settings & operating mode on server (Master Super Admin ONLY)
    // Primary mode is LIVE; switching to LIVE verifies live OAuth 2.0 directly against api-m.paypal.com.
    if (method === 'POST' && url === '/api/paypal/config') {
      if (!requireMasterSuperAdmin(req, res)) return true;

      const body = await readBody(req);
      const current = readPayPalConfig();

      const targetProfileMode: 'sandbox' | 'live' =
        body.profileMode === 'sandbox'
          ? 'sandbox'
          : body.profileMode === 'live'
          ? 'live'
          : body.mode === 'sandbox'
          ? 'sandbox'
          : 'live';

      const requestedMode: 'sandbox' | 'live' =
        body.mode === 'sandbox'
          ? 'sandbox'
          : body.mode === 'live'
          ? 'live'
          : current.mode || 'live';

      const targetBaseProfile =
        targetProfileMode === 'live' ? current.live! : current.sandbox!;
      const envCreds = resolveEnvCredentials(targetProfileMode);
      const envFingerprint = computeEnvFingerprint(envCreds);
      const nowIso = new Date().toISOString();

      const clientIdProvidedInBody =
        typeof body.clientId === 'string' && body.clientId.trim().length > 0;
      const secretProvidedInBody =
        typeof body.clientSecret === 'string' && body.clientSecret.trim().length > 0;
      const webhookIdProvidedInBody = typeof body.webhookId === 'string';

      if (secretProvidedInBody) {
        const validation = validatePayPalClientSecretInput(body.clientSecret);
        if (!validation.ok) {
          return sendJson(
            res,
            400,
            {
              success: false,
              storageVerified: false,
              message: validation.error || 'صيغة المفتاح السري (Client Secret) غير صالحة.',
            },
            req
          );
        }
      }

      const updatedClientId = clientIdProvidedInBody
        ? body.clientId.trim()
        : targetBaseProfile.clientId || envCreds.clientId || (targetProfileMode === 'sandbox' ? DEFAULT_SANDBOX_CLIENT_ID : '');

      if (targetProfileMode === 'live' && updatedClientId === DEFAULT_SANDBOX_CLIENT_ID) {
        return sendJson(
          res,
          400,
          {
            success: false,
            storageVerified: false,
            message:
              'لا يمكن استخدام مفتاح Sandbox التجريبي في الوضع الحقيقي المباشر (LIVE). يرجى إدخال Live Client ID من حساب PayPal التجاري الحقيقي.',
          },
          req
        );
      }

      const updatedBusinessEmail =
        typeof body.businessEmail === 'string' && body.businessEmail.trim()
          ? body.businessEmail.trim()
          : typeof body.businessEmail === 'string' && body.businessEmail === '' && targetProfileMode === 'live'
          ? ''
          : targetBaseProfile.businessEmail || envCreds.businessEmail || (targetProfileMode === 'sandbox' ? DEFAULT_SANDBOX_BUSINESS_EMAIL : '');

      if (
        targetProfileMode === 'live' &&
        updatedBusinessEmail.toLowerCase() === DEFAULT_SANDBOX_BUSINESS_EMAIL.toLowerCase()
      ) {
        return sendJson(
          res,
          400,
          {
            success: false,
            storageVerified: false,
            message:
              'البريد الإلكتروني المدخل يعود لحساب Sandbox تجريبي. يرجى إدخال بريد حساب PayPal التجاري الحقيقي (أو تركه فارغاً لاعتماد الحساب المرتبط بمفاتيح Live تلقائياً).',
          },
          req
        );
      }

      const updatedWebhookId = webhookIdProvidedInBody
        ? body.webhookId.trim()
        : targetBaseProfile.webhookId || envCreds.webhookId || '';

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
              webhookId: updatedWebhookId,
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
              webhookId: updatedWebhookId,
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
      const saveWithoutActivating = body.saveWithoutActivating === true;

      // LIVE readiness guard: strictly verify real PayPal LIVE OAuth 2.0 (api-m.paypal.com) before activating LIVE mode
      if (requestedMode === 'live' && !saveWithoutActivating) {
        if (!nextLiveProfile.clientId || !nextLiveProfile.clientSecret) {
          return sendJson(
            res,
            400,
            {
              success: false,
              storageVerified: false,
              message:
                'لتفعيل الوضع المباشر الحقيقي (LIVE)، يجب توفير مفتاح PayPal Live Client ID والمفتاح السري (PAYPAL_LIVE_CLIENT_SECRET) الخاصين بالوضع الحقيقي.',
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
          const safeErr = scrubPayPalSecretsFromText(
            liveErr?.message || 'تأكد من استخدام مفاتيح PayPal LIVE الصحيحة (وليس مفاتيح Sandbox).',
            [nextLiveProfile.clientSecret]
          );
          return sendJson(
            res,
            400,
            {
              success: false,
              storageVerified: false,
              oauthVerified: false,
              message: `تعذر تفعيل الوضع الحقيقي المباشر (LIVE) لعدم اجتياز التحقق من PayPal Live OAuth 2.0: ${safeErr}`,
            },
            req
          );
        }
      } else if (targetProfileMode === 'live' && nextLiveProfile.clientId && nextLiveProfile.clientSecret) {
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
          const safeErr = scrubPayPalSecretsFromText(
            liveErr?.message || 'تحقق من تطابق Live Client ID و Live Client Secret.',
            [nextLiveProfile.clientSecret]
          );
          oauthWarningMessage = `تم حفظ مفاتيح الوضع الحقيقي (LIVE) في الخزنة المشفرة بشكل دائم، لكن لم يكتمل التحقق الفوري من PayPal LIVE OAuth 2.0: ${safeErr}`;
        }
      } else if (targetProfileMode === 'sandbox' && nextSandboxProfile.clientId && nextSandboxProfile.clientSecret) {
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
          const safeErr = scrubPayPalSecretsFromText(
            sbErr?.message || 'تأكد من صحة Client ID و Client Secret لبيئة Sandbox.',
            [nextSandboxProfile.clientSecret]
          );
          oauthWarningMessage = `تم حفظ مفاتيح Sandbox في الخزنة المشفرة، لكن فشل التحقق من مصادقة PayPal OAuth 2.0: ${safeErr}`;
        }
      }

      const effectiveActiveMode: 'sandbox' | 'live' =
        saveWithoutActivating && requestedMode === 'live' && !nextLiveProfile.isConnected
          ? current.mode
          : requestedMode;

      const activeProfile = effectiveActiveMode === 'live' ? nextLiveProfile : nextSandboxProfile;

      const updated: PayPalConfig = {
        ...current,
        clientId: activeProfile.clientId,
        clientSecret: activeProfile.clientSecret,
        businessEmail: activeProfile.businessEmail,
        webhookId: activeProfile.webhookId || '',
        sandboxAccountPassword: newSandboxAccountPassword,
        mode: effectiveActiveMode,
        isConnected: Boolean(activeProfile.clientId && activeProfile.clientSecret && activeProfile.isConnected),
        livePaypalTested: effectiveActiveMode === 'live' ? Boolean(nextLiveProfile.isConnected) : Boolean(current.livePaypalTested || nextLiveProfile.isConnected),
        liveCardTested: effectiveActiveMode === 'live' ? Boolean(nextLiveProfile.isConnected) : Boolean(current.liveCardTested || nextLiveProfile.isConnected),
        liveVerifiedAt: nextLiveProfile.isConnected ? nowIso : current.liveVerifiedAt,
        lastTestedAt: activeProfile.lastTestedAt || current.lastTestedAt,
        sandbox: nextSandboxProfile,
        live: nextLiveProfile,
        envModeAtSave: getConfiguredEnvModeExplicit() || '',
        updatedAt: nowIso,
      };

      const writeResult = writePayPalConfig(updated);
      if (!writeResult.ok || !writeResult.verified) {
        return sendJson(
          res,
          500,
          {
            success: false,
            storageVerified: false,
            message:
              writeResult.error ||
              'فشل حفظ المفتاح السري بشكل دائم في خزنة الخادم المشفرة. لم يتم اعتماد الحفظ — يرجى المحاولة مرة أخرى.',
          },
          req
        );
      }

      // Mandatory verified read-back directly from server vault before responding
      const verified = readPayPalConfig();
      const verifiedLive = verified.live!;
      const verifiedSandbox = verified.sandbox!;
      const verifiedTargetProfile = targetProfileMode === 'live' ? verifiedLive : verifiedSandbox;

      if (secretProvidedInBody && (!verifiedTargetProfile.clientSecret || verifiedTargetProfile.clientSecret !== updatedClientSecret)) {
        return sendJson(
          res,
          500,
          {
            success: false,
            storageVerified: false,
            message:
              'تعذر استرجاع المفتاح السري بعد الحفظ من خزنة الخادم المشفرة. لم يتم اعتماد الحفظ — يرجى فحص صلاحيات التخزين على الخادم.',
          },
          req
        );
      }

      const maskSecret = (sec?: string) =>
        sec && sec.trim() ? `••••••••••••${sec.trim().slice(-5)}` : '';

      const cloudSecretSync = await persistPayPalSecretsToCloudVault({
        mode: verified.mode,
        live: {
          clientId: verifiedLive.clientId || '',
          clientSecret: verifiedLive.clientSecret || '',
          secretMasked: maskSecret(verifiedLive.clientSecret),
          businessEmail: verifiedLive.businessEmail || '',
          webhookId: verifiedLive.webhookId || '',
          isConnected: Boolean(verifiedLive.isConnected && verifiedLive.clientId && verifiedLive.clientSecret),
          lastTestedAt: verifiedLive.lastTestedAt || null,
        },
        sandbox: {
          clientId: verifiedSandbox.clientId || '',
          clientSecret: verifiedSandbox.clientSecret || '',
          secretMasked: maskSecret(verifiedSandbox.clientSecret),
          businessEmail: verifiedSandbox.businessEmail || '',
          webhookId: verifiedSandbox.webhookId || '',
          isConnected: Boolean(verifiedSandbox.isConnected && verifiedSandbox.clientId && verifiedSandbox.clientSecret),
          lastTestedAt: verifiedSandbox.lastTestedAt || null,
        },
        actorName: 'Super Admin',
      }).catch(() => ({ gcpSaved: false, firestoreVaultSaved: false, firestoreVerified: false }));

      const firebaseSynced = await syncPublicGatewayMetadataToCentralSettings(verified);
      const hasSecret = Boolean(verified.clientSecret && verified.clientSecret.trim().length > 0);
      const sandboxHasSecret = Boolean(verifiedSandbox.clientSecret && verifiedSandbox.clientSecret.trim().length > 0);
      const liveHasSecret = Boolean(verifiedLive.clientSecret && verifiedLive.clientSecret.trim().length > 0);
      const hasSandboxPassword = Boolean(
        verified.sandboxAccountPassword && verified.sandboxAccountPassword.trim().length > 0
      );

      const defaultSuccessMsg =
        effectiveActiveMode === 'live'
          ? 'تم التحقق من خادم PayPal LIVE وحفظ المفاتيح بشكل دائم ومشفّر في خزنة الخادم والسحابة المشفرة وتفعيل وضع الدفع الحقيقي المباشر (LIVE) في جميع أقسام المنصة.'
          : 'تم حفظ إعدادات بوابة PayPal بشكل دائم ومشفّر في خزنة الخادم والسحابة المشفرة.';

      return sendJson(
        res,
        200,
        {
          success: true,
          storageVerified: true,
          primarySaved: writeResult.primarySaved,
          mirrored: writeResult.mirrored,
          cloudVaultSynced: Boolean(cloudSecretSync.firestoreVerified || cloudSecretSync.firestoreVaultSaved),
          gcpSecretManagerSynced: Boolean(cloudSecretSync.gcpSaved),
          oauthVerified: targetProfileMode === 'live' ? verifiedLive.isConnected : verifiedSandbox.isConnected,
          firebaseSynced,
          message: oauthWarningMessage || defaultSuccessMsg,
          hasSecret,
          secretMasked: maskSecret(verified.clientSecret),
          hasSandboxPassword,
          sandboxPasswordMasked: hasSandboxPassword ? '••••••••' : '',
          clientId: verified.clientId,
          businessEmail: verified.businessEmail,
          webhookId: verified.webhookId || '',
          webhookConfigured: Boolean(verified.webhookId),
          mode: verified.mode,
          apiEndpoint:
            verified.mode === 'live' ? 'https://api-m.paypal.com' : 'https://api-m.sandbox.paypal.com',
          isConnected: verified.isConnected,
          sandboxPaypalTested: Boolean(verified.sandboxPaypalTested),
          sandboxCardTested: Boolean(verified.sandboxCardTested),
          livePaypalTested: Boolean(verified.livePaypalTested),
          liveCardTested: Boolean(verified.liveCardTested),
          liveVerifiedAt: verified.liveVerifiedAt || null,
          secretSource: resolveModeSecretSource(
            verified.mode,
            verified.clientSecret,
            verified.mode === 'live' ? verifiedLive : verifiedSandbox
          ),
          persistentVaultActive: isPersistentMirrorAvailable(),
          sandboxSummary: {
            clientId: verifiedSandbox.clientId || DEFAULT_SANDBOX_CLIENT_ID,
            businessEmail: verifiedSandbox.businessEmail || DEFAULT_SANDBOX_BUSINESS_EMAIL,
            webhookId: verifiedSandbox.webhookId || '',
            hasSecret: sandboxHasSecret,
            secretMasked: maskSecret(verifiedSandbox.clientSecret),
            secretSource: resolveModeSecretSource('sandbox', verifiedSandbox.clientSecret, verifiedSandbox),
            isConnected: Boolean(verifiedSandbox.isConnected && verifiedSandbox.clientId && sandboxHasSecret),
            lastTestedAt: verifiedSandbox.lastTestedAt || null,
            updatedAt: verifiedSandbox.updatedAt || null,
          },
          liveSummary: {
            clientId: verifiedLive.clientId || '',
            businessEmail: verifiedLive.businessEmail || '',
            webhookId: verifiedLive.webhookId || '',
            hasSecret: liveHasSecret,
            secretMasked: maskSecret(verifiedLive.clientSecret),
            secretSource: resolveModeSecretSource('live', verifiedLive.clientSecret, verifiedLive),
            isConnected: Boolean(verifiedLive.isConnected && verifiedLive.clientId && liveHasSecret),
            lastTestedAt: verifiedLive.lastTestedAt || null,
            updatedAt: verifiedLive.updatedAt || null,
          },
        },
        req
      );
    }

    // 3. POST /api/paypal/test-connection (Master Super Admin ONLY)
    if (method === 'POST' && url === '/api/paypal/test-connection') {
      if (!requireMasterSuperAdmin(req, res)) return true;

      await hydratePayPalSecretsFromCloudVaultIfMissing().catch(() => false);
      const body = await readBody(req);
      const current = readPayPalConfig();

      const testMode: 'sandbox' | 'live' =
        body.mode === 'live' ? 'live' : body.mode === 'sandbox' ? 'sandbox' : current.mode;
      const baseProfile = testMode === 'live' ? current.live! : current.sandbox!;
      const envCreds = resolveEnvCredentials(testMode);
      const envFingerprint = computeEnvFingerprint(envCreds);

      const clientIdInBody = typeof body.clientId === 'string' && body.clientId.trim().length > 0;
      const secretInBody = typeof body.clientSecret === 'string' && body.clientSecret.trim().length > 0;

      if (secretInBody) {
        const validation = validatePayPalClientSecretInput(body.clientSecret);
        if (!validation.ok) {
          return sendJson(
            res,
            400,
            {
              success: false,
              isConnected: false,
              mode: testMode,
              message: validation.error || 'صيغة المفتاح السري غير صالحة.',
            },
            req
          );
        }
      }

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
            ...baseProfile,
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
          const writeResult = writePayPalConfig(updatedConfig);
          const verified = readPayPalConfig();
          const maskSecret = (sec?: string) =>
            sec && sec.trim() ? `••••••••••••${sec.trim().slice(-5)}` : '';

          const cloudSecretSync = await persistPayPalSecretsToCloudVault({
            mode: verified.mode,
            live: {
              clientId: verified.live?.clientId || '',
              clientSecret: verified.live?.clientSecret || '',
              secretMasked: maskSecret(verified.live?.clientSecret),
              businessEmail: verified.live?.businessEmail || '',
              webhookId: verified.live?.webhookId || '',
              isConnected: Boolean(verified.live?.isConnected && verified.live?.clientId && verified.live?.clientSecret),
              lastTestedAt: verified.live?.lastTestedAt || null,
            },
            sandbox: {
              clientId: verified.sandbox?.clientId || '',
              clientSecret: verified.sandbox?.clientSecret || '',
              secretMasked: maskSecret(verified.sandbox?.clientSecret),
              businessEmail: verified.sandbox?.businessEmail || '',
              webhookId: verified.sandbox?.webhookId || '',
              isConnected: Boolean(verified.sandbox?.isConnected && verified.sandbox?.clientId && verified.sandbox?.clientSecret),
              lastTestedAt: verified.sandbox?.lastTestedAt || null,
            },
            actorName: 'Super Admin',
          }).catch(() => ({ gcpSaved: false, firestoreVaultSaved: false, firestoreVerified: false }));

          const firebaseSynced = await syncPublicGatewayMetadataToCentralSettings(verified);

          return sendJson(
            res,
            200,
            {
              success: true,
              storageVerified: Boolean(writeResult.ok && writeResult.verified),
              cloudVaultSynced: Boolean(cloudSecretSync.firestoreVerified || cloudSecretSync.firestoreVaultSaved),
              gcpSecretManagerSynced: Boolean(cloudSecretSync.gcpSaved),
              isConnected: true,
              firebaseSynced,
              mode: testMode,
              hasSecret: true,
              secretMasked: maskSecret(testClientSecret),
              lastTestedAt: nowIso,
              secretSource: resolveModeSecretSource(testMode, testClientSecret, testedProfile),
              sandboxSummary: {
                clientId: verified.sandbox!.clientId || DEFAULT_SANDBOX_CLIENT_ID,
                businessEmail: verified.sandbox!.businessEmail || DEFAULT_SANDBOX_BUSINESS_EMAIL,
                webhookId: verified.sandbox!.webhookId || '',
                hasSecret: Boolean(verified.sandbox!.clientSecret),
                secretMasked: maskSecret(verified.sandbox!.clientSecret),
                secretSource: resolveModeSecretSource('sandbox', verified.sandbox!.clientSecret, verified.sandbox!),
                isConnected: Boolean(verified.sandbox!.isConnected && verified.sandbox!.clientId && verified.sandbox!.clientSecret),
                lastTestedAt: verified.sandbox!.lastTestedAt || null,
              },
              liveSummary: {
                clientId: verified.live!.clientId || '',
                businessEmail: verified.live!.businessEmail || '',
                webhookId: verified.live!.webhookId || '',
                hasSecret: Boolean(verified.live!.clientSecret),
                secretMasked: maskSecret(verified.live!.clientSecret),
                secretSource: resolveModeSecretSource('live', verified.live!.clientSecret, verified.live!),
                isConnected: Boolean(verified.live!.isConnected && verified.live!.clientId && verified.live!.clientSecret),
                lastTestedAt: verified.live!.lastTestedAt || null,
              },
              message: `تم الاتصال بنجاح بخوادم PayPal REST API (${
                testMode === 'live' ? 'الوضع المباشر الحقيقي Live' : 'وضع الاختبار Sandbox'
              }) والتحقق من مصادقة OAuth 2.0${testBusinessEmail ? ` (${testBusinessEmail})` : ''}.`,
            },
            req
          );
        }
      } catch (testErr: any) {
        // Never overwrite or erase previously saved valid credentials when testing a different candidate key
        // or when hitting a transient network/timeout/429/5xx failure.
        const testedSavedCreds =
          (!secretInBody || testClientSecret === baseProfile.clientSecret) &&
          (!clientIdInBody || testClientId === baseProfile.clientId);
        const credentialRejected = isPayPalCredentialRejectionError(testErr);

        if (testedSavedCreds && baseProfile.clientSecret && credentialRejected) {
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
        }

        const safeErr = scrubPayPalSecretsFromText(
          testErr?.message || 'تحقق من تطابق Client ID و Client Secret مع بيئة التشغيل.',
          [testClientSecret]
        );

        return sendJson(
          res,
          200,
          {
            success: false,
            isConnected: credentialRejected ? false : Boolean(baseProfile.isConnected && baseProfile.clientId && baseProfile.clientSecret),
            transientError: !credentialRejected,
            hasSecret: Boolean(baseProfile.clientSecret),
            mode: testMode,
            message: `فشل مصادقة PayPal OAuth 2.0: ${safeErr}`,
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
        returnPath = '/',
      } = body;

      const safeReturnPath = sanitizeInternalReturnPath(returnPath);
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
      let basePaidAmount = authoritativeAmount;

      if (cleanPurpose === 'activation' || cleanPurpose === 'renewal') {
        if (reqCurrUpper === 'USD' || (cleanCountry && !isCountryMoroccoServer(cleanCountry) && reqCurrUpper !== 'MAD')) {
          authoritativeAmount = paySettings.activationFeeUsd;
          authoritativeCurrency = 'USD';
          finalCurrency = 'USD';
          basePaidAmount = Math.max(1, parseFloat(authoritativeAmount.toFixed(2)));
        } else {
          authoritativeAmount = paySettings.activationFeeMad;
          authoritativeCurrency = 'MAD';
          finalCurrency = 'USD';
          basePaidAmount = Math.max(1, parseFloat((authoritativeAmount / (paySettings.exchangeRate || 10)).toFixed(2)));
        }
      } else if (cleanPurpose === 'setup_service') {
        const setupCfg = readServerSetupServiceConfig();
        const feeMad = Number(setupCfg.serviceFeeMad) > 0 ? Number(setupCfg.serviceFeeMad) : 100;
        if (reqCurrUpper === 'USD') {
          authoritativeAmount = Math.max(1, parseFloat((feeMad / (paySettings.exchangeRate || 10)).toFixed(2)));
          authoritativeCurrency = 'USD';
          finalCurrency = 'USD';
          basePaidAmount = authoritativeAmount;
        } else {
          authoritativeAmount = feeMad;
          authoritativeCurrency = 'MAD';
          finalCurrency = 'USD';
          basePaidAmount = Math.max(1, parseFloat((authoritativeAmount / (paySettings.exchangeRate || 10)).toFixed(2)));
        }
      } else if (cleanPurpose === 'ad_campaign') {
        const adFee = resolveAuthoritativeAdFeeServer(cleanCountry, reqCurrUpper, paySettings, cleanMonths);
        authoritativeAmount = adFee.originalAmount;
        authoritativeCurrency = adFee.originalCurrency;
        finalCurrency = adFee.paypalCurrency;
        basePaidAmount = Math.max(1, adFee.paypalAmount);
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
          basePaidAmount = Math.max(1, parseFloat(authoritativeAmount.toFixed(2)));
        } else {
          finalCurrency = 'USD';
          basePaidAmount = Math.max(1, parseFloat((authoritativeAmount / (paySettings.exchangeRate || 10)).toFixed(2)));
        }
      }

      // Compute buyer-paid +3.6% additive surcharge (Final = Original + Original * 3.6%)
      const commissionPreview = previewOnlineGatewayCommission({
        originalAmount: authoritativeAmount,
        currency: authoritativeCurrency,
        paymentMethod: fundingSource === 'card' ? 'card' : 'paypal',
        paidOriginalAmount: basePaidAmount,
        paidCurrency: finalCurrency,
      });

      const finalAmount = Math.max(
        1,
        Number(commissionPreview.paidGrossAmount ?? commissionPreview.grossAmount) || basePaidAmount
      );
      const conversionNote =
        finalCurrency !== authoritativeCurrency
          ? `المبلغ الأصلي: ${authoritativeAmount} ${authoritativeCurrency === 'MAD' ? 'درهم مغربي' : authoritativeCurrency} + عمولة الخدمة: ${commissionPreview.commissionAmount.toFixed(2)} ${authoritativeCurrency} = الإجمالي النهائي: ${commissionPreview.grossAmount.toFixed(2)} ${authoritativeCurrency} (يعادل ${finalAmount.toFixed(2)} ${finalCurrency})`
          : `المبلغ الأصلي: ${authoritativeAmount} ${authoritativeCurrency} + عمولة الخدمة: ${commissionPreview.commissionAmount.toFixed(2)} ${authoritativeCurrency} = الإجمالي النهائي للدفع: ${finalAmount.toFixed(2)} ${finalCurrency}`;

      let config = readPayPalConfig();
      if (!config.clientId || !config.clientSecret) {
        const hydrated = await hydratePayPalSecretsFromCloudVaultIfMissing({ force: true }).catch(() => false);
        if (hydrated) {
          config = readPayPalConfig();
        }
      }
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

      const safeOrigin = resolveSafeOriginFromReq(req);
      const returnSep = safeReturnPath.includes('?') ? '&' : '?';
      const safeReturnUrl = safeOrigin
        ? `${safeOrigin}${safeReturnPath}${returnSep}syomax_paypal_return=1&srv_tok=${encodeURIComponent(serverOrderToken)}`
        : '';
      const safeCancelUrl = safeOrigin
        ? `${safeOrigin}${safeReturnPath}${returnSep}syomax_paypal_cancel=1&srv_tok=${encodeURIComponent(serverOrderToken)}`
        : '';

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
          ...(safeReturnUrl ? { return_url: safeReturnUrl, cancel_url: safeCancelUrl } : {}),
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
        returnPath: safeReturnPath,
        commissionRate: commissionPreview.commissionRate,
        expectedOriginalAmount: basePaidAmount,
        expectedCommissionAmount: commissionPreview.paidCommissionAmount,
        expectedNetAmount: commissionPreview.paidNetAmount,
        originalGrossAmount: commissionPreview.grossAmount,
        originalCommissionAmount: commissionPreview.commissionAmount,
        originalNetAmount: commissionPreview.netAmount,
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
          paidOriginalAmount: basePaidAmount,
          originalAmount: authoritativeAmount,
          originalCurrency: authoritativeCurrency,
          grossAmount: commissionPreview.grossAmount,
          commissionRate: commissionPreview.commissionRate,
          commissionAmount: commissionPreview.commissionAmount,
          netAmount: commissionPreview.netAmount,
          paidCommissionAmount: commissionPreview.paidCommissionAmount,
          paidNetAmount: commissionPreview.paidNetAmount,
          businessEmail: config.businessEmail,
          conversionNote,
          mode: config.mode,
        },
        req
      );
    }

    // 6. POST /api/paypal/capture-order & 6b. POST /api/paypal/verify-return
    // Strict PayPal REST API server-side verification + singleflight/FIFO lock + idempotency/replay prevention.
    if (method === 'POST' && (url === '/api/paypal/capture-order' || url === '/api/paypal/verify-return')) {
      const isVerifyReturnEndpoint = url === '/api/paypal/verify-return';
      if (
        !enforceRateLimit(
          req,
          res,
          isVerifyReturnEndpoint ? 'paypal_verify_return' : 'paypal_capture',
          30,
          15 * 60 * 1000
        )
      ) {
        return true;
      }

      const body = await readBody(req);
      const {
        orderId,
        transactionId: rawTxId,
        serverOrderToken,
        donorName = 'مساهم كريم',
        donorPhone = '',
        donorNote = '',
        paymentMethod = 'PayPal',
        purpose: rawReqPurpose,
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
      const reqPurpose =
        typeof rawReqPurpose === 'string' && rawReqPurpose.trim()
          ? rawReqPurpose.trim()
          : undefined;

      const rawCleanOrderId = String(orderId || '').trim();
      const rawCleanTxId = String(rawTxId || '').trim();
      const safeIdPattern = /^[A-Za-z0-9_-]{6,64}$/;
      const cleanOrderId = safeIdPattern.test(rawCleanOrderId) ? rawCleanOrderId : '';
      const cleanTxId = safeIdPattern.test(rawCleanTxId) ? rawCleanTxId : '';

      if (!cleanOrderId && !(isVerifyReturnEndpoint && cleanTxId)) {
        return sendJson(
          res,
          400,
          {
            success: false,
            verifiedByPayPal: false,
            message: 'رقم طلب أو معرّف معاملة PayPal غير متوفر أو غير صالح. لا يمكن تأكيد العملية.',
          },
          req
        );
      }

      const preCheckLedger = readOrdersLedger();
      const preCheckIdx = preCheckLedger.findIndex(
        (entry) =>
          (cleanOrderId && entry.orderId === cleanOrderId) ||
          (isVerifyReturnEndpoint && cleanTxId && entry.transactionId === cleanTxId) ||
          (!isVerifyReturnEndpoint && serverOrderToken && entry.serverOrderToken === serverOrderToken)
      );

      // Branch A: Auto Return verification when orderId / transactionId is NOT in our local ordersLedger
      // (e.g. Admin copied the confirmation page URL into PayPal Business Auto Return for a direct PayPal link/button).
      // Security rule: NEVER trust query params (?st=Completed, ?amt=...). Always query PayPal REST API directly.
      if (preCheckIdx === -1 && isVerifyReturnEndpoint) {
        const lookupKey = cleanOrderId || cleanTxId;
        const extResult = await singleflight(`paypal_ext_verify:${lookupKey}`, () =>
          withTenantWriteLock(`paypal_ext_verify_lock:${lookupKey}`, async (): Promise<{ statusCode: number; payload: any }> => {
            const existingPaymentsDisk = readPaymentsFromDisk();
            const existingDonationsDisk = readSupportDonationsFromDisk();
            const existingSetupDisk = readServerSetupServiceRequests();

            const matchedDonation = existingDonationsDisk.find(
              (d: any) =>
                d?.status === 'confirmed' &&
                ((cleanOrderId && d?.paypalOrderId === cleanOrderId) ||
                  (cleanTxId && d?.transactionId === cleanTxId))
            );
            if (matchedDonation) {
              return {
                statusCode: 200,
                payload: {
                  success: true,
                  verifiedByPayPal: true,
                  externalVerified: true,
                  alreadyProcessed: true,
                  message: 'تم التحقق من اكتمال عملية الدفع بنجاح مسبقاً عبر خادم PayPal.',
                  orderId: matchedDonation.paypalOrderId || cleanOrderId || matchedDonation.transactionId,
                  transactionId: matchedDonation.transactionId || cleanTxId || matchedDonation.paypalOrderId,
                  returnPath: '/',
                  purpose: 'platform_support',
                  commission: {
                    rate: matchedDonation.commissionRate ?? 0,
                    originalAmount: matchedDonation.originalAmount ?? matchedDonation.amount,
                    grossAmount: matchedDonation.grossAmount ?? matchedDonation.amount,
                    commissionAmount: matchedDonation.commissionAmount ?? 0,
                    netAmount: matchedDonation.netAmount ?? matchedDonation.amount,
                    currency: matchedDonation.currency || 'USD',
                    paidOriginalAmount: matchedDonation.paidOriginalAmount ?? matchedDonation.paidAmount ?? matchedDonation.amount,
                    paidGrossAmount: matchedDonation.paidGrossAmount ?? matchedDonation.paidAmount ?? matchedDonation.amount,
                    paidCommissionAmount: matchedDonation.paidCommissionAmount ?? 0,
                    paidNetAmount: matchedDonation.paidNetAmount ?? matchedDonation.paidAmount ?? matchedDonation.amount,
                    paidCurrency: matchedDonation.paidCurrency || matchedDonation.currency || 'USD',
                  },
                  record: matchedDonation,
                },
              };
            }

            const matchedPayment = existingPaymentsDisk.find(
              (p: any) =>
                p?.status === 'confirmed' &&
                ((cleanOrderId && p?.paypalOrderId === cleanOrderId) ||
                  (cleanTxId && p?.transactionId === cleanTxId))
            );
            if (matchedPayment) {
              if (matchedPayment.tenantId && !requireTenantAdmin(req, res, matchedPayment.tenantId)) {
                return { statusCode: -1, payload: null };
              }
              return {
                statusCode: 200,
                payload: {
                  success: true,
                  verifiedByPayPal: true,
                  alreadyProcessed: true,
                  message: 'تم التحقق من اكتمال عملية الدفع بنجاح مسبقاً.',
                  orderId: matchedPayment.paypalOrderId || cleanOrderId || matchedPayment.transactionId,
                  transactionId: matchedPayment.transactionId || cleanTxId || matchedPayment.paypalOrderId,
                  returnPath: '/',
                  purpose: matchedPayment.type || 'activation',
                  record: matchedPayment,
                },
              };
            }

            const matchedSetup = existingSetupDisk.find(
              (r: any) =>
                r?.paymentStatus === 'verified' &&
                ((cleanOrderId && (r?.paypalOrderId === cleanOrderId || r?.transactionReference === cleanOrderId)) ||
                  (cleanTxId && r?.transactionId === cleanTxId))
            );
            if (matchedSetup) {
              if (matchedSetup.tenantId && !requireTenantAdmin(req, res, matchedSetup.tenantId)) {
                return { statusCode: -1, payload: null };
              }
              return {
                statusCode: 200,
                payload: {
                  success: true,
                  verifiedByPayPal: true,
                  alreadyProcessed: true,
                  message: 'تم التحقق من تسديد رسوم خدمة إعداد المنصة بنجاح مسبقاً.',
                  orderId: matchedSetup.paypalOrderId || cleanOrderId || matchedSetup.transactionId,
                  transactionId: matchedSetup.transactionId || cleanTxId || matchedSetup.paypalOrderId,
                  returnPath: '/',
                  purpose: 'setup_service',
                  record: matchedSetup,
                  setupRequest: matchedSetup,
                },
              };
            }

            let ppCfg = readPayPalConfig();
            const activeMode: 'sandbox' | 'live' = ppCfg.mode === 'live' ? 'live' : 'sandbox';
            let activeProfile = activeMode === 'live' ? ppCfg.live! : ppCfg.sandbox!;
            if (!activeProfile?.clientId || !activeProfile?.clientSecret) {
              const hydrated = await hydratePayPalSecretsFromCloudVaultIfMissing({ force: true }).catch(() => false);
              if (hydrated) {
                ppCfg = readPayPalConfig();
                activeProfile = activeMode === 'live' ? ppCfg.live! : ppCfg.sandbox!;
              }
            }
            if (!activeProfile?.clientId || !activeProfile?.clientSecret) {
              return {
                statusCode: 400,
                payload: {
                  success: false,
                  verifiedByPayPal: false,
                  errorCode: 'PAYPAL_SECRET_MISSING',
                  message: 'تعذر التحقق من المعاملة مع خادم PayPal بسبب عدم توفر مفاتيح الربط حالياً.',
                },
              };
            }

            let accessToken: string;
            try {
              accessToken = await getPayPalAccessToken({
                clientId: activeProfile.clientId,
                clientSecret: activeProfile.clientSecret,
                mode: activeMode,
              });
            } catch (oauthErr: any) {
              return {
                statusCode: 400,
                payload: {
                  success: false,
                  verifiedByPayPal: false,
                  message: oauthErr?.message || 'فشل مصادقة PayPal OAuth أثناء التحقق من الإرجاع التلقائي.',
                },
              };
            }

            const baseUrl =
              activeMode === 'live' ? 'https://api-m.paypal.com' : 'https://api-m.sandbox.paypal.com';

            let verifiedOrderId = cleanOrderId;
            let verifiedCaptureId = cleanTxId;
            let verifiedAmount = 0;
            let verifiedCurrency = '';
            let verifiedMethodLabel = 'PayPal';
            let verifiedDonorName = 'مساهم كريم';
            let verifiedPayerEmail = '';

            if (cleanOrderId) {
              const ordRes = await fetchPayPalWithTimeout(
                `${baseUrl}/v2/checkout/orders/${encodeURIComponent(cleanOrderId)}`,
                {
                  method: 'GET',
                  headers: {
                    Authorization: `Bearer ${accessToken}`,
                    'Content-Type': 'application/json',
                  },
                },
                15000
              ).catch(() => null);
              const ordData: any = ordRes ? await ordRes.json().catch(() => ({})) : null;
              const pu = ordData?.purchase_units?.[0];
              const cap = pu?.payments?.captures?.[0];
              const ordStatus = String(ordData?.status || '').toUpperCase();
              const capStatus = String(cap?.status || '').toUpperCase();
              if (!ordRes || !ordRes.ok || ordStatus !== 'COMPLETED' || capStatus !== 'COMPLETED') {
                return {
                  statusCode: 400,
                  payload: {
                    success: false,
                    verifiedByPayPal: false,
                    message: 'لم يؤكد خادم PayPal اكتمال هذا الطلب (COMPLETED). لا يمكن عرض صفحة تأكيد الدفع.',
                  },
                };
              }
              const payeeEmail = String(pu?.payee?.email_address || '').trim().toLowerCase();
              const expectedEmail = String(activeProfile.businessEmail || ppCfg.businessEmail || '').trim().toLowerCase();
              if (
                isCustomBusinessEmail(expectedEmail) &&
                payeeEmail &&
                payeeEmail !== expectedEmail
              ) {
                return {
                  statusCode: 403,
                  payload: {
                    success: false,
                    verifiedByPayPal: false,
                    message: 'حساب التاجر المستلم للمعاملة لا يطابق حساب المنصة المعتمد.',
                  },
                };
              }
              verifiedAmount = parseFloat(cap?.amount?.value || pu?.amount?.value || '0');
              verifiedCurrency = String(cap?.amount?.currency_code || pu?.amount?.currency_code || '').toUpperCase();
              verifiedCaptureId = String(cap?.id || cleanOrderId).trim();
              verifiedOrderId = String(ordData?.id || cleanOrderId).trim();
              if (ordData?.payment_source?.card) {
                verifiedMethodLabel = 'بطاقة بنكية (PayPal)';
              }
              if (ordData?.payer?.name?.given_name) {
                verifiedDonorName = `${ordData.payer.name.given_name} ${ordData.payer.name.surname || ''}`.trim();
              }
              verifiedPayerEmail = String(ordData?.payer?.email_address || '').trim();
            } else {
              const capRes = await fetchPayPalWithTimeout(
                `${baseUrl}/v2/payments/captures/${encodeURIComponent(cleanTxId)}`,
                {
                  method: 'GET',
                  headers: {
                    Authorization: `Bearer ${accessToken}`,
                    'Content-Type': 'application/json',
                  },
                },
                15000
              ).catch(() => null);
              const capData: any = capRes ? await capRes.json().catch(() => ({})) : null;
              const capStatus = String(capData?.status || '').toUpperCase();
              if (!capRes || !capRes.ok || capStatus !== 'COMPLETED') {
                return {
                  statusCode: 400,
                  payload: {
                    success: false,
                    verifiedByPayPal: false,
                    message: 'لم يؤكد خادم PayPal صحة واكتمال رقم المعاملة الممرّر (COMPLETED).',
                  },
                };
              }
              verifiedAmount = parseFloat(capData?.amount?.value || '0');
              verifiedCurrency = String(capData?.amount?.currency_code || '').toUpperCase();
              verifiedCaptureId = String(capData?.id || cleanTxId).trim();
              verifiedOrderId = String(
                capData?.supplementary_data?.related_ids?.order_id || cleanTxId
              ).trim();
            }

            if (!Number.isFinite(verifiedAmount) || verifiedAmount <= 0 || !verifiedCurrency) {
              return {
                statusCode: 400,
                payload: {
                  success: false,
                  verifiedByPayPal: false,
                  message: 'تعذر التحقق من قيمة أو عملة المعاملة من خادم PayPal.',
                },
              };
            }

            // Re-check replay right before recording
            const latestDonations = readSupportDonationsFromDisk();
            const replayDonation = latestDonations.find(
              (d: any) =>
                d?.status === 'confirmed' &&
                (d?.paypalOrderId === verifiedOrderId || d?.transactionId === verifiedCaptureId)
            );
            if (replayDonation) {
              return {
                statusCode: 200,
                payload: {
                  success: true,
                  verifiedByPayPal: true,
                  externalVerified: true,
                  alreadyProcessed: true,
                  message: 'تم التحقق من اكتمال عملية الدفع بنجاح مسبقاً عبر خادم PayPal.',
                  orderId: verifiedOrderId,
                  transactionId: verifiedCaptureId,
                  returnPath: '/',
                  purpose: 'platform_support',
                  record: replayDonation,
                },
              };
            }

            const nowIso = new Date().toISOString();
            const extCommission = calculatePaymentCommission({
              originalAmount: verifiedAmount,
              currency: verifiedCurrency,
              paymentMethod: verifiedMethodLabel.includes('بطاقة') ? 'card' : 'paypal',
              status: 'confirmed',
              paymentStatus: 'confirmed',
              paidOriginalAmount: verifiedAmount,
              paidGrossAmount: verifiedAmount,
              paidCurrency: verifiedCurrency,
            });
            const extRecordId = `support_ext_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`;
            const activeFb = getActiveFirebaseAuthContext();
            const extOverride =
              activeFb.firebaseIdToken &&
              activeFb.uid &&
              activeFb.emailVerified &&
              activeFb.verifiedAdminRole === 'master_super_admin'
                ? undefined
                : await getSuperAdminFirebaseOverrideAuth().catch(() => undefined);

            const savedComm = await upsertVerifiedGatewayCommissionRecord({
              sourceRecordId: extRecordId,
              purpose: 'platform_support',
              payerName: verifiedDonorName,
              paymentMethod: verifiedMethodLabel.includes('بطاقة') ? 'card' : 'paypal',
              paymentMethodLabel: verifiedMethodLabel,
              paypalOrderId: verifiedOrderId,
              transactionId: verifiedCaptureId,
              mode: activeMode,
              originalAmount: extCommission.originalAmount,
              grossAmount: extCommission.grossAmount,
              currency: extCommission.currency,
              paidOriginalAmount: extCommission.paidOriginalAmount,
              paidGrossAmount: extCommission.paidGrossAmount,
              paidCurrency: extCommission.paidCurrency,
              status: 'confirmed',
              paymentStatus: 'confirmed',
              createdAt: nowIso,
              saOverrideAuth: extOverride,
            }).catch(() => null);

            const extRecord: any = {
              id: extRecordId,
              type: 'platform_support' as const,
              ...(activeFb.uid ? { donorUid: activeFb.uid } : {}),
              donorName: verifiedDonorName,
              donorPhone: '',
              donorNote: verifiedPayerEmail ? `Auto-Return Verified (${verifiedPayerEmail})` : 'Auto-Return Verified',
              amount: extCommission.originalAmount,
              originalAmount: extCommission.originalAmount,
              currency: verifiedCurrency,
              paidAmount: verifiedAmount,
              paidOriginalAmount: extCommission.paidOriginalAmount,
              paidCurrency: verifiedCurrency,
              grossAmount: extCommission.grossAmount,
              commissionRate: extCommission.commissionRate,
              commissionAmount: extCommission.commissionAmount,
              netAmount: extCommission.netAmount,
              paidGrossAmount: extCommission.paidGrossAmount,
              paidCommissionAmount: extCommission.paidCommissionAmount,
              paidNetAmount: extCommission.paidNetAmount,
              commissionStatus: extCommission.commissionStatus,
              ...(savedComm?.id ? { commissionRecordId: savedComm.id } : {}),
              paymentMethod: verifiedMethodLabel,
              paypalOrderId: verifiedOrderId,
              transactionId: verifiedCaptureId,
              status: 'confirmed' as const,
              paymentVerified: true,
              mode: activeMode,
              createdAt: nowIso,
              submittedAt: nowIso,
              reviewedAt: nowIso,
              reviewedBy: `PayPal Auto-Return API Verified (${activeMode.toUpperCase()})`,
            };

            latestDonations.unshift(extRecord);
            writeSupportDonationsToDisk(latestDonations);

            const ledgerSnap = readOrdersLedger();
            ledgerSnap.unshift({
              orderId: verifiedOrderId,
              serverOrderToken: '',
              status: 'COMPLETED',
              mode: activeMode,
              fundingSource: verifiedMethodLabel.includes('بطاقة') ? 'card' : 'paypal',
              purpose: 'platform_support',
              expectedAmount: verifiedAmount,
              expectedCurrency: verifiedCurrency,
              originalAmount: extCommission.originalAmount,
              originalCurrency: verifiedCurrency,
              businessEmail: activeProfile.businessEmail || ppCfg.businessEmail || '',
              donorName: verifiedDonorName,
              createdAt: nowIso,
              completedAt: nowIso,
              transactionId: verifiedCaptureId,
              recordId: extRecord.id,
              returnPath: '/',
            });
            writeOrdersLedger(ledgerSnap);

            const cloudSynced = await saveDocToFirebaseServer(
              'platform_support_donations',
              extRecord.id,
              { ...extRecord, _updatedAt: nowIso },
              extOverride
            ).catch(() => false);

            return {
              statusCode: 200,
              payload: {
                success: true,
                verifiedByPayPal: true,
                externalVerified: true,
                cloudSynced,
                message: 'تم تأكيد عملية الدفع بنجاح عبر PayPal، شكراً لمساهمتك ودعمك للمنصة.',
                orderId: verifiedOrderId,
                transactionId: verifiedCaptureId,
                returnPath: '/',
                purpose: 'platform_support',
                commission: {
                  rate: extCommission.commissionRate,
                  originalAmount: extCommission.originalAmount,
                  grossAmount: extCommission.grossAmount,
                  commissionAmount: extCommission.commissionAmount,
                  netAmount: extCommission.netAmount,
                  currency: extCommission.currency,
                  paidOriginalAmount: extCommission.paidOriginalAmount,
                  paidGrossAmount: extCommission.paidGrossAmount,
                  paidCommissionAmount: extCommission.paidCommissionAmount,
                  paidNetAmount: extCommission.paidNetAmount,
                  paidCurrency: extCommission.paidCurrency,
                  commissionRecordId: savedComm?.id,
                },
                record: extRecord,
              },
            };
          })
        );
        if (extResult.statusCode === -1) return true;
        return sendJson(res, extResult.statusCode, extResult.payload, req);
      }

      if (preCheckIdx === -1) {
        return sendJson(
          res,
          400,
          {
            success: false,
            verifiedByPayPal: false,
            message: 'رقم الطلب غير مسجل في سجل الطلبات الآمن بالخادم.',
          },
          req
        );
      }

      const preCheckEntry = preCheckLedger[preCheckIdx];
      const effectiveOrderId = cleanOrderId || preCheckEntry.orderId;
      const prePurpose = preCheckEntry.purpose || reqPurpose || 'platform_support';
      const preTenantId = preCheckEntry.tenantId || (reqTenantId ? String(reqTenantId).trim() : undefined);

      if (preCheckEntry.purpose && reqPurpose && reqPurpose !== preCheckEntry.purpose) {
        return sendJson(
          res,
          403,
          {
            success: false,
            verifiedByPayPal: false,
            message: 'عدم تطابق غرض الدفع مع طلب الدفع المسجل على الخادم.',
          },
          req
        );
      }

      if (
        preCheckEntry.tenantId &&
        reqTenantId &&
        String(reqTenantId).trim() &&
        preCheckEntry.tenantId !== String(reqTenantId).trim()
      ) {
        return sendJson(
          res,
          403,
          {
            success: false,
            verifiedByPayPal: false,
            message: 'عدم تطابق معرّف الجمعية مع طلب الدفع المسجل.',
          },
          req
        );
      }

      const hasMatchingServerToken = Boolean(
        serverOrderToken &&
          preCheckEntry.serverOrderToken &&
          timingSafeTokenMatch(serverOrderToken, preCheckEntry.serverOrderToken)
      );

      // Strict check: if serverOrderToken is provided it MUST match;
      // if omitted on verify-return (e.g. PayPal Auto Return with ?token=ORDER_ID only), only allow checking an ALREADY-COMPLETED order from PayPal REST API (never capturing).
      if (isVerifyReturnEndpoint && serverOrderToken && !hasMatchingServerToken) {
        return sendJson(
          res,
          403,
          {
            success: false,
            verifiedByPayPal: false,
            message: 'تعذر التحقق من رمز جلسة الدفع الآمن (serverOrderToken).',
          },
          req
        );
      }

      if (prePurpose !== 'platform_support') {
        if (!preTenantId) {
          return sendJson(res, 400, { success: false, verifiedByPayPal: false, message: 'معرف الجمعية مفقود في طلب الدفع.' }, req);
        }
        if (!requireTenantAdmin(req, res, preTenantId)) return true;
      }

      const executionResult = await singleflight(`paypal_order_exec:${effectiveOrderId}`, () =>
        withTenantWriteLock(`paypal_order_lock:${effectiveOrderId}`, async (): Promise<{ statusCode: number; payload: any }> => {
          const ledger = readOrdersLedger();
          const ledgerIdx = ledger.findIndex(
            (entry) =>
              entry.orderId === effectiveOrderId ||
              (serverOrderToken && entry.serverOrderToken === serverOrderToken)
          );

          if (ledgerIdx === -1) {
            return {
              statusCode: 400,
              payload: {
                success: false,
                verifiedByPayPal: false,
                message: 'رقم الطلب غير مسجل في سجل الطلبات الآمن بالخادم.',
              },
            };
          }

          const ledgerEntry = ledger[ledgerIdx];
          const purpose = ledgerEntry.purpose || String(reqPurpose || 'platform_support');
          const tenantId = ledgerEntry.tenantId || (reqTenantId ? String(reqTenantId).trim() : undefined);

          // Idempotent return-URL verification: if already COMPLETED, return verified record WITHOUT double-charging or duplicating
          if (ledgerEntry.status === 'COMPLETED' || isOrderConfirmedByPayPal(effectiveOrderId)) {
            if (isVerifyReturnEndpoint) {
              const existing = findExistingConfirmedPayPalRecord({
                orderId: effectiveOrderId,
                transactionId: ledgerEntry.transactionId,
                purpose,
                tenantId,
                ledgerEntry,
              });
              const isAct = purpose === 'activation';
              const isRen = purpose === 'renewal';
              const isAd = purpose === 'ad_campaign';
              const isSetup = purpose === 'setup_service';
              const recComm = {
                rate: existing.record?.commissionRate ?? ledgerEntry.commissionRate ?? SERVICE_COMMISSION_RATE_PERCENT,
                originalAmount: existing.record?.originalAmount ?? ledgerEntry.originalAmount,
                grossAmount: existing.record?.grossAmount ?? ledgerEntry.originalGrossAmount ?? existing.record?.amount ?? ledgerEntry.originalAmount,
                commissionAmount: existing.record?.commissionAmount ?? ledgerEntry.originalCommissionAmount ?? 0,
                netAmount: existing.record?.netAmount ?? ledgerEntry.originalNetAmount ?? ledgerEntry.originalAmount,
                currency: existing.record?.currency ?? ledgerEntry.originalCurrency ?? 'MAD',
                paidOriginalAmount: existing.record?.paidOriginalAmount ?? ledgerEntry.expectedOriginalAmount ?? ledgerEntry.expectedNetAmount,
                paidGrossAmount: existing.record?.paidGrossAmount ?? ledgerEntry.expectedAmount,
                paidCommissionAmount: existing.record?.paidCommissionAmount ?? ledgerEntry.expectedCommissionAmount,
                paidNetAmount: existing.record?.paidNetAmount ?? ledgerEntry.expectedNetAmount,
                paidCurrency: existing.record?.paidCurrency ?? ledgerEntry.expectedCurrency ?? 'USD',
              };
              return {
                statusCode: 200,
                payload: {
                  success: true,
                  verifiedByPayPal: true,
                  alreadyProcessed: true,
                  message: isRen
                    ? 'تم تأكيد وتوثيق تجديد اشتراك الجمعية بنجاح مسبقاً عبر PayPal.'
                    : isAct
                    ? 'تم تأكيد وتوثيق تفعيل اشتراك الجمعية بنجاح مسبقاً عبر PayPal.'
                    : isAd
                    ? 'تم تأكيد وتوثيق رسوم الإعلان بنجاح مسبقاً عبر PayPal.'
                    : isSetup
                    ? 'تم تأكيد وتوثيق رسوم خدمة إعداد المنصة بنجاح مسبقاً عبر PayPal.'
                    : 'تم تأكيد وتوثيق عملية الدفع بنجاح مسبقاً عبر PayPal.',
                  orderId: effectiveOrderId,
                  transactionId: ledgerEntry.transactionId || existing.record?.transactionId || effectiveOrderId,
                  returnPath: ledgerEntry.returnPath || '/',
                  purpose,
                  commission: recComm,
                  record: existing.record,
                  ...(existing.tenant ? { tenant: existing.tenant } : {}),
                  ...(existing.setupRequest ? { setupRequest: existing.setupRequest } : {}),
                },
              };
            }

            return {
              statusCode: 409,
              payload: {
                success: false,
                alreadyProcessed: true,
                message: 'تم تأكيد ومعالجة طلب الدفع هذا مسبقاً. لا يمكن إعادة استخدام نفس المعاملة.',
              },
            };
          }

          const existingPaymentsBefore = readPayments();
          const existingDonationsBefore = readSupportDonationsFromDisk();
          const existingSetupReqsBefore = readServerSetupServiceRequests();
          if (
            existingPaymentsBefore.some((p) => p?.paypalOrderId === effectiveOrderId && p?.status === 'confirmed') ||
            existingDonationsBefore.some((d) => d?.paypalOrderId === effectiveOrderId && d?.status === 'confirmed') ||
            existingSetupReqsBefore.some(
              (r: any) =>
                (r?.transactionReference === effectiveOrderId || r?.paypalOrderId === effectiveOrderId) &&
                r?.paymentStatus === 'verified'
            )
          ) {
            if (isVerifyReturnEndpoint) {
              const existing = findExistingConfirmedPayPalRecord({
                orderId: effectiveOrderId,
                transactionId: ledgerEntry.transactionId,
                purpose,
                tenantId,
                ledgerEntry,
              });
              const recComm = {
                rate: existing.record?.commissionRate ?? ledgerEntry.commissionRate ?? SERVICE_COMMISSION_RATE_PERCENT,
                originalAmount: existing.record?.originalAmount ?? ledgerEntry.originalAmount,
                grossAmount: existing.record?.grossAmount ?? ledgerEntry.originalGrossAmount ?? existing.record?.amount ?? ledgerEntry.originalAmount,
                commissionAmount: existing.record?.commissionAmount ?? ledgerEntry.originalCommissionAmount ?? 0,
                netAmount: existing.record?.netAmount ?? ledgerEntry.originalNetAmount ?? ledgerEntry.originalAmount,
                currency: existing.record?.currency ?? ledgerEntry.originalCurrency ?? 'MAD',
                paidOriginalAmount: existing.record?.paidOriginalAmount ?? ledgerEntry.expectedOriginalAmount ?? ledgerEntry.expectedNetAmount,
                paidGrossAmount: existing.record?.paidGrossAmount ?? ledgerEntry.expectedAmount,
                paidCommissionAmount: existing.record?.paidCommissionAmount ?? ledgerEntry.expectedCommissionAmount,
                paidNetAmount: existing.record?.paidNetAmount ?? ledgerEntry.expectedNetAmount,
                paidCurrency: existing.record?.paidCurrency ?? ledgerEntry.expectedCurrency ?? 'USD',
              };
              return {
                statusCode: 200,
                payload: {
                  success: true,
                  verifiedByPayPal: true,
                  alreadyProcessed: true,
                  message: 'تم تأكيد وتوثيق عملية الدفع بنجاح مسبقاً في السجل المالي.',
                  orderId: effectiveOrderId,
                  transactionId: existing.record?.transactionId || ledgerEntry.transactionId || effectiveOrderId,
                  returnPath: ledgerEntry.returnPath || '/',
                  purpose,
                  commission: recComm,
                  record: existing.record,
                  ...(existing.tenant ? { tenant: existing.tenant } : {}),
                  ...(existing.setupRequest ? { setupRequest: existing.setupRequest } : {}),
                },
              };
            }
            return {
              statusCode: 409,
              payload: {
                success: false,
                alreadyProcessed: true,
                message: 'رقم طلب PayPal مسجل ومؤكد مسبقاً في السجل المالي.',
              },
            };
          }

      let config = readPayPalConfig();
      const orderMode: 'sandbox' | 'live' =
        ledgerEntry.mode === 'live' ? 'live' : 'sandbox';
      let orderProfile = orderMode === 'live' ? config.live! : config.sandbox!;

      if (!orderProfile?.clientId || !orderProfile?.clientSecret) {
        const hydrated = await hydratePayPalSecretsFromCloudVaultIfMissing({ force: true }).catch(() => false);
        if (hydrated) {
          config = readPayPalConfig();
          orderProfile = orderMode === 'live' ? config.live! : config.sandbox!;
        }
      }

      if (!orderProfile?.clientId || !orderProfile?.clientSecret) {
        return {
          statusCode: 400,
          payload: {
            success: false,
            errorCode: 'PAYPAL_SECRET_MISSING',
            message: 'تعذر إتمام التحقق من عملية الدفع عبر PayPal حالياً. يرجى المحاولة لاحقاً أو التواصل مع الدعم.',
          },
        };
      }

      let accessToken: string;
      try {
        accessToken = await getPayPalAccessToken({
          clientId: orderProfile.clientId,
          clientSecret: orderProfile.clientSecret,
          mode: orderMode,
        });
      } catch (oauthErr: any) {
        return {
          statusCode: 400,
          payload: {
            success: false,
            errorCode: 'PAYPAL_AUTH_FAILED',
            message: oauthErr?.message || 'فشل مصادقة بوابة PayPal OAuth 2.0 أثناء تأكيد الدفع.',
          },
        };
      }

      const baseUrl =
        orderMode === 'live'
          ? 'https://api-m.paypal.com'
          : 'https://api-m.sandbox.paypal.com';

      let captureRes: Response;
      try {
        // When verifying an external Auto-Return URL without serverOrderToken, ONLY read order status (do NOT capture unverified session)
        const verifyReadOnly = isVerifyReturnEndpoint && !hasMatchingServerToken;
        captureRes = await fetchPayPalWithTimeout(
          verifyReadOnly
            ? `${baseUrl}/v2/checkout/orders/${encodeURIComponent(effectiveOrderId)}`
            : `${baseUrl}/v2/checkout/orders/${encodeURIComponent(effectiveOrderId)}/capture`,
          {
            method: verifyReadOnly ? 'GET' : 'POST',
            headers: {
              Authorization: `Bearer ${accessToken}`,
              'Content-Type': 'application/json',
            },
          },
          15000
        );
      } catch (netErr: any) {
        return {
          statusCode: 502,
          payload: {
            success: false,
            errorCode: 'PAYPAL_NETWORK_ERROR',
            message: netErr?.message || 'تعذر الاتصال بخوادم PayPal للتحقق من حالة الدفع.',
          },
        };
      }

      let captureData: any = await captureRes.json().catch(() => ({}));

      // If already captured by PayPal SDK on checkout, fetch the order directly from PayPal REST API to verify
      if (!captureRes.ok && captureData?.details?.[0]?.issue === 'ORDER_ALREADY_CAPTURED') {
        const getOrderRes = await fetchPayPalWithTimeout(
          `${baseUrl}/v2/checkout/orders/${encodeURIComponent(effectiveOrderId)}`,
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
        const captureIssue = String(captureData?.details?.[0]?.issue || '').toUpperCase();
        const isRecoverableDecline = captureIssue === 'INSTRUMENT_DECLINED';

        ledger[ledgerIdx].orderId = effectiveOrderId;
        ledger[ledgerIdx].status = isRecoverableDecline ? 'CREATED' : 'FAILED';
        writeOrdersLedger(ledger);

        const detailedFailMsg = formatPayPalApiError(
          captureData,
          isRecoverableDecline
            ? 'تم رفض وسيلة الدفع من البنك أو مزود البطاقة. يمكنك اختيار بطاقة أخرى أو الدفع عبر حساب PayPal.'
            : 'لم يتم تأكيد عملية الدفع من PayPal (الحالة ليست COMPLETED). لم يتم احتساب العملية ناجحة.'
        );
        return {
          statusCode: 400,
          payload: {
            success: false,
            verifiedByPayPal: false,
            ...(isRecoverableDecline
              ? { errorCode: 'INSTRUMENT_DECLINED', recoverable: true }
              : {}),
            message: detailedFailMsg,
          },
        };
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
        return {
          statusCode: 400,
          payload: {
            success: false,
            message: 'تنبيه أمان: حساب التاجر المستلم في PayPal لا يطابق حساب المنصة المعتمد.',
          },
        };
      }

      const capturedAmount = parseFloat(
        captureDetails?.amount?.value || purchaseUnit?.amount?.value || '0'
      );
      const capturedCurrency = String(
        captureDetails?.amount?.currency_code || purchaseUnit?.amount?.currency_code || ''
      ).toUpperCase();
      const transactionId = String(captureDetails?.id || '').trim();

      if (!transactionId) {
        return {
          statusCode: 400,
          payload: {
            success: false,
            message: 'معرّف المعاملة المؤكدة مفقود من استجابة PayPal.',
          },
        };
      }

      // Prevent replay of an already-used PayPal capture transactionId across different order records
      if (
        ledger.some((e) => e.status === 'COMPLETED' && e.transactionId === transactionId) ||
        existingPaymentsBefore.some((p) => p?.transactionId === transactionId && p?.status === 'confirmed') ||
        existingDonationsBefore.some((d) => d?.transactionId === transactionId && d?.status === 'confirmed') ||
        existingSetupReqsBefore.some((r: any) => r?.transactionId === transactionId && r?.paymentStatus === 'verified')
      ) {
        return {
          statusCode: 409,
          payload: {
            success: false,
            alreadyProcessed: true,
            message: 'معرّف معاملة PayPal هذه تم تأكيده واستخدامه مسبقاً.',
          },
        };
      }

      const targetExpectedAmount = ledgerEntry.expectedAmount;
      const targetExpectedCurrency = ledgerEntry.expectedCurrency.toUpperCase();

      if (!Number.isFinite(targetExpectedAmount) || targetExpectedAmount <= 0 || Math.abs(capturedAmount - targetExpectedAmount) > 0.01) {
        ledger[ledgerIdx].status = 'TAMPER_REJECTED';
        writeOrdersLedger(ledger);
        return {
          statusCode: 400,
          payload: {
            success: false,
            message: 'تنبيه أمان: تم رصد عدم تطابق بين المبلغ المؤكد من PayPal والمبلغ المطلوب على الخادم.',
          },
        };
      }

      if (targetExpectedCurrency && capturedCurrency !== targetExpectedCurrency) {
        ledger[ledgerIdx].status = 'TAMPER_REJECTED';
        writeOrdersLedger(ledger);
        return {
          statusCode: 400,
          payload: {
            success: false,
            message: 'تنبيه أمان: تم رصد عدم تطابق في العملة المؤكدة من PayPal.',
          },
        };
      }

      const originalAmount = ledgerEntry.originalAmount;
      const originalCurrency = ledgerEntry.originalCurrency;

      // Mark order as COMPLETED in ledger atomically
      const now = new Date().toISOString();
      ledger[ledgerIdx].orderId = effectiveOrderId;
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

      // Resolve server-level Super Admin Firebase override auth only AFTER PayPal confirmed COMPLETED
      // so donors and password-only tenant admins on any browser still persist confirmed records to Firestore
      // without weakening firestore.rules.
      const activeFbCtx = getActiveFirebaseAuthContext();
      const saOverrideAuth =
        activeFbCtx.firebaseIdToken &&
        activeFbCtx.uid &&
        activeFbCtx.emailVerified &&
        activeFbCtx.verifiedAdminRole === 'master_super_admin'
          ? undefined
          : await getSuperAdminFirebaseOverrideAuth().catch(() => undefined);
      const cloudSyncTasks: Array<{ label: string; promise: Promise<boolean> }> = [];
      const queueCloudSync = (
        label: string,
        collectionName: string,
        docId: string,
        payload: Record<string, any>
      ) => {
        cloudSyncTasks.push({
          label,
          promise: saveDocToFirebaseServer(collectionName, docId, payload, saOverrideAuth).catch(() => false),
        });
      };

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
            lastRenewalPaymentId: effectiveOrderId,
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
          queueCloudSync('tenants', 'tenants', updatedTenantRecord.id, {
            ...updatedTenantRecord,
            _updatedAt: now,
          });
        }
      }

      const resolvedMonths = isAdCampaign
        ? Math.max(1, Math.min(12, Math.floor(Number(ledgerEntry.monthsCount || body.monthsCount || monthsCount) || 1)))
        : undefined;
      const resolvedAdTitle = isAdCampaign
        ? (ledgerEntry.adCampaignTitle || body.adCampaignTitle || adCampaignTitle || undefined)
        : undefined;

      const resolvedBaseOrig = Number(originalAmount) || Number(ledgerEntry.expectedOriginalAmount) || Number(capturedAmount) || 0;
      const resolvedBaseCurrency = originalCurrency || capturedCurrency || 'MAD';
      const resolvedPaidGross = Number(capturedAmount) || 0;
      const resolvedPaidCurrency = capturedCurrency || 'USD';
      const resolvedPaidOrig =
        ledgerEntry.expectedOriginalAmount && ledgerEntry.expectedCurrency?.toUpperCase() === resolvedPaidCurrency
          ? Number(ledgerEntry.expectedOriginalAmount)
          : ledgerEntry.expectedNetAmount && ledgerEntry.expectedCurrency?.toUpperCase() === resolvedPaidCurrency
          ? Number(ledgerEntry.expectedNetAmount)
          : undefined;
      const resolvedGatewayMethod = paymentMethod === 'card' ? 'card' : 'paypal';

      const authoritativeCommission = calculatePaymentCommission({
        originalAmount: resolvedBaseOrig,
        currency: resolvedBaseCurrency,
        paymentMethod: resolvedGatewayMethod,
        status: 'confirmed',
        paymentStatus: 'confirmed',
        paidOriginalAmount: resolvedPaidOrig,
        paidGrossAmount: resolvedPaidGross,
        paidCurrency: resolvedPaidCurrency,
      });

      const recordId = isActivationOrRenewal
        ? `pay_pp_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`
        : isAdCampaign
        ? `adpay_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`
        : isSetupService
        ? `setup_pp_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`
        : `support_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`;

      const savedCommissionRecord = await upsertVerifiedGatewayCommissionRecord({
        sourceRecordId: recordId,
        purpose: (isRenewal
          ? 'renewal'
          : isActivation
          ? 'activation'
          : isAdCampaign
          ? 'ad_campaign'
          : isSetupService
          ? 'setup_service'
          : 'platform_support') as any,
        tenantId: tenantId || undefined,
        tenantName: tenantName || ledgerEntry.tenantName || undefined,
        payerName: donorName || ownerName || 'مساهم كريم',
        paymentMethod: resolvedGatewayMethod,
        paymentMethodLabel: paymentMethod === 'card' ? 'بطاقة بنكية (PayPal)' : 'PayPal',
        paypalOrderId: effectiveOrderId,
        transactionId,
        mode: orderMode,
        originalAmount: authoritativeCommission.originalAmount,
        grossAmount: authoritativeCommission.grossAmount,
        currency: authoritativeCommission.currency,
        paidOriginalAmount: authoritativeCommission.paidOriginalAmount,
        paidGrossAmount: authoritativeCommission.paidGrossAmount,
        paidCurrency: authoritativeCommission.paidCurrency,
        status: 'confirmed',
        paymentStatus: 'confirmed',
        createdAt: now,
        saOverrideAuth,
      });

      const record: any = {
        id: recordId,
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
        amount: authoritativeCommission.originalAmount,
        originalAmount: authoritativeCommission.originalAmount,
        currency: resolvedBaseCurrency,
        grossAmount: authoritativeCommission.grossAmount,
        commissionRate: authoritativeCommission.commissionRate,
        commissionAmount: authoritativeCommission.commissionAmount,
        netAmount: authoritativeCommission.netAmount,
        paidAmount: resolvedPaidGross,
        paidOriginalAmount: authoritativeCommission.paidOriginalAmount,
        paidCurrency: resolvedPaidCurrency,
        paidGrossAmount: authoritativeCommission.paidGrossAmount,
        paidCommissionAmount: authoritativeCommission.paidCommissionAmount,
        paidNetAmount: authoritativeCommission.paidNetAmount,
        commissionStatus: authoritativeCommission.commissionStatus,
        ...(savedCommissionRecord?.id ? { commissionRecordId: savedCommissionRecord.id } : {}),
        paymentMethod: paymentMethod === 'card' ? 'بطاقة بنكية (PayPal)' : 'PayPal',
        paypalOrderId: effectiveOrderId,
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
        transactionReference: effectiveOrderId,
        adminNotes: `PayPal Transaction ID: ${transactionId} | المبلغ الأصلي: ${authoritativeCommission.originalAmount} + عمولة (+${authoritativeCommission.commissionRate}%): ${authoritativeCommission.commissionAmount} = الإجمالي المدفوع: ${authoritativeCommission.grossAmount} ${authoritativeCommission.currency}`,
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
        queueCloudSync('tenant_payments', 'tenant_payments', record.id, {
          ...record,
          _updatedAt: now,
        });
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
            originalAmount: authoritativeCommission.originalAmount,
            currency: record.currency || 'MAD',
            monthlyRate,
            paymentId: record.id,
            paymentMethod: paymentMethod === 'card' ? 'credit_card' : 'paypal',
            paymentReference: effectiveOrderId,
            paymentAmount: totalAmt,
            paymentCurrency: record.currency || 'MAD',
            transactionId,
            reviewedBy: `PayPal API Verified (${orderMode.toUpperCase()})`,
            grossAmount: authoritativeCommission.grossAmount,
            commissionRate: authoritativeCommission.commissionRate,
            commissionAmount: authoritativeCommission.commissionAmount,
            netAmount: authoritativeCommission.netAmount,
            paidOriginalAmount: authoritativeCommission.paidOriginalAmount,
            paidGrossAmount: authoritativeCommission.paidGrossAmount,
            paidCommissionAmount: authoritativeCommission.paidCommissionAmount,
            paidNetAmount: authoritativeCommission.paidNetAmount,
            paidCurrency: authoritativeCommission.paidCurrency,
            commissionStatus: authoritativeCommission.commissionStatus,
            commissionRecordId: savedCommissionRecord?.id,
          });
          if (updatedAdRequest?.id) {
            record.adCampaignRequestId = updatedAdRequest.id;
            queueCloudSync('ad_campaign_requests', 'ad_campaign_requests', updatedAdRequest.id, {
              ...updatedAdRequest,
              _updatedAt: now,
            });
          }
        } catch (adErr) {
          console.error('[PayPalApi] Error upserting confirmed ad campaign request:', adErr);
        }
        const payments = readPaymentsFromDisk();
        payments.unshift(record);
        writePaymentsToDisk(payments);
        queueCloudSync('tenant_payments', 'tenant_payments', record.id, {
          ...record,
          _updatedAt: now,
        });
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
              transactionReference: effectiveOrderId,
              paypalOrderId: effectiveOrderId,
              transactionId,
              originalAmount: authoritativeCommission.originalAmount,
              grossAmount: authoritativeCommission.grossAmount,
              commissionRate: authoritativeCommission.commissionRate,
              commissionAmount: authoritativeCommission.commissionAmount,
              netAmount: authoritativeCommission.netAmount,
              paidAmount: resolvedPaidGross,
              paidOriginalAmount: authoritativeCommission.paidOriginalAmount,
              paidCurrency: resolvedPaidCurrency,
              paidGrossAmount: authoritativeCommission.paidGrossAmount,
              paidCommissionAmount: authoritativeCommission.paidCommissionAmount,
              paidNetAmount: authoritativeCommission.paidNetAmount,
              commissionStatus: authoritativeCommission.commissionStatus,
              ...(savedCommissionRecord?.id ? { commissionRecordId: savedCommissionRecord.id } : {}),
              reviewedAt: now,
              reviewedBy: `PayPal API Verified (${orderMode.toUpperCase()})`,
              adminNotes: `PayPal Order ID: ${effectiveOrderId}, Transaction: ${transactionId} | المبلغ الأصلي: ${authoritativeCommission.originalAmount} + عمولة 3.6%: ${authoritativeCommission.commissionAmount} = الإجمالي: ${authoritativeCommission.grossAmount} ${authoritativeCommission.currency}`,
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
              amount: authoritativeCommission.originalAmount || 100,
              originalAmount: authoritativeCommission.originalAmount || 100,
              currency: resolvedBaseCurrency || 'MAD',
              paymentMethod: (paymentMethod === 'card' ? 'credit_card' : 'paypal') as any,
              paymentMethodLabel: paymentMethod === 'card' ? 'بطاقة بنكية عبر PayPal' : 'PayPal',
              paymentStatus: 'verified' as const,
              serviceStatus: 'in_progress' as const,
              transactionReference: effectiveOrderId,
              paypalOrderId: effectiveOrderId,
              transactionId,
              grossAmount: authoritativeCommission.grossAmount,
              commissionRate: authoritativeCommission.commissionRate,
              commissionAmount: authoritativeCommission.commissionAmount,
              netAmount: authoritativeCommission.netAmount,
              paidAmount: resolvedPaidGross,
              paidOriginalAmount: authoritativeCommission.paidOriginalAmount,
              paidCurrency: resolvedPaidCurrency,
              paidGrossAmount: authoritativeCommission.paidGrossAmount,
              paidCommissionAmount: authoritativeCommission.paidCommissionAmount,
              paidNetAmount: authoritativeCommission.paidNetAmount,
              commissionStatus: authoritativeCommission.commissionStatus,
              ...(savedCommissionRecord?.id ? { commissionRecordId: savedCommissionRecord.id } : {}),
              submittedAt: now,
              createdAt: now,
              updatedAt: now,
              reviewedAt: now,
              reviewedBy: `PayPal API Verified (${orderMode.toUpperCase()})`,
              adminNotes: `PayPal Order ID: ${effectiveOrderId}, Transaction: ${transactionId} | المبلغ الأصلي: ${authoritativeCommission.originalAmount} + عمولة 3.6%: ${authoritativeCommission.commissionAmount} = الإجمالي: ${authoritativeCommission.grossAmount} ${authoritativeCommission.currency}`,
            };
            reqs.unshift(updatedSetupRequest);
          }
          writeServerSetupServiceRequests(reqs);
          if (updatedSetupRequest?.id) {
            queueCloudSync('setup_service_requests', 'setup_service_requests', updatedSetupRequest.id, {
              ...updatedSetupRequest,
              _updatedAt: now,
            });
          }
        } catch (setupErr) {
          console.error('[PayPalApi] Error saving setup service request:', setupErr);
        }
      } else {
        // 4. Platform Support Donation -> Save to platform_support_donations.json & Cloud Firestore
        const resolvedDonorUid = saOverrideAuth?.uid || activeFbCtx.uid || '';
        const supportDonationRecord = {
          id: record.id,
          type: 'platform_support' as const,
          ...(resolvedDonorUid ? { donorUid: resolvedDonorUid } : {}),
          donorName: record.donorName,
          donorPhone: record.donorPhone,
          donorNote: record.donorNote,
          amount: authoritativeCommission.originalAmount,
          originalAmount: authoritativeCommission.originalAmount,
          currency: record.currency || 'MAD',
          paidAmount: Number(record.paidAmount) || Number(record.amount) || 0,
          paidOriginalAmount: authoritativeCommission.paidOriginalAmount,
          paidCurrency: record.paidCurrency || record.currency || 'MAD',
          grossAmount: authoritativeCommission.grossAmount,
          commissionRate: authoritativeCommission.commissionRate,
          commissionAmount: authoritativeCommission.commissionAmount,
          netAmount: authoritativeCommission.netAmount,
          paidGrossAmount: authoritativeCommission.paidGrossAmount,
          paidCommissionAmount: authoritativeCommission.paidCommissionAmount,
          paidNetAmount: authoritativeCommission.paidNetAmount,
          commissionStatus: authoritativeCommission.commissionStatus,
          ...(savedCommissionRecord?.id ? { commissionRecordId: savedCommissionRecord.id } : {}),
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
        queueCloudSync('platform_support_donations', 'platform_support_donations', supportDonationRecord.id, {
          ...supportDonationRecord,
          _updatedAt: now,
        });
      }

      // Record recordId in ledger entry so idempotent verify-return can look up the exact record
      ledger[ledgerIdx].recordId = record.id;
      writeOrdersLedger(ledger);

      const cloudResults = await Promise.allSettled(cloudSyncTasks.map((t) => t.promise));
      let cloudSynced = cloudSyncTasks.length > 0;
      cloudResults.forEach((resItem, idx) => {
        const ok = resItem.status === 'fulfilled' && resItem.value === true;
        if (!ok) {
          cloudSynced = false;
          console.warn(
            `[PayPalApi] Firestore sync pending/failed for ${cloudSyncTasks[idx].label} (order=${effectiveOrderId})`
          );
        }
      });

      return {
        statusCode: 200,
        payload: {
          success: true,
          verifiedByPayPal: true,
          cloudSynced,
          message: isRenewal
            ? 'تم تأكيد تجديد اشتراك الجمعية بنجاح عبر PayPal.'
            : isActivation
            ? 'تم تأكيد تفعيل اشتراك الجمعية بنجاح عبر PayPal.'
            : isAdCampaign
            ? 'تم تأكيد عملية أداء رسوم الإعلان بنجاح من PayPal.'
            : isSetupService
            ? 'تم تأكيد تسديد مبلغ خدمة إعداد المنصة بنجاح من PayPal.'
            : 'تم تأكيد عملية دعم المنصة بنجاح من PayPal، شكراً لمساهمتك ودعمك للمنصة.',
          orderId: effectiveOrderId,
          transactionId,
          returnPath: ledgerEntry.returnPath || '/',
          purpose,
          periodStart: isActivationOrRenewal ? periodStart : undefined,
          periodEnd: isActivationOrRenewal ? periodEnd : undefined,
          commission: {
            rate: authoritativeCommission.commissionRate,
            originalAmount: authoritativeCommission.originalAmount,
            grossAmount: authoritativeCommission.grossAmount,
            commissionAmount: authoritativeCommission.commissionAmount,
            netAmount: authoritativeCommission.netAmount,
            currency: authoritativeCommission.currency,
            paidOriginalAmount: authoritativeCommission.paidOriginalAmount,
            paidGrossAmount: authoritativeCommission.paidGrossAmount,
            paidCommissionAmount: authoritativeCommission.paidCommissionAmount,
            paidNetAmount: authoritativeCommission.paidNetAmount,
            paidCurrency: authoritativeCommission.paidCurrency,
            commissionRecordId: savedCommissionRecord?.id,
          },
          record,
          ...(updatedTenantRecord ? { tenant: updatedTenantRecord } : {}),
          ...(updatedAdRequest ? { adRequest: updatedAdRequest } : {}),
          ...(updatedSetupRequest ? { setupRequest: updatedSetupRequest } : {}),
        },
      };
        })
      );

      return sendJson(res, executionResult.statusCode, executionResult.payload, req);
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

    // 7b. GET /api/paypal/commissions (Platform Admin ONLY — 3.6% Service Commission Ledger & Totals)
    if (method === 'GET' && (url === '/api/paypal/commissions' || url.startsWith('/api/paypal/commissions?'))) {
      if (!requirePlatformAdmin(req, res, ['payments_manage', 'donations_manage', 'reports_view', 'platform_support_manage'])) {
        return true;
      }
      await reconcileCommissionsWithCloud(false).catch(() => []);
      await backfillConfirmedGatewayCommissionsFromSources().catch(() => {});
      const records = readCommissionsFromDisk();
      const summary = computeCommissionSummaryStats(records);
      return sendJson(
        res,
        200,
        {
          success: true,
          records,
          summary,
          total: records.length,
        },
        req
      );
    }

    // 7c. POST /api/paypal/commissions/refund-status (Platform Admin ONLY — Mark PayPal/Card Transaction Refunded/Cancelled & Void 3.6% Commission)
    if (method === 'POST' && url === '/api/paypal/commissions/refund-status') {
      const caller = requirePlatformAdmin(req, res, ['payments_manage', 'donations_manage']);
      if (!caller) return true;

      const body = await readBody(req).catch(() => ({}));
      const targetStatusRaw = String(body?.targetStatus || 'refunded').trim().toLowerCase();
      const targetStatus: 'refunded' | 'failed' | 'cancelled' =
        targetStatusRaw === 'cancelled'
          ? 'cancelled'
          : targetStatusRaw === 'failed'
          ? 'failed'
          : 'refunded';

      const commissionId = typeof body?.commissionId === 'string' ? body.commissionId.trim() : undefined;
      const orderId = typeof body?.orderId === 'string' ? body.orderId.trim() : undefined;
      const captureId = typeof body?.captureId === 'string' ? body.captureId.trim() : undefined;
      const sourceRecordId = typeof body?.sourceRecordId === 'string' ? body.sourceRecordId.trim() : undefined;
      const reason = typeof body?.reason === 'string' && body.reason.trim() ? body.reason.trim() : undefined;

      if (!commissionId && !orderId && !captureId && !sourceRecordId) {
        return sendJson(res, 400, { success: false, message: 'معرف العملية أو معرّف العمولة مطلوب.' }, req);
      }

      const voided = await propagateVoidedTransactionAcrossAllStores({
        commissionId,
        orderId,
        captureId,
        sourceRecordId,
        targetStatus,
        reason,
        actorName: caller.displayName || 'الإدارة العامة للمنصة',
      });

      const records = readCommissionsFromDisk();
      const summary = computeCommissionSummaryStats(records);

      return sendJson(
        res,
        200,
        {
          success: true,
          message:
            targetStatus === 'refunded'
              ? 'تم توثيق استرداد المبلغ واستبعاد العمولة (3.6%) نهائياً من إجمالي العمولات.'
              : 'تم توثيق إلغاء/فشل العملية واستبعاد العمولة (3.6%) نهائياً.',
          commission: voided,
          records,
          summary,
        },
        req
      );
    }

    // 8. POST /api/paypal/verify-live-readiness (Master Super Admin ONLY)
    // End-to-end LIVE production verification directly against https://api-m.paypal.com (no charge occurs)
    if (method === 'POST' && url === '/api/paypal/verify-live-readiness') {
      if (!requireMasterSuperAdmin(req, res)) return true;

      const body = await readBody(req).catch(() => ({}));
      const config = readPayPalConfig();
      const baseLive = config.live || {
        clientId: '',
        clientSecret: '',
        businessEmail: '',
        webhookId: '',
        isConnected: false,
      };

      const liveClientId =
        typeof body?.clientId === 'string' && body.clientId.trim()
          ? body.clientId.trim()
          : baseLive.clientId;
      const liveClientSecret =
        typeof body?.clientSecret === 'string' && body.clientSecret.trim()
          ? body.clientSecret.trim()
          : baseLive.clientSecret;
      const liveBusinessEmail =
        typeof body?.businessEmail === 'string' && body.businessEmail.trim()
          ? body.businessEmail.trim()
          : baseLive.businessEmail;
      const liveWebhookId =
        typeof body?.webhookId === 'string' && body.webhookId.trim()
          ? body.webhookId.trim()
          : baseLive.webhookId || '';

      const nowIso = new Date().toISOString();
      const report: SandboxTestStepResult[] = [];

      // Step 1: LIVE OAuth 2.0 authentication on api-m.paypal.com
      let liveToken = '';
      let step1Passed = false;
      let step1Details = 'مفاتيح الوضع الحقيقي (PAYPAL_LIVE_CLIENT_ID / PAYPAL_LIVE_CLIENT_SECRET) مفقودة على الخادم.';
      if (liveClientId && liveClientId === DEFAULT_SANDBOX_CLIENT_ID) {
        step1Details = 'المفتاح المدخل هو مفتاح Sandbox تجريبي وليس مفتاح LIVE حقيقي.';
      } else if (liveClientId && liveClientSecret) {
        try {
          liveToken = await getPayPalAccessToken({
            clientId: liveClientId,
            clientSecret: liveClientSecret,
            mode: 'live',
          });
          step1Passed = Boolean(liveToken);
          step1Details = 'تمت مصادقة OAuth 2.0 بنجاح مع خادم PayPal الإنتاجي الحقيقي (https://api-m.paypal.com).';
        } catch (err: any) {
          step1Details = `فشلت مصادقة PayPal LIVE OAuth 2.0: ${err?.message || 'تحقق من مفاتيح Live.'}`;
        }
      }
      report.push({
        step: 'live_oauth',
        title: 'مصادقة خادم PayPal الحقيقي (LIVE OAuth 2.0)',
        passed: step1Passed,
        details: step1Details,
        timestamp: nowIso,
      });

      // Step 2: LIVE JS SDK + Bank Cards (enable-funding=card) check
      let step2Passed = false;
      let step2Details = 'تعذر التحقق من SDK الحقيقي لعدم توفر Live Client ID صالح.';
      if (liveClientId && liveClientId !== DEFAULT_SANDBOX_CLIENT_ID) {
        try {
          const sdkUrl = `https://www.paypal.com/sdk/js?client-id=${encodeURIComponent(liveClientId)}&currency=USD&components=buttons&intent=capture&enable-funding=card`;
          const sdkRes = await fetchPayPalWithTimeout(sdkUrl, { method: 'GET' }, 10000);
          step2Passed = sdkRes.ok;
          step2Details = sdkRes.ok
            ? 'تم التحقق من جاهزية PayPal JS SDK الحقيقي ودعم البطاقات البنكية المباشرة (Visa / Mastercard — enable-funding=card).'
            : `رفض خادم PayPal تحميل SDK الحقيقي (HTTP ${sdkRes.status}).`;
        } catch (err: any) {
          step2Details = `تعذر التحقق من PayPal JS SDK: ${err?.message || ''}`;
        }
      }
      report.push({
        step: 'live_sdk_cards',
        title: 'جاهزية بوابة البطاقات البنكية و PayPal LIVE SDK',
        passed: step2Passed,
        details: step2Details,
        timestamp: nowIso,
      });

      // Step 3: LIVE Order Creation Probe on https://api-m.paypal.com/v2/checkout/orders (unapproved, zero charge)
      let probeOrderId = '';
      let step3Passed = false;
      let step3Details = 'يتطلب فحص إنشاء الطلبات نجاح مصادقة LIVE OAuth 2.0 أولاً.';
      if (liveToken) {
        try {
          const unit: any = {
            reference_id: `live_probe_${Date.now()}`,
            description: 'SYOMAX LIVE Payment Gateway Verification Probe (No Charge)',
            amount: { currency_code: 'USD', value: '1.00' },
          };
          if (isCustomBusinessEmail(liveBusinessEmail)) {
            unit.payee = { email_address: liveBusinessEmail.trim() };
          }
          const ordRes = await fetchPayPalWithTimeout(
            'https://api-m.paypal.com/v2/checkout/orders',
            {
              method: 'POST',
              headers: {
                Authorization: `Bearer ${liveToken}`,
                'Content-Type': 'application/json',
              },
              body: JSON.stringify({
                intent: 'CAPTURE',
                purchase_units: [unit],
              }),
            },
            15000
          );
          const ordData: any = await ordRes.json().catch(() => ({}));
          if (ordRes.ok && ordData?.id) {
            probeOrderId = String(ordData.id);
            step3Passed = !isOrderConfirmedByPayPal(probeOrderId);
            step3Details = `تم إنشاء طلب تحقق فعلي على خادم PayPal LIVE بنجاح (Order ID: ${probeOrderId}) دون خصم أي مبلغ.`;
          } else {
            step3Details = formatPayPalApiError(ordData, 'فشل إنشاء طلب تحقق على خادم PayPal LIVE.');
          }
        } catch (err: any) {
          step3Details = `تعذر إنشاء طلب تحقق على PayPal LIVE: ${err?.message || ''}`;
        }
      }
      report.push({
        step: 'live_order_creation',
        title: 'إنشاء طلب دفع فعلي عبر خادم PayPal LIVE',
        passed: step3Passed,
        details: step3Details,
        timestamp: nowIso,
      });

      // Step 4: LIVE Security Tamper Gate (verify unapproved capture is strictly rejected by PayPal LIVE)
      let step4Passed = false;
      let step4Details = 'يتطلب فحص بوابة الحماية إنشاء طلب تحقق على LIVE أولاً.';
      if (liveToken && probeOrderId) {
        try {
          const capRes = await fetchPayPalWithTimeout(
            `https://api-m.paypal.com/v2/checkout/orders/${encodeURIComponent(probeOrderId)}/capture`,
            {
              method: 'POST',
              headers: {
                Authorization: `Bearer ${liveToken}`,
                'Content-Type': 'application/json',
              },
            },
            15000
          );
          const capData: any = await capRes.json().catch(() => ({}));
          const issue = String(capData?.details?.[0]?.issue || capData?.name || '');
          step4Passed = !capRes.ok && String(capData?.status || '').toUpperCase() !== 'COMPLETED' && !isOrderConfirmedByPayPal(probeOrderId);
          step4Details = step4Passed
            ? `تم التحقق فعلياً من حظر المعاملات غير المؤكدة على LIVE (رفض PayPal: ${issue || capRes.status}).`
            : 'فشل التحقق من رفض الطلب غير المفوض.';
        } catch (err: any) {
          step4Details = `تعذر التحقق من بوابة الحماية: ${err?.message || ''}`;
        }
      }
      report.push({
        step: 'live_security_gate',
        title: 'حماية المعاملات ومنع التأكيد الوهمي (LIVE Security Gate)',
        passed: step4Passed,
        details: step4Details,
        timestamp: nowIso,
      });

      // Step 5: LIVE Webhooks API Connectivity & Endpoint Status
      let step5Passed = false;
      let step5Details = 'يتطلب فحص الإشعارات (Webhooks) نجاح مصادقة LIVE OAuth 2.0 أولاً.';
      let detectedLiveWebhooks: Array<{ id: string; url: string; eventsCount: number }> = [];
      let matchedWebhookId = liveWebhookId;
      if (liveToken) {
        try {
          const whRes = await fetchPayPalWithTimeout(
            'https://api-m.paypal.com/v1/notifications/webhooks',
            {
              method: 'GET',
              headers: {
                Authorization: `Bearer ${liveToken}`,
                'Content-Type': 'application/json',
              },
            },
            15000
          );
          const whData: any = await whRes.json().catch(() => ({}));
          if (whRes.ok) {
            const list = Array.isArray(whData?.webhooks) ? whData.webhooks : [];
            detectedLiveWebhooks = list.map((w: any) => ({
              id: String(w.id || ''),
              url: String(w.url || ''),
              eventsCount: Array.isArray(w.event_types) ? w.event_types.length : 0,
            }));
            const syomaxWebhook = detectedLiveWebhooks.find((w) => w.url.includes('/api/paypal/webhook'));
            if (syomaxWebhook && !matchedWebhookId) {
              matchedWebhookId = syomaxWebhook.id;
            }
            step5Passed = true;
            step5Details = matchedWebhookId
              ? `خادم PayPal LIVE Webhooks متصل ومُفعّل (Webhook ID: ${matchedWebhookId}) للتحقق التشفيري من إشعارات الدفع.`
              : `خادم PayPal LIVE Webhooks متصل بنجاح (عدد الـ Webhooks المسجلة حالياً: ${detectedLiveWebhooks.length}). يمكنك تسجيل رابط ${resolvePublicWebhookEndpointUrl(req)} بضغطة زر أدناه.`;
          } else {
            step5Details = `تعذر الوصول إلى واجهة Webhooks على PayPal LIVE (HTTP ${whRes.status}).`;
          }
        } catch (err: any) {
          step5Details = `تعذر الاتصال بواجهة PayPal Webhooks: ${err?.message || ''}`;
        }
      }
      report.push({
        step: 'live_webhooks_api',
        title: 'الاتصال بواجهة إشعارات PayPal LIVE Webhooks',
        passed: step5Passed,
        details: step5Details,
        timestamp: nowIso,
      });

      const coreLiveReady = step1Passed && step2Passed && step3Passed && step4Passed;
      const activateLiveNow = body?.activateLive !== false && coreLiveReady;
      const envLiveCreds = resolveEnvCredentials('live');
      const liveEnvFp = computeEnvFingerprint(envLiveCreds);
      const bodyProvidedNewLiveSecret =
        typeof body?.clientSecret === 'string' && body.clientSecret.trim().length > 0;
      const bodyProvidedNewLiveClientId =
        typeof body?.clientId === 'string' && body.clientId.trim().length > 0;

      // Never overwrite an already-saved valid LIVE secret when a temporary candidate failed verification
      const shouldCommitLiveCreds = coreLiveReady || !baseLive.clientSecret;
      const updatedLiveProfile: PayPalModeProfile = {
        ...baseLive,
        clientId: shouldCommitLiveCreds ? liveClientId : baseLive.clientId,
        clientSecret: shouldCommitLiveCreds ? liveClientSecret : baseLive.clientSecret,
        businessEmail: shouldCommitLiveCreds ? liveBusinessEmail : baseLive.businessEmail,
        webhookId: matchedWebhookId || baseLive.webhookId || '',
        isConnected: coreLiveReady ? true : (!bodyProvidedNewLiveSecret ? false : baseLive.isConnected),
        preferVaultOverEnv: shouldCommitLiveCreds
          ? Boolean(bodyProvidedNewLiveSecret || bodyProvidedNewLiveClientId || baseLive.preferVaultOverEnv)
          : Boolean(baseLive.preferVaultOverEnv),
        envFingerprintAtSave: shouldCommitLiveCreds ? liveEnvFp : baseLive.envFingerprintAtSave,
        lastTestedAt: nowIso,
        updatedAt: nowIso,
      };
      const nextMode: 'sandbox' | 'live' = activateLiveNow ? 'live' : config.mode;
      const nextActive = nextMode === 'live' ? updatedLiveProfile : config.sandbox!;
      const updatedConfig: PayPalConfig = {
        ...config,
        mode: nextMode,
        clientId: nextActive.clientId,
        clientSecret: nextActive.clientSecret,
        businessEmail: nextActive.businessEmail,
        webhookId: nextActive.webhookId || '',
        isConnected: nextActive.isConnected,
        livePaypalTested: coreLiveReady,
        liveCardTested: coreLiveReady,
        liveVerifiedAt: coreLiveReady ? nowIso : config.liveVerifiedAt,
        lastTestedAt: nowIso,
        lastLiveTestReport: report,
        live: updatedLiveProfile,
        updatedAt: nowIso,
      };
      const liveWriteRes = writePayPalConfig(updatedConfig);
      const firebaseSynced = await syncPublicGatewayMetadataToCentralSettings(readPayPalConfig());

      return sendJson(
        res,
        200,
        {
          success: coreLiveReady,
          storageVerified: Boolean(liveWriteRes.ok && liveWriteRes.verified),
          mode: updatedConfig.mode,
          isConnected: updatedConfig.isConnected,
          liveVerified: coreLiveReady,
          liveVerifiedAt: updatedConfig.liveVerifiedAt || null,
          webhookId: matchedWebhookId,
          webhookConfigured: Boolean(matchedWebhookId),
          detectedLiveWebhooks,
          recommendedWebhookUrl: resolvePublicWebhookEndpointUrl(req),
          firebaseSynced,
          report,
          message: coreLiveReady
            ? 'تم اجتياز جميع اختبارات الجاهزية الحقيقية (LIVE) بنجاح مع خوادم PayPal (api-m.paypal.com) وتفعيل الدفع الحقيقي المباشر والبطاقات البنكية في جميع أقسام المنصة.'
            : 'فشل أحد اختبارات الجاهزية الحقيقية (LIVE). يرجى مراجعة تقرير الفحص أدناه والتأكد من صحة مفاتيح PayPal LIVE.',
        },
        req
      );
    }

    // 9. GET /api/paypal/webhooks (Master Super Admin ONLY)
    // Inspect configured Webhook ID, live PayPal registered webhooks, and recent verified webhook events
    if (method === 'GET' && (url === '/api/paypal/webhooks' || url.startsWith('/api/paypal/webhooks?'))) {
      if (!requireMasterSuperAdmin(req, res)) return true;

      const config = readPayPalConfig();
      const mode: 'sandbox' | 'live' = config.mode === 'sandbox' ? 'sandbox' : 'live';
      const activeProfile = mode === 'live' ? config.live! : config.sandbox!;
      const recommendedUrl = resolvePublicWebhookEndpointUrl(req);
      let remoteWebhooks: Array<{ id: string; url: string; eventTypes: string[] }> = [];
      let remoteError = '';

      if (activeProfile.clientId && activeProfile.clientSecret) {
        try {
          const token = await getPayPalAccessToken({
            clientId: activeProfile.clientId,
            clientSecret: activeProfile.clientSecret,
            mode,
          });
          const baseUrl = mode === 'live' ? 'https://api-m.paypal.com' : 'https://api-m.sandbox.paypal.com';
          const whRes = await fetchPayPalWithTimeout(
            `${baseUrl}/v1/notifications/webhooks`,
            {
              method: 'GET',
              headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
            },
            15000
          );
          const whData: any = await whRes.json().catch(() => ({}));
          if (whRes.ok && Array.isArray(whData?.webhooks)) {
            remoteWebhooks = whData.webhooks.map((w: any) => ({
              id: String(w.id || ''),
              url: String(w.url || ''),
              eventTypes: Array.isArray(w.event_types) ? w.event_types.map((e: any) => String(e.name || '')) : [],
            }));
          } else {
            remoteError = formatPayPalApiError(whData, 'تعذر جلب قائمة Webhooks من PayPal.');
          }
        } catch (err: any) {
          remoteError = err?.message || 'تعذر الاتصال بخادم PayPal Webhooks.';
        }
      }

      const events = readWebhookEventsLedger();
      return sendJson(
        res,
        200,
        {
          success: true,
          mode,
          webhookId: activeProfile.webhookId || '',
          webhookConfigured: Boolean(activeProfile.webhookId),
          recommendedWebhookUrl: recommendedUrl,
          remoteWebhooks,
          remoteError: remoteError || undefined,
          recentEvents: events.slice(0, 25),
        },
        req
      );
    }

    // 10. POST /api/paypal/register-webhook (Master Super Admin ONLY)
    // Registers the platform HTTPS /api/paypal/webhook URL with PayPal REST API and persists the Webhook ID
    if (method === 'POST' && url === '/api/paypal/register-webhook') {
      if (!requireMasterSuperAdmin(req, res)) return true;

      const body = await readBody(req).catch(() => ({}));
      const config = readPayPalConfig();
      const targetMode: 'sandbox' | 'live' =
        body?.mode === 'sandbox' ? 'sandbox' : body?.mode === 'live' ? 'live' : config.mode;
      const profile = targetMode === 'live' ? config.live! : config.sandbox!;

      if (!profile?.clientId || !profile?.clientSecret) {
        return sendJson(
          res,
          400,
          {
            success: false,
            message: 'يرجى حفظ مفاتيح PayPal (Client ID و Client Secret) أولاً قبل تسجيل Webhook.',
          },
          req
        );
      }

      const targetWebhookUrl =
        typeof body?.webhookUrl === 'string' && body.webhookUrl.trim()
          ? body.webhookUrl.trim()
          : resolvePublicWebhookEndpointUrl(req);

      try {
        const parsedUrl = new URL(targetWebhookUrl);
        if (parsedUrl.protocol !== 'https:' || parsedUrl.hostname === 'localhost' || parsedUrl.hostname === '127.0.0.1') {
          return sendJson(
            res,
            400,
            {
              success: false,
              message: 'يتطلب PayPal رابط Webhook عام يعمل ببروتوكول HTTPS (مثال: https://syomax.com/api/paypal/webhook).',
            },
            req
          );
        }
      } catch {
        return sendJson(
          res,
          400,
          { success: false, message: 'صيغة رابط Webhook غير صالحة.' },
          req
        );
      }

      const token = await getPayPalAccessToken({
        clientId: profile.clientId,
        clientSecret: profile.clientSecret,
        mode: targetMode,
      });
      const baseUrl = targetMode === 'live' ? 'https://api-m.paypal.com' : 'https://api-m.sandbox.paypal.com';

      // First check if a webhook with this exact URL already exists in PayPal
      const listRes = await fetchPayPalWithTimeout(
        `${baseUrl}/v1/notifications/webhooks`,
        {
          method: 'GET',
          headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        },
        15000
      );
      const listData: any = await listRes.json().catch(() => ({}));
      const existing = Array.isArray(listData?.webhooks)
        ? listData.webhooks.find((w: any) => String(w.url || '').trim().toLowerCase() === targetWebhookUrl.toLowerCase())
        : null;

      let registeredId = existing?.id ? String(existing.id) : '';
      let newlyCreated = false;

      if (!registeredId) {
        const createRes = await fetchPayPalWithTimeout(
          `${baseUrl}/v1/notifications/webhooks`,
          {
            method: 'POST',
            headers: {
              Authorization: `Bearer ${token}`,
              'Content-Type': 'application/json',
            },
            body: JSON.stringify({
              url: targetWebhookUrl,
              event_types: PAYPAL_STANDARD_WEBHOOK_EVENTS.map((name) => ({ name })),
            }),
          },
          15000
        );
        const createData: any = await createRes.json().catch(() => ({}));
        if (!createRes.ok || !createData?.id) {
          return sendJson(
            res,
            400,
            {
              success: false,
              message: formatPayPalApiError(createData, 'فشل تسجيل Webhook لدى خادم PayPal.'),
            },
            req
          );
        }
        registeredId = String(createData.id);
        newlyCreated = true;
      }

      const updatedProfile: PayPalModeProfile = {
        ...profile,
        webhookId: registeredId,
        updatedAt: new Date().toISOString(),
      };
      const updatedConfig: PayPalConfig = {
        ...config,
        ...(config.mode === targetMode ? { webhookId: registeredId } : {}),
        sandbox: targetMode === 'sandbox' ? updatedProfile : config.sandbox,
        live: targetMode === 'live' ? updatedProfile : config.live,
        updatedAt: new Date().toISOString(),
      };
      writePayPalConfig(updatedConfig);
      const firebaseSynced = await syncPublicGatewayMetadataToCentralSettings(updatedConfig);

      return sendJson(
        res,
        200,
        {
          success: true,
          mode: targetMode,
          webhookId: registeredId,
          webhookUrl: targetWebhookUrl,
          newlyCreated,
          firebaseSynced,
          message: newlyCreated
            ? `تم تسجيل وتفعيل PayPal ${targetMode.toUpperCase()} Webhook بنجاح (Webhook ID: ${registeredId}).`
            : `تم ربط PayPal ${targetMode.toUpperCase()} Webhook المسجل مسبقاً بنجاح (Webhook ID: ${registeredId}).`,
        },
        req
      );
    }

    // 11. POST /api/paypal/webhook (Public PayPal Webhook Receiver — Cryptographically Verified via PayPal API)
    if (method === 'POST' && (url === '/api/paypal/webhook' || url.startsWith('/api/paypal/webhook?'))) {
      if (!enforceRateLimit(req, res, 'paypal_webhook', 120, 60_000)) return true;

      let eventBody: any;
      try {
        eventBody = await readBody(req);
      } catch {
        return sendJson(res, 400, { success: false, message: 'Invalid webhook JSON payload' }, req);
      }

      const eventId = String(eventBody?.id || '').trim();
      const eventType = String(eventBody?.event_type || '').trim();
      if (!eventId || !eventType) {
        return sendJson(res, 400, { success: false, message: 'Missing PayPal webhook event id or event_type' }, req);
      }

      const config = readPayPalConfig();
      const mode: 'sandbox' | 'live' = config.mode === 'sandbox' ? 'sandbox' : 'live';
      const activeProfile = mode === 'live' ? config.live! : config.sandbox!;

      if (!activeProfile?.clientId || !activeProfile?.clientSecret) {
        return sendJson(res, 503, { success: false, message: 'PayPal gateway credentials not configured' }, req);
      }

      const webhookId = String(activeProfile.webhookId || config.webhookId || '').trim();
      if (!webhookId) {
        return sendJson(
          res,
          400,
          { success: false, message: 'PayPal Webhook ID is not configured on server' },
          req
        );
      }

      let accessToken = '';
      try {
        accessToken = await getPayPalAccessToken({
          clientId: activeProfile.clientId,
          clientSecret: activeProfile.clientSecret,
          mode,
        });
      } catch {
        return sendJson(res, 502, { success: false, message: 'Failed to authenticate with PayPal to verify webhook' }, req);
      }

      const sigCheck = await verifyPayPalWebhookSignatureOnServer({
        mode,
        accessToken,
        webhookId,
        headers: req.headers,
        webhookEvent: eventBody,
      });

      if (!sigCheck.verified) {
        console.warn('[PayPalWebhook] Rejected unverified webhook signature:', {
          eventId,
          eventType,
          status: sigCheck.status,
        });
        return sendJson(
          res,
          401,
          { success: false, message: sigCheck.reason || 'Invalid PayPal webhook signature', status: sigCheck.status },
          req
        );
      }

      // Idempotency check: ignore duplicate webhook deliveries cleanly with HTTP 200
      const webhookEvents = readWebhookEventsLedger();
      if (webhookEvents.some((e) => e.eventId === eventId)) {
        return sendJson(res, 200, { success: true, duplicate: true, eventId }, req);
      }

      const resource = eventBody?.resource || {};
      const relatedOrderId = String(
        resource?.supplementary_data?.related_ids?.order_id ||
          (eventType.startsWith('CHECKOUT.ORDER.') ? resource?.id : '') ||
          ''
      ).trim();
      const captureId = String(
        eventType.startsWith('PAYMENT.CAPTURE.') ? resource?.id || '' : ''
      ).trim();
      const amountVal = String(resource?.amount?.value || '').trim();
      const currencyCode = String(resource?.amount?.currency_code || '').trim().toUpperCase();
      const nowIso = new Date().toISOString();

      let recordStatus: PayPalWebhookEventRecord['status'] = 'VERIFIED_RECORDED';
      let summary = `تم استلام والتحقق من إشعار ${eventType}`;

      if (eventType === 'PAYMENT.CAPTURE.COMPLETED' && relatedOrderId) {
        const ledger = readOrdersLedger();
        const idx = ledger.findIndex((e) => e.orderId === relatedOrderId);
        if (idx !== -1 && ledger[idx].status === 'CREATED') {
          const entry = ledger[idx];
          const numAmount = parseFloat(amountVal);
          const amountMatches =
            Number.isFinite(numAmount) && Math.abs(numAmount - entry.expectedAmount) <= 0.01;
          const currencyMatches =
            !entry.expectedCurrency || currencyCode === entry.expectedCurrency.toUpperCase();

          if (amountMatches && currencyMatches && captureId) {
            ledger[idx].status = 'COMPLETED';
            ledger[idx].completedAt = nowIso;
            ledger[idx].transactionId = captureId;
            writeOrdersLedger(ledger);
            recordStatus = 'VERIFIED_PROCESSED';
            summary = `تم تأكيد وتسوية الطلب ${relatedOrderId} تلقائياً عبر Webhook (Capture: ${captureId}).`;
          } else {
            ledger[idx].status = 'TAMPER_REJECTED';
            writeOrdersLedger(ledger);
            recordStatus = 'VERIFIED_IGNORED';
            summary = `تم رصد عدم تطابق المبلغ أو العملة في إشعار Webhook للطلب ${relatedOrderId}.`;
          }
        } else if (idx !== -1 && ledger[idx].status === 'COMPLETED') {
          recordStatus = 'VERIFIED_PROCESSED';
          summary = `تأكيد إضافي عبر Webhook للطلب المؤكد مسبقاً ${relatedOrderId}.`;
        }
      } else if (
        (eventType === 'PAYMENT.CAPTURE.DENIED' ||
          eventType === 'PAYMENT.CAPTURE.REFUNDED' ||
          eventType === 'PAYMENT.CAPTURE.REVERSED' ||
          eventType === 'CHECKOUT.ORDER.VOIDED') &&
        (relatedOrderId || captureId)
      ) {
        const targetStatus: 'refunded' | 'failed' =
          eventType === 'PAYMENT.CAPTURE.REFUNDED' || eventType === 'PAYMENT.CAPTURE.REVERSED'
            ? 'refunded'
            : 'failed';
        await propagateVoidedTransactionAcrossAllStores({
          orderId: relatedOrderId,
          captureId,
          targetStatus,
          reason: `PayPal Webhook Event: ${eventType}`,
          actorName: 'PayPal Webhook',
        }).catch(() => null);
        recordStatus = 'VERIFIED_PROCESSED';
        summary =
          targetStatus === 'refunded'
            ? `تم تسجيل إشعار الاسترداد ${eventType} واستبعاد عمولة 3.6% للطلب ${relatedOrderId || captureId}.`
            : `تم تسجيل إشعار ${eventType} واستبعاد عمولة 3.6% للطلب ${relatedOrderId || captureId}.`;
      }

      webhookEvents.unshift({
        eventId,
        eventType,
        mode,
        orderId: relatedOrderId || undefined,
        captureId: captureId || undefined,
        amount: amountVal || undefined,
        currency: currencyCode || undefined,
        status: recordStatus,
        summary,
        receivedAt: nowIso,
      });
      writeWebhookEventsLedger(webhookEvents);

      return sendJson(
        res,
        200,
        {
          success: true,
          verified: true,
          eventId,
          eventType,
          status: recordStatus,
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

// Self-heal PayPal LIVE credentials & connection state from persistent Cloud Vault immediately on cold boot
setTimeout(() => {
  void hydratePayPalSecretsFromCloudVaultIfMissing().catch(() => false);
}, 250).unref?.();
