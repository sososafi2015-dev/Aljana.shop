import React, { useState, useEffect } from 'react';
import {
  Megaphone,
  Coins,
  DollarSign,
  Save,
  X,
  RotateCcw,
  CheckCircle2,
  AlertCircle,
  RefreshCw,
  ShieldCheck,
  Lock,
  Sparkles,
  FileText,
  Plus,
  Trash2,
  Eye,
  CreditCard,
  History,
  Globe,
  Check,
  ArrowRight,
  Type,
  Sliders,
} from 'lucide-react';
import type {
  AdPromotionConfig,
  AdPromotionAuditLogEntry,
  MasterAdminSession,
  PlatformPaymentSettings,
} from '../types';
import {
  DEFAULT_AD_PROMOTION_CONFIG,
  getAdPromotionConfigSync,
  fetchAdPromotionConfigFromServer,
  saveAdPromotionConfigPermanent,
  resetAdPromotionConfigPermanent,
  fetchAdPromotionAuditLogs,
  sanitizeAdPromotionConfig,
} from '../adPromotionConfigStorage';
import {
  getPlatformPaymentSettings,
  getAdCreationFeeForCountry,
} from '../paymentStorage';

interface PlatformAdPromotionEditorProps {
  onShowToast: (message: string, type: 'success' | 'error' | 'info') => void;
  onBack: () => void;
  isSuperAdmin: boolean;
  currentAdminSession?: MasterAdminSession | null;
  adminName?: string;
}

const PRESET_AMOUNTS_MAD = [99, 149, 199, 249, 299, 349, 399, 499];

