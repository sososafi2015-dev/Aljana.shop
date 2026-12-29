import fs from 'fs';
import path from 'path';
import dns from 'dns/promises';
import net from 'net';
import type { IncomingMessage, ServerResponse } from 'http';
import {
  extractBearerTokenFromHeaders,
  verifyAuthSessionToken,
  type AuthSessionPayload,
  type AuthTokenRole,
} from './authCrypto';
import { readVaultFileWithFallback } from './persistentSecretsVault';
import {
  getActiveFirebaseAuthContext,
  authorizeTenantCloudContextForCurrentRequest,
  authorizeSuperAdminCloudContextForCurrentRequest,
} from './firebaseServerStorage';
import { getTenantVaultCredential } from './firebaseAuthCredentials';
import type {
  AdminSectionKey,
  PlatformPermissionKey,
  PlatformSubAdmin,
  SubAdmin,
} from '../types';

const DATA_DIR = path.resolve(process.cwd(), 'data');

const secJsonCache = new Map<string, { data: any; checkedAt: number; mtimeMs: number }>();
const SEC_JSON_RECHECK_MS = 2500;

function safeReadJson<T>(filePath: string, fallback: T): T {
  const now = Date.now();
  const cached = secJsonCache.get(filePath);
  if (cached && now - cached.checkedAt < SEC_JSON_RECHECK_MS) {
    return cached.data as T;
  }
  try {
    if (!fs.existsSync(filePath)) return fallback;
    const st = fs.statSync(filePath);
    if (cached && cached.mtimeMs === st.mtimeMs) {
      cached.checkedAt = now;
      return cached.data as T;
    }
    const raw = fs.readFileSync(filePath, 'utf8');
    if (!raw || !raw.trim()) return fallback;
    const parsed = JSON.parse(raw) as T;
    secJsonCache.set(filePath, { data: parsed, checkedAt: now, mtimeMs: st.mtimeMs });
    return parsed;
  } catch {
    return fallback;
  }
}

function safeReadJsonList<T = any>(filePath: string, fallbackKey: string): T[] {
  const parsed = safeReadJson<any>(filePath, null);
  if (!parsed) return [];
  if (Array.isArray(parsed)) return parsed as T[];
  if (typeof parsed === 'object' && Array.isArray(parsed[fallbackKey])) {
    return parsed[fallbackKey] as T[];
  }
  return [];
}

// ============================================================================
// 1. Origin Allowlist & Security Headers (Zero Wildcard CORS)
// ============================================================================
const EXACT_ALLOWED_ORIGINS = new Set<string>([
  'https://syomax.com',
  'https://www.syomax.com',
  'http://localhost:3000',
  'http://127.0.0.1:3000',
]);

function getDynamicAllowedOrigins(): Set<string> {
  const envOrigins = String(process.env.ALLOWED_ORIGINS || '')
    .split(',')
    .map((s) => s.trim().replace(/\/+$/, ''))
    .filter(Boolean);
  return new Set([...EXACT_ALLOWED_ORIGINS, ...envOrigins]);
}

export function isAllowedCorsOrigin(origin?: string | null, hostHeader?: string | null): boolean {
  if (!origin || typeof origin !== 'string') return false;
  const cleanOrigin = origin.trim().replace(/\/+$/, '');
  if (!cleanOrigin || cleanOrigin === 'null') return false;

  if (getDynamicAllowedOrigins().has(cleanOrigin)) return true;

  try {
    const parsed = new URL(cleanOrigin);
    const hostname = parsed.hostname.toLowerCase();
    const isHttps = parsed.protocol === 'https:';
    const isLocalHttp =
      parsed.protocol === 'http:' && (hostname === 'localhost' || hostname === '127.0.0.1');

    if (isLocalHttp) return true;

    // Allow custom tenant domain when matching same Host header (HTTPS only; localhost HTTP handled above)
    if (hostHeader) {
      const reqHost = String(hostHeader).split(',')[0].trim().toLowerCase().replace(/:\d+$/, '');
      if (reqHost && hostname === reqHost && isHttps) {
        return true;
      }
    }

    if (!isHttps) return false;
    if (
      hostname === 'syomax.com' ||
      hostname.endsWith('.syomax.com') ||
      hostname === 'gen-lang-client-0919287105.web.app' ||
      hostname === 'gen-lang-client-0919287105.firebaseapp.com' ||
      hostname === 'aistudio.google.com' ||
      hostname.endsWith('.ai.studio')
    ) {
      return true;
    }

    // Allow verified connected custom platform domains saved in data/platform_domains_database.json
    const domainsDb = safeReadJson<{ domains?: Array<{ domainName?: string }> }>(
      path.join(DATA_DIR, 'platform_domains_database.json'),
      {}
    );
    if (Array.isArray(domainsDb.domains)) {
      for (const d of domainsDb.domains) {
        const cleanDom = String(d?.domainName || '').trim().toLowerCase();
        if (cleanDom && (hostname === cleanDom || hostname === `www.${cleanDom}`)) {
          return true;
        }
      }
    }
  } catch {
    return false;
  }

  return false;
}

