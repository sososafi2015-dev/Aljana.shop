import crypto from 'crypto';
import firebaseConfigData from '../../firebase-applet-config.json';
import {
  getActiveFirebaseAuthContext,
  getDocFromFirebaseServer,
  saveDocToFirebaseServer,
  type FirestoreOverrideAuth,
} from './firebaseServerStorage';
import { getSuperAdminFirebaseOverrideAuth } from './firebaseAuthCredentials';
import { loadServerEnvOnce } from './persistentSecretsVault';

/**
 * Unified Multi-Tier Cloud Secret Persistence Layer for SYOMAX:
 *
 * Tier 1: Server Environment Variables (Hostinger Panel / OS / `.env` outside release)
 * Tier 2: Google Cloud Secret Manager (native REST API when running on GCP / Cloud Run / ADC)
 * Tier 3: Encrypted Cloud Vault in Firebase Firestore (`platform_settings/secure_secrets_vault`)
 *         - Strictly Super-Admin-only via `firestore.rules` (`isAdmin()`)
 *         - Stores ONLY authenticated AES-256-GCM ciphertext envelopes (`enc:v2:...`) with
 *           per-secret random salt (`scryptSync`), random 96-bit IV, 128-bit GCM auth tag,
 *           and secret-specific AAD. ZERO plaintext secrets ever touch Firestore!
 * Tier 4: Local Encrypted Server Vault + Outside-Release Persistent Mirrors (`0o600`).
 *
 * Guarantees both `SYOMAX_ASSISTANT_API_KEY` and PayPal `LIVE Client Secret` / `SANDBOX Client Secret`
 * survive page reloads, logout/login, server restarts, Hostinger GitHub redeployments,
 * container replacements, and full server migrations.
 */

const CLOUD_VAULT_COLLECTION = 'platform_settings';
const CLOUD_VAULT_DOC_ID = 'secure_secrets_vault';
const CLOUD_ENVELOPE_PREFIX = 'enc:v2:';

const PROJECT_ID = String(
  process.env.GCP_SECRET_MANAGER_PROJECT ||
    process.env.GOOGLE_CLOUD_PROJECT ||
    firebaseConfigData.projectId ||
    ''
).trim();
const DATABASE_ID = String(firebaseConfigData.firestoreDatabaseId || '(default)').trim();
const APP_ID = String(firebaseConfigData.appId || '').trim();

export type CloudSecretSlotName =
  | 'SYOMAX_ASSISTANT_API_KEY'
  | 'PAYPAL_LIVE_CLIENT_SECRET'
  | 'PAYPAL_SANDBOX_CLIENT_SECRET'
  | 'SYOMAX_MASTER_ADMIN_CREDENTIAL';

export interface CloudSecretsVaultSnapshot {
  vaultVersion: number;
  assistantCipherEnvelope?: string;
  assistantMasked?: string;
  assistantStatus?: string;
  assistantStatusMessage?: string;
  assistantVerifiedAt?: string | null;
  assistantVerifiedModel?: string | null;
  assistantUpdatedAt?: string | null;
  assistantUpdatedBy?: string | null;

  paypalMode?: 'sandbox' | 'live';
  paypalLiveClientId?: string;
  paypalLiveCipherEnvelope?: string;
  paypalLiveMasked?: string;
  paypalLiveEmail?: string;
  paypalLiveWebhookId?: string;
  paypalLiveConnected?: boolean;
  paypalLiveTestedAt?: string | null;

  paypalSandboxClientId?: string;
  paypalSandboxCipherEnvelope?: string;
  paypalSandboxMasked?: string;
  paypalSandboxEmail?: string;
  paypalSandboxWebhookId?: string;
  paypalSandboxConnected?: boolean;
  paypalSandboxTestedAt?: string | null;

  masterAdminCredentialEnvelope?: string;
  masterAdminCredentialsUpdatedAt?: string | null;
  masterAdminUpdatedBy?: string | null;

  updatedAt?: string;
  updatedBy?: string;
}

export interface CloudMasterAdminCredentialRecord {
  hash: string;
  salt: string;
  credentialsUpdatedAt?: string;
  updatedAt?: string;
  updatedBy?: string;
}

export interface DecryptedCloudSecretsBundle {
  found: boolean;
  source: 'gcp_secret_manager' | 'firestore_encrypted_vault' | 'none';
  assistantApiKey?: string;
  assistantMeta?: {
    masked?: string;
    status?: string;
    statusMessage?: string;
    verifiedAt?: string | null;
    verifiedModel?: string | null;
    updatedAt?: string | null;
    updatedBy?: string | null;
  };
  paypalMode?: 'sandbox' | 'live';
  paypalLive?: {
    clientId?: string;
    clientSecret?: string;
    businessEmail?: string;
    webhookId?: string;
    isConnected?: boolean;
    lastTestedAt?: string | null;
  };
  paypalSandbox?: {
    clientId?: string;
    clientSecret?: string;
    businessEmail?: string;
    webhookId?: string;
    isConnected?: boolean;
    lastTestedAt?: string | null;
  };
}

