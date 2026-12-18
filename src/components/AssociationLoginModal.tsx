import React, { useState, useEffect } from 'react';
import { motion, AnimatePresence } from 'motion/react';
import {
  X,
  LogIn,
  User,
  Phone,
  Lock,
  Eye,
  EyeOff,
  AlertCircle,
  CheckCircle2,
  Sparkles,
  ArrowRight,
  ArrowLeft,
  ShieldCheck,
  Building2,
  KeyRound,
  RefreshCw,
  PlusCircle,
  HelpCircle,
  Smartphone
} from 'lucide-react';
import { AssociationTenant, CurrentAdminSession, UserRole, AssociationOwner, Member } from '../types';
import { 
  authenticatePlatformAccount, 
  lookupPlatformAccount, 
  resetPlatformOwnerPassword,
  getAllTenants 
} from '../tenantStorage';
import { useLanguage } from '../context/LanguageContext';
import { tr } from '../i18n/tr';
import { getLocalizedAssociationName, getLocalizedCityName } from '../utils/languageEngine';

interface AssociationLoginModalProps {
  isOpen: boolean;
  onClose: () => void;
  onLoginSuccess: (tenant: AssociationTenant, session: CurrentAdminSession | null, role: UserRole, member?: Member) => void;
  onOpenCreateWizard: () => void;
  onShowToast: (message: string, type: 'success' | 'error' | 'info') => void;
}