const APP_CSP_DIRECTIVES = [
  "default-src 'self'",
  "base-uri 'self'",
  "object-src 'none'",
  "form-action 'self' https://www.paypal.com https://www.sandbox.paypal.com https://*.paypal.com https://*.cardinalcommerce.com",
  "frame-ancestors 'self' https://aistudio.google.com https://makersuite.google.com https://*.google.com https://*.ai.studio https://*.usercontent.goog https://*.run.app https://*.web.app https://*.firebaseapp.com https://syomax.com https://www.syomax.com",
  "script-src 'self' 'unsafe-inline' 'unsafe-eval' https://www.googletagmanager.com https://www.google-analytics.com https://www.paypal.com https://www.sandbox.paypal.com https://*.paypal.com https://*.paypalobjects.com https://*.braintree-api.com https://*.braintreegateway.com https://*.cardinalcommerce.com https://www.gstatic.com https://apis.google.com",
  "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com https://*.paypal.com https://*.paypalobjects.com",
  "font-src 'self' data: https://fonts.gstatic.com",
  "img-src 'self' data: blob: https:",
  "media-src 'self' blob: https:",
  "worker-src 'self' blob: https://*.paypal.com https://*.paypalobjects.com",
  "child-src 'self' blob: https://*.paypal.com https://*.sandbox.paypal.com https://*.paypalobjects.com https://*.cardinalcommerce.com https://*.firebaseapp.com",
  "connect-src 'self' https://www.googletagmanager.com https://*.googletagmanager.com https://www.google-analytics.com https://*.google-analytics.com https://analytics.google.com https://*.analytics.google.com https://www.google.com https://*.googleapis.com wss://*.googleapis.com https://*.firebaseapp.com https://*.web.app https://*.firebasestorage.app https://*.firebaseio.com https://*.cloudfunctions.net wss://*.firebaseio.com https://api-m.paypal.com https://api-m.sandbox.paypal.com https://www.paypal.com https://www.sandbox.paypal.com https://c.paypal.com https://*.paypal.com https://*.paypalobjects.com https://*.braintree-api.com https://*.braintreegateway.com https://*.cardinalcommerce.com https://dns.google https://cloudflare-dns.com https://ipapi.co https://api.exchangerate-api.com https://open.er-api.com",
  "frame-src 'self' https://www.googletagmanager.com https://www.paypal.com https://www.sandbox.paypal.com https://*.paypal.com https://*.paypalobjects.com https://*.braintreegateway.com https://*.cardinalcommerce.com https://www.youtube.com https://www.youtube-nocookie.com https://player.vimeo.com https://*.firebaseapp.com",
].join('; ');

export function applyCorsAndSecurityHeaders(
  req: IncomingMessage | undefined,
  res: ServerResponse,
  options?: { isApi?: boolean; isBinaryAsset?: boolean }
): void {
  const originHeader = req?.headers?.origin;
  const origin = Array.isArray(originHeader) ? originHeader[0] : originHeader;
  const hostHeader = req?.headers?.['x-forwarded-host'] || req?.headers?.host;
  const host = Array.isArray(hostHeader) ? hostHeader[0] : hostHeader;

  if (origin && isAllowedCorsOrigin(origin, host)) {
    res.setHeader('Access-Control-Allow-Origin', origin.trim().replace(/\/+$/, ''));
    res.setHeader('Vary', 'Origin');
  }

  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, PATCH, DELETE, OPTIONS');
  res.setHeader(
    'Access-Control-Allow-Headers',
    'Content-Type, Authorization, Cache-Control, Pragma, x-auth-token, x-requested-with, x-firebase-id-token, x-tenant-id, x-file-name, x-image-filename, x-video-filename, x-mime-type, x-image-mimetype, x-video-mimetype, x-storage-category, x-storage-path, x-record-id, x-activity-id, x-uploaded-by, x-uploaded-by-uid, x-video-id, x-chunk-index, x-total-chunks, x-duration, x-width, x-height, x-resolution, x-thumbnail-saved'
  );

  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
  res.setHeader('X-XSS-Protection', '0');

  const proto = String(req?.headers?.['x-forwarded-proto'] || '').toLowerCase();
  const cleanHost = String(host || '').toLowerCase();
  if (proto === 'https' || cleanHost.includes('syomax.com')) {
    res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains; preload');
  }

  if (options?.isBinaryAsset) {
    res.setHeader('Content-Security-Policy', "default-src 'none'; sandbox");
  } else {
    res.setHeader('Content-Security-Policy', APP_CSP_DIRECTIVES);
  }

  if (options?.isApi && !options?.isBinaryAsset) {
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate, private');
    res.setHeader('Pragma', 'no-cache');
    res.setHeader('Expires', '0');
    res.setHeader('Surrogate-Control', 'no-store');
  }
}

export function sendSecureJson(
  req: IncomingMessage | undefined,
  res: ServerResponse,
  statusCode: number,
  payload: any
): void {
  res.statusCode = statusCode;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  applyCorsAndSecurityHeaders(req, res, { isApi: true });
  res.end(JSON.stringify(payload));
}

// ============================================================================
// 2. Live DB-Verified Bearer JWT Authentication & RBAC
// ============================================================================
export interface VerifiedCaller {
  tokenPayload: AuthSessionPayload;
  role: AuthTokenRole;
  tenantId: string;
  subjectId: string;
  displayName: string;
  platformPermissions?: Record<string, boolean>;
  tenantPermissions?: Record<string, any>;
}

