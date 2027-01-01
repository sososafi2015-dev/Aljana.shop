export type PaymentPurpose =
  | 'platform_support'
  | 'activation'
  | 'renewal'
  | 'ad_campaign'
  | 'setup_service';

export interface PrePaymentStateSnapshot {
  version: 1;
  createdAt: number;
  originPath: string;
  activeTenantId: string | null;
  activePublicPage: string | null;
  isDonationsPageOpenInPortal: boolean;
  returnToDonations: boolean;
  activeTab: string;
  activeAdminTab: string | null;
  isMasterAdminOpen: boolean;
  scrollY: number;
  purpose: PaymentPurpose;
  paymentMethod: string;
  tenantId?: string;
  serverOrderToken?: string;
  orderId?: string;
  draftData?: Record<string, any>;
}

export interface CompletedPaymentRecord {
  orderId: string;
  transactionId: string;
  serverOrderToken?: string;
  purpose: string;
  paymentMethod: string;
  originalAmount?: number;
  grossAmount?: number;
  amount?: number;
  currency?: string;
  commissionRate?: number;
  commissionAmount?: number;
  netAmount?: number;
  paidOriginalAmount?: number;
  paidGrossAmount?: number;
  paidCommissionAmount?: number;
  paidNetAmount?: number;
  paidCurrency?: string;
  verifiedByPayPal: boolean;
  message: string;
  returnPath: string;
  completedAt: number;
  record?: any;
  tenant?: any;
  adRequest?: any;
  setupRequest?: any;
}

export const SYOMAX_RESTORE_ADMIN_TAB_EVENT = 'syomax:restore-admin-tab';
export const SYOMAX_PAYMENT_VERIFIED_RETURN_EVENT = 'syomax:payment-verified-return';
export const SYOMAX_OPEN_CONFIRMATION_PAGE_EVENT = 'syomax:open-confirmation-page';
export const PAYMENT_CONFIRMATION_ROUTE_PATH = '/payment-confirmation';

export function isPaymentConfirmationPath(pathname?: string | null): boolean {
  const clean = String(pathname || '').trim().toLowerCase().replace(/\/+$/, '');
  return (
    clean === '/payment-confirmation' ||
    clean === '/payment-success' ||
    clean === '/payment-thank-you'
  );
}

export function openVerifiedPaymentConfirmationPage(
  payment: CompletedPaymentRecord,
  options?: {
    onAfterReturn?: () => void;
    extraNote?: string;
  }
): void {
  if (typeof window === 'undefined' || !payment || !payment.verifiedByPayPal) return;
  try {
    markOrderCompletedClient(payment);
  } catch {
    // ignore storage quota errors
  }
  window.dispatchEvent(
    new CustomEvent(SYOMAX_OPEN_CONFIRMATION_PAGE_EVENT, {
      detail: {
        payment,
        onAfterReturn: options?.onAfterReturn,
        extraNote: options?.extraNote,
      },
    })
  );
}

const PRE_PAYMENT_SNAPSHOT_KEY = 'syomax_pre_payment_snapshot_v1';
const COMPLETED_ORDERS_KEY = 'syomax_completed_paypal_orders_v1';
const TENANT_ADMIN_TAB_KEY_PREFIX = 'syomax_current_admin_tab_';
const PORTAL_UI_STATE_KEY = 'syomax_portal_ui_state_v1';
const CREATE_AD_DRAFT_KEY_PREFIX = 'syomax_create_ad_draft_';
const APP_NAV_SNAPSHOT_KEY = 'syomax_current_nav_context_v1';
const SNAPSHOT_TTL_MS = 2 * 60 * 60 * 1000; // 2 hours

// In-memory single-flight lock preventing simultaneous double captures or double verify-return calls
const inFlightOrderIds = new Set<string>();

export function acquireOrderProcessingLock(orderId?: string | null): boolean {
  const clean = String(orderId || '').trim();
  if (!clean) return true;
  if (inFlightOrderIds.has(clean)) return false;
  inFlightOrderIds.add(clean);
  return true;
}

export function releaseOrderProcessingLock(orderId?: string | null): void {
  const clean = String(orderId || '').trim();
  if (!clean) return;
  inFlightOrderIds.delete(clean);
}

/**
 * Strictly ensures any redirect path stays on the same origin and rejects open-redirect payloads.
 */
