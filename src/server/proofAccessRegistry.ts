import fs from 'fs';
import path from 'path';
import {
  DATA_DIR,
  normalizeTenantId,
  readJsonFileSync,
  writeJsonFileAtomicSync,
} from './storageEngine';

const REGISTRY_FILE = path.join(DATA_DIR, 'protected_proof_files.json');

interface ProofRegistryEntry {
  tenants: string[];
  updatedAt: string;
}

interface ProofRegistryDatabase {
  files: Record<string, ProofRegistryEntry>;
}

interface ScannedMediaCache {
  signature: string;
  proofOwners: Map<string, Set<string>>;
  publicFilenames: Set<string>;
}

let scannedMediaCache: ScannedMediaCache | null = null;

export function extractImageFilenameFromUrl(rawUrl?: string | null): string | null {
  if (!rawUrl || typeof rawUrl !== 'string') return null;
  const trimmed = rawUrl.trim();
  if (!trimmed || trimmed.startsWith('data:')) return null;

  const marker = '/api/images/';
  const idx = trimmed.indexOf(marker);
  let candidate = '';
  if (idx !== -1) {
    candidate = trimmed.slice(idx + marker.length);
  } else if (!trimmed.includes('/') && !trimmed.includes('\\') && !trimmed.includes(':')) {
    candidate = trimmed;
  } else {
    return null;
  }

  candidate = candidate.split('?')[0].split('#')[0].trim();
  try {
    candidate = decodeURIComponent(candidate);
  } catch {
    return null;
  }

  if (!candidate || candidate.includes('/') || candidate.includes('\\') || candidate.includes('..') || candidate.includes('\0')) {
    return null;
  }

  const base = path.basename(candidate);
  return base || null;
}

function loadProofRegistry(): ProofRegistryDatabase {
  const parsed = readJsonFileSync<ProofRegistryDatabase | null>(REGISTRY_FILE, () => null);
  if (parsed && parsed.files && typeof parsed.files === 'object') {
    return parsed;
  }
  return { files: {} };
}

export function registerProtectedProofFile(urlOrFilename?: string | null, tenantId?: string | null): void {
  const filename = extractImageFilenameFromUrl(urlOrFilename);
  if (!filename) return;

  const cleanTenant = normalizeTenantId(tenantId);
  const registry = loadProofRegistry();
  const existing = registry.files[filename];

  if (existing && Array.isArray(existing.tenants) && existing.tenants.includes(cleanTenant)) {
    return;
  }

  const nextTenants = Array.from(
    new Set([...(Array.isArray(existing?.tenants) ? existing.tenants : []), cleanTenant])
  );

  const nextRegistry: ProofRegistryDatabase = {
    files: {
      ...registry.files,
      [filename]: {
        tenants: nextTenants,
        updatedAt: new Date().toISOString(),
      },
    },
  };

  try {
    writeJsonFileAtomicSync(REGISTRY_FILE, nextRegistry, 'registry');
  } catch (err) {
    console.warn('[ProofAccessRegistry] Failed updating protected proof registry:', err);
  }
}

function collectImageFilenamesDeep(value: unknown, target: Set<string>): void {
  if (!value) return;
  if (typeof value === 'string') {
    const fn = extractImageFilenameFromUrl(value);
    if (fn) target.add(fn);
    return;
  }
  if (Array.isArray(value)) {
    for (const item of value) {
      collectImageFilenamesDeep(item, target);
    }
    return;
  }
  if (typeof value === 'object') {
    for (const v of Object.values(value as Record<string, unknown>)) {
      collectImageFilenamesDeep(v, target);
    }
  }
}

function resolveTenantFromActivityDbFilename(fileName: string): string {
  if (fileName === 'activities_database.json') return 'tenant_nour';
  const match = fileName.match(/^activities_database_(.+)\.json$/);
  return normalizeTenantId(match ? match[1] : 'tenant_nour');
}