function getCredentialsRevokedBeforeMs(record: any): number {
  if (!record || typeof record !== 'object') return 0;
  const raw = record.credentialsUpdatedAt || record.passwordUpdatedAt;
  if (!raw) return 0;
  const ts = typeof raw === 'number' ? raw : Date.parse(String(raw));
  return Number.isFinite(ts) ? ts : 0;
}

function resolveVerifiedFirebaseCaller(): VerifiedCaller | null {
  const fbCtx = getActiveFirebaseAuthContext();
  if (!fbCtx || fbCtx.verified !== true || fbCtx.emailVerified !== true || !fbCtx.uid || !fbCtx.verifiedAdminRole) {
    return null;
  }

  const now = Date.now();
  if (fbCtx.verifiedAdminRole === 'master_super_admin') {
    return {
      tokenPayload: {
        role: 'master_super_admin',
        tenantId: '*',
        subjectId: fbCtx.uid,
        iat: now,
        exp: now + 3600_000,
        loginOrigin: 'firebase_verified',
      },
      role: 'master_super_admin',
      tenantId: '*',
      subjectId: fbCtx.uid,
      displayName: fbCtx.name || fbCtx.email || 'الإدارة العامة للمنصة',
    };
  }

  if (
    fbCtx.verifiedAdminRole === 'admin' &&
    fbCtx.verifiedTenantId &&
    fbCtx.verifiedTenantId !== '*' &&
    fbCtx.verifiedTenantId !== 'portal'
  ) {
    const deletedIds = safeReadJsonList<string>(
      path.join(DATA_DIR, 'deleted_tenants_database.json'),
      'deletedIds'
    );
    if (deletedIds.includes(fbCtx.verifiedTenantId)) {
      return null;
    }
    return {
      tokenPayload: {
        role: 'admin',
        tenantId: fbCtx.verifiedTenantId,
        subjectId: fbCtx.uid,
        iat: now,
        exp: now + 3600_000,
        loginOrigin: 'firebase_verified',
      },
      role: 'admin',
      tenantId: fbCtx.verifiedTenantId,
      subjectId: fbCtx.uid,
      displayName: fbCtx.name || fbCtx.email || 'مدير الجمعية',
    };
  }

  return null;
}

function resolveVerifiedBearerCaller(req: IncomingMessage): VerifiedCaller | null {
  const token = extractBearerTokenFromHeaders(req.headers as Record<string, any>);
  if (!token) return null;

  const payload = verifyAuthSessionToken(token);
  if (!payload) return null;

  const role = payload.role;
  const tenantId = String(payload.tenantId || '').trim();
  const subjectId = String(payload.subjectId || '').trim();

  if (role === 'master_super_admin') {
    let identityDb = safeReadJson<any>(path.join(DATA_DIR, 'platform_identity_database.json'), {});
    if (!identityDb || (!identityDb.masterPinHash && !identityDb.credentialsUpdatedAt)) {
      try {
        const vaultRaw = readVaultFileWithFallback('platform_identity_database.json');
        if (vaultRaw) {
          identityDb = JSON.parse(vaultRaw);
        }
      } catch {}
    }
    const revokedBefore = getCredentialsRevokedBeforeMs(identityDb);
    if (revokedBefore > payload.iat + 1000) return null;
    return {
      tokenPayload: payload,
      role,
      tenantId: '*',
      subjectId: subjectId || 'master_super_admin',
      displayName: identityDb?.masterAdminDisplayName || 'الإدارة العامة للمنصة',
    };
  }

  if (role === 'platform_sub_admin') {
    const db = safeReadJson<{ subAdmins?: PlatformSubAdmin[] }>(
      path.join(DATA_DIR, 'platform_subadmins_database.json'),
      {}
    );
    const sub = (db.subAdmins || []).find((a) => a && a.id === subjectId);
    if (!sub || sub.status !== 'active') return null;
    const revokedBefore = getCredentialsRevokedBeforeMs(sub);
    if (revokedBefore > payload.iat + 1000) return null;
    return {
      tokenPayload: payload,
      role,
      tenantId: '*',
      subjectId: sub.id,
      displayName: sub.fullName || sub.username || 'مشرف المنصة',
      platformPermissions: (sub.permissions || {}) as Record<string, boolean>,
    };
  }

  if (role === 'admin') {
    if (!tenantId || tenantId === '*' || tenantId === 'portal') return null;
    const deletedIds = safeReadJsonList<string>(
      path.join(DATA_DIR, 'deleted_tenants_database.json'),
      'deletedIds'
    );
    if (deletedIds.includes(tenantId)) return null;

    const owners = safeReadJsonList<any>(path.join(DATA_DIR, 'owners_database.json'), 'owners');
    const owner = owners.find(
      (o) => o && (o.id === subjectId || o.tenantId === tenantId)
    );
    if (owner) {
      const revokedBefore = getCredentialsRevokedBeforeMs(owner);
      if (revokedBefore > payload.iat + 1000) return null;
    }

    const tenants = safeReadJsonList<any>(
      path.join(DATA_DIR, 'tenants_database.json'),
      'tenants'
    );
    const tenant = tenants.find((t) => t && t.id === tenantId);
    if (tenant) {
      const revokedBefore = getCredentialsRevokedBeforeMs(tenant);
      if (revokedBefore > payload.iat + 1000) return null;
    }

    const vaultCred = getTenantVaultCredential(tenantId);
    if (vaultCred) {
      const revokedBefore = getCredentialsRevokedBeforeMs(vaultCred);
      if (revokedBefore > payload.iat + 1000) return null;
    }

    return {
      tokenPayload: payload,
      role,
      tenantId,
      subjectId: subjectId || `owner_${tenantId}`,
      displayName: owner?.fullName || tenant?.ownerName || 'مدير الجمعية',
    };
  }

  if (role === 'sub_admin') {
    if (!tenantId || tenantId === '*' || tenantId === 'portal') return null;
    const subDb = safeReadJson<{ subAdmins?: SubAdmin[] }>(
      path.join(DATA_DIR, 'subadmins_database.json'),
      {}
    );
    const sub = (subDb.subAdmins || []).find((s) => s && s.id === subjectId);
    if (!sub || sub.status !== 'active') return null;
    const subTenant = String(sub.tenantId || sub.associationId || 'tenant_nour').trim();
    if (subTenant !== tenantId) return null;
    const revokedBefore = getCredentialsRevokedBeforeMs(sub);
    if (revokedBefore > payload.iat + 1000) return null;

    return {
      tokenPayload: payload,
      role,
      tenantId,
      subjectId: sub.id,
      displayName: sub.fullName || sub.username || 'مشرف الجمعية',
      tenantPermissions: (sub.permissions || {}) as Record<string, any>,
    };
  }

  if (role === 'member') {
    if (!tenantId || tenantId === '*' || tenantId === 'portal') return null;
    const deletedIds = safeReadJsonList<string>(
      path.join(DATA_DIR, 'deleted_tenants_database.json'),
      'deletedIds'
    );
    if (deletedIds.includes(tenantId)) return null;
    const safeTenant = tenantId.replace(/[^a-zA-Z0-9_-]/g, '');
    const recFile =
      safeTenant === 'tenant_nour'
        ? path.join(DATA_DIR, 'tenant_records_database.json')
        : path.join(DATA_DIR, `tenant_records_database_${safeTenant}.json`);
    const recDb = fs.existsSync(recFile) ? safeReadJson<any>(recFile, {}) : {};
    const deletedMemberIds: string[] = Array.isArray(recDb.deletedMemberIds) ? recDb.deletedMemberIds : [];
    if (deletedMemberIds.includes(subjectId)) return null;
    const membersList: any[] = Array.isArray(recDb.members) ? recDb.members : [];
    const member = membersList.find((m: any) => m && m.id === subjectId);
    if (member) {
      if (member.status !== 'active') return null;
      if (member.tenantId && String(member.tenantId).trim() !== tenantId) return null;
      const revokedBefore = getCredentialsRevokedBeforeMs(member);
      if (revokedBefore > payload.iat + 1000) return null;
    } else if (membersList.length > 0) {
      return null;
    }

    return {
      tokenPayload: payload,
      role,
      tenantId,
      subjectId: member ? member.id : subjectId,
      displayName: member?.fullName || member?.username || 'منخرط',
    };
  }

  return null;
}

