import fs from 'fs';
import path from 'path';
import type {
  PlatformCommissionCurrencyTotals,
  PlatformCommissionRecord,
  PlatformCommissionSummaryStats,
} from '../types';
import {
  SERVICE_COMMISSION_RATE_PERCENT,
  calculatePaymentCommission,
  normalizeGatewayMethodKey,
  roundCommissionCurrency,
  type CommissionPurpose,
} from '../utils/paymentCommissionEngine';
import { readJsonFileSync, writeJsonFileAtomicSync } from './storageEngine';
import {
  getActiveFirebaseAuthContext,
  isFirestoreReadQuotaCoolingDown,
  listCollectionFromFirebaseServer,
  saveDocToFirebaseServer,
  type FirestoreOverrideAuth,
} from './firebaseServerStorage';
import { getSuperAdminFirebaseOverrideAuth } from './firebaseAuthCredentials';

const DATA_DIR = path.join(process.cwd(), 'data');
const COMMISSIONS_FILE = path.join(DATA_DIR, 'platform_commissions.json');

let lastCommissionCloudReconcileAt = 0;
const COMMISSION_RECONCILE_TTL_MS = 30_000;

function ensureDataDir(): void {
  if (!fs.existsSync(DATA_DIR)) {
    fs.mkdirSync(DATA_DIR, { recursive: true });
  }
}

export function readCommissionsFromDisk(): PlatformCommissionRecord[] {
  ensureDataDir();
  try {
    const parsed = readJsonFileSync<any>(COMMISSIONS_FILE, () => []);
    return Array.isArray(parsed) ? parsed : [];
  } catch (err) {
    console.error('[commissionLedger] Error reading commissions file:', err);
    return [];
  }
}

export function writeCommissionsToDisk(records: PlatformCommissionRecord[]): void {
  ensureDataDir();
  try {
    writeJsonFileAtomicSync(COMMISSIONS_FILE, records, 'platform_commissions');
  } catch (err) {
    console.error('[commissionLedger] Error writing commissions file:', err);
  }
}

function recordTimestampMs(rec?: Partial<PlatformCommissionRecord> & { _updatedAt?: string }): number {
  const candidates = [rec?.updatedAt, rec?._updatedAt, rec?.voidedAt, rec?.createdAt];
  let best = 0;
  for (const c of candidates) {
    if (!c) continue;
    const ms = Date.parse(String(c));
    if (Number.isFinite(ms) && ms > best) best = ms;
  }
  return best;
}

async function resolveSuperAdminCloudOverride(
  provided?: FirestoreOverrideAuth
): Promise<FirestoreOverrideAuth | undefined> {
  if (provided?.idToken) return provided;
  const ctx = getActiveFirebaseAuthContext();
  if (
    ctx.firebaseIdToken &&
    ctx.uid &&
    ctx.emailVerified &&
    ctx.verifiedAdminRole === 'master_super_admin'
  ) {
    return undefined;
  }
  return getSuperAdminFirebaseOverrideAuth().catch(() => undefined);
}

export async function reconcileCommissionsWithCloud(
  force = false,
  providedAuth?: FirestoreOverrideAuth
): Promise<PlatformCommissionRecord[]> {
  const local = readCommissionsFromDisk();
  const now = Date.now();
  if (isFirestoreReadQuotaCoolingDown()) {
    return local;
  }
  if (!force && local.length > 0 && now - lastCommissionCloudReconcileAt < COMMISSION_RECONCILE_TTL_MS) {
    return local;
  }
  lastCommissionCloudReconcileAt = now;

  try {
    await resolveSuperAdminCloudOverride(providedAuth);
    const cloudDocs = await listCollectionFromFirebaseServer<PlatformCommissionRecord>(
      'platform_commissions'
    );
    if (!Array.isArray(cloudDocs) || cloudDocs.length === 0) {
      return local;
    }

    const mergedMap = new Map<string, PlatformCommissionRecord>();
    for (const item of local) {
      if (item && item.id) mergedMap.set(item.id, item);
    }
    let changed = false;
    for (const cloudItem of cloudDocs) {
      if (!cloudItem || !cloudItem.id) continue;
      const existing = mergedMap.get(cloudItem.id);
      if (!existing || recordTimestampMs(cloudItem as any) >= recordTimestampMs(existing as any)) {
        mergedMap.set(cloudItem.id, { ...(existing || {}), ...cloudItem });
        changed = true;
      }
    }

    const merged = Array.from(mergedMap.values()).sort(
      (a, b) => recordTimestampMs(b) - recordTimestampMs(a)
    );
    if (changed || merged.length !== local.length) {
      writeCommissionsToDisk(merged);
    }
    return merged;
  } catch {
    return local;
  }
}

