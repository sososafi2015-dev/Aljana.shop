import React, { useState, useEffect, useRef } from 'react';
import { 
  ShieldCheck, 
  Lock, 
  Eye, 
  EyeOff, 
  AlertTriangle, 
  RefreshCw, 
  ArrowRight, 
  X,
  KeyRound,
  CheckCircle2
} from 'lucide-react';
import {
  apiUnifiedMasterAdminLogin,
  apiFirebaseSuperAdminLogin,
  apiBootstrapClaimSuperAdmin,
  fetchPlatformIdentity,
  DEFAULT_PLATFORM_LOGO_URL,
  usePlatformIdentity,
} from '../api/platformIdentityApi';
import { setMasterAdminSession } from '../tenantStorage';
import { useLanguage } from '../context/LanguageContext';
import { tr } from '../i18n/tr';

interface MasterAdminAuthModalProps {
  isOpen: boolean;
  onClose: () => void;
  onSuccess: () => void;
  onShowToast?: (msg: string, type: 'success' | 'error' | 'info') => void;
}

export const MasterAdminAuthModal: React.FC<MasterAdminAuthModalProps> = ({
  isOpen,
  onClose,
  onSuccess,
  onShowToast,
}) => {
  const { lang, dir } = useLanguage();
  const { identity: platformIdentity } = usePlatformIdentity();

  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [isLoading, setIsLoading] = useState(false);
  const [isGoogleLoading, setIsGoogleLoading] = useState(false);
  const [showBootstrapSetup, setShowBootstrapSetup] = useState(false);
  const [serverNeedsSetup, setServerNeedsSetup] = useState(false);
  const [bootstrapPassword, setBootstrapPassword] = useState('');
  const [bootstrapConfirm, setBootstrapConfirm] = useState('');

  const passwordInputRef = useRef<HTMLInputElement>(null);

  // Reset, refresh authoritative server identity state, and focus when modal opens
  useEffect(() => {
    if (isOpen) {
      setPassword('');
      setShowPassword(false);
      setError(null);
      setIsLoading(false);
      setIsGoogleLoading(false);
      setShowBootstrapSetup(false);
      setServerNeedsSetup(false);
      setBootstrapPassword('');
      setBootstrapConfirm('');

      fetchPlatformIdentity()
        .then((fresh) => {
          if (fresh?.needsMasterPasswordSetup) {
            setServerNeedsSetup(true);
          }
        })
        .catch(() => {});

      setTimeout(() => {
        passwordInputRef.current?.focus();
      }, 100);
    }
  }, [isOpen]);

  // Handle ESC key
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && isOpen && !isLoading && !isGoogleLoading) {
        onClose();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [isOpen, isLoading, isGoogleLoading, onClose]);

  if (!isOpen) return null;

  const isBusy = isLoading || isGoogleLoading;
  const needsSetup = Boolean(serverNeedsSetup || platformIdentity?.needsMasterPasswordSetup);

  // Unified Single Password Login Submission
  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    const trimmed = password.trim();

    if (!trimmed) {
      setError(tr('يرجى إدخال كلمة المرور أولاً.', lang));
      return;
    }

    setIsLoading(true);

    try {
      const res = await apiUnifiedMasterAdminLogin(trimmed);
      if (res.success && res.session) {
        setMasterAdminSession(res.session);
        const welcomeMsg = res.role === 'secondary_admin'
          ? (res.message || tr(`مرحباً بك يا ${res.session.fullName || 'أدمن مساعد'}، تم تسجيل الدخول بنجاح`, lang))
          : tr('تم تسجيل الدخول إلى الإدارة العامة للمنصة بنجاح', lang);
        onShowToast?.(welcomeMsg, 'success');
        onSuccess();
      } else {
        if (res.needsMasterPasswordSetup || res.errorCode === 'MASTER_PASSWORD_NOT_CONFIGURED') {
          setServerNeedsSetup(true);
        }
        setError(tr(res.error || 'كلمة المرور غير صحيحة، يرجى المحاولة مرة أخرى.', lang));
        passwordInputRef.current?.select();
      }
    } catch {
      setError(tr('تعذر الاتصال بخادم المصادقة. يرجى التحقق من الاتصال بالإنترنت والمحاولة مرة أخرى.', lang));
    } finally {
      setIsLoading(false);
    }
  };

  // Verified Google / Firebase Auth Login for Super Admin
  const handleGoogleSuperAdminLogin = async () => {
    setError(null);
    setIsGoogleLoading(true);
    try {
      const res = await apiFirebaseSuperAdminLogin();
      if (res.success && res.session) {
        setMasterAdminSession(res.session);
        onShowToast?.(
          res.message || tr('تم تسجيل الدخول بحساب المشرف العام المعتمد ومزامنة التخزين السحابي بنجاح', lang),
          'success'
        );
        onSuccess();
      } else {
        setError(tr(res.error || 'تعذر التحقق من حساب المشرف العام عبر Google.', lang));
      }
    } catch {
      setError(tr('تعذر تسجيل الدخول عبر حساب Google المعتمد.', lang));
    } finally {
      setIsGoogleLoading(false);
    }
  };

  // One-time bootstrap claim when server has no configured password yet
  const handleBootstrapSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    const p1 = bootstrapPassword.trim();
    const p2 = bootstrapConfirm.trim();
    if (p1.length < 8) {
      setError(tr('يجب أن تتكون كلمة المرور من 8 أحرف أو أرقام على الأقل.', lang));
      return;
    }
    if (p1 !== p2) {
      setError(tr('تأكيد كلمة المرور غير متطابق.', lang));
      return;
    }
    setIsLoading(true);
    try {
      const res = await apiBootstrapClaimSuperAdmin(p1, p2);
      if (res.success && res.session) {
        setMasterAdminSession(res.session);
        onShowToast?.(
          res.message || tr('تم حفظ كلمة مرور المشرف العام وتفعيل الجلسة بنجاح', lang),
          'success'
        );
        onSuccess();
      } else {
        setError(tr(res.error || 'تعذر تفعيل كلمة مرور المشرف العام.', lang));
      }
    } catch {
      setError(tr('تعذر الاتصال بالخادم لتفعيل كلمة المرور.', lang));
    } finally {
      setIsLoading(false);
    }
  };

  const logoSrc = platformIdentity?.platformLogo || DEFAULT_PLATFORM_LOGO_URL;

  return (
    <div 
      className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-950/80 backdrop-blur-sm animate-fade-in"
      dir={dir}
      onClick={(e) => {
        if (e.target === e.currentTarget && !isBusy) {
          onClose();
        }
      }}
    >
      <div 
        id="master-admin-auth-modal-content"
        className="w-full max-w-md bg-white rounded-3xl shadow-2xl border border-slate-100 p-6 sm:p-8 relative overflow-hidden animate-scale-in max-h-[92vh] overflow-y-auto"
      >
        {/* Subtle decorative top border */}
        <div className="absolute top-0 right-0 left-0 h-1.5 bg-gradient-to-r from-emerald-500 via-teal-500 to-emerald-600" />
        <div className="absolute -top-12 -left-12 w-40 h-40 bg-emerald-500/10 rounded-full blur-2xl pointer-events-none" />

        {/* Close Button */}
        <button
          id="btn-close-master-auth-modal"
          type="button"
          onClick={onClose}
          disabled={isBusy}
          className="absolute top-5 end-5 p-2 text-slate-400 hover:text-slate-700 hover:bg-slate-100 rounded-full transition-colors cursor-pointer"
          title={tr('إغلاق', lang)}
        >
          <X className="w-5 h-5" />
        </button>

        {/* Header */}
        <div className="text-center mb-6">
          {logoSrc ? (
            <div className="w-20 h-20 sm:w-24 sm:h-24 rounded-full bg-white border-2 border-emerald-500/30 shadow-lg p-1.5 mx-auto mb-3.5 flex items-center justify-center overflow-hidden">
              <img
                src={logoSrc}
                alt={platformIdentity?.platformName || 'SYOMAX'}
                className="w-full h-full object-contain rounded-full select-none"
                referrerPolicy="no-referrer"
                onError={(e) => {
                  if (!e.currentTarget.src.endsWith(DEFAULT_PLATFORM_LOGO_URL)) {
                    e.currentTarget.src = DEFAULT_PLATFORM_LOGO_URL;
                  }
                }}
              />
            </div>
          ) : (
            <div className="w-16 h-16 sm:w-20 sm:h-20 rounded-full bg-gradient-to-tr from-emerald-600 to-teal-600 text-white flex items-center justify-center mx-auto mb-3 shadow-lg shadow-emerald-600/25">
              <ShieldCheck className="w-8 h-8 sm:w-10 sm:h-10" />
            </div>
          )}
          <div className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full bg-emerald-50 border border-emerald-200/80 text-[11px] font-black text-emerald-800 mb-2">
            <Lock className="w-3 h-3 text-emerald-600" />
            <span>{tr('منطقة آمنة ومحمية', lang)}</span>
          </div>
          <h2 className="text-xl sm:text-2xl font-black text-slate-900">
            {tr('دخول إلى الإدارة العامة للمنصة', lang)}
          </h2>
          <p className="text-xs text-slate-500 mt-1 font-medium leading-relaxed">
            {tr('يرجى إدخال كلمة المرور المعتمدة للتحقق من الصلاحيات والمتابعة', lang)}
          </p>
        </div>

        {/* Error Notification Alert */}
        {error && (
          <div 
            id="master-auth-error-box"
            className="mb-5 p-3.5 bg-rose-50 border border-rose-200 text-rose-800 rounded-xl text-xs sm:text-sm font-bold flex items-center gap-2.5 shadow-xs"
            role="alert"
          >
            <AlertTriangle className="w-4 h-4 flex-shrink-0 text-rose-600" />
            <span>{error}</span>
          </div>
        )}

        {/* Cold Server Notice & One-Time Activation Option (only when no master password exists yet) */}
        {needsSetup && !showBootstrapSetup && (
          <div className="mb-4 p-3.5 bg-amber-50 border border-amber-200 rounded-xl text-xs text-amber-900 space-y-2">
            <div className="font-bold flex items-center gap-1.5">
              <KeyRound className="w-4 h-4 text-amber-600 shrink-0" />
              <span>{tr('لم يتم حفظ كلمة مرور المشرف العام على هذا الخادم بعد', lang)}</span>
            </div>
            <p className="text-[11px] text-amber-800 leading-relaxed">
              {tr('يمكنك تسجيل الدخول بحساب Google المعتمد للمشرف العام أدناه، أو إعادة تعيين كلمة مرورك المعتمدة لمرة واحدة.', lang)}
            </p>
            <button
              type="button"
              onClick={() => {
                setShowBootstrapSetup(true);
                setError(null);
              }}
              className="text-xs font-black text-emerald-700 hover:text-emerald-800 underline cursor-pointer"
            >
              {tr('تفعيل وحفظ كلمة مرور المشرف العام الآن', lang)}
            </button>
          </div>
        )}

        {showBootstrapSetup && needsSetup ? (
          <form onSubmit={handleBootstrapSubmit} className="space-y-3.5">
            <div>
              <label className="block text-xs font-bold text-slate-700 mb-1">
                {tr('كلمة مرور المشرف العام المعتمدة', lang)}
              </label>
              <input
                type={showPassword ? 'text' : 'password'}
                required
                minLength={8}
                disabled={isBusy}
                value={bootstrapPassword}
                onChange={(e) => {
                  setBootstrapPassword(e.target.value);
                  if (error) setError(null);
                }}
                placeholder={tr('أدخل كلمة المرور (8 أحرف أو أرقام على الأقل)', lang)}
                dir="ltr"
                autoComplete="new-password"
                className="w-full px-3.5 py-2.5 text-sm bg-slate-50 border border-slate-200 rounded-xl focus:bg-white focus:border-emerald-500 outline-none text-left font-mono"
              />
            </div>
            <div>
              <label className="block text-xs font-bold text-slate-700 mb-1">
                {tr('تأكيد كلمة المرور', lang)}
              </label>
              <input
                type={showPassword ? 'text' : 'password'}
                required
                minLength={8}
                disabled={isBusy}
                value={bootstrapConfirm}
                onChange={(e) => {
                  setBootstrapConfirm(e.target.value);
                  if (error) setError(null);
                }}
                placeholder={tr('أعد إدخال كلمة المرور للتأكيد', lang)}
                dir="ltr"
                autoComplete="new-password"
                className="w-full px-3.5 py-2.5 text-sm bg-slate-50 border border-slate-200 rounded-xl focus:bg-white focus:border-emerald-500 outline-none text-left font-mono"
              />
            </div>
            <button
              type="submit"
              disabled={isBusy}
              className="w-full py-3 bg-gradient-to-r from-emerald-600 to-teal-600 hover:from-emerald-700 hover:to-teal-700 disabled:opacity-60 text-white font-black text-sm rounded-xl shadow-md transition-all flex items-center justify-center gap-2 cursor-pointer"
            >
              {isLoading ? (
                <>
                  <RefreshCw className="w-4 h-4 animate-spin" />
                  <span>{tr('جارٍ الحفظ والتفعيل...', lang)}</span>
                </>
              ) : (
                <>
                  <CheckCircle2 className="w-4 h-4" />
                  <span>{tr('حفظ كلمة المرور والدخول', lang)}</span>
                </>
              )}
            </button>
            <button
              type="button"
              onClick={() => {
                setShowBootstrapSetup(false);
                setError(null);
              }}
              disabled={isBusy}
              className="w-full py-2 text-xs font-bold text-slate-500 hover:text-slate-700 cursor-pointer"
            >
              {tr('العودة إلى تسجيل الدخول العادي', lang)}
            </button>
          </form>
        ) : (
          /* Unified Login Form: Single Password Field */
          <form onSubmit={handleSubmit} className="space-y-4">
            <div>
              <div className="flex items-center justify-between mb-1.5">
                <label 
                  htmlFor="master-admin-password-input" 
                  className="block text-xs font-bold text-slate-700"
                >
                  {tr('كلمة المرور', lang)}
                </label>
                <span className="text-[11px] text-slate-400 font-medium">{tr('مطلوبة للدخول', lang)}</span>
              </div>

              <div className="relative">
                {/* Start Icon (Lock) */}
                <div className="absolute inset-y-0 start-0 ps-3.5 flex items-center pointer-events-none text-slate-400">
                  <Lock className="w-5 h-5" />
                </div>

                {/* Password Input */}
                <input
                  id="master-admin-password-input"
                  ref={passwordInputRef}
                  type={showPassword ? 'text' : 'password'}
                  required
                  autoFocus
                  autoComplete="current-password"
                  disabled={isBusy}
                  value={password}
                  onChange={(e) => {
                    setPassword(e.target.value);
                    if (error) setError(null);
                  }}
                  placeholder={tr('أدخل كلمة المرور الخاصة بحسابك', lang)}
                  dir="ltr"
                  className={`w-full pr-11 pl-11 py-3 text-sm bg-slate-50 border rounded-xl focus:bg-white transition-all outline-none text-left font-mono ${
                    error
                      ? 'border-rose-400 focus:border-rose-500 focus:ring-4 focus:ring-rose-500/10'
                      : 'border-slate-200 focus:border-emerald-500 focus:ring-4 focus:ring-emerald-500/10'
                  }`}
                />

                {/* End Toggle Button (Show/Hide Password) */}
                <button
                  id="btn-toggle-master-password-visibility"
                  type="button"
                  onClick={() => setShowPassword((prev) => !prev)}
                  disabled={isBusy}
                  className="absolute inset-y-0 end-0 pe-3.5 ps-2 flex items-center text-slate-400 hover:text-slate-600 transition-colors cursor-pointer"
                  title={showPassword ? tr('إخفاء كلمة المرور', lang) : tr('إظهار كلمة المرور', lang)}
                >
                  {showPassword ? (
                    <EyeOff className="w-5 h-5 text-emerald-600" />
                  ) : (
                    <Eye className="w-5 h-5" />
                  )}
                </button>
              </div>
              <div className="text-[11px] text-slate-400 mt-2 flex items-center gap-1.5">
                <ShieldCheck className="w-3.5 h-3.5 text-emerald-600 shrink-0" />
                <span>{tr('تسجيل دخول موحد • يتعرف النظام تلقائياً على نوع الحساب والصلاحيات المخصصة', lang)}</span>
              </div>
            </div>

            {/* Submit Action */}
            <button
              id="btn-submit-master-admin-auth"
              type="submit"
              disabled={isBusy}
              className="w-full py-3.5 bg-gradient-to-r from-emerald-600 to-teal-600 hover:from-emerald-700 hover:to-teal-700 disabled:opacity-60 text-white font-black text-sm rounded-xl shadow-lg shadow-emerald-600/20 hover:shadow-emerald-600/30 transition-all flex items-center justify-center gap-2 cursor-pointer active:scale-98"
            >
              {isLoading ? (
                <>
                  <RefreshCw className="w-4 h-4 animate-spin" />
                  <span>{tr('جارٍ التحقق من كلمة المرور والصلاحيات...', lang)}</span>
                </>
              ) : (
                <>
                  <Lock className="w-4 h-4" />
                  <span>{tr('دخول إلى الإدارة العامة للمنصة', lang)}</span>
                  <ArrowRight className={`w-4 h-4 ${lang === 'ar' ? 'rotate-180' : ''}`} />
                </>
              )}
            </button>
          </form>
        )}

        {/* Verified Google / Firebase Auth Option for Super Admin */}
        <div className="mt-4">
          <div className="relative flex items-center py-2">
            <div className="flex-grow border-t border-slate-200" />
            <span className="flex-shrink mx-3 text-[11px] font-bold text-slate-400">
              {tr('أو الدخول السحابي المعتمد', lang)}
            </span>
            <div className="flex-grow border-t border-slate-200" />
          </div>
          <button
            id="btn-google-super-admin-auth-modal"
            type="button"
            onClick={handleGoogleSuperAdminLogin}
            disabled={isBusy}
            className="w-full py-2.5 px-4 bg-white hover:bg-slate-50 border border-slate-200 hover:border-emerald-300 text-slate-700 font-bold text-xs rounded-xl shadow-xs transition-all flex items-center justify-center gap-2 cursor-pointer disabled:opacity-60"
          >
            {isGoogleLoading ? (
              <>
                <RefreshCw className="w-4 h-4 animate-spin text-emerald-600" />
                <span>{tr('جارٍ التحقق عبر حساب Google المعتمد...', lang)}</span>
              </>
            ) : (
              <>
                <ShieldCheck className="w-4 h-4 text-emerald-600 shrink-0" />
                <span>{tr('الدخول بحساب Google المعتمد للمشرف العام', lang)}</span>
              </>
            )}
          </button>
        </div>

        {/* Footer cancel / back */}
        <div className="mt-5 pt-4 border-t border-slate-100 text-center">
          <button
            type="button"
            onClick={onClose}
            disabled={isBusy}
            className="text-xs text-slate-400 hover:text-slate-600 transition-colors font-bold cursor-pointer"
          >
            {tr('إلغاء والعودة للمنصة', lang)}
          </button>
        </div>
      </div>
    </div>
  );
};