export function resolveVerifiedCaller(req: IncomingMessage): VerifiedCaller | null {
  return resolveVerifiedBearerCaller(req) || resolveVerifiedFirebaseCaller();
}

export function requireMasterSuperAdmin(req: IncomingMessage, res: ServerResponse): VerifiedCaller | null {
  const caller = resolveVerifiedCaller(req);
  if (!caller) {
    sendSecureJson(req, res, 401, {
      success: false,
      error: 'غير مصرح بالوصول: يلزم تسجيل الدخول كمسؤول عام للمنصة.',
      statusCode: 401,
    });
    return null;
  }
  if (caller.role !== 'master_super_admin') {
    sendSecureJson(req, res, 403, {
      success: false,
      error: 'ممنوع: هذا الإجراء مقتصر حصراً على الإدارة العامة للمنصة (Master Super Admin).',
      statusCode: 403,
    });
    return null;
  }
  authorizeSuperAdminCloudContextForCurrentRequest();
  return caller;
}

export function requirePlatformAdmin(
  req: IncomingMessage,
  res: ServerResponse,
  requiredPermission?: PlatformPermissionKey | PlatformPermissionKey[]
): VerifiedCaller | null {
  const caller = resolveVerifiedCaller(req);
  if (!caller) {
    sendSecureJson(req, res, 401, {
      success: false,
      error: 'غير مصرح بالوصول: يلزم تسجيل الدخول لإدارة المنصة.',
      statusCode: 401,
    });
    return null;
  }
  if (caller.role === 'master_super_admin') {
    authorizeSuperAdminCloudContextForCurrentRequest();
    return caller;
  }
  if (caller.role !== 'platform_sub_admin') {
    sendSecureJson(req, res, 403, {
      success: false,
      error: 'ممنوع: لا تملك صلاحية الوصول إلى إدارة المنصة.',
      statusCode: 403,
    });
    return null;
  }
  if (requiredPermission) {
    const keys = Array.isArray(requiredPermission) ? requiredPermission : [requiredPermission];
    const perms = caller.platformPermissions || {};
    const hasPerm = keys.some((k) => Boolean(perms[k]));
    if (!hasPerm) {
      sendSecureJson(req, res, 403, {
        success: false,
        error: 'ممنوع: حسابك الثانوي لا يملك الصلاحية المطلوبة لهذا الإجراء.',
        statusCode: 403,
      });
      return null;
    }
  }
  authorizeSuperAdminCloudContextForCurrentRequest();
  return caller;
}