// ============================================================================
// 1. Authenticated AES-256-GCM Envelope Encryption (scryptSync + per-secret AAD)
// ============================================================================
function getPortableProjectSeed(): string {
  // Deterministic across server migrations / Hostinger container wipes for this SYOMAX deployment
  return `syomax-cloud-vault-v2::${PROJECT_ID}::${DATABASE_ID}::${APP_ID}`;
}

function getEncryptionSeedPrimary(): { seed: string; keyMode: 'env_master' | 'project_bound' } {
  loadServerEnvOnce();
  const explicitMaster = String(process.env.SYOMAX_VAULT_MASTER_KEY || '').trim();
  if (explicitMaster.length >= 16) {
    return { seed: `env-master::${explicitMaster}::${PROJECT_ID}`, keyMode: 'env_master' };
  }
  const sessionSecret = String(process.env.SESSION_SECRET || '').trim();
  if (sessionSecret.length >= 16) {
    return { seed: `env-session::${sessionSecret}::${PROJECT_ID}`, keyMode: 'env_master' };
  }
  return { seed: getPortableProjectSeed(), keyMode: 'project_bound' };
}

function getAllCloudDecryptionSeeds(): string[] {
  loadServerEnvOnce();
  const seeds: string[] = [];
  const add = (s: string) => {
    if (s && !seeds.includes(s)) seeds.push(s);
  };

  const explicitMaster = String(process.env.SYOMAX_VAULT_MASTER_KEY || '').trim();
  if (explicitMaster.length >= 16) {
    add(`env-master::${explicitMaster}::${PROJECT_ID}`);
  }
  const sessionSecret = String(process.env.SESSION_SECRET || '').trim();
  if (sessionSecret.length >= 16) {
    add(`env-session::${sessionSecret}::${PROJECT_ID}`);
  }
  add(getPortableProjectSeed());
  return seeds;
}

function deriveEnvelopeKey(seed: string, salt: Buffer): Buffer {
  return crypto.scryptSync(seed, salt, 32, { N: 16384, r: 8, p: 1 });
}

