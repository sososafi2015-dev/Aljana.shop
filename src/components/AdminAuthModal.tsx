import React, { useState, useEffect } from 'react';
import { motion } from 'motion/react';
import {
  Lock,
  KeyRound,
  X,
  AlertTriangle,
  Eye,
  EyeOff,
  Shield,
  User as UserIcon,
} from 'lucide-react';
import { Language, SubAdmin, CurrentAdminSession } from '../types';
import { translations } from '../translations';
import { authenticateUnifiedAdmin } from '../security';
import { getStoredSubAdmins } from '../storage';
import { useLanguage } from '../context/LanguageContext';
import { tr } from '../i18n/tr';

interface AdminAuthModalProps {
  isOpen: boolean;
  onClose: () => void;
  onSuccess: (session: CurrentAdminSession) => void;
  adminPin: string;
  subAdmins?: SubAdmin[];
  lang: Language;
  activeTenantId?: string;
}

export const AdminAuthModal: React.FC<AdminAuthModalProps> = ({
  isOpen,
  onClose,
  onSuccess,
  adminPin,
  subAdmins = [],
  lang,
  activeTenantId,
}) => {
  const { dir } = useLanguage();
  const activeLang = lang;
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);

  const t = translations[activeLang] as any;

  useEffect(() => {
    if (isOpen) {
      setUsername('');
      setPassword('');
      setErrorMessage(null);
      setShowPassword(false);
      setIsSubmitting(false);
    }
  }, [isOpen]);

  if (!isOpen) return null;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMessage(null);

    const cleanUser = username.trim();
    const cleanPass = password.trim();
    if (!cleanPass) {
      setErrorMessage(tr('يرجى إدخال كلمة المرور.', activeLang));
      return;
    }

    setIsSubmitting(true);
    try {
      const storedList = getStoredSubAdmins();
      const mergedMap = new Map<string, SubAdmin>();
      for (const item of [...storedList, ...(subAdmins || [])]) {
        if (item && item.id) {
          mergedMap.set(item.id, { ...(mergedMap.get(item.id) || {}), ...item });
        }
      }
      const effectiveSubAdmins = Array.from(mergedMap.values());
      const result = await authenticateUnifiedAdmin(
        cleanPass,
        adminPin,
        effectiveSubAdmins,
        cleanUser,
        activeTenantId
      );
      if (result.success && result.session) {
        setUsername('');
        setPassword('');
        setErrorMessage(null);
        onSuccess(result.session);
      } else {
        setErrorMessage(tr(result.error || 'بيانات الدخول غير صحيحة.', activeLang));
      }
    } catch (err: any) {
      setErrorMessage(
        tr(
          err?.message || 'تعذر الاتصال بالخادم أثناء التحقق. يرجى التأكد من الاتصال والمحاولة مرة أخرى.',
          activeLang
        )
      );
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/75 backdrop-blur-xs" dir={dir}>
      <motion.div
        initial={{ opacity: 0, scale: 0.95, y: 12 }}
        animate={{ opacity: 1, scale: 1, y: 0 }}
        exit={{ opacity: 0, scale: 0.95, y: 12 }}
        className="bg-white rounded-3xl shadow-2xl border border-slate-200 w-full max-w-md overflow-hidden"
      >
        {/* Header */}
        <div className="bg-gradient-to-r from-emerald-800 via-teal-800 to-slate-900 p-6 text-white text-center relative">
          <button
            type="button"
            onClick={onClose}
            className="absolute top-4 end-4 p-1.5 rounded-full bg-white/10 hover:bg-white/20 transition-colors text-white"
            aria-label={tr('إغلاق', activeLang)}
          >
            <X className="w-5 h-5" />
          </button>

          <div className="w-14 h-14 bg-emerald-500/20 border border-emerald-400/30 rounded-2xl flex items-center justify-center mx-auto mb-3 shadow-inner">
            <Lock className="w-7 h-7 text-emerald-200" />
          </div>

          <h3 className="text-xl font-bold tracking-tight">{tr('بوابة دخول الإدارة', activeLang)}</h3>
          <p className="text-emerald-200/90 text-xs mt-1">
            {tr('أدخل اسم المستخدم وكلمة المرور المخصصة للوصول إلى لوحة التحكم', activeLang)}
          </p>
        </div>

        {/* Form (Username + Password only — Firebase verification stays active seamlessly in the background) */}
        <form onSubmit={handleSubmit} className="p-6 space-y-4">
          <div className="space-y-3.5">
            <div>
              <label htmlFor="admin-auth-username-input" className="block text-xs font-bold text-slate-700 mb-1.5">
                {tr('اسم المستخدم', activeLang)}
              </label>
              <div className="relative">
                <UserIcon className="w-4 h-4 text-slate-400 absolute top-3.5 start-3.5 pointer-events-none" />
                <input
                  id="admin-auth-username-input"
                  type="text"
                  autoComplete="username"
                  value={username}
                  onChange={(e) => {
                    setUsername(e.target.value);
                    if (errorMessage) setErrorMessage(null);
                  }}
                  placeholder={tr('أدخل اسم المستخدم', activeLang)}
                  autoFocus
                  disabled={isSubmitting}
                  className="w-full bg-slate-50 border border-slate-300 focus:border-emerald-600 focus:bg-white focus:ring-2 focus:ring-emerald-500/20 rounded-xl py-3 px-10 text-slate-800 text-sm font-medium transition-all outline-hidden"
                />
              </div>
            </div>

            <div>
              <label htmlFor="admin-auth-password-input" className="block text-xs font-bold text-slate-700 mb-1.5">
                {tr('كلمة المرور', activeLang)}
              </label>
              <div className="relative">
                <KeyRound className="w-4 h-4 text-slate-400 absolute top-3.5 start-3.5 pointer-events-none" />

                <input
                  id="admin-auth-password-input"
                  type={showPassword ? 'text' : 'password'}
                  autoComplete="current-password"
                  dir="ltr"
                  value={password}
                  onChange={(e) => {
                    setPassword(e.target.value);
                    if (errorMessage) setErrorMessage(null);
                  }}
                  placeholder="••••••••"
                  disabled={isSubmitting}
                  className="w-full bg-slate-50 border border-slate-300 focus:border-emerald-600 focus:bg-white focus:ring-2 focus:ring-emerald-500/20 rounded-xl py-3 px-10 text-slate-800 text-sm font-medium text-start transition-all outline-hidden"
                />

                <button
                  type="button"
                  onClick={() => setShowPassword(!showPassword)}
                  tabIndex={-1}
                  className="absolute top-3.5 end-3.5 text-slate-400 hover:text-slate-600 transition-colors"
                  aria-label={showPassword ? tr('إخفاء كلمة المرور', activeLang) : tr('إظهار كلمة المرور', activeLang)}
                >
                  {showPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                </button>
              </div>
            </div>
          </div>

          {errorMessage && (
            <motion.div
              initial={{ opacity: 0, y: -4 }}
              animate={{ opacity: 1, y: 0 }}
              role="alert"
              className="mt-2.5 p-3 rounded-xl bg-rose-50 border border-rose-200/80 text-rose-700 text-xs font-medium flex items-center gap-2"
            >
              <AlertTriangle className="w-4 h-4 text-rose-600 flex-shrink-0" />
              <span>{errorMessage}</span>
            </motion.div>
          )}

          <div className="flex items-center gap-3 pt-2">
            <button
              type="button"
              onClick={onClose}
              className="flex-1 py-3 px-4 rounded-xl border border-slate-300 text-slate-700 font-semibold text-xs sm:text-sm hover:bg-slate-50 transition-colors"
            >
              {t.cancel || tr('إلغاء', activeLang)}
            </button>

            <button
              type="submit"
              disabled={isSubmitting}
              className="flex-1 py-3 px-4 rounded-xl bg-emerald-700 hover:bg-emerald-800 disabled:bg-slate-400 text-white font-bold text-xs sm:text-sm transition-all shadow-md shadow-emerald-800/20 flex items-center justify-center gap-2"
            >
              <Shield className="w-4 h-4" />
              <span>
                {isSubmitting
                  ? tr('جاري التحقق...', activeLang)
                  : tr('دخول إلى لوحة التحكم', activeLang)}
              </span>
            </button>
          </div>
        </form>
      </motion.div>
    </div>
  );
};
