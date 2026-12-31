/**
 * SYOMAX Buyer-Paid +3.6% Service Commission Engine (PayPal & Credit Card Gateways Only)
 *
 * Canonical Formula (Buyer-Paid Additive Markup):
 *   Final Amount (grossAmount) = Original Amount + (Original Amount * 3.6%)
 *   Commission Amount          = round2(Original Amount * 0.036)
 *   Net Retained (netAmount)   = Original Amount (no deduction from base amount)
 *
 * Rules:
 * 1. Fixed +3.6% service commission is automatically ADDED on top of the original amount
 *    when paying via PayPal or Credit/Bank Card across all platform sections.
 * 2. Never applied to Bank Transfers (Attijariwafa / CIH), Cash Plus, or cash/offline methods.
 * 3. Never counted on failed, cancelled, rejected, pending, or refunded payments.
 */

export const SERVICE_COMMISSION_RATE_PERCENT = 3.6;
export const SERVICE_COMMISSION_RATE = 0.036;

export type CommissionGatewayMethod = 'paypal' | 'card' | 'excluded';

export type CommissionLifecycleStatus =
  | 'active'
  | 'pending'
  | 'excluded_method'
  | 'excluded_failed'
  | 'excluded_refunded';

export type CommissionPurpose =
  | 'platform_support'
  | 'activation'
  | 'renewal'
  | 'ad_campaign'
  | 'setup_service';

export interface CommissionBreakdownResult {
  isEligibleMethod: boolean;
  gatewayMethod: CommissionGatewayMethod;
  isCountable: boolean;
  commissionApplied: boolean;
  commissionStatus: CommissionLifecycleStatus;
  originalAmount: number;
  grossAmount: number;
  currency: string;
  commissionRate: number;
  commissionAmount: number;
  netAmount: number;
  originalCommissionAmount: number;
  originalNetAmount: number;
  paidOriginalAmount?: number;
  paidGrossAmount?: number;
  paidCurrency?: string;
  paidCommissionAmount?: number;
  paidNetAmount?: number;
  originalPaidCommissionAmount?: number;
  originalPaidNetAmount?: number;
}

export interface GatewayMarkupComputationResult {
  isEligibleMethod: boolean;
  gatewayMethod: CommissionGatewayMethod;
  commissionRate: number;
  originalAmount: number;
  commissionAmount: number;
  finalAmount: number;
  originalCurrency: string;
  targetCurrency: string;
  paidOriginalAmount: number;
  paidCommissionAmount: number;
  paidFinalAmount: number;
}

export function roundCommissionCurrency(value: unknown): number {
  const num = Number(value);
  if (!Number.isFinite(num) || num <= 0) return 0;
  return Math.round((num + Number.EPSILON) * 100) / 100;
}

export function normalizeGatewayMethodKey(method?: string | null): CommissionGatewayMethod {
  const raw = String(method || '')
    .trim()
    .toLowerCase();

  if (!raw) return 'excluded';

  // Explicitly exclude Bank Transfers & Cash Plus immediately
  if (
    raw === 'bank_transfer' ||
    raw === 'bank_transfer_cih' ||
    raw === 'cash_plus' ||
    raw === 'cash' ||
    raw === 'check' ||
    raw.includes('attijari') ||
    raw.includes('cih') ||
    raw.includes('cash plus') ||
    raw.includes('cashplus') ||
    raw.includes('تحويل بنكي') ||
    raw.includes('التجاري') ||
    raw.includes('سياش') ||
    raw.includes('كاش بلوس')
  ) {
    return 'excluded';
  }

  // Credit / Debit Card variants
  if (
    raw === 'card' ||
    raw === 'credit_card' ||
    raw === 'debit_card' ||
    raw === 'بطاقة بنكية' ||
    raw === 'بطاقة بنكية (paypal)' ||
    raw === 'بطاقة بنكية عبر paypal' ||
    raw.includes('credit_card') ||
    raw.includes('card via paypal') ||
    raw.includes('بطاقة بنكية') ||
    raw.includes('البطاقة البنكية')
  ) {
    return 'card';
  }

  // PayPal Wallet / Automated Gateway variants
  if (
    raw === 'paypal' ||
    raw === 'paypal_api' ||
    raw === 'paypal automated gateway' ||
    raw.includes('paypal')
  ) {
    return 'paypal';
  }

  return 'excluded';
}

