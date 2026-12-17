import crypto from 'crypto';
import fs from 'fs';
import os from 'os';
import path from 'path';
import dotenv from 'dotenv';

const ENV_LOADED_KEY_SYMBOL = Symbol.for('syomax.dotenv.loadedKeys');
const ENV_MTIME_MAP_SYMBOL = Symbol.for('syomax.dotenv.mtimeMap');
const ENV_INITIALIZED_SYMBOL = Symbol.for('syomax.dotenv.initialized');

function getDotenvLoadedKeys(): Set<string> {
  const g = globalThis as Record<PropertyKey, any>;
  if (!g[ENV_LOADED_KEY_SYMBOL]) {
    g[ENV_LOADED_KEY_SYMBOL] = new Set<string>();
  }
  return g[ENV_LOADED_KEY_SYMBOL] as Set<string>;
}

function getDotenvMtimeMap(): Map<string, number> {
  const g = globalThis as Record<PropertyKey, any>;
  if (!g[ENV_MTIME_MAP_SYMBOL]) {
    g[ENV_MTIME_MAP_SYMBOL] = new Map<string, number>();
  }
  return g[ENV_MTIME_MAP_SYMBOL] as Map<string, number>;
}

function getCandidateEnvFiles(): string[] {
  const cwd = process.cwd();
  const parentDir = path.resolve(cwd, '..');
  const homeDir = os.homedir();
  const customPersistentDir = String(process.env.SYOMAX_PERSISTENT_DATA_DIR || '').trim();

  const files = [
    path.join(cwd, '.env.local'),
    path.join(cwd, '.env.production.local'),
    path.join(cwd, '.env.production'),
    path.join(cwd, '.env'),
    ...(customPersistentDir ? [path.join(path.resolve(customPersistentDir), '.env')] : []),
    path.join(parentDir, '.syomax_persistent', '.env'),
    path.join(parentDir, '.env.local'),
    path.join(parentDir, '.env.production'),
    path.join(parentDir, '.env'),
    path.join(homeDir, '.syomax_persistent', '.env'),
    path.join(homeDir, '.syomax.env'),
    path.join(homeDir, '.env.production'),
    path.join(homeDir, '.env'),
  ];

  const unique: string[] = [];
  const seen = new Set<string>();
  for (const filePath of files) {
    const resolved = path.resolve(filePath);
    if (!seen.has(resolved)) {
      seen.add(resolved);
      unique.push(resolved);
    }
  }
  return unique;
}

function loadEnvFilesInternal(allowReloadChangedDotenv: boolean): void {
  const loadedKeys = getDotenvLoadedKeys();
  const mtimeMap = getDotenvMtimeMap();
  const candidateEnvFiles = getCandidateEnvFiles();

  for (const resolved of candidateEnvFiles) {
    try {
      if (!fs.existsSync(resolved)) continue;
      const stat = fs.statSync(resolved);
      if (!stat.isFile()) continue;

      const prevMtime = mtimeMap.get(resolved);
      if (allowReloadChangedDotenv && prevMtime === stat.mtimeMs) {
        continue;
      }
      mtimeMap.set(resolved, stat.mtimeMs);

      const raw = fs.readFileSync(resolved, 'utf8');
      if (!raw || !raw.trim()) continue;
      const parsed = dotenv.parse(raw);

      for (const [key, value] of Object.entries(parsed)) {
        if (!key) continue;
        const cleanVal = typeof value === 'string' ? value.trim() : '';
        if (!cleanVal) continue;

        const current = process.env[key];
        const wasLoadedFromDotenv = loadedKeys.has(key);
        // Never override real host/OS/Hostinger panel environment variables.
        // Only populate missing vars, or update vars that originally came from a .env file when the file changed.
        if (current === undefined || current.trim() === '' || (allowReloadChangedDotenv && wasLoadedFromDotenv)) {
          process.env[key] = cleanVal;
          loadedKeys.add(key);
        }
      }
    } catch {
      // Ignore unreadable env files safely (never log values)
    }
  }
}

/**
 * Loads .env files from project root, parent directory (Hostinger persistent release parent),
 * persistent vault directories, and home directory without ever overriding variables
 * already provided by the host/OS/panel. Never logs any environment values.
 */
export function loadServerEnvOnce(): void {
  const g = globalThis as Record<PropertyKey, any>;
  if (g[ENV_INITIALIZED_SYMBOL]) return;
  g[ENV_INITIALIZED_SYMBOL] = true;
  loadEnvFilesInternal(false);
}

/**
 * Re-checks candidate .env files if any of the requested env variables are missing
 * or if a .env file was created/updated after server startup (e.g. on Hostinger).
 * Never overrides variables injected by the hosting platform/OS.
 */
