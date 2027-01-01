// Persistent Draft & Proof Storage for Receipt Upload Flows
// Keeps chosen payment method, entered form fields, open modal flag, and
// selected receipt image / PDF preview intact even if a mobile OS (Android / iOS)
// suspends or reloads the browser tab when switching to/from the Photo Gallery or File Manager.

const DB_NAME = 'syomax_receipt_drafts_db';
const DB_VERSION = 1;
const STORE_NAME = 'draft_proofs';

export interface StoredReceiptDraft<T = Record<string, unknown>> {
  data: T;
  proofUrl?: string;
  proofName?: string;
  proofSize?: string;
  updatedAt: number;
}

function openDraftDb(): Promise<IDBDatabase | null> {
  if (typeof window === 'undefined' || !('indexedDB' in window)) {
    return Promise.resolve(null);
  }
  return new Promise((resolve) => {
    try {
      const req = window.indexedDB.open(DB_NAME, DB_VERSION);
      req.onupgradeneeded = () => {
        try {
          const db = req.result;
          if (!db.objectStoreNames.contains(STORE_NAME)) {
            db.createObjectStore(STORE_NAME, { keyPath: 'key' });
          }
        } catch {
          // ignore upgrade errors
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
      req.onblocked = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

// Per-key revision counter prevents async IndexedDB reads from resurrecting a deleted receipt
const keyRevisions = new Map<string, number>();
let idbQueue: Promise<unknown> = Promise.resolve();

function bumpKeyRevision(key: string): number {
  const next = (keyRevisions.get(key) || 0) + 1;
  keyRevisions.set(key, next);
  return next;
}

function enqueueIdbTask<T>(task: () => Promise<T>): Promise<T> {
  const next = idbQueue.then(task, task);
  idbQueue = next.then(
    () => undefined,
    () => undefined
  );
  return next;
}

export function saveModalOpenFlag(key: string, isOpen: boolean): void {
  if (typeof window === 'undefined') return;
  try {
    if (isOpen) {
      window.sessionStorage.setItem(key, '1');
    } else {
      window.sessionStorage.removeItem(key);
    }
  } catch {
    // ignore storage failures
  }
}

export function loadModalOpenFlag(key: string): boolean {
  if (typeof window === 'undefined') return false;
  try {
    return window.sessionStorage.getItem(key) === '1';
  } catch {
    return false;
  }
}

export function saveReceiptDraftSync<T>(
  key: string,
  data: T,
  proof?: { url?: string; name?: string; size?: string } | null
): void {
  if (typeof window === 'undefined') return;
  const proofUrl = proof?.url || undefined;
  const proofName = proof?.name || undefined;
  const proofSize = proof?.size || undefined;
  const now = Date.now();

  // Persist compact draft synchronously in sessionStorage (keeping large base64 safe within quota)
  const canInlineProof = Boolean(proofUrl && proofUrl.length <= 1_800_000);
  const compactPayload: StoredReceiptDraft<T> = {
    data,
    proofUrl: canInlineProof ? proofUrl : undefined,
    proofName,
    proofSize,
    updatedAt: now,
  };

  try {
    window.sessionStorage.setItem(key, JSON.stringify(compactPayload));
  } catch {
    // Retry without proofUrl if sessionStorage quota was reached
    try {
      window.sessionStorage.setItem(
        key,
        JSON.stringify({
          data,
          proofName,
          proofSize,
          updatedAt: now,
        })
      );
    } catch {
      // ignore
    }
  }

  // Also mirror proof payload into IndexedDB sequentially for large PDFs or memory-evicted mobile tabs
  if (proofUrl) {
    const writeRev = bumpKeyRevision(key);
    enqueueIdbTask(async () => {
      if (keyRevisions.get(key) !== writeRev) return;
      const db = await openDraftDb();
      if (!db) return;
      await new Promise<void>((resolve) => {
        try {
          const tx = db.transaction(STORE_NAME, 'readwrite');
          tx.objectStore(STORE_NAME).put({
            key,
            proofUrl,
            proofName,
            proofSize,
            updatedAt: now,
          });
          tx.oncomplete = () => {
            try {
              db.close();
            } catch {}
            resolve();
          };
          tx.onerror = () => {
            try {
              db.close();
            } catch {}
            resolve();
          };
        } catch {
          try {
            db.close();
          } catch {}
          resolve();
        }
      });
    });
  } else if (proof === null) {
    removeReceiptProofFromIdb(key);
  }
}

export function loadReceiptDraftSync<T>(key: string): StoredReceiptDraft<T> | null {
  if (typeof window === 'undefined') return null;
  try {
    const raw = window.sessionStorage.getItem(key);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as StoredReceiptDraft<T>;
    if (!parsed || typeof parsed !== 'object') return null;
    // Expire stale drafts older than 12 hours
    if (parsed.updatedAt && Date.now() - parsed.updatedAt > 12 * 60 * 60 * 1000) {
      window.sessionStorage.removeItem(key);
      removeReceiptProofFromIdb(key);
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

export async function loadReceiptProofFromIdb(
  key: string
): Promise<{ url: string; name?: string; size?: string } | null> {
  const revAtCall = keyRevisions.get(key) || 0;
  return enqueueIdbTask(async () => {
    if ((keyRevisions.get(key) || 0) !== revAtCall) {
      return null;
    }
    const db = await openDraftDb();
    if (!db) return null;
    return new Promise((resolve) => {
      try {
        const tx = db.transaction(STORE_NAME, 'readonly');
        const store = tx.objectStore(STORE_NAME);
        const req = store.get(key);
        req.onsuccess = () => {
          const rec = req.result as
            | { key: string; proofUrl?: string; proofName?: string; proofSize?: string; updatedAt?: number }
            | undefined;
          try {
            db.close();
          } catch {}
          if ((keyRevisions.get(key) || 0) !== revAtCall) {
            resolve(null);
            return;
          }
          if (!rec || !rec.proofUrl) {
            resolve(null);
            return;
          }
          if (rec.updatedAt && Date.now() - rec.updatedAt > 12 * 60 * 60 * 1000) {
            removeReceiptProofFromIdb(key);
            resolve(null);
            return;
          }
          resolve({
            url: rec.proofUrl,
            name: rec.proofName,
            size: rec.proofSize,
          });
        };
        req.onerror = () => {
          try {
            db.close();
          } catch {}
          resolve(null);
        };
      } catch {
        try {
          db.close();
        } catch {}
        resolve(null);
      }
    });
  });
}

export function removeReceiptProofFromIdb(key: string): void {
  bumpKeyRevision(key);
  enqueueIdbTask(async () => {
    const db = await openDraftDb();
    if (!db) return;
    await new Promise<void>((resolve) => {
      try {
        const tx = db.transaction(STORE_NAME, 'readwrite');
        tx.objectStore(STORE_NAME).delete(key);
        tx.oncomplete = () => {
          try {
            db.close();
          } catch {}
          resolve();
        };
        tx.onerror = () => {
          try {
            db.close();
          } catch {}
          resolve();
        };
      } catch {
        try {
          db.close();
        } catch {}
        resolve();
      }
    });
  });
}

export function clearReceiptDraftStorage(key: string): void {
  bumpKeyRevision(key);
  if (typeof window !== 'undefined') {
    try {
      window.sessionStorage.removeItem(key);
    } catch {}
  }
  removeReceiptProofFromIdb(key);
}