export const AssociationLoginModal: React.FC<AssociationLoginModalProps> = ({
  isOpen,
  onClose,
  onLoginSuccess,
  onOpenCreateWizard,
  onShowToast,
}) => {
  const { lang, dir } = useLanguage();
  // Mode: 'login' | 'forgot_password'
  const [mode, setMode] = useState<'login' | 'forgot_password'>('login');

  // Login form state
  const [identifier, setIdentifier] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [isLoading, setIsLoading] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  // Forgot password form state
  const [resetIdentifier, setResetIdentifier] = useState('');
  const [isSearchingAccount, setIsSearchingAccount] = useState(false);
  const [accountFoundInfo, setAccountFoundInfo] = useState<{
    associationName: string;
    ownerName?: string;
    tenantId: string;
    city?: string;
  } | null>(null);
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [showNewPassword, setShowNewPassword] = useState(false);
  const [isResetting, setIsResetting] = useState(false);
  const [resetErrorMessage, setResetErrorMessage] = useState<string | null>(null);

  useEffect(() => {
    if (isOpen) {
      setIdentifier('');
      setPassword('');
      setShowPassword(false);
      setErrorMessage(null);
      setIsLoading(false);
      setMode('login');
      setResetIdentifier('');
      setAccountFoundInfo(null);
      setCurrentPassword('');
      setNewPassword('');
      setConfirmPassword('');
      setResetErrorMessage(null);
    }
  }, [isOpen]);

  if (!isOpen) return null;

  const handleLoginSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMessage(null);

    const cleanId = identifier.trim();
    const cleanPass = password.trim();

    if (!cleanId) {
      setErrorMessage(tr('يرجى إدخال اسم المستخدم الخاص بحسابك.', lang));
      return;
    }

    if (!cleanPass) {
      setErrorMessage(tr('يرجى إدخال كلمة المرور.', lang));
      return;
    }

    setIsLoading(true);

    try {
      const result = await authenticatePlatformAccount(cleanId, cleanPass, undefined, {
        adminOnly: true,
        loginContext: 'main_portal',
      });

      if (result.success && result.tenant && result.role !== 'member' && result.session) {
        const localizedTenantName = getLocalizedAssociationName(result.tenant, lang);
        onShowToast(tr(`تم تسجيل الدخول بنجاح! جاري تحويلك لمنصة «${localizedTenantName}»`, lang), 'success');
        onLoginSuccess(result.tenant, result.session, result.role || 'admin');
        onClose();
        return;
      }
      setErrorMessage(tr(result.error || 'فشل تسجيل الدخول. يرجى التحقق من صحة البيانات.', lang));
    } catch (err) {
      console.error('[AssociationLoginModal] login error:', err);
      setErrorMessage(tr('حدث خطأ أثناء الاتصال بالخادم. يرجى إعادة المحاولة.', lang));
    } finally {
      setIsLoading(false);
    }
  };

  const handleLookupAccount = async (e: React.FormEvent) => {
    e.preventDefault();
    setResetErrorMessage(null);
    setAccountFoundInfo(null);

    const cleanId = resetIdentifier.trim();
    if (!cleanId) {
      setResetErrorMessage(tr('يرجى إدخال رقم الهاتف أو الاسم للبحث.', lang));
      return;
    }

    setIsSearchingAccount(true);
    try {
      const res = await lookupPlatformAccount(cleanId);
      if (res.found && res.associationName && res.tenantId) {
        setAccountFoundInfo({
          associationName: res.associationName,
          ownerName: res.ownerName,
          tenantId: res.tenantId,
          city: res.city,
        });
      } else {
        setResetErrorMessage(tr(res.error || 'لم يتم العثور على أي جمعية مسجلة بهذه البيانات.', lang));
      }
    } catch (err) {
      setResetErrorMessage(tr('حدث خطأ أثناء البحث. يرجى المحاولة لاحقاً.', lang));
    } finally {
      setIsSearchingAccount(false);
    }
  };

  const handleResetPasswordSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setResetErrorMessage(null);

    if (!currentPassword.trim()) {
      setResetErrorMessage(tr('يرجى إدخال كلمة المرور الحالية للتحقق من ملكية الحساب، أو التواصل مع الإدارة العامة للمنصة في حال نسيانها.', lang));
      return;
    }

    if (!newPassword || newPassword.length < 6) {
      setResetErrorMessage(tr('يجب أن تتكون كلمة المرور الجديدة من 6 خانات على الأقل.', lang));
      return;
    }

    if (newPassword !== confirmPassword) {
      setResetErrorMessage(tr('كلمتا المرور غير متطابقتين.', lang));
      return;
    }

    setIsResetting(true);
    try {
      const res = await resetPlatformOwnerPassword(resetIdentifier, newPassword, currentPassword);
      if (res.success) {
        onShowToast(tr('تم تحديث كلمة المرور بنجاح! يمكنك الآن تسجيل الدخول.', lang), 'success');
        // Pre-fill login with updated credentials
        setIdentifier(resetIdentifier);
        setPassword(newPassword);
        setMode('login');
      } else {
        setResetErrorMessage(tr(res.error || 'تعذر تحديث كلمة المرور.', lang));
      }
    } catch (err) {
      setResetErrorMessage(tr('حدث خطأ أثناء تحديث كلمة المرور.', lang));
    } finally {
      setIsResetting(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-950/75 backdrop-blur-xs overflow-y-auto">
      <motion.div
        initial={{ opacity: 0, scale: 0.95, y: 15 }}
        animate={{ opacity: 1, scale: 1, y: 0 }}
        exit={{ opacity: 0, scale: 0.95, y: 15 }}
        transition={{ duration: 0.2 }}
        className="relative w-full max-w-lg bg-white rounded-3xl shadow-2xl border border-slate-100 overflow-hidden my-8"
        dir={dir}
      >
        {/* Modal Top Header with Brand Decoration */}
        <div className="relative bg-gradient-to-r from-emerald-800 via-emerald-700 to-teal-800 p-6 sm:p-7 text-white overflow-hidden">
          <div className="absolute top-0 left-0 right-0 h-1 bg-gradient-to-r from-amber-400 via-emerald-300 to-teal-200" />
          <div className="absolute -left-10 -bottom-10 w-36 h-36 bg-white/5 rounded-full blur-xl pointer-events-none" />
          <div className="absolute -right-10 -top-10 w-36 h-36 bg-amber-400/10 rounded-full blur-xl pointer-events-none" />

          <div className="flex items-start justify-between relative z-10">
            <div className="flex items-center gap-3.5">
              <div className="w-12 h-12 rounded-2xl bg-white/10 border border-white/20 backdrop-blur-md flex items-center justify-center shadow-inner">
                {mode === 'login' ? (
                  <LogIn className="w-6 h-6 text-amber-300" />
                ) : (
                  <KeyRound className="w-6 h-6 text-amber-300" />
                )}
              </div>
              <div>
                <div className="flex items-center gap-2">
                  <span className="text-[11px] font-bold tracking-wider px-2 py-0.5 rounded-full bg-emerald-500/30 text-emerald-200 border border-emerald-400/30 uppercase">
                    {tr('SYOMAX منصة العمل الجمعوي', lang)}
                  </span>
                  <span className="flex h-2 w-2 relative">
                    <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-emerald-400 opacity-75"></span>
                    <span className="relative inline-flex rounded-full h-2 w-2 bg-emerald-400"></span>
                  </span>
                </div>
                <h3 className="text-xl sm:text-2xl font-black text-white mt-1">
                  {mode === 'login' ? tr('تسجيل الدخول إلى منصتك', lang) : tr('استعادة كلمة المرور', lang)}
                </h3>
              </div>
            </div>

            <button
              onClick={onClose}
              className="p-2 text-white/80 hover:text-white hover:bg-white/10 rounded-xl transition-all cursor-pointer"
              aria-label={tr('إغلاق', lang)}
            >
              <X className="w-5 h-5" />
            </button>
          </div>

          <p className="text-xs sm:text-sm text-emerald-100/90 mt-3 leading-relaxed relative z-10">
            {mode === 'login'
              ? tr('أدخل اسم المستخدم وكلمة المرور الخاصين بحساب مدير الجمعية أو الإدارة للدخول إلى لوحة التحكم. (دخول المنخرطين يتم حصرياً من داخل صفحة جمعيتهم عبر زر «تسجيل الدخول كمنخرط»).', lang)
              : tr('أدخل اسم المستخدم أو رقم الهاتف أو الاسم المسجل لجمعيتك لاسترجاع الحساب وتعيين كلمة مرور جديدة.', lang)}
          </p>
        </div>

        {/* Modal Body */}
        <div className="p-6 sm:p-7">
          {mode === 'login' ? (
            /* ==================== LOGIN FORM ==================== */
            <form onSubmit={handleLoginSubmit} className="space-y-4">
              {errorMessage && (
                <motion.div
                  initial={{ opacity: 0, y: -8 }}
                  animate={{ opacity: 1, y: 0 }}
                  className="p-3.5 bg-rose-50 border border-rose-200 rounded-2xl flex items-start gap-3 text-rose-800 text-xs sm:text-sm"
                >
                  <AlertCircle className="w-5 h-5 text-rose-500 shrink-0 mt-0.5" />
                  <div className="leading-relaxed flex-1">{errorMessage}</div>
                </motion.div>
              )}

              {/* Identifier Input (Strictly Username) */}
              <div>
                <label className="block text-xs font-bold text-slate-700 mb-1.5 flex items-center justify-between">
                  <span className="flex items-center gap-1.5">
                    <User className="w-3.5 h-3.5 text-emerald-600" />
                    {tr('إدخال اسم المستخدم', lang)}
                  </span>
                  <span className="text-[10px] text-slate-500 font-normal">
                    {tr('(خاص بمسؤولي وإدارة الجمعية فقط)', lang)}
                  </span>
                </label>
                <div className="relative">
                  <input
                    type="text"
                    autoComplete="username"
                    value={identifier}
                    onChange={(e) => {
                      setIdentifier(e.target.value);
                      if (errorMessage) setErrorMessage(null);
                    }}
                    placeholder={tr('أدخل اسم المستخدم الخاص بحسابك', lang)}
                    className="w-full px-4 py-3 bg-slate-50 border border-slate-200 rounded-xl text-slate-900 text-sm focus:outline-hidden focus:ring-2 focus:ring-emerald-500 focus:border-emerald-500 transition-all placeholder:text-slate-500 ps-10"
                    disabled={isLoading}
                    autoFocus
                  />
                  <div className="absolute top-3.5 start-3 text-slate-500 pointer-events-none">
                    <User className="w-4 h-4" />
                  </div>
                </div>
              </div>

              {/* Password Input */}
              <div>
                <div className="flex items-center justify-between mb-1.5">
                  <label className="text-xs font-bold text-slate-700 flex items-center gap-1.5">
                    <Lock className="w-3.5 h-3.5 text-emerald-600" />
                    {tr('كلمة المرور', lang)}
                  </label>
                  <button
                    type="button"
                    onClick={() => {
                      setMode('forgot_password');
                      setResetIdentifier(identifier);
                      setErrorMessage(null);
                    }}
                    className="text-xs font-semibold text-emerald-600 hover:text-emerald-800 hover:underline cursor-pointer transition-colors"
                  >
                    {tr('نسيت كلمة المرور؟', lang)}
                  </button>
                </div>
                <div className="relative">
                  <input
                    type={showPassword ? 'text' : 'password'}
                    autoComplete="current-password"
                    dir="ltr"
                    value={password}
                    onChange={(e) => {
                      setPassword(e.target.value);
                      if (errorMessage) setErrorMessage(null);
                    }}
                    placeholder="••••••••"
                    className="w-full px-4 py-3 bg-slate-50 border border-slate-200 rounded-xl text-slate-900 text-sm text-start focus:outline-hidden focus:ring-2 focus:ring-emerald-500 focus:border-emerald-500 transition-all placeholder:text-slate-500 ps-10 pe-11"
                    disabled={isLoading}
                  />
                  <div className="absolute top-3.5 start-3 text-slate-500 pointer-events-none">
                    <Lock className="w-4 h-4" />
                  </div>
                  <button
                    type="button"
                    onClick={() => setShowPassword(!showPassword)}
                    className="absolute top-3 end-3 text-slate-500 hover:text-slate-600 p-0.5 rounded cursor-pointer"
                    tabIndex={-1}
                  >
                    {showPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                  </button>
                </div>
              </div>

              {/* Submit Button */}
              <button
                type="submit"
                disabled={isLoading}
                className="w-full py-3.5 px-6 bg-gradient-to-r from-emerald-600 to-teal-600 hover:from-emerald-700 hover:to-teal-700 text-white font-black text-sm sm:text-base rounded-xl shadow-md hover:shadow-lg transition-all flex items-center justify-center gap-2 cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed mt-2"
              >
                {isLoading ? (
                  <>
                    <RefreshCw className="w-4 h-4 animate-spin text-white" />
                    <span>{tr('جاري التحقق والتعرف على منصتك...', lang)}</span>
                  </>
                ) : (
                  <>
                    <LogIn className="w-4 h-4 text-white" />
                    <span>{tr('دخول إلى منصتي', lang)}</span>
                    <ArrowLeft className={`w-4 h-4 text-emerald-200 ${lang === 'ar' ? '' : 'rotate-180'}`} />
                  </>
                )}
              </button>

              {/* Data Isolation Guarantee Badge */}
              <div className="p-2.5 rounded-xl bg-slate-50 border border-slate-100 flex items-center justify-center gap-2 text-[11px] text-slate-600 font-medium">
                <ShieldCheck className="w-3.5 h-3.5 text-emerald-600 shrink-0" />
                <span>{tr('نظام عزل مشدد: دخولك ينقلك حصرياً إلى قاعدة بيانات جمعيتك المستقلة', lang)}</span>
              </div>

              {/* Divider & Option to Create New Association */}
              <div className="relative pt-2">
                <div className="absolute inset-0 flex items-center">
                  <div className="w-full border-t border-slate-200" />
                </div>
                <div className="relative flex justify-center text-xs uppercase">
                  <span className="bg-white px-3 text-slate-500 font-semibold">{tr('أو', lang)}</span>
                </div>
              </div>

              {/* Create New Association CTA Card */}
              <div className="p-4 bg-gradient-to-r from-amber-50 to-orange-50/50 border border-amber-200/80 rounded-2xl flex items-center justify-between gap-3">
                <div className="flex items-center gap-3">
                  <div className="w-10 h-10 rounded-xl bg-amber-500/10 border border-amber-300 flex items-center justify-center shrink-0">
                    <Sparkles className="w-5 h-5 text-amber-600" />
                  </div>
                  <div>
                    <h4 className="text-xs sm:text-sm font-bold text-slate-900">
                      {tr('لا تملك منصة لجمعيتك بعد؟', lang)}
                    </h4>
                    <p className="text-[11px] text-slate-600">
                      {tr('احصل على منصة إلكترونية مستقلة لجمعيتك في دقيقة واحدة', lang)}
                    </p>
                  </div>
                </div>

                <button
                  type="button"
                  onClick={() => {
                    onClose();
                    onOpenCreateWizard();
                  }}
                  className="px-3.5 py-2 bg-amber-500 hover:bg-amber-600 text-slate-950 font-bold text-xs rounded-xl shadow-xs hover:shadow-md transition-all flex items-center gap-1.5 shrink-0 cursor-pointer"
                >
                  <PlusCircle className="w-3.5 h-3.5" />
                  <span>{tr('إنشاء منصة', lang)}</span>
                </button>
              </div>
            </form>
          ) : (
            /* ==================== FORGOT PASSWORD VIEW ==================== */
            <div className="space-y-4">
              {resetErrorMessage && (
                <div className="p-3 bg-rose-50 border border-rose-200 rounded-xl flex items-start gap-2.5 text-rose-800 text-xs sm:text-sm">
                  <AlertCircle className="w-4 h-4 text-rose-500 shrink-0 mt-0.5" />
                  <div>{resetErrorMessage}</div>
                </div>
              )}

              {!accountFoundInfo ? (
                /* Step 1: Find Account */
                <form onSubmit={handleLookupAccount} className="space-y-4">
                  <div>
                    <label className="block text-xs font-bold text-slate-700 mb-1.5 flex items-center gap-1.5">
                      <Phone className="w-3.5 h-3.5 text-emerald-600" />
                      {tr('رقم الهاتف أو الإسم المسجل للجمعية', lang)}
                    </label>
                    <input
                      type="text"
                      value={resetIdentifier}
                      onChange={(e) => setResetIdentifier(e.target.value)}
                      placeholder={tr('مثال: 0612458765 أو أحمد المنصوري', lang)}
                      className="w-full px-4 py-3 bg-slate-50 border border-slate-200 rounded-xl text-slate-900 text-sm focus:outline-hidden focus:ring-2 focus:ring-emerald-500 transition-all placeholder:text-slate-500"
                      disabled={isSearchingAccount}
                      autoFocus
                    />
                  </div>

                  <button
                    type="submit"
                    disabled={isSearchingAccount}
                    className="w-full py-3 px-6 bg-emerald-600 hover:bg-emerald-700 text-white font-bold text-sm rounded-xl transition-all flex items-center justify-center gap-2 cursor-pointer disabled:opacity-50"
                  >
                    {isSearchingAccount ? (
                      <>
                        <RefreshCw className="w-4 h-4 animate-spin text-white" />
                        <span>{tr('جاري البحث عن الجمعية...', lang)}</span>
                      </>
                    ) : (
                      <>
                        <span>{tr('التحقق والبحث عن المنصة', lang)}</span>
                        <ArrowLeft className={`w-4 h-4 ${lang === 'ar' ? '' : 'rotate-180'}`} />
                      </>
                    )}
                  </button>
                </form>
              ) : (
                /* Step 2: Account Identified! Set New Password */
                <form onSubmit={handleResetPasswordSubmit} className="space-y-4">
                  {/* Visual confirmation of found association */}
                  <div className="p-3.5 bg-emerald-50 border border-emerald-200 rounded-2xl flex items-start gap-3">
                    <CheckCircle2 className="w-5 h-5 text-emerald-600 shrink-0 mt-0.5" />
                    <div className="text-xs text-slate-800">
                      <div className="font-bold text-emerald-900 text-sm">
                        {tr('تم العثور على منصة جمعيتك بنجاح!', lang)}
                      </div>
                      <div className="mt-1 flex flex-wrap gap-x-3 gap-y-1 text-slate-600">
                        <span>{tr('الجمعية:', lang)} <strong>{accountFoundInfo.associationName}</strong></span>
                        {accountFoundInfo.ownerName && <span>{tr('المسؤول:', lang)} <strong>{accountFoundInfo.ownerName}</strong></span>}
                        {accountFoundInfo.city && <span>{tr('المدينة:', lang)} <strong>{getLocalizedCityName(accountFoundInfo.city, '', lang)}</strong></span>}
                      </div>
                    </div>
                  </div>

                  <div>
                    <label className="block text-xs font-bold text-slate-700 mb-1.5 flex items-center gap-1.5">
                      <KeyRound className="w-3.5 h-3.5 text-emerald-600" />
                      {tr('كلمة المرور الحالية للتحقق', lang)}
                    </label>
                    <input
                      type="password"
                      value={currentPassword}
                      onChange={(e) => setCurrentPassword(e.target.value)}
                      placeholder="••••••••"
                      className="w-full px-4 py-3 bg-slate-50 border border-slate-200 rounded-xl text-slate-900 text-sm focus:outline-hidden focus:ring-2 focus:ring-emerald-500"
                      disabled={isResetting}
                      autoFocus
                    />
                    <p className="mt-1.5 text-[11px] text-slate-500 leading-relaxed">
                      {tr('في حال نسيان كلمة المرور الحالية، يرجى التواصل مع الإدارة العامة للمنصة (الدعم الفني) لإعادة التعيين بشكل آمن.', lang)}
                    </p>
                  </div>

                  <div>
                    <label className="block text-xs font-bold text-slate-700 mb-1.5 flex items-center gap-1.5">
                      <Lock className="w-3.5 h-3.5 text-emerald-600" />
                      {tr('كلمة المرور الجديدة', lang)}
                    </label>
                    <div className="relative">
                      <input
                        type={showNewPassword ? 'text' : 'password'}
                        value={newPassword}
                        onChange={(e) => setNewPassword(e.target.value)}
                        placeholder="••••••••"
                        className="w-full px-4 py-3 bg-slate-50 border border-slate-200 rounded-xl text-slate-900 text-sm focus:outline-hidden focus:ring-2 focus:ring-emerald-500"
                        disabled={isResetting}
                      />
                      <button
                        type="button"
                        onClick={() => setShowNewPassword(!showNewPassword)}
                        className="absolute top-3 end-3 text-slate-500 hover:text-slate-600 p-0.5 rounded cursor-pointer"
                        tabIndex={-1}
                      >
                        {showNewPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                      </button>
                    </div>
                  </div>

                  <div>
                    <label className="block text-xs font-bold text-slate-700 mb-1.5 flex items-center gap-1.5">
                      <Lock className="w-3.5 h-3.5 text-emerald-600" />
                      {tr('تأكيد كلمة المرور الجديدة', lang)}
                    </label>
                    <input
                      type={showNewPassword ? 'text' : 'password'}
                      value={confirmPassword}
                      onChange={(e) => setConfirmPassword(e.target.value)}
                      placeholder="••••••••"
                      className="w-full px-4 py-3 bg-slate-50 border border-slate-200 rounded-xl text-slate-900 text-sm focus:outline-hidden focus:ring-2 focus:ring-emerald-500"
                      disabled={isResetting}
                    />
                  </div>

                  <button
                    type="submit"
                    disabled={isResetting}
                    className="w-full py-3.5 px-6 bg-emerald-600 hover:bg-emerald-700 text-white font-bold text-sm rounded-xl transition-all flex items-center justify-center gap-2 cursor-pointer disabled:opacity-50"
                  >
                    {isResetting ? (
                      <>
                        <RefreshCw className="w-4 h-4 animate-spin text-white" />
                        <span>{tr('جاري حفظ كلمة المرور...', lang)}</span>
                      </>
                    ) : (
                      <>
                        <CheckCircle2 className="w-4 h-4 text-white" />
                        <span>{tr('حفظ كلمة المرور والعودة للدخول', lang)}</span>
                      </>
                    )}
                  </button>
                </form>
              )}

              {/* Back to Login button */}
              <button
                type="button"
                onClick={() => {
                  setMode('login');
                  setResetErrorMessage(null);
                }}
                className="w-full py-2.5 text-slate-600 hover:text-slate-900 text-xs font-semibold rounded-xl hover:bg-slate-100 transition-all flex items-center justify-center gap-1.5 cursor-pointer mt-2"
              >
                <ArrowRight className={`w-4 h-4 ${lang === 'ar' ? '' : 'rotate-180'}`} />
                <span>{tr('العودة إلى تسجيل الدخول', lang)}</span>
              </button>
            </div>
          )}
        </div>
      </motion.div>
    </div>
  );
};