export function refreshServerEnvIfMissing(varNames?: string[]): void {
  loadServerEnvOnce();
  if (Array.isArray(varNames) && varNames.length > 0) {
    const anyPresent = varNames.some((k) => Boolean(String(process.env[k] || '').trim()));
    if (anyPresent) {
      // Still check if any watched .env file changed on disk (fast stat check)
      loadEnvFilesInternal(true);
      return;
    }
  }
  loadEnvFilesInternal(true);
}

export function getDataDir(): string {
  return path.resolve(process.cwd(), 'data');
}

/**
 * Candidate directories outside the release folder that survive Hostinger updates / redeploys.
 */
export function getPersistentMirrorDirs(): string[] {
  const dirs: string[] = [];
  const customDir = String(process.env.SYOMAX_PERSISTENT_DATA_DIR || '').trim();
  if (customDir) {
    dirs.push(path.resolve(customDir));
  }

  const cwd = process.cwd();
  const parentVault = path.resolve(cwd, '..', '.syomax_persistent');
  const grandParentVault = path.resolve(cwd, '..', '..', '.syomax_persistent');
  const homeVault = path.join(os.homedir(), '.syomax_persistent');

  dirs.push(parentVault);
  if (grandParentVault !== parentVault && grandParentVault !== path.resolve('/.syomax_persistent')) {
    dirs.push(grandParentVault);
  }
  if (homeVault !== parentVault && homeVault !== grandParentVault) {
    dirs.push(homeVault);
  }

  return Array.from(new Set(dirs));
}

function ensureDirSafe(dirPath: string): boolean {
  try {
    if (!fs.existsSync(dirPath)) {
      fs.mkdirSync(dirPath, { recursive: true, mode: 0o700 });
    }
    return fs.existsSync(dirPath);
  } catch {
    return false;
  }
}

function writeFileAtomicSecure(filePath: string, content: string): boolean {
  const dir = path.dirname(filePath);
  if (!ensureDirSafe(dir)) return false;

  const tmpPath = `${filePath}.tmp.${process.pid}.${crypto.randomBytes(4).toString('hex')}`;
  try {
    fs.writeFileSync(tmpPath, content, { encoding: 'utf8', mode: 0o600 });
    fs.renameSync(tmpPath, filePath);
    try {
      fs.chmodSync(filePath, 0o600);
    } catch {
      // Non-fatal on filesystems that ignore chmod
    }
    return true;
  } catch {
    try {
      if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath);
    } catch {
      // Ignore cleanup error
    }
    try {
      fs.writeFileSync(filePath, content, { encoding: 'utf8', mode: 0o600 });
      return true;
    } catch {
      return false;
    }
  }
}

export interface VaultFileCandidate {
  source: 'primary' | 'mirror';
  filePath: string;
  content: string;
  mtimeMs: number;
}

/**
 * Reads all existing non-empty copies of a vault file across ./data and all persistent mirrors.
 * Allows callers to pick the most complete/valid copy and prevent a fresh or partial deploy
 * in ./data from shadowing a valid persistent mirror.
 */
export function readAllVaultFileCandidates(filename: string): VaultFileCandidate[] {
  const safeName = path.basename(filename);
  const results: VaultFileCandidate[] = [];
  const seenPaths = new Set<string>();

  const tryRead = (filePath: string, source: 'primary' | 'mirror') => {
    const resolved = path.resolve(filePath);
    if (seenPaths.has(resolved)) return;
    seenPaths.add(resolved);
    try {
      if (!fs.existsSync(resolved)) return;
      const stat = fs.statSync(resolved);
      if (!stat.isFile()) return;
      const content = fs.readFileSync(resolved, 'utf8');
      if (content && content.trim()) {
        results.push({
          source,
          filePath: resolved,
          content,
          mtimeMs: stat.mtimeMs,
        });
      }
    } catch {
      // Ignore unreadable candidate
    }
  };

  tryRead(path.join(getDataDir(), safeName), 'primary');
  for (const mirrorDir of getPersistentMirrorDirs()) {
    tryRead(path.join(mirrorDir, safeName), 'mirror');
    tryRead(path.join(mirrorDir, 'vault_data', safeName), 'mirror');
  }

  return results;
}

/**
 * Reads a vault file from local ./data first, automatically restoring from Hostinger persistent mirror
 * directories if ./data was replaced during a deployment or update.
 */
