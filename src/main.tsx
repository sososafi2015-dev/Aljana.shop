import React, { StrictMode, Suspense } from 'react';
import { createRoot } from 'react-dom/client';
import App from './App.tsx';
import './index.css';
import { testFirestoreConnection } from './firebase';
import { LEGACY_PLATFORM_DOMAINS, OFFICIAL_PLATFORM_URL } from './api/domainsApi';
import { CurrencyProvider } from './context/CurrencyContext';
import { LanguageProvider, USER_LANGUAGE_OVERRIDE_KEY } from './context/LanguageContext';
import { detectAutoVisitorLanguage, isSupportedLanguage } from './utils/languageEngine';
import { tr } from './i18n/tr';
import { attemptSafeChunkReload } from './utils/lazyWithRetry';

// Automatic canonical redirect from legacy domains (e.g., www.syomax.com) to https://syomax.com
// Guarded so embedded preview iframes never blank out due to cross-origin redirects.
try {
  if (typeof window !== 'undefined' && window.location?.hostname) {
    const isTopFrame = (() => {
      try {
        return window.self === window.top;
      } catch {
        return false;
      }
    })();
    const currentHost = window.location.hostname.toLowerCase();
    if (
      isTopFrame &&
      (LEGACY_PLATFORM_DOMAINS.includes(currentHost) || currentHost.endsWith('.ai.studio'))
    ) {
      const target = `${OFFICIAL_PLATFORM_URL}${window.location.pathname}${window.location.search}${window.location.hash}`;
      window.location.replace(target);
    }
  }
} catch {}

// Validate Firestore & Storage connectivity on boot without blocking UI render
try {
  testFirestoreConnection().catch(() => {});
} catch {}

// Recover automatically once if a stale post-deployment chunk fails to preload
if (typeof window !== 'undefined') {
  try {
    window.addEventListener('vite:preloadError', (event) => {
      event.preventDefault();
      attemptSafeChunkReload();
    });
  } catch {}
}

// Localize error boundary cleanly using saved or auto-detected language
const getFallbackErrorLang = () => {
  try {
    const saved = localStorage.getItem(USER_LANGUAGE_OVERRIDE_KEY);
    if (saved && isSupportedLanguage(saved.trim().toLowerCase())) {
      return saved.trim().toLowerCase() as ReturnType<typeof detectAutoVisitorLanguage>;
    }
  } catch {}
  try {
    return detectAutoVisitorLanguage();
  } catch {
    return 'ar';
  }
};

interface ErrorBoundaryState {
  hasError: boolean;
  errorMessage: string;
}

class RootErrorBoundary extends React.Component<{ children: React.ReactNode }, ErrorBoundaryState> {
  constructor(props: { children: React.ReactNode }) {
    super(props);
    this.state = { hasError: false, errorMessage: '' };
  }

  static getDerivedStateFromError(error: unknown): ErrorBoundaryState {
    return {
      hasError: true,
      errorMessage: error instanceof Error ? error.message : String(error || 'Unknown error'),
    };
  }

  componentDidCatch(error: unknown, errorInfo: React.ErrorInfo) {
    console.error('[RootErrorBoundary] Caught runtime error:', error, errorInfo);
    try {
      const autoRecovered = sessionStorage.getItem('syomax_auto_recovered');
      if (!autoRecovered) {
        sessionStorage.setItem('syomax_auto_recovered', 'true');
        localStorage.removeItem('chayef_assoc_current_admin_session_v1');
        localStorage.removeItem('chayef_assoc_logged_in_member_id_v1');
        localStorage.removeItem('chayef_active_tenant_id_v2');
        this.setState({ hasError: false, errorMessage: '' });
      }
    } catch {}
  }

  handleResetAndReload = () => {
    try {
      sessionStorage.clear();
      localStorage.removeItem('chayef_assoc_current_admin_session_v1');
      localStorage.removeItem('chayef_assoc_logged_in_member_id_v1');
      localStorage.removeItem('chayef_active_tenant_id_v2');
    } catch {}
    window.location.href = '/';
  };