export function sanitizeInternalReturnPath(rawPath?: string | null): string {
  if (typeof rawPath !== 'string') return '/';
  const trimmed = rawPath.trim();
  if (!trimmed) return '/';
  if (!trimmed.startsWith('/') || trimmed.startsWith('//') || trimmed.includes('\\')) {
    return '/';
  }
  try {
    const parsed = new URL(trimmed, 'http://localhost');
    if (parsed.origin !== 'http://localhost') return '/';
    if (isPaymentConfirmationPath(parsed.pathname)) {
      return '/';
    }
    parsed.searchParams.delete('syomax_paypal_return');
    parsed.searchParams.delete('syomax_paypal_cancel');
    parsed.searchParams.delete('token');
    parsed.searchParams.delete('PayerID');
    parsed.searchParams.delete('srv_tok');
    parsed.searchParams.delete('tx');
    parsed.searchParams.delete('st');
    parsed.searchParams.delete('amt');
    parsed.searchParams.delete('cc');
    parsed.searchParams.delete('cm');
    parsed.searchParams.delete('orderId');
    const qs = parsed.searchParams.toString();
    return `${parsed.pathname}${qs ? `?${qs}` : ''}${parsed.hash || ''}` || '/';
  } catch {
    return '/';
  }
}

export function getCurrentSafeInternalPath(): string {
  if (typeof window === 'undefined') return '/';
  return sanitizeInternalReturnPath(
    `${window.location.pathname}${window.location.search}${window.location.hash}`
  );
}

export function stripPaymentReturnParamsFromUrl(): void {
  if (typeof window === 'undefined') return;
  try {
    const url = new URL(window.location.href);
    const hadParams =
      url.searchParams.has('syomax_paypal_return') ||
      url.searchParams.has('syomax_paypal_cancel') ||
      url.searchParams.has('token') ||
      url.searchParams.has('PayerID') ||
      url.searchParams.has('srv_tok') ||
      url.searchParams.has('tx') ||
      url.searchParams.has('st') ||
      url.searchParams.has('amt') ||
      url.searchParams.has('cc') ||
      url.searchParams.has('cm') ||
      url.searchParams.has('orderId');
    if (!hadParams) return;
    url.searchParams.delete('syomax_paypal_return');
    url.searchParams.delete('syomax_paypal_cancel');
    url.searchParams.delete('token');
    url.searchParams.delete('PayerID');
    url.searchParams.delete('srv_tok');
    url.searchParams.delete('tx');
    url.searchParams.delete('st');
    url.searchParams.delete('amt');
    url.searchParams.delete('cc');
    url.searchParams.delete('cm');
    url.searchParams.delete('orderId');
    const qs = url.searchParams.toString();
    const cleaned = `${url.pathname}${qs ? `?${qs}` : ''}${url.hash || ''}` || '/';
    window.history.replaceState(window.history.state, '', cleaned);
  } catch {
    // ignore URL errors
  }
}

export function saveCurrentAppNavContext(ctx: {
  activeTenantId: string | null;
  activePublicPage: string | null;
  isDonationsPageOpenInPortal: boolean;
  returnToDonations: boolean;
  activeTab: string;
  isMasterAdminOpen: boolean;
}): void {
  if (typeof window === 'undefined') return;
  try {
    sessionStorage.setItem(APP_NAV_SNAPSHOT_KEY, JSON.stringify(ctx));
  } catch {
    // ignore storage quota errors
  }
}

