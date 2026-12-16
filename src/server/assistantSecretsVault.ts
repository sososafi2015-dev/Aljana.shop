import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import {
  encryptVaultSecret,
  getDataDir,
  getDetectedEnvVarNames,
  getPersistentMirrorDirs,
  isPersistentMirrorAvailable,
  loadServerEnvOnce,
  readAllVaultFileCandidates,
  refreshServerEnvIfMissing,
  resolveEnvVarSource,
  tryDecryptVaultSecret,
  writeVaultFileWithPersistentMirror,
} from './persistentSecretsVault';
import {
  clearAssistantSecretFromCloudVault,
  fetchDecryptedCloudSecretsBundle,
  persistAssistantSecretToCloudVault,
} from './cloudSecretsVault';

export const DEDICATED_ASSISTANT_ENV_VAR = 'SYOMAX_ASSISTANT_API_KEY';
export const FALLBACK_ASSISTANT_ENV_VAR = 'GEMINI_API_KEY';
export const ASSISTANT_API_KEY_ENV_CANDIDATES = [
  DEDICATED_ASSISTANT_ENV_VAR,
  FALLBACK_ASSISTANT_ENV_VAR,
];

const ASSISTANT_SECRETS_FILENAME = 'syomax_assistant_secrets.json';
const HOST_BASELINE_SYMBOL = Symbol.for('syomax.assistant.hostDedicatedEnvBaseline');
const VAULT_INJECTED_SYMBOL = Symbol.for('syomax.assistant.vaultInjectedEnvValue');

export type AssistantApiKeySource =
  | 'dedicated_env'
  | 'gemini_env'
  | 'dotenv_file'
  | 'encrypted_server_vault'
  | 'none';

export type AssistantApiKeyConnectionStatus =
  | 'connected'
  | 'invalid'
  | 'quota_exceeded'
  | 'billing_depleted'
  | 'error'
  | 'untested'
  | 'not_configured';

interface StoredAssistantSecretsRecord {
  version: number;
  envVarName: string;
  encryptedApiKey: string;
  maskedKey: string;
  keyFingerprint: string;
  hostDedicatedFingerprintAtSave: string;
  preferVaultOverHostEnv: boolean;
  connectionStatus: AssistantApiKeyConnectionStatus;
  connectionMessage: string;
  lastVerifiedAt: string | null;
  lastVerifiedModel: string | null;
  updatedAt: string;
  updatedBy: string;
  cloudVaultSynced?: boolean;
  gcpSecretManagerSynced?: boolean;
}

export interface AssistantApiKeyStatusPayload {
  configured: boolean;
  maskedKey: string;
  activeEnvVarName: string;
  dedicatedEnvVarName: string;
  source: AssistantApiKeySource;
  detectedEnvVarNames: string[];
  persistentMirrorActive: boolean;
  cloudVaultSynced: boolean;
  gcpSecretManagerSynced: boolean;
  hasDedicatedVaultKey: boolean;
  hasPlatformEnvFallback: boolean;
  connectionStatus: AssistantApiKeyConnectionStatus;
  connectionMessage: string;
  lastVerifiedAt: string | null;
  lastVerifiedModel: string | null;
  updatedAt: string | null;
  updatedBy: string | null;
  vaultDecryptionWarning: boolean;
}

export interface ResolvedAssistantApiKey {
  apiKey: string;
  source: AssistantApiKeySource;
  activeEnvVarName: string;
  hasDedicatedVaultKey: boolean;
  hasPlatformEnvFallback: boolean;
  vaultDecryptionWarning: boolean;
  storedRecord: StoredAssistantSecretsRecord | null;
}

function getGlobalStore(): Record<PropertyKey, any> {
  return globalThis as Record<PropertyKey, any>;
}

function captureHostDedicatedEnvBaselineOnce(): string {
  loadServerEnvOnce();
  const g = getGlobalStore();
  if (typeof g[HOST_BASELINE_SYMBOL] !== 'string') {
    const current = String(process.env[DEDICATED_ASSISTANT_ENV_VAR] || '').trim();
    g[HOST_BASELINE_SYMBOL] = current;
  }
  return g[HOST_BASELINE_SYMBOL] as string;
}

