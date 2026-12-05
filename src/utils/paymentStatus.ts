/**
 * Shared Pure Payment-Status Validator & Financial Inclusion Rules
 * Zero external or browser dependencies — safe for Frontend React, SSR/tsx scripts, and Node API handlers.
 *
 * Core Rule:
 * ONLY contributions/operations that are ACTUALLY PAID, APPROVED, and COMPLETED
 * count toward «إجمالي المساهمات المعتمدة والمكتملة» and collected association funds.
 */

export const UNPAID_STATUS_VALUES = new Set([
  'unpaid',
  'approved', // Legacy platform contribution key mapped to «لم يتم الدفع»
  'not_paid',
  'non_paye',
  'unpaid_historical',
  'لم يتم الدفع',
  'غير مدفوع',
  'غير مدفوعة',
]);

export const UNPAID_PAYMENT_STATUS_VALUES = new Set([
  'unpaid',
  'not_paid',
  'non_paye',
  'unpaid_historical',
  'failed',
  'declined',
  'refunded',
  'reversed',
  'cancelled',
  'canceled',
  'rejected',
  'void',
  'voided',
  'invalid',
  'chargeback',
  'لم يتم الدفع',
  'غير مدفوع',
  'غير مدفوعة',
]);

export const PENDING_STATUS_VALUES = new Set([
  'pending',
  'pending_payment',
  'pending_verification',
  'pending_approval',
  'pending_confirmation',
  'awaiting',
  'awaiting_payment',
  'waiting_payment',
  'waiting',
  'waiting_confirmation',
  'awaiting_verification',
  'under_review',
  'in_review',
  'review',
  'processing',
  'unverified',
  'unconfirmed',
  'not_verified',
  'on_hold',
  'en_attente',
  'draft',
  'incomplete',
  'قيد المراجعة',
  'قيد التحقق',
  'قيد المعالجة',
  'قيد الانتظار',
  'في انتظار الدفع',
  'بانتظار الدفع',
  'بانتظار التحقق',
  'في انتظار التأكيد',
]);

export const REJECTED_STATUS_VALUES = new Set([
  'rejected',
  'cancelled',
  'canceled',
  'declined',
  'refunded',
  'void',
  'voided',
  'invalid',
  'chargeback',
  'ملغي',
  'ملغى',
  'ملغاة',
  'مرفوض',
  'مرفوضة',
  'باطل',
  'باطلة',
]);

export const PAID_COMPLETED_STATUS_VALUES = new Set([
  'completed',
  'paid',
  'confirmed',
  'verified',
  'settled',
  'مكتمل',
  'مكتملة',
  'مدفوع',
  'مدفوعة',
]);

export const EXPENSE_EXCLUDED_STATUSES = new Set([
  'pending',
  'pending_payment',
  'pending_verification',
  'pending_approval',
  'pending_confirmation',
  'awaiting',
  'awaiting_payment',
  'waiting_confirmation',
  'under_review',
  'in_review',
  'review',
  'unverified',
  'unconfirmed',
  'not_verified',
  'en_attente',
  'rejected',
  'incomplete',
  'unpaid',
  'cancelled',
  'canceled',
  'draft',
  'failed',
  'قيد المراجعة',
  'قيد التحقق',
  'مرفوض',
  'مرفوضة',
  'غير مكتمل',
  'غير مكتملة',
  'ملغى',
  'ملغاة',
]);

export const EXPENSE_APPROVED_STATUSES = new Set([
  'approved',
  'completed',
  'paid',
  'confirmed',
  'verified',
  'settled',
  'معتمد',
  'معتمدة',
  'مكتمل',
  'مكتملة',
]);

export type ContributionLikePaymentRecord = {
  status?: string | null;
  paymentStatus?: string | null;
  payment_status?: string | null;
  isPaid?: boolean;
  paid?: boolean;
  isVerified?: boolean;
  isNegative?: boolean;
  amountSign?: '+' | '-' | string;
  amount?: number | string;
  isFinancial?: boolean;
  category?: string | null;
  isDeleted?: boolean;
  isRejected?: boolean;
  isPending?: boolean;
  isApproved?: boolean;
  isCompleted?: boolean;
};