export function hasTenantSectionPermission(
  caller: VerifiedCaller,
  section: AdminSectionKey,
  action: 'canView' | 'canAdd' | 'canEdit' | 'canDelete'
): boolean {
  // Association admins (primary & secondary) are strictly forbidden from deleting contributions or memberships across all associations
  if (section === 'contributions' && action === 'canDelete' && caller.role !== 'master_super_admin') {
    return false;
  }
  if (caller.role === 'master_super_admin' || caller.role === 'admin') return true;
  if (caller.role === 'platform_sub_admin') {
    return Boolean(caller.platformPermissions?.associations_manage);
  }
  if (caller.role !== 'sub_admin') return false;
  const sec = caller.tenantPermissions?.[section];
  if (!sec || typeof sec !== 'object') return false;
  if (action !== 'canView' && sec.canView === false && sec[action] !== true) return false;
  return sec[action] === true;
}

export function requireTenantAdmin(
  req: IncomingMessage,
  res: ServerResponse,
  targetTenantId: string,
  options?: {
    allowMaster?: boolean;
    allowPlatformSubAdminPermission?: PlatformPermissionKey;
    section?: AdminSectionKey;
    action?: 'canView' | 'canAdd' | 'canEdit' | 'canDelete';
  }
): VerifiedCaller | null {
  const caller = resolveVerifiedCaller(req);
  if (!caller) {
    const errMsg = 'غير مصرح بالوصول: يلزم تسجيل الدخول كمسؤول للجمعية لإتمام عملية الدفع.';
    sendSecureJson(req, res, 401, {
      success: false,
      error: errMsg,
      message: errMsg,
      statusCode: 401,
    });
    return null;
  }

  const cleanTarget = String(targetTenantId || '').trim();

  if (caller.role === 'master_super_admin' && options?.allowMaster !== false) {
    authorizeSuperAdminCloudContextForCurrentRequest();
    if (cleanTarget) authorizeTenantCloudContextForCurrentRequest(cleanTarget);
    return caller;
  }

  if (caller.role === 'platform_sub_admin' && options?.allowMaster !== false) {
    const perm = options?.allowPlatformSubAdminPermission || 'associations_manage';
    if (caller.platformPermissions?.[perm] || caller.platformPermissions?.associations_manage) {
      if (cleanTarget) authorizeTenantCloudContextForCurrentRequest(cleanTarget);
      return caller;
    }
    const permErr = 'ممنوع: لا تملك صلاحية إدارة الجمعيات.';
    sendSecureJson(req, res, 403, {
      success: false,
      error: permErr,
      message: permErr,
      statusCode: 403,
    });
    return null;
  }

  if ((caller.role === 'admin' || caller.role === 'sub_admin') && caller.tenantId === cleanTarget) {
    if (caller.role === 'sub_admin' && options?.section) {
      const action = options.action || 'canEdit';
      if (!hasTenantSectionPermission(caller, options.section, action)) {
        const secErr = 'ممنوع: لا تملك صلاحية تنفيذ هذا الإجراء في هذا القسم.';
        sendSecureJson(req, res, 403, {
          success: false,
          error: secErr,
          message: secErr,
          statusCode: 403,
        });
        return null;
      }
    }
    authorizeTenantCloudContextForCurrentRequest(cleanTarget);
    return caller;
  }

  const tenantMismatchErr = 'ممنوع: غير مصرح لك بالوصول إلى بيانات جمعية أخرى.';
  sendSecureJson(req, res, 403, {
    success: false,
    error: tenantMismatchErr,
    message: tenantMismatchErr,
    statusCode: 403,
  });
  return null;
}

export function verifyTenantProofAccessCaller(
  req: IncomingMessage,
  targetTenantId?: string
): VerifiedCaller | null {
  const caller = resolveVerifiedCaller(req);
  if (!caller) return null;

  if (caller.role === 'master_super_admin') return caller;
  if (
    caller.role === 'platform_sub_admin' &&
    Boolean(
      caller.platformPermissions?.associations_view ||
        caller.platformPermissions?.associations_manage ||
        caller.platformPermissions?.content_manage
    )
  ) {
    return caller;
  }

  const cleanTarget = String(targetTenantId || '').trim();
  if (!cleanTarget) return null;

  if (
    (caller.role === 'admin' || caller.role === 'sub_admin' || caller.role === 'member') &&
    caller.tenantId === cleanTarget
  ) {
    return caller;
  }

  return null;
}

export function requireTenantMemberOrAdmin(
  req: IncomingMessage,
  res: ServerResponse,
  targetTenantId: string
): VerifiedCaller | null {
  const caller = resolveVerifiedCaller(req);
  if (!caller) {
    sendSecureJson(req, res, 401, {
      success: false,
      error: 'غير مصرح بالوصول: يلزم تسجيل الدخول.',
      statusCode: 401,
    });
    return null;
  }

  const authorized = verifyTenantProofAccessCaller(req, targetTenantId);
  if (authorized) {
    return authorized;
  }

  sendSecureJson(req, res, 403, {
    success: false,
    error: 'ممنوع: لا تملك صلاحية الوصول إلى هذه الجمعية.',
    statusCode: 403,
  });
  return null;
}

