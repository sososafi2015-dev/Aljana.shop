import React, { lazy, type ComponentType } from 'react';

const RELOAD_STORAGE_KEY = 'syomax_chunk_reload_at';
const RELOAD_COOLDOWN_MS = 15_000;

function isChunkLoadError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err || '');
  return (
    /Failed to fetch dynamically imported module/i.test(msg) ||
    /Importing a module script failed/i.test(msg) ||
    /Loading chunk\s+\S+\s+failed/i.test(msg) ||
    /ChunkLoadError/i.test(msg) ||
    /error loading dynamically imported module/i.test(msg) ||
    /Unable to preload CSS/i.test(msg)
  );
}

/**
 * Triggers at most one guarded page reload per cooldown window when a stale
 * post-deployment chunk hash causes a dynamic import failure.
 */
export function attemptSafeChunkReload(): boolean {
  if (typeof window === 'undefined') return false;
  try {
    const lastReloadRaw = sessionStorage.getItem(RELOAD_STORAGE_KEY);
    const lastReloadAt = lastReloadRaw ? Number(lastReloadRaw) : 0;
    const now = Date.now();
    if (Number.isFinite(lastReloadAt) && now - lastReloadAt < RELOAD_COOLDOWN_MS) {
      return false;
    }
    sessionStorage.setItem(RELOAD_STORAGE_KEY, String(now));
    window.location.reload();
    return true;
  } catch {
    return false;
  }
}

/**
 * React.lazy wrapper with automatic transient-network retry and guarded reload
 * recovery so a failed chunk never leaves users on a blank gray screen.
 */
export function lazyWithRetry<T extends ComponentType<any>>(
  importer: () => Promise<{ default: T }>,
  retries = 2
): React.LazyExoticComponent<T> {
  return lazy(async () => {
    let lastError: unknown;
    for (let attempt = 0; attempt <= retries; attempt++) {
      try {
        return await importer();
      } catch (err) {
        lastError = err;
        if (!isChunkLoadError(err) || attempt === retries) {
          break;
        }
        await new Promise((resolve) => setTimeout(resolve, 350 * (attempt + 1)));
      }
    }
    if (isChunkLoadError(lastError)) {
      attemptSafeChunkReload();
    }
    throw lastError;
  });
}

interface SafeBoundaryProps {
  children: React.ReactNode;
  silent?: boolean;
  label?: string;
}

interface SafeBoundaryState {
  hasError: boolean;
}

/**
 * Isolates failures in lazy-loaded widgets, modals, or secondary views so they
 * can never blank out the main SYOMAX homepage.
 */
export class SafeBoundary extends React.Component<SafeBoundaryProps, SafeBoundaryState> {
  constructor(props: SafeBoundaryProps) {
    super(props);
    this.state = { hasError: false };
  }

  static getDerivedStateFromError(): SafeBoundaryState {
    return { hasError: true };
  }

  componentDidCatch(error: unknown): void {
    console.warn(`[SafeBoundary:${this.props.label || 'widget'}] Isolated error:`, error);
  }

  render() {
    if (this.state.hasError) {
      if (this.props.silent) {
        return null;
      }
      return (
        <div
          dir="rtl"
          className="min-h-[60vh] w-full bg-slate-50 text-slate-900 flex items-center justify-center p-6 font-['Cairo',sans-serif]"
        >
          <div className="max-w-md w-full bg-white rounded-3xl border border-slate-200 shadow-lg p-7 text-center space-y-4">
            <div className="w-12 h-12 rounded-2xl bg-emerald-600 text-white font-black text-lg flex items-center justify-center mx-auto shadow-sm">
              S
            </div>
            <h2 className="text-lg font-black text-slate-900">SYOMAX منصة العمل الجمعوي</h2>
            <p className="text-sm text-slate-600 leading-relaxed">
              حدث خلل مؤقت أثناء عرض هذا القسم. يمكنك إعادة المحاولة أو تحديث الصفحة للعودة مباشرة.
            </p>
            <div className="flex flex-wrap items-center justify-center gap-2.5">
              <button
                type="button"
                onClick={() => this.setState({ hasError: false })}
                className="px-4 py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-sm font-bold transition-colors cursor-pointer"
              >
                إعادة المحاولة
              </button>
              <button
                type="button"
                onClick={() => {
                  if (typeof window !== 'undefined') window.location.reload();
                }}
                className="px-4 py-2.5 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-800 text-sm font-bold transition-colors cursor-pointer"
              >
                تحديث الصفحة
              </button>
            </div>
          </div>
        </div>
      );
    }
    return this.props.children;
  }
}
