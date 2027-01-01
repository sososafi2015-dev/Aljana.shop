import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowRight,
  Check,
  CheckCircle2,
  Copy,
  CreditCard,
  Loader2,
  Lock,
  Printer,
  ShieldAlert,
  ShieldCheck,
  Wallet,
} from 'lucide-react';
import { useLanguage } from '../context/LanguageContext';
import { PaymentConfirmationPageSettings } from '../types';
import {
  DEFAULT_PAYMENT_CONFIRMATION_PAGE_SETTINGS,
  normalizeConfirmationPageSettings,
  sanitizeConfirmationLogoUrl,
} from '../platformSupportStorage';
import { CompletedPaymentRecord } from '../utils/paymentReturnState';

export interface PaymentConfirmationPageProps {
  mode: 'verified' | 'preview' | 'verifying' | 'unverified';
  config?: Partial<PaymentConfirmationPageSettings>;
  payment?: CompletedPaymentRecord | null;
  extraNote?: string;
  errorMessage?: string;
  fullScreen?: boolean;
  onReturn: () => void;
}

function getRelativeLuminance(hex: string): number {
  const clean = hex.replace('#', '');
  if (clean.length !== 6) return 0.5;
  const r = parseInt(clean.slice(0, 2), 16) / 255;
  const g = parseInt(clean.slice(2, 4), 16) / 255;
  const b = parseInt(clean.slice(4, 6), 16) / 255;
  const toLinear = (c: number) => (c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4));
  return 0.2126 * toLinear(r) + 0.7152 * toLinear(g) + 0.0722 * toLinear(b);
}

function getContrastTextColor(hex: string): string {
  return getRelativeLuminance(hex) > 0.45 ? '#0f172a' : '#ffffff';
}

function hexToRgba(hex: string, alpha: number): string {
  const clean = hex.replace('#', '');
  if (clean.length !== 6) return `rgba(5, 150, 105, ${alpha})`;
  const r = parseInt(clean.slice(0, 2), 16);
  const g = parseInt(clean.slice(2, 4), 16);
  const b = parseInt(clean.slice(4, 6), 16);
  return `rgba(${r}, ${g}, ${b}, ${alpha})`;
}

function getPurposeDisplayLabel(purpose: string | undefined, tr: (text: string) => string): string {
  switch (purpose) {
    case 'activation':
      return tr('تفعيل اشتراك الجمعية');
    case 'renewal':
      return tr('تجديد اشتراك الجمعية');
    case 'ad_campaign':
      return tr('رسوم إطلاق حملة إعلانية');
    case 'setup_service':
      return tr('خدمة إعداد منصة الجمعية');
    case 'platform_support':
    default:
      return tr('مساهمة دعم المنصة');
  }
}

