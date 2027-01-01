import type {
  AdCampaignRequest,
  PlatformPaymentSettings,
  PlatformSetupServiceRequest,
  SupportDonationRecord,
  TenantPaymentRecord,
} from '../types';

export type ProfitCategoryId =
  | 'new_subscriptions'
  | 'subscription_renewals'
  | 'platform_support'
  | 'ad_creation'
  | 'setup_service';

export type ProfitSourceCollection =
  | 'tenant_payments'
  | 'platform_support_donations'
  | 'ad_campaign_requests'
  | 'setup_service_requests';

export interface ProfitOperationItem {
  id: string;
  sourceId: string;
  category: ProfitCategoryId;
  categoryLabel: string;
  sourceCollection: ProfitSourceCollection;
  title: string;
  subtitle?: string;
  tenantId?: string;
  tenantName?: string;
  payerName?: string;
  payerPhone?: string;
  amount: number;
  currency: string;
  amountMad: number;
  grossAmount?: number;
  commissionAmount?: number;
  paymentMethod: string;
  paymentMethodLabel: string;
  reference?: string;
  paypalOrderId?: string;
  transactionId?: string;
  status: string;
  statusLabel: string;
  mode?: 'live' | 'sandbox';
  dateIso: string;
  notes?: string;
  reviewedBy?: string;
  periodStart?: string;
  periodEnd?: string;
  monthsCount?: number;
}

export interface ProfitCategorySummary {
  id: ProfitCategoryId;
  order: number;
  title: string;
  description: string;
  operationsCount: number;
  totalMad: number;
  totalsByCurrency: Record<string, number>;
  sharePercent: number;
  operations: ProfitOperationItem[];
}

export interface PlatformProfitsBreakdownResult {
  categories: ProfitCategorySummary[];
  allOperations: ProfitOperationItem[];
  grandTotalMad: number;
  grandTotalsByCurrency: Record<string, number>;
  totalOperationsCount: number;
  activeCategoriesCount: number;
  exchangeRate: number;
  computedAt: string;
}

export interface PlatformProfitsInput {
  tenantPayments: TenantPaymentRecord[];
  supportDonations: SupportDonationRecord[];
  adCampaignRequests: AdCampaignRequest[];
  setupServiceRequests: PlatformSetupServiceRequest[];
  paymentSettings?: Partial<PlatformPaymentSettings> | null;
  modeFilter?: 'all' | 'live' | 'sandbox';
}

const EXCLUDED_STATUSES = new Set([
  'pending',
  'pending_review',
  'pending_verification',
  'pending_payment',
  'paid_pending_review',
  'under_review',
  'correction_requested',
  'unpaid',
  'created',
  'rejected',
  'cancelled',
  'canceled',
  'refunded',
  'partially_refunded',
  'reversed',
  'chargeback',
  'failed',
  'fail',
  'denied',
  'voided',
  'expired',
  'tamper_rejected',
  'قيد المراجعة',
  'مرفوض',
  'ملغى',
  'ملغي',
  'مسترجع',
  'مسترد',
  'مرتجع',
  'فشل',
  'فاشل',
]);

const REALIZED_STATUSES = new Set([
  'confirmed',
  'completed',
  'verified',
  'approved',
  'paid',
  'active',
  'مؤكد',
  'مكتمل',
  'تم التحقق',
]);

function round2(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.round((value + Number.EPSILON) * 100) / 100;
}