export function loadCurrentAppNavContext(): {
  activeTenantId: string | null;
  activePublicPage: string | null;
  isDonationsPageOpenInPortal: boolean;
  returnToDonations: boolean;
  activeTab: string;
  isMasterAdminOpen: boolean;
} | null {
  if (typeof window === 'undefined') return null;
  try {
    const raw = sessionStorage.getItem(APP_NAV_SNAPSHOT_KEY);
    if (!raw) return null;
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

export function saveTenantAdminTabState(tenantId: string, adminTab: string): void {
  if (typeof window === 'undefined' || !tenantId || !adminTab) return;
  try {
    sessionStorage.setItem(`${TENANT_ADMIN_TAB_KEY_PREFIX}${tenantId}`, adminTab);
    localStorage.setItem(`${TENANT_ADMIN_TAB_KEY_PREFIX}${tenantId}`, adminTab);
  } catch {
    // ignore storage errors
  }
}

export function loadTenantAdminTabState(tenantId?: string | null): string | null {
  if (typeof window === 'undefined' || !tenantId) return null;
  try {
    return (
      sessionStorage.getItem(`${TENANT_ADMIN_TAB_KEY_PREFIX}${tenantId}`) ||
      localStorage.getItem(`${TENANT_ADMIN_TAB_KEY_PREFIX}${tenantId}`)
    );
  } catch {
    return null;
  }
}

export function savePortalUiState(state: {
  isDonationsPageOpen?: boolean;
  searchQuery?: string;
  cityFilter?: string;
  categoryFilter?: string;
}): void {
  if (typeof window === 'undefined') return;
  try {
    sessionStorage.setItem(PORTAL_UI_STATE_KEY, JSON.stringify(state));
  } catch {
    // ignore storage errors
  }
}

export function loadPortalUiState(): {
  isDonationsPageOpen?: boolean;
  searchQuery?: string;
  cityFilter?: string;
  categoryFilter?: string;
} | null {
  if (typeof window === 'undefined') return null;
  try {
    const raw = sessionStorage.getItem(PORTAL_UI_STATE_KEY);
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}

export function saveCreateAdDraft(tenantId: string, draft: Record<string, any>): void {
  if (typeof window === 'undefined' || !tenantId) return;
  try {
    const serialized = JSON.stringify({ ...draft, _savedAt: Date.now() });
    sessionStorage.setItem(`${CREATE_AD_DRAFT_KEY_PREFIX}${tenantId}`, serialized);
    localStorage.setItem(`${CREATE_AD_DRAFT_KEY_PREFIX}${tenantId}`, serialized);
  } catch {
    // ignore storage errors
  }
}

export function loadCreateAdDraft(tenantId: string): Record<string, any> | null {
  if (typeof window === 'undefined' || !tenantId) return null;
  try {
    const raw =
      sessionStorage.getItem(`${CREATE_AD_DRAFT_KEY_PREFIX}${tenantId}`) ||
      localStorage.getItem(`${CREATE_AD_DRAFT_KEY_PREFIX}${tenantId}`);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (parsed?._savedAt && Date.now() - Number(parsed._savedAt) > SNAPSHOT_TTL_MS) {
      clearCreateAdDraft(tenantId);
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

export function clearCreateAdDraft(tenantId: string): void {
  if (typeof window === 'undefined' || !tenantId) return;
  try {
    sessionStorage.removeItem(`${CREATE_AD_DRAFT_KEY_PREFIX}${tenantId}`);
    localStorage.removeItem(`${CREATE_AD_DRAFT_KEY_PREFIX}${tenantId}`);
  } catch {
    // ignore
  }
}

export function savePrePaymentStateSnapshot(
  partial: Partial<PrePaymentStateSnapshot> & { purpose: PaymentPurpose }
): PrePaymentStateSnapshot {
  const nav = loadCurrentAppNavContext();
  const resolvedTenantId = partial.activeTenantId ?? partial.tenantId ?? nav?.activeTenantId ?? null;
  const resolvedAdminTab =
    partial.activeAdminTab ?? (resolvedTenantId ? loadTenantAdminTabState(resolvedTenantId) : null);

  const snapshot: PrePaymentStateSnapshot = {
    version: 1,
    createdAt: Date.now(),
    originPath: sanitizeInternalReturnPath(partial.originPath || getCurrentSafeInternalPath()),
    activeTenantId: resolvedTenantId,
    activePublicPage: partial.activePublicPage ?? nav?.activePublicPage ?? null,
    isDonationsPageOpenInPortal:
      partial.isDonationsPageOpenInPortal ?? nav?.isDonationsPageOpenInPortal ?? false,
    returnToDonations: partial.returnToDonations ?? nav?.returnToDonations ?? false,
    activeTab: partial.activeTab ?? nav?.activeTab ?? 'home',
    activeAdminTab: resolvedAdminTab,
    isMasterAdminOpen: partial.isMasterAdminOpen ?? nav?.isMasterAdminOpen ?? false,
    scrollY:
      typeof partial.scrollY === 'number'
        ? partial.scrollY
        : typeof window !== 'undefined'
        ? Math.max(0, Math.round(window.scrollY || 0))
        : 0,
    purpose: partial.purpose,
    paymentMethod: partial.paymentMethod || 'paypal',
    tenantId: partial.tenantId || resolvedTenantId || undefined,
    serverOrderToken: partial.serverOrderToken,
    orderId: partial.orderId,
    draftData: partial.draftData,
  };

  if (typeof window !== 'undefined') {
    const serialized = JSON.stringify(snapshot);
    try {
      sessionStorage.setItem(PRE_PAYMENT_SNAPSHOT_KEY, serialized);
    } catch {
      // ignore
    }
    try {
      localStorage.setItem(PRE_PAYMENT_SNAPSHOT_KEY, serialized);
    } catch {
      // ignore
    }
  }

  return snapshot;
}

export function updatePrePaymentSnapshotOrder(updates: {
  orderId?: string;
  serverOrderToken?: string;
  draftData?: Record<string, any>;
}): PrePaymentStateSnapshot | null {
  const existing = loadPrePaymentStateSnapshot();
  if (!existing) return null;
  const updated: PrePaymentStateSnapshot = {
    ...existing,
    ...(updates.orderId ? { orderId: updates.orderId } : {}),
    ...(updates.serverOrderToken ? { serverOrderToken: updates.serverOrderToken } : {}),
    ...(updates.draftData ? { draftData: { ...(existing.draftData || {}), ...updates.draftData } } : {}),
  };
  if (typeof window !== 'undefined') {
    const serialized = JSON.stringify(updated);
    try {
      sessionStorage.setItem(PRE_PAYMENT_SNAPSHOT_KEY, serialized);
    } catch {
      // ignore
    }
    try {
      localStorage.setItem(PRE_PAYMENT_SNAPSHOT_KEY, serialized);
    } catch {
      // ignore
    }
  }
  return updated;
}

export function loadPrePaymentStateSnapshot(): PrePaymentStateSnapshot | null {
  if (typeof window === 'undefined') return null;
  try {
    const raw =
      sessionStorage.getItem(PRE_PAYMENT_SNAPSHOT_KEY) ||
      localStorage.getItem(PRE_PAYMENT_SNAPSHOT_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as PrePaymentStateSnapshot;
    if (!parsed || parsed.version !== 1) return null;
    if (Date.now() - Number(parsed.createdAt || 0) > SNAPSHOT_TTL_MS) {
      clearPrePaymentStateSnapshot();
      return null;
    }
    parsed.originPath = sanitizeInternalReturnPath(parsed.originPath);
    return parsed;
  } catch {
    return null;
  }
}

export function clearPrePaymentStateSnapshot(): void {
  if (typeof window === 'undefined') return;
  try {
    sessionStorage.removeItem(PRE_PAYMENT_SNAPSHOT_KEY);
    localStorage.removeItem(PRE_PAYMENT_SNAPSHOT_KEY);
  } catch {
    // ignore
  }
}

function readCompletedOrdersList(): CompletedPaymentRecord[] {
  if (typeof window === 'undefined') return [];
  try {
    const raw =
      sessionStorage.getItem(COMPLETED_ORDERS_KEY) ||
      localStorage.getItem(COMPLETED_ORDERS_KEY);
    if (!raw) return [];
    const arr = JSON.parse(raw);
    return Array.isArray(arr) ? arr : [];
  } catch {
    return [];
  }
}

export function getCompletedOrderRecordClient(
  orderId?: string | null,
  serverOrderToken?: string | null
): CompletedPaymentRecord | null {
  const cleanOrderId = String(orderId || '').trim();
  const cleanToken = String(serverOrderToken || '').trim();
  if (!cleanOrderId && !cleanToken) return null;
  const list = readCompletedOrdersList();
  return (
    list.find(
      (item) =>
        (cleanOrderId && item.orderId === cleanOrderId) ||
        (cleanToken && item.serverOrderToken === cleanToken)
    ) || null
  );
}

export function isOrderCompletedClient(
  orderId?: string | null,
  serverOrderToken?: string | null
): boolean {
  return Boolean(getCompletedOrderRecordClient(orderId, serverOrderToken));
}

export function markOrderCompletedClient(record: CompletedPaymentRecord): void {
  if (typeof window === 'undefined' || !record?.orderId) return;
  try {
    const list = readCompletedOrdersList().filter(
      (item) =>
        item.orderId !== record.orderId &&
        (!record.serverOrderToken || item.serverOrderToken !== record.serverOrderToken)
    );
    const next = [record, ...list].slice(0, 60);
    const serialized = JSON.stringify(next);
    sessionStorage.setItem(COMPLETED_ORDERS_KEY, serialized);
    localStorage.setItem(COMPLETED_ORDERS_KEY, serialized);
  } catch {
    // ignore storage errors
  }
}

export function getPaymentPurposeArabicLabel(purpose?: string): string {
  switch (purpose) {
    case 'activation':
      return 'تفعيل اشتراك الجمعية';
    case 'renewal':
      return 'تجديد اشتراك الجمعية';
    case 'ad_campaign':
      return 'ترويج إعلان عبر المنصة';
    case 'setup_service':
      return 'خدمة إعداد وتجهيز المنصة';
    case 'platform_support':
    default:
      return 'دعم تطوير المنصة';
  }
}