export async function persistCommissionRecordToCloud(
  record: PlatformCommissionRecord,
  providedAuth?: FirestoreOverrideAuth
): Promise<boolean> {
  if (!record?.id) return false;
  try {
    const authOverride = await resolveSuperAdminCloudOverride(providedAuth);
    return await saveDocToFirebaseServer(
      'platform_commissions',
      record.id,
      {
        ...record,
        _updatedAt: record.updatedAt || new Date().toISOString(),
      },
      authOverride
    );
  } catch {
    return false;
  }
}

export interface UpsertCommissionInput {
  sourceRecordId: string;
  purpose: CommissionPurpose;
  tenantId?: string;
  tenantName?: string;
  payerName?: string;
  paymentMethod: string;
  paymentMethodLabel?: string;
  paypalOrderId?: string;
  transactionId?: string;
  mode?: 'sandbox' | 'live';
  originalAmount?: number;
  grossAmount: number;
  currency: string;
  paidOriginalAmount?: number;
  paidGrossAmount?: number;
  paidCurrency?: string;
  status?: string;
  paymentStatus?: string;
  createdAt?: string;
  saOverrideAuth?: FirestoreOverrideAuth;
  skipCloudSync?: boolean;
}

/**
 * Records or updates a 3.6% service commission record for PayPal / Credit Card payments.
 * Offline/manual methods (Bank transfers, Cash Plus, etc.) are NEVER added to the gateway commission ledger.
 */
export async function upsertVerifiedGatewayCommissionRecord(
  input: UpsertCommissionInput
): Promise<PlatformCommissionRecord | null> {
  const gatewayMethod = normalizeGatewayMethodKey(input.paymentMethod);
  if (gatewayMethod === 'excluded') {
    return null;
  }

  const calc = calculatePaymentCommission({
    originalAmount: input.originalAmount ?? input.grossAmount,
    grossAmount: input.grossAmount,
    currency: input.currency,
    paymentMethod: gatewayMethod,
    status: input.status || 'confirmed',
    paymentStatus: input.paymentStatus,
    paidOriginalAmount: input.paidOriginalAmount,
    paidGrossAmount: input.paidGrossAmount,
    paidCurrency: input.paidCurrency,
  });

  if (!calc.isEligibleMethod) {
    return null;
  }

  // Only persist countable confirmed records or explicitly refunded/failed audit records
  if (calc.commissionStatus === 'pending') {
    return null;
  }

  const nowIso = new Date().toISOString();
  const cleanOrderId = String(input.paypalOrderId || '').trim();
  const id = cleanOrderId ? `comm_${cleanOrderId}` : `comm_${input.sourceRecordId}`;
  const methodType: 'paypal' | 'card' = gatewayMethod === 'card' ? 'card' : 'paypal';

  const statusValue: PlatformCommissionRecord['status'] =
    calc.commissionStatus === 'excluded_refunded'
      ? 'refunded'
      : calc.commissionStatus === 'excluded_failed'
      ? 'failed'
      : 'confirmed';

  const existingList = readCommissionsFromDisk();
  const existingIdx = existingList.findIndex(
    (item) =>
      item.id === id ||
      (cleanOrderId && item.paypalOrderId === cleanOrderId) ||
      (input.sourceRecordId && item.sourceRecordId === input.sourceRecordId)
  );

  // Preserve voided status if record was already refunded/cancelled explicitly unless re-confirmed
  const existing = existingIdx !== -1 ? existingList[existingIdx] : undefined;
  const record: PlatformCommissionRecord = {
    id: existing?.id || id,
    sourceRecordId: input.sourceRecordId,
    purpose: input.purpose,
    ...(input.tenantId ? { tenantId: input.tenantId } : {}),
    ...(input.tenantName ? { tenantName: input.tenantName } : {}),
    ...(input.payerName ? { payerName: input.payerName } : {}),
    paymentMethod: methodType,
    paymentMethodLabel:
      input.paymentMethodLabel ||
      (methodType === 'card' ? 'بطاقة بنكية (PayPal)' : 'PayPal'),
    ...(cleanOrderId ? { paypalOrderId: cleanOrderId } : {}),
    ...(input.transactionId ? { transactionId: input.transactionId } : {}),
    mode: input.mode === 'sandbox' ? 'sandbox' : 'live',
    originalAmount: calc.originalAmount,
    grossAmount: calc.grossAmount,
    currency: calc.currency,
    commissionRate: calc.commissionRate,
    commissionAmount: calc.commissionAmount,
    netAmount: calc.netAmount,
    originalCommissionAmount: calc.originalCommissionAmount,
    originalNetAmount: calc.originalNetAmount,
    ...(calc.paidGrossAmount !== undefined
      ? {
          paidOriginalAmount: calc.paidOriginalAmount,
          paidGrossAmount: calc.paidGrossAmount,
          paidCurrency: calc.paidCurrency,
          paidCommissionAmount: calc.paidCommissionAmount,
          paidNetAmount: calc.paidNetAmount,
        }
      : {}),
    status: statusValue,
    commissionStatus: calc.commissionStatus,
    isCountable: calc.isCountable,
    ...(existing?.voidReason ? { voidReason: existing.voidReason } : {}),
    ...(existing?.voidedAt ? { voidedAt: existing.voidedAt } : {}),
    ...(existing?.voidedBy ? { voidedBy: existing.voidedBy } : {}),
    createdAt: existing?.createdAt || input.createdAt || nowIso,
    updatedAt: nowIso,
  };

  if (existingIdx !== -1) {
    existingList[existingIdx] = record;
  } else {
    existingList.unshift(record);
  }
  writeCommissionsToDisk(existingList);

  if (!input.skipCloudSync) {
    await persistCommissionRecordToCloud(record, input.saOverrideAuth).catch(() => false);
  }

  return record;
}