/**
 * Resolves the true payment state of a contribution record strictly from its database payment fields and status.
 * Guarantees that unpaid («لم يتم الدفع» / 'unpaid' / legacy 'approved'), pending/awaiting payment/verification,
 * rejected, negative, or non-paid records are NEVER treated as paid & completed.
 */
export function resolveActualPaymentState(
  record: ContributionLikePaymentRecord | null | undefined,
  isTypeDeleted: boolean = false
): 'completed' | 'pending' | 'unpaid' | 'rejected' {
  if (!record) return 'unpaid';

  const rawStatus = String(record.status ?? '').trim().toLowerCase();
  const rawPaymentStatus = String(record.paymentStatus ?? record.payment_status ?? '').trim().toLowerCase();

  // 1. Explicit rejected/cancelled status (checked first so rejected items never inflate unpaid totals)
  if (
    record.isRejected === true ||
    record.isDeleted === true ||
    REJECTED_STATUS_VALUES.has(rawStatus) ||
    REJECTED_STATUS_VALUES.has(rawPaymentStatus)
  ) {
    return 'rejected';
  }

  // 2. Explicit negative / deduction signs always indicate unpaid («لم يتم الدفع»)
  if (record.isNegative === true || record.amountSign === '-') {
    return 'unpaid';
  }

  // 3. Explicit paymentStatus field takes precedence over generic status when present
  if (rawPaymentStatus) {
    if (UNPAID_PAYMENT_STATUS_VALUES.has(rawPaymentStatus) || rawPaymentStatus === 'approved') {
      return 'unpaid';
    }
    if (PENDING_STATUS_VALUES.has(rawPaymentStatus)) {
      return isTypeDeleted ? 'unpaid' : 'pending';
    }
  }

  // 4. Explicit unpaid status (includes 'unpaid' and legacy 'approved' which means «لم يتم الدفع»)
  if (UNPAID_STATUS_VALUES.has(rawStatus)) {
    return 'unpaid';
  }

  // 5. Pending/empty with deleted contribution type becomes unpaid
  if ((PENDING_STATUS_VALUES.has(rawStatus) || !rawStatus) && isTypeDeleted) {
    return 'unpaid';
  }

  // 6. Pending / awaiting payment / under review / unverified / unapproved flags -> NOT paid yet
  if (
    PENDING_STATUS_VALUES.has(rawStatus) ||
    record.isPending === true ||
    record.isVerified === false ||
    record.isApproved === false ||
    record.isCompleted === false
  ) {
    return 'pending';
  }

  // 7. Explicit boolean non-payment flags prevent any record from counting as paid
  if (record.isPaid === false || record.paid === false) {
    return 'unpaid';
  }

  // 8. Strictly paid & completed ONLY when status is explicitly completed/paid
  //    (or explicit isPaid/paid === true when rawStatus is omitted)
  //    AND paymentStatus (if present) is also explicitly paid/confirmed, with positive amount
  const hasPaidStatus =
    PAID_COMPLETED_STATUS_VALUES.has(rawStatus) ||
    (!rawStatus && (record.isPaid === true || record.paid === true));
  const hasValidPaymentStatus = !rawPaymentStatus || PAID_COMPLETED_STATUS_VALUES.has(rawPaymentStatus);
  const numericAmount = Number(record.amount);

  if (hasPaidStatus && hasValidPaymentStatus && Number.isFinite(numericAmount) && numericAmount > 0) {
    return 'completed';
  }

  return 'pending';
}

/**
 * Checks whether a contribution is strictly paid, financial, approved, and completed.
 */
export function isPaidCompletedContribution(
  record: ContributionLikePaymentRecord | null | undefined,
  isTypeDeleted: boolean = false
): boolean {
  if (!record) return false;
  if (record.isFinancial === false || record.category === 'initiative_idea') return false;
  if (resolveActualPaymentState(record, isTypeDeleted) !== 'completed') return false;
  const amt = Number(record.amount);
  return Number.isFinite(amt) && amt > 0;
}