export function isCommissionEligiblePaymentMethod(method?: string | null): boolean {
  return normalizeGatewayMethodKey(method) !== 'excluded';
}

const EXCLUDED_REFUND_STATUSES = new Set([
  'refunded',
  'partially_refunded',
  'reversed',
  'chargeback',
  'مسترجع',
  'مسترد',
  'مرتجع',
]);

const EXCLUDED_FAILURE_STATUSES = new Set([
  'failed',
  'fail',
  'cancelled',
  'canceled',
  'rejected',
  'denied',
  'voided',
  'expired',
  'tamper_rejected',
  'مرفوض',
  'ملغى',
  'ملغي',
  'فشل',
  'فاشل',
]);

const PENDING_STATUSES = new Set([
  'pending',
  'pending_review',
  'pending_verification',
  'pending_payment',
  'paid_pending_review',
  'under_review',
  'correction_requested',
  'unpaid',
  'created',
  'قيد المراجعة',
]);

const COUNTABLE_CONFIRMED_STATUSES = new Set([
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

export function classifyTransactionExclusion(
  status?: string | null,
  paymentStatus?: string | null
): 'confirmed' | 'refunded' | 'failed' | 'pending' {
  const s1 = String(status || '').trim().toLowerCase();
  const s2 = String(paymentStatus || '').trim().toLowerCase();

  if (EXCLUDED_REFUND_STATUSES.has(s1) || EXCLUDED_REFUND_STATUSES.has(s2)) {
    return 'refunded';
  }
  if (EXCLUDED_FAILURE_STATUSES.has(s1) || EXCLUDED_FAILURE_STATUSES.has(s2)) {
    return 'failed';
  }
  if (PENDING_STATUSES.has(s1) || PENDING_STATUSES.has(s2)) {
    return 'pending';
  }
  if (
    COUNTABLE_CONFIRMED_STATUSES.has(s1) ||
    (!s1 && COUNTABLE_CONFIRMED_STATUSES.has(s2)) ||
    (s2 && COUNTABLE_CONFIRMED_STATUSES.has(s2))
  ) {
    return 'confirmed';
  }
  return 'pending';
}

export function isCommissionCountableStatus(
  status?: string | null,
  paymentStatus?: string | null
): boolean {
  return classifyTransactionExclusion(status, paymentStatus) === 'confirmed';
}

/**
 * Computes exact buyer-paid +3.6% additive amounts for online gateways (PayPal / Bank Card),
 * including optional currency conversion (e.g., MAD -> USD/EUR) where the 3.6% surcharge
 * is applied cleanly so the gateway receives Original + 3.6% Commission.
 */
export function computeGatewayMarkupAmounts(params: {
  originalAmount: number;
  originalCurrency?: string;
  targetCurrency?: string;
  exchangeRate?: number;
  paymentMethod?: string | null;
}): GatewayMarkupComputationResult {
  const originalCurrency = String(params.originalCurrency || 'MAD').trim().toUpperCase() || 'MAD';
  const targetCurrency = String(params.targetCurrency || originalCurrency).trim().toUpperCase() || originalCurrency;
  const gatewayMethod = normalizeGatewayMethodKey(params.paymentMethod);
  const isEligibleMethod = gatewayMethod !== 'excluded';
  const originalAmount = roundCommissionCurrency(params.originalAmount);
  const safeRate =
    Number(params.exchangeRate) > 0 && Number.isFinite(Number(params.exchangeRate))
      ? Number(params.exchangeRate)
      : 10;

  const commissionRate = isEligibleMethod ? SERVICE_COMMISSION_RATE_PERCENT : 0;
  const commissionAmount = isEligibleMethod
    ? roundCommissionCurrency(originalAmount * SERVICE_COMMISSION_RATE)
    : 0;
  const finalAmount = roundCommissionCurrency(originalAmount + commissionAmount);

  let paidOriginalAmount = originalAmount;
  if (originalCurrency !== targetCurrency) {
    if (originalCurrency === 'MAD' && (targetCurrency === 'USD' || targetCurrency === 'EUR')) {
      paidOriginalAmount = roundCommissionCurrency(originalAmount / safeRate);
    } else if ((originalCurrency === 'USD' || originalCurrency === 'EUR') && targetCurrency === 'MAD') {
      paidOriginalAmount = roundCommissionCurrency(originalAmount * safeRate);
    }
  }

  const paidCommissionAmount = isEligibleMethod
    ? roundCommissionCurrency(paidOriginalAmount * SERVICE_COMMISSION_RATE)
    : 0;
  const paidFinalAmount = roundCommissionCurrency(paidOriginalAmount + paidCommissionAmount);

  return {
    isEligibleMethod,
    gatewayMethod,
    commissionRate,
    originalAmount,
    commissionAmount,
    finalAmount,
    originalCurrency,
    targetCurrency,
    paidOriginalAmount,
    paidCommissionAmount,
    paidFinalAmount,
  };
}

function resolveOriginalAndPaidInputs(params: {
  originalAmount?: number;
  grossAmount?: number;
  amount?: number;
  paidOriginalAmount?: number;
  paidGrossAmount?: number;
  isEligibleMethod: boolean;
}) {
  const orig = roundCommissionCurrency(
    params.originalAmount !== undefined && Number(params.originalAmount) > 0
      ? params.originalAmount
      : params.amount !== undefined && Number(params.amount) > 0
      ? params.amount
      : params.grossAmount
  );

  const rawCommission = params.isEligibleMethod
    ? roundCommissionCurrency(orig * SERVICE_COMMISSION_RATE)
    : 0;
  const rawGross = roundCommissionCurrency(orig + rawCommission);

  const hasPaidOrig =
    params.paidOriginalAmount !== undefined &&
    params.paidOriginalAmount !== null &&
    Number.isFinite(Number(params.paidOriginalAmount)) &&
    Number(params.paidOriginalAmount) > 0;

  const hasPaidGross =
    params.paidGrossAmount !== undefined &&
    params.paidGrossAmount !== null &&
    Number.isFinite(Number(params.paidGrossAmount)) &&
    Number(params.paidGrossAmount) > 0;

  const hasPaid = hasPaidOrig || hasPaidGross;

  let paidOriginal: number | undefined;
  let rawPaidCommission: number | undefined;
  let paidGross: number | undefined;

  if (hasPaid) {
    if (hasPaidOrig) {
      paidOriginal = roundCommissionCurrency(params.paidOriginalAmount);
      rawPaidCommission = params.isEligibleMethod
        ? roundCommissionCurrency(paidOriginal * SERVICE_COMMISSION_RATE)
        : 0;
      const computedGross = roundCommissionCurrency(paidOriginal + rawPaidCommission);
      paidGross = hasPaidGross
        ? params.isEligibleMethod && Number(params.paidGrossAmount) > paidOriginal
          ? roundCommissionCurrency(params.paidGrossAmount)
          : computedGross
        : computedGross;
    } else if (hasPaidGross) {
      // Only paidGrossAmount provided without paidOriginalAmount: treat it as pre-markup equivalent base
      paidOriginal = roundCommissionCurrency(params.paidGrossAmount);
      rawPaidCommission = params.isEligibleMethod
        ? roundCommissionCurrency(paidOriginal * SERVICE_COMMISSION_RATE)
        : 0;
      paidGross = roundCommissionCurrency(paidOriginal + rawPaidCommission);
    }
  }

  return {
    orig,
    rawCommission,
    rawGross,
    hasPaid,
    paidOriginal,
    rawPaidCommission,
    paidGross,
  };
}

/**
 * Computes pre-checkout / preview +3.6% buyer-paid service commission figures BEFORE payment capture.
 */
export function previewOnlineGatewayCommission(params: {
  originalAmount?: number;
  grossAmount?: number;
  amount?: number;
  currency?: string;
  paymentMethod?: string | null;
  paidOriginalAmount?: number;
  paidGrossAmount?: number;
  paidCurrency?: string;
}): CommissionBreakdownResult {
  const currency = String(params.currency || 'MAD').trim().toUpperCase() || 'MAD';
  const gatewayMethod = normalizeGatewayMethodKey(params.paymentMethod);
  const isEligibleMethod = gatewayMethod !== 'excluded';

  const {
    orig,
    rawCommission,
    rawGross,
    hasPaid,
    paidOriginal,
    rawPaidCommission,
    paidGross,
  } = resolveOriginalAndPaidInputs({
    originalAmount: params.originalAmount,
    grossAmount: params.grossAmount,
    amount: params.amount,
    paidOriginalAmount: params.paidOriginalAmount,
    paidGrossAmount: params.paidGrossAmount,
    isEligibleMethod,
  });

  const commissionRate = isEligibleMethod ? SERVICE_COMMISSION_RATE_PERCENT : 0;

  return {
    isEligibleMethod,
    gatewayMethod,
    isCountable: false,
    commissionApplied: isEligibleMethod && rawCommission > 0,
    commissionStatus: isEligibleMethod ? 'pending' : 'excluded_method',
    originalAmount: orig,
    grossAmount: rawGross,
    currency,
    commissionRate,
    commissionAmount: rawCommission,
    netAmount: orig,
    originalCommissionAmount: rawCommission,
    originalNetAmount: orig,
    ...(hasPaid
      ? {
          paidOriginalAmount: paidOriginal,
          paidGrossAmount: paidGross,
          paidCurrency: String(params.paidCurrency || currency).trim().toUpperCase(),
          paidCommissionAmount: rawPaidCommission,
          paidNetAmount: paidOriginal,
          originalPaidCommissionAmount: rawPaidCommission,
          originalPaidNetAmount: paidOriginal,
        }
      : {}),
  };
}

/**
 * Authoritative commission calculation for persisted records & revenue reporting.
 * Ensures:
 * - PayPal & Credit Card confirmed payments -> +3.6% buyer-paid surcharge on top of originalAmount.
 *   grossAmount = originalAmount + commissionAmount, netAmount = originalAmount (0 deduction).
 * - Bank transfers / Cash Plus -> 0% commission, grossAmount === netAmount === originalAmount.
 * - Failed / Cancelled / Pending / Refunded -> countable commissionAmount = 0.
 */
export function calculatePaymentCommission(params: {
  originalAmount?: number;
  grossAmount?: number;
  amount?: number;
  currency?: string;
  paymentMethod?: string | null;
  status?: string | null;
  paymentStatus?: string | null;
  paidOriginalAmount?: number;
  paidGrossAmount?: number;
  paidCurrency?: string;
}): CommissionBreakdownResult {
  const currency = String(params.currency || 'MAD').trim().toUpperCase() || 'MAD';
  const gatewayMethod = normalizeGatewayMethodKey(params.paymentMethod);
  const isEligibleMethod = gatewayMethod !== 'excluded';
  const state = classifyTransactionExclusion(params.status, params.paymentStatus);

  const {
    orig,
    rawCommission,
    rawGross,
    hasPaid,
    paidOriginal,
    rawPaidCommission,
    paidGross,
  } = resolveOriginalAndPaidInputs({
    originalAmount: params.originalAmount,
    grossAmount: params.grossAmount,
    amount: params.amount,
    paidOriginalAmount: params.paidOriginalAmount,
    paidGrossAmount: params.paidGrossAmount,
    isEligibleMethod,
  });

  const paidCurrency = hasPaid
    ? String(params.paidCurrency || currency).trim().toUpperCase()
    : undefined;

  if (!isEligibleMethod) {
    return {
      isEligibleMethod: false,
      gatewayMethod: 'excluded',
      isCountable: false,
      commissionApplied: false,
      commissionStatus: 'excluded_method',
      originalAmount: orig,
      grossAmount: orig,
      currency,
      commissionRate: 0,
      commissionAmount: 0,
      netAmount: orig,
      originalCommissionAmount: 0,
      originalNetAmount: orig,
      ...(hasPaid
        ? {
            paidOriginalAmount: paidOriginal,
            paidGrossAmount: paidOriginal,
            paidCurrency,
            paidCommissionAmount: 0,
            paidNetAmount: paidOriginal,
            originalPaidCommissionAmount: 0,
            originalPaidNetAmount: paidOriginal,
          }
        : {}),
    };
  }

  if (state === 'refunded') {
    return {
      isEligibleMethod: true,
      gatewayMethod,
      isCountable: false,
      commissionApplied: false,
      commissionStatus: 'excluded_refunded',
      originalAmount: orig,
      grossAmount: rawGross,
      currency,
      commissionRate: SERVICE_COMMISSION_RATE_PERCENT,
      commissionAmount: 0,
      netAmount: 0,
      originalCommissionAmount: rawCommission,
      originalNetAmount: orig,
      ...(hasPaid
        ? {
            paidOriginalAmount: paidOriginal,
            paidGrossAmount: paidGross,
            paidCurrency,
            paidCommissionAmount: 0,
            paidNetAmount: 0,
            originalPaidCommissionAmount: rawPaidCommission,
            originalPaidNetAmount: paidOriginal,
          }
        : {}),
    };
  }

  if (state === 'failed') {
    return {
      isEligibleMethod: true,
      gatewayMethod,
      isCountable: false,
      commissionApplied: false,
      commissionStatus: 'excluded_failed',
      originalAmount: orig,
      grossAmount: rawGross,
      currency,
      commissionRate: 0,
      commissionAmount: 0,
      netAmount: 0,
      originalCommissionAmount: rawCommission,
      originalNetAmount: orig,
      ...(hasPaid
        ? {
            paidOriginalAmount: paidOriginal,
            paidGrossAmount: paidGross,
            paidCurrency,
            paidCommissionAmount: 0,
            paidNetAmount: 0,
            originalPaidCommissionAmount: rawPaidCommission,
            originalPaidNetAmount: paidOriginal,
          }
        : {}),
    };
  }

  if (state === 'pending') {
    return {
      isEligibleMethod: true,
      gatewayMethod,
      isCountable: false,
      commissionApplied: false,
      commissionStatus: 'pending',
      originalAmount: orig,
      grossAmount: rawGross,
      currency,
      commissionRate: SERVICE_COMMISSION_RATE_PERCENT,
      commissionAmount: 0,
      netAmount: orig,
      originalCommissionAmount: rawCommission,
      originalNetAmount: orig,
      ...(hasPaid
        ? {
            paidOriginalAmount: paidOriginal,
            paidGrossAmount: paidGross,
            paidCurrency,
            paidCommissionAmount: 0,
            paidNetAmount: paidOriginal,
            originalPaidCommissionAmount: rawPaidCommission,
            originalPaidNetAmount: paidOriginal,
          }
        : {}),
    };
  }

  // Confirmed online payment via PayPal or Credit Card -> +3.6% active buyer-paid commission
  return {
    isEligibleMethod: true,
    gatewayMethod,
    isCountable: true,
    commissionApplied: true,
    commissionStatus: 'active',
    originalAmount: orig,
    grossAmount: rawGross,
    currency,
    commissionRate: SERVICE_COMMISSION_RATE_PERCENT,
    commissionAmount: rawCommission,
    netAmount: orig,
    originalCommissionAmount: rawCommission,
    originalNetAmount: orig,
    ...(hasPaid
      ? {
          paidOriginalAmount: paidOriginal,
          paidGrossAmount: paidGross,
          paidCurrency,
          paidCommissionAmount: rawPaidCommission,
          paidNetAmount: paidOriginal,
          originalPaidCommissionAmount: rawPaidCommission,
          originalPaidNetAmount: paidOriginal,
        }
      : {}),
  };
}

export function getCommissionPurposeLabelAr(purpose?: string): string {
  switch (purpose) {
    case 'platform_support':
      return 'دعم المنصة';
    case 'activation':
      return 'تفعيل اشتراك الجمعية';
    case 'renewal':
      return 'تجديد اشتراك الجمعية';
    case 'ad_campaign':
      return 'حملة إعلانية';
    case 'setup_service':
      return 'خدمة إعداد المنصة';
    default:
      return 'عملية دفع إلكتروني';
  }
}

export function formatCommissionMoney(amount: number, currency = 'MAD'): string {
  const num = roundCommissionCurrency(amount);
  const curr = String(currency || 'MAD').toUpperCase();
  const formatted = Number.isInteger(num) ? `${num}` : num.toFixed(2);
  if (curr === 'MAD') return `${formatted} د.م`;
  if (curr === 'USD') return `$${formatted}`;
  if (curr === 'EUR') return `${formatted} €`;
  return `${formatted} ${curr}`;
}
