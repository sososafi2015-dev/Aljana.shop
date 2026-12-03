const TENANT_TOKEN_PREFIX = 'chayef_auth_token_v1_';
const MASTER_TOKEN_KEY = 'chayef_master_auth_token_v1';

const memoryTenantTokens = new Map<string, string>();
let memoryMasterToken: string | null = null;

function normalizeClientTenant(tenantId?: string | null): string | null {
  if (!tenantId) return null;
  const trimmed = tenantId.trim();
  if (!trimmed || trimmed === 'portal') return null;
  return trimmed;
}

export function setTenantAuthToken(tenantId: string | undefined | null, token?: string | null): void {
  if (!token || typeof token !== 'string' || !token.trim()) return;
  const clean = normalizeClientTenant(tenantId);
  if (!clean) return;
  const trimmed = token.trim();
  memoryTenantTokens.set(clean, trimmed);
  if (typeof window !== 'undefined') {
    try {
      window.sessionStorage?.setItem(`${TENANT_TOKEN_PREFIX}${clean}`, trimmed);
    } catch {}
    try {
      window.localStorage?.setItem(`${TENANT_TOKEN_PREFIX}${clean}`, trimmed);
    } catch {}
  }
}

export function getTenantAuthToken(tenantId?: string | null): string | null {
  const clean = normalizeClientTenant(tenantId);
  if (!clean) return null;
  const mem = memoryTenantTokens.get(clean);
  if (mem) return mem;
  if (typeof window !== 'undefined') {
    try {
      const sessStored = window.sessionStorage?.getItem(`${TENANT_TOKEN_PREFIX}${clean}`);
      if (sessStored && sessStored.trim()) {
        memoryTenantTokens.set(clean, sessStored.trim());
        return sessStored.trim();
      }
    } catch {}
    try {
      const localStored = window.localStorage?.getItem(`${TENANT_TOKEN_PREFIX}${clean}`);
      if (localStored && localStored.trim()) {
        const trimmed = localStored.trim();
        memoryTenantTokens.set(clean, trimmed);
        try {
          window.sessionStorage?.setItem(`${TENANT_TOKEN_PREFIX}${clean}`, trimmed);
        } catch {}
        return trimmed;
      }
    } catch {}
  }
  return null;
}

export function clearTenantAuthToken(tenantId?: string | null): void {
  const clean = normalizeClientTenant(tenantId);
  if (!clean) return;
  memoryTenantTokens.delete(clean);
  if (typeof window !== 'undefined') {
    try {
      window.sessionStorage?.removeItem(`${TENANT_TOKEN_PREFIX}${clean}`);
    } catch {}
    try {
      window.localStorage?.removeItem(`${TENANT_TOKEN_PREFIX}${clean}`);
    } catch {}
  }
}

export function setMasterAuthToken(token?: string | null): void {
  if (!token || typeof token !== 'string' || !token.trim()) return;
  const trimmed = token.trim();
  memoryMasterToken = trimmed;
  if (typeof window !== 'undefined') {
    try {
      window.sessionStorage?.setItem(MASTER_TOKEN_KEY, trimmed);
    } catch {}
    try {
      window.localStorage?.setItem(MASTER_TOKEN_KEY, trimmed);
    } catch {}
  }
}

export function getMasterAuthToken(): string | null {
  if (memoryMasterToken) return memoryMasterToken;
  if (typeof window !== 'undefined') {
    try {
      const sessStored = window.sessionStorage?.getItem(MASTER_TOKEN_KEY);
      if (sessStored && sessStored.trim()) {
        memoryMasterToken = sessStored.trim();
        return memoryMasterToken;
      }
    } catch {}
    try {
      const localStored = window.localStorage?.getItem(MASTER_TOKEN_KEY);
      if (localStored && localStored.trim()) {
        memoryMasterToken = localStored.trim();
        try {
          window.sessionStorage?.setItem(MASTER_TOKEN_KEY, memoryMasterToken);
        } catch {}
        return memoryMasterToken;
      }
    } catch {}
  }
  return null;
}

export function clearMasterAuthToken(): void {
  memoryMasterToken = null;
  if (typeof window !== 'undefined') {
    try {
      window.sessionStorage?.removeItem(MASTER_TOKEN_KEY);
    } catch {}
    try {
      window.localStorage?.removeItem(MASTER_TOKEN_KEY);
    } catch {}
  }
}

export function getEffectiveAuthTokenForTenant(tenantId?: string | null): string | null {
  return getTenantAuthToken(tenantId) || getMasterAuthToken();
}

export function hasMasterAuthToken(): boolean {
  return Boolean(getMasterAuthToken());
}

export function buildBearerAuthHeaders(options?: {
  tenantId?: string | null;
  masterOnly?: boolean;
  includeTenantHeader?: boolean;
  extra?: Record<string, string>;
}): Record<string, string> {
  const headers: Record<string, string> = { ...(options?.extra || {}) };
  const token = options?.masterOnly
    ? getMasterAuthToken()
    : getEffectiveAuthTokenForTenant(options?.tenantId);
  if (token) {
    headers['Authorization'] = `Bearer ${token}`;
  }
  const cleanTenant = normalizeClientTenant(options?.tenantId);
  if (options?.includeTenantHeader && cleanTenant) {
    headers['x-tenant-id'] = cleanTenant;
  }
  return headers;
}