export function encryptCloudSecretEnvelope(
  plaintext: string,
  slotName: CloudSecretSlotName
): string {
  const clean = String(plaintext || '').trim();
  if (!clean) return '';
  if (clean.startsWith(CLOUD_ENVELOPE_PREFIX)) return clean;

  const { seed } = getEncryptionSeedPrimary();
  const salt = crypto.randomBytes(16);
  const iv = crypto.randomBytes(12);
  const key = deriveEnvelopeKey(seed, salt);
  const aad = Buffer.from(`syomax:cloud_vault:v2:${slotName}`, 'utf8');

  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  cipher.setAAD(aad);
  const encrypted = Buffer.concat([cipher.update(clean, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();

  return `${CLOUD_ENVELOPE_PREFIX}${salt.toString('hex')}:${iv.toString('hex')}:${tag.toString('hex')}:${encrypted.toString('hex')}`;
}

export function decryptCloudSecretEnvelope(
  envelope: string | undefined | null,
  slotName: CloudSecretSlotName
): string {
  const raw = String(envelope || '').trim();
  if (!raw || !raw.startsWith(CLOUD_ENVELOPE_PREFIX)) {
    return '';
  }

  const parts = raw.slice(CLOUD_ENVELOPE_PREFIX.length).split(':');
  if (parts.length !== 4) {
    return '';
  }

  try {
    const [saltHex, ivHex, tagHex, cipherHex] = parts;
    const salt = Buffer.from(saltHex, 'hex');
    const iv = Buffer.from(ivHex, 'hex');
    const tag = Buffer.from(tagHex, 'hex');
    const ciphertext = Buffer.from(cipherHex, 'hex');
    const aad = Buffer.from(`syomax:cloud_vault:v2:${slotName}`, 'utf8');

    for (const seed of getAllCloudDecryptionSeeds()) {
      try {
        const key = deriveEnvelopeKey(seed, salt);
        const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
        decipher.setAAD(aad);
        decipher.setAuthTag(tag);
        const decrypted = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
        const val = decrypted.toString('utf8').trim();
        if (val) return val;
      } catch {
        // Try next candidate seed
      }
    }
  } catch {
    return '';
  }

  return '';
}

// ============================================================================
// 2. Native Google Cloud Secret Manager Adapter (Zero Extra Dependencies)
//    Automatically activates on GCP / Cloud Run / App Hosting with ADC or token,
//    and fast-fails (<150ms cached) when running outside GCP (e.g., Hostinger).
// ============================================================================
let gcpMetadataProbeResult: { checkedAt: number; token: string | null; available: boolean } = {
  checkedAt: 0,
  token: null,
  available: false,
};

async function getGcpSecretManagerAccessToken(): Promise<string | null> {
  loadServerEnvOnce();

  const explicitToken = String(process.env.GOOGLE_SECRET_MANAGER_ACCESS_TOKEN || '').trim();
  if (explicitToken) {
    return explicitToken;
  }

  const now = Date.now();
  // Cache negative probe for 10 minutes and positive token for 5 minutes
  const ttl = gcpMetadataProbeResult.available ? 5 * 60 * 1000 : 10 * 60 * 1000;
  if (gcpMetadataProbeResult.checkedAt > 0 && now - gcpMetadataProbeResult.checkedAt < ttl) {
    return gcpMetadataProbeResult.token;
  }

  try {
    const res = await fetch(
      'http://metadata.google.internal/computeMetadata/v1/instance/service-accounts/default/token',
      {
        headers: { 'Metadata-Flavor': 'Google' },
        signal: AbortSignal.timeout(200),
      }
    );
    if (!res.ok) {
      gcpMetadataProbeResult = { checkedAt: now, token: null, available: false };
      return null;
    }
    const json = (await res.json()) as { access_token?: string };
    const tok = typeof json?.access_token === 'string' ? json.access_token.trim() : '';
    gcpMetadataProbeResult = {
      checkedAt: now,
      token: tok || null,
      available: Boolean(tok),
    };
    return tok || null;
  } catch {
    gcpMetadataProbeResult = { checkedAt: now, token: null, available: false };
    return null;
  }
}

export async function readSecretFromGcpSecretManager(
  secretName: CloudSecretSlotName
): Promise<string | null> {
  if (!PROJECT_ID) return null;
  const token = await getGcpSecretManagerAccessToken();
  if (!token) return null;

  try {
    const url = `https://secretmanager.googleapis.com/v1/projects/${encodeURIComponent(
      PROJECT_ID
    )}/secrets/${encodeURIComponent(secretName)}/versions/latest:access`;
    const res = await fetch(url, {
      method: 'GET',
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: 'application/json',
      },
      signal: AbortSignal.timeout(4000),
    });
    if (!res.ok) return null;
    const json = (await res.json()) as { payload?: { data?: string } };
    const b64 = json?.payload?.data;
    if (!b64 || typeof b64 !== 'string') return null;
    const decoded = Buffer.from(b64, 'base64').toString('utf8').trim();
    return decoded || null;
  } catch {
    return null;
  }
}

export async function writeSecretToGcpSecretManager(
  secretName: CloudSecretSlotName,
  secretValue: string
): Promise<boolean> {
  const clean = String(secretValue || '').trim();
  if (!PROJECT_ID || !clean) return false;
  const token = await getGcpSecretManagerAccessToken();
  if (!token) return false;

  const secretBaseUrl = `https://secretmanager.googleapis.com/v1/projects/${encodeURIComponent(
    PROJECT_ID
  )}/secrets`;

  try {
    // Ensure the secret container exists (409 ALREADY_EXISTS is expected and fine)
    const createRes = await fetch(
      `${secretBaseUrl}?secretId=${encodeURIComponent(secretName)}`,
      {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ replication: { automatic: {} } }),
        signal: AbortSignal.timeout(4000),
      }
    );
    if (!createRes.ok && createRes.status !== 409) {
      return false;
    }

    // Add the new secret version
    const addRes = await fetch(
      `${secretBaseUrl}/${encodeURIComponent(secretName)}:addVersion`,
      {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          payload: {
            data: Buffer.from(clean, 'utf8').toString('base64'),
          },
        }),
        signal: AbortSignal.timeout(4000),
      }
    );
    return addRes.ok;
  } catch {
    return false;
  }
}