// ============================================================================
// 3. Upload Magic Bytes, SVG/XSS Blocking & Path Containment
// ============================================================================
const DANGEROUS_EXT_REGEX = /\.(svg|svgz|html?|xhtml|xml|js|mjs|cjs|ts|jsx|tsx|php\d?|phtml|exe|dll|bat|cmd|sh|ps1|vbs|jar|jsp|asp|aspx)$/i;

const MIME_TO_SAFE_EXT: Record<string, string> = {
  'image/jpeg': '.jpg',
  'image/jpg': '.jpg',
  'image/pjpeg': '.jpg',
  'image/png': '.png',
  'image/webp': '.webp',
  'image/gif': '.gif',
  'application/pdf': '.pdf',
  'application/msword': '.doc',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document': '.docx',
  'video/mp4': '.mp4',
  'video/webm': '.webm',
  'video/quicktime': '.mov',
  'video/x-msvideo': '.avi',
  'video/x-matroska': '.mkv',
  'video/ogg': '.ogv',
};

function detectMagicType(buffer: Buffer): { mime: string; ext: string; kind: 'image' | 'doc' | 'video' } | null {
  if (!buffer || buffer.length < 4) return null;

  // JPEG: FF D8 FF
  if (buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) {
    return { mime: 'image/jpeg', ext: '.jpg', kind: 'image' };
  }
  // PNG: 89 50 4E 47 0D 0A 1A 0A
  if (
    buffer.length >= 8 &&
    buffer[0] === 0x89 &&
    buffer[1] === 0x50 &&
    buffer[2] === 0x4e &&
    buffer[3] === 0x47 &&
    buffer[4] === 0x0d &&
    buffer[5] === 0x0a &&
    buffer[6] === 0x1a &&
    buffer[7] === 0x0a
  ) {
    return { mime: 'image/png', ext: '.png', kind: 'image' };
  }
  // GIF: GIF87a / GIF89a
  if (buffer[0] === 0x47 && buffer[1] === 0x49 && buffer[2] === 0x46 && buffer[3] === 0x38) {
    return { mime: 'image/gif', ext: '.gif', kind: 'image' };
  }
  // WEBP: RIFF....WEBP
  if (
    buffer.length >= 12 &&
    buffer.subarray(0, 4).toString('ascii') === 'RIFF' &&
    buffer.subarray(8, 12).toString('ascii') === 'WEBP'
  ) {
    return { mime: 'image/webp', ext: '.webp', kind: 'image' };
  }
  // PDF: %PDF
  if (buffer.subarray(0, 4).toString('ascii') === '%PDF') {
    return { mime: 'application/pdf', ext: '.pdf', kind: 'doc' };
  }
  // DOCX (ZIP): PK\x03\x04
  if (buffer[0] === 0x50 && buffer[1] === 0x4b && buffer[2] === 0x03 && buffer[3] === 0x04) {
    return {
      mime: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
      ext: '.docx',
      kind: 'doc',
    };
  }
  // DOC (OLE2): D0 CF 11 E0 A1 B1 1A E1
  if (
    buffer.length >= 8 &&
    buffer[0] === 0xd0 &&
    buffer[1] === 0xcf &&
    buffer[2] === 0x11 &&
    buffer[3] === 0xe0 &&
    buffer[4] === 0xa1 &&
    buffer[5] === 0xb1 &&
    buffer[6] === 0x1a &&
    buffer[7] === 0xe1
  ) {
    return { mime: 'application/msword', ext: '.doc', kind: 'doc' };
  }
  // MP4 / MOV: ftyp at offset 4, or QuickTime moov/wide/mdat at offset 4
  if (buffer.length >= 12) {
    const boxType = buffer.subarray(4, 8).toString('ascii');
    if (boxType === 'ftyp') {
      const brand = buffer.subarray(8, 12).toString('ascii').toLowerCase();
      if (brand.startsWith('qt')) {
        return { mime: 'video/quicktime', ext: '.mov', kind: 'video' };
      }
      return { mime: 'video/mp4', ext: '.mp4', kind: 'video' };
    }
    if (boxType === 'moov' || boxType === 'wide' || boxType === 'mdat') {
      return { mime: 'video/quicktime', ext: '.mov', kind: 'video' };
    }
    // WebM / MKV (EBML): 1A 45 DF A3
    if (buffer[0] === 0x1a && buffer[1] === 0x45 && buffer[2] === 0xdf && buffer[3] === 0xa3) {
      return { mime: 'video/webm', ext: '.webm', kind: 'video' };
    }
    // AVI: RIFF....AVI
    if (
      buffer.subarray(0, 4).toString('ascii') === 'RIFF' &&
      buffer.subarray(8, 11).toString('ascii') === 'AVI'
    ) {
      return { mime: 'video/x-msvideo', ext: '.avi', kind: 'video' };
    }
  }
  // OGG: OggS
  if (buffer.subarray(0, 4).toString('ascii') === 'OggS') {
    return { mime: 'video/ogg', ext: '.ogv', kind: 'video' };
  }

  return null;
}