function getScannedActivityAndPublicMedia(): {
  proofOwners: Map<string, Set<string>>;
  publicFilenames: Set<string>;
} {
  try {
    if (!fs.existsSync(DATA_DIR)) {
      return { proofOwners: new Map(), publicFilenames: new Set() };
    }

    const relevantFiles = fs
      .readdirSync(DATA_DIR)
      .filter(
        (name) =>
          (name.startsWith('activities_database') ||
            name.startsWith('campaigns_database') ||
            name.startsWith('settings_database')) &&
          name.endsWith('.json') &&
          !name.includes('.tmp.')
      )
      .sort();

    const sigParts: string[] = [];
    for (const name of relevantFiles) {
      try {
        const st = fs.statSync(path.join(DATA_DIR, name));
        sigParts.push(`${name}:${st.mtimeMs}:${st.size}`);
      } catch {
        sigParts.push(`${name}:err`);
      }
    }
    const signature = sigParts.join('|');

    if (scannedMediaCache && scannedMediaCache.signature === signature) {
      return {
        proofOwners: scannedMediaCache.proofOwners,
        publicFilenames: scannedMediaCache.publicFilenames,
      };
    }

    const proofOwners = new Map<string, Set<string>>();
    const publicFilenames = new Set<string>();

    for (const name of relevantFiles) {
      const fullPath = path.join(DATA_DIR, name);
      const parsed = readJsonFileSync<any>(fullPath, () => null);
      if (!parsed || typeof parsed !== 'object') continue;

      if (name.startsWith('activities_database')) {
        const tenantId = resolveTenantFromActivityDbFilename(name);
        const list = Array.isArray(parsed.activities) ? parsed.activities : [];
        for (const act of list) {
          if (!act || typeof act !== 'object') continue;
          const actTenant = act.tenantId ? normalizeTenantId(String(act.tenantId)) : tenantId;

          const coverFn = extractImageFilenameFromUrl(act.coverImage);
          if (coverFn) publicFilenames.add(coverFn);
          if (Array.isArray(act.galleryImages)) {
            for (const g of act.galleryImages) {
              const gFn = extractImageFilenameFromUrl(g);
              if (gFn) publicFilenames.add(gFn);
            }
          }
          const thumbFn = extractImageFilenameFromUrl(act.videoMetadata?.thumbnailUrl);
          if (thumbFn) publicFilenames.add(thumbFn);

          const proofUrls = [act.proofDocumentUrl, act.proofAttachment?.url];
          for (const pUrl of proofUrls) {
            const pFn = extractImageFilenameFromUrl(pUrl);
            if (pFn) {
              let set = proofOwners.get(pFn);
              if (!set) {
                set = new Set<string>();
                proofOwners.set(pFn, set);
              }
              set.add(actTenant);
            }
          }
        }
      } else {
        collectImageFilenamesDeep(parsed, publicFilenames);
      }
    }

    scannedMediaCache = { signature, proofOwners, publicFilenames };
    return { proofOwners, publicFilenames };
  } catch {
    return { proofOwners: new Map(), publicFilenames: new Set() };
  }
}

export function getProtectedProofOwners(filename: string): {
  isProtected: boolean;
  tenants: Set<string>;
} {
  const safeName = path.basename(String(filename || '').trim());
  if (!safeName) {
    return { isProtected: false, tenants: new Set() };
  }

  const registry = loadProofRegistry();
  const regEntry = registry.files[safeName];
  const { proofOwners, publicFilenames } = getScannedActivityAndPublicMedia();

  const owners = new Set<string>();
  if (regEntry && Array.isArray(regEntry.tenants)) {
    for (const t of regEntry.tenants) {
      if (t) owners.add(normalizeTenantId(t));
    }
  }
  const scannedTenants = proofOwners.get(safeName);
  if (scannedTenants) {
    for (const t of scannedTenants) {
      if (t) owners.add(normalizeTenantId(t));
    }
  }

  if (safeName.startsWith('activity_proof-')) {
    return { isProtected: true, tenants: owners };
  }

  if (owners.size > 0 && !publicFilenames.has(safeName)) {
    return { isProtected: true, tenants: owners };
  }

  return { isProtected: false, tenants: new Set() };
}