// ============================================================================
// 3. Super-Admin-Only Encrypted Cloud Vault in Firestore
//    (`platform_settings/secure_secrets_vault` — ZERO plaintext, merge-safe!)
// ============================================================================
export async function persistAssistantSecretToCloudVault(params: {
  apiKey: string;
  maskedKey: string;
  connectionStatus: string;
  connectionMessage: string;
  verifiedAt?: string | null;
  verifiedModel?: string | null;
  actorName: string;
}): Promise<{ gcpSaved: boolean; firestoreVaultSaved: boolean; firestoreVerified: boolean }> {
  const cleanKey = String(params.apiKey || '').trim();
  if (!cleanKey) {
    return { gcpSaved: false, firestoreVaultSaved: false, firestoreVerified: false };
  }

  const gcpSaved = await writeSecretToGcpSecretManager('SYOMAX_ASSISTANT_API_KEY', cleanKey).catch(
    () => false
  );

  const ctx = getActiveFirebaseAuthContext();
  if (!ctx.firebaseIdToken || !ctx.uid || !ctx.emailVerified || ctx.verifiedAdminRole !== 'master_super_admin') {
    return { gcpSaved, firestoreVaultSaved: false, firestoreVerified: false };
  }

  const existing =
    (await getDocFromFirebaseServer<CloudSecretsVaultSnapshot>(
      CLOUD_VAULT_COLLECTION,
      CLOUD_VAULT_DOC_ID
    ).catch(() => null)) || ({} as Partial<CloudSecretsVaultSnapshot>);

  const nowIso = new Date().toISOString();
  const envelope = encryptCloudSecretEnvelope(cleanKey, 'SYOMAX_ASSISTANT_API_KEY');

  const mergedPayload: Record<string, any> = {
    ...existing,
    id: CLOUD_VAULT_DOC_ID,
    vaultVersion: 2,
    assistantCipherEnvelope: envelope,
    assistantMasked: params.maskedKey,
    assistantStatus: params.connectionStatus,
    assistantStatusMessage: params.connectionMessage,
    assistantVerifiedAt: params.verifiedAt ?? null,
    assistantVerifiedModel: params.verifiedModel ?? null,
    assistantUpdatedAt: nowIso,
    assistantUpdatedBy: String(params.actorName || 'Super Admin').slice(0, 160),
    updatedBy: String(params.actorName || 'Super Admin').slice(0, 160),
    _updatedAt: nowIso,
  };

  const firestoreVaultSaved = await saveDocToFirebaseServer(
    CLOUD_VAULT_COLLECTION,
    CLOUD_VAULT_DOC_ID,
    mergedPayload
  ).catch(() => false);

  let firestoreVerified = false;
  if (firestoreVaultSaved) {
    const readBack = await getDocFromFirebaseServer<CloudSecretsVaultSnapshot>(
      CLOUD_VAULT_COLLECTION,
      CLOUD_VAULT_DOC_ID
    ).catch(() => null);
    const decryptedBack = decryptCloudSecretEnvelope(
      readBack?.assistantCipherEnvelope,
      'SYOMAX_ASSISTANT_API_KEY'
    );
    firestoreVerified = Boolean(decryptedBack && decryptedBack === cleanKey);
  }

  return { gcpSaved, firestoreVaultSaved, firestoreVerified };
}

export async function clearAssistantSecretFromCloudVault(actorName: string): Promise<boolean> {
  const ctx = getActiveFirebaseAuthContext();
  if (!ctx.firebaseIdToken || !ctx.uid || !ctx.emailVerified || ctx.verifiedAdminRole !== 'master_super_admin') {
    return false;
  }

  const existing = await getDocFromFirebaseServer<CloudSecretsVaultSnapshot>(
    CLOUD_VAULT_COLLECTION,
    CLOUD_VAULT_DOC_ID
  ).catch(() => null);
  if (!existing) return true;

  const nowIso = new Date().toISOString();
  const mergedPayload: Record<string, any> = {
    ...existing,
    id: CLOUD_VAULT_DOC_ID,
    vaultVersion: 2,
    assistantCipherEnvelope: '',
    assistantMasked: '',
    assistantStatus: 'not_configured',
    assistantStatusMessage: '',
    assistantVerifiedAt: null,
    assistantVerifiedModel: null,
    assistantUpdatedAt: nowIso,
    assistantUpdatedBy: String(actorName || 'Super Admin').slice(0, 160),
    updatedBy: String(actorName || 'Super Admin').slice(0, 160),
    _updatedAt: nowIso,
  };

  return saveDocToFirebaseServer(CLOUD_VAULT_COLLECTION, CLOUD_VAULT_DOC_ID, mergedPayload).catch(
    () => false
  );
}