export function validateSafeUploadedBuffer(
  buffer: Buffer,
  declaredMime?: string,
  declaredFilename?: string,
  options?: { allowVideo?: boolean }
): { ok: boolean; mime?: string; ext?: string; kind?: 'image' | 'doc' | 'video'; error?: string } {
  if (!buffer || buffer.length === 0) {
    return { ok: false, error: 'الملف المرفوع فارغ.' };
  }

  const cleanMime = String(declaredMime || '')
    .toLowerCase()
    .split(';')[0]
    .trim();
  const cleanName = path.basename(String(declaredFilename || ''));

  if (
    cleanMime.includes('svg') ||
    cleanMime.includes('html') ||
    cleanMime.includes('javascript') ||
    cleanMime.includes('xml') ||
    DANGEROUS_EXT_REGEX.test(cleanName)
  ) {
    return {
      ok: false,
      error: 'نوع الملف غير مسموح به أمنياً (يُمنع رفع ملفات SVG أو HTML أو الملفات التنفيذية).',
    };
  }

  // Reject polyglot XSS payloads disguised inside headers
  const headText = buffer.subarray(0, Math.min(1024, buffer.length)).toString('utf8').toLowerCase();
  if (
    headText.includes('<svg') ||
    headText.includes('<script') ||
    headText.includes('<!doctype html') ||
    headText.includes('<html')
  ) {
    return {
      ok: false,
      error: 'تم رفض الملف لاكتشاف محتوى برمجي غير آمن داخل الترويسة.',
    };
  }

  const detected = detectMagicType(buffer);
  if (!detected) {
    return {
      ok: false,
      error: 'صيغة الملف غير مدعومة أو لا تطابق التوقيع الحقيقي للصور أو المستندات الآمنة (JPG, PNG, WEBP, GIF, PDF, DOC, DOCX).',
    };
  }

  if (detected.kind === 'video' && !options?.allowVideo) {
    return {
      ok: false,
      error: 'لا يُسمح برفع ملفات الفيديو عبر مسار الصور والمستندات.',
    };
  }

  if (cleanMime && cleanMime !== 'application/octet-stream' && MIME_TO_SAFE_EXT[cleanMime] === undefined) {
    return { ok: false, error: `نوع MIME غير مدعوم: ${cleanMime}` };
  }

  return { ok: true, mime: detected.mime, ext: detected.ext, kind: detected.kind };
}

export function resolveContainedPath(baseDir: string, untrustedName: string): string | null {
  const safeBase = path.resolve(baseDir);
  const raw = String(untrustedName || '').trim();
  if (!raw || raw.includes('\0')) return null;
  if (raw.includes('/') || raw.includes('\\') || raw.includes('..')) return null;
  const resolved = path.resolve(safeBase, path.basename(raw));
  if (!resolved.startsWith(safeBase + path.sep)) return null;
  return resolved;
}

// ============================================================================
// 4. SSRF Protection for Domain Verification & Outbound URL Checks
// ============================================================================
export function isPrivateOrReservedIp(ip: string): boolean {
  const clean = ip.trim().toLowerCase().replace(/^\[|\]$/g, '');
  if (!clean) return true;

  // Handle IPv4-mapped IPv6 addresses (e.g. ::ffff:127.0.0.1)
  if (clean.startsWith('::ffff:')) {
    return isPrivateOrReservedIp(clean.slice(7));
  }

  if (net.isIPv4(clean)) {
    const parts = clean.split('.').map(Number);
    if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) {
      return true;
    }
    const [a, b] = parts;
    if (a === 0) return true; // 0.0.0.0/8
    if (a === 10) return true; // 10.0.0.0/8
    if (a === 127) return true; // 127.0.0.0/8 loopback
    if (a === 169 && b === 254) return true; // 169.254.0.0/16 link-local & cloud metadata
    if (a === 172 && b >= 16 && b <= 31) return true; // 172.16.0.0/12
    if (a === 192 && b === 168) return true; // 192.168.0.0/16
    if (a === 100 && b >= 64 && b <= 127) return true; // 100.64.0.0/10 CGNAT
    if (a >= 224) return true; // multicast & reserved
    return false;
  }

  if (net.isIPv6(clean)) {
    if (clean === '::' || clean === '::1') return true;
    if (clean.startsWith('fc') || clean.startsWith('fd')) return true; // Unique local
    if (clean.startsWith('fe8') || clean.startsWith('fe9') || clean.startsWith('fea') || clean.startsWith('feb')) {
      return true; // Link-local fe80::/10
    }
    if (clean.startsWith('ff')) return true; // Multicast
    return false;
  }

  return true;
}

