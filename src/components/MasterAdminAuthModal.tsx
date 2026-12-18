import React, { useState, useEffect, useRef } from 'react';
import { 
  ShieldCheck, 
  Lock, 
  Mail,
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
  apiEmailPasswordMasterAdminLogin,
  apiSendSuperAdminPasswordReset,
  apiResendSuperAdminEmailVerification,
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

  const [loginMode, setLoginMode] = useState<'password' | 'email'>('password');
  const [password, setPassword] = useState('');
  const [email, setEmail] = useState('');
  const [emailPassword, setEmailPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [isLoading, setIsLoading] = useState(false);
  const [showBootstrapSetup, setShowBootstrapSetup] = useState(false);
  const [serverNeedsSetup, setServerNeedsSetup] = useState(false);
  const [bootstrapPassword, setBootstrapPassword] = useState('');
  const [bootstrapConfirm, setBootstrapConfirm] = useState('');
  const [showResetForm, setShowResetForm] = useState(false);
  const [resetEmail, setResetEmail] = useState('');
  const [isSendingReset, setIsSendingReset] = useState(false);
  const [needsEmailVerification, setNeedsEmailVerification] = useState(false);
  const [isResendingVerification, setIsResendingVerification] = useState(false);

  const passwordInputRef = useRef<HTMLInputElement>(null);

  // Reset, refresh authoritative server identity state, and focus when modal opens
  useEffect(() => {
    if (isOpen) {
      setLoginMode('password');
      setPassword('');
      setEmail('');
      setEmailPassword('');
      setShowPassword(false);
      setError(null);
      setNotice(null);
      setIsLoading(false);
      setShowBootstrapSetup(false);
      setServerNeedsSetup(false);
      setBootstrapPassword('');
      setBootstrapConfirm('');
      setShowResetForm(false);
      setResetEmail('');
      setIsSendingReset(false);
      setNeedsEmailVerification(false);
      setIsResendingVerification(false);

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
      if (e.key === 'Escape' && isOpen && !isLoading) {
        onClose();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [isOpen, isLoading, onClose]);

  if (!isOpen) return null;

  const isBusy = isLoading;
  const needsSetup = Boolean(serverNeedsSetup || platformIdentity?.needsMasterPasswordSetup);

  // Unified Single Password Login Submission
  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setNotice(null);
    setNeedsEmailVerification(false);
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

  // Email + Password Super Admin Login via Firebase Authentication
  const handleEmailSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setNotice(null);
    setNeedsEmailVerification(false);

    const cleanEmail = email.trim();
    const cleanPass = emailPassword.trim();
    if (!cleanEmail || !cleanEmail.includes('@')) {
      setError(tr('يرجى إدخال البريد الإلكتروني المعتمد للمشرف العام.', lang));
      return;
    }
    if (!cleanPass) {
      setError(tr('يرجى إدخال كلمة المرور أولاً.', lang));
      return;
    }

    setIsLoading(true);
    try {
      const res = await apiEmailPasswordMasterAdminLogin(cleanEmail, cleanPass);
      if (res.success && res.session) {
        setMasterAdminSession(res.session);
        onShowToast?.(
          res.message || tr('تم تسجيل الدخول إلى الإدارة العامة للمنصة بنجاح بالبريد الإلكتروني', lang),
          'success'
        );
        onSuccess();
      } else {
        if (res.emailNotVerified || res.errorCode === 'EMAIL_NOT_VERIFIED') {
          setNeedsEmailVerification(true);
        }
        setError(tr(res.error || 'البريد الإلكتروني أو كلمة المرور غير صحيحة.', lang));
      }
    } catch {
      setError(tr('تعذر الاتصال بخادم المصادقة. يرجى التحقق من الاتصال بالإنترنت والمحاولة مرة أخرى.', lang));
    } finally {
      setIsLoading(false);
    }
  };

  const handlePasswordResetSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setNotice(null);
    const targetEmail = (resetEmail || email).trim();
    if (!targetEmail || !targetEmail.includes('@')) {
      setError(tr('يرجى إدخال البريد الإلكتروني المعتمد للمشرف العام.', lang));
      return;
    }
    setIsSendingReset(true);
    try {
      const res = await apiSendSuperAdminPasswordReset(targetEmail);
      if (res.success) {
        setNotice(tr(res.message || 'تم إرسال رابط استعادة كلمة المرور إلى بريدك الإلكتروني بنجاح.', lang));
        setShowResetForm(false);
      } else {
        setError(tr(res.error || 'تعذر إرسال رابط استعادة كلمة المرور.', lang));
      }
    } finally {
      setIsSendingReset(false);
    }
  };

  const handleResendVerification = async () => {
    setError(null);
    setNotice(null);
    setIsResendingVerification(true);
    try {
      const res = await apiResendSuperAdminEmailVerification();
      if (res.success) {
        setNotice(tr(res.message || 'تم إرسال رابط تفعيل البريد الإلكتروني بنجاح.', lang));
      } else {
        setError(tr(res.error || 'تعذر إرسال رابط التفعيل حالياً.', lang));
      }
    } finally {
      setIsResendingVerification(false);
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
            className="mb-5 p-3.5 bg-rose-50 border border-rose-200 text-rose-800 rounded-xl text-xs sm:text-sm font-bold space-y-2 shadow-xs"
            role="alert"
          >
            <div className="flex items-center gap-2.5">
              <AlertTriangle className="w-4 h-4 flex-shrink-0 text-rose-600" />
              <span>{error}</span>
            </div>
            {needsEmailVerification && (
              <button
                type="button"
                onClick={handleResendVerification}
                disabled={isResendingVerification}
                className="text-xs font-black text-emerald-700 hover:text-emerald-800 underline cursor-pointer disabled:opacity-60"
              >
                {isResendingVerification
                  ? tr('جارٍ إرسال رابط التفعيل...', lang)
                  : tr('إعادة إرسال رابط تفعيل البريد الإلكتروني', lang)}
              </button>
            )}
          </div>
        )}

        {/* Success / Info Notification */}
        {notice && (
          <div
            className="mb-5 p-3.5 bg-emerald-50 border border-emerald-200 text-emerald-800 rounded-xl text-xs sm:text-sm font-bold flex items-center gap-2.5 shadow-xs"
            role="status"
          >
            <CheckCircle2 className="w-4 h-4 flex-shrink-0 text-emerald-600" />
            <span>{notice}</span>
          </div>
        )}

        {/* Dual Login Mode Selector: Existing Unified Password OR Super Admin Email + Password (Firebase Auth) */}
        {!(showBootstrapSetup && needsSetup) && (
          <div className="grid grid-cols-2 gap-1.5 p-1 mb-5 bg-slate-100 rounded-xl border border-slate-200/80">
            <button
              type="button"
              disabled={isBusy || isSendingReset}
              onClick={() => {
                setLoginMode('password');
                setShowResetForm(false);
                setError(null);
                setNotice(null);
                setNeedsEmailVerification(false);
              }}
              className={`py-2 px-3 rounded-lg text-xs font-black transition-all flex items-center justify-center gap-1.5 cursor-pointer ${
                loginMode === 'password'
                  ? 'bg-white text-emerald-700 shadow-xs border border-emerald-200/70'
                  : 'text-slate-500 hover:text-slate-700'
              }`}
            >
              <Lock className="w-3.5 h-3.5" />
              <span>{tr('كلمة المرور', lang)}</span>
            </button>
            <button
              type="button"
              disabled={isBusy || isSendingReset}
              onClick={() => {
                setLoginMode('email');
                setShowResetForm(false);
                setError(null);
                setNotice(null);
                setNeedsEmailVerification(false);
              }}
              className={`py-2 px-3 rounded-lg text-xs font-black transition-all flex items-center justify-center gap-1.5 cursor-pointer ${
                loginMode === 'email'
                  ? 'bg-white text-emerald-700 shadow-xs border border-emerald-200/70'
                  : 'text-slate-500 hover:text-slate-700'
              }`}
            >
              <Mail className="w-3.5 h-3.5" />
              <span>{tr('البريد الإلكتروني', lang)}</span>
            </button>
          </div>
        )}

        {/* Cold Server Notice & One-Time Activation Option (only when no master password exists yet) */}
        {needsSetup && !showBootstrapSetup && loginMode === 'password' && (
          <div className="mb-4 p-3.5 bg-amber-50 border border-amber-200 rounded-xl text-xs text-amber-900 space-y-2">
            <div className="font-bold flex items-center gap-1.5">
              <KeyRound className="w-4 h-4 text-amber-600 shrink-0" />
              <span>{tr('لم يتم حفظ كلمة مرور المشرف العام على هذا الخادم بعد', lang)}</span>
            </div>
            <p className="text-[11px] text-amber-800 leading-relaxed">
              {tr('يمكنك الدخول بكلمة مرورك المعتمدة مباشرة أو تفعيل وحفظ كلمة مرور المشرف العام لمرة واحدة.', lang)}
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
        ) : loginMode === 'email' ? (
          showResetForm ? (
            <form onSubmit={handlePasswordResetSubmit} className="space-y-4">
              <div>
                <label className="block text-xs font-bold text-slate-700 mb-1.5">
                  {tr('البريد الإلكتروني للمشرف العام', lang)}
                </label>
                <div className="relative">
                  <div className="absolute inset-y-0 start-0 ps-3.5 flex items-center pointer-events-none text-slate-400">
                    <Mail className="w-5 h-5" />
                  </div>
                  <input
                    type="email"
                    required
                    autoFocus
                    dir="ltr"
                    disabled={isSendingReset}
                    value={resetEmail}
                    onChange={(e) => {
                      setResetEmail(e.target.value);
                      if (error) setError(null);
                    }}
                    placeholder="name@example.com"
                    className="w-full pr-11 pl-4 py-3 text-sm bg-slate-50 border border-slate-200 rounded-xl focus:bg-white focus:border-emerald-500 focus:ring-4 focus:ring-emerald-500/10 transition-all outline-none text-left"
                  />
                </div>
                <p className="text-[11px] text-slate-400 mt-2 leading-relaxed">
                  {tr('سيتم إرسال رابط استعادة كلمة المرور عبر Firebase Authentication إلى البريد الإلكتروني المعتمد.', lang)}
                </p>
              </div>
              <button
                type="submit"
                disabled={isSendingReset}
                className="w-full py-3 bg-gradient-to-r from-emerald-600 to-teal-600 hover:from-emerald-700 hover:to-teal-700 disabled:opacity-60 text-white font-black text-sm rounded-xl shadow-md transition-all flex items-center justify-center gap-2 cursor-pointer"
              >
                {isSendingReset ? (
                  <>
                    <RefreshCw className="w-4 h-4 animate-spin" />
                    <span>{tr('جارٍ إرسال رابط الاستعادة...', lang)}</span>
                  </>
                ) : (
                  <>
                    <Mail className="w-4 h-4" />
                    <span>{tr('إرسال رابط استعادة كلمة المرور', lang)}</span>
                  </>
                )}
              </button>
              <button
                type="button"
                onClick={() => {
                  setShowResetForm(false);
                  setError(null);
                }}
                disabled={isSendingReset}
                className="w-full py-2 text-xs font-bold text-slate-500 hover:text-slate-700 cursor-pointer"
              >
                {tr('العودة إلى تسجيل الدخول بالبريد الإلكتروني', lang)}
              </button>
            </form>
          ) : (
            <form onSubmit={handleEmailSubmit} className="space-y-4">
              <div>
                <label className="block text-xs font-bold text-slate-700 mb-1.5">
                  {tr('البريد الإلكتروني للمشرف العام', lang)}
                </label>
                <div className="relative">
                  <div className="absolute inset-y-0 start-0 ps-3.5 flex items-center pointer-events-none text-slate-400">
                    <Mail className="w-5 h-5" />
                  </div>
                  <input
                    type="email"
                    required
                    autoFocus
                    autoComplete="email"
                    dir="ltr"
                    disabled={isBusy}
                    value={email}
                    onChange={(e) => {
                      setEmail(e.target.value);
                      if (error) setError(null);
                    }}
                    placeholder="name@example.com"
                    className="w-full pr-11 pl-4 py-3 text-sm bg-slate-50 border border-slate-200 rounded-xl focus:bg-white focus:border-emerald-500 focus:ring-4 focus:ring-emerald-500/10 transition-all outline-none text-left"
                  />
                </div>
              </div>

              <div>
                <div className="flex items-center justify-between mb-1.5">
                  <label className="block text-xs font-bold text-slate-700">
                    {tr('كلمة المرور', lang)}
                  </label>
                  <button
                    type="button"
                    onClick={() => {
                      setResetEmail(email);
                      setShowResetForm(true);
                      setError(null);
                      setNotice(null);
                    }}
                    className="text-[11px] font-bold text-emerald-700 hover:text-emerald-800 hover:underline cursor-pointer"
                  >
                    {tr('نسيت كلمة المرور؟', lang)}
                  </button>
                </div>

                <div className="relative">
                  <div className="absolute inset-y-0 start-0 ps-3.5 flex items-center pointer-events-none text-slate-400">
                    <Lock className="w-5 h-5" />
                  </div>
                  <input
                    type={showPassword ? 'text' : 'password'}
                    required
                    autoComplete="current-password"
                    disabled={isBusy}
                    value={emailPassword}
                    onChange={(e) => {
                      setEmailPassword(e.target.value);
                      if (error) setError(null);
                    }}
                    placeholder={tr('أدخل كلمة مرور حساب المشرف العام', lang)}
                    dir="ltr"
                    className={`w-full pr-11 pl-11 py-3 text-sm bg-slate-50 border rounded-xl focus:bg-white transition-all outline-none text-left font-mono ${
                      error
                        ? 'border-rose-400 focus:border-rose-500 focus:ring-4 focus:ring-rose-500/10'
                        : 'border-slate-200 focus:border-emerald-500 focus:ring-4 focus:ring-emerald-500/10'
                    }`}
                  />
                  <button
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
                  <span>{tr('مصادقة Firebase Authentication • مرتبطة بنفس هوية المشرف العام الثابتة (UID)', lang)}</span>
                </div>
              </div>

              <button
                type="submit"
                disabled={isBusy}
                className="w-full py-3.5 bg-gradient-to-r from-emerald-600 to-teal-600 hover:from-emerald-700 hover:to-teal-700 disabled:opacity-60 text-white font-black text-sm rounded-xl shadow-lg shadow-emerald-600/20 hover:shadow-emerald-600/30 transition-all flex items-center justify-center gap-2 cursor-pointer active:scale-98"
              >
                {isLoading ? (
                  <>
                    <RefreshCw className="w-4 h-4 animate-spin" />
                    <span>{tr('جارٍ التحقق عبر Firebase Authentication...', lang)}</span>
                  </>
                ) : (
                  <>
                    <Mail className="w-4 h-4" />
                    <span>{tr('دخول بالبريد الإلكتروني للمشرف العام', lang)}</span>
                    <ArrowRight className={`w-4 h-4 ${lang === 'ar' ? 'rotate-180' : ''}`} />
                  </>
                )}
              </button>
            </form>
          )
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