export async function voidCommissionRecord(params: {
  commissionId?: string;
  orderId?: string;
  captureId?: string;
  sourceRecordId?: string;
  targetStatus: 'refunded' | 'failed' | 'cancelled';
  reason?: string;
  actorName?: string;
  saOverrideAuth?: FirestoreOverrideAuth;
}): Promise<PlatformCommissionRecord | null> {
  const cleanCommissionId = String(params.commissionId || '').trim();
  const cleanOrderId = String(params.orderId || '').trim();
  const cleanCaptureId = String(params.captureId || '').trim();
  const cleanSourceId = String(params.sourceRecordId || '').trim();

  const records = readCommissionsFromDisk();
  const idx = records.findIndex(
    (r) =>
      (cleanCommissionId && r.id === cleanCommissionId) ||
      (cleanOrderId && (r.paypalOrderId === cleanOrderId || r.id === `comm_${cleanOrderId}`)) ||
      (cleanCaptureId && r.transactionId === cleanCaptureId) ||
      (cleanSourceId && r.sourceRecordId === cleanSourceId)
  );

  if (idx === -1) return null;

  const target = records[idx];
  const nowIso = new Date().toISOString();
  const nextCommissionStatus =
    params.targetStatus === 'refunded' ? 'excluded_refunded' : 'excluded_failed';

  const updated: PlatformCommissionRecord = {
    ...target,
    status: params.targetStatus,
    commissionStatus: nextCommissionStatus,
    isCountable: false,
    commissionRate: params.targetStatus === 'refunded' ? SERVICE_COMMISSION_RATE_PERCENT : 0,
    commissionAmount: 0,
    netAmount: 0,
    ...(target.paidGrossAmount !== undefined
      ? {
          paidCommissionAmount: 0,
          paidNetAmount: 0,
        }
      : {}),
    voidReason:
      params.reason ||
      (params.targetStatus === 'refunded'
        ? 'تم استرداد المبلغ (Refunded) واستبعاد العمولة تلقائياً.'
        : 'تم إلغاء أو فشل العملية واستبعاد العمولة تلقائياً.'),
    voidedAt: nowIso,
    voidedBy: params.actorName || 'النظام المالي الآلي',
    updatedAt: nowIso,
  };

  records[idx] = updated;
  writeCommissionsToDisk(records);
  await persistCommissionRecordToCloud(updated, params.saOverrideAuth).catch(() => false);
  return updated;
}

