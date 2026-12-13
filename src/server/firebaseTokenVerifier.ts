import crypto from 'crypto';
import fs from 'fs';
import path from 'path';

const SECURETOKEN_CERTS_URL =
  'https://www.googleapis.com/robot/v1/metadata/x509/securetoken@system.gserviceaccount.com';

const BOOTSTRAP_SUPER_ADMIN_EMAIL = 'soso.safi.2015@gmail.com';

interface CachedCerts {
  certs: Record<string, string>;
  expiresAtMs: number;
}

let cachedCerts: CachedCerts | null = null;
let cachedProjectId: string | null = null;

export function getFirebaseProjectId(): string {
  if (cachedProjectId) return cachedProjectId;

  const envProject = String(
    process.env.FIREBASE_PROJECT_ID || process.env.VITE_FIREBASE_PROJECT_ID || ''
  ).trim();
  if (envProject) {
    cachedProjectId = envProject;
    return cachedProjectId;
  }

  try {
    const configPath = path.resolve(process.cwd(), 'firebase-applet-config.json');
    if (fs.existsSync(configPath)) {
      const parsed = JSON.parse(fs.readFileSync(configPath, 'utf8'));
      if (parsed && typeof parsed.projectId === 'string' && parsed.projectId.trim()) {
        cachedProjectId = parsed.projectId.trim();
        return cachedProjectId;
      }
    }
  } catch {
    // Fallback below
  }

  cachedProjectId = 'gen-lang-client-0919287105';
  return cachedProjectId;
}

export function getBootstrapSuperAdminEmail(): string {
  return BOOTSTRAP_SUPER_ADMIN_EMAIL;
}

function base64UrlDecode(segment: string): Buffer {
  const padded = segment.replace(/-/g, '+').replace(/_/g, '/');
  const padLen = (4 - (padded.length % 4)) % 4;
  return Buffer.from(padded + '='.repeat(padLen), 'base64');
}

async function fetchGoogleSecureTokenCerts(forceRefresh = false): Promise<Record<string, string>> {
  const now = Date.now();
  if (!forceRefresh && cachedCerts && cachedCerts.expiresAtMs > now) {
    return cachedCerts.certs;
  }

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 8000);
  try {
    const res = await fetch(SECURETOKEN_CERTS_URL, {
      method: 'GET',
      headers: { Accept: 'application/json' },
      signal: controller.signal,
    });
    if (!res.ok) {
      throw new Error(`Google SecureToken certs fetch failed (${res.status})`);
    }
    const certs = (await res.json()) as Record<string, string>;
    if (!certs || typeof certs !== 'object' || Object.keys(certs).length === 0) {
      throw new Error('Empty Google SecureToken certificate map');
    }

    let maxAgeSec = 3600;
    const cc = res.headers.get('cache-control') || '';
    const match = cc.match(/max-age=(\d+)/i);
    if (match) {
      const parsed = Number(match[1]);
      if (Number.isFinite(parsed) && parsed > 60) {
        maxAgeSec = parsed;
      }
    }

    cachedCerts = {
      certs,
      expiresAtMs: now + Math.min(maxAgeSec, 21600) * 1000,
    };
    return certs;
  } finally {
    clearTimeout(timeout);
  }
}

export interface VerifiedFirebaseToken {
  uid: string;
  email: string;
  emailVerified: boolean;
  name?: string;
  picture?: string;
  authTime?: number;
}

/**
 * Cryptographically verifies a Firebase Auth ID token (RS256) against Google's official
 * SecureToken X.509 certificates, enforcing aud, iss, exp, iat, and sub claims.
 */
export async function verifyFirebaseIdToken(idToken: string): Promise<VerifiedFirebaseToken> {
  const raw = String(idToken || '').trim();
  const parts = raw.split('.');
  if (parts.length !== 3 || parts.some((p) => !p)) {
    throw new Error('رمز مصادقة Firebase غير صالح.');
  }

  const [headerB64, payloadB64, sigB64] = parts;
  let header: any;
  let payload: any;
  try {
    header = JSON.parse(base64UrlDecode(headerB64).toString('utf8'));
    payload = JSON.parse(base64UrlDecode(payloadB64).toString('utf8'));
  } catch {
    throw new Error('تعذر قراءة بنية رمز مصادقة Firebase.');
  }

  if (!header || header.alg !== 'RS256' || typeof header.kid !== 'string' || !header.kid.trim()) {
    throw new Error('خوارزمية أو معرف مفتاح رمز Firebase غير مدعوم.');
  }

  const projectId = getFirebaseProjectId();
  const expectedIssuer = `https://securetoken.google.com/${projectId}`;
  const nowSec = Math.floor(Date.now() / 1000);

  if (!payload || typeof payload !== 'object') {
    throw new Error('محتوى رمز Firebase غير صالح.');
  }
  if (payload.aud !== projectId) {
    throw new Error('رمز Firebase لا يطابق مشروع المنصة المعتمد.');
  }
  if (payload.iss !== expectedIssuer) {
    throw new Error('مصدر رمز Firebase غير معتمد.');
  }
  if (typeof payload.sub !== 'string' || !payload.sub.trim() || payload.sub.length > 128) {
    throw new Error('معرف المستخدم في رمز Firebase غير صالح.');
  }
  if (typeof payload.exp !== 'number' || payload.exp <= nowSec) {
    throw new Error('انتهت صلاحية جلسة Firebase، يرجى إعادة تسجيل الدخول.');
  }
  if (typeof payload.iat !== 'number' || payload.iat > nowSec + 300) {
    throw new Error('توقيت إصدار رمز Firebase غير صالح.');
  }

  let certs = await fetchGoogleSecureTokenCerts(false);
  let certPem = certs[header.kid];
  if (!certPem) {
    // Key rotation: retry once with fresh Google certs
    certs = await fetchGoogleSecureTokenCerts(true);
    certPem = certs[header.kid];
  }
  if (!certPem) {
    throw new Error('تعذر مطابقة شهادة التوقيع الرقمي لرمز Firebase.');
  }

  const signingInput = Buffer.from(`${headerB64}.${payloadB64}`, 'utf8');
  const signature = base64UrlDecode(sigB64);

  const isValidSignature = crypto.verify('RSA-SHA256', signingInput, certPem, signature);
  if (!isValidSignature) {
    throw new Error('توقيع رمز مصادقة Firebase غير صحيح.');
  }

  const email = typeof payload.email === 'string' ? payload.email.trim().toLowerCase() : '';
  const emailVerified = payload.email_verified === true;

  return {
    uid: payload.sub.trim(),
    email,
    emailVerified,
    name: typeof payload.name === 'string' ? payload.name.trim() : undefined,
    picture: typeof payload.picture === 'string' ? payload.picture.trim() : undefined,
    authTime: typeof payload.auth_time === 'number' ? payload.auth_time : undefined,
  };
}