function getCurrentHostDedicatedEnvValue(): string {
  refreshServerEnvIfMissing([DEDICATED_ASSISTANT_ENV_VAR]);
  const baseline = captureHostDedicatedEnvBaselineOnce();
  const g = getGlobalStore();
  const injectedByVault = typeof g[VAULT_INJECTED_SYMBOL] === 'string' ? g[VAULT_INJECTED_SYMBOL] : '';
  const liveEnvVal = String(process.env[DEDICATED_ASSISTANT_ENV_VAR] || '').trim();

  // If the current process.env value is the one we hydrated from our encrypted vault,
  // treat the true external host env value as the captured baseline.
  if (injectedByVault && liveEnvVal === injectedByVault) {
    return baseline;
  }
  return liveEnvVal;
}

function sha256Short(value: string): string {
  const clean = String(value || '').trim();
  if (!clean) return '';
  return crypto.createHash('sha256').update(clean).digest('hex').slice(0, 24);
}

/**
 * Produces a strictly redacted mask for UI display (never reveals the full secret).
 */
export function maskSecretApiKey(rawKey?: string | null): string {
  const clean = String(rawKey || '').trim();
  if (!clean) return '';
  if (clean.length < 12) {
    return '••••••••••••';
  }
  const prefix = clean.slice(0, 4);
  const suffix = clean.slice(-4);
  return `${prefix}••••••••••••${suffix}`;
}

/**
 * Scrubs any literal secret values and common API key patterns from error text or log messages
 * so credentials can NEVER appear in server logs, stack traces, or HTTP responses.
 */
