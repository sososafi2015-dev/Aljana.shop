import React, { useState, useMemo, useEffect } from 'react';
import {
  RefreshCw,
  Calendar,
  CreditCard,
  CheckCircle2,
  AlertTriangle,
  Clock,
  ShieldCheck,
  FileText,
  Eye,
  ExternalLink,
  ChevronLeft,
  X,
  Printer,
  HelpCircle,
  Building2,
  Sparkles,
  ArrowUpRight,
  Receipt,
  Download,
  Check
} from 'lucide-react';
import { AssociationTenant, TenantPaymentRecord, Language, PlatformPaymentSettings } from '../types';
import {
  getTenantSubscriptionDetails,
  getPlatformPaymentSettings,
  syncPlatformPaymentSettingsFromBackend,
  cancelTenantPayment,
  getActivationFeeForCountry,
} from '../paymentStorage';
import { PaymentMethodModal } from './PaymentMethodModal';
import { useLanguage } from '../context/LanguageContext';
import { tr } from '../i18n/tr';
import { formatLocalizedDate, getLocalizedAssociationName } from '../utils/languageEngine';
import { loadModalOpenFlag, saveModalOpenFlag } from '../utils/receiptDraftStorage';

interface SubscriptionRenewalSectionProps {
  tenant: AssociationTenant;
  lang?: Language;
  onRefresh?: () => void;
  addToast?: (type: 'success' | 'error' | 'info', message: string) => void;
}