  render() {
    if (this.state.hasError) {
      let fbLang: ReturnType<typeof getFallbackErrorLang> = 'ar';
      let brandTitle = 'SYOMAX منصة العمل الجمعوي';
      try {
        fbLang = getFallbackErrorLang();
        brandTitle = tr('SYOMAX منصة العمل الجمعوي', fbLang);
      } catch {
        fbLang = 'ar';
      }
      const fbDir = fbLang === 'ar' ? 'rtl' : 'ltr';
      const errorMsgByLang: Record<string, string> = {
        ar: 'حدث خطأ مؤقت أثناء تحميل بيانات الجلسة. اضغط على الزر أدناه لتحديث الواجهة فوراً.',
        fr: 'Une erreur temporaire est survenue lors du chargement de la session. Cliquez ci-dessous pour actualiser.',
        en: 'A temporary error occurred while loading session data. Click below to reload immediately.',
        es: 'Ocurrió un error temporal al cargar los datos de la sesión. Haga clic abajo para recargar.',
        de: 'Beim Laden der Sitzungsdaten ist ein vorübergehender Fehler aufgetreten. Klicken Sie unten zum Neuladen.',
        it: 'Si è verificato un errore temporaneo nel caricamento della sessione. Clicca qui sotto per ricaricare.',
        tr: 'Oturum verileri yüklenirken geçici bir hata oluştu. Yenilemek için aşağıya tıklayın.',
        pt: 'Ocorreu um erro temporário ao carregar a sessão. Clique abaixo para recarregar de imediato.',
        zh: '加载会话数据时发生临时错误。请点击下方按钮立即刷新。',
        ja: 'セッションデータの読み込み中に一時的なエラーが発生しました。下のボタンをクリックして再読み込みしてください。',
      };
      const reloadBtnByLang: Record<string, string> = {
        ar: 'تحديث وإعادة فتح المنصة',
        fr: 'Actualiser et rouvrir la plateforme',
        en: 'Reload & Reopen Platform',
        es: 'Recargar y Reabrir la Plataforma',
        de: 'Plattform neu laden & öffnen',
        it: 'Ricarica e Riapri Piattaforma',
        tr: 'Platformu Yenile ve Aç',
        pt: 'Recarregar e Reabrir Plataforma',
        zh: '刷新并重新打开平台',
        ja: 'プラットフォームを再読み込みして開く',
      };
      return (
        <div
          dir={fbDir}
          className="min-h-screen bg-slate-50 text-slate-900 flex items-center justify-center p-6 font-['Cairo',sans-serif]"
        >
          <div className="max-w-md w-full bg-white rounded-3xl border border-slate-200 shadow-xl p-8 text-center space-y-4">
            <div className="w-14 h-14 rounded-2xl bg-emerald-600 text-white font-black text-xl flex items-center justify-center mx-auto shadow-md">
              S
            </div>
            <h1 className="text-xl font-black text-slate-900">{brandTitle}</h1>
            <p className="text-sm text-slate-600 leading-relaxed">
              {errorMsgByLang[fbLang] || errorMsgByLang.en}
            </p>
            <button
              type="button"
              onClick={this.handleResetAndReload}
              className="w-full py-3 px-6 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white font-bold text-sm shadow-md transition-all cursor-pointer"
            >
              {reloadBtnByLang[fbLang] || reloadBtnByLang.en}
            </button>
          </div>
        </div>
      );
    }
    return this.props.children;
  }
}

let rootElement = document.getElementById('root');
if (!rootElement) {
  rootElement = document.createElement('div');
  rootElement.id = 'root';
  document.body.appendChild(rootElement);
}

try {
  createRoot(rootElement).render(
    <StrictMode>
      <RootErrorBoundary>
        <CurrencyProvider>
          <LanguageProvider>
            <Suspense
              fallback={
                <div dir="rtl" className="min-h-screen bg-slate-50 text-slate-900 flex flex-col items-center justify-center gap-4 p-6 font-['Cairo',sans-serif]">
                  <div className="w-12 h-12 rounded-2xl bg-emerald-600 text-white font-black text-xl flex items-center justify-center shadow-md">
                    S
                  </div>
                  <div className="text-base font-black text-slate-900">SYOMAX منصة العمل الجمعوي</div>
                  <div className="w-8 h-8 rounded-full border-4 border-emerald-600 border-t-transparent animate-spin" />
                </div>
              }
            >
              <App />
            </Suspense>
          </LanguageProvider>
        </CurrencyProvider>
      </RootErrorBoundary>
    </StrictMode>
  );
} catch (bootErr) {
  console.error('[SYOMAX Boot] Failed to mount root application:', bootErr);
  if (rootElement) {
    rootElement.innerHTML =
      '<div dir="rtl" style="min-height:100vh;display:flex;align-items:center;justify-content:center;background:#f8fafc;font-family:Cairo,sans-serif;padding:24px;"><div style="max-width:420px;width:100%;background:#fff;border:1px solid #e2e8f0;border-radius:20px;padding:28px;text-align:center;"><h1 style="font-size:20px;font-weight:800;color:#0f172a;margin:0 0 10px;">SYOMAX منصة العمل الجمعوي</h1><p style="font-size:14px;color:#475569;margin:0 0 18px;">حدث خطأ مؤقت أثناء تشغيل المنصة. يرجى إعادة تحميل الصفحة.</p><button onclick="window.location.reload()" style="width:100%;padding:12px 20px;border-radius:12px;border:none;background:#059669;color:#fff;font-weight:700;cursor:pointer;">إعادة تحميل المنصة</button></div></div>';
  }
}