export async function persistPayPalSecretsToCloudVault(params: {
  mode: 'sandbox' | 'live';
  live?: {
    clientId?: string;
    clientSecret?: string;
    secretMasked?: string;
    businessEmail?: string;
    webhookId?: string;
    isConnected?: boolean;
    lastTestedAt?: string | null;
  };
  sandbox?: {
    clientId?: string;
    clientSecret?: string;
    secretMasked?: string;
    businessEmail?: string;
    webhookId?: string;
    isConnected?: boolean;
    lastTestedAt?: string | null;
  };
  actorName: string;
}): Promise<{ gcpSaved: boolean; firestoreVaultSaved: boolean; firestoreVerified: boolean }> {
  let gcpSaved = false;
  const cleanLiveSecret = String(params.live?.clientSecret || '').trim();
  const cleanSandboxSecret = String(params.sandbox?.clientSecret || '').trim();

  if (cleanLiveSecret) {
    const ok = await writeSecretToGcpSecretManager('PAYPAL_LIVE_CLIENT_SECRET', cleanLiveSecret).catch(
      () => false
    );
    if (ok) gcpSaved = true;
  }
  if (cleanSandboxSecret) {
    const ok = await writeSecretToGcpSecretManager(
      'PAYPAL_SANDBOX_CLIENT_SECRET',
      cleanSandboxSecret
    ).catch(() => false);
    if (ok) gcpSaved = true;
  }

  const ctx = getActiveFirebaseAuthContext();
  const hasVerifiedMasterToken = Boolean(
    ctx.firebaseIdToken && ctx.uid && ctx.emailVerified && ctx.verifiedAdminRole === 'master_super_admin'
  );
  let overrideAuth: FirestoreOverrideAuth | undefined;
  if (!hasVerifiedMasterToken) {
    if (!ctx.authorizedSuperAdmin) {
      return { gcpSaved, firestoreVaultSaved: false, firestoreVerified: false };
    }
    const saAuth = await getSuperAdminFirebaseOverrideAuth().catch(() => undefined);
    if (!saAuth?.idToken || !saAuth?.uid) {
      return { gcpSaved, firestoreVaultSaved: false, firestoreVerified: false };
    }
    overrideAuth = {
      idToken: saAuth.idToken,
      uid: saAuth.uid,
      isSuperAdminOverride: true,
    };
  }

  const existing =
    (await getDocFromFirebaseServer<CloudSecretsVaultSnapshot>(
      CLOUD_VAULT_COLLECTION,
      CLOUD_VAULT_DOC_ID,
      undefined,
      overrideAuth
    ).catch(() => null)) || ({} as Partial<CloudSecretsVaultSnapshot>);

  const nowIso = new Date().toISOString();

  // Strictly preserve existing encrypted envelopes whenever incoming secret is empty
  const nextLiveEnvelope = cleanLiveSecret
    ? encryptCloudSecretEnvelope(cleanLiveSecret, 'PAYPAL_LIVE_CLIENT_SECRET')
    : existing.paypalLiveCipherEnvelope || '';
  const nextSandboxEnvelope = cleanSandboxSecret
    ? encryptCloudSecretEnvelope(cleanSandboxSecret, 'PAYPAL_SANDBOX_CLIENT_SECRET')
    : existing.paypalSandboxCipherEnvelope || '';

  const mergedPayload: Record<string, any> = {
    ...existing,
    id: CLOUD_VAULT_DOC_ID,
    vaultVersion: 2,
    paypalMode: params.mode,
    paypalLiveClientId:
      params.live?.clientId !== undefined ? params.live.clientId : existing.paypalLiveClientId || '',
    paypalLiveCipherEnvelope: nextLiveEnvelope,
    paypalLiveMasked:
      params.live?.secretMasked !== undefined && params.live.secretMasked
        ? params.live.secretMasked
        : existing.paypalLiveMasked || '',
    paypalLiveEmail:
      params.live?.businessEmail !== undefined
        ? params.live.businessEmail
        : existing.paypalLiveEmail || '',
    paypalLiveWebhookId:
      params.live?.webhookId !== undefined
        ? params.live.webhookId
        : existing.paypalLiveWebhookId || '',
    paypalLiveConnected:
      params.live?.isConnected !== undefined
        ? Boolean(params.live.isConnected)
        : Boolean(existing.paypalLiveConnected),
    paypalLiveTestedAt:
      params.live?.lastTestedAt !== undefined
        ? params.live.lastTestedAt
        : existing.paypalLiveTestedAt || null,

    paypalSandboxClientId:
      params.sandbox?.clientId !== undefined
        ? params.sandbox.clientId
        : existing.paypalSandboxClientId || '',
    paypalSandboxCipherEnvelope: nextSandboxEnvelope,
    paypalSandboxMasked:
      params.sandbox?.secretMasked !== undefined && params.sandbox.secretMasked
        ? params.sandbox.secretMasked
        : existing.paypalSandboxMasked || '',
    paypalSandboxEmail:
      params.sandbox?.businessEmail !== undefined
        ? params.sandbox.businessEmail
        : existing.paypalSandboxEmail || '',
    paypalSandboxWebhookId:
      params.sandbox?.webhookId !== undefined
        ? params.sandbox.webhookId
        : existing.paypalSandboxWebhookId || '',
    paypalSandboxConnected:
      params.sandbox?.isConnected !== undefined
        ? Boolean(params.sandbox.isConnected)
        : Boolean(existing.paypalSandboxConnected),
    paypalSandboxTestedAt:
      params.sandbox?.lastTestedAt !== undefined
        ? params.sandbox.lastTestedAt
        : existing.paypalSandboxTestedAt || null,

    updatedBy: String(params.actorName || 'Super Admin').slice(0, 160),
    _updatedAt: nowIso,
  };

  const firestoreVaultSaved = await saveDocToFirebaseServer(
    CLOUD_VAULT_COLLECTION,
    CLOUD_VAULT_DOC_ID,
    mergedPayload,
    overrideAuth
  ).catch(() => false);

  let firestoreVerified = false;
  if (firestoreVaultSaved) {
    const readBack = await getDocFromFirebaseServer<CloudSecretsVaultSnapshot>(
      CLOUD_VAULT_COLLECTION,
      CLOUD_VAULT_DOC_ID,
      undefined,
      overrideAuth
    ).catch(() => null);
    const liveOk =
      !cleanLiveSecret ||
      decryptCloudSecretEnvelope(readBack?.paypalLiveCipherEnvelope, 'PAYPAL_LIVE_CLIENT_SECRET') ===
        cleanLiveSecret;
    const sandboxOk =
      !cleanSandboxSecret ||
      decryptCloudSecretEnvelope(
        readBack?.paypalSandboxCipherEnvelope,
        'PAYPAL_SANDBOX_CLIENT_SECRET'
      ) === cleanSandboxSecret;
    firestoreVerified = Boolean(readBack && liveOk && sandboxOk);
  }

  return { gcpSaved, firestoreVaultSaved, firestoreVerified };
}

