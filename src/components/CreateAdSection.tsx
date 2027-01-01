import React, { useState, useEffect } from 'react';
import { 
  Megaphone, 
  Calendar, 
  Clock, 
  Coins, 
  CreditCard, 
  CheckCircle2, 
  AlertCircle, 
  Sparkles, 
  Eye, 
  ShieldCheck, 
  Info,
  CalendarDays,
  FileText,
  BadgeCheck,
  TrendingUp,
  Receipt,
  XCircle,
  HelpCircle,
  Check,
  Tag,
  Upload,
  Image as ImageIcon,
  Trash2,
  Edit3,
  ExternalLink,
  Send,
  RefreshCw,
  Save,
  Lock
} from 'lucide-react';
import { AssociationTenant, TenantPaymentRecord, PlatformAdCampaign, AdCampaignRequest, PaymentMethod, PlatformPaymentSettings } from '../types';
import { 
  getPlatformPaymentSettings, 
  getActivationFeeForCountry,
  getAdCreationFeeForCountry,
  syncPlatformPaymentSettingsFromBackend,
  getAdCampaignPaymentsByTenant,
  syncPaymentsFromBackend,
} from '../paymentStorage';
import { 
  getAllAdCampaigns, 
  getAdCampaignRequestsByTenant,
  createOrUpdateAdCampaignRequest,
  fetchAdCampaignRequestsFromServer,
  fetchAdCampaignsFromServer,
  AD_CAMPAIGN_REQUESTS_EVENT,
  AD_CAMPAIGNS_EVENT 
} from '../adCampaignStorage';
import { PaymentMethodModal } from './PaymentMethodModal';
import { AdCampaignPreviewModal } from './AdCampaignPreviewModal';
import { useLanguage } from '../context/LanguageContext';
import { tr } from '../i18n/tr';
import { formatLocalizedDate, getLocalizedAssociationName } from '../utils/languageEngine';
import { useAdPromotionConfig } from '../adPromotionConfigStorage';
import {
  clearCreateAdDraft,
  loadCreateAdDraft,
  saveCreateAdDraft,
  SYOMAX_PAYMENT_VERIFIED_RETURN_EVENT,
} from '../utils/paymentReturnState';
import { loadModalOpenFlag, saveModalOpenFlag } from '../utils/receiptDraftStorage';

interface CreateAdSectionProps {
  tenant: AssociationTenant;
  onRefreshTenant?: () => void;
  onNavigateToPublicDonations?: () => void;
}

