import React, { useEffect, useRef, useState } from 'react';
import {
  CheckCircle2,
  ShieldCheck,
  ArrowLeft,
  CreditCard,
  Wallet,
  Lock,
  Loader2,
} from 'lucide-react';
import { useLanguage } from '../context/LanguageContext';

export interface PaymentVerifiedConfirmationBannerProps {
  title?: string;
  message?: string;
  paymentMethodLabel?: string;
  paymentMethodType?: 'card' | 'paypal' | string;
  originalAmount?: number | string;
  amount?: number | string;
  currency?: string;
  commissionRate?: number;
  commissionAmount?: number;
  netAmount?: number;
  paidOriginalAmount?: number;
  paidGrossAmount?: number;
  paidCommissionAmount?: number;
  paidNetAmount?: number;
  paidCurrency?: string;
  transactionId?: string;
  orderId?: string;
  purposeLabel?: string;
  redirectLabel?: string;
  countdownSeconds?: number;
  autoRedirect?: boolean;
  fullScreenOverlay?: boolean;
  extraNote?: string;
  onCompleteRedirect: () => void;
  children?: React.ReactNode;
}

export const PaymentVerifiedConfirmationBanner: React.FC<
  PaymentVerifiedConfirmationBannerProps
> = ({
  title,
  message,
  paymentMethodLabel,
  paymentMethodType,
  originalAmount,
  amount,
  currency,
  commissionRate,
  commissionAmount,
  netAmount,
  paidOriginalAmount,
  paidGrossAmount,
  paidCommissionAmount,
  paidNetAmount,
  paidCurrency,
  transactionId,
  orderId,
  purposeLabel,
  redirectLabel,
  countdownSeconds = 3,
  autoRedirect = true,
  fullScreenOverlay = false,
  extraNote,
  onCompleteRedirect,
  children,
}) => {
  const { tr, dir } = useLanguage();
  const [secondsLeft, setSecondsLeft] = useState<number>(Math.max(1, countdownSeconds));
  const [redirectTriggered, setRedirectTriggered] = useState(false);
  const hasRedirectedRef = useRef(false);
  const onRedirectRef = useRef(onCompleteRedirect);

  useEffect(() => {
    onRedirectRef.current = onCompleteRedirect;
  }, [onCompleteRedirect]);

  const triggerSafeRedirect = () => {
    if (hasRedirectedRef.current) return;
    hasRedirectedRef.current = true;
    setRedirectTriggered(true);
    onRedirectRef.current();
  };

  useEffect(() => {
    if (!autoRedirect) return;
    setSecondsLeft(Math.max(1, countdownSeconds));
    const interval = window.setInterval(() => {
      setSecondsLeft((prev) => {
        if (prev <= 1) {
          window.clearInterval(interval);
          triggerSafeRedirect();
          return 0;
        }
        return prev - 1;
      });
    }, 1000);
    return () => window.clearInterval(interval);
  }, [autoRedirect, countdownSeconds]);

  const totalSeconds = Math.max(1, countdownSeconds);
  const progressPct = Math.min(
    100,
    Math.max(8, Math.round(((totalSeconds - secondsLeft) / totalSeconds) * 100))
  );

  const isCard =
    paymentMethodType === 'card' ||
    paymentMethodType === 'credit_card' ||
    String(paymentMethodLabel || '').includes('بطاقة');

  const resolvedTitle =
    title || tr('تمت عملية الدفع بنجاح وتم التحقق من الدفع وتأكيده');
  const resolvedMessage =
    message ||
    tr(
      'تم التحقق الرسمي من الدفع عبر الخادم وبوابة الدفع وتوثيق المعاملة بأمان دون إمكانية تكرارها.'
    );

  const cardContent = (
    <div
      dir={dir}
      className="bg-white rounded-3xl border-2 border-emerald-200 shadow-2xl overflow-hidden text-start"
      role="status"
      aria-live="polite"
    >
      {/* Top verified header */}
      <div className="bg-gradient-to-l from-emerald-600 via-emerald-700 to-teal-700 px-6 py-5 text-white">
        <div className="flex items-start gap-4">
          <div className="w-12 h-12 rounded-2xl bg-white/15 border border-white/25 flex items-center justify-center shrink-0 shadow-sm">
            <CheckCircle2 className="w-7 h-7 text-white" />
          </div>
          <div className="flex-1 min-w-0">
            <div className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-white/20 text-[11px] font-black mb-1.5">
              <ShieldCheck className="w-3.5 h-3.5 text-emerald-100" />
              <span>{tr('تحقق دفع مؤكد وموثّق من الخادم')}</span>
            </div>
            <h3 className="text-lg sm:text-xl font-black leading-snug text-white">
              {resolvedTitle}
            </h3>
          </div>
        </div>
      </div>

      {/* Body */}
      <div className="p-5 sm:p-6 space-y-4">
        <p className="text-xs sm:text-sm text-slate-600 leading-relaxed font-semibold">
          {resolvedMessage}
        </p>

        {/* Transaction summary box */}
        <div className="bg-emerald-50/70 border border-emerald-200 rounded-2xl p-4 space-y-2.5 text-xs">
          {purposeLabel && (
            <div className="flex items-center justify-between gap-2">
              <span className="text-slate-500 font-bold">{tr('نوع العملية:')}</span>
              <span className="font-black text-slate-800">{tr(purposeLabel)}</span>
            </div>
          )}

          {typeof commissionRate === 'number' &&
          commissionRate > 0 &&
          typeof commissionAmount === 'number' ? (
            <>
              <div className="flex items-center justify-between gap-2">
                <span className="text-slate-600 font-bold">{tr('المبلغ الأصلي:')}</span>
                <span className="font-black text-slate-900" dir="ltr">
                  {Number(
                    originalAmount ??
                      netAmount ??
                      Math.max(0, Number(amount || 0) - commissionAmount)
                  ).toFixed(2)}{' '}
                  {currency || 'MAD'}
                </span>
              </div>
              <div className="flex items-center justify-between gap-2">
                <span className="text-amber-800 font-bold">
                  {tr('عمولة الخدمة:')}
                </span>
                <span className="font-black text-amber-700" dir="ltr">
                  + {commissionAmount.toFixed(2)} {currency || 'MAD'}
                </span>
              </div>
              <div className="flex items-center justify-between gap-2 pt-1 border-t border-emerald-200/70">
                <span className="text-emerald-900 font-black">
                  {tr('المبلغ الإجمالي النهائي المدفوع:')}
                </span>
                <span className="font-black text-emerald-800 text-sm" dir="ltr">
                  {Number(
                    amount ??
                      Number(originalAmount ?? netAmount ?? 0) + commissionAmount
                  ).toFixed(2)}{' '}
                  {currency || 'MAD'}
                </span>
              </div>
              {paidCurrency &&
                paidCurrency !== (currency || 'MAD') &&
                typeof paidGrossAmount === 'number' && (
                  <div className="flex items-center justify-between gap-2 text-[11px] text-slate-500 font-bold">
                    <span>{tr('المعادل عبر البوابة')}:</span>
                    <span dir="ltr">
                      {Number(
                        paidOriginalAmount ??
                          paidNetAmount ??
                          Math.max(0, paidGrossAmount - (paidCommissionAmount || 0))
                      ).toFixed(2)}{' '}
                      {paidCurrency} + {(paidCommissionAmount || 0).toFixed(2)} ={' '}
                      {paidGrossAmount.toFixed(2)} {paidCurrency}
                    </span>
                  </div>
                )}
            </>
          ) : (
            amount !== undefined &&
            amount !== null &&
            Number(amount) > 0 && (
              <div className="flex items-center justify-between gap-2">
                <span className="text-slate-500 font-bold">{tr('المبلغ الإجمالي المؤكد:')}</span>
                <span className="font-black text-emerald-700 text-sm" dir="ltr">
                  {amount} {currency || 'MAD'}
                </span>
              </div>
            )
          )}

          <div className="flex items-center justify-between gap-2">
            <span className="text-slate-500 font-bold">{tr('وسيلة الدفع:')}</span>
            <span className="inline-flex items-center gap-1.5 font-black text-slate-800">
              {isCard ? (
                <CreditCard className="w-3.5 h-3.5 text-blue-600" />
              ) : (
                <Wallet className="w-3.5 h-3.5 text-[#003087]" />
              )}
              <span>
                {paymentMethodLabel ||
                  (isCard ? tr('البطاقة البنكية (مؤكدة)') : 'PayPal')}
              </span>
            </span>
          </div>

          <div className="flex items-center justify-between gap-2">
            <span className="text-slate-500 font-bold">{tr('حالة التحقق:')}</span>
            <span className="inline-flex items-center gap-1 font-black text-emerald-700">
              <Lock className="w-3.5 h-3.5" />
              <span>{tr('مدفوعة ومؤكدة (مقفل ضد التكرار)')}</span>
            </span>
          </div>

          {(transactionId || orderId) && (
            <div className="flex items-center justify-between gap-2 pt-1.5 border-t border-emerald-200/70">
              <span className="text-slate-500 font-bold">{tr('رقم المرجع الموثّق:')}</span>
              <span
                className="font-mono font-black text-slate-800 bg-white px-2.5 py-1 rounded-lg border border-emerald-200 text-[11px]"
                dir="ltr"
              >
                {transactionId || orderId}
              </span>
            </div>
          )}
        </div>

        {extraNote && (
          <div className="bg-blue-50/80 border border-blue-200 rounded-xl px-3.5 py-2.5 text-xs font-bold text-blue-900">
            {extraNote}
          </div>
        )}

        {children}

        {/* Auto-redirect countdown progress + instant return CTA */}
        <div className="bg-slate-50 border border-slate-200 rounded-2xl p-3.5 space-y-2.5">
          <div className="flex items-center justify-between gap-2 text-xs">
            <div className="flex items-center gap-2 font-bold text-slate-700">
              <Loader2 className="w-4 h-4 text-emerald-600 animate-spin shrink-0" />
              <span>
                {redirectTriggered
                  ? tr('جارٍ العودة الآن إلى صفحتك السابقة مع حفظ بياناتك...')
                  : autoRedirect
                  ? `${tr('سيتم إعادة توجيهك تلقائياً إلى نفس صفحتك السابقة خلال')} ${secondsLeft} ${tr(
                      secondsLeft === 1 ? 'ثانية' : 'ثوانٍ'
                    )} ${tr('مع الحفاظ على جميع بياناتك...')}`
                  : tr('تم تأكيد الدفع بنجاح ويمكنك العودة الآن إلى صفحتك السابقة.')}
              </span>
            </div>
          </div>

          {autoRedirect && (
            <div className="w-full h-1.5 bg-slate-200 rounded-full overflow-hidden">
              <div
                className="h-full bg-gradient-to-l from-emerald-500 to-teal-600 transition-all duration-700 ease-out"
                style={{ width: `${progressPct}%` }}
              />
            </div>
          )}

          <button
            type="button"
            onClick={triggerSafeRedirect}
            disabled={redirectTriggered}
            className="w-full py-3 px-4 rounded-xl bg-emerald-600 hover:bg-emerald-700 disabled:opacity-75 text-white font-black text-sm shadow-lg shadow-emerald-600/20 flex items-center justify-center gap-2 transition cursor-pointer"
          >
            <ArrowLeft className="w-4 h-4" />
            <span>{redirectLabel || tr('العودة الآن إلى الصفحة السابقة')}</span>
          </button>
        </div>
      </div>
    </div>
  );

  if (!fullScreenOverlay) {
    return cardContent;
  }

  return (
    <div className="fixed inset-0 z-[120] bg-slate-900/75 backdrop-blur-sm flex items-center justify-center p-4 overflow-y-auto">
      <div className="w-full max-w-lg my-auto">{cardContent}</div>
    </div>
  );
};