export async function assertSafeExternalDomainOrUrl(
  input: string,
  options?: { isDomainOnly?: boolean }
): Promise<{ ok: boolean; hostname?: string; error?: string }> {
  try {
    let hostname = '';
    if (options?.isDomainOnly) {
      hostname = String(input || '')
        .trim()
        .toLowerCase()
        .replace(/^https?:\/\//i, '')
        .split('/')[0]
        .split(':')[0]
        .replace(/\.+$/, '');
    } else {
      const parsed = new URL(String(input || '').trim());
      if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
        return { ok: false, error: 'يُسمح فقط ببروتوكول HTTP/HTTPS للروابط الخارجية.' };
      }
      hostname = parsed.hostname.toLowerCase();
    }

    if (
      !hostname ||
      hostname === 'localhost' ||
      hostname.endsWith('.localhost') ||
      hostname.endsWith('.local') ||
      hostname.endsWith('.internal') ||
      hostname === 'metadata.google.internal' ||
      net.isIP(hostname) !== 0
    ) {
      return { ok: false, error: 'يُمنع التحقق من عناوين IP المباشرة أو النطاقات الداخلية.' };
    }

    const domainRegex = /^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?(\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)+$/;
    if (!domainRegex.test(hostname) || hostname.length > 253) {
      return { ok: false, error: 'صيغة اسم النطاق غير صالحة.' };
    }

    try {
      const addrs = await dns.lookup(hostname, { all: true });
      for (const addr of addrs) {
        if (isPrivateOrReservedIp(addr.address)) {
          return { ok: false, error: 'تم حظر النطاق لأنه يشير إلى عنوان شبكة داخلية أو محجوزة.' };
        }
      }
    } catch {
      // Unresolved NXDOMAIN is safe for DNS check itself (no internal SSRF connection made)
    }

    return { ok: true, hostname };
  } catch {
    return { ok: false, error: 'رابط أو اسم نطاق غير صالح.' };
  }
}

// ============================================================================
// 5. Sliding-Window In-Memory Rate Limiter
// ============================================================================
const rateBuckets = new Map<string, number[]>();
let lastRateBucketSweepAt = 0;
const RATE_BUCKET_SWEEP_INTERVAL_MS = 15_000;
const RATE_BUCKET_HARD_CAP = 50_000;

export function getClientIpAddress(req: IncomingMessage): string {
  const xff = req.headers['x-forwarded-for'];
  const first = Array.isArray(xff) ? xff[0] : xff;
  if (first) {
    return first.split(',')[0].trim();
  }
  return req.socket?.remoteAddress || 'unknown';
}

export function checkRateLimit(
  req: IncomingMessage,
  bucketName: string,
  maxRequests: number,
  windowMs: number
): boolean {
  const ip = getClientIpAddress(req);
  const key = `${bucketName}:${ip}`;
  const now = Date.now();
  const cutoff = now - windowMs;

  let timestamps = rateBuckets.get(key);
  if (!timestamps) {
    timestamps = [now];
    rateBuckets.set(key, timestamps);
  } else {
    // Fast-path O(1) when oldest entry is still inside the window
    if (timestamps.length > 0 && timestamps[0] <= cutoff) {
      let firstValid = 0;
      while (firstValid < timestamps.length && timestamps[firstValid] <= cutoff) {
        firstValid++;
      }
      if (firstValid > 0) {
        timestamps = timestamps.slice(firstValid);
      }
    }
    if (timestamps.length >= maxRequests) {
      rateBuckets.set(key, timestamps);
      return false;
    }
    timestamps.push(now);
    rateBuckets.set(key, timestamps);
  }

  // Amortized O(1) bounded memory protection (prevents O(N^2) CPU stall under 10k+ distinct visitor IPs)
  if (rateBuckets.size > 12_000 && now - lastRateBucketSweepAt >= RATE_BUCKET_SWEEP_INTERVAL_MS) {
    lastRateBucketSweepAt = now;
    for (const [k, vals] of rateBuckets.entries()) {
      if (vals.length === 0 || vals[vals.length - 1] < cutoff) {
        rateBuckets.delete(k);
      }
    }
  }
  if (rateBuckets.size > RATE_BUCKET_HARD_CAP) {
    let toEvict = Math.ceil(RATE_BUCKET_HARD_CAP * 0.1);
    for (const k of rateBuckets.keys()) {
      rateBuckets.delete(k);
      if (--toEvict <= 0) break;
    }
  }
  return true;
}

export function enforceRateLimit(
  req: IncomingMessage,
  res: ServerResponse,
  bucketName: string,
  maxRequests: number,
  windowMs: number
): boolean {
  if (!checkRateLimit(req, bucketName, maxRequests, windowMs)) {
    res.setHeader('Retry-After', String(Math.ceil(windowMs / 1000)));
    sendSecureJson(req, res, 429, {
      success: false,
      error: 'تم تجاوز الحد المسموح به من المحاولات. يرجى الانتظار قليلاً ثم إعادة المحاولة.',
      statusCode: 429,
    });
    return false;
  }
  return true;
}

// ============================================================================
// 6. Deep Secret & Credential Stripping (HTTP Responses & Cloud Mirrors)
// ============================================================================
const SECRET_KEYS = new Set([
  'passwordHash',
  'passwordSalt',
  'ownerPasswordHash',
  'ownerPasswordSalt',
  'plainPassword',
  'password',
  'confirmPassword',
  'adminPin',
  'clientSecret',
  'accountPassword',
  'apiSecret',
  'apiKey',
  'geminiApiKey',
  'assistantApiKey',
  'encryptedApiKey',
  'hostingerPassword',
]);

export function stripSecretsDeep<T>(value: T): T {
  if (value === null || value === undefined || typeof value !== 'object') {
    return value;
  }
  if (Array.isArray(value)) {
    return value.map((item) => stripSecretsDeep(item)) as unknown as T;
  }
  const out: Record<string, any> = {};
  for (const [k, v] of Object.entries(value as Record<string, any>)) {
    if (SECRET_KEYS.has(k)) continue;
    out[k] = stripSecretsDeep(v);
  }
  return out as T;
}