export const SubscriptionRenewalSection: React.FC<SubscriptionRenewalSectionProps> = ({
  tenant,
  lang: propLang,
  onRefresh,
  addToast,
}) => {
  const { lang: ctxLang } = useLanguage();
  const lang = propLang || ctxLang;
  const isRtl = lang === 'ar';
  const assocName = getLocalizedAssociationName(tenant, lang) || tenant.name;
  const renewalModalFlagKey = `syomax_renewal_payment_modal_open_${tenant.id}`;
  const [isRenewalModalOpen, setIsRenewalModalOpen] = useState(() =>
    loadModalOpenFlag(renewalModalFlagKey)
  );

  useEffect(() => {
    saveModalOpenFlag(renewalModalFlagKey, isRenewalModalOpen);
  }, [renewalModalFlagKey, isRenewalModalOpen]);
  const [selectedProofUrl, setSelectedProofUrl] = useState<string | null>(null);
  const [viewReceiptPayment, setViewReceiptPayment] = useState<TenantPaymentRecord | null>(null);
  const [isCancelling, setIsCancelling] = useState(false);
  const [localVersion, setLocalVersion] = useState(0);
  const [settings, setSettings] = useState<PlatformPaymentSettings>(() => getPlatformPaymentSettings());

  useEffect(() => {
    syncPlatformPaymentSettingsFromBackend().then((s) => {
      if (s) setSettings(s);
    }).catch(() => {});
    const handler = (e: any) => {
      setSettings(e?.detail || getPlatformPaymentSettings());
    };
    window.addEventListener('platform-payment-settings-updated', handler);
    return () => window.removeEventListener('platform-payment-settings-updated', handler);
  }, []);

  // Compute detailed subscription info
  const subInfo = useMemo(() => {
    return getTenantSubscriptionDetails(tenant);
  }, [tenant, localVersion]);

  const feeInfo = getActivationFeeForCountry(tenant.country, settings);

  // Helper date formatter
  const formatDateLong = (isoString?: string) => {
    if (!isoString) return '—';
    const d = new Date(isoString);
    if (isNaN(d.getTime())) return '—';
    return formatLocalizedDate(d, lang, {
      year: 'numeric',
      month: 'long',
      day: 'numeric',
    });
  };

  const formatShortDate = (isoString?: string) => {
    if (!isoString) return '—';
    const d = new Date(isoString);
    if (isNaN(d.getTime())) return '—';
    return formatLocalizedDate(d, lang, {
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    });
  };

  const handleCancelPending = (paymentId: string) => {
    if (!window.confirm(tr('هل أنت متأكد من رغبتك في إلغاء طلب الدفع المعلق؟', lang))) {
      return;
    }
    setIsCancelling(true);
    const res = cancelTenantPayment(paymentId);
    setIsCancelling(false);
    if (res.success) {
      if (addToast) addToast('info', tr('تم إلغاء طلب الدفع بنجاح.', lang));
      setLocalVersion((v) => v + 1);
      if (onRefresh) onRefresh();
    } else {
      if (addToast) addToast('error', res.error ? tr(res.error, lang) : tr('تعذر إلغاء الطلب.', lang));
    }
  };

  const getMethodLabel = (method: string) => {
    switch (method) {
      case 'bank_transfer':
        return tr('تحويل بنكي — التجاري وفا بنك (RIB)', lang);
      case 'bank_transfer_cih':
        return tr('تحويل بنكي — سياش بنك (CIH Bank)', lang);
      case 'cash_plus':
        return tr('كاش بليس (Cash Plus)', lang);
      case 'credit_card':
        return tr('بطاقة بنكية (CMI / Visa / MasterCard)', lang);
      case 'paypal':
        return tr('بايبال (PayPal)', lang);
      default:
        return method || tr('تحويل مباشر', lang);
    }
  };

  return (
    <div className="space-y-8 animate-fade-in text-slate-800" dir={isRtl ? 'rtl' : 'ltr'} id="subscription-renewal-container">
      {/* Top Hero Banner */}
      <div className="bg-gradient-to-l from-slate-900 via-indigo-950 to-slate-900 rounded-3xl p-6 md:p-8 text-white shadow-xl relative overflow-hidden border border-slate-800">
        <div className="absolute top-0 start-0 w-96 h-96 bg-indigo-500/10 rounded-full blur-3xl pointer-events-none -translate-x-1/2 -translate-y-1/2" />
        <div className="absolute bottom-0 end-0 w-80 h-80 bg-emerald-500/10 rounded-full blur-3xl pointer-events-none translate-x-1/3 translate-y-1/3" />

        <div className="relative z-10 flex flex-col md:flex-row items-start md:items-center justify-between gap-6">
          <div className="space-y-2">
            <div className="flex flex-wrap items-center gap-2.5">
              <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-xs font-bold bg-indigo-500/30 text-indigo-200 border border-indigo-400/30">
                <Building2 className="w-3.5 h-3.5" />
                {assocName}
              </span>
              
              {subInfo.status === 'active' && (
                <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-xs font-bold bg-emerald-500/20 text-emerald-300 border border-emerald-400/30">
                  <span className="w-2 h-2 rounded-full bg-emerald-400 animate-pulse" />
                  {tr('اشتراك نشط', lang)} ({subInfo.remainingDays} {tr('يوم متبقي', lang)})
                </span>
              )}
              {subInfo.status === 'expiring_soon' && (
                <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-xs font-bold bg-amber-500/20 text-amber-300 border border-amber-400/30">
                  <span className="w-2 h-2 rounded-full bg-amber-400 animate-ping" />
                  {tr('قريب من الانتهاء', lang)} ({subInfo.remainingDays} {tr('يوم متبقي', lang)})
                </span>
              )}
              {subInfo.status === 'expired' && (
                <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-xs font-bold bg-red-500/20 text-red-300 border border-red-400/30">
                  <span className="w-2 h-2 rounded-full bg-red-400" />
                  {tr('اشتراك منتهي الصلاحية', lang)}
                </span>
              )}
            </div>

            <h1 className="text-2xl md:text-3xl font-black tracking-tight text-white flex items-center gap-3">
              <RefreshCw className="w-7 h-7 text-indigo-400" />
              {tr('تجديد الاشتراك ومعلومات المنظومة', lang)}
            </h1>
            <p className="text-slate-300 text-sm md:text-base max-w-2xl leading-relaxed">
              {tr('إدارة الاشتراك السنوي لمنصة الجمعية، تتبع مدة الصلاحية، أداء واجب التجديد، والاطلاع على سجل المعاملات المالية المعتمدة.', lang)}
            </p>
          </div>

          {/* Quick CTA Button */}
          <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-3 w-full md:w-auto shrink-0">
            <button
              onClick={() => setIsRenewalModalOpen(true)}
              className="px-6 py-3.5 bg-gradient-to-r from-emerald-600 to-teal-600 hover:from-emerald-500 hover:to-teal-500 text-white font-bold rounded-2xl shadow-lg shadow-emerald-950/40 hover:shadow-emerald-900/60 transition-all flex items-center justify-center gap-2 group cursor-pointer"
            >
              <CreditCard className="w-5 h-5 text-emerald-200 group-hover:scale-110 transition-transform" />
              <span>{tr('أداء واجب التجديد السنوي', lang)}</span>
            </button>
          </div>
        </div>
      </div>

      {/* Subscription Cards Grid */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-5">
        {/* Card 1: Activation Fee Paid */}
        <div className="bg-white rounded-2xl p-5 border border-slate-200 shadow-sm hover:shadow-md transition-shadow">
          <div className="flex items-center justify-between mb-3">
            <span className="text-xs font-bold text-slate-500">{tr('مبلغ التفعيل الأساسي', lang)}</span>
            <div className="w-9 h-9 rounded-xl bg-indigo-50 text-indigo-600 flex items-center justify-center">
              <CreditCard className="w-5 h-5" />
            </div>
          </div>
          <div className="text-2xl font-black text-slate-900 mb-1">
            {subInfo.activationFeePaid} <span className="text-sm font-bold text-slate-500">{subInfo.currency}</span>
          </div>
          <p className="text-xs text-slate-500 flex items-center gap-1.5">
            <Clock className="w-3.5 h-3.5 text-slate-400" />
            <span>{tr('تاريخ الدفع:', lang)} {formatShortDate(subInfo.activationFeeDate)}</span>
          </p>
        </div>

        {/* Card 2: Subscription Start Date */}
        <div className="bg-white rounded-2xl p-5 border border-slate-200 shadow-sm hover:shadow-md transition-shadow">
          <div className="flex items-center justify-between mb-3">
            <span className="text-xs font-bold text-slate-500">{tr('تاريخ بداية الاشتراك', lang)}</span>
            <div className="w-9 h-9 rounded-xl bg-teal-50 text-teal-600 flex items-center justify-center">
              <Calendar className="w-5 h-5" />
            </div>
          </div>
          <div className="text-lg font-black text-slate-900 mb-1">
            {formatDateLong(subInfo.subscriptionStartDate)}
          </div>
          <p className="text-xs text-slate-500">
            {tr('انطلاق دورة الاشتراك الحالية', lang)}
          </p>
        </div>

        {/* Card 3: Subscription Expiry Date */}
        <div className="bg-white rounded-2xl p-5 border border-slate-200 shadow-sm hover:shadow-md transition-shadow">
          <div className="flex items-center justify-between mb-3">
            <span className="text-xs font-bold text-slate-500">{tr('تاريخ انتهاء الاشتراك', lang)}</span>
            <div className="w-9 h-9 rounded-xl bg-purple-50 text-purple-600 flex items-center justify-center">
              <Calendar className="w-5 h-5" />
            </div>
          </div>
          <div className="text-lg font-black text-slate-900 mb-1">
            {formatDateLong(subInfo.subscriptionEndDate)}
          </div>
          <p className="text-xs text-slate-500">
            {tr('نهاية الصلاحية (دورة سنوية 12 شهراً)', lang)}
          </p>
        </div>

        {/* Card 4: Status Indicator */}
        <div className="bg-white rounded-2xl p-5 border border-slate-200 shadow-sm hover:shadow-md transition-shadow">
          <div className="flex items-center justify-between mb-3">
            <span className="text-xs font-bold text-slate-500">{tr('حالة الاشتراك الحالية', lang)}</span>
            <div className={`w-9 h-9 rounded-xl flex items-center justify-center ${
              subInfo.status === 'active'
                ? 'bg-emerald-50 text-emerald-600'
                : subInfo.status === 'expiring_soon'
                ? 'bg-amber-50 text-amber-600'
                : 'bg-red-50 text-red-600'
            }`}>
              {subInfo.status === 'active' && <CheckCircle2 className="w-5 h-5" />}
              {subInfo.status === 'expiring_soon' && <AlertTriangle className="w-5 h-5" />}
              {subInfo.status === 'expired' && <X className="w-5 h-5" />}
            </div>
          </div>
          <div className="flex items-center gap-2 mb-1">
            <span className={`inline-block w-3 h-3 rounded-full ${
              subInfo.status === 'active'
                ? 'bg-emerald-500'
                : subInfo.status === 'expiring_soon'
                ? 'bg-amber-500 animate-pulse'
                : 'bg-red-500'
            }`} />
            <span className={`text-xl font-black ${
              subInfo.status === 'active'
                ? 'text-emerald-700'
                : subInfo.status === 'expiring_soon'
                ? 'text-amber-700'
                : 'text-red-700'
            }`}>
              {tr(subInfo.statusLabel, lang)}
            </span>
          </div>
          <p className="text-xs text-slate-500">
            {subInfo.status === 'active' && tr('المنصة مفعلة وتعمل بكامل المميزات', lang)}
            {subInfo.status === 'expiring_soon' && tr('يرجى التجديد قبل انتهاء المدة', lang)}
            {subInfo.status === 'expired' && tr('انتهت مدة الصلاحية، يرجى التجديد الآن', lang)}
          </p>
        </div>

        {/* Card 5: Remaining Days & Progress */}
        <div className="bg-white rounded-2xl p-5 border border-slate-200 shadow-sm hover:shadow-md transition-shadow">
          <div className="flex items-center justify-between mb-2">
            <span className="text-xs font-bold text-slate-500">{tr('الأيام المتبقية', lang)}</span>
            <span className="text-xs font-semibold text-slate-400">
              {subInfo.consumedPercent}% {tr('مستهلك', lang)}
            </span>
          </div>
          <div className="text-2xl font-black text-slate-900 mb-2">
            {subInfo.remainingDays > 0 ? (
              <>
                {subInfo.remainingDays} <span className="text-sm font-bold text-slate-500">{tr('يوماً', lang)}</span>
              </>
            ) : (
              <span className="text-red-600 text-lg">{tr('منتهي (0 يوم)', lang)}</span>
            )}
          </div>
          {/* Progress Bar */}
          <div className="w-full bg-slate-100 rounded-full h-2.5 overflow-hidden">
            <div
              className={`h-full rounded-full transition-all duration-500 ${
                subInfo.status === 'active'
                  ? 'bg-emerald-500'
                  : subInfo.status === 'expiring_soon'
                  ? 'bg-amber-500'
                  : 'bg-red-500'
              }`}
              style={{ width: `${subInfo.consumedPercent}%` }}
            />
          </div>
        </div>

        {/* Card 6: Renewal Fee Required */}
        <div className="bg-white rounded-2xl p-5 border border-slate-200 shadow-sm hover:shadow-md transition-shadow">
          <div className="flex items-center justify-between mb-3">
            <span className="text-xs font-bold text-slate-500">{tr('واجب التجديد السنوي', lang)}</span>
            <div className="w-9 h-9 rounded-xl bg-blue-50 text-blue-600 flex items-center justify-center">
              <Sparkles className="w-5 h-5" />
            </div>
          </div>
          <div className="text-2xl font-black text-slate-900 mb-1">
            {subInfo.annualFee} <span className="text-sm font-bold text-slate-500">{subInfo.currency}</span>
          </div>
          <p className="text-xs text-slate-500">
            {tr('تغطية سنة إضافية (12 شهراً)', lang)}
          </p>
        </div>
      </div>

      {/* Renewal Policy & Calculation Rule Banner */}
      <div className="bg-gradient-to-r from-indigo-50 via-slate-50 to-blue-50 border border-indigo-100 rounded-2xl p-5 md:p-6 space-y-3">
        <div className="flex items-start gap-3.5">
          <div className="w-10 h-10 rounded-xl bg-indigo-600 text-white flex items-center justify-center shrink-0 shadow-md">
            <ShieldCheck className="w-6 h-6" />
          </div>
          <div className="space-y-1">
            <h3 className="text-base font-bold text-slate-900">
              {tr('قواعد وآلية التجديد السنوي الذكية (ضمان عدم ضياع الأيام)', lang)}
            </h3>
            <p className="text-sm text-slate-600 leading-relaxed">
              {tr('تعتمد المنصة دورة اشتراك سنوية مقدارها سنة كاملة (12 شهراً) من تاريخ البداية.', lang)}
            </p>
          </div>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-3 pt-2">
          <div className="bg-white/90 rounded-xl p-3.5 border border-emerald-200 flex items-start gap-3">
            <div className="w-7 h-7 rounded-lg bg-emerald-100 text-emerald-700 flex items-center justify-center shrink-0 font-bold text-sm">
              ✓
            </div>
            <div>
              <h4 className="text-xs font-bold text-emerald-900 mb-0.5">{tr('التجديد قبل انتهاء الاشتراك:', lang)}</h4>
              <p className="text-xs text-emerald-800 leading-relaxed">
                {tr('يبدأ الاشتراك الجديد تلقائيًا من تاريخ انتهاء الاشتراك الحالي، مما يضمن احتفاظكم بكامل الأيام المتبقية دون أي انتقاص.', lang)}
              </p>
            </div>
          </div>

          <div className="bg-white/90 rounded-xl p-3.5 border border-blue-200 flex items-start gap-3">
            <div className="w-7 h-7 rounded-lg bg-blue-100 text-blue-700 flex items-center justify-center shrink-0 font-bold text-sm">
              ✓
            </div>
            <div>
              <h4 className="text-xs font-bold text-blue-900 mb-0.5">{tr('التجديد بعد انتهاء الاشتراك:', lang)}</h4>
              <p className="text-xs text-blue-800 leading-relaxed">
                {tr('يبدأ الاشتراك الجديد من تاريخ تأكيد عملية الدفع لمدة 12 شهرًا كاملة.', lang)}
              </p>
            </div>
          </div>
        </div>
      </div>

      {/* Pending Renewal Banner (If any) */}
      {subInfo.pendingPayment && (
        <div className="bg-amber-50 border-2 border-amber-300 rounded-2xl p-5 md:p-6 shadow-sm">
          <div className="flex flex-col md:flex-row items-start md:items-center justify-between gap-4">
            <div className="flex items-start gap-3.5">
              <div className="w-10 h-10 rounded-xl bg-amber-500 text-white flex items-center justify-center shrink-0 shadow-md">
                <Clock className="w-6 h-6 animate-spin" />
              </div>
              <div>
                <div className="flex items-center gap-2 mb-1">
                  <span className="px-2.5 py-0.5 rounded-full text-xs font-bold bg-amber-200 text-amber-900">
                    {tr('طلب قيد المراجعة والتدقيق', lang)}
                  </span>
                  <span className="text-xs text-slate-500">
                    {tr('المرجع:', lang)} <strong>{subInfo.pendingPayment.transactionReference}</strong>
                  </span>
                </div>
                <h3 className="text-base font-bold text-slate-900">
                  {tr('تم إرسال طلب', lang)} {subInfo.pendingPayment.type === 'renewal' ? tr('تجديد الاشتراك', lang) : tr('تفعيل المنصة', lang)} {tr('بمبلغ', lang)} {subInfo.pendingPayment.amount} {subInfo.pendingPayment.currency}
                </h3>
                <p className="text-xs text-slate-600 mt-1">
                  {tr('طريقة الدفع:', lang)} <strong>{getMethodLabel(subInfo.pendingPayment.paymentMethod)}</strong> • {tr('تاريخ التقديم:', lang)} {formatDateLong(subInfo.pendingPayment.submittedAt)}
                </p>
              </div>
            </div>

            <div className="flex items-center gap-2.5 w-full md:w-auto shrink-0">
              {subInfo.pendingPayment.proofDocumentUrl && (
                <button
                  onClick={() => setSelectedProofUrl(subInfo.pendingPayment?.proofDocumentUrl || null)}
                  className="px-3.5 py-2 rounded-xl bg-white border border-amber-300 text-amber-900 hover:bg-amber-100 text-xs font-bold flex items-center gap-1.5 transition-colors cursor-pointer"
                >
                  <Eye className="w-4 h-4" />
                  <span>{tr('معاينة الوصل', lang)}</span>
                </button>
              )}
              <button
                disabled={isCancelling}
                onClick={() => handleCancelPending(subInfo.pendingPayment!.id)}
                className="px-3.5 py-2 rounded-xl bg-red-100 text-red-700 hover:bg-red-200 text-xs font-bold flex items-center gap-1.5 transition-colors cursor-pointer disabled:opacity-50"
              >
                <X className="w-4 h-4" />
                <span>{tr('إلغاء الطلب', lang)}</span>
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Payment & Renewal History Table */}
      <div className="bg-white rounded-3xl border border-slate-200 shadow-sm overflow-hidden">
        <div className="p-6 border-b border-slate-100 flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4">
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 rounded-2xl bg-indigo-50 text-indigo-600 flex items-center justify-center font-bold">
              <Receipt className="w-5 h-5" />
            </div>
            <div>
              <h3 className="text-lg font-bold text-slate-900">{tr('سجل عمليات التفعيل والتجديد', lang)}</h3>
              <p className="text-xs text-slate-500">
                {tr('قائمة المعاملات المالية الموثقة والوصلات المعتمدة لهذه الجمعية', lang)}
              </p>
            </div>
          </div>

          <button
            onClick={() => setIsRenewalModalOpen(true)}
            className="px-4 py-2 bg-indigo-600 hover:bg-indigo-700 text-white rounded-xl text-xs font-bold flex items-center gap-2 transition-colors cursor-pointer"
          >
            <RefreshCw className="w-3.5 h-3.5" />
            <span>{tr('طلب تجديد جديد', lang)}</span>
          </button>
        </div>

        {subInfo.paymentsHistory.length === 0 ? (
          <div className="p-12 text-center text-slate-400">
            <Receipt className="w-12 h-12 mx-auto mb-3 text-slate-300 stroke-1" />
            <p className="text-base font-bold text-slate-700 mb-1">{tr('لا توجد عمليات مسجلة حتى الآن', lang)}</p>
            <p className="text-xs text-slate-500 max-w-sm mx-auto mb-4">
              {tr('يمكنكم تقديم طلب تجديد الاشتراك السنوي في أي وقت بالضغط على الزر أدناه.', lang)}
            </p>
            <button
              onClick={() => setIsRenewalModalOpen(true)}
              className="px-4 py-2 bg-indigo-600 text-white rounded-xl text-xs font-bold hover:bg-indigo-700 transition-colors"
            >
              {tr('أداء واجب التجديد الآن', lang)}
            </button>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-start border-collapse text-sm">
              <thead>
                <tr className="bg-slate-50/75 border-b border-slate-100 text-xs font-bold text-slate-500">
                  <th className="py-3.5 px-4">{tr('نوع المعاملة', lang)}</th>
                  <th className="py-3.5 px-4">{tr('المبلغ والعملة', lang)}</th>
                  <th className="py-3.5 px-4">{tr('طريقة الدفع', lang)}</th>
                  <th className="py-3.5 px-4">{tr('الرقم المرجعي', lang)}</th>
                  <th className="py-3.5 px-4">{tr('تاريخ العملية', lang)}</th>
                  <th className="py-3.5 px-4">{tr('الفترة المغطاة', lang)}</th>
                  <th className="py-3.5 px-4">{tr('الحالة', lang)}</th>
                  <th className="py-3.5 px-4 text-center">{tr('الإجراءات', lang)}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {subInfo.paymentsHistory.map((p) => {
                  const isRenewalType = p.type === 'renewal';
                  return (
                    <tr key={p.id} className="hover:bg-slate-50/60 transition-colors">
                      <td className="py-4 px-4 font-semibold text-slate-900">
                        <div className="flex items-center gap-2">
                          <span className={`w-2 h-2 rounded-full ${isRenewalType ? 'bg-purple-500' : 'bg-indigo-500'}`} />
                          <span>{isRenewalType ? tr('تجديد سنوي (12 شهر)', lang) : tr('تفعيل المنصة الأولي', lang)}</span>
                        </div>
                      </td>
                      <td className="py-4 px-4 font-bold text-slate-900">
                        {p.amount} <span className="text-xs text-slate-500">{p.currency}</span>
                      </td>
                      <td className="py-4 px-4 text-xs text-slate-600">
                        {getMethodLabel(p.paymentMethod)}
                      </td>
                      <td className="py-4 px-4 font-mono text-xs text-slate-700" dir="ltr">
                        {p.transactionReference || '—'}
                      </td>
                      <td className="py-4 px-4 text-xs text-slate-600">
                        {formatShortDate(p.submittedAt || p.createdAt)}
                      </td>
                      <td className="py-4 px-4 text-xs text-slate-600 font-mono" dir="ltr">
                        {p.periodStart && p.periodEnd ? (
                          <span>
                            {formatShortDate(p.periodStart)} → {formatShortDate(p.periodEnd)}
                          </span>
                        ) : (
                          tr('سنة كاملة', lang)
                        )}
                      </td>
                      <td className="py-4 px-4">
                        {p.status === 'confirmed' && (
                          <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-xs font-bold bg-emerald-100 text-emerald-800">
                            <CheckCircle2 className="w-3.5 h-3.5" />
                            {tr('مؤكد ومعتمد', lang)}
                          </span>
                        )}
                        {p.status === 'pending' && (
                          <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-xs font-bold bg-amber-100 text-amber-800">
                            <Clock className="w-3.5 h-3.5" />
                            {tr('قيد المراجعة', lang)}
                          </span>
                        )}
                        {p.status === 'rejected' && (
                          <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-xs font-bold bg-red-100 text-red-800">
                            <X className="w-3.5 h-3.5" />
                            {tr('مرفوض', lang)}
                          </span>
                        )}
                      </td>
                      <td className="py-4 px-4 text-center">
                        <div className="flex items-center justify-center gap-1.5">
                          {p.proofDocumentUrl && (
                            <button
                              onClick={() => setSelectedProofUrl(p.proofDocumentUrl || null)}
                              title={tr('معاينة إشعار الدفع', lang)}
                              className="p-1.5 rounded-lg text-slate-600 hover:text-indigo-600 hover:bg-indigo-50 transition-colors cursor-pointer"
                            >
                              <Eye className="w-4 h-4" />
                            </button>
                          )}
                          {p.status === 'confirmed' && (
                            <button
                              onClick={() => setViewReceiptPayment(p)}
                              title={tr('عرض وصل الأداء والاشتراك', lang)}
                              className="p-1.5 rounded-lg text-emerald-700 hover:bg-emerald-50 transition-colors cursor-pointer"
                            >
                              <Receipt className="w-4 h-4" />
                            </button>
                          )}
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* Data Protection and Guarantee Card */}
      <div className="bg-slate-900 text-white rounded-3xl p-6 md:p-8 border border-slate-800 shadow-xl flex flex-col md:flex-row items-center justify-between gap-6">
        <div className="flex items-start gap-4">
          <div className="w-12 h-12 rounded-2xl bg-emerald-500/20 text-emerald-400 border border-emerald-500/30 flex items-center justify-center shrink-0">
            <ShieldCheck className="w-7 h-7" />
          </div>
          <div>
            <h4 className="text-lg font-bold text-white mb-1">
              {tr('ضمان الحفاظ الكامل على البيانات والملفات', lang)}
            </h4>
            <p className="text-slate-300 text-sm leading-relaxed max-w-2xl">
              {tr('تلتزم إدارة SYOMAX منصة العمل الجمعوي بالحفاظ الأبدي والشامل على جميع بيانات الجمعية وسجلاتها وأعضائها ووثائقها المحفوظة في قاعدة البيانات دون أي حذف، حتى في حال انقضاء فترة الاشتراك السنوي.', lang)}
            </p>
          </div>
        </div>

        <div className="shrink-0 flex items-center gap-2 text-xs font-semibold px-4 py-2 rounded-xl bg-slate-800 text-slate-300 border border-slate-700">
          <Check className="w-4 h-4 text-emerald-400" />
          <span>{tr('تخزين سحابي مؤمن 100%', lang)}</span>
        </div>
      </div>

      {/* Proof Document Preview Modal */}
      {selectedProofUrl && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-950/80 backdrop-blur-sm animate-fade-in" dir={isRtl ? 'rtl' : 'ltr'}>
          <div className="relative w-full max-w-2xl bg-white rounded-3xl shadow-2xl overflow-hidden p-6 border border-slate-200">
            <div className="flex items-center justify-between mb-4 border-b border-slate-100 pb-3">
              <h3 className="text-lg font-bold text-slate-900 flex items-center gap-2">
                <FileText className="w-5 h-5 text-indigo-600" />
                {tr('معاينة وصل / إشعار الدفع', lang)}
              </h3>
              <button
                onClick={() => setSelectedProofUrl(null)}
                className="p-2 rounded-full text-slate-400 hover:text-slate-700 hover:bg-slate-100 transition-colors"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="max-h-[70vh] overflow-y-auto flex items-center justify-center bg-slate-50 rounded-2xl p-4 border border-slate-100">
              {selectedProofUrl.startsWith('data:image') || selectedProofUrl.includes('.png') || selectedProofUrl.includes('.jpg') || selectedProofUrl.includes('.jpeg') ? (
                <img
                  src={selectedProofUrl}
                  alt={tr('إشعار الدفع', lang)}
                  className="max-w-full max-h-[60vh] object-contain rounded-xl shadow"
                />
              ) : (
                <div className="text-center p-8">
                  <FileText className="w-16 h-16 text-indigo-500 mx-auto mb-3" />
                  <p className="text-sm font-bold text-slate-700 mb-2">{tr('مستند إشعار الدفع (PDF أو ملف مستند)', lang)}</p>
                  <a
                    href={selectedProofUrl}
                    target="_blank"
                    rel="noreferrer"
                    className="inline-flex items-center gap-2 px-4 py-2 bg-indigo-600 text-white rounded-xl text-xs font-bold hover:bg-indigo-700"
                  >
                    <ExternalLink className="w-4 h-4" />
                    {tr('فتح المستند في نافذة مستقلة', lang)}
                  </a>
                </div>
              )}
            </div>

            <div className="mt-4 flex justify-end">
              <button
                onClick={() => setSelectedProofUrl(null)}
                className="px-5 py-2.5 bg-slate-100 text-slate-700 rounded-xl text-xs font-bold hover:bg-slate-200 transition-colors"
              >
                {tr('إغلاق المعاينة', lang)}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Receipt / Invoice Modal for Confirmed Payments */}
      {viewReceiptPayment && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-950/80 backdrop-blur-sm animate-fade-in" dir={isRtl ? 'rtl' : 'ltr'}>
          <div className="relative w-full max-w-lg bg-white rounded-3xl shadow-2xl overflow-hidden p-6 md:p-8 border border-slate-200 text-slate-800">
            {/* Header */}
            <div className="flex items-center justify-between border-b border-slate-100 pb-4 mb-4">
              <div className="flex items-center gap-2.5">
                <div className="w-10 h-10 rounded-2xl bg-emerald-50 text-emerald-600 flex items-center justify-center">
                  <Receipt className="w-5 h-5" />
                </div>
                <div>
                  <h3 className="text-base font-bold text-slate-900">{tr('وصل أداء اشتراك معتمد', lang)}</h3>
                  <p className="text-xs text-slate-500">{tr('SYOMAX منصة العمل الجمعوي', lang)}</p>
                </div>
              </div>
              <button
                onClick={() => setViewReceiptPayment(null)}
                className="p-2 rounded-full text-slate-400 hover:text-slate-700 hover:bg-slate-100 transition-colors"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            {/* Receipt Content */}
            <div className="space-y-4 bg-slate-50/75 p-5 rounded-2xl border border-slate-100 text-xs">
              <div className="flex justify-between py-1.5 border-b border-slate-200/60">
                <span className="text-slate-500">{tr('اسم الجمعية:', lang)}</span>
                <span className="font-bold text-slate-900">{assocName}</span>
              </div>
              <div className="flex justify-between py-1.5 border-b border-slate-200/60">
                <span className="text-slate-500">{tr('نوع المعاملة:', lang)}</span>
                <span className="font-bold text-slate-900">
                  {viewReceiptPayment.type === 'renewal' ? tr('تجديد سنوي (12 شهر)', lang) : tr('تفعيل أولي للمنصة', lang)}
                </span>
              </div>
              <div className="flex justify-between py-1.5 border-b border-slate-200/60">
                <span className="text-slate-500">{tr('المبلغ المؤدى:', lang)}</span>
                <span className="font-bold text-emerald-700 text-sm">
                  {viewReceiptPayment.amount} {viewReceiptPayment.currency}
                </span>
              </div>
              <div className="flex justify-between py-1.5 border-b border-slate-200/60">
                <span className="text-slate-500">{tr('طريقة الأداء:', lang)}</span>
                <span className="font-bold text-slate-900">{getMethodLabel(viewReceiptPayment.paymentMethod)}</span>
              </div>
              <div className="flex justify-between py-1.5 border-b border-slate-200/60">
                <span className="text-slate-500">{tr('الرقم المرجعي:', lang)}</span>
                <span className="font-mono font-bold text-slate-900" dir="ltr">{viewReceiptPayment.transactionReference}</span>
              </div>
              <div className="flex justify-between py-1.5 border-b border-slate-200/60">
                <span className="text-slate-500">{tr('تاريخ المعاملة:', lang)}</span>
                <span className="font-bold text-slate-900">{formatDateLong(viewReceiptPayment.submittedAt)}</span>
              </div>
              <div className="flex justify-between py-1.5">
                <span className="text-slate-500">{tr('الفترة المغطاة:', lang)}</span>
                <span className="font-bold text-slate-900">
                  {viewReceiptPayment.periodStart && viewReceiptPayment.periodEnd ? (
                    `${formatShortDate(viewReceiptPayment.periodStart)} — ${formatShortDate(viewReceiptPayment.periodEnd)}`
                  ) : (
                    tr('سنة كاملة (12 شهراً)', lang)
                  )}
                </span>
              </div>
            </div>

            {/* Stamp / Confirmation */}
            <div className="mt-4 p-3 bg-emerald-50 rounded-xl border border-emerald-200 flex items-center gap-3">
              <CheckCircle2 className="w-5 h-5 text-emerald-600 shrink-0" />
              <p className="text-xs text-emerald-900 font-medium">
                {tr('تم اعتماد هذه المعاملة وتوثيق التجديد رسميًا بواسطة:', lang)} <strong>{viewReceiptPayment.reviewedBy || tr('الإدارة المركزية', lang)}</strong>
              </p>
            </div>

            {/* Action Buttons */}
            <div className="mt-6 flex items-center justify-between gap-3">
              <button
                onClick={() => window.print()}
                className="px-4 py-2.5 bg-slate-900 text-white rounded-xl text-xs font-bold hover:bg-slate-800 transition-colors flex items-center gap-2"
              >
                <Printer className="w-4 h-4" />
                <span>{tr('طباعة الوصل', lang)}</span>
              </button>
              <button
                onClick={() => setViewReceiptPayment(null)}
                className="px-5 py-2.5 bg-slate-100 text-slate-700 rounded-xl text-xs font-bold hover:bg-slate-200 transition-colors"
              >
                {tr('إغلاق', lang)}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Payment Renewal Modal */}
      {isRenewalModalOpen && (
        <PaymentMethodModal
          isOpen={isRenewalModalOpen}
          onClose={() => {
            saveModalOpenFlag(renewalModalFlagKey, false);
            setIsRenewalModalOpen(false);
          }}
          tenant={tenant}
          mode="renewal"
          onPaymentSubmitted={() => {
            setLocalVersion((v) => v + 1);
            if (addToast) {
              addToast('success', tr('تم إرسال طلب تجديد الاشتراك السنوي بنجاح للمراجعة.', lang));
            }
            if (onRefresh) onRefresh();
          }}
        />
      )}
    </div>
  );
};