function normStr(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

function normLower(value: unknown): string {
  return normStr(value).toLowerCase();
}

function isRealizedStatus(status?: unknown, paymentStatus?: unknown): boolean {
  const s1 = normLower(status);
  const s2 = normLower(paymentStatus);

  if (EXCLUDED_STATUSES.has(s1) || EXCLUDED_STATUSES.has(s2)) {
    return false;
  }

  if (s2) {
    return REALIZED_STATUSES.has(s2);
  }
  return REALIZED_STATUSES.has(s1);
}

function isRealizedAdRequest(req: AdCampaignRequest): boolean {
  if (!req || !req.id) return false;
  // Ignore built-in demo seed fallback rows so only real recorded transactions count
  if (req.id.startsWith('ad_req_demo_') || normStr(req.paymentId).startsWith('pay_ad_demo_')) {
    return false;
  }

  const s = normLower(req.status);
  const ps = normLower(req.paymentStatus);

  if (
    s === 'rejected' ||
    s === 'cancelled' ||
    s === 'canceled' ||
    s === 'pending_payment' ||
    ps === 'unpaid' ||
    ps === 'pending_verification' ||
    ps === 'refunded' ||
    ps === 'failed' ||
    ps === 'cancelled' ||
    ps === 'rejected'
  ) {
    return false;
  }

  return REALIZED_STATUSES.has(ps) || (s === 'approved' && (!ps || REALIZED_STATUSES.has(ps)));
}

function isRealizedSetupRequest(req: PlatformSetupServiceRequest): boolean {
  if (!req || !req.id) return false;
  const ps = normLower(req.paymentStatus);
  const ss = normLower(req.serviceStatus);

  if (
    ps === 'pending_review' ||
    ps === 'rejected' ||
    ps === 'refunded' ||
    ps === 'cancelled' ||
    ps === 'canceled' ||
    ps === 'failed' ||
    ss === 'rejected' ||
    ss === 'cancelled'
  ) {
    return false;
  }

  return REALIZED_STATUSES.has(ps);
}

function resolveRetainedAmount(rec: Record<string, any>): number {
  const candidates = [rec.originalAmount, rec.netAmount, rec.paymentAmount, rec.amount];
  for (const c of candidates) {
    const num = Number(c);
    if (Number.isFinite(num) && num > 0) {
      return round2(num);
    }
  }
  return 0;
}

function resolveCurrency(rec: Record<string, any>): string {
  const raw = normStr(rec.currency || rec.paymentCurrency || 'MAD').toUpperCase();
  return raw || 'MAD';
}

export function convertProfitAmountToMad(
  amount: number,
  currency: string,
  exchangeRate: number = 10
): number {
  if (!Number.isFinite(amount) || amount <= 0) return 0;
  const safeRate = Number.isFinite(exchangeRate) && exchangeRate >= 0.1 ? exchangeRate : 10;
  const cur = normStr(currency || 'MAD').toUpperCase();
  if (cur === 'MAD' || cur === 'DH' || cur === 'د.م') return round2(amount);
  if (cur === 'USD' || cur === '$') return round2(amount * safeRate);
  if (cur === 'EUR' || cur === '€') return round2(amount * safeRate * 1.08);
  if (cur === 'GBP' || cur === '£') return round2(amount * safeRate * 1.26);
  if (cur === 'CAD') return round2(amount * safeRate * 0.73);
  if (cur === 'SAR' || cur === 'AED' || cur === 'QAR') return round2(amount * (safeRate / 3.75));
  return round2(amount * safeRate);
}

export function formatPaymentMethodAr(method?: string): string {
  const raw = normLower(method);
  if (!raw) return 'غير محدد';
  if (raw === 'bank_transfer' || raw.includes('attijari')) return 'التجاري وفا بنك';
  if (raw === 'bank_transfer_cih' || raw.includes('cih')) return 'سياش بنك (CIH)';
  if (raw === 'cash_plus' || raw.includes('cash plus') || raw.includes('cashplus')) return 'كاش بليس (Cash Plus)';
  if (raw === 'credit_card' || raw === 'card' || raw.includes('بطاقة')) return 'بطاقة بنكية';
  if (raw.includes('paypal')) return 'PayPal';
  if (raw === 'other') return 'طريقة دفع أخرى';
  return method || 'غير محدد';
}

function resolveMode(rec: Record<string, any>): 'live' | 'sandbox' | undefined {
  const rawMode = normLower(rec.mode);
  if (rawMode === 'sandbox' || rawMode === 'test') return 'sandbox';
  if (rawMode === 'live') return 'live';
  const notes = `${rec.adminNotes || ''} ${rec.reviewedBy || ''} ${rec.paymentVerifiedBy || ''}`.toLowerCase();
  if (notes.includes('sandbox')) return 'sandbox';
  if (notes.includes('paypal') && notes.includes('(live)')) return 'live';
  return undefined;
}

function resolveOperationDate(rec: Record<string, any>): string {
  const candidates = [
    rec.reviewedAt,
    rec.paymentVerifiedAt,
    rec.paymentSubmittedAt,
    rec.submittedAt,
    rec.createdAt,
    rec.updatedAt,
  ];
  for (const c of candidates) {
    if (typeof c === 'string' && c.trim()) {
      const ts = Date.parse(c);
      if (!Number.isNaN(ts)) return c;
    }
  }
  return new Date(0).toISOString();
}

function getLinkKeys(parts: Array<unknown>): string[] {
  const keys: string[] = [];
  for (const part of parts) {
    const clean = normStr(part);
    if (clean && clean !== 'undefined' && clean !== 'null') {
      keys.push(clean.toLowerCase());
    }
  }
  return keys;
}

function addCurrencyTotal(map: Record<string, number>, currency: string, amount: number): void {
  const cur = currency || 'MAD';
  map[cur] = round2((map[cur] || 0) + amount);
}

/**
 * Merges arrays of Firestore/backend records by `id` without duplicates,
 * preferring the record with the most recent update/review timestamp.
 */
export function mergeDeduplicatedRecordsById<T extends Record<string, any>>(
  ...sources: Array<T[] | null | undefined>
): T[] {
  const map = new Map<string, T>();

  const getTs = (item: Record<string, any>): number => {
    const raw =
      item._updatedAt ||
      item.updatedAt ||
      item.reviewedAt ||
      item.paymentVerifiedAt ||
      item.paymentSubmittedAt ||
      item.submittedAt ||
      item.createdAt ||
      0;
    const ms = new Date(raw).getTime();
    return Number.isFinite(ms) ? ms : 0;
  };

  for (const list of sources) {
    if (!Array.isArray(list)) continue;
    for (const item of list) {
      if (!item || typeof item !== 'object') continue;
      const id = normStr(item.id);
      if (!id) continue;
      const prev = map.get(id);
      if (!prev) {
        map.set(id, { ...item, id });
      } else if (getTs(item) >= getTs(prev)) {
        map.set(id, {
          ...prev,
          ...item,
          id,
          proofDocumentUrl: item.proofDocumentUrl || prev.proofDocumentUrl,
        });
      }
    }
  }

  return Array.from(map.values()).sort((a, b) => getTs(b) - getTs(a));
}

const CATEGORY_META: Array<{
  id: ProfitCategoryId;
  order: number;
  title: string;
  description: string;
}> = [
  {
    id: 'new_subscriptions',
    order: 1,
    title: 'أرباح الاشتراكات الجديدة',
    description: 'مدفوعات تفعيل المنصات الجديدة للجمعيات المسجلة',
  },
  {
    id: 'subscription_renewals',
    order: 2,
    title: 'أرباح تجديد الاشتراكات',
    description: 'مدفوعات التجديد السنوي والدوري لاشتراكات الجمعيات',
  },
  {
    id: 'platform_support',
    order: 3,
    title: 'أرباح دعم المنصة',
    description: 'المساهمات المالية المؤكدة الموجهة لدعم وتطوير المنصة',
  },
  {
    id: 'ad_creation',
    order: 4,
    title: 'أرباح إنشاء الإعلانات',
    description: 'عائدات الحملات الإعلانية وترويج الجمعيات بالواجهة الرئيسية',
  },
  {
    id: 'setup_service',
    order: 5,
    title: 'أرباح خدمة إعداد منصة جمعيتك نيابة عنك',
    description: 'رسوم خدمة التجهيز والإعداد الكامل لمنصات الجمعيات',
  },
];

/**
 * Authoritative profit breakdown engine.
 * Computes exact realized revenue across the 5 required platform income sources
 * while strictly deduplicating dual-written gateway records (PayPal + request docs).
 */
export function calculatePlatformProfitsBreakdown(
  input: PlatformProfitsInput
): PlatformProfitsBreakdownResult {
  const exchangeRate =
    Number(input.paymentSettings?.exchangeRate) >= 0.1
      ? Number(input.paymentSettings?.exchangeRate)
      : 10;
  const modeFilter = input.modeFilter || 'all';

  const buckets: Record<ProfitCategoryId, ProfitOperationItem[]> = {
    new_subscriptions: [],
    subscription_renewals: [],
    platform_support: [],
    ad_creation: [],
    setup_service: [],
  };

  const matchesModeFilter = (mode?: 'live' | 'sandbox'): boolean => {
    if (modeFilter === 'all') return true;
    if (modeFilter === 'sandbox') return mode === 'sandbox';
    // When filtering 'live', treat non-sandbox (explicit live or manual bank transfers) as live
    return mode !== 'sandbox';
  };

  // Deduplication sets per category
  const seenNewSubKeys = new Set<string>();
  const seenRenewalKeys = new Set<string>();
  const seenSupportKeys = new Set<string>();
  const seenAdKeys = new Set<string>();
  const seenSetupKeys = new Set<string>();

  const hasAnyKey = (set: Set<string>, keys: string[]): boolean =>
    keys.some((k) => set.has(k));
  const registerKeys = (set: Set<string>, keys: string[]): void => {
    for (const k of keys) set.add(k);
  };

  const safeTenantPayments = mergeDeduplicatedRecordsById(input.tenantPayments);
  const safeSupportDonations = mergeDeduplicatedRecordsById(input.supportDonations);
  const safeAdRequests = mergeDeduplicatedRecordsById(input.adCampaignRequests);
  const safeSetupRequests = mergeDeduplicatedRecordsById(input.setupServiceRequests);

  // -------------------------------------------------------------------------
  // 1 & 2. New Subscriptions & Subscription Renewals (from `tenant_payments`)
  // -------------------------------------------------------------------------
  for (const p of safeTenantPayments) {
    if (!p || !p.id) continue;
    const rawType = normLower(p.type);

    // Exclude support records if any stray legacy item appears
    if (
      rawType === 'platform_support' ||
      rawType === 'support' ||
      p.tenantId === 'platform' ||
      p.tenantId === 'platform_support'
    ) {
      continue;
    }

    // Ad campaigns and setup services are reconciled in sections 4 & 5 below
    if (rawType === 'ad_campaign' || rawType === 'setup_service') {
      continue;
    }

    if (!isRealizedStatus(p.status, (p as any).paymentStatus)) {
      continue;
    }

    const amount = resolveRetainedAmount(p);
    if (amount <= 0) continue;

    const currency = resolveCurrency(p);
    const amountMad = convertProfitAmountToMad(amount, currency, exchangeRate);
    const mode = resolveMode(p);
    if (!matchesModeFilter(mode)) continue;

    const isRenewal = rawType === 'renewal';
    const targetBucket: ProfitCategoryId = isRenewal ? 'subscription_renewals' : 'new_subscriptions';
    const targetSet = isRenewal ? seenRenewalKeys : seenNewSubKeys;

    const keys = getLinkKeys([
      `id:${p.id}`,
      p.paypalOrderId ? `pp:${p.paypalOrderId}` : '',
      p.transactionId ? `tx:${p.transactionId}` : '',
    ]);
    if (hasAnyKey(targetSet, keys)) continue;
    registerKeys(targetSet, keys);

    buckets[targetBucket].push({
      id: `${targetBucket}_${p.id}`,
      sourceId: p.id,
      category: targetBucket,
      categoryLabel: isRenewal ? 'أرباح تجديد الاشتراكات' : 'أرباح الاشتراكات الجديدة',
      sourceCollection: 'tenant_payments',
      title: p.tenantName || 'جمعية مسجلة',
      subtitle: [p.ownerName, p.country].filter(Boolean).join(' • '),
      tenantId: p.tenantId,
      tenantName: p.tenantName,
      payerName: p.ownerName,
      payerPhone: p.ownerPhone,
      amount,
      currency,
      amountMad,
      grossAmount: Number(p.grossAmount) > 0 ? round2(Number(p.grossAmount)) : undefined,
      commissionAmount: Number(p.commissionAmount) > 0 ? round2(Number(p.commissionAmount)) : undefined,
      paymentMethod: normStr(p.paymentMethod) || 'bank_transfer',
      paymentMethodLabel: formatPaymentMethodAr(p.paymentMethod),
      reference: p.paypalOrderId || p.transactionId || p.transactionReference || p.id,
      paypalOrderId: p.paypalOrderId,
      transactionId: p.transactionId,
      status: p.status,
      statusLabel: p.status === 'verified' ? 'تم التحقق' : 'مؤكدة',
      mode,
      dateIso: resolveOperationDate(p),
      notes: p.adminNotes || p.notes,
      reviewedBy: p.reviewedBy || p.paymentVerifiedBy,
      periodStart: p.periodStart,
      periodEnd: p.periodEnd,
    });
  }

  // -------------------------------------------------------------------------
  // 3. Platform Support Donations (from `platform_support_donations`)
  // -------------------------------------------------------------------------
  for (const d of safeSupportDonations) {
    if (!d || !d.id) continue;
    if (!isRealizedStatus(d.status, (d as any).paymentStatus)) continue;

    const amount = resolveRetainedAmount(d);
    if (amount <= 0) continue;

    const currency = resolveCurrency(d);
    const amountMad = convertProfitAmountToMad(amount, currency, exchangeRate);
    const mode = resolveMode(d);
    if (!matchesModeFilter(mode)) continue;

    const keys = getLinkKeys([
      `id:${d.id}`,
      d.paypalOrderId ? `pp:${d.paypalOrderId}` : '',
      d.transactionId ? `tx:${d.transactionId}` : '',
    ]);
    if (hasAnyKey(seenSupportKeys, keys)) continue;
    registerKeys(seenSupportKeys, keys);

    buckets.platform_support.push({
      id: `platform_support_${d.id}`,
      sourceId: d.id,
      category: 'platform_support',
      categoryLabel: 'أرباح دعم المنصة',
      sourceCollection: 'platform_support_donations',
      title: d.donorName?.trim() || 'فاعل خير / داعم للمنصة',
      subtitle: [d.country, d.donorNote].filter(Boolean).join(' • '),
      payerName: d.donorName,
      payerPhone: d.donorPhone,
      amount,
      currency,
      amountMad,
      grossAmount: Number(d.grossAmount) > 0 ? round2(Number(d.grossAmount)) : undefined,
      commissionAmount: Number(d.commissionAmount) > 0 ? round2(Number(d.commissionAmount)) : undefined,
      paymentMethod: normStr(d.paymentMethod) || 'paypal',
      paymentMethodLabel: formatPaymentMethodAr(d.paymentMethod),
      reference: d.paypalOrderId || d.transactionId || d.transactionReference || d.id,
      paypalOrderId: d.paypalOrderId,
      transactionId: d.transactionId,
      status: d.status,
      statusLabel: 'مؤكدة',
      mode,
      dateIso: resolveOperationDate(d),
      notes: d.donorNote,
      reviewedBy: d.reviewedBy,
    });
  }

  // -------------------------------------------------------------------------
  // 4. Ad Creation & Promotion (`ad_campaign_requests` + `tenant_payments[ad_campaign]`)
  // -------------------------------------------------------------------------
  for (const r of safeAdRequests) {
    if (!isRealizedAdRequest(r)) continue;

    const amount = resolveRetainedAmount(r);
    if (amount <= 0) continue;

    const currency = resolveCurrency(r);
    const amountMad = convertProfitAmountToMad(amount, currency, exchangeRate);
    const mode = resolveMode(r);
    if (!matchesModeFilter(mode)) continue;

    const keys = getLinkKeys([
      `req:${r.id}`,
      r.paymentId ? `pay:${r.paymentId}` : '',
      r.paypalOrderId ? `pp:${r.paypalOrderId}` : '',
      r.transactionId ? `tx:${r.transactionId}` : '',
      r.paymentReference ? `ref:${r.paymentReference}` : '',
    ]);
    if (hasAnyKey(seenAdKeys, keys)) continue;
    registerKeys(seenAdKeys, keys);

    buckets.ad_creation.push({
      id: `ad_creation_req_${r.id}`,
      sourceId: r.id,
      category: 'ad_creation',
      categoryLabel: 'أرباح إنشاء الإعلانات',
      sourceCollection: 'ad_campaign_requests',
      title: r.tenantName || 'جمعية معلنة',
      subtitle: [
        r.campaignTitle,
        r.monthsCount ? `${r.monthsCount} ${r.monthsCount === 1 ? 'شهر' : 'أشهر'}` : '',
      ]
        .filter(Boolean)
        .join(' • '),
      tenantId: r.tenantId,
      tenantName: r.tenantName,
      payerName: r.ownerName,
      payerPhone: r.ownerPhone,
      amount,
      currency,
      amountMad,
      grossAmount: Number(r.grossAmount) > 0 ? round2(Number(r.grossAmount)) : undefined,
      commissionAmount: Number(r.commissionAmount) > 0 ? round2(Number(r.commissionAmount)) : undefined,
      paymentMethod: normStr(r.paymentMethod) || 'bank_transfer',
      paymentMethodLabel: formatPaymentMethodAr(r.paymentMethod),
      reference: r.paypalOrderId || r.transactionId || r.paymentReference || r.paymentId || r.id,
      paypalOrderId: r.paypalOrderId,
      transactionId: r.transactionId,
      status: r.paymentStatus || r.status,
      statusLabel: r.status === 'approved' ? 'معتمدة ومدفوعة' : 'مدفوعة ومؤكدة',
      mode,
      dateIso: resolveOperationDate(r),
      notes: r.adminNotes || r.campaignDescription,
      reviewedBy: r.reviewedBy,
      periodStart: r.startDate,
      periodEnd: r.endDate,
      monthsCount: r.monthsCount,
    });
  }

  for (const p of safeTenantPayments) {
    if (!p || !p.id || normLower(p.type) !== 'ad_campaign') continue;
    if (p.id.startsWith('pay_ad_demo_') || normStr(p.adCampaignRequestId).startsWith('ad_req_demo_')) {
      continue;
    }
    if (!isRealizedStatus(p.status, (p as any).paymentStatus)) continue;

    const amount = resolveRetainedAmount(p);
    if (amount <= 0) continue;

    const currency = resolveCurrency(p);
    const amountMad = convertProfitAmountToMad(amount, currency, exchangeRate);
    const mode = resolveMode(p);
    if (!matchesModeFilter(mode)) continue;

    const keys = getLinkKeys([
      p.adCampaignRequestId ? `req:${p.adCampaignRequestId}` : '',
      `pay:${p.id}`,
      p.paypalOrderId ? `pp:${p.paypalOrderId}` : '',
      p.transactionId ? `tx:${p.transactionId}` : '',
      p.transactionReference ? `ref:${p.transactionReference}` : '',
    ]);
    if (hasAnyKey(seenAdKeys, keys)) continue;
    registerKeys(seenAdKeys, keys);

    buckets.ad_creation.push({
      id: `ad_creation_pay_${p.id}`,
      sourceId: p.id,
      category: 'ad_creation',
      categoryLabel: 'أرباح إنشاء الإعلانات',
      sourceCollection: 'tenant_payments',
      title: p.tenantName || 'جمعية معلنة',
      subtitle: [
        p.adCampaignTitle || 'حملة إعلانية ترويجية',
        p.monthsCount ? `${p.monthsCount} ${p.monthsCount === 1 ? 'شهر' : 'أشهر'}` : '',
      ]
        .filter(Boolean)
        .join(' • '),
      tenantId: p.tenantId,
      tenantName: p.tenantName,
      payerName: p.ownerName,
      payerPhone: p.ownerPhone,
      amount,
      currency,
      amountMad,
      grossAmount: Number(p.grossAmount) > 0 ? round2(Number(p.grossAmount)) : undefined,
      commissionAmount: Number(p.commissionAmount) > 0 ? round2(Number(p.commissionAmount)) : undefined,
      paymentMethod: normStr(p.paymentMethod) || 'bank_transfer',
      paymentMethodLabel: formatPaymentMethodAr(p.paymentMethod),
      reference: p.paypalOrderId || p.transactionId || p.transactionReference || p.id,
      paypalOrderId: p.paypalOrderId,
      transactionId: p.transactionId,
      status: p.status,
      statusLabel: 'مؤكدة',
      mode,
      dateIso: resolveOperationDate(p),
      notes: p.adminNotes || p.notes,
      reviewedBy: p.reviewedBy || p.paymentVerifiedBy,
      periodStart: p.periodStart,
      periodEnd: p.periodEnd,
      monthsCount: p.monthsCount,
    });
  }

  // -------------------------------------------------------------------------
  // 5. Assisted Setup Service (`setup_service_requests` + fallback `tenant_payments`)
  // -------------------------------------------------------------------------
  for (const s of safeSetupRequests) {
    if (!isRealizedSetupRequest(s)) continue;

    const amount = resolveRetainedAmount(s);
    if (amount <= 0) continue;

    const currency = resolveCurrency(s);
    const amountMad = convertProfitAmountToMad(amount, currency, exchangeRate);
    const mode = resolveMode(s);
    if (!matchesModeFilter(mode)) continue;

    const keys = getLinkKeys([
      `id:${s.id}`,
      s.paypalOrderId ? `pp:${s.paypalOrderId}` : '',
      s.transactionId ? `tx:${s.transactionId}` : '',
      s.transactionReference ? `ref:${s.transactionReference}` : '',
    ]);
    if (hasAnyKey(seenSetupKeys, keys)) continue;
    registerKeys(seenSetupKeys, keys);

    buckets.setup_service.push({
      id: `setup_service_${s.id}`,
      sourceId: s.id,
      category: 'setup_service',
      categoryLabel: 'أرباح خدمة إعداد منصة جمعيتك نيابة عنك',
      sourceCollection: 'setup_service_requests',
      title: s.tenantName || 'جمعية مستفيدة من خدمة الإعداد',
      subtitle: [s.ownerName, s.tenantCity || s.tenantCountry].filter(Boolean).join(' • '),
      tenantId: s.tenantId,
      tenantName: s.tenantName,
      payerName: s.ownerName,
      payerPhone: s.ownerPhone,
      amount,
      currency,
      amountMad,
      grossAmount: Number(s.grossAmount) > 0 ? round2(Number(s.grossAmount)) : undefined,
      commissionAmount: Number(s.commissionAmount) > 0 ? round2(Number(s.commissionAmount)) : undefined,
      paymentMethod: normStr(s.paymentMethod) || 'paypal',
      paymentMethodLabel: s.paymentMethodLabel || formatPaymentMethodAr(s.paymentMethod),
      reference: s.paypalOrderId || s.transactionId || s.transactionReference || s.id,
      paypalOrderId: s.paypalOrderId,
      transactionId: s.transactionId,
      status: s.paymentStatus,
      statusLabel:
        s.serviceStatus === 'completed'
          ? 'مدفوعة ومكتملة'
          : 'تم التحقق من الدفع',
      mode,
      dateIso: resolveOperationDate(s),
      notes: s.adminNotes || s.notes,
      reviewedBy: s.reviewedBy,
    });
  }

  for (const p of safeTenantPayments) {
    if (!p || !p.id || normLower(p.type) !== 'setup_service') continue;
    if (!isRealizedStatus(p.status, (p as any).paymentStatus)) continue;

    const amount = resolveRetainedAmount(p);
    if (amount <= 0) continue;

    const currency = resolveCurrency(p);
    const amountMad = convertProfitAmountToMad(amount, currency, exchangeRate);
    const mode = resolveMode(p);
    if (!matchesModeFilter(mode)) continue;

    const keys = getLinkKeys([
      `id:${p.id}`,
      p.paypalOrderId ? `pp:${p.paypalOrderId}` : '',
      p.transactionId ? `tx:${p.transactionId}` : '',
      p.transactionReference ? `ref:${p.transactionReference}` : '',
    ]);
    if (hasAnyKey(seenSetupKeys, keys)) continue;
    registerKeys(seenSetupKeys, keys);

    buckets.setup_service.push({
      id: `setup_service_pay_${p.id}`,
      sourceId: p.id,
      category: 'setup_service',
      categoryLabel: 'أرباح خدمة إعداد منصة جمعيتك نيابة عنك',
      sourceCollection: 'tenant_payments',
      title: p.tenantName || 'جمعية مستفيدة من خدمة الإعداد',
      subtitle: [p.ownerName, p.country].filter(Boolean).join(' • '),
      tenantId: p.tenantId,
      tenantName: p.tenantName,
      payerName: p.ownerName,
      payerPhone: p.ownerPhone,
      amount,
      currency,
      amountMad,
      grossAmount: Number(p.grossAmount) > 0 ? round2(Number(p.grossAmount)) : undefined,
      commissionAmount: Number(p.commissionAmount) > 0 ? round2(Number(p.commissionAmount)) : undefined,
      paymentMethod: normStr(p.paymentMethod) || 'paypal',
      paymentMethodLabel: formatPaymentMethodAr(p.paymentMethod),
      reference: p.paypalOrderId || p.transactionId || p.transactionReference || p.id,
      paypalOrderId: p.paypalOrderId,
      transactionId: p.transactionId,
      status: p.status,
      statusLabel: 'مؤكدة',
      mode,
      dateIso: resolveOperationDate(p),
      notes: p.adminNotes || p.notes,
      reviewedBy: p.reviewedBy || p.paymentVerifiedBy,
    });
  }

  // -------------------------------------------------------------------------
  // Summarize per category and compute grand total automatically
  // -------------------------------------------------------------------------
  const grandTotalsByCurrency: Record<string, number> = {};
  let grandTotalMad = 0;

  const rawCategories = CATEGORY_META.map((meta) => {
    const ops = [...buckets[meta.id]].sort(
      (a, b) => new Date(b.dateIso).getTime() - new Date(a.dateIso).getTime()
    );
    const totalsByCurrency: Record<string, number> = {};
    let totalMad = 0;

    for (const op of ops) {
      totalMad = round2(totalMad + op.amountMad);
      addCurrencyTotal(totalsByCurrency, op.currency, op.amount);
      addCurrencyTotal(grandTotalsByCurrency, op.currency, op.amount);
    }

    grandTotalMad = round2(grandTotalMad + totalMad);

    return {
      id: meta.id,
      order: meta.order,
      title: meta.title,
      description: meta.description,
      operationsCount: ops.length,
      totalMad,
      totalsByCurrency,
      sharePercent: 0,
      operations: ops,
    };
  });

  const categories: ProfitCategorySummary[] = rawCategories.map((cat) => ({
    ...cat,
    sharePercent:
      grandTotalMad > 0
        ? Math.round(((cat.totalMad / grandTotalMad) * 100 + Number.EPSILON) * 10) / 10
        : 0,
  }));

  const allOperations = categories
    .flatMap((c) => c.operations)
    .sort((a, b) => new Date(b.dateIso).getTime() - new Date(a.dateIso).getTime());

  return {
    categories,
    allOperations,
    grandTotalMad: round2(grandTotalMad),
    grandTotalsByCurrency,
    totalOperationsCount: allOperations.length,
    activeCategoriesCount: categories.filter((c) => c.operationsCount > 0).length,
    exchangeRate,
    computedAt: new Date().toISOString(),
  };
}
