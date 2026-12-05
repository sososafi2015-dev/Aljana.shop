import fs from 'fs';
import path from 'path';
import {
  IMAGES_DIR,
  ensureStorageDirectories,
  registerOffloadCloudBackupHook,
} from './storageEngine';
import { resolveContainedPath } from './securityMiddleware';

export interface CloudMediaMetadata {
  filename: string;
  originalName?: string;
  mimeType: string;
  size: number;
  url: string;
  storagePath?: string;
  tenantId?: string;
  category?: string;
  recordId?: string;
  uploadedBy?: string;
  uploadedByUid?: string;
}

/**
 * Server-side storage relies on atomic disk persistence (`/data/*.json`, `/data/images/*`, `/data/videos/*`).
 * Unauthenticated Node.js processes must not invoke the client Firestore SDK (`auth == null`),
 * as zero-trust `firestore.rules` enforce verified Firebase Auth sessions on client writes and protected reads.
 * Client-side Firestore synchronization runs through `firestoreSyncService` and `realtimeSyncService`.
 */
export async function persistFileToCloudFirestore(
  _buffer: Buffer,
  _meta: CloudMediaMetadata
): Promise<boolean> {
  return false;
}

/**
 * Restores/reads a stored media file from local disk (`/data/images` or `/data/videos`)
 * using strict path containment, without making unauthenticated Firestore calls.
 */
export async function restoreFileFromCloudFirestore(
  filename: string,
  targetDir = IMAGES_DIR
): Promise<Buffer | null> {
  try {
    ensureStorageDirectories();
    const safeFilename = path.basename(filename);
    const filePath = resolveContainedPath(targetDir, safeFilename);
    if (!filePath || !fs.existsSync(filePath)) {
      return null;
    }
    const stat = fs.statSync(filePath);
    if (!stat.isFile() || stat.size === 0) {
      return null;
    }
    return fs.readFileSync(filePath);
  } catch {
    return null;
  }
}

export function syncLocalMediaToCloudInBackground(): void {
  // Media persistence on the Node.js server is handled directly on disk via `storageEngine`.
}

export async function saveDocToFirebaseServer(
  _collectionName: string,
  _docId: string,
  _data: Record<string, any>
): Promise<boolean> {
  return false;
}

export async function getDocFromFirebaseServer<T = any>(
  _collectionName: string,
  _docId: string
): Promise<T | null> {
  return null;
}

export async function listCollectionFromFirebaseServer<T = any>(
  _collectionName: string
): Promise<T[]> {
  return [];
}

export async function deleteDocFromFirebaseServer(
  _collectionName: string,
  _docId: string
): Promise<boolean> {
  return false;
}

export async function saveSingleTenantDocToFirebaseServer(
  _collectionName: string,
  _tenantId: string,
  _item: Record<string, any>,
  _timestamp?: string,
  _merge: boolean = true
): Promise<boolean> {
  return false;
}

export async function syncTenantCollectionToFirebaseServer(
  _collectionName: string,
  _tenantId: string,
  _items: any[],
  _removedItemIds: string[] = [],
  _options?: { reconcileDeletions?: boolean }
): Promise<void> {
  // Handled by atomic disk persistence on the server and authenticated client-SDK sync in the browser.
}

export async function fetchTenantCollectionFromFirebaseServer<T = any>(
  _collectionName: string,
  _tenantId: string
): Promise<T[]> {
  return [];
}

registerOffloadCloudBackupHook(() => {
  // Disk offload already persisted the binary file atomically in `/data/images` or `/data/videos`.
});

export async function awaitPendingOffloadBackups(): Promise<void> {
  return;
}