export function readVaultFileWithFallback(filename: string): string | null {
  const safeName = path.basename(filename);
  const dataDir = getDataDir();
  const primaryPath = path.join(dataDir, safeName);

  try {
    if (fs.existsSync(primaryPath)) {
      const content = fs.readFileSync(primaryPath, 'utf8');
      if (content && content.trim()) {
        return content;
      }
    }
  } catch {
    // Fallback to mirror dirs
  }

  for (const mirrorDir of getPersistentMirrorDirs()) {
    const mirrorPath = path.join(mirrorDir, safeName);
    try {
      if (fs.existsSync(mirrorPath)) {
        const content = fs.readFileSync(mirrorPath, 'utf8');
        if (content && content.trim()) {
          // Auto-restore into primary data directory so subsequent fast reads work locally
          writeFileAtomicSecure(primaryPath, content);
          return content;
        }
      }
    } catch {
      // Continue trying next mirror
    }
  }

  return null;
}

/**
 * Writes a vault file atomically to both ./data (0o600) and outside-release persistent mirrors
 * so credentials & session secrets survive site updates and Hostinger redeployments.
 */
export function writeVaultFileWithPersistentMirror(
  filename: string,
  content: string
): { primarySaved: boolean; mirrored: boolean } {
  const safeName = path.basename(filename);
  const dataDir = getDataDir();
  const primaryPath = path.join(dataDir, safeName);
  const primarySaved = writeFileAtomicSecure(primaryPath, content);
  let mirrored = false;

  for (const mirrorDir of getPersistentMirrorDirs()) {
    if (writeFileAtomicSecure(path.join(mirrorDir, safeName), content)) {
      mirrored = true;
    }
  }

  return { primarySaved, mirrored };
}

export function isPersistentMirrorAvailable(): boolean {
  for (const mirrorDir of getPersistentMirrorDirs()) {
    if (ensureDirSafe(mirrorDir)) {
      try {
        fs.accessSync(mirrorDir, fs.constants.W_OK);
        return true;
      } catch {
        // Try next candidate
      }
    }
  }
  return false;
}

export function getOrCreatePersistentSessionSecret(): string {
  loadServerEnvOnce();

  const envSecret = process.env.SESSION_SECRET;
  if (envSecret && envSecret.trim().length >= 16) {
    return envSecret.trim();
  }

  const g = globalThis as Record<string, any>;
  if (g.__chayefSessionSecret && typeof g.__chayefSessionSecret === 'string') {
    return g.__chayefSessionSecret;
  }

  // Prefer persistent mirror secret first if primary was wiped/recreated on redeploy
  const candidates = readAllVaultFileCandidates('.session_secret');
  const validMirror = candidates.find((c) => c.source === 'mirror' && c.content.trim().length >= 32);
  const validPrimary = candidates.find((c) => c.source === 'primary' && c.content.trim().length >= 32);
  const chosen = validMirror || validPrimary;

  if (chosen) {
    const clean = chosen.content.trim();
    g.__chayefSessionSecret = clean;
    if (!validPrimary || validPrimary.content.trim() !== clean || !validMirror || validMirror.content.trim() !== clean) {
      writeVaultFileWithPersistentMirror('.session_secret', clean);
    }
    return clean;
  }

  const generated = crypto.randomBytes(32).toString('hex');
  g.__chayefSessionSecret = generated;
  writeVaultFileWithPersistentMirror('.session_secret', generated);
  return generated;
}

const VAULT_ENC_PREFIX = 'enc:v1:';
const VAULT_KEY_FILENAME = '.vault_key';

function deriveAesKey(seed: string): Buffer {
  return crypto
    .createHash('sha256')
    .update(`syomax_paypal_vault_v1:${seed}`)
    .digest();
}

/**
 * Dedicated persistent vault key (independent of transient SESSION_SECRET changes).
 * Falls back gracefully to SESSION_SECRET / .session_secret when decrypting legacy records.
 */
function getOrCreateDedicatedVaultSeed(): string {
  loadServerEnvOnce();
  const g = globalThis as Record<string, any>;
  const candidates = readAllVaultFileCandidates(VAULT_KEY_FILENAME);
  const validMirror = candidates.find((c) => c.source === 'mirror' && c.content.trim().length >= 32);
  const validPrimary = candidates.find((c) => c.source === 'primary' && c.content.trim().length >= 32);

  if (g.__syomaxVaultSeed && typeof g.__syomaxVaultSeed === 'string') {
    const cached = g.__syomaxVaultSeed.trim();
    if (cached.length >= 16) {
      // Self-heal if ./data/.vault_key or mirror was removed while the process stayed running
      if (!validPrimary || !validMirror) {
        writeVaultFileWithPersistentMirror(VAULT_KEY_FILENAME, cached);
      }
      return cached;
    }
  }

  const chosen = validMirror || validPrimary;
  if (chosen) {
    const clean = chosen.content.trim();
    g.__syomaxVaultSeed = clean;
    if (!validPrimary || validPrimary.content.trim() !== clean || !validMirror) {
      writeVaultFileWithPersistentMirror(VAULT_KEY_FILENAME, clean);
    }
    return clean;
  }

  // Seed initial vault key from explicit env master key or persistent session secret so deployments stay compatible
  const envMaster = String(process.env.SYOMAX_VAULT_MASTER_KEY || '').trim();
  const sessionSeed = envMaster.length >= 16 ? envMaster : getOrCreatePersistentSessionSecret();
  g.__syomaxVaultSeed = sessionSeed;
  writeVaultFileWithPersistentMirror(VAULT_KEY_FILENAME, sessionSeed);
  return sessionSeed;
}