export const PlatformAdPromotionEditor: React.FC<PlatformAdPromotionEditorProps> = ({
  onShowToast,
  onBack,
  isSuperAdmin,
  currentAdminSession,
  adminName = 'المدير العام للمنصة',
}) => {
  const [savedConfig, setSavedConfig] = useState<AdPromotionConfig>(() =>
    getAdPromotionConfigSync()
  );
  const [draft, setDraft] = useState<AdPromotionConfig>(() =>
    getAdPromotionConfigSync()
  );
  const [isAutoCalcUsd, setIsAutoCalcUsd] = useState<boolean>(true);
  const [isLoading, setIsLoading] = useState<boolean>(true);
  const [isSaving, setIsSaving] = useState<boolean>(false);
  const [isResetting, setIsResetting] = useState<boolean>(false);
  const [saveBanner, setSaveBanner] = useState<string | null>(null);
  const [errorBanner, setErrorBanner] = useState<string | null>(null);
  const [auditLogs, setAuditLogs] = useState<AdPromotionAuditLogEntry[]>([]);
  const [activePreviewCountry, setActivePreviewCountry] = useState<string>('المغرب');

  useEffect(() => {
    let mounted = true;
    Promise.all([
      fetchAdPromotionConfigFromServer(),
      isSuperAdmin ? fetchAdPromotionAuditLogs(30) : Promise.resolve([]),
    ])
      .then(([fresh, logs]) => {
        if (!mounted) return;
        setSavedConfig(fresh);
        setDraft(fresh);
        if (Array.isArray(logs)) {
          setAuditLogs(logs);
        }
        setIsLoading(false);
      })
      .catch(() => {
        if (mounted) setIsLoading(false);
      });

    return () => {
      mounted = false;
    };
  }, [isSuperAdmin]);

  if (!isSuperAdmin) {
    return (
      <div
        className="p-8 bg-white rounded-3xl border border-rose-200 text-center space-y-4 shadow-sm"
        dir="rtl"
      >
        <div className="w-14 h-14 rounded-2xl bg-rose-50 text-rose-600 flex items-center justify-center mx-auto border border-rose-200">
          <Lock className="w-7 h-7" />
        </div>
        <h3 className="text-lg font-black text-slate-900">
          صلاحية حصرية للمدير العام للمنصة
        </h3>
        <p className="text-sm text-slate-600 max-w-md mx-auto leading-relaxed">
          عذراً، تعديل أسعار ونصوص وأزرار قسم «إنشاء إعلان وترويج الجمعية» متاح حصرياً للمدير العام للمنصة (Super Admin) فقط، ولا يُسمح لمديري الجمعيات أو المشرفين المساعدين أو الأعضاء أو الزوار بتعديله.
        </p>
        <button
          type="button"
          onClick={onBack}
          className="px-5 py-2.5 rounded-xl bg-slate-900 hover:bg-slate-800 text-white text-xs font-bold cursor-pointer"
        >
          العودة لقائمة أقسام الجمعيات
        </button>
      </div>
    );
  }

  const hasUnsavedChanges =
    JSON.stringify({ ...draft, updatedAt: '', version: 0 }) !==
    JSON.stringify({ ...savedConfig, updatedAt: '', version: 0 });

  const updateField = <K extends keyof AdPromotionConfig>(
    key: K,
    value: AdPromotionConfig[K]
  ) => {
    setSaveBanner(null);
    setErrorBanner(null);
    setDraft((prev) => ({ ...prev, [key]: value }));
  };

  const handleMadChange = (val: number) => {
    const cleanMad = Number.isFinite(val) ? Math.max(0, val) : 0;
    setSaveBanner(null);
    setErrorBanner(null);
    setDraft((prev) => {
      const rate = prev.exchangeRate || 9.95;
      const nextUsd = isAutoCalcUsd
        ? Math.max(1, Math.round(cleanMad / rate))
        : prev.adCreationFeeUsd;
      return {
        ...prev,
        adCreationFeeMad: cleanMad,
        adCreationFeeUsd: nextUsd,
      };
    });
  };

  const handleRateChange = (val: number) => {
    const rate = Number.isFinite(val) && val >= 0.1 ? val : 9.95;
    setSaveBanner(null);
    setErrorBanner(null);
    setDraft((prev) => ({
      ...prev,
      exchangeRate: rate,
      adCreationFeeUsd: isAutoCalcUsd
        ? Math.max(1, Math.round((prev.adCreationFeeMad || 1) / rate))
        : prev.adCreationFeeUsd,
    }));
  };

  const handleBenefitChange = (idx: number, value: string) => {
    const next = [...draft.benefitsList];
    next[idx] = value;
    updateField('benefitsList', next);
  };

  const handleAddBenefit = () => {
    if (draft.benefitsList.length >= 10) {
      onShowToast('الحد الأقصى هو 10 مميزات إعلانية.', 'info');
      return;
    }
    updateField('benefitsList', [...draft.benefitsList, 'ميزة ترويجية جديدة للجمعية']);
  };

  const handleRemoveBenefit = (idx: number) => {
    if (draft.benefitsList.length <= 1) {
      onShowToast('يجب الإبقاء على ميزة واحدة على الأقل.', 'info');
      return;
    }
    updateField(
      'benefitsList',
      draft.benefitsList.filter((_, i) => i !== idx)
    );
  };

  const handleRuleChange = (idx: number, value: string) => {
    const next = [...draft.rulesItems];
    next[idx] = value;
    updateField('rulesItems', next);
  };

  const handleAddRule = () => {
    if (draft.rulesItems.length >= 10) {
      onShowToast('الحد الأقصى هو 10 ضوابط.', 'info');
      return;
    }
    updateField('rulesItems', [...draft.rulesItems, 'ضابط أو شرط إضافي لمدة الإعلان']);
  };

  const handleRemoveRule = (idx: number) => {
    if (draft.rulesItems.length <= 1) {
      onShowToast('يجب الإبقاء على ضابط واحد على الأقل.', 'info');
      return;
    }
    updateField(
      'rulesItems',
      draft.rulesItems.filter((_, i) => i !== idx)
    );
  };

  const handleCancel = () => {
    setDraft(savedConfig);
    setSaveBanner(null);
    setErrorBanner(null);
    onBack();
  };

  const handleSave = async (e?: React.FormEvent) => {
    if (e) e.preventDefault();
    if (isSaving) return;

    setErrorBanner(null);
    setSaveBanner(null);

    if (!draft.adCreationFeeMad || Number(draft.adCreationFeeMad) <= 0) {
      const msg = 'يرجى إدخال سعر صحيح أكبر من صفر للإعلان الشهري.';
      setErrorBanner(msg);
      onShowToast(msg, 'error');
      return;
    }

    if (!draft.mainTitle.trim()) {
      const msg = 'العنوان الرئيسي للإعلان مطلوب ولا يمكن تركه فارغاً.';
      setErrorBanner(msg);
      onShowToast(msg, 'error');
      return;
    }

    if (!draft.primaryCtaText.trim()) {
      const msg = 'نص زر الإجراء الرئيسي (الدفع والتدشين) مطلوب.';
      setErrorBanner(msg);
      onShowToast(msg, 'error');
      return;
    }

    setIsSaving(true);
    try {
      const sanitizedDraft = sanitizeAdPromotionConfig(draft);
      const res = await saveAdPromotionConfigPermanent(
        sanitizedDraft,
        currentAdminSession,
        currentAdminSession?.fullName || adminName
      );

      if (!res.ok) {
        const errText = res.error || 'تعذر حفظ تعديلات الإعلان والترويج.';
        setErrorBanner(errText);
        onShowToast(errText, 'error');
        return;
      }

      setSavedConfig(res.config);
      setDraft(res.config);

      const logs = await fetchAdPromotionAuditLogs(30).catch(() => auditLogs);
      setAuditLogs(logs);

      const okMsg =
        'تم حفظ التعديلات بنجاح وتطبيق السعر والنصوص والأزرار الجديدة فوراً على جمعية النور وجميع الجمعيات!';
      setSaveBanner(okMsg);
      onShowToast(okMsg, 'success');
    } catch (err: any) {
      const errMsg = err?.message || 'حدث خطأ غير متوقع أثناء حفظ التعديلات.';
      setErrorBanner(errMsg);
      onShowToast(errMsg, 'error');
    } finally {
      setIsSaving(false);
    }
  };

  const handleResetDefaults = async () => {
    if (isResetting || isSaving) return;
    setIsResetting(true);
    setErrorBanner(null);
    setSaveBanner(null);
    try {
      const res = await resetAdPromotionConfigPermanent(currentAdminSession);
      if (!res.ok) {
        const msg = res.error || 'تعذر استعادة الإعدادات الافتراضية.';
        setErrorBanner(msg);
        onShowToast(msg, 'error');
        return;
      }
      setSavedConfig(res.config);
      setDraft(res.config);
      const logs = await fetchAdPromotionAuditLogs(30).catch(() => auditLogs);
      setAuditLogs(logs);
      const okMsg = 'تمت استعادة الإعدادات الافتراضية لقسم «إنشاء إعلان وترويج الجمعية» وتطبيقها بنجاح.';
      setSaveBanner(okMsg);
      onShowToast(okMsg, 'success');
    } catch (err: any) {
      const msg = err?.message || 'حدث خطأ أثناء استعادة الافتراضي.';
      setErrorBanner(msg);
      onShowToast(msg, 'error');
    } finally {
      setIsResetting(false);
    }
  };

  // Country preview calculation using current draft fee
  const basePs = getPlatformPaymentSettings();
  const previewPs: PlatformPaymentSettings = {
    ...basePs,
    adCreationFeeMad: draft.adCreationFeeMad || 199,
    adCreationFeeUsd: draft.adCreationFeeUsd || 20,
    exchangeRate: draft.exchangeRate || 9.95,
  };
  const previewFee = getAdCreationFeeForCountry(activePreviewCountry, previewPs);

  return (
    <div className="space-y-6 animate-fade-in text-slate-800" dir="rtl">
      {/* Top Navigation & Exclusive Auth Bar */}
      <div className="flex flex-col sm:flex-row items-start sm:items-center justify-between gap-3 bg-white p-4 sm:p-5 rounded-2xl border border-slate-200 shadow-xs">
        <div className="flex items-center gap-3 flex-wrap">
          <button
            type="button"
            id="back-to-sections-list-from-create-ad-btn"
            onClick={handleCancel}
            className="p-2.5 rounded-xl bg-slate-100 hover:bg-indigo-50 hover:text-indigo-700 text-slate-700 transition-all flex items-center gap-2 text-xs sm:text-sm font-bold cursor-pointer border border-slate-200 hover:border-indigo-200 shadow-xs"
          >
            <ArrowRight className="w-4 h-4 text-indigo-600" />
            <span>العودة لقائمة أقسام الجمعيات</span>
          </button>

          <div className="h-6 w-px bg-slate-200 hidden sm:block" />

          <div className="hidden sm:flex items-center gap-2 text-xs">
            <span className="text-slate-500 font-medium">الإدارة العامة للمنصة</span>
            <span className="text-slate-300">/</span>
            <span className="text-slate-600 font-semibold">أقسام الجمعيات</span>
            <span className="text-slate-300">/</span>
            <span className="text-indigo-700 font-bold flex items-center gap-1">
              <Megaphone className="w-3.5 h-3.5" />
              <span>إنشاء إعلان وترويج الجمعية</span>
            </span>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2 w-full sm:w-auto justify-between sm:justify-end">
          <span className="px-3 py-1 rounded-full text-xs font-black bg-amber-50 text-amber-800 border border-amber-200 flex items-center gap-1.5 shadow-xs">
            <ShieldCheck className="w-3.5 h-3.5 text-amber-600" />
            <span>صلاحية حصرية: المدير العام للمنصة</span>
          </span>

          <button
            type="button"
            id="top-cancel-ad-promotion-btn"
            onClick={handleCancel}
            disabled={isSaving}
            className="px-4 py-2 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-700 font-bold text-xs flex items-center gap-1.5 transition-colors cursor-pointer"
          >
            <X className="w-4 h-4" />
            <span>إلغاء</span>
          </button>

          <button
            type="button"
            id="top-save-ad-promotion-btn"
            onClick={() => handleSave()}
            disabled={isSaving || isLoading}
            className="px-5 py-2 rounded-xl bg-gradient-to-r from-indigo-600 to-emerald-600 hover:from-indigo-700 hover:to-emerald-700 text-white font-black text-xs sm:text-sm flex items-center gap-2 shadow-md transition-all cursor-pointer disabled:opacity-50"
          >
            {isSaving ? (
              <RefreshCw className="w-4 h-4 animate-spin" />
            ) : (
              <Save className="w-4 h-4" />
            )}
            <span>{isSaving ? 'جارٍ الحفظ...' : 'حفظ التعديلات'}</span>
          </button>
        </div>
      </div>

      {/* Section Banner */}
      <div className="relative overflow-hidden rounded-3xl bg-gradient-to-l from-indigo-900 via-indigo-800 to-slate-900 text-white p-6 sm:p-7 shadow-xl border border-indigo-700/40">
        <div className="relative z-10 flex flex-col md:flex-row md:items-center justify-between gap-4">
          <div className="space-y-2 max-w-2xl">
            <div className="inline-flex items-center gap-2 px-3 py-1 rounded-full bg-amber-400/20 border border-amber-300/30 text-amber-200 text-xs font-bold">
              <Sliders className="w-3.5 h-3.5 text-amber-300" />
              <span>تعديل إعدادات الإعلان والترويج</span>
            </div>
            <h2 className="text-xl sm:text-2xl font-black tracking-tight flex items-center gap-2.5">
              <Megaphone className="w-7 h-7 text-amber-400 shrink-0" />
              <span>إدارة وتخصيص قسم «إنشاء إعلان وترويج الجمعية»</span>
            </h2>
            <p className="text-xs sm:text-sm text-indigo-100/90 leading-relaxed">
              تُحفظ كافة التعديلات على السعر والعناوين والنصوص والأزرار بشكل دائم في قاعدة البيانات السحابية Firebase Firestore وتُعتمد تلقائياً في واجهة جمعية النور للتنمية والتضامن وجميع الجمعيات.
            </p>
          </div>

          <div className="bg-white/10 border border-white/20 rounded-2xl p-4 backdrop-blur-md shrink-0 text-start">
            <div className="text-[11px] text-indigo-200 font-semibold">السعر الشهري المعتمد حالياً</div>
            <div className="text-2xl font-black text-amber-300 font-mono mt-0.5">
              {draft.adCreationFeeMad} درهم <span className="text-xs font-normal text-indigo-100">/ شهر</span>
            </div>
            <div className="text-[11px] text-emerald-200 mt-1">
              الإصدار #{savedConfig.version} • آخر تحديث: {savedConfig.updatedBy}
            </div>
          </div>
        </div>
      </div>

      {/* Feedback Alerts */}
      {saveBanner && (
        <div className="p-4 rounded-2xl bg-emerald-50 border-2 border-emerald-400 text-emerald-950 flex items-center justify-between gap-3 shadow-sm animate-fade-in">
          <div className="flex items-center gap-2.5">
            <CheckCircle2 className="w-5 h-5 text-emerald-600 shrink-0" />
            <span className="text-xs sm:text-sm font-bold">{saveBanner}</span>
          </div>
          <button
            type="button"
            onClick={() => setSaveBanner(null)}
            className="text-emerald-700 hover:text-emerald-900 text-xs font-bold px-2 py-1 cursor-pointer"
          >
            إغلاق
          </button>
        </div>
      )}

      {errorBanner && (
        <div className="p-4 rounded-2xl bg-rose-50 border-2 border-rose-300 text-rose-900 flex items-center justify-between gap-3 shadow-sm">
          <div className="flex items-center gap-2.5">
            <AlertCircle className="w-5 h-5 text-rose-600 shrink-0" />
            <span className="text-xs sm:text-sm font-bold">{errorBanner}</span>
          </div>
          <button
            type="button"
            onClick={() => setErrorBanner(null)}
            className="text-rose-700 hover:text-rose-900 text-xs font-bold px-2 py-1 cursor-pointer"
          >
            إغلاق
          </button>
        </div>
      )}

      {isLoading ? (
        <div className="bg-white rounded-3xl p-10 border border-slate-200 text-center space-y-3">
          <RefreshCw className="w-7 h-7 text-indigo-600 animate-spin mx-auto" />
          <p className="text-sm font-bold text-slate-600">جارٍ تحميل إعدادات الإعلان والترويج...</p>
        </div>
      ) : (
        <form onSubmit={handleSave} className="space-y-6">
          {/* 1. AD PRICING (سعر الإعلان) */}
          <div className="bg-white rounded-3xl border border-slate-200 shadow-xs overflow-hidden">
            <div className="p-5 sm:p-6 border-b border-slate-100 bg-amber-50/40 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div className="flex items-center gap-2.5">
                <div className="w-10 h-10 rounded-xl bg-amber-100 text-amber-700 flex items-center justify-center">
                  <Coins className="w-5 h-5" />
                </div>
                <div>
                  <h3 className="text-base sm:text-lg font-black text-slate-900">
                    1. سعر الإعلان والترويج
                  </h3>
                  <p className="text-xs text-slate-500">
                    تحديد تكلفة الإعلان الترويجي الشهرية المعتمدة وحساب السعر الدولي تلقائياً.
                  </p>
                </div>
              </div>

              <div className="flex items-center gap-2 text-xs">
                <Globe className="w-4 h-4 text-indigo-600" />
                <select
                  value={activePreviewCountry}
                  onChange={(e) => setActivePreviewCountry(e.target.value)}
                  className="bg-white border border-slate-300 rounded-xl px-3 py-1.5 font-bold text-slate-700 text-xs focus:outline-none focus:border-indigo-500"
                >
                  <option value="المغرب">معاينة: المغرب 🇲🇦</option>
                  <option value="السعودية">معاينة: السعودية 🇸🇦</option>
                  <option value="الإمارات">معاينة: الإمارات 🇦🇪</option>
                  <option value="فرنسا">معاينة: فرنسا / أوروبا 🇫🇷</option>
                  <option value="الولايات المتحدة">معاينة: دولي (USD) 🇺🇸</option>
                </select>
                <span className="px-2.5 py-1 rounded-lg bg-emerald-50 text-emerald-800 border border-emerald-200 font-mono font-black">
                  {previewFee.formatted}
                </span>
              </div>
            </div>

            <div className="p-5 sm:p-6 space-y-5">
              <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
                <div>
                  <label className="block text-xs font-bold text-slate-700 mb-1.5">
                    تكلفة الإعلان الشهرية (درهم مغربي MAD) <span className="text-rose-500">*</span>
                  </label>
                  <input
                    id="ad-promo-fee-mad-input"
                    type="number"
                    min="1"
                    step="1"
                    required
                    value={draft.adCreationFeeMad || ''}
                    onChange={(e) => handleMadChange(parseFloat(e.target.value))}
                    className="w-full px-4 py-3 rounded-xl border-2 border-amber-300 focus:border-amber-500 focus:outline-none text-lg font-black font-mono text-slate-900 bg-amber-50/20"
                  />
                </div>

                <div>
                  <label className="block text-xs font-bold text-slate-700 mb-1.5 flex items-center justify-between">
                    <span>السعر المعادل بالدولار (USD)</span>
                    <label className="inline-flex items-center gap-1 cursor-pointer text-[11px] text-indigo-700 font-bold">
                      <input
                        type="checkbox"
                        checked={isAutoCalcUsd}
                        onChange={(e) => setIsAutoCalcUsd(e.target.checked)}
                        className="rounded text-indigo-600"
                      />
                      <span>حساب تلقائي</span>
                    </label>
                  </label>
                  <div className="relative">
                    <input
                      id="ad-promo-fee-usd-input"
                      type="number"
                      min="1"
                      step="1"
                      disabled={isAutoCalcUsd}
                      value={draft.adCreationFeeUsd || ''}
                      onChange={(e) =>
                        updateField('adCreationFeeUsd', Math.max(1, parseFloat(e.target.value) || 1))
                      }
                      className={`w-full px-4 py-3 rounded-xl border font-mono font-bold text-slate-900 ${
                        isAutoCalcUsd
                          ? 'bg-slate-100 border-slate-200 text-slate-600 cursor-not-allowed'
                          : 'bg-white border-slate-300 focus:border-indigo-500'
                      }`}
                    />
                    <DollarSign className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                  </div>
                </div>

                <div>
                  <label className="block text-xs font-bold text-slate-700 mb-1.5">
                    سعر الصرف المرجعي (1$ = X درهم)
                  </label>
                  <input
                    id="ad-promo-exchange-rate-input"
                    type="number"
                    min="0.1"
                    step="0.05"
                    value={draft.exchangeRate || ''}
                    onChange={(e) => handleRateChange(parseFloat(e.target.value))}
                    className="w-full px-4 py-3 rounded-xl border border-slate-300 focus:border-indigo-500 focus:outline-none font-mono font-bold text-slate-900"
                  />
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <span className="text-xs font-bold text-slate-500 ml-1">اختيار سريع:</span>
                {PRESET_AMOUNTS_MAD.map((preset) => (
                  <button
                    key={preset}
                    type="button"
                    onClick={() => handleMadChange(preset)}
                    className={`px-3 py-1.5 rounded-xl text-xs font-black transition-all cursor-pointer ${
                      Number(draft.adCreationFeeMad) === preset
                        ? 'bg-amber-600 text-white shadow-sm ring-2 ring-amber-300'
                        : 'bg-slate-100 text-slate-700 hover:bg-slate-200 border border-slate-200'
                    }`}
                  >
                    {preset} د.م
                  </button>
                ))}
              </div>
            </div>
          </div>

          {/* 2. AD TITLES (عنوان الإعلان والعناوين الفرعية) */}
          <div className="bg-white rounded-3xl border border-slate-200 shadow-xs overflow-hidden">
            <div className="p-5 sm:p-6 border-b border-slate-100 bg-indigo-50/40 flex items-center gap-2.5">
              <div className="w-10 h-10 rounded-xl bg-indigo-100 text-indigo-700 flex items-center justify-center">
                <Type className="w-5 h-5" />
              </div>
              <div>
                <h3 className="text-base sm:text-lg font-black text-slate-900">
                  2. عنوان الإعلان والعناوين الفرعية
                </h3>
                <p className="text-xs text-slate-500">
                  تعديل العنوان الرئيسي، الشارة العلوية، والعناوين الفرعية التي تظهر للجمعيات.
                </p>
              </div>
            </div>

            <div className="p-5 sm:p-6 grid grid-cols-1 md:grid-cols-2 gap-4">
              <div>
                <label className="block text-xs font-bold text-slate-700 mb-1.5">
                  العنوان الرئيسي للإعلان <span className="text-rose-500">*</span>
                </label>
                <input
                  id="ad-promo-main-title-input"
                  type="text"
                  required
                  value={draft.mainTitle}
                  onChange={(e) => updateField('mainTitle', e.target.value)}
                  className="w-full px-3.5 py-2.5 rounded-xl border border-slate-300 focus:border-indigo-500 focus:outline-none text-sm font-bold text-slate-900"
                />
              </div>

              <div>
                <label className="block text-xs font-bold text-slate-700 mb-1.5">
                  الشارة الترويجية العلوية (العنوان الفرعي الأعلى)
                </label>
                <input
                  id="ad-promo-badge-text-input"
                  type="text"
                  value={draft.badgeText}
                  onChange={(e) => updateField('badgeText', e.target.value)}
                  className="w-full px-3.5 py-2.5 rounded-xl border border-slate-300 focus:border-indigo-500 focus:outline-none text-sm font-medium text-slate-800"
                />
              </div>

              <div className="md:col-span-2">
                <label className="block text-xs font-bold text-slate-700 mb-1.5">
                  الوصف الفرعي أسفل العنوان الرئيسي
                </label>
                <textarea
                  id="ad-promo-subtitle-input"
                  rows={2}
                  value={draft.subtitle}
                  onChange={(e) => updateField('subtitle', e.target.value)}
                  className="w-full px-3.5 py-2.5 rounded-xl border border-slate-300 focus:border-indigo-500 focus:outline-none text-sm text-slate-800"
                />
              </div>

              <div>
                <label className="block text-xs font-bold text-slate-700 mb-1.5">
                  عنوان بطاقة السعر الشهري
                </label>
                <input
                  type="text"
                  value={draft.rateBadgeLabel}
                  onChange={(e) => updateField('rateBadgeLabel', e.target.value)}
                  className="w-full px-3.5 py-2.5 rounded-xl border border-slate-300 focus:border-indigo-500 focus:outline-none text-xs font-bold text-slate-800"
                />
              </div>

              <div>
                <label className="block text-xs font-bold text-slate-700 mb-1.5">
                  ملاحظة اعتماد السعر أسفل البطاقة
                </label>
                <input
                  type="text"
                  value={draft.rateAuthorityNote}
                  onChange={(e) => updateField('rateAuthorityNote', e.target.value)}
                  className="w-full px-3.5 py-2.5 rounded-xl border border-slate-300 focus:border-indigo-500 focus:outline-none text-xs font-medium text-slate-800"
                />
              </div>

              <div>
                <label className="block text-xs font-bold text-slate-700 mb-1.5">
                  عنوان نموذج إعداد الحملة
                </label>
                <input
                  type="text"
                  value={draft.formSectionTitle}
                  onChange={(e) => updateField('formSectionTitle', e.target.value)}
                  className="w-full px-3.5 py-2.5 rounded-xl border border-slate-300 focus:border-indigo-500 focus:outline-none text-xs font-bold text-slate-800"
                />
              </div>

              <div>
                <label className="block text-xs font-bold text-slate-700 mb-1.5">
                  شارة الحد الأدنى للمدة
                </label>
                <input
                  type="text"
                  value={draft.minDurationBadge}
                  onChange={(e) => updateField('minDurationBadge', e.target.value)}
                  className="w-full px-3.5 py-2.5 rounded-xl border border-slate-300 focus:border-indigo-500 focus:outline-none text-xs font-bold text-slate-800"
                />
              </div>

              <div className="md:col-span-2">
                <label className="block text-xs font-bold text-slate-700 mb-1.5">
                  الوصف الفرعي لنموذج إعداد الحملة
                </label>
                <input
                  type="text"
                  value={draft.formSectionSubtitle}
                  onChange={(e) => updateField('formSectionSubtitle', e.target.value)}
                  className="w-full px-3.5 py-2.5 rounded-xl border border-slate-300 focus:border-indigo-500 focus:outline-none text-xs text-slate-800"
                />
              </div>
            </div>
          </div>

          {/* 3. TEXTS & CONTENT (النصوص والمحتوى) */}
          <div className="bg-white rounded-3xl border border-slate-200 shadow-xs overflow-hidden">
            <div className="p-5 sm:p-6 border-b border-slate-100 bg-emerald-50/40 flex items-center gap-2.5">
              <div className="w-10 h-10 rounded-xl bg-emerald-100 text-emerald-700 flex items-center justify-center">
                <FileText className="w-5 h-5" />
              </div>
              <div>
                <h3 className="text-base sm:text-lg font-black text-slate-900">
                  3. النصوص والمحتوى التوضيحي والتسويقي
                </h3>
                <p className="text-xs text-slate-500">
                  تخصيص المميزات التسويقية، ضوابط الظهور، تسميات الحقول، وعناوين السجل.
                </p>
              </div>
            </div>

            <div className="p-5 sm:p-6 space-y-6">
              <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
                <div>
                  <label className="block text-xs font-bold text-slate-700 mb-1.5">
                    تسمية حقل عنوان الحملة
                  </label>
                  <input
                    type="text"
                    value={draft.campaignTitleLabel}
                    onChange={(e) => updateField('campaignTitleLabel', e.target.value)}
                    className="w-full px-3.5 py-2.5 rounded-xl border border-slate-300 focus:border-emerald-500 focus:outline-none text-xs font-bold text-slate-800"
                  />
                </div>
                <div>
                  <label className="block text-xs font-bold text-slate-700 mb-1.5">
                    النص التوضيحي الجانبي للحقل
                  </label>
                  <input
                    type="text"
                    value={draft.campaignTitleHint}
                    onChange={(e) => updateField('campaignTitleHint', e.target.value)}
                    className="w-full px-3.5 py-2.5 rounded-xl border border-slate-300 focus:border-emerald-500 focus:outline-none text-xs text-slate-800"
                  />
                </div>
                <div>
                  <label className="block text-xs font-bold text-slate-700 mb-1.5">
                    النص الافتراضي داخل الحقل (Placeholder)
                  </label>
                  <input
                    type="text"
                    value={draft.campaignTitlePlaceholder}
                    onChange={(e) => updateField('campaignTitlePlaceholder', e.target.value)}
                    className="w-full px-3.5 py-2.5 rounded-xl border border-slate-300 focus:border-emerald-500 focus:outline-none text-xs text-slate-800"
                  />
                </div>
              </div>

              {/* Benefits List */}
              <div className="p-4 rounded-2xl bg-indigo-50/50 border border-indigo-100 space-y-3">
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                  <div className="flex-1">
                    <label className="block text-xs font-bold text-indigo-950 mb-1">
                      عنوان قائمة المميزات التسويقية
                    </label>
                    <input
                      type="text"
                      value={draft.benefitsHeading}
                      onChange={(e) => updateField('benefitsHeading', e.target.value)}
                      className="w-full px-3 py-2 rounded-xl border border-indigo-200 bg-white focus:border-indigo-500 focus:outline-none text-xs font-bold text-slate-900"
                    />
                  </div>
                  <button
                    type="button"
                    onClick={handleAddBenefit}
                    className="px-3.5 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-bold flex items-center gap-1.5 self-start sm:self-end cursor-pointer shrink-0"
                  >
                    <Plus className="w-3.5 h-3.5" />
                    <span>إضافة ميزة</span>
                  </button>
                </div>

                <div className="space-y-2">
                  {draft.benefitsList.map((item, idx) => (
                    <div key={idx} className="flex items-center gap-2">
                      <span className="w-6 h-6 rounded-lg bg-indigo-100 text-indigo-700 text-[11px] font-black flex items-center justify-center shrink-0">
                        {idx + 1}
                      </span>
                      <input
                        type="text"
                        value={item}
                        onChange={(e) => handleBenefitChange(idx, e.target.value)}
                        className="flex-1 px-3 py-2 rounded-xl border border-slate-200 bg-white focus:border-indigo-500 focus:outline-none text-xs text-slate-800"
                      />
                      <button
                        type="button"
                        onClick={() => handleRemoveBenefit(idx)}
                        className="p-2 rounded-xl bg-rose-50 hover:bg-rose-100 text-rose-600 border border-rose-200 transition-colors cursor-pointer"
                        title="حذف"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  ))}
                </div>
              </div>

              {/* Rules List */}
              <div className="p-4 rounded-2xl bg-slate-50 border border-slate-200 space-y-3">
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                  <div className="flex-1">
                    <label className="block text-xs font-bold text-slate-900 mb-1">
                      عنوان صندوق الضوابط والشروط
                    </label>
                    <input
                      type="text"
                      value={draft.rulesHeading}
                      onChange={(e) => updateField('rulesHeading', e.target.value)}
                      className="w-full px-3 py-2 rounded-xl border border-slate-300 bg-white focus:border-indigo-500 focus:outline-none text-xs font-bold text-slate-900"
                    />
                  </div>
                  <button
                    type="button"
                    onClick={handleAddRule}
                    className="px-3.5 py-2 rounded-xl bg-slate-800 hover:bg-slate-900 text-white text-xs font-bold flex items-center gap-1.5 self-start sm:self-end cursor-pointer shrink-0"
                  >
                    <Plus className="w-3.5 h-3.5" />
                    <span>إضافة ضابط</span>
                  </button>
                </div>

                <div className="space-y-2">
                  {draft.rulesItems.map((item, idx) => (
                    <div key={idx} className="flex items-center gap-2">
                      <span className="w-6 h-6 rounded-lg bg-slate-200 text-slate-700 text-[11px] font-black flex items-center justify-center shrink-0">
                        {idx + 1}
                      </span>
                      <input
                        type="text"
                        value={item}
                        onChange={(e) => handleRuleChange(idx, e.target.value)}
                        className="flex-1 px-3 py-2 rounded-xl border border-slate-200 bg-white focus:border-indigo-500 focus:outline-none text-xs text-slate-800"
                      />
                      <button
                        type="button"
                        onClick={() => handleRemoveRule(idx)}
                        className="p-2 rounded-xl bg-rose-50 hover:bg-rose-100 text-rose-600 border border-rose-200 transition-colors cursor-pointer"
                        title="حذف"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  ))}
                </div>
              </div>

              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                <div>
                  <label className="block text-xs font-bold text-slate-700 mb-1.5">
                    عنوان سجل طلبات الحملات الإعلانية
                  </label>
                  <input
                    type="text"
                    value={draft.historyHeading}
                    onChange={(e) => updateField('historyHeading', e.target.value)}
                    className="w-full px-3.5 py-2.5 rounded-xl border border-slate-300 focus:border-emerald-500 focus:outline-none text-xs font-bold text-slate-800"
                  />
                </div>
                <div>
                  <label className="block text-xs font-bold text-slate-700 mb-1.5">
                    نص الحالة الفارغة للسجل
                  </label>
                  <input
                    type="text"
                    value={draft.historyEmptyText}
                    onChange={(e) => updateField('historyEmptyText', e.target.value)}
                    className="w-full px-3.5 py-2.5 rounded-xl border border-slate-300 focus:border-emerald-500 focus:outline-none text-xs text-slate-800"
                  />
                </div>
              </div>
            </div>
          </div>

          {/* 4. ACTION BUTTONS & COST SUMMARY LABELS (أزرار الإعلان والتسميات المرتبطة) */}
          <div className="bg-white rounded-3xl border border-slate-200 shadow-xs overflow-hidden">
            <div className="p-5 sm:p-6 border-b border-slate-100 bg-purple-50/40 flex items-center gap-2.5">
              <div className="w-10 h-10 rounded-xl bg-purple-100 text-purple-700 flex items-center justify-center">
                <CreditCard className="w-5 h-5" />
              </div>
              <div>
                <h3 className="text-base sm:text-lg font-black text-slate-900">
                  4. أزرار الإعلان والعناوين المرتبطة بها
                </h3>
                <p className="text-xs text-slate-500">
                  تعديل نصوص أزرار الدفع والمعاينة والحفظ وعناوين بطاقة ملخص التكلفة.
                </p>
              </div>
            </div>

            <div className="p-5 sm:p-6 grid grid-cols-1 md:grid-cols-2 gap-4">
              <div>
                <label className="block text-xs font-bold text-slate-700 mb-1.5">
                  نص زر الإجراء الرئيسي (الدفع والتدشين) <span className="text-rose-500">*</span>
                </label>
                <input
                  id="ad-promo-primary-cta-input"
                  type="text"
                  required
                  value={draft.primaryCtaText}
                  onChange={(e) => updateField('primaryCtaText', e.target.value)}
                  className="w-full px-3.5 py-2.5 rounded-xl border border-slate-300 focus:border-purple-500 focus:outline-none text-xs font-bold text-slate-900"
                />
              </div>

              <div>
                <label className="block text-xs font-bold text-slate-700 mb-1.5">
                  نص زر مشاهدة الحملة الإعلانية (في بطاقة التكلفة)
                </label>
                <input
                  type="text"
                  value={draft.previewButtonText}
                  onChange={(e) => updateField('previewButtonText', e.target.value)}
                  className="w-full px-3.5 py-2.5 rounded-xl border border-slate-300 focus:border-purple-500 focus:outline-none text-xs font-bold text-slate-800"
                />
              </div>

              <div>
                <label className="block text-xs font-bold text-slate-700 mb-1.5">
                  نص زر مشاهدة الحملة العلوي (الهيدر)
                </label>
                <input
                  type="text"
                  value={draft.headerPreviewButtonText}
                  onChange={(e) => updateField('headerPreviewButtonText', e.target.value)}
                  className="w-full px-3.5 py-2.5 rounded-xl border border-slate-300 focus:border-purple-500 focus:outline-none text-xs font-bold text-slate-800"
                />
              </div>

              <div>
                <label className="block text-xs font-bold text-slate-700 mb-1.5">
                  نص زر حفظ بيانات الحملة الإعلانية
                </label>
                <input
                  type="text"
                  value={draft.saveDraftButtonText}
                  onChange={(e) => updateField('saveDraftButtonText', e.target.value)}
                  className="w-full px-3.5 py-2.5 rounded-xl border border-slate-300 focus:border-purple-500 focus:outline-none text-xs font-bold text-slate-800"
                />
              </div>

              <div>
                <label className="block text-xs font-bold text-slate-700 mb-1.5">
                  نص زر معاينة قسم التبرعات بالصفحة الأولى
                </label>
                <input
                  type="text"
                  value={draft.publicDonationsPreviewButtonText}
                  onChange={(e) => updateField('publicDonationsPreviewButtonText', e.target.value)}
                  className="w-full px-3.5 py-2.5 rounded-xl border border-slate-300 focus:border-purple-500 focus:outline-none text-xs font-bold text-slate-800"
                />
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-bold text-slate-700 mb-1.5">
                    عنوان ملخص التكلفة
                  </label>
                  <input
                    type="text"
                    value={draft.costSummaryTitle}
                    onChange={(e) => updateField('costSummaryTitle', e.target.value)}
                    className="w-full px-3 py-2.5 rounded-xl border border-slate-300 focus:border-purple-500 focus:outline-none text-xs font-bold text-slate-800"
                  />
                </div>
                <div>
                  <label className="block text-xs font-bold text-slate-700 mb-1.5">
                    شارة التسعيرة الرسمية
                  </label>
                  <input
                    type="text"
                    value={draft.officialRateBadge}
                    onChange={(e) => updateField('officialRateBadge', e.target.value)}
                    className="w-full px-3 py-2.5 rounded-xl border border-slate-300 focus:border-purple-500 focus:outline-none text-xs font-bold text-slate-800"
                  />
                </div>
              </div>
            </div>
          </div>

          {/* LIVE PREVIEW PANEL */}
          <div className="bg-slate-900 text-white rounded-3xl p-6 shadow-xl space-y-5 border border-slate-800">
            <div className="flex items-center justify-between border-b border-slate-800 pb-4">
              <div className="flex items-center gap-2">
                <Eye className="w-5 h-5 text-amber-400" />
                <div>
                  <h3 className="text-base font-black text-white">
                    معاينة مباشرة لواجهة الجمعيات (جمعية النور وجميع الجمعيات)
                  </h3>
                  <p className="text-xs text-slate-400">
                    تمثيل حي للعنوان، السعر، المميزات، والأزرار فور الحفظ.
                  </p>
                </div>
              </div>
              <span className="px-2.5 py-1 rounded-full text-[11px] font-bold bg-indigo-500/20 text-indigo-200 border border-indigo-400/30">
                تحديث فوري
              </span>
            </div>

            <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
              <div className="lg:col-span-7 rounded-2xl bg-gradient-to-l from-indigo-900 via-indigo-800 to-slate-900 p-5 border border-indigo-700/50 space-y-4">
                <div className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-indigo-500/30 border border-indigo-400/30 text-indigo-200 text-[11px] font-semibold">
                  <Sparkles className="w-3 h-3 text-amber-300" />
                  <span>{draft.badgeText}</span>
                </div>
                <div className="flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4">
                  <div>
                    <h4 className="text-xl font-black text-white flex items-center gap-2">
                      <Megaphone className="w-5 h-5 text-amber-400 shrink-0" />
                      <span>{draft.mainTitle}</span>
                    </h4>
                    <p className="text-xs text-indigo-100/90 mt-1 leading-relaxed">{draft.subtitle}</p>
                  </div>
                  <div className="bg-white/10 border border-white/20 rounded-xl p-3 shrink-0">
                    <div className="text-[10px] text-indigo-200">{draft.rateBadgeLabel}</div>
                    <div className="text-lg font-black text-amber-300 font-mono">
                      {previewFee.amount}{' '}
                      {previewFee.currency === 'MAD' ? 'درهم مغربي' : previewFee.currency}{' '}
                      <span className="text-[11px] font-normal text-indigo-200">/ شهر</span>
                    </div>
                    <div className="text-[10px] text-amber-200/80 mt-0.5 flex items-center gap-1">
                      <Lock className="w-2.5 h-2.5" />
                      <span>{draft.rateAuthorityNote}</span>
                    </div>
                  </div>
                </div>
              </div>

              <div className="lg:col-span-5 rounded-2xl bg-white text-slate-800 p-4 space-y-3">
                <div className="flex items-center justify-between border-b border-slate-100 pb-2">
                  <span className="text-xs font-black text-slate-900">{draft.costSummaryTitle}</span>
                  <span className="text-[10px] font-bold px-2 py-0.5 rounded bg-amber-100 text-amber-800">
                    {draft.officialRateBadge}
                  </span>
                </div>
                <div className="space-y-1 text-[11px] text-indigo-900 bg-indigo-50/70 p-3 rounded-xl border border-indigo-100">
                  <div className="font-bold">{draft.benefitsHeading}</div>
                  {draft.benefitsList.slice(0, 3).map((b, i) => (
                    <div key={i} className="flex items-start gap-1">
                      <Check className="w-3 h-3 text-emerald-600 shrink-0 mt-0.5" />
                      <span>{b}</span>
                    </div>
                  ))}
                </div>
                <div className="space-y-1.5">
                  <div className="w-full py-2 px-3 rounded-xl bg-indigo-700 text-white text-xs font-bold text-center">
                    {draft.primaryCtaText}
                  </div>
                  <div className="w-full py-2 px-3 rounded-xl bg-amber-50 border border-amber-300 text-amber-900 text-xs font-bold text-center">
                    {draft.previewButtonText}
                  </div>
                  <div className="w-full py-1.5 px-3 rounded-xl border border-indigo-200 text-indigo-700 text-[11px] font-bold text-center">
                    {draft.saveDraftButtonText}
                  </div>
                </div>
              </div>
            </div>
          </div>

          {/* AUDIT LOG PANEL (سجل التعديلات) */}
          <div className="bg-white rounded-3xl border border-slate-200 shadow-xs overflow-hidden">
            <div className="p-5 sm:p-6 border-b border-slate-100 flex items-center justify-between">
              <div className="flex items-center gap-2.5">
                <div className="w-10 h-10 rounded-xl bg-slate-100 text-slate-700 flex items-center justify-center">
                  <History className="w-5 h-5" />
                </div>
                <div>
                  <h3 className="text-base font-black text-slate-900">
                    سجل التعديلات الدائم لإعدادات الإعلان
                  </h3>
                  <p className="text-xs text-slate-500">
                    توثيق آلي لكل تعديل يُجرى من قبل المدير العام للمنصة مع التاريخ والوقت.
                  </p>
                </div>
              </div>
              <span className="text-xs font-bold px-2.5 py-1 rounded-full bg-slate-100 text-slate-700">
                {auditLogs.length} سجل
              </span>
            </div>

            <div className="p-5 sm:p-6">
              {auditLogs.length === 0 ? (
                <p className="text-xs text-slate-400 text-center py-4">
                  لا توجد تعديلات مسجلة بعد. سيتم توثيق كل تعديل فور الحفظ.
                </p>
              ) : (
                <div className="space-y-2.5 max-h-64 overflow-y-auto">
                  {auditLogs.map((log) => (
                    <div
                      key={log.id}
                      className="p-3 rounded-xl bg-slate-50 border border-slate-200/80 flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-xs"
                    >
                      <div className="space-y-0.5">
                        <div className="font-bold text-slate-900">{log.summary}</div>
                        <div className="text-[11px] text-slate-500 flex items-center gap-2 flex-wrap">
                          <span>بواسطة: {log.actorName}</span>
                          {typeof log.previousFeeMad === 'number' &&
                            typeof log.newFeeMad === 'number' &&
                            log.previousFeeMad !== log.newFeeMad && (
                              <span className="px-2 py-0.5 rounded bg-amber-100 text-amber-900 font-mono font-bold">
                                السعر: {log.previousFeeMad} ← {log.newFeeMad} د.م
                              </span>
                            )}
                        </div>
                      </div>
                      <span className="text-[11px] font-mono text-slate-500 shrink-0" dir="ltr">
                        {new Date(log.createdAt).toLocaleString('ar-MA')}
                      </span>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>

          {/* STICKY BOTTOM SAVE & CANCEL BAR */}
          <div className="sticky bottom-4 z-30 p-4 bg-white/95 backdrop-blur-md rounded-2xl border-2 border-indigo-500/30 shadow-lg flex flex-col sm:flex-row items-center justify-between gap-4">
            <div className="flex items-center gap-2.5 text-xs">
              <ShieldCheck className="w-5 h-5 text-emerald-600 shrink-0" />
              <span className="font-bold text-slate-700">
                {hasUnsavedChanges
                  ? '⚠️ لديك تعديلات غير محفوظة. اضغط «حفظ التعديلات» لتطبيقها في Firestore وجميع الجمعيات.'
                  : '✅ كافة إعدادات قسم «إنشاء إعلان وترويج الجمعية» محفوظة ومطبقة.'}
              </span>
            </div>

            <div className="flex items-center gap-2.5 w-full sm:w-auto justify-end flex-wrap">
              <button
                type="button"
                onClick={handleResetDefaults}
                disabled={isSaving || isResetting}
                className="px-3.5 py-2.5 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-700 font-bold text-xs flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
              >
                <RotateCcw className="w-3.5 h-3.5" />
                <span>{isResetting ? 'جارٍ الاستعادة...' : 'استعادة الافتراضي'}</span>
              </button>

              <button
                type="button"
                id="bottom-cancel-ad-promotion-btn"
                onClick={handleCancel}
                disabled={isSaving}
                className="px-4 py-2.5 rounded-xl border border-slate-300 bg-white hover:bg-slate-100 text-slate-700 font-bold text-xs flex items-center gap-1.5 cursor-pointer"
              >
                <X className="w-3.5 h-3.5" />
                <span>إلغاء</span>
              </button>

              <button
                type="submit"
                id="bottom-save-ad-promotion-btn"
                disabled={isSaving}
                className="px-6 py-2.5 rounded-xl bg-gradient-to-r from-indigo-600 to-emerald-600 hover:from-indigo-700 hover:to-emerald-700 text-white font-black text-xs sm:text-sm shadow-md flex items-center gap-2 cursor-pointer disabled:opacity-50"
              >
                {isSaving ? (
                  <>
                    <RefreshCw className="w-4 h-4 animate-spin" />
                    <span>جارٍ حفظ التعديلات...</span>
                  </>
                ) : (
                  <>
                    <Save className="w-4 h-4" />
                    <span>حفظ التعديلات</span>
                  </>
                )}
              </button>
            </div>
          </div>
        </form>
      )}
    </div>
  );
};
