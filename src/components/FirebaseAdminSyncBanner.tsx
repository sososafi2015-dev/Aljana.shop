import React, { useEffect, useState } from 'react';
import { onAuthStateChanged } from 'firebase/auth';
import { ShieldCheck, AlertTriangle, LogIn, Mail, Lock, Loader2, ChevronDown, ChevronUp } from 'lucide-react';
import { auth, BOOTSTRAP_ADMIN_EMAIL } from '../firebase';
import { useLanguage } from '../context/LanguageContext';
import {
  FirebaseAdminCheckResult,
  signInFirebaseAdminWithEmail,
  signInFirebaseAdminWithGoogle,
  verifyFirebaseAdminSession,
} from '../utils/paymentFirestoreSync';

interface FirebaseAdminSyncBannerProps {
  onAuthenticated?: () => void;
  highlightPrompt?: boolean;
  className?: string;
}

export const FirebaseAdminSyncBanner: React.FC<FirebaseAdminSyncBannerProps> = ({
  onAuthenticated,
  highlightPrompt = false,
  className = '',
}) => {
  const { dir } = useLanguage();
  const [status, setStatus] = useState<FirebaseAdminCheckResult>({
    authorized: false,
    user: auth.currentUser,
  });
  const [isChecking, setIsChecking] = useState(true);
  const [isGoogleLoading, setIsGoogleLoading] = useState(false);
  const [showEmailForm, setShowEmailForm] = useState(false);
  const [email, setEmail] = useState(BOOTSTRAP_ADMIN_EMAIL);
  const [password, setPassword] = useState('');
  const [isEmailLoading, setIsEmailLoading] = useState(false);
  const [authError, setAuthError] = useState<string | null>(null);

  const checkSession = async () => {
    setIsChecking(true);
    try {
      const res = await verifyFirebaseAdminSession();
      setStatus(res);
    } finally {
      setIsChecking(false);
    }
  };

  useEffect(() => {
    checkSession();
    const unsub = onAuthStateChanged(auth, () => {
      checkSession();
    });
    return () => unsub();
  }, []);

  useEffect(() => {
    if (highlightPrompt && !status.authorized) {
      setShowEmailForm(true);
    }
  }, [highlightPrompt, status.authorized]);

  const handleGoogleSignIn = async () => {
    setAuthError(null);
    setIsGoogleLoading(true);
    try {
      const res = await signInFirebaseAdminWithGoogle();
      setStatus(res);
      if (res.authorized) {
        onAuthenticated?.();
      } else {
        setAuthError(res.message || 'هذا الحساب غير مخول بصلاحية المسؤول العام.');
      }
    } catch (err: any) {
      const msg = err?.code === 'auth/popup-closed-by-user'
        ? 'تم إغلاق نافذة تسجيل الدخول قبل إتمام التوثيق.'
        : err?.message || 'تعذر تسجيل الدخول عبر Google.';
      setAuthError(msg);
    } finally {
      setIsGoogleLoading(false);
    }
  };

  const handleEmailSignIn = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!email.trim() || !password) {
      setAuthError('يرجى إدخال البريد الإلكتروني وكلمة المرور.');
      return;
    }
    setAuthError(null);
    setIsEmailLoading(true);
    try {
      const res = await signInFirebaseAdminWithEmail(email, password);
      setStatus(res);
      if (res.authorized) {
        setPassword('');
        setShowEmailForm(false);
        onAuthenticated?.();
      } else {
        setAuthError(res.message || 'هذا الحساب غير مخول بصلاحية المسؤول العام.');
      }
    } catch (err: any) {
      const code = err?.code || '';
      if (code === 'auth/invalid-credential' || code === 'auth/wrong-password' || code === 'auth/user-not-found') {
        setAuthError('بيانات الدخول غير صحيحة في Firebase Auth.');
      } else {
        setAuthError(err?.message || 'تعذر تسجيل الدخول بالبريد وكلمة المرور.');
      }
    } finally {
      setIsEmailLoading(false);
    }
  };

  if (isChecking) {
    return null;
  }

  if (status.authorized && status.user) {
    return (
      <div
        className={`flex flex-wrap items-center justify-between gap-2 px-4 py-2.5 rounded-xl bg-emerald-50 border border-emerald-200 text-emerald-900 text-xs ${className}`}
        dir={dir}
      >
        <div className="flex items-center gap-2 font-bold">
          <ShieldCheck className="w-4 h-4 text-emerald-600 shrink-0" />
          <span>حساب المسؤول العام موثق ومتصل بـ Firebase Firestore</span>
        </div>
        <span className="font-mono text-[11px] text-emerald-800 bg-white/80 px-2.5 py-0.5 rounded-lg border border-emerald-200" dir="ltr">
          {status.user.email}
        </span>
      </div>
    );
  }

  return (
    <div
      className={`p-4 rounded-2xl border transition-all text-xs space-y-3 ${
        highlightPrompt
          ? 'bg-amber-50 border-amber-400 ring-2 ring-amber-300/60 shadow-sm'
          : 'bg-amber-50/90 border-amber-200'
      }`}
      dir={dir}
    >
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div className="flex items-start gap-2.5">
          <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0 mt-0.5" />
          <div className="space-y-0.5">
            <p className="font-bold text-amber-950">
              يلزم توثيق جلسة Firebase للمسؤول العام لحفظ التعديلات في قاعدة البيانات السحابية
            </p>
            <p className="text-amber-800/90 leading-relaxed">
              {status.message ||
                `يرجى تسجيل الدخول بحساب المسؤول العام (${BOOTSTRAP_ADMIN_EMAIL}) ليتم تأكيد حفظ معلومات الحساب البنكي وCash Plus في Firebase Firestore.`}
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={handleGoogleSignIn}
            disabled={isGoogleLoading}
            className="px-3.5 py-2 rounded-xl bg-slate-900 hover:bg-slate-800 text-white font-bold text-xs flex items-center gap-1.5 shadow-xs transition-colors cursor-pointer disabled:opacity-60"
          >
            {isGoogleLoading ? (
              <Loader2 className="w-3.5 h-3.5 animate-spin" />
            ) : (
              <LogIn className="w-3.5 h-3.5 text-emerald-400" />
            )}
            <span>ربط وتوثيق حساب Google للمسؤول العام</span>
          </button>

          <button
            type="button"
            onClick={() => setShowEmailForm((prev) => !prev)}
            className="px-3 py-2 rounded-xl bg-white hover:bg-amber-100/70 text-amber-950 border border-amber-300 font-bold text-xs flex items-center gap-1 cursor-pointer"
          >
            <Mail className="w-3.5 h-3.5 text-amber-700" />
            <span>البريد وكلمة المرور</span>
            {showEmailForm ? <ChevronUp className="w-3.5 h-3.5" /> : <ChevronDown className="w-3.5 h-3.5" />}
          </button>
        </div>
      </div>

      {authError && (
        <div className="p-2.5 rounded-xl bg-rose-50 border border-rose-200 text-rose-800 font-semibold">
          {authError}
        </div>
      )}

      {showEmailForm && (
        <form
          onSubmit={handleEmailSignIn}
          className="grid grid-cols-1 sm:grid-cols-3 gap-2.5 pt-2 border-t border-amber-200/80"
        >
          <div className="relative">
            <Mail className="w-3.5 h-3.5 text-slate-400 absolute right-3 top-3" />
            <input
              type="email"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="البريد الإلكتروني للمسؤول"
              dir="ltr"
              className="w-full pr-8 pl-3 py-2 rounded-xl border border-amber-300 bg-white text-slate-900 font-mono text-xs focus:ring-2 focus:ring-amber-500"
            />
          </div>
          <div className="relative">
            <Lock className="w-3.5 h-3.5 text-slate-400 absolute right-3 top-3" />
            <input
              type="password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder="كلمة مرور Firebase"
              dir="ltr"
              className="w-full pr-8 pl-3 py-2 rounded-xl border border-amber-300 bg-white text-slate-900 text-xs focus:ring-2 focus:ring-amber-500"
            />
          </div>
          <button
            type="submit"
            disabled={isEmailLoading}
            className="px-4 py-2 rounded-xl bg-amber-600 hover:bg-amber-700 text-white font-bold text-xs flex items-center justify-center gap-1.5 cursor-pointer disabled:opacity-60"
          >
            {isEmailLoading ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <ShieldCheck className="w-3.5 h-3.5" />}
            <span>توثيق الدخول الآن</span>
          </button>
        </form>
      )}
    </div>
  );
};