export function scrubSecretFromText(rawText: unknown, extraSecrets: string[] = []): string {
  let out = String(rawText ?? '');
  if (!out) return '';

  const secretsToScrub = new Set<string>();
  for (const s of extraSecrets) {
    const clean = String(s || '').trim();
    if (clean.length >= 8) secretsToScrub.add(clean);
  }
  const envDedicated = String(process.env[DEDICATED_ASSISTANT_ENV_VAR] || '').trim();
  const envFallback = String(process.env[FALLBACK_ASSISTANT_ENV_VAR] || '').trim();
  if (envDedicated.length >= 8) secretsToScrub.add(envDedicated);
  if (envFallback.length >= 8) secretsToScrub.add(envFallback);

  for (const secret of secretsToScrub) {
    if (out.includes(secret)) {
      out = out.split(secret).join('[REDACTED_API_KEY]');
    }
  }

  // Scrub Google/Gemini/generic API key patterns and query parameters
  out = out.replace(/([?&]key=)[^&\s"'`]+/gi, '$1[REDACTED_API_KEY]');
  out = out.replace(/\bAIza[0-9A-Za-z_\-]{16,}\b/g, '[REDACTED_API_KEY]');
  out = out.replace(/\bAQ\.[0-9A-Za-z_\-]{16,}\b/g, '[REDACTED_API_KEY]');
  out = out.replace(/\bsk-[0-9A-Za-z_\-]{16,}\b/g, '[REDACTED_API_KEY]');
  out = out.replace(/\bBearer\s+[0-9A-Za-z._\-]{16,}\b/gi, 'Bearer [REDACTED_TOKEN]');

  return out;
}

/**
 * Validates the basic syntax of a user-provided API key before testing/saving.
 */
export function validateApiKeyFormat(rawKey: unknown): { ok: boolean; cleaned?: string; error?: string } {
  if (typeof rawKey !== 'string') {
    return { ok: false, error: 'يرجى إدخال مفتاح API صالح كنص.' };
  }
  const cleaned = rawKey.trim();
  if (!cleaned) {
    return { ok: false, error: 'حقل مفتاح API فارغ. يرجى إدخال المفتاح أولاً.' };
  }
  if (cleaned.length < 16 || cleaned.length > 256) {
    return { ok: false, error: 'طول مفتاح API غير صالح. يرجى التأكد من نسخ المفتاح كاملاً دون نقصان.' };
  }
  if (/[\s\r\n\t\0]/.test(cleaned)) {
    return { ok: false, error: 'مفتاح API يجب ألا يحتوي على مسافات أو أسطر جديدة.' };
  }
  if (/^•+$/.test(cleaned) || cleaned.includes('••••')) {
    return { ok: false, error: 'يرجى إدخال مفتاح API الحقيقي وليس القيمة المخفية.' };
  }
  return { ok: true, cleaned };
}

function selectBestStoredAssistantSecretsRecord(): {
  record: StoredAssistantSecretsRecord | null;
  decryptedKey: string;
  decryptionFailed: boolean;
  needsReencrypt: boolean;
} {
  const candidates = readAllVaultFileCandidates(ASSISTANT_SECRETS_FILENAME);
  if (candidates.length === 0) {
    return { record: null, decryptedKey: '', decryptionFailed: false, needsReencrypt: false };
  }

  let best: {
    record: StoredAssistantSecretsRecord;
    decryptedKey: string;
    decryptionFailed: boolean;
    usedFallbackKey: boolean;
    score: number;
    ts: number;
    source: 'primary' | 'mirror';
    raw: string;
  } | null = null;

  let primaryHasUsableKey = false;

  for (const cand of candidates) {
    try {
      const parsed = JSON.parse(cand.content) as Partial<StoredAssistantSecretsRecord>;
      if (!parsed || typeof parsed !== 'object') continue;

      const dec = tryDecryptVaultSecret(parsed.encryptedApiKey);
      const hasValidKey = Boolean(dec.value);
      if (cand.source === 'primary' && hasValidKey) {
        primaryHasUsableKey = true;
      }

      let score = 0;
      if (hasValidKey) score += 100;
      if (parsed.connectionStatus === 'connected') score += 15;
      if (parsed.lastVerifiedAt) score += 5;

      const parsedTs = parsed.updatedAt ? Date.parse(parsed.updatedAt) || 0 : 0;
      const effectiveTs = Math.max(parsedTs, cand.mtimeMs || 0);

      const normalized: StoredAssistantSecretsRecord = {
        version: Number(parsed.version) || 1,
        envVarName: DEDICATED_ASSISTANT_ENV_VAR,
        encryptedApiKey: typeof parsed.encryptedApiKey === 'string' ? parsed.encryptedApiKey : '',
        maskedKey:
          typeof parsed.maskedKey === 'string' && parsed.maskedKey
            ? parsed.maskedKey
            : dec.value
            ? maskSecretApiKey(dec.value)
            : '',
        keyFingerprint:
          typeof parsed.keyFingerprint === 'string' && parsed.keyFingerprint
            ? parsed.keyFingerprint
            : dec.value
            ? sha256Short(dec.value)
            : '',
        hostDedicatedFingerprintAtSave:
          typeof parsed.hostDedicatedFingerprintAtSave === 'string'
            ? parsed.hostDedicatedFingerprintAtSave
            : '',
        preferVaultOverHostEnv: parsed.preferVaultOverHostEnv !== false,
        connectionStatus:
          (parsed.connectionStatus as AssistantApiKeyConnectionStatus) ||
          (hasValidKey ? 'untested' : 'not_configured'),
        connectionMessage: typeof parsed.connectionMessage === 'string' ? parsed.connectionMessage : '',
        lastVerifiedAt: typeof parsed.lastVerifiedAt === 'string' ? parsed.lastVerifiedAt : null,
        lastVerifiedModel:
          typeof parsed.lastVerifiedModel === 'string' ? parsed.lastVerifiedModel : null,
        updatedAt: typeof parsed.updatedAt === 'string' ? parsed.updatedAt : new Date().toISOString(),
        updatedBy: typeof parsed.updatedBy === 'string' ? parsed.updatedBy : 'Super Admin',
        cloudVaultSynced: Boolean(parsed.cloudVaultSynced),
        gcpSecretManagerSynced: Boolean(parsed.gcpSecretManagerSynced),
      };

      if (!best || score > best.score || (score === best.score && effectiveTs > best.ts)) {
        best = {
          record: normalized,
          decryptedKey: dec.value,
          decryptionFailed: dec.decryptionFailed,
          usedFallbackKey: dec.usedFallbackKey,
          score,
          ts: effectiveTs,
          source: cand.source,
          raw: cand.content,
        };
      }
    } catch {
      // Ignore malformed candidate without ever logging content
    }
  }

  if (!best) {
    return { record: null, decryptedKey: '', decryptionFailed: false, needsReencrypt: false };
  }

  // Self-heal ./data from intact outside-release persistent mirror after redeploys / version upgrades
  if (best.source === 'mirror' && !primaryHasUsableKey && best.decryptedKey) {
    writeVaultFileWithPersistentMirror(ASSISTANT_SECRETS_FILENAME, best.raw);
  }

  // Auto-reencrypt if decrypted with legacy fallback key
  if (best.usedFallbackKey && best.decryptedKey) {
    const reencrypted: StoredAssistantSecretsRecord = {
      ...best.record,
      encryptedApiKey: encryptVaultSecret(best.decryptedKey),
    };
    writeVaultFileWithPersistentMirror(
      ASSISTANT_SECRETS_FILENAME,
      JSON.stringify(reencrypted, null, 2)
    );
    best.record = reencrypted;
  }

  return {
    record: best.record,
    decryptedKey: best.decryptedKey,
    decryptionFailed: best.decryptionFailed,
    needsReencrypt: best.usedFallbackKey,
  };
}

function syncVaultKeyIntoProcessEnv(apiKey: string | null): void {
  const g = getGlobalStore();
  const baseline = captureHostDedicatedEnvBaselineOnce();

  if (apiKey && apiKey.trim()) {
    const clean = apiKey.trim();
    process.env[DEDICATED_ASSISTANT_ENV_VAR] = clean;
    g[VAULT_INJECTED_SYMBOL] = clean;
  } else {
    g[VAULT_INJECTED_SYMBOL] = '';
    if (baseline) {
      process.env[DEDICATED_ASSISTANT_ENV_VAR] = baseline;
    } else {
      delete process.env[DEDICATED_ASSISTANT_ENV_VAR];
    }
  }
}

/**
 * Hydrates the encrypted persistent server vault into `process.env.SYOMAX_ASSISTANT_API_KEY`
 * on server boot (surviving page reloads, restarts, redeployments, and platform version updates)
 * without writing any plaintext API key to disk or git.
 */
export function hydrateAssistantApiKeyIntoEnv(): void {
  captureHostDedicatedEnvBaselineOnce();
  resolveEffectiveAssistantApiKey();
}

/**
 * Resolves the active server-side API key for the Smart Assistant:
 * 1. If a Super Admin saved a key in the encrypted persistent vault (and no newer external host env
 *    override occurred), hydrate it into `process.env.SYOMAX_ASSISTANT_API_KEY` and use it.
 * 2. Else if the hosting environment / `.env` provides `SYOMAX_ASSISTANT_API_KEY`, use it.
 * 3. Else fall back to `process.env.GEMINI_API_KEY` if configured on the server.
 */
export function resolveEffectiveAssistantApiKey(): ResolvedAssistantApiKey {
  loadServerEnvOnce();
  captureHostDedicatedEnvBaselineOnce();
  refreshServerEnvIfMissing(ASSISTANT_API_KEY_ENV_CANDIDATES);

  const hostDedicatedVal = getCurrentHostDedicatedEnvValue();
  const hostDedicatedFp = sha256Short(hostDedicatedVal);
  const hostFallbackVal = String(process.env[FALLBACK_ASSISTANT_ENV_VAR] || '').trim();
  const hasPlatformEnvFallback = Boolean(hostDedicatedVal || hostFallbackVal);

  const { record, decryptedKey, decryptionFailed } = selectBestStoredAssistantSecretsRecord();

  const vaultOverridesHost = Boolean(
    decryptedKey && record?.preferVaultOverHostEnv !== false
  );

  if (vaultOverridesHost && decryptedKey) {
    syncVaultKeyIntoProcessEnv(decryptedKey);
    return {
      apiKey: decryptedKey,
      source: 'encrypted_server_vault',
      activeEnvVarName: DEDICATED_ASSISTANT_ENV_VAR,
      hasDedicatedVaultKey: true,
      hasPlatformEnvFallback,
      vaultDecryptionWarning: false,
      storedRecord: record,
    };
  }

  if (hostDedicatedVal) {
    const dedicatedEnvSource = resolveEnvVarSource([DEDICATED_ASSISTANT_ENV_VAR]);
    return {
      apiKey: hostDedicatedVal,
      source: dedicatedEnvSource === 'dotenv_file' ? 'dotenv_file' : 'dedicated_env',
      activeEnvVarName: DEDICATED_ASSISTANT_ENV_VAR,
      hasDedicatedVaultKey: Boolean(decryptedKey),
      hasPlatformEnvFallback: true,
      vaultDecryptionWarning: false,
      storedRecord: record,
    };
  }

  if (decryptedKey) {
    syncVaultKeyIntoProcessEnv(decryptedKey);
    return {
      apiKey: decryptedKey,
      source: 'encrypted_server_vault',
      activeEnvVarName: DEDICATED_ASSISTANT_ENV_VAR,
      hasDedicatedVaultKey: true,
      hasPlatformEnvFallback,
      vaultDecryptionWarning: false,
      storedRecord: record,
    };
  }

  if (hostFallbackVal) {
    const fallbackEnvSource = resolveEnvVarSource([FALLBACK_ASSISTANT_ENV_VAR]);
    return {
      apiKey: hostFallbackVal,
      source: fallbackEnvSource === 'dotenv_file' ? 'dotenv_file' : 'gemini_env',
      activeEnvVarName: FALLBACK_ASSISTANT_ENV_VAR,
      hasDedicatedVaultKey: false,
      hasPlatformEnvFallback: true,
      vaultDecryptionWarning: decryptionFailed,
      storedRecord: record,
    };
  }

  return {
    apiKey: '',
    source: 'none',
    activeEnvVarName: DEDICATED_ASSISTANT_ENV_VAR,
    hasDedicatedVaultKey: false,
    hasPlatformEnvFallback: false,
    vaultDecryptionWarning: decryptionFailed,
    storedRecord: record,
  };
}

/**
 * Saves or replaces the Smart Assistant API key into the AES-256-GCM encrypted persistent vault
 * (with outside-release mirrors), performs mandatory read-back & decrypt verification,
 * and binds it immediately to `process.env.SYOMAX_ASSISTANT_API_KEY`.
 */
export function saveAssistantApiKeyToServerVault(params: {
  apiKey: string;
  actorName: string;
  connectionStatus: AssistantApiKeyConnectionStatus;
  connectionMessage: string;
  verifiedAt?: string | null;
  verifiedModel?: string | null;
  cloudVaultSynced?: boolean;
  gcpSecretManagerSynced?: boolean;
}): {
  primarySaved: boolean;
  mirrored: boolean;
  storageVerified: boolean;
  status: AssistantApiKeyStatusPayload;
} {
  const cleanKey = params.apiKey.trim();
  const hostDedicatedVal = getCurrentHostDedicatedEnvValue();
  const nowIso = new Date().toISOString();

  const record: StoredAssistantSecretsRecord = {
    version: 1,
    envVarName: DEDICATED_ASSISTANT_ENV_VAR,
    encryptedApiKey: encryptVaultSecret(cleanKey),
    maskedKey: maskSecretApiKey(cleanKey),
    keyFingerprint: sha256Short(cleanKey),
    hostDedicatedFingerprintAtSave: sha256Short(hostDedicatedVal),
    preferVaultOverHostEnv: true,
    connectionStatus: params.connectionStatus,
    connectionMessage: params.connectionMessage,
    lastVerifiedAt: params.verifiedAt ?? null,
    lastVerifiedModel: params.verifiedModel ?? null,
    updatedAt: nowIso,
    updatedBy: String(params.actorName || 'Super Admin').slice(0, 160),
    cloudVaultSynced: Boolean(params.cloudVaultSynced),
    gcpSecretManagerSynced: Boolean(params.gcpSecretManagerSynced),
  };

  const writeResult = writeVaultFileWithPersistentMirror(
    ASSISTANT_SECRETS_FILENAME,
    JSON.stringify(record, null, 2)
  );

  // Mandatory read-back & decryption verification before reporting success
  const readBack = selectBestStoredAssistantSecretsRecord();
  const storageVerified = Boolean(
    (writeResult.primarySaved || writeResult.mirrored) &&
      !readBack.decryptionFailed &&
      readBack.decryptedKey === cleanKey
  );

  if (storageVerified) {
    // Immediately bind to the independent server environment variable in the running process
    syncVaultKeyIntoProcessEnv(cleanKey);
  }

  return {
    ...writeResult,
    storageVerified,
    status: getAssistantApiKeyStatusForSuperAdmin(),
  };
}

/**
 * Full multi-tier permanent save for `SYOMAX_ASSISTANT_API_KEY`:
 * 1. Local AES-256-GCM vault + outside-release mirrors + immediate read-back decrypt verification
 * 2. Immediate `process.env.SYOMAX_ASSISTANT_API_KEY` hydration
 * 3. Google Cloud Secret Manager + Super-Admin-only AES-256-GCM Encrypted Cloud Vault (Firestore)
 *    with cloud read-back verification so the key survives Hostinger redeploys & server changes.
 */
export async function saveAssistantApiKeyPermanently(params: {
  apiKey: string;
  actorName: string;
  connectionStatus: AssistantApiKeyConnectionStatus;
  connectionMessage: string;
  verifiedAt?: string | null;
  verifiedModel?: string | null;
}): Promise<{
  primarySaved: boolean;
  mirrored: boolean;
  storageVerified: boolean;
  cloudVaultSynced: boolean;
  gcpSecretManagerSynced: boolean;
  status: AssistantApiKeyStatusPayload;
}> {
  const localSave = saveAssistantApiKeyToServerVault(params);
  if (!localSave.storageVerified) {
    return {
      ...localSave,
      cloudVaultSynced: false,
      gcpSecretManagerSynced: false,
    };
  }

  const cloudRes = await persistAssistantSecretToCloudVault({
    apiKey: params.apiKey.trim(),
    maskedKey: maskSecretApiKey(params.apiKey.trim()),
    connectionStatus: params.connectionStatus,
    connectionMessage: params.connectionMessage,
    verifiedAt: params.verifiedAt ?? null,
    verifiedModel: params.verifiedModel ?? null,
    actorName: params.actorName,
  }).catch(() => ({ gcpSaved: false, firestoreVaultSaved: false, firestoreVerified: false }));

  const cloudVaultSynced = Boolean(cloudRes.firestoreVerified || cloudRes.firestoreVaultSaved);
  const gcpSecretManagerSynced = Boolean(cloudRes.gcpSaved);

  if (cloudVaultSynced || gcpSecretManagerSynced) {
    saveAssistantApiKeyToServerVault({
      ...params,
      cloudVaultSynced,
      gcpSecretManagerSynced,
    });
  }

  return {
    primarySaved: localSave.primarySaved,
    mirrored: localSave.mirrored,
    storageVerified: true,
    cloudVaultSynced,
    gcpSecretManagerSynced,
    status: getAssistantApiKeyStatusForSuperAdmin(),
  };
}

/**
 * Auto-recovers `SYOMAX_ASSISTANT_API_KEY` from Google Cloud Secret Manager or the Super-Admin-only
 * Encrypted Cloud Vault (`platform_settings/secure_secrets_vault`) whenever the local server vault
 * was wiped (e.g., fresh Hostinger redeploy, container replacement, or server migration).
 */
export async function hydrateAssistantApiKeyFromCloudVaultIfMissing(): Promise<boolean> {
  const current = resolveEffectiveAssistantApiKey();
  if (current.hasDedicatedVaultKey && current.apiKey) {
    return true;
  }

  const cloud = await fetchDecryptedCloudSecretsBundle().catch(() => null);
  if (!cloud || !cloud.assistantApiKey) {
    return false;
  }

  const saved = saveAssistantApiKeyToServerVault({
    apiKey: cloud.assistantApiKey,
    actorName: cloud.assistantMeta?.updatedBy || 'Cloud Vault Auto-Recovery',
    connectionStatus:
      (cloud.assistantMeta?.status as AssistantApiKeyConnectionStatus) || 'connected',
    connectionMessage:
      cloud.assistantMeta?.statusMessage ||
      'تم استرجاع المفتاح تلقائياً من خزنة الأسرار السحابية المشفرة وتفعيله على الخادم.',
    verifiedAt: cloud.assistantMeta?.verifiedAt ?? null,
    verifiedModel: cloud.assistantMeta?.verifiedModel ?? null,
    cloudVaultSynced: cloud.source === 'firestore_encrypted_vault',
    gcpSecretManagerSynced: cloud.source === 'gcp_secret_manager',
  });

  return saved.storageVerified;
}

/**
 * Updates only the verification metadata for the currently active key (never modifies or erases the secret).
 */
export function recordAssistantApiKeyVerification(params: {
  connectionStatus: AssistantApiKeyConnectionStatus;
  connectionMessage: string;
  verifiedModel?: string | null;
  actorName?: string;
}): void {
  const resolved = resolveEffectiveAssistantApiKey();
  const nowIso = new Date().toISOString();

  // Never overwrite an existing encrypted ciphertext if decryption temporarily warned
  if (resolved.storedRecord?.encryptedApiKey && resolved.vaultDecryptionWarning) {
    return;
  }

  if (resolved.storedRecord && resolved.hasDedicatedVaultKey) {
    const updated: StoredAssistantSecretsRecord = {
      ...resolved.storedRecord,
      connectionStatus: params.connectionStatus,
      connectionMessage: params.connectionMessage,
      lastVerifiedAt: nowIso,
      lastVerifiedModel: params.verifiedModel ?? resolved.storedRecord.lastVerifiedModel ?? null,
    };
    writeVaultFileWithPersistentMirror(
      ASSISTANT_SECRETS_FILENAME,
      JSON.stringify(updated, null, 2)
    );
    return;
  }

  // Preserve any existing encrypted ciphertext even if resolving from host env
  const preservedCipher = resolved.storedRecord?.encryptedApiKey || '';
  const metaRecord: StoredAssistantSecretsRecord = {
    version: 1,
    envVarName: resolved.activeEnvVarName,
    encryptedApiKey: preservedCipher,
    maskedKey: preservedCipher ? resolved.storedRecord?.maskedKey || '' : '',
    keyFingerprint: resolved.apiKey ? sha256Short(resolved.apiKey) : '',
    hostDedicatedFingerprintAtSave: sha256Short(getCurrentHostDedicatedEnvValue()),
    preferVaultOverHostEnv: Boolean(preservedCipher && resolved.storedRecord?.preferVaultOverHostEnv),
    connectionStatus: params.connectionStatus,
    connectionMessage: params.connectionMessage,
    lastVerifiedAt: nowIso,
    lastVerifiedModel: params.verifiedModel ?? null,
    updatedAt: nowIso,
    updatedBy: String(params.actorName || 'Super Admin').slice(0, 160),
    cloudVaultSynced: Boolean(resolved.storedRecord?.cloudVaultSynced),
    gcpSecretManagerSynced: Boolean(resolved.storedRecord?.gcpSecretManagerSynced),
  };
  writeVaultFileWithPersistentMirror(
    ASSISTANT_SECRETS_FILENAME,
    JSON.stringify(metaRecord, null, 2)
  );
}

/**
 * Permanently removes the Super Admin-saved API key from `./data`, ALL outside-release mirrors,
 * and the encrypted cloud vault, and clears `process.env.SYOMAX_ASSISTANT_API_KEY`
 * (restoring external host env var only if one existed).
 */
export async function deleteAssistantApiKeyFromServerVault(actorName = 'Super Admin'): Promise<{
  deletedFilesCount: number;
  cloudVaultCleared: boolean;
  status: AssistantApiKeyStatusPayload;
}> {
  let deletedFilesCount = 0;
  const candidatePaths = [
    path.join(getDataDir(), ASSISTANT_SECRETS_FILENAME),
    ...getPersistentMirrorDirs().map((dir) => path.join(dir, ASSISTANT_SECRETS_FILENAME)),
  ];

  const seen = new Set<string>();
  for (const filePath of candidatePaths) {
    const resolved = path.resolve(filePath);
    if (seen.has(resolved)) continue;
    seen.add(resolved);
    try {
      if (fs.existsSync(resolved)) {
        fs.unlinkSync(resolved);
        deletedFilesCount += 1;
      }
    } catch {
      // Ignore unlink error safely
    }
  }

  syncVaultKeyIntoProcessEnv(null);
  const cloudVaultCleared = await clearAssistantSecretFromCloudVault(actorName).catch(() => false);

  return {
    deletedFilesCount,
    cloudVaultCleared,
    status: getAssistantApiKeyStatusForSuperAdmin(),
  };
}

/**
 * Builds the strictly sanitized metadata payload for the Super Admin UI.
 * NEVER returns the raw API key under any circumstance.
 */
export function getAssistantApiKeyStatusForSuperAdmin(): AssistantApiKeyStatusPayload {
  const resolved = resolveEffectiveAssistantApiKey();
  const configured = Boolean(resolved.apiKey);
  const activeKeyFp = configured ? sha256Short(resolved.apiKey) : '';
  const storedMatchesActiveKey = Boolean(
    resolved.storedRecord &&
      resolved.storedRecord.keyFingerprint &&
      activeKeyFp &&
      resolved.storedRecord.keyFingerprint === activeKeyFp
  );

  const connectionStatus: AssistantApiKeyConnectionStatus = !configured
    ? 'not_configured'
    : storedMatchesActiveKey && resolved.storedRecord?.connectionStatus
    ? resolved.storedRecord.connectionStatus
    : 'untested';

  const connectionMessage = !configured
    ? 'لم يتم إعداد مفتاح API للمساعد الذكي على الخادم بعد.'
    : storedMatchesActiveKey && resolved.storedRecord?.connectionMessage
    ? resolved.storedRecord.connectionMessage
    : 'المفتاح محفوظ ومهيأ على الخادم — اضغط «اختبار الاتصال» للتحقق الفوري من حالته.';

  return {
    configured,
    maskedKey: configured ? maskSecretApiKey(resolved.apiKey) : '',
    activeEnvVarName: resolved.activeEnvVarName,
    dedicatedEnvVarName: DEDICATED_ASSISTANT_ENV_VAR,
    source: resolved.source,
    detectedEnvVarNames: getDetectedEnvVarNames(ASSISTANT_API_KEY_ENV_CANDIDATES),
    persistentMirrorActive: isPersistentMirrorAvailable(),
    cloudVaultSynced: Boolean(resolved.storedRecord?.cloudVaultSynced),
    gcpSecretManagerSynced: Boolean(resolved.storedRecord?.gcpSecretManagerSynced),
    hasDedicatedVaultKey: resolved.hasDedicatedVaultKey,
    hasPlatformEnvFallback: resolved.hasPlatformEnvFallback,
    connectionStatus,
    connectionMessage,
    lastVerifiedAt: storedMatchesActiveKey ? resolved.storedRecord?.lastVerifiedAt ?? null : null,
    lastVerifiedModel: storedMatchesActiveKey
      ? resolved.storedRecord?.lastVerifiedModel ?? null
      : null,
    updatedAt: resolved.storedRecord?.updatedAt ?? null,
    updatedBy: resolved.storedRecord?.updatedBy ?? null,
    vaultDecryptionWarning: resolved.vaultDecryptionWarning,
  };
}