export const CreateAdSection: React.FC<CreateAdSectionProps> = ({
  tenant,
  onRefreshTenant,
  onNavigateToPublicDonations,
}) => {
  const { lang } = useLanguage();
  const isRtl = lang === 'ar';
  const assocName = getLocalizedAssociationName(tenant, lang) || tenant.name;
  const { config: adConfig } = useAdPromotionConfig();
  const [paymentSettings, setPaymentSettings] = useState<PlatformPaymentSettings>(() => getPlatformPaymentSettings());
  const effectivePaymentSettings: PlatformPaymentSettings = {
    ...paymentSettings,
    adCreationFeeMad: adConfig.adCreationFeeMad || paymentSettings.adCreationFeeMad,
    adCreationFeeUsd: adConfig.adCreationFeeUsd || paymentSettings.adCreationFeeUsd,
    exchangeRate: adConfig.exchangeRate || paymentSettings.exchangeRate,
  };
  const adFeeInfo = getAdCreationFeeForCountry(tenant.country, effectivePaymentSettings);
  
  // Rate per month - strictly derived from central platform settings
  const monthlyRate = adFeeInfo.amount;
  const localizedCurrencyName = adFeeInfo.currencyNameAr ? tr(adFeeInfo.currencyNameAr, lang) : adFeeInfo.currency;
  const currencySymbol = adFeeInfo.currency === 'MAD' ? tr('درهم مغربي', lang) : (adFeeInfo.currencyNameAr ? `${localizedCurrencyName} (${adFeeInfo.currency})` : adFeeInfo.currency);
  const currencyCode = adFeeInfo.currency;

  // Form states (automatically preserved across payment redirects)
  const initialDraft = React.useMemo(() => loadCreateAdDraft(tenant.id), [tenant.id]);
  const [campaignTitle, setCampaignTitle] = useState(
    () => initialDraft?.campaignTitle || `${tr('إعلان مشاريع', lang)} ${assocName}`
  );
  const [monthsCount, setMonthsCount] = useState<number>(() =>
    typeof initialDraft?.monthsCount === 'number' && initialDraft.monthsCount >= 1
      ? initialDraft.monthsCount
      : 1
  );

  // Date calculation
  const todayStr = new Date().toISOString().split('T')[0];
  const [startDate, setStartDate] = useState<string>(() => initialDraft?.startDate || todayStr);
  const [endDate, setEndDate] = useState<string>(() => {
    if (initialDraft?.endDate) return String(initialDraft.endDate);
    const d = new Date();
    d.setMonth(d.getMonth() + 1);
    return d.toISOString().split('T')[0];
  });

  useEffect(() => {
    saveCreateAdDraft(tenant.id, {
      campaignTitle,
      monthsCount,
      startDate,
      endDate,
    });
  }, [tenant.id, campaignTitle, monthsCount, startDate, endDate]);

  // Validation state
  const [dateError, setDateError] = useState<string | null>(null);
  
  // Payment modal state (persisted across mobile gallery reload switches)
  const adPaymentModalFlagKey = `syomax_ad_payment_modal_open_${tenant.id}`;
  const [isPaymentModalOpen, setIsPaymentModalOpen] = useState(() =>
    loadModalOpenFlag(adPaymentModalFlagKey)
  );

  useEffect(() => {
    saveModalOpenFlag(adPaymentModalFlagKey, isPaymentModalOpen);
  }, [adPaymentModalFlagKey, isPaymentModalOpen]);

  const [selectedPaymentMethodForModal, setSelectedPaymentMethodForModal] = useState<PaymentMethod | null>(null);

  useEffect(() => {
    // Synchronize payment settings on mount from backend database
    syncPlatformPaymentSettingsFromBackend().then((synced) => {
      if (synced) setPaymentSettings(synced);
    });

    const handlePaymentSettingsUpdate = (e: any) => {
      if (e?.detail) {
        setPaymentSettings(e.detail);
      } else {
        setPaymentSettings(getPlatformPaymentSettings());
      }
    };

    window.addEventListener('platform-payment-settings-updated', handlePaymentSettingsUpdate);
    window.addEventListener('ad-creation-fee-updated', handlePaymentSettingsUpdate);
    window.addEventListener('storage', handlePaymentSettingsUpdate);

    return () => {
      window.removeEventListener('platform-payment-settings-updated', handlePaymentSettingsUpdate);
      window.removeEventListener('ad-creation-fee-updated', handlePaymentSettingsUpdate);
      window.removeEventListener('storage', handlePaymentSettingsUpdate);
    };
  }, []);

  // Campaign Preview Modal State
  const [isPreviewModalOpen, setIsPreviewModalOpen] = useState(false);
  const [previewTargetReq, setPreviewTargetReq] = useState<AdCampaignRequest | null>(null);

  // Save Campaign Draft State
  const [isSavingDraft, setIsSavingDraft] = useState(false);
  const [saveDraftSuccess, setSaveDraftSuccess] = useState(false);
  
  // History & active campaigns state
  const [tenantPayments, setTenantPayments] = useState<TenantPaymentRecord[]>([]);
  const [tenantRequests, setTenantRequests] = useState<AdCampaignRequest[]>([]);
  const [activeCampaigns, setActiveCampaigns] = useState<PlatformAdCampaign[]>([]);
  const [refreshKey, setRefreshKey] = useState(0);

  // Correction Modal State
  const [correctionModalReq, setCorrectionModalReq] = useState<AdCampaignRequest | null>(null);
  const [correctedTitle, setCorrectedTitle] = useState('');
  const [correctedMonths, setCorrectedMonths] = useState(1);
  const [correctedStart, setCorrectedStart] = useState('');
  const [correctedEnd, setCorrectedEnd] = useState('');
  const [isSubmittingCorrection, setIsSubmittingCorrection] = useState(false);

  // Load tenant payments, requests and active ad campaign
  useEffect(() => {
    const loadData = () => {
      const payments = getAdCampaignPaymentsByTenant(tenant.id);
      setTenantPayments(payments);

      const requests = getAdCampaignRequestsByTenant(tenant.id);
      setTenantRequests(requests);

      const allCampaigns = getAllAdCampaigns();
      const now = new Date();
      const active = allCampaigns.filter(
        (c) => c.tenantId === tenant.id && c.enabled && new Date(c.startDate) <= now && new Date(c.endDate) >= now
      );
      setActiveCampaigns(active);
    };

    loadData();

    // Fetch latest from server API
    Promise.all([
      fetchAdCampaignRequestsFromServer(),
      fetchAdCampaignsFromServer(),
    ]).then(() => {
      loadData();
    }).catch(() => {});
  }, [tenant.id, refreshKey]);

  // Listen to broadcast events
  useEffect(() => {
    const handleRequestsUpdate = () => {
      setRefreshKey((k) => k + 1);
    };
    const handleVerifiedReturn = (e: Event) => {
      const detail = (e as CustomEvent<any>).detail;
      if (detail?.purpose === 'ad_campaign') {
        clearCreateAdDraft(tenant.id);
        setRefreshKey((k) => k + 1);
      }
    };
    window.addEventListener(AD_CAMPAIGN_REQUESTS_EVENT, handleRequestsUpdate);
    window.addEventListener(AD_CAMPAIGNS_EVENT, handleRequestsUpdate);
    window.addEventListener('storage', handleRequestsUpdate);
    window.addEventListener(SYOMAX_PAYMENT_VERIFIED_RETURN_EVENT, handleVerifiedReturn);
    return () => {
      window.removeEventListener(AD_CAMPAIGN_REQUESTS_EVENT, handleRequestsUpdate);
      window.removeEventListener(AD_CAMPAIGNS_EVENT, handleRequestsUpdate);
      window.removeEventListener('storage', handleRequestsUpdate);
      window.removeEventListener(SYOMAX_PAYMENT_VERIFIED_RETURN_EVENT, handleVerifiedReturn);
    };
  }, [tenant.id]);

  // Sync dates when monthsCount changes via quick selector
  const handleQuickMonthsSelect = (months: number) => {
    setMonthsCount(months);
    const start = new Date(startDate || todayStr);
    const end = new Date(start);
    end.setMonth(end.getMonth() + months);
    setEndDate(end.toISOString().split('T')[0]);
    setDateError(null);
  };

  // Sync monthsCount and validate when dates are changed manually
  const handleStartDateChange = (newStart: string) => {
    setStartDate(newStart);
    validateAndCalculateMonths(newStart, endDate);
  };

  const handleEndDateChange = (newEnd: string) => {
    setEndDate(newEnd);
    validateAndCalculateMonths(startDate, newEnd);
  };

  const validateAndCalculateMonths = (startStr: string, endStr: string) => {
    if (!startStr || !endStr) {
      setDateError(tr('يرجى تحديد تاريخ البداية وتاريخ النهاية.', lang));
      return;
    }

    const start = new Date(startStr);
    const end = new Date(endStr);

    if (isNaN(start.getTime()) || isNaN(end.getTime())) {
      setDateError(tr('صيغة التاريخ غير صالحة.', lang));
      return;
    }

    // Calculate difference in days
    const diffMs = end.getTime() - start.getTime();
    const diffDays = Math.round(diffMs / (1000 * 60 * 60 * 24));

    if (diffDays < 28) {
      setDateError(tr('مدة الإعلان يجب أن تكون بالشهور فقط، ولا يسمح النظام بإنشاء إعلان لمدة أقل من شهر واحد (30 يومًا على الأقل).', lang));
      return;
    }

    setDateError(null);
    // Approximate whole months (round to nearest whole month >= 1)
    const calculatedMonths = Math.max(1, Math.round(diffDays / 30));
    setMonthsCount(calculatedMonths);
  };

  // Check requests statuses
  const approvedRequest = tenantRequests.find((r) => r.status === 'approved');
  const pendingReviewRequest = tenantRequests.find((r) => r.status === 'paid_pending_review' || r.status === 'under_review');
  const correctionRequestedRequest = tenantRequests.find((r) => r.status === 'correction_requested');
  const rejectedRequest = tenantRequests.find((r) => r.status === 'rejected');
  const reusableDraftReq = tenantRequests.find((r) => r.status === 'pending_payment' && r.paymentStatus === 'unpaid');
  const pendingPayment = tenantPayments.find((p) => p.status === 'pending');
  const activeCampaign = activeCampaigns[0];

  // Total cost
  const totalCost = monthsCount * monthlyRate;

  // Handle open payment modal
  const handleProceedToPayment = () => {
    if (dateError) return;
    if (monthsCount < 1) {
      setDateError(tr('الحد الأدنى لمدة الإعلان هو شهر واحد.', lang));
      return;
    }
    setSelectedPaymentMethodForModal(null);
    setIsPaymentModalOpen(true);
  };

  const handlePaymentCompleted = async () => {
    try {
      await Promise.all([
        fetchAdCampaignRequestsFromServer(),
        fetchAdCampaignsFromServer(),
        syncPaymentsFromBackend(true),
      ]);
    } catch {}
    setRefreshKey((k) => k + 1);
    if (onRefreshTenant) onRefreshTenant();
  };

  const openCampaignPreview = (req?: AdCampaignRequest | null) => {
    setPreviewTargetReq(req || null);
    setIsPreviewModalOpen(true);
  };

  const handleSaveCampaignDraft = () => {
    if (dateError) return;
    setIsSavingDraft(true);
    try {
      const calculatedEnd = endDate || (() => {
        const d = new Date(startDate || todayStr);
        d.setMonth(d.getMonth() + monthsCount);
        return d.toISOString().split('T')[0];
      })();

      // Check if there is an existing request for this tenant to update
      const existingReq = tenantRequests.find(
        (r) => r.status === 'pending_payment' || r.status === 'paid_pending_review'
      );

      createOrUpdateAdCampaignRequest({
        id: existingReq?.id,
        tenantId: tenant.id,
        tenantName: tenant.name,
        tenantSlug: tenant.slug,
        tenantLogoUrl: tenant.logoUrl,
        tenantCity: tenant.city,
        tenantCountry: tenant.country,
        ownerId: tenant.ownerId,
        ownerName: tenant.ownerName,
        ownerPhone: tenant.ownerPhone,
        campaignTitle: campaignTitle.trim() || `${tr('إعلان مشاريع', lang)} ${assocName}`,
        monthsCount,
        startDate: startDate || todayStr,
        endDate: calculatedEnd,
        amount: totalCost,
        currency: currencyCode,
        monthlyRate,
        status: existingReq ? existingReq.status : 'pending_payment',
        paymentStatus: existingReq ? existingReq.paymentStatus : 'unpaid',
        updatedAt: new Date().toISOString(),
      });

      setSaveDraftSuccess(true);
      setTimeout(() => setSaveDraftSuccess(false), 4000);
      setRefreshKey((k) => k + 1);
      if (onRefreshTenant) onRefreshTenant();
    } catch (err) {
      console.error('Error saving campaign draft:', err);
    } finally {
      setIsSavingDraft(false);
    }
  };

  const openCorrectionModal = (req: AdCampaignRequest) => {
    setCorrectionModalReq(req);
    setCorrectedTitle(req.campaignTitle || `${tr('إعلان مشاريع', lang)} ${assocName}`);
    setCorrectedMonths(req.monthsCount || 1);
    setCorrectedStart(req.startDate || todayStr);
    setCorrectedEnd(req.endDate || todayStr);
  };

  const handleSaveAndResubmitCorrection = () => {
    if (!correctionModalReq) return;
    setIsSubmittingCorrection(true);
    try {
      createOrUpdateAdCampaignRequest({
        id: correctionModalReq.id,
        tenantId: tenant.id,
        tenantName: tenant.name,
        campaignTitle: correctedTitle.trim() || correctionModalReq.campaignTitle,
        monthsCount: correctedMonths,
        startDate: correctedStart,
        endDate: correctedEnd,
        amount: correctionModalReq.amount || (correctedMonths * monthlyRate),
        currency: correctionModalReq.currency || currencyCode,
        campaignBannerUrl: correctionModalReq.campaignBannerUrl,
        status: 'paid_pending_review',
        paymentStatus: 'pending_verification',
        updatedAt: new Date().toISOString(),
      });
      setCorrectionModalReq(null);
      setRefreshKey((k) => k + 1);
      if (onRefreshTenant) onRefreshTenant();
    } catch (err) {
      console.error('Error submitting correction:', err);
    } finally {
      setIsSubmittingCorrection(false);
    }
  };

  return (
    <div className="space-y-8 animate-fade-in text-slate-800" dir={isRtl ? 'rtl' : 'ltr'}>
      
      {/* Top Header Card */}
      <div className="relative overflow-hidden rounded-3xl bg-gradient-to-l from-indigo-900 via-indigo-800 to-slate-900 text-white p-6 sm:p-8 shadow-xl border border-indigo-700/40">
        <div className="absolute top-0 start-0 w-96 h-96 bg-indigo-500/10 rounded-full blur-3xl pointer-events-none -translate-x-1/2 -translate-y-1/2" />
        <div className="absolute bottom-0 end-0 w-80 h-80 bg-emerald-500/10 rounded-full blur-3xl pointer-events-none translate-x-1/3 translate-y-1/3" />

        <div className="relative z-10 flex flex-col md:flex-row items-start md:items-center justify-between gap-6">
          <div className="space-y-2 max-w-2xl">
            <div className="inline-flex items-center gap-2 px-3 py-1 rounded-full bg-indigo-500/30 border border-indigo-400/30 text-indigo-200 text-xs font-semibold backdrop-blur-md">
              <Sparkles className="w-3.5 h-3.5 text-amber-300" />
              <span>{tr(adConfig.badgeText, lang)}</span>
            </div>
            
            <h1 className="text-2xl sm:text-3xl font-extrabold text-white tracking-tight flex items-center gap-3">
              <Megaphone className="w-7 h-7 sm:w-8 sm:h-8 text-amber-400 shrink-0" />
              {tr(adConfig.mainTitle, lang)}
            </h1>
            
            <p className="text-sm sm:text-base text-indigo-100/90 leading-relaxed font-medium">
              {tr(adConfig.subtitle, lang)}
            </p>
          </div>

          {/* Quick Stat / Action Badge */}
          {activeCampaign ? (
            <div className="bg-emerald-950/80 border border-emerald-500/40 rounded-2xl p-4 sm:p-5 backdrop-blur-md text-start shrink-0 w-full md:w-auto shadow-lg">
              <div className="flex items-center gap-2 text-emerald-300 text-xs font-bold mb-1">
                <span className="w-2.5 h-2.5 rounded-full bg-emerald-400 animate-pulse" />
                {tr('حملة إعلانية نشطة حالياً', lang)}
              </div>
              <p className="text-white font-bold text-sm truncate max-w-xs">{activeCampaign.title}</p>
              <div className="text-xs text-emerald-200/80 mt-1 flex items-center gap-2">
                <span>{tr('تنتهي في:', lang)} {formatLocalizedDate(activeCampaign.endDate, lang)}</span>
              </div>
            </div>
          ) : pendingPayment ? (
            <div className="bg-amber-950/80 border border-amber-500/40 rounded-2xl p-4 sm:p-5 backdrop-blur-md text-start shrink-0 w-full md:w-auto shadow-lg">
              <div className="flex items-center gap-2 text-amber-300 text-xs font-bold mb-1">
                <Clock className="w-3.5 h-3.5 animate-spin" />
                {tr('طلب إعلان قيد التحقق من الدفع', lang)}
              </div>
              <p className="text-white font-bold text-sm">{tr('مرجع:', lang)} {pendingPayment.transactionReference}</p>
              <span className="text-xs text-amber-200/80 block mt-1">{tr('بانتظار تأكيد الإدارة العامة لتفعيل الظهور', lang)}</span>
            </div>
          ) : (
            <div className="bg-white/10 border border-white/20 rounded-2xl p-4 sm:p-5 backdrop-blur-md text-start shrink-0 w-full md:w-auto">
              <div className="text-xs text-indigo-200 font-semibold mb-0.5">{tr(adConfig.rateBadgeLabel, lang)}</div>
              <div className="text-xl sm:text-2xl font-black text-amber-300 font-mono">
                {monthlyRate} {currencySymbol} <span className="text-xs text-indigo-200 font-normal">/ {tr('شهر', lang)}</span>
              </div>
              <div className="text-[10px] text-amber-200/90 font-medium mt-1 flex items-center gap-1">
                <Lock className="w-3 h-3 text-amber-300 inline shrink-0" />
                <span>{tr(adConfig.rateAuthorityNote, lang)}</span>
              </div>
            </div>
          )}

          {/* Prominent Header Action: View Ad Campaign Button */}
          {(activeCampaign || tenantRequests.length > 0) && (
            <button
              type="button"
              onClick={() => openCampaignPreview(tenantRequests[0] || null)}
              className="px-5 py-3 rounded-2xl bg-gradient-to-r from-amber-500 to-amber-600 hover:from-amber-600 hover:to-amber-700 text-white font-black text-xs sm:text-sm shadow-xl flex items-center justify-center gap-2 transition-all cursor-pointer border border-amber-300/50 shrink-0 hover:scale-[1.02]"
            >
              <Eye className="w-4 h-4 text-amber-100" />
              <span>{tr(adConfig.headerPreviewButtonText, lang)}</span>
            </button>
          )}
        </div>
      </div>

      {/* Notice If Approved Request Exists */}
      {approvedRequest && (
        <div className="p-5 rounded-2xl bg-emerald-50 border-2 border-emerald-300 flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4 shadow-sm animate-fade-in">
          <div className="flex items-start gap-3">
            <CheckCircle2 className="w-6 h-6 text-emerald-600 shrink-0 mt-0.5" />
            <div>
              <div className="flex items-center gap-2">
                <h4 className="font-bold text-emerald-900 text-sm">{tr('تمت الموافقة على الحملة الإعلانية وتفعيل الظهور بنجاح', lang)}</h4>
                <span className="px-2.5 py-0.5 rounded-full bg-emerald-200 text-emerald-900 text-[10px] font-black">{tr('معتمد ونشط', lang)}</span>
              </div>
              <p className="text-xs text-emerald-800 mt-1 leading-relaxed">
                {tr('تم اعتماد وتدشين حملتكم الإعلانية بنجاح:', lang)} <strong>«{approvedRequest.campaignTitle}»</strong>. {tr('تظهر جمعيتكم الآن في مقدمة الجمعيات في الصفحة الأولى بقسم تبرع وشارك في مشاريع التنمية.', lang)}
              </p>
              <div className="text-[11px] text-emerald-700/80 mt-1 font-mono">
                {tr('الفترة النشطة:', lang)} {approvedRequest.startDate ? formatLocalizedDate(approvedRequest.startDate, lang) : '—'} — {approvedRequest.endDate ? formatLocalizedDate(approvedRequest.endDate, lang) : '—'}
              </div>
            </div>
          </div>
          <div className="flex items-center gap-2 shrink-0 flex-wrap">
            <button
              type="button"
              onClick={() => openCampaignPreview(approvedRequest)}
              className="px-4 py-2.5 rounded-xl bg-amber-500 hover:bg-amber-600 text-white font-black text-xs shrink-0 flex items-center gap-1.5 shadow transition-all cursor-pointer"
            >
              <Eye className="w-4 h-4" />
              <span>{tr('مشاهدة الحملة الإعلانية', lang)}</span>
            </button>
            {onNavigateToPublicDonations && (
              <button
                type="button"
                onClick={onNavigateToPublicDonations}
                className="px-4 py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white font-bold text-xs shrink-0 flex items-center gap-1.5 shadow transition-all cursor-pointer"
              >
                <ExternalLink className="w-3.5 h-3.5" />
                <span>{tr('معاينة بالصفحة الأولى', lang)}</span>
              </button>
            )}
          </div>
        </div>
      )}

      {/* Notice If Correction Requested */}
      {correctionRequestedRequest && (
        <div className="p-5 rounded-2xl bg-amber-50 border-2 border-amber-300 flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4 shadow-sm animate-fade-in">
          <div className="flex items-start gap-3">
            <AlertCircle className="w-6 h-6 text-amber-600 shrink-0 mt-0.5" />
            <div>
              <div className="flex items-center gap-2">
                <h4 className="font-bold text-amber-900 text-sm">{tr('ملاحظة من الإدارة العامة: مطلوب استكمال أو تصحيح بيانات الحملة', lang)}</h4>
                <span className="px-2 py-0.5 rounded-full bg-amber-200 text-amber-900 text-[10px] font-bold">{tr('تتطلب تدخلك', lang)}</span>
              </div>
              <p className="text-xs text-amber-800 mt-1 leading-relaxed bg-amber-100/70 p-2.5 rounded-xl border border-amber-200/60 font-medium">
                "{correctionRequestedRequest.correctionNotes || tr('يرجى مراجعة وتحديث تفاصيل الحملة الإعلانية وإعادة إرسالها.', lang)}"
              </p>
            </div>
          </div>
          <div className="flex items-center gap-2 shrink-0 flex-wrap">
            <button
              type="button"
              onClick={() => openCampaignPreview(correctionRequestedRequest)}
              className="px-3.5 py-2.5 rounded-xl bg-slate-800 hover:bg-slate-900 text-white font-bold text-xs shrink-0 flex items-center gap-1.5 shadow-sm transition-all cursor-pointer"
            >
              <Eye className="w-3.5 h-3.5 text-amber-400" />
              <span>{tr('مشاهدة الحملة الإعلانية', lang)}</span>
            </button>
            <button
              type="button"
              onClick={() => openCorrectionModal(correctionRequestedRequest)}
              className="px-4 py-2.5 rounded-xl bg-amber-600 hover:bg-amber-700 text-white font-bold text-xs shrink-0 flex items-center gap-1.5 shadow transition-all cursor-pointer"
            >
              <Edit3 className="w-3.5 h-3.5" />
              <span>{tr('تعديل البيانات وإعادة الإرسال', lang)}</span>
            </button>
          </div>
        </div>
      )}

      {/* Notice If Request Rejected */}
      {rejectedRequest && !activeCampaign && (
        <div className="p-5 rounded-2xl bg-rose-50 border border-rose-200 flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4 animate-fade-in">
          <div className="flex items-start gap-3">
            <XCircle className="w-6 h-6 text-rose-600 shrink-0 mt-0.5" />
            <div>
              <h4 className="font-bold text-rose-900 text-sm">{tr('تم رفض طلب تدشين الحملة الإعلانية', lang)}</h4>
              <p className="text-xs text-rose-700 mt-1 leading-relaxed bg-rose-100/60 p-2 rounded-lg border border-rose-200/50">
                <strong>{tr('سبب الرفض:', lang)}</strong> {rejectedRequest.rejectionReason || tr('تعذر اعتماد الطلب بالصيغة الحالية.', lang)}
              </p>
            </div>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => openCampaignPreview(rejectedRequest)}
              className="px-3.5 py-2 rounded-xl bg-slate-800 hover:bg-slate-900 text-white font-bold text-xs shrink-0 flex items-center gap-1.5 shadow-sm transition-all cursor-pointer"
            >
              <Eye className="w-3.5 h-3.5 text-amber-400" />
              <span>{tr('مشاهدة الحملة', lang)}</span>
            </button>
            <span className="px-3 py-1 rounded-xl bg-rose-200 text-rose-900 font-bold text-xs shrink-0">
              {tr('مرفوض من الإدارة', lang)}
            </span>
          </div>
        </div>
      )}

      {/* Notice If Pending Review Exists */}
      {pendingReviewRequest && !correctionRequestedRequest && (
        <div className="p-5 rounded-2xl bg-sky-50 border border-sky-200 flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4 animate-fade-in">
          <div className="flex items-start gap-3">
            <Clock className="w-6 h-6 text-sky-600 shrink-0 mt-0.5 animate-pulse" />
            <div>
              <h4 className="font-bold text-sky-900 text-sm">{tr('طلب تدشين الحملة الإعلانية قيد المراجعة والتدقيق', lang)}</h4>
              <p className="text-xs text-sky-700 mt-0.5 leading-relaxed">
                {tr('تم استلام طلبكم بنجاح بمبلغ', lang)} <strong>{pendingReviewRequest.amount} {pendingReviewRequest.currency}</strong> ({tr('حملة:', lang)} <strong>{pendingReviewRequest.campaignTitle}</strong>).
                {' '}{tr('تقوم الإدارة العامة حالياً بالتحقق من وصل الدفع واعتماد ترتيب ظهور جمعيتكم في الصفحة الأولى.', lang)}
              </p>
            </div>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => openCampaignPreview(pendingReviewRequest)}
              className="px-4 py-2.5 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white font-bold text-xs shrink-0 flex items-center gap-1.5 shadow transition-all cursor-pointer"
            >
              <Eye className="w-4 h-4 text-amber-300" />
              <span>{tr('مشاهدة الحملة الإعلانية', lang)}</span>
            </button>
            <span className="px-3 py-1.5 rounded-xl bg-sky-200 text-sky-900 font-bold text-xs shrink-0 border border-sky-300 flex items-center gap-1">
              <Clock className="w-3.5 h-3.5 animate-spin" /> {tr('قيد المراجعة الإدارية', lang)}
            </span>
          </div>
        </div>
      )}

      {/* Notice If Pending Payment Exists */}
      {pendingPayment && !pendingReviewRequest && !correctionRequestedRequest && (
        <div className="p-5 rounded-2xl bg-amber-50 border border-amber-200 flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4">
          <div className="flex items-start gap-3">
            <Clock className="w-6 h-6 text-amber-600 shrink-0 mt-0.5" />
            <div>
              <h4 className="font-bold text-amber-900 text-sm">{tr('لديك طلب إعلان مسجل قيد مراجعة الدفع', lang)}</h4>
              <p className="text-xs text-amber-700 mt-0.5 leading-relaxed">
                {tr('تم إرسال تفاصيل الدفع بمبلغ', lang)} <strong>{pendingPayment.amount} {pendingPayment.currency}</strong> ({tr('مرجع:', lang)} <code className="font-mono bg-amber-100 px-1 py-0.5 rounded text-amber-900">{pendingPayment.transactionReference}</code>).
                {' '}{tr('تقوم الإدارة العامة بالتحقق من وصل الدفع وتفعيل ظهور الجمعية فوراً.', lang)}
              </p>
            </div>
          </div>
          <span className="px-3 py-1.5 rounded-xl bg-amber-200/80 text-amber-900 font-bold text-xs shrink-0 border border-amber-300">
            {tr('قيد التحقق', lang)}
          </span>
        </div>
      )}

      {/* Main Form & Configuration Grid */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        
        {/* Left/Main Column: Campaign Builder */}
        <div className="lg:col-span-8 space-y-6">
          
          <div className="bg-white rounded-3xl p-6 sm:p-8 shadow-sm border border-slate-200/80 space-y-6">
            
            <div className="border-b border-slate-100 pb-4 flex items-center justify-between">
              <div>
                <h2 className="text-lg font-bold text-slate-900 flex items-center gap-2">
                  <CalendarDays className="w-5 h-5 text-indigo-600" />
                  {tr(adConfig.formSectionTitle, lang)}
                </h2>
                <p className="text-xs text-slate-500 mt-0.5">
                  {tr(adConfig.formSectionSubtitle, lang)}
                </p>
              </div>
              <span className="text-xs font-semibold px-2.5 py-1 rounded-full bg-indigo-50 text-indigo-700 border border-indigo-200">
                {tr(adConfig.minDurationBadge, lang)}
              </span>
            </div>

            {/* Campaign Title Input */}
            <div className="space-y-1.5">
              <label className="block text-xs font-bold text-slate-700 flex items-center justify-between">
                <span>{tr(adConfig.campaignTitleLabel, lang)}</span>
                <span className="text-xs font-normal text-slate-400">{tr(adConfig.campaignTitleHint, lang)}</span>
              </label>
              <input
                type="text"
                value={campaignTitle}
                onChange={(e) => setCampaignTitle(e.target.value)}
                placeholder={tr(adConfig.campaignTitlePlaceholder, lang)}
                className="w-full px-4 py-3 rounded-xl border border-slate-300 focus:ring-2 focus:ring-indigo-500 focus:outline-none text-sm font-medium text-slate-800"
              />
            </div>

            {/* Quick Duration Buttons (Months Only) */}
            <div className="space-y-2">
              <label className="block text-xs font-bold text-slate-700 flex items-center gap-1.5">
                <Clock className="w-3.5 h-3.5 text-indigo-600" />
                <span>{tr('اختر مدة الإعلان بالشهور:', lang)}</span>
              </label>
              <div className="grid grid-cols-2 sm:grid-cols-5 gap-2.5">
                {[
                  { months: 1, label: tr('شهر واحد', lang), badge: tr('1 شهر', lang) },
                  { months: 2, label: tr('شهران', lang), badge: tr('2 أشهر', lang) },
                  { months: 3, label: tr('3 أشهر', lang), badge: tr('فصل كامل', lang) },
                  { months: 6, label: tr('6 أشهر', lang), badge: tr('نصف سنة', lang) },
                  { months: 12, label: tr('سنة كاملة', lang), badge: tr('12 شهراً', lang) },
                ].map((item) => {
                  const isSelected = monthsCount === item.months;
                  return (
                    <button
                      key={item.months}
                      type="button"
                      onClick={() => handleQuickMonthsSelect(item.months)}
                      className={`p-3 rounded-2xl border text-center transition-all flex flex-col items-center justify-center gap-1 ${
                        isSelected
                          ? 'border-indigo-600 bg-indigo-50/90 text-indigo-900 ring-2 ring-indigo-500/30 shadow-sm'
                          : 'border-slate-200 hover:border-indigo-300 hover:bg-slate-50 text-slate-700'
                      }`}
                    >
                      <span className="text-xs font-bold">{item.label}</span>
                      <span className={`text-[10px] px-2 py-0.5 rounded-full font-medium ${
                        isSelected ? 'bg-indigo-600 text-white' : 'bg-slate-100 text-slate-500'
                      }`}>
                        {item.badge}
                      </span>
                    </button>
                  );
                })}
              </div>
            </div>

            {/* Custom Date Pickers */}
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 pt-2">
              
              {/* Start Date */}
              <div className="space-y-1.5">
                <label className="block text-xs font-bold text-slate-700 flex items-center gap-1.5">
                  <Calendar className="w-3.5 h-3.5 text-slate-500" />
                  <span>{tr('تاريخ بداية الحملة الإعلانية:', lang)}</span>
                </label>
                <input
                  type="date"
                  value={startDate}
                  min={todayStr}
                  onChange={(e) => handleStartDateChange(e.target.value)}
                  className="w-full px-4 py-3 rounded-xl border border-slate-300 focus:ring-2 focus:ring-indigo-500 focus:outline-none text-sm font-mono text-slate-800"
                />
              </div>

              {/* End Date */}
              <div className="space-y-1.5">
                <label className="block text-xs font-bold text-slate-700 flex items-center gap-1.5">
                  <Calendar className="w-3.5 h-3.5 text-slate-500" />
                  <span>{tr('تاريخ نهاية الحملة الإعلانية:', lang)}</span>
                </label>
                <input
                  type="date"
                  value={endDate}
                  min={startDate || todayStr}
                  onChange={(e) => handleEndDateChange(e.target.value)}
                  className="w-full px-4 py-3 rounded-xl border border-slate-300 focus:ring-2 focus:ring-indigo-500 focus:outline-none text-sm font-mono text-slate-800"
                />
              </div>

            </div>

            {/* Date Validation Error */}
            {dateError && (
              <div className="p-4 rounded-2xl bg-rose-50 border border-rose-200 text-rose-800 text-xs flex items-start gap-2.5 animate-fade-in">
                <AlertCircle className="w-4 h-4 text-rose-600 shrink-0 mt-0.5" />
                <div>
                  <p className="font-bold">{tr('تنبيه بشأن مدة الإعلان:', lang)}</p>
                  <p className="mt-0.5">{dateError}</p>
                </div>
              </div>
            )}

            {/* Rule Clarification Box */}
            <div className="p-4 rounded-2xl bg-slate-50 border border-slate-200 text-slate-600 text-xs flex items-start gap-3">
              <Info className="w-4 h-4 text-indigo-600 shrink-0 mt-0.5" />
              <div className="leading-relaxed space-y-1">
                <p className="font-bold text-slate-800">{tr(adConfig.rulesHeading, lang)}</p>
                {adConfig.rulesItems.map((ruleText, idx) => (
                  <p key={idx}>
                    • {tr(ruleText, lang)}
                  </p>
                ))}
              </div>
            </div>

          </div>

          {/* Previous Ad Campaigns & Requests History */}
          <div className="bg-white rounded-3xl p-6 sm:p-8 shadow-sm border border-slate-200/80 space-y-4">
            <div className="flex items-center justify-between">
              <h3 className="text-base font-bold text-slate-900 flex items-center gap-2">
                <Receipt className="w-4 h-4 text-indigo-600" />
                {tr(adConfig.historyHeading, lang)}
              </h3>
              <span className="text-xs text-slate-500 font-medium">
                {tenantRequests.length} {tr('طلب / طلبات', lang)}
              </span>
            </div>

            {tenantRequests.length === 0 && tenantPayments.length === 0 ? (
              <div className="text-center py-8 text-slate-400 text-xs">
                {tr(adConfig.historyEmptyText, lang)}
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-start text-xs">
                  <thead>
                    <tr className="border-b border-slate-100 text-slate-400 font-semibold">
                      <th className="pb-3 pe-2">{tr('الحملة', lang)}</th>
                      <th className="pb-3 px-2">{tr('المدة', lang)}</th>
                      <th className="pb-3 px-2">{tr('الفترة', lang)}</th>
                      <th className="pb-3 px-2">{tr('المبلغ', lang)}</th>
                      <th className="pb-3 px-2">{tr('حالة الطلب', lang)}</th>
                      <th className="pb-3 ps-2 text-center">{tr('إجراءات', lang)}</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 text-slate-700">
                    {tenantRequests.map((req) => {
                      const isApproved = req.status === 'approved';
                      const isUnderReview = req.status === 'under_review' || req.status === 'paid_pending_review';
                      const isCorrection = req.status === 'correction_requested';
                      const isRejected = req.status === 'rejected';
                      const isPendingPay = req.status === 'pending_payment';

                      return (
                        <tr key={req.id} className="hover:bg-slate-50 transition-colors">
                          <td className="py-3 pe-2">
                            <div className="flex items-center gap-2">
                              {tenant.logoUrl ? (
                                <img
                                  src={tenant.logoUrl}
                                  alt=""
                                  className="w-8 h-8 rounded-lg object-cover border border-slate-200 shrink-0"
                                />
                              ) : (
                                <div className="w-8 h-8 rounded-lg bg-indigo-50 flex items-center justify-center text-indigo-500 shrink-0">
                                  <Megaphone className="w-4 h-4" />
                                </div>
                              )}
                              <div className="min-w-0">
                                <div className="font-bold text-slate-900 truncate max-w-[160px]">
                                  {req.campaignTitle}
                                </div>
                                <div className="text-[10px] text-slate-400 font-mono" dir="ltr">
                                  {req.id.slice(-8)}
                                </div>
                              </div>
                            </div>
                          </td>
                          <td className="py-3 px-2 font-medium">
                            {req.monthsCount} {tr('شهر / أشهر', lang)}
                          </td>
                          <td className="py-3 px-2 text-[11px] text-slate-500 font-mono">
                            {req.startDate ? formatLocalizedDate(req.startDate, lang) : '-'} — {req.endDate ? formatLocalizedDate(req.endDate, lang) : '-'}
                          </td>
                          <td className="py-3 px-2 font-mono font-bold text-emerald-700">
                            {req.amount} {req.currency}
                          </td>
                          <td className="py-3 px-2">
                            {isApproved && (
                              <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full bg-emerald-100 text-emerald-800 font-bold text-[10px]">
                                <Check className="w-3 h-3" /> {tr('معتمد ونشط', lang)}
                              </span>
                            )}
                            {isUnderReview && (
                              <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full bg-sky-100 text-sky-800 font-bold text-[10px]">
                                <Clock className="w-3 h-3 animate-spin" /> {tr('قيد المراجعة', lang)}
                              </span>
                            )}
                            {isCorrection && (
                              <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full bg-amber-100 text-amber-900 font-bold text-[10px]">
                                <AlertCircle className="w-3 h-3" /> {tr('مطلوب تصحيح', lang)}
                              </span>
                            )}
                            {isRejected && (
                              <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full bg-rose-100 text-rose-800 font-bold text-[10px]">
                                <XCircle className="w-3 h-3" /> {tr('مرفوض', lang)}
                              </span>
                            )}
                            {isPendingPay && (
                              <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full bg-slate-100 text-slate-700 font-bold text-[10px]">
                                <CreditCard className="w-3 h-3" /> {tr('بانتظار الدفع', lang)}
                              </span>
                            )}
                          </td>
                          <td className="py-3 ps-2 text-center">
                            <div className="flex items-center justify-center gap-1.5 flex-wrap">
                              <button
                                type="button"
                                onClick={() => openCampaignPreview(req)}
                                className="px-2.5 py-1 rounded-lg bg-indigo-50 hover:bg-indigo-100 text-indigo-700 font-bold text-[11px] transition-colors flex items-center gap-1 cursor-pointer"
                                title={tr('مشاهدة الحملة الإعلانية', lang)}
                              >
                                <Eye className="w-3 h-3" />
                                <span>{tr('مشاهدة', lang)}</span>
                              </button>
                              {isCorrection && (
                                <button
                                  type="button"
                                  onClick={() => openCorrectionModal(req)}
                                  className="px-2.5 py-1 rounded-lg bg-amber-600 hover:bg-amber-700 text-white font-bold text-[11px] transition-colors cursor-pointer"
                                >
                                  {tr('استكمال', lang)}
                                </button>
                              )}
                              {isPendingPay && (
                                <button
                                  type="button"
                                  onClick={handleProceedToPayment}
                                  className="px-2.5 py-1 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white font-bold text-[11px] transition-colors cursor-pointer"
                                >
                                  {tr('دفع', lang)}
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

        </div>

        {/* Right Column: Pricing Summary & Call to Action */}
        <div className="lg:col-span-4 space-y-6">
          
          {/* Price Breakdown Card */}
          <div className="bg-white rounded-3xl p-6 sm:p-7 shadow-md border border-indigo-100 space-y-6 sticky top-6">
            
            <div className="flex items-center justify-between border-b border-slate-100 pb-4">
              <h3 className="font-bold text-slate-900 text-base flex items-center gap-2">
                <Coins className="w-5 h-5 text-amber-500" />
                {tr(adConfig.costSummaryTitle, lang)}
              </h3>
              <span className="text-[11px] font-bold px-2 py-0.5 rounded-md bg-amber-100 text-amber-800">
                {tr(adConfig.officialRateBadge, lang)}
              </span>
            </div>

            <div className="space-y-3 text-xs">
              
              <div className="flex items-center justify-between text-slate-600">
                <span>{tr('سعر الإعلان للشهر الواحد:', lang)}</span>
                <span className="font-mono font-bold text-slate-900">{monthlyRate} {currencySymbol}</span>
              </div>

              <div className="flex items-center justify-between text-slate-600">
                <span>{tr('المدة المختارة:', lang)}</span>
                <span className="font-bold text-indigo-700 bg-indigo-50 px-2 py-0.5 rounded">
                  {monthsCount} {monthsCount === 1 ? tr('شهر واحد', lang) : monthsCount === 2 ? tr('شهران', lang) : tr('أشهر', lang)}
                </span>
              </div>

              <div className="flex items-center justify-between text-slate-600">
                <span>{tr('تاريخ البداية:', lang)}</span>
                <span className="font-mono text-slate-700">{startDate}</span>
              </div>

              <div className="flex items-center justify-between text-slate-600">
                <span>{tr('تاريخ النهاية:', lang)}</span>
                <span className="font-mono text-slate-700">{endDate}</span>
              </div>

              <div className="pt-3 border-t border-slate-100 flex items-center justify-between">
                <span className="text-sm font-bold text-slate-900">{tr('التكلفة الإجمالية المستحقة:', lang)}</span>
                <div className="text-end">
                  <span className="text-2xl font-black text-emerald-600 font-mono">
                    {totalCost.toLocaleString()}
                  </span>
                  <span className="text-xs font-bold text-slate-600 ms-1">{currencyCode}</span>
                </div>
              </div>

            </div>

            {/* Key Benefits List */}
            <div className="p-4 rounded-2xl bg-indigo-50/60 border border-indigo-100/80 space-y-2 text-xs text-indigo-950">
              <div className="font-bold text-indigo-900 flex items-center gap-1.5 mb-1">
                <Sparkles className="w-4 h-4 text-indigo-600" />
                <span>{tr(adConfig.benefitsHeading, lang)}</span>
              </div>
              {adConfig.benefitsList.map((benefitText, idx) => (
                <p key={idx} className="flex items-start gap-1.5 text-indigo-800">
                  <Check className="w-3.5 h-3.5 text-emerald-600 shrink-0 mt-0.5" />
                  <span>{tr(benefitText, lang)}</span>
                </p>
              ))}
            </div>

            {/* Action Buttons */}
            <div className="space-y-2.5 pt-2">
              {/* Primary: Proceed to payment & deployment */}
              <button
                type="button"
                onClick={handleProceedToPayment}
                disabled={!!dateError || !!pendingPayment}
                className="w-full py-3.5 px-4 rounded-2xl bg-gradient-to-l from-indigo-600 via-indigo-700 to-indigo-800 hover:from-indigo-700 hover:to-indigo-900 text-white font-bold text-sm shadow-md hover:shadow-lg transition-all flex items-center justify-center gap-2 disabled:opacity-50 disabled:cursor-not-allowed cursor-pointer"
              >
                <CreditCard className="w-4 h-4" />
                <span>{tr(adConfig.primaryCtaText, lang)}</span>
              </button>

              {/* View Ad Campaign Modal Button */}
              <button
                type="button"
                onClick={() => openCampaignPreview(tenantRequests[0] || null)}
                className="w-full py-3 px-4 rounded-2xl bg-amber-50 hover:bg-amber-100 text-amber-900 border border-amber-300 font-black text-xs sm:text-sm shadow-xs transition-all flex items-center justify-center gap-2 cursor-pointer"
              >
                <Eye className="w-4 h-4 text-amber-600" />
                <span>{tr(adConfig.previewButtonText, lang)}</span>
              </button>

              {/* Save Campaign Draft */}
              <button
                type="button"
                onClick={handleSaveCampaignDraft}
                disabled={isSavingDraft || !!dateError}
                className="w-full py-2.5 px-3 rounded-xl border border-indigo-200 hover:bg-indigo-50/70 text-indigo-700 font-bold text-xs transition-colors flex items-center justify-center gap-1.5 cursor-pointer disabled:opacity-50"
              >
                {isSavingDraft ? (
                  <>
                    <RefreshCw className="w-3.5 h-3.5 animate-spin" />
                    <span>{tr('جارٍ حفظ بيانات الحملة...', lang)}</span>
                  </>
                ) : saveDraftSuccess ? (
                  <>
                    <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600" />
                    <span className="text-emerald-700">{tr('تم حفظ الحملة بنجاح في قاعدة البيانات', lang)}</span>
                  </>
                ) : (
                  <>
                    <Receipt className="w-3.5 h-3.5 text-indigo-600" />
                    <span>{tr(adConfig.saveDraftButtonText, lang)}</span>
                  </>
                )}
              </button>

              {onNavigateToPublicDonations && (
                <button
                  type="button"
                  onClick={onNavigateToPublicDonations}
                  className="w-full py-2.5 px-3 rounded-xl border border-slate-200 hover:bg-slate-50 text-slate-600 font-semibold text-xs transition-colors flex items-center justify-center gap-1.5"
                >
                  <Eye className="w-3.5 h-3.5 text-slate-500" />
                  <span>{tr(adConfig.publicDonationsPreviewButtonText, lang)}</span>
                </button>
              )}
            </div>

          </div>

        </div>

      </div>

      {/* Payment Method Modal with ad_campaign mode */}
      <PaymentMethodModal
        isOpen={isPaymentModalOpen}
        onClose={() => {
          saveModalOpenFlag(adPaymentModalFlagKey, false);
          setIsPaymentModalOpen(false);
          setSelectedPaymentMethodForModal(null);
        }}
        tenant={tenant}
        onPaymentSubmitted={handlePaymentCompleted}
        mode="ad_campaign"
        initialMethod={selectedPaymentMethodForModal}
        customAmount={totalCost}
        customCurrency={currencyCode}
        adCampaignData={{
          requestId: reusableDraftReq?.id,
          startDate,
          endDate,
          monthsCount,
          campaignTitle: campaignTitle.trim() || `${tr('إعلان مشاريع', lang)} ${assocName}`,
        }}
      />

      {/* Correction & Details Modal */}
      {correctionModalReq && (
        <div className="fixed inset-0 z-50 bg-slate-900/70 backdrop-blur-sm flex items-center justify-center p-4 overflow-y-auto">
          <div className="bg-white rounded-3xl max-w-lg w-full p-6 sm:p-8 shadow-2xl border border-slate-200 text-slate-800 space-y-6 relative my-8 animate-fade-in" dir={isRtl ? 'rtl' : 'ltr'}>
            
            <div className="flex items-center justify-between border-b border-slate-100 pb-4">
              <div className="flex items-center gap-2.5">
                <div className="w-9 h-9 rounded-xl bg-amber-100 flex items-center justify-center text-amber-700">
                  <Edit3 className="w-5 h-5" />
                </div>
                <div>
                  <h3 className="font-bold text-base text-slate-900">{tr('استكمال وتصحيح بيانات الحملة الإعلانية', lang)}</h3>
                  <p className="text-xs text-slate-500">{tr('طلب رقم:', lang)} <span dir="ltr">{correctionModalReq.id.slice(-8)}</span></p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setCorrectionModalReq(null)}
                className="w-8 h-8 rounded-full bg-slate-100 hover:bg-slate-200 text-slate-500 flex items-center justify-center text-sm font-bold transition-colors"
              >
                ✕
              </button>
            </div>

            {/* Admin notes box */}
            {correctionModalReq.correctionNotes && (
              <div className="p-4 rounded-2xl bg-amber-50 border border-amber-200 text-xs text-amber-900 space-y-1">
                <div className="font-bold flex items-center gap-1.5 text-amber-800">
                  <AlertCircle className="w-4 h-4 text-amber-600" />
                  <span>{tr('ملاحظات ومطالب الإدارة العامة:', lang)}</span>
                </div>
                <p className="leading-relaxed bg-white/80 p-2.5 rounded-xl border border-amber-200/60 font-medium">
                  {correctionModalReq.correctionNotes}
                </p>
              </div>
            )}

            {/* Form Fields */}
            <div className="space-y-4 text-xs">
              
              <div className="space-y-1.5">
                <label className="block font-bold text-slate-700">{tr('عنوان الحملة الإعلانية:', lang)}</label>
                <input
                  type="text"
                  value={correctedTitle}
                  onChange={(e) => setCorrectedTitle(e.target.value)}
                  className="w-full px-3.5 py-2.5 rounded-xl border border-slate-300 focus:ring-2 focus:ring-indigo-500 text-xs text-slate-800 font-medium"
                />
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div className="space-y-1.5">
                  <label className="block font-bold text-slate-700">{tr('تاريخ البداية:', lang)}</label>
                  <input
                    type="date"
                    value={correctedStart}
                    onChange={(e) => setCorrectedStart(e.target.value)}
                    className="w-full px-3 py-2 rounded-xl border border-slate-300 focus:ring-2 focus:ring-indigo-500 text-xs font-mono"
                  />
                </div>
                <div className="space-y-1.5">
                  <label className="block font-bold text-slate-700">{tr('تاريخ النهاية:', lang)}</label>
                  <input
                    type="date"
                    value={correctedEnd}
                    onChange={(e) => setCorrectedEnd(e.target.value)}
                    className="w-full px-3 py-2 rounded-xl border border-slate-300 focus:ring-2 focus:ring-indigo-500 text-xs font-mono"
                  />
                </div>
              </div>

            </div>

            {/* Modal Actions */}
            <div className="pt-3 border-t border-slate-100 flex items-center justify-end gap-3">
              <button
                type="button"
                onClick={() => setCorrectionModalReq(null)}
                className="px-4 py-2.5 rounded-xl border border-slate-200 hover:bg-slate-100 text-slate-600 font-bold text-xs transition-colors"
              >
                {tr('إلغاء', lang)}
              </button>
              <button
                type="button"
                onClick={handleSaveAndResubmitCorrection}
                disabled={isSubmittingCorrection}
                className="px-5 py-2.5 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white font-bold text-xs shadow-md transition-all flex items-center gap-1.5 disabled:opacity-50 cursor-pointer"
              >
                {isSubmittingCorrection ? (
                  <>
                    <RefreshCw className="w-3.5 h-3.5 animate-spin" />
                    <span>{tr('جارٍ الإرسال...', lang)}</span>
                  </>
                ) : (
                  <>
                    <Send className="w-3.5 h-3.5" />
                    <span>{tr('حفظ وإعادة الإرسال للإدارة', lang)}</span>
                  </>
                )}
              </button>
            </div>

          </div>
        </div>
      )}

      {/* Ad Campaign Preview Modal */}
      <AdCampaignPreviewModal
        isOpen={isPreviewModalOpen}
        onClose={() => setIsPreviewModalOpen(false)}
        tenant={tenant}
        campaignRequest={previewTargetReq}
        activeCampaign={activeCampaign}
      />

    </div>
  );
};