/**
 * Fetches and decrypts secrets from Google Cloud Secret Manager and/or
 * the Super-Admin-only Encrypted Cloud Vault (`platform_settings/secure_secrets_vault`)
 * so a freshly deployed Hostinger container or migrated server recovers all secrets automatically.
 */
export async function fetchDecryptedCloudSecretsBundle(options?: {
  allowServerVaultAuth?: boolean;
}): Promise<DecryptedCloudSecretsBundle> {
  const allowServerVaultAuth = options?.allowServerVaultAuth !== false;
  const result: DecryptedCloudSecretsBundle = {
    found: false,
    source: 'none',
  };

  // 1. Try Google Cloud Secret Manager first (works even on cold unauthenticated boot on GCP)
  const [gcpAssistant, gcpLive, gcpSandbox] = await Promise.all([
    readSecretFromGcpSecretManager('SYOMAX_ASSISTANT_API_KEY').catch(() => null),
    readSecretFromGcpSecretManager('PAYPAL_LIVE_CLIENT_SECRET').catch(() => null),
    readSecretFromGcpSecretManager('PAYPAL_SANDBOX_CLIENT_SECRET').catch(() => null),
  ]);

  if (gcpAssistant) {
    result.assistantApiKey = gcpAssistant;
    result.found = true;
    result.source = 'gcp_secret_manager';
  }
  if (gcpLive) {
    result.paypalLive = { ...(result.paypalLive || {}), clientSecret: gcpLive };
    result.found = true;
    result.source = 'gcp_secret_manager';
  }
  if (gcpSandbox) {
    result.paypalSandbox = { ...(result.paypalSandbox || {}), clientSecret: gcpSandbox };
    result.found = true;
    result.source = 'gcp_secret_manager';
  }

  // 2. Try Super-Admin-only Encrypted Cloud Vault in Firestore:
  //    - Uses verified master_super_admin Firebase ID token when present on the request
  //    - Otherwise falls back strictly server-side to the outside-build encrypted Super Admin
  //      refresh-token vault (`super_admin_auth_vault.json`) so cold boots, public checkouts,
  //      and password-only Super Admin sessions auto-recover PayPal LIVE seamlessly without
  //      ever exposing decrypted secrets over HTTP.
  const ctx = getActiveFirebaseAuthContext();
  const hasVerifiedMasterToken = Boolean(
    ctx.firebaseIdToken && ctx.uid && ctx.emailVerified && ctx.verifiedAdminRole === 'master_super_admin'
  );
  let vaultReadAuthorized = hasVerifiedMasterToken;
  let readOverrideAuth: FirestoreOverrideAuth | undefined;

  if (!vaultReadAuthorized && allowServerVaultAuth) {
    const saAuth = await getSuperAdminFirebaseOverrideAuth().catch(() => undefined);
    if (saAuth?.idToken && saAuth?.uid) {
      vaultReadAuthorized = true;
      readOverrideAuth = {
        idToken: saAuth.idToken,
        uid: saAuth.uid,
        isSuperAdminOverride: true,
      };
    }
  }

  if (vaultReadAuthorized) {
    const cloudDoc = await getDocFromFirebaseServer<CloudSecretsVaultSnapshot>(
      CLOUD_VAULT_COLLECTION,
      CLOUD_VAULT_DOC_ID,
      undefined,
      readOverrideAuth
    ).catch(() => null);

    if (cloudDoc && typeof cloudDoc === 'object') {
      const decAssistant = decryptCloudSecretEnvelope(
        cloudDoc.assistantCipherEnvelope,
        'SYOMAX_ASSISTANT_API_KEY'
      );
      if (decAssistant && !result.assistantApiKey) {
        result.assistantApiKey = decAssistant;
        result.found = true;
        if (result.source === 'none') result.source = 'firestore_encrypted_vault';
      }
      if (decAssistant) {
        result.assistantMeta = {
          masked: cloudDoc.assistantMasked,
          status: cloudDoc.assistantStatus,
          statusMessage: cloudDoc.assistantStatusMessage,
          verifiedAt: cloudDoc.assistantVerifiedAt ?? null,
          verifiedModel: cloudDoc.assistantVerifiedModel ?? null,
          updatedAt: cloudDoc.assistantUpdatedAt ?? null,
          updatedBy: cloudDoc.assistantUpdatedBy ?? null,
        };
      }

      const decLive = decryptCloudSecretEnvelope(
        cloudDoc.paypalLiveCipherEnvelope,
        'PAYPAL_LIVE_CLIENT_SECRET'
      );
      const decSandbox = decryptCloudSecretEnvelope(
        cloudDoc.paypalSandboxCipherEnvelope,
        'PAYPAL_SANDBOX_CLIENT_SECRET'
      );

      if (cloudDoc.paypalMode === 'live' || cloudDoc.paypalMode === 'sandbox') {
        result.paypalMode = cloudDoc.paypalMode;
      }

      if (decLive || cloudDoc.paypalLiveClientId) {
        result.paypalLive = {
          clientId: cloudDoc.paypalLiveClientId || result.paypalLive?.clientId || '',
          clientSecret: result.paypalLive?.clientSecret || decLive || '',
          businessEmail: cloudDoc.paypalLiveEmail || '',
          webhookId: cloudDoc.paypalLiveWebhookId || '',
          isConnected: Boolean(cloudDoc.paypalLiveConnected),
          lastTestedAt: cloudDoc.paypalLiveTestedAt ?? null,
        };
        if (decLive) {
          result.found = true;
          if (result.source === 'none') result.source = 'firestore_encrypted_vault';
        }
      }

      if (decSandbox || cloudDoc.paypalSandboxClientId) {
        result.paypalSandbox = {
          clientId: cloudDoc.paypalSandboxClientId || result.paypalSandbox?.clientId || '',
          clientSecret: result.paypalSandbox?.clientSecret || decSandbox || '',
          businessEmail: cloudDoc.paypalSandboxEmail || '',
          webhookId: cloudDoc.paypalSandboxWebhookId || '',
          isConnected: Boolean(cloudDoc.paypalSandboxConnected),
          lastTestedAt: cloudDoc.paypalSandboxTestedAt ?? null,
        };
        if (decSandbox) {
          result.found = true;
          if (result.source === 'none') result.source = 'firestore_encrypted_vault';
        }
      }
    }
  }

  return result;
}

