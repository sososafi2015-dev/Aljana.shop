import type { ActivityItem, FinancialOperation } from '../types';

export interface ActivityExpenseReconciliationResult {
  activities: ActivityItem[];
  didChange: boolean;
  didRecoverFromOperations: boolean;
}

function parseFiniteTimestampMs(val: unknown): number {
  if (!val) return 0;
  if (typeof val === 'number') return Number.isFinite(val) ? val : 0;
  if (typeof val === 'string') {
    const parsed = Date.parse(val);
    return Number.isFinite(parsed) ? parsed : 0;
  }
  if (val instanceof Date) {
    const ms = val.getTime();
    return Number.isFinite(ms) ? ms : 0;
  }
  if (typeof (val as any)?.toMillis === 'function') {
    const ms = (val as any).toMillis();
    return Number.isFinite(ms) ? ms : 0;
  }
  return 0;
}

function getOperationTimestampMs(op: FinancialOperation): number {
  const revisions = Array.isArray(op.revisions) ? op.revisions : [];
  const latestRevTs =
    revisions.length > 0 ? parseFiniteTimestampMs(revisions[revisions.length - 1]?.timestamp) : 0;
  return Math.max(
    parseFiniteTimestampMs(op.updatedAt),
    parseFiniteTimestampMs((op as any)._updatedAt),
    parseFiniteTimestampMs(op.createdAt),
    latestRevTs
  );
}

function getActivityTimestampMs(act: ActivityItem): number {
  return Math.max(
    parseFiniteTimestampMs(act.updatedAt),
    parseFiniteTimestampMs(act._updatedAt),
    parseFiniteTimestampMs((act as any).createdAt)
  );
}

function isValidExpenseOperation(op: FinancialOperation, cleanTenant?: string): boolean {
  if (!op || typeof op !== 'object' || !op.id) return false;
  if (op.type !== 'expense') return false;
  if (op.isUnpaidContributionDeduction) return false;
  if (String(op.id).startsWith('op-unpaid-deduction-')) return false;
  if (cleanTenant && op.tenantId && op.tenantId !== cleanTenant) return false;
  return true;
}

/**
 * Pure, idempotent reconciler that recovers and synchronizes charity activity expenses
 * from the association's authoritative Firebase/backend financial expense operations.
 *
 * Rules:
 * - Never invents values or defaults; only uses actual expense amounts stored in `operations`.
 * - Scopes strictly within the same `tenantId` to preserve accounting isolation.
 * - Does not mutate `updatedAt` so React effects remain idempotent.
 */
export function reconcileActivityExpensesWithOperations(
  activities: ActivityItem[],
  operations: FinancialOperation[],
  tenantId?: string
): ActivityExpenseReconciliationResult {
  if (!Array.isArray(activities) || activities.length === 0) {
    return { activities: Array.isArray(activities) ? activities : [], didChange: false, didRecoverFromOperations: false };
  }
  if (!Array.isArray(operations) || operations.length === 0) {
    return { activities, didChange: false, didRecoverFromOperations: false };
  }

  const cleanTenant =
    tenantId && tenantId.trim() && tenantId !== 'portal' ? tenantId.trim() : undefined;

  const expenseOps = operations.filter((op) => isValidExpenseOperation(op, cleanTenant));
  if (expenseOps.length === 0) {
    return { activities, didChange: false, didRecoverFromOperations: false };
  }

  const opById = new Map<string, FinancialOperation>();
  for (const op of expenseOps) {
    opById.set(op.id, op);
  }

  const claimedOpIds = new Set<string>();
  for (const act of activities) {
    if (act && act.financialOperationId && opById.has(act.financialOperationId)) {
      claimedOpIds.add(act.financialOperationId);
    }
  }

  let didChange = false;
  let didRecoverFromOperations = false;

  // Pass 1: Reconcile activities already linked via `financialOperationId`
  const afterPass1 = activities.map((act) => {
    if (!act || typeof act !== 'object') return act;
    if (!act.financialOperationId) return act;

    const linkedOp = opById.get(act.financialOperationId);
    if (!linkedOp) return act;

    const currentSpent = Number(act.spentAmount) || 0;
    const opAmount = Number(linkedOp.amount) || 0;

    if (currentSpent <= 0 && !act.spentAmountZeroExplicit && opAmount > 0) {
      didChange = true;
      didRecoverFromOperations = true;
      return {
        ...act,
        spentAmount: opAmount,
      };
    }

    const opTs = getOperationTimestampMs(linkedOp);
    const actTs = getActivityTimestampMs(act);
    if (opTs > actTs + 1000 && opAmount !== currentSpent) {
      didChange = true;
      return {
        ...act,
        spentAmount: opAmount,
        spentAmountZeroExplicit: opAmount === 0 ? true : false,
      };
    }

    return act;
  });

  // Pass 2: Recover & link unlinked zero-amount activities via unambiguous 1-to-1 (category + date) match
  const finalActivities = afterPass1.map((act) => {
    if (!act || typeof act !== 'object') return act;
    if (act.financialOperationId) return act;

    const currentSpent = Number(act.spentAmount) || 0;
    if (currentSpent > 0 || act.spentAmountZeroExplicit) return act;

    const matches = expenseOps.filter(
      (op) =>
        !claimedOpIds.has(op.id) &&
        (Number(op.amount) || 0) > 0 &&
        op.category === act.category &&
        op.date === act.date
    );

    if (matches.length === 1) {
      const matchedOp = matches[0];
      const matchedAmount = Number(matchedOp.amount) || 0;
      claimedOpIds.add(matchedOp.id);
      didChange = true;
      didRecoverFromOperations = true;
      return {
        ...act,
        spentAmount: matchedAmount,
        financialOperationId: matchedOp.id,
      };
    }

    return act;
  });

  return {
    activities: didChange ? finalActivities : activities,
    didChange,
    didRecoverFromOperations,
  };
}