export const PaymentConfirmationPage: React.FC<PaymentConfirmationPageProps> = ({
  mode,
  config: rawConfig,
  payment,
  extraNote,
  errorMessage,
  fullScreen = true,
  onReturn,
}) => {
  const { tr, dir, language } = useLanguage();
  const config = useMemo(
    () => normalizeConfirmationPageSettings({ ...DEFAULT_PAYMENT_CONFIRMATION_PAGE_SETTINGS, ...(rawConfig || {}) }),
    [rawConfig]
  );

  // Defense-in-depth: never render the success screen in verified mode without verifiedByPayPal === true
  const effectiveMode: 'verified' | 'preview' | 'verifying' | 'unverified' =
    mode === 'verified' && (!payment || payment.verifiedByPayPal !== true) ? 'unverified' : mode;

  const [logoLoadFailed, setLogoLoadFailed] = useState(false);
  const [copiedTx, setCopiedTx] = useState(false);
  const [secondsLeft, setSecondsLeft] = useState<number>(config.autoRedirectSeconds || 8);
  const hasAutoReturnedRef = useRef(false);
  const onReturnRef = useRef(onReturn);

  useEffect(() => {
    onReturnRef.current = onReturn;
  }, [onReturn]);

  useEffect(() => {
    setLogoLoadFailed(false);
  }, [config.logoUrl]);

  useEffect(() => {
    if (effectiveMode !== 'verified' || !config.autoRedirectEnabled) return;
    hasAutoReturnedRef.current = false;
    const total = Math.max(3, Math.min(60, config.autoRedirectSeconds || 8));
    setSecondsLeft(total);
    const timer = window.setInterval(() => {
      setSecondsLeft((prev) => {
        if (prev <= 1) {
          window.clearInterval(timer);
          if (!hasAutoReturnedRef.current) {
            hasAutoReturnedRef.current = true;
            onReturnRef.current();
          }
          return 0;
        }
        return prev - 1;
      });
    }, 1000);
    return () => window.clearInterval(timer);
  }, [effectiveMode, config.autoRedirectEnabled, config.autoRedirectSeconds]);

  const safeLogoUrl = useMemo(() => sanitizeConfirmationLogoUrl(config.logoUrl), [config.logoUrl]);
  const primaryContrast = useMemo(() => getContrastTextColor(config.primaryColor), [config.primaryColor]);
  const cardIsDark = useMemo(() => getRelativeLuminance(config.cardColor) < 0.25, [config.cardColor]);

  const themeVars = useMemo(
    () =>
      ({
        '--cp-primary': config.primaryColor,
        '--cp-primary-soft': hexToRgba(config.primaryColor, 0.1),
        '--cp-primary-border': hexToRgba(config.primaryColor, 0.28),
        '--cp-primary-text': primaryContrast,
        '--cp-bg': config.backgroundColor,
        '--cp-card': config.cardColor,
        '--cp-text': config.textColor,
      }) as React.CSSProperties,
    [config, primaryContrast]
  );

  // Sample data for Live Preview only
  const activePayment: CompletedPaymentRecord | null =
    effectiveMode === 'preview'
      ? {
          orderId: '8XK94210SY773201L',
          transactionId: '4UV81092MP459021C',
          purpose: 'platform_support',
          paymentMethod: 'بطاقة بنكية (PayPal)',
          originalAmount: 200,
          grossAmount: 207.2,
          commissionAmount: 7.2,
          currency: 'MAD',
          paidOriginalAmount: 20,
          paidGrossAmount: 20.72,
          paidCurrency: 'USD',
          verifiedByPayPal: true,
          message: config.title,
          returnPath: '/',
          completedAt: Date.now(),
        }
      : payment || null;

  const isCardPayment =
    String(activePayment?.paymentMethod || '').includes('بطاقة') ||
    String(activePayment?.paymentMethod || '').toLowerCase().includes('card');

  const displayCurrency = activePayment?.currency || activePayment?.paidCurrency || 'MAD';
  const origVal = Number(
    activePayment?.originalAmount ?? activePayment?.amount ?? activePayment?.paidOriginalAmount ?? 0
  );
  const feeVal = Number(activePayment?.commissionAmount ?? 0);
  const totalVal = Number(
    activePayment?.grossAmount ?? activePayment?.amount ?? activePayment?.paidGrossAmount ?? origVal
  );
  const showUsdEquiv =
    Boolean(activePayment?.paidCurrency) &&
    activePayment?.paidCurrency !== displayCurrency &&
    Number(activePayment?.paidGrossAmount) > 0;

  const formatAmt = (val: number, curr: string) => {
    const cleanNum = Number.isFinite(val) ? val : 0;
    const formatted = Number.isInteger(cleanNum) ? cleanNum.toString() : cleanNum.toFixed(2);
    const currLabel = curr === 'MAD' ? (language === 'ar' ? 'د.م' : 'MAD') : curr;
    return `${formatted} ${currLabel}`;
  };

  const formattedDate = useMemo(() => {
    const ts = activePayment?.completedAt || Date.now();
    try {
      return new Intl.DateTimeFormat(language === 'ar' ? 'ar-MA' : 'en-GB', {
        dateStyle: 'medium',
        timeStyle: 'short',
      }).format(new Date(ts));
    } catch {
      return new Date(ts).toLocaleString();
    }
  }, [activePayment?.completedAt, language]);

  const txRefToCopy = activePayment?.transactionId || activePayment?.orderId || '';

  const handleCopyTx = async () => {
    if (!txRefToCopy) return;
    try {
      await navigator.clipboard.writeText(txRefToCopy);
      setCopiedTx(true);
      window.setTimeout(() => setCopiedTx(false), 2000);
    } catch {
      // ignore clipboard restrictions
    }
  };

  const handleSafeReturn = () => {
    hasAutoReturnedRef.current = true;
    onReturn();
  };

  const containerShellClass = fullScreen
    ? 'fixed inset-0 z-[100] overflow-y-auto bg-[var(--cp-bg)] text-[var(--cp-text)] flex items-center justify-center p-4 sm:p-6 md:p-10'
    : 'w-full rounded-2xl border border-slate-200 bg-[var(--cp-bg)] text-[var(--cp-text)] p-4 sm:p-6 overflow-hidden';

  if (effectiveMode === 'verifying') {
    return (
      <div style={themeVars} dir={dir} className={containerShellClass}>
        <div
          className="w-full max-w-lg rounded-3xl bg-[var(--cp-card)] shadow-xl border border-slate-200/80 p-8 text-center"
          role="status"
          aria-live="polite"
        >
          <div className="w-16 h-16 mx-auto mb-5 rounded-2xl bg-[var(--cp-primary-soft)] border border-[var(--cp-primary-border)] flex items-center justify-center">
            <Loader2 className="w-8 h-8 text-[var(--cp-primary)] animate-spin" />
          </div>
          <h2 className="text-xl font-black mb-2">{tr('جارٍ التحقق من تأكيد عملية الدفع...')}</h2>
          <p className="text-sm opacity-75 leading-relaxed">
            {tr(
              'يتم الآن التحقق رسمياً من حالة المعاملة عبر خادم المنصة وبوابة PayPal قبل عرض صفحة التأكيد.'
            )}
          </p>
        </div>
      </div>
    );
  }

  if (effectiveMode === 'unverified') {
    return (
      <div style={themeVars} dir={dir} className={containerShellClass}>
        <div className="w-full max-w-xl rounded-3xl bg-white text-slate-900 shadow-2xl border border-amber-200 overflow-hidden">
          <div className="bg-amber-50 border-b border-amber-100 px-6 py-6 flex items-start gap-4">
            <div className="w-12 h-12 rounded-2xl bg-amber-100 border border-amber-200 text-amber-700 flex items-center justify-center shrink-0">
              <ShieldAlert className="w-6 h-6" />
            </div>
            <div className="text-start">
              <h2 className="text-lg sm:text-xl font-black text-slate-900">
                {tr('لم يتم التحقق من وجود عملية دفع مكتملة')}
              </h2>
              <p className="text-xs sm:text-sm text-amber-900/80 font-medium mt-1 leading-relaxed">
                {errorMessage ||
                  tr(
                    'لا يمكن عرض صفحة تأكيد نجاح الدفع إلا بعد إتمام الدفع والتحقق الفعلي من المعاملة لدى خادم المنصة وبوابة PayPal.'
                  )}
              </p>
            </div>
          </div>
          <div className="p-6 sm:p-7 space-y-5 text-start">
            <div className="rounded-2xl bg-slate-50 border border-slate-200 p-4 text-xs sm:text-sm text-slate-600 leading-relaxed flex items-start gap-3">
              <Lock className="w-4 h-4 text-slate-500 shrink-0 mt-0.5" />
              <span>
                {tr(
                  'حمايةً للمعاملات المالية، لا يُعتمد مجرد فتح الرابط كدليل على الدفع. إذا كنت قد أتممت الدفع للتو ولم يكتمل التوجيه، يمكنك العودة إلى المنصة والتحقق من حالة طلبك.'
                )}
              </span>
            </div>
            <button
              type="button"
              onClick={handleSafeReturn}
              className="w-full flex items-center justify-center gap-2 py-3.5 px-5 rounded-xl bg-slate-900 hover:bg-slate-800 text-white font-black text-sm shadow-sm transition-colors cursor-pointer"
            >
              <ArrowRight className="w-4 h-4" />
              <span>{tr('العودة إلى المنصة')}</span>
            </button>
          </div>
        </div>
      </div>
    );
  }

  const cardSurfaceBorder = cardIsDark ? 'border-white/15' : 'border-slate-200/80';
  const subtleBoxBg = cardIsDark ? 'bg-white/5 border-white/10' : 'bg-slate-50/90 border-slate-200/80';
  const dividerClass = cardIsDark ? 'border-white/10' : 'border-slate-200/80';
  const mutedTextClass = cardIsDark ? 'text-slate-300' : 'text-slate-600';

  return (
    <div style={themeVars} dir={dir} className={containerShellClass}>
      <div className="w-full max-w-2xl mx-auto">
        <div
          className={`rounded-3xl bg-[var(--cp-card)] text-[var(--cp-text)] shadow-2xl border ${cardSurfaceBorder} overflow-hidden transition-colors`}
          role="status"
          aria-live="polite"
        >
          {/* Top Accent Bar */}
          <div className="h-2 w-full bg-[var(--cp-primary)]" />

          {/* Header Section: Logo + Verification Emblem + Title */}
          <div className={`px-6 sm:px-9 pt-7 pb-6 border-b ${dividerClass}`}>
            <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4 mb-5">
              {safeLogoUrl && !logoLoadFailed ? (
                <div className="flex items-center gap-3">
                  <img
                    src={safeLogoUrl}
                    alt={tr('شعار المنصة')}
                    referrerPolicy="no-referrer"
                    onError={() => setLogoLoadFailed(true)}
                    className="h-11 max-w-[180px] object-contain rounded-lg"
                  />
                </div>
              ) : (
                <div className="flex items-center gap-2.5">
                  <div className="w-10 h-10 rounded-xl bg-[var(--cp-primary)] text-[var(--cp-primary-text)] flex items-center justify-center shadow-sm">
                    <ShieldCheck className="w-5 h-5" />
                  </div>
                  <div className="text-start">
                    <div className="text-sm font-black tracking-tight">SYOMAX</div>
                    <div className={`text-[11px] font-semibold ${mutedTextClass}`}>
                      {tr('بوابة الدفع الموثقة')}
                    </div>
                  </div>
                </div>
              )}

              <div className="inline-flex items-center gap-2 text-xs font-bold px-3 py-1.5 rounded-lg bg-[var(--cp-primary-soft)] border border-[var(--cp-primary-border)] text-[var(--cp-primary)] self-start sm:self-auto">
                <CheckCircle2 className="w-4 h-4 shrink-0" />
                <span>
                  {effectiveMode === 'preview'
                    ? tr('معاينة صفحة تأكيد الدفع')
                    : tr('عملية دفع مؤكدة وموثقة')}
                </span>
              </div>
            </div>

            <div className="flex items-start gap-4 text-start">
              <div className="w-12 h-12 sm:w-14 sm:h-14 rounded-2xl bg-[var(--cp-primary)] text-[var(--cp-primary-text)] flex items-center justify-center shrink-0 shadow-md">
                <CheckCircle2 className="w-7 h-7 sm:w-8 sm:h-8" />
              </div>
              <div className="flex-1 min-w-0">
                <h1 className="text-xl sm:text-2xl font-black leading-snug tracking-tight">
                  {config.title}
                </h1>
                {config.subtitle && (
                  <p className={`text-xs sm:text-sm font-medium mt-1.5 leading-relaxed ${mutedTextClass}`}>
                    {config.subtitle}
                  </p>
                )}
              </div>
            </div>
          </div>

          {/* Body Content */}
          <div className="p-6 sm:p-9 space-y-6 text-start">
            {/* Customer Thank-You Message */}
            <div className="rounded-2xl p-4 sm:p-5 bg-[var(--cp-primary-soft)] border border-[var(--cp-primary-border)]">
              <p className="text-sm sm:text-[15px] font-semibold leading-relaxed whitespace-pre-line">
                {config.thankYouMessage}
              </p>
            </div>

            {/* Transaction Details Card */}
            {(config.showAmount || config.showPaymentMethod || config.showTransactionId) && (
              <div className={`rounded-2xl border p-4 sm:p-5 space-y-4 ${subtleBoxBg}`}>
                <div className={`flex flex-wrap items-center justify-between gap-2 pb-3 border-b ${dividerClass}`}>
                  <div className="flex items-center gap-2">
                    <ShieldCheck className="w-4 h-4 text-[var(--cp-primary)] shrink-0" />
                    <h2 className="text-sm font-black">{config.detailsHeading}</h2>
                  </div>
                  <span className={`text-[11px] font-semibold ${mutedTextClass}`}>
                    {getPurposeDisplayLabel(activePayment?.purpose, tr)} · {formattedDate}
                  </span>
                </div>

                {/* Amount Section */}
                {config.showAmount && activePayment && (
                  <div className={`space-y-2 pb-3 border-b ${dividerClass}`}>
                    {feeVal > 0 && origVal > 0 && (
                      <>
                        <div className="flex items-center justify-between text-xs sm:text-sm">
                          <span className={mutedTextClass}>{tr('المبلغ الأصلي')}</span>
                          <span className="font-bold tabular-nums">
                            {formatAmt(origVal, displayCurrency)}
                          </span>
                        </div>
                        <div className="flex items-center justify-between text-xs sm:text-sm">
                          <span className={mutedTextClass}>{tr('عمولة الخدمة')}</span>
                          <span className="font-bold tabular-nums">
                            {formatAmt(feeVal, displayCurrency)}
                          </span>
                        </div>
                      </>
                    )}
                    <div className="flex items-center justify-between pt-1">
                      <span className="text-sm font-black">{tr('المبلغ الإجمالي المدفوع')}</span>
                      <div className="text-end">
                        <div className="text-lg sm:text-xl font-black text-[var(--cp-primary)] tabular-nums">
                          {formatAmt(totalVal, displayCurrency)}
                        </div>
                        {showUsdEquiv && (
                          <div className={`text-[11px] font-semibold tabular-nums ${mutedTextClass}`}>
                            {tr('المعادل المعتمد بالبوابة:')} {formatAmt(Number(activePayment.paidGrossAmount), activePayment.paidCurrency || 'USD')}
                          </div>
                        )}
                      </div>
                    </div>
                  </div>
                )}

                {/* Payment Method & Transaction ID Grid */}
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
                  {config.showPaymentMethod && (
                    <div className={`rounded-xl border p-3 ${cardIsDark ? 'bg-black/20 border-white/10' : 'bg-white border-slate-200/80'}`}>
                      <div className={`text-[11px] font-semibold mb-1 ${mutedTextClass}`}>
                        {tr('طريقة الدفع')}
                      </div>
                      <div className="flex items-center gap-2 text-xs sm:text-sm font-black">
                        {isCardPayment ? (
                          <CreditCard className="w-4 h-4 text-[var(--cp-primary)] shrink-0" />
                        ) : (
                          <Wallet className="w-4 h-4 text-[var(--cp-primary)] shrink-0" />
                        )}
                        <span className="truncate">
                          {isCardPayment
                            ? tr('بطاقة بنكية (Visa / Mastercard)')
                            : activePayment?.paymentMethod || 'PayPal'}
                        </span>
                      </div>
                    </div>
                  )}

                  {config.showTransactionId && txRefToCopy && (
                    <div className={`rounded-xl border p-3 ${cardIsDark ? 'bg-black/20 border-white/10' : 'bg-white border-slate-200/80'}`}>
                      <div className={`text-[11px] font-semibold mb-1 ${mutedTextClass}`}>
                        {tr('رقم المعاملة')}
                      </div>
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-mono text-xs font-bold tabular-nums truncate" dir="ltr">
                          {txRefToCopy}
                        </span>
                        <button
                          type="button"
                          onClick={handleCopyTx}
                          className={`inline-flex items-center gap-1 px-2 py-1 rounded-md text-[11px] font-bold transition-colors shrink-0 cursor-pointer ${
                            copiedTx
                              ? 'bg-emerald-100 text-emerald-800'
                              : cardIsDark
                              ? 'bg-white/10 hover:bg-white/20 text-white'
                              : 'bg-slate-100 hover:bg-slate-200 text-slate-700'
                          }`}
                          title={tr('نسخ رقم المعاملة')}
                        >
                          {copiedTx ? <Check className="w-3 h-3" /> : <Copy className="w-3 h-3" />}
                          <span>{copiedTx ? tr('تم') : tr('نسخ')}</span>
                        </button>
                      </div>
                    </div>
                  )}
                </div>

                {activePayment?.orderId && activePayment?.transactionId && activePayment.orderId !== activePayment.transactionId && config.showTransactionId && (
                  <div className={`flex items-center justify-between text-[11px] pt-1 ${mutedTextClass}`}>
                    <span>{tr('مرجع الطلب بالبوابة:')}</span>
                    <span className="font-mono font-semibold tabular-nums" dir="ltr">
                      {activePayment.orderId}
                    </span>
                  </div>
                )}
              </div>
            )}

            {extraNote && (
              <div className={`rounded-xl border px-4 py-3 text-xs font-semibold ${subtleBoxBg}`}>
                {extraNote}
              </div>
            )}

            {/* Optional Auto Redirect Countdown Bar (Verified Mode Only) */}
            {effectiveMode === 'verified' && config.autoRedirectEnabled && (
              <div className={`rounded-xl border px-4 py-3 space-y-2 ${subtleBoxBg}`}>
                <div className="flex items-center justify-between text-xs font-bold">
                  <span>{tr('إعادة توجيه تلقائية آمنة إلى صفحتك السابقة')}</span>
                  <span className="tabular-nums text-[var(--cp-primary)]">
                    {secondsLeft} {tr('ثانية')}
                  </span>
                </div>
                <div className="h-1.5 w-full rounded-full bg-slate-200/70 overflow-hidden">
                  <div
                    className="h-full bg-[var(--cp-primary)] transition-all duration-700"
                    style={{
                      width: `${Math.min(
                        100,
                        Math.max(
                          8,
                          Math.round(
                            (((config.autoRedirectSeconds || 8) - secondsLeft) /
                              Math.max(1, config.autoRedirectSeconds || 8)) *
                              100
                          )
                        )
                      )}%`,
                    }}
                  />
                </div>
              </div>
            )}

            {/* Footer Security Note */}
            {config.footerNote && (
              <div className={`flex items-center gap-2 text-xs font-medium ${mutedTextClass}`}>
                <Lock className="w-3.5 h-3.5 shrink-0 opacity-75" />
                <span>{config.footerNote}</span>
              </div>
            )}

            {/* Actions */}
            <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-3 pt-1 print:hidden">
              <button
                type="button"
                onClick={handleSafeReturn}
                className="flex-1 flex items-center justify-center gap-2 py-3.5 px-6 rounded-xl bg-[var(--cp-primary)] text-[var(--cp-primary-text)] font-black text-sm shadow-md hover:opacity-95 transition-opacity cursor-pointer"
              >
                <ArrowRight className="w-4 h-4" />
                <span>{config.returnButtonText}</span>
              </button>

              {effectiveMode === 'verified' && (
                <button
                  type="button"
                  onClick={() => window.print()}
                  className={`flex items-center justify-center gap-2 py-3.5 px-5 rounded-xl border font-bold text-xs sm:text-sm transition-colors cursor-pointer ${
                    cardIsDark
                      ? 'border-white/20 hover:bg-white/10 text-white'
                      : 'border-slate-300 hover:bg-slate-100 text-slate-700'
                  }`}
                >
                  <Printer className="w-4 h-4" />
                  <span>{tr('طباعة الإيصال')}</span>
                </button>
              )}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};