function parseMasterAdminCredentialPayload(raw: string | null | undefined): CloudMasterAdminCredentialRecord | null {
  if (!raw || typeof raw !== 'string') return null;
  try {
    const parsed = JSON.parse(raw);
    const hash = typeof parsed?.hash === 'string' ? parsed.hash.trim() : '';
    const salt = typeof parsed?.salt === 'string' ? parsed.salt.trim() : '';
    if (!hash || !salt) return null;
    return {
      hash,
      salt,
      credentialsUpdatedAt:
        typeof parsed.credentialsUpdatedAt === 'string' && parsed.credentialsUpdatedAt.trim()
          ? parsed.credentialsUpdatedAt.trim()
          : undefined,
      updatedAt:
        typeof parsed.updatedAt === 'string' && parsed.updatedAt.trim()
          ? parsed.updatedAt.trim()
          : undefined,
      updatedBy:
        typeof parsed.updatedBy === 'string' && parsed.updatedBy.trim()
          ? parsed.updatedBy.trim()
          : undefined,
    };
  } catch {
    return null;
  }
}

/**
 * Persists ONLY the salted scrypt hash+salt (never plaintext) of the Super Admin credential
 * into GCP Secret Manager and the Super-Admin-only Encrypted Cloud Vault (`platform_settings/secure_secrets_vault`)
 * so Super Admin password login survives container restarts, redeploys, browser switches, and cache wipes.
 */