/**
 * Checks whether a FinancialOperation of type 'income' represents actually collected & verified funds.
 * Excludes pending, awaiting verification, unpaid, rejected, negative, deduction offsets, and unconfirmed records.
 */
export function isPaidIncomeOperation(op: any): boolean {
  if (!op || !op.id || op.type !== 'income') return false;
  if (op.category === 'platform_support' || op.category === 'support') return false;
  if (op.type === 'platform_support' || op.type === 'support') return false;
  if (op.title && (op.title.includes('دعم المنصة') || op.title.includes('دعم وتطوير المنصة'))) return false;
  if (op.isUnpaidContributionDeduction || String(op.id).startsWith('op-unpaid-deduction-')) return false;
  if (op.isNegative === true || op.amountSign === '-') return false;
  if (
    op.isPaid === false ||
    op.paid === false ||
    op.isVerified === false ||
    op.isPending === true ||
    op.isRejected === true ||
    op.isDeleted === true ||
    op.isApproved === false ||
    op.isCompleted === false
  ) {
    return false;
  }

  const rawStatus = String(op.status ?? '').trim().toLowerCase();
  const rawPaymentStatus = String(op.paymentStatus ?? op.payment_status ?? '').trim().toLowerCase();

  if (rawPaymentStatus) {
    if (
      UNPAID_PAYMENT_STATUS_VALUES.has(rawPaymentStatus) ||
      rawPaymentStatus === 'approved' ||
      PENDING_STATUS_VALUES.has(rawPaymentStatus) ||
      REJECTED_STATUS_VALUES.has(rawPaymentStatus) ||
      !PAID_COMPLETED_STATUS_VALUES.has(rawPaymentStatus)
    ) {
      return false;
    }
  }

  if (rawStatus) {
    if (
      UNPAID_STATUS_VALUES.has(rawStatus) ||
      PENDING_STATUS_VALUES.has(rawStatus) ||
      REJECTED_STATUS_VALUES.has(rawStatus) ||
      !PAID_COMPLETED_STATUS_VALUES.has(rawStatus)
    ) {
      return false;
    }
  } else {
    // When status is omitted, require explicit paid confirmation (op.isPaid === true or op.paid === true),
    // except legacy historical bundle seed operations op-inc-1 / op-inc-2.
    const isLegacyInitialIncome = op.id === 'op-inc-1' || op.id === 'op-inc-2';
    const hasExplicitPaidConfirm =
      op.isPaid === true ||
      op.paid === true ||
      (rawPaymentStatus !== '' && PAID_COMPLETED_STATUS_VALUES.has(rawPaymentStatus));
    if (!isLegacyInitialIncome && !hasExplicitPaidConfirm) {
      return false;
    }
  }

  const amt = Number(op.amount);
  return Number.isFinite(amt) && amt > 0;
}

/**
 * Checks whether a FinancialOperation of type 'expense' represents an approved & completed actual expense.
 */
export function isApprovedExpenseOperation(op: any): boolean {
  if (!op || !op.id || op.type !== 'expense') return false;
  if (op.category === 'platform_support' || op.category === 'support') return false;
  if (op.title && (op.title.includes('دعم المنصة') || op.title.includes('دعم وتطوير المنصة'))) return false;
  if (op.isUnpaidContributionDeduction || String(op.id).startsWith('op-unpaid-deduction-')) return false;

  const rawStatus = String(op.status ?? '').trim().toLowerCase();
  if (rawStatus) {
    if (EXPENSE_EXCLUDED_STATUSES.has(rawStatus) || !EXPENSE_APPROVED_STATUSES.has(rawStatus)) {
      return false;
    }
  }

  if (
    op.isDeleted === true ||
    op.isRejected === true ||
    op.isPending === true ||
    op.isApproved === false ||
    op.isCompleted === false
  ) {
    return false;
  }

  const amt = Number(op.amount);
  return Number.isFinite(amt) && amt > 0;
}