export function computeCommissionSummaryStats(
  records: PlatformCommissionRecord[]
): PlatformCommissionSummaryStats {
  const safeRecords = Array.isArray(records) ? records : [];
  const baseByCurrency = new Map<string, PlatformCommissionCurrencyTotals>();
  const settledByCurrency = new Map<string, PlatformCommissionCurrencyTotals>();

  const methodBuckets: PlatformCommissionSummaryStats['byMethod'] = {
    paypal: { count: 0, commissionByCurrency: {}, grossByCurrency: {}, netByCurrency: {} },
    card: { count: 0, commissionByCurrency: {}, grossByCurrency: {}, netByCurrency: {} },
  };
  const byPurpose: PlatformCommissionSummaryStats['byPurpose'] = {};

  let activeCount = 0;
  let excludedRefundedCount = 0;
  let excludedFailedCount = 0;

  for (const r of safeRecords) {
    if (!r) continue;
    if (r.commissionStatus === 'excluded_refunded' || r.status === 'refunded') {
      excludedRefundedCount += 1;
      continue;
    }
    if (
      r.commissionStatus === 'excluded_failed' ||
      r.status === 'failed' ||
      r.status === 'cancelled'
    ) {
      excludedFailedCount += 1;
      continue;
    }
    if (!r.isCountable || r.commissionStatus !== 'active' || r.status !== 'confirmed') {
      continue;
    }

    const methodKey = normalizeGatewayMethodKey(r.paymentMethod);
    if (methodKey === 'excluded') continue;

    activeCount += 1;
    const curr = String(r.currency || 'MAD').toUpperCase();
    const gross = roundCommissionCurrency(r.grossAmount);
    const comm = roundCommissionCurrency(r.commissionAmount);
    const net = roundCommissionCurrency(r.netAmount);

    const prevBase = baseByCurrency.get(curr) || {
      currency: curr,
      count: 0,
      grossTotal: 0,
      commissionTotal: 0,
      netTotal: 0,
    };
    prevBase.count += 1;
    prevBase.grossTotal = roundCommissionCurrency(prevBase.grossTotal + gross);
    prevBase.commissionTotal = roundCommissionCurrency(prevBase.commissionTotal + comm);
    prevBase.netTotal = roundCommissionCurrency(prevBase.netTotal + net);
    baseByCurrency.set(curr, prevBase);

    if (r.paidGrossAmount && r.paidCurrency) {
      const pCurr = String(r.paidCurrency).toUpperCase();
      const pGross = roundCommissionCurrency(r.paidGrossAmount);
      const pNet = roundCommissionCurrency(r.paidNetAmount ?? r.paidOriginalAmount ?? pGross);
      const pComm = roundCommissionCurrency(r.paidCommissionAmount ?? Math.max(0, pGross - pNet));
      const prevSettled = settledByCurrency.get(pCurr) || {
        currency: pCurr,
        count: 0,
        grossTotal: 0,
        commissionTotal: 0,
        netTotal: 0,
      };
      prevSettled.count += 1;
      prevSettled.grossTotal = roundCommissionCurrency(prevSettled.grossTotal + pGross);
      prevSettled.commissionTotal = roundCommissionCurrency(prevSettled.commissionTotal + pComm);
      prevSettled.netTotal = roundCommissionCurrency(prevSettled.netTotal + pNet);
      settledByCurrency.set(pCurr, prevSettled);
    }

    const mBucket = methodKey === 'card' ? methodBuckets.card : methodBuckets.paypal;
    mBucket.count += 1;
    mBucket.grossByCurrency[curr] = roundCommissionCurrency((mBucket.grossByCurrency[curr] || 0) + gross);
    mBucket.commissionByCurrency[curr] = roundCommissionCurrency((mBucket.commissionByCurrency[curr] || 0) + comm);
    mBucket.netByCurrency[curr] = roundCommissionCurrency((mBucket.netByCurrency[curr] || 0) + net);

    const pKey = r.purpose || 'platform_support';
    if (!byPurpose[pKey]) {
      byPurpose[pKey] = { count: 0, commissionByCurrency: {}, grossByCurrency: {}, netByCurrency: {} };
    }
    byPurpose[pKey].count += 1;
    byPurpose[pKey].grossByCurrency[curr] = roundCommissionCurrency((byPurpose[pKey].grossByCurrency[curr] || 0) + gross);
    byPurpose[pKey].commissionByCurrency[curr] = roundCommissionCurrency((byPurpose[pKey].commissionByCurrency[curr] || 0) + comm);
    byPurpose[pKey].netByCurrency[curr] = roundCommissionCurrency((byPurpose[pKey].netByCurrency[curr] || 0) + net);
  }

  return {
    commissionRatePercent: SERVICE_COMMISSION_RATE_PERCENT,
    activeCount,
    excludedRefundedCount,
    excludedFailedCount,
    totalsByCurrency: Array.from(baseByCurrency.values()),
    settledTotalsByCurrency: Array.from(settledByCurrency.values()),
    byMethod: methodBuckets,
    byPurpose,
  };
}