function getAllDecryptionCandidateKeys(): Buffer[] {
  const seeds: string[] = [];
  const addSeed = (val?: string | null) => {
    const clean = String(val || '').trim();
    if (clean.length >= 16 && !seeds.includes(clean)) {
      seeds.push(clean);
    }
  };

  addSeed(getOrCreateDedicatedVaultSeed());
  addSeed(process.env.SYOMAX_VAULT_MASTER_KEY);
  addSeed(process.env.SESSION_SECRET);
  addSeed(getOrCreatePersistentSessionSecret());

  for (const c of readAllVaultFileCandidates(VAULT_KEY_FILENAME)) {
    addSeed(c.content);
  }
  for (const c of readAllVaultFileCandidates('.session_secret')) {
    addSeed(c.content);
  }

  return seeds.map(deriveAesKey);
}

export function isVaultEncryptedValue(stored?: string | null): boolean {
  return String(stored || '').trim().startsWith(VAULT_ENC_PREFIX);
}

export function encryptVaultSecret(plaintext?: string | null): string {
  const clean = String(plaintext || '').trim();
  if (!clean) return '';
  if (clean.startsWith(VAULT_ENC_PREFIX)) return clean;

  const key = deriveAesKey(getOrCreateDedicatedVaultSeed());
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const encrypted = Buffer.concat([cipher.update(clean, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `${VAULT_ENC_PREFIX}${iv.toString('hex')}:${tag.toString('hex')}:${encrypted.toString('hex')}`;
}

export function tryDecryptVaultSecret(stored?: string | null): {
  value: string;
  decryptionFailed: boolean;
  usedFallbackKey: boolean;
} {
  const raw = String(stored || '').trim();
  if (!raw) {
    return { value: '', decryptionFailed: false, usedFallbackKey: false };
  }
  if (!raw.startsWith(VAULT_ENC_PREFIX)) {
    // Legacy plaintext fallback — automatically encrypted on next save
    return { value: raw, decryptionFailed: false, usedFallbackKey: true };
  }

  const body = raw.slice(VAULT_ENC_PREFIX.length);
  const parts = body.split(':');
  if (parts.length !== 3) {
    return { value: '', decryptionFailed: true, usedFallbackKey: false };
  }

  try {
    const [ivHex, tagHex, cipherHex] = parts;
    const iv = Buffer.from(ivHex, 'hex');
    const tag = Buffer.from(tagHex, 'hex');
    const ciphertext = Buffer.from(cipherHex, 'hex');

    const keys = getAllDecryptionCandidateKeys();
    for (let i = 0; i < keys.length; i++) {
      try {
        const decipher = crypto.createDecipheriv('aes-256-gcm', keys[i], iv);
        decipher.setAuthTag(tag);
        const decrypted = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
        const value = decrypted.toString('utf8').trim();
        if (value) {
          return { value, decryptionFailed: false, usedFallbackKey: i > 0 };
        }
      } catch {
        // Try next candidate key
      }
    }
  } catch {
    // Invalid hex structure
  }

  return { value: '', decryptionFailed: true, usedFallbackKey: false };
}

export function decryptVaultSecret(stored?: string | null): string {
  return tryDecryptVaultSecret(stored).value;
}

export function resolveEnvVarSource(varNames: string[]): 'env_secrets' | 'dotenv_file' | 'none' {
  refreshServerEnvIfMissing(varNames);
  const loadedKeys = getDotenvLoadedKeys();
  for (const name of varNames) {
    const val = String(process.env[name] || '').trim();
    if (val) {
      return loadedKeys.has(name) ? 'dotenv_file' : 'env_secrets';
    }
  }
  return 'none';
}

/**
 * Returns only the NAMES (never values) of detected non-empty environment variables
 * for safe admin diagnostics.
 */
export function getDetectedEnvVarNames(varNames: string[]): string[] {
  refreshServerEnvIfMissing(varNames);
  return varNames.filter((name) => Boolean(String(process.env[name] || '').trim()));
}