export async function persistMasterAdminHashToCloudVault(params: {
  hash: string;
  salt: string;
  credentialsUpdatedAt?: string;
  actorName: string;
}): Promise<{ gcpSaved: boolean; firestoreVaultSaved: boolean }> {
  const cleanHash = String(params.hash || '').trim();
  const cleanSalt = String(params.salt || '').trim();
  if (!cleanHash || !cleanSalt) {
    return { gcpSaved: false, firestoreVaultSaved: false };
  }

  const nowIso = new Date().toISOString();
  const serializedRecord = JSON.stringify({
    hash: cleanHash,
    salt: cleanSalt,
    credentialsUpdatedAt: params.credentialsUpdatedAt || nowIso,
    updatedAt: nowIso,
    updatedBy: String(params.actorName || 'Super Admin').slice(0, 160),
  });

  const gcpSaved = await writeSecretToGcpSecretManager(
    'SYOMAX_MASTER_ADMIN_CREDENTIAL',
    serializedRecord
  ).catch(() => false);

  const ctx = getActiveFirebaseAuthContext();
  if (!ctx.firebaseIdToken || !ctx.uid || !ctx.emailVerified || ctx.verifiedAdminRole !== 'master_super_admin') {
    return { gcpSaved, firestoreVaultSaved: false };
  }

  const existing =
    (await getDocFromFirebaseServer<CloudSecretsVaultSnapshot>(
      CLOUD_VAULT_COLLECTION,
      CLOUD_VAULT_DOC_ID
    ).catch(() => null)) || ({} as Partial<CloudSecretsVaultSnapshot>);

  const envelope = encryptCloudSecretEnvelope(serializedRecord, 'SYOMAX_MASTER_ADMIN_CREDENTIAL');
  const mergedPayload: Record<string, any> = {
    ...existing,
    id: CLOUD_VAULT_DOC_ID,
    vaultVersion: 2,
    masterAdminCredentialEnvelope: envelope,
    masterAdminCredentialsUpdatedAt: params.credentialsUpdatedAt || nowIso,
    masterAdminUpdatedBy: String(params.actorName || 'Super Admin').slice(0, 160),
    updatedBy: String(params.actorName || 'Super Admin').slice(0, 160),
    _updatedAt: nowIso,
  };

  const firestoreVaultSaved = await saveDocToFirebaseServer(
    CLOUD_VAULT_COLLECTION,
    CLOUD_VAULT_DOC_ID,
    mergedPayload
  ).catch(() => false);

  return { gcpSaved, firestoreVaultSaved };
}

/**
 * Recovers the Super Admin's salted scrypt hash+salt from GCP Secret Manager and/or
 * the Super-Admin-only Encrypted Cloud Vault (`platform_settings/secure_secrets_vault`).
 */
export async function fetchMasterAdminHashFromCloudVault(): Promise<{
  found: boolean;
  source: 'gcp_secret_manager' | 'firestore_encrypted_vault' | 'none';
  record?: CloudMasterAdminCredentialRecord;
}> {
  const gcpRaw = await readSecretFromGcpSecretManager('SYOMAX_MASTER_ADMIN_CREDENTIAL').catch(
    () => null
  );
  const gcpParsed = parseMasterAdminCredentialPayload(gcpRaw);

  const ctx = getActiveFirebaseAuthContext();
  let fsParsed: CloudMasterAdminCredentialRecord | null = null;
  if (ctx.firebaseIdToken && ctx.uid && ctx.emailVerified && ctx.verifiedAdminRole === 'master_super_admin') {
    const cloudDoc = await getDocFromFirebaseServer<CloudSecretsVaultSnapshot>(
      CLOUD_VAULT_COLLECTION,
      CLOUD_VAULT_DOC_ID
    ).catch(() => null);
    if (cloudDoc?.masterAdminCredentialEnvelope) {
      const decrypted = decryptCloudSecretEnvelope(
        cloudDoc.masterAdminCredentialEnvelope,
        'SYOMAX_MASTER_ADMIN_CREDENTIAL'
      );
      fsParsed = parseMasterAdminCredentialPayload(decrypted);
    }
  }

  if (gcpParsed && fsParsed) {
    const gcpTs = Date.parse(gcpParsed.credentialsUpdatedAt || gcpParsed.updatedAt || '0') || 0;
    const fsTs = Date.parse(fsParsed.credentialsUpdatedAt || fsParsed.updatedAt || '0') || 0;
    if (fsTs >= gcpTs) {
      return { found: true, source: 'firestore_encrypted_vault', record: fsParsed };
    }
    return { found: true, source: 'gcp_secret_manager', record: gcpParsed };
  }
  if (fsParsed) {
    return { found: true, source: 'firestore_encrypted_vault', record: fsParsed };
  }
  if (gcpParsed) {
    return { found: true, source: 'gcp_secret_manager', record: gcpParsed };
  }
  return { found: false, source: 'none' };
}
