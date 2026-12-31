import React, { useState, useEffect } from 'react';
import {
  X,
  HeartHandshake,
  Check,
  ShieldCheck,
  Building,
  Copy,
  Coins,
  Sparkles,
  AlertCircle,
  FileCheck,
  Layers,
  Edit3,
  CheckCircle2,
  Video,
  Play,
  ChevronDown,
  ChevronUp,
  Upload,
  Image as ImageIcon,
  Trash2,
  RefreshCw,
} from 'lucide-react';
import type { DonationCampaign, ContributionTypeConfig, AssociationSettings, CampaignContribution, Language } from '../types';
import { DEFAULT_DONATION_PRESETS } from '../types';
import { apiSubmitDonationContribution } from '../api/campaignsApi';
import { ensurePermanentImageUrl } from '../api/imageApi';
import {
  OVERSIZED_IMAGE_ERROR_MESSAGE,
  MAX_RAW_IMAGE_INPUT_BYTES,
  isOversizedImageError,
} from '../utils/webpImageOptimizer';
import { VideoPlayer } from '../utils/videoUtils';
import { resolveEffectiveBankSettings } from '../storage';
import {
  CurrencyDefinition,
  formatCurrencyValue,
  getCurrencyFullName,
  getCurrencyLabel,
  resolveAssociationCurrency,
} from '../utils/currencyEngine';
import { useCurrency } from '../context/CurrencyContext';
import { useLanguage } from '../context/LanguageContext';
import { tr } from '../i18n/tr';
import { getLocalizedText, formatLocalizedDate, hasArabicText, SUPPORTED_LANGUAGES } from '../utils/languageEngine';
import { useDynamicTranslations } from '../hooks/useDynamicTranslation';
import { SmartAmount } from './SmartAmount';

interface CampaignDonationModalProps {
  isOpen: boolean;
  onClose: () => void;
  campaign: DonationCampaign | null;
  contributionTypes: ContributionTypeConfig[];
  presetAmounts?: number[];
  settings: AssociationSettings;
  associationId?: string;
  onDonationSuccess: (newContrib: CampaignContribution, updatedCampaign?: DonationCampaign, targetTenantId?: string) => void;
  addToast?: (type: 'success' | 'error' | 'info', message: string) => void;
}

const MIN_DONATION_AMOUNT = 100;
const DEFAULT_DONATION_AMOUNT = 500;

function normalizeNumericInput(raw: string): string {
  return raw
    .replace(/[٠-٩]/g, (d) => String('٠١٢٣٤٥٦٧٨٩'.indexOf(d)))
    .replace(/[۰-۹]/g, (d) => String('۰۱۲۳۴۵۶۷۸۹'.indexOf(d)))
    .replace(/[٫،]/g, '.');
}

function validateDonationAmountValue(
  val: string,
  currencyDef: CurrencyDefinition | undefined,
  lang: Language
): { valid: boolean; amount: number; error: string | null } {
  const currName = !currencyDef
    ? tr('درهم', lang)
    : getCurrencyFullName(currencyDef, lang);
  const minText =
    !currencyDef || currencyDef.code === 'MAD'
      ? tr('الحد الأدنى لمبلغ التبرع هو 100 درهم', lang)
      : `${tr('الحد الأدنى لمبلغ التبرع هو 100', lang)} ${currName}`;
  const normalized = normalizeNumericInput(val).trim();
  if (!normalized) {
    return {
      valid: false,
      amount: 0,
      error: `${tr('يرجى إدخال مبلغ التبرع.', lang)} ${minText}`,
    };
  }
  if (normalized.includes('-')) {
    return {
      valid: false,
      amount: 0,
      error: `${tr('لا يمكن إدخال قيمة سالبة.', lang)} ${minText}`,
    };
  }
  if (!/^\d+(\.\d+)?$/.test(normalized)) {
    return {
      valid: false,
      amount: 0,
      error: `${tr('القيمة المدخلة غير صالحة، يرجى إدخال أرقام صحيحة فقط.', lang)} ${minText}`,
    };
  }
  const num = Number(normalized);
  if (!Number.isFinite(num)) {
    return {
      valid: false,
      amount: 0,
      error: `${tr('القيمة المدخلة غير رقمية.', lang)} ${minText}`,
    };
  }
  if (num === 0) {
    return {
      valid: false,
      amount: 0,
      error: `${tr('لا يمكن أن يكون مبلغ التبرع صفراً.', lang)} ${minText}`,
    };
  }
  if (num < MIN_DONATION_AMOUNT) {
    return {
      valid: false,
      amount: 0,
      error: minText,
    };
  }
  return { valid: true, amount: num, error: null };
}

export const CampaignDonationModal: React.FC<CampaignDonationModalProps> = ({
  isOpen,
  onClose,
  campaign,
  contributionTypes,
  presetAmounts,
  settings,
  associationId,
  onDonationSuccess,
  addToast = (_type: 'success' | 'error' | 'info', _message: string) => {},
}) => {
  const { lang, isRtl } = useLanguage();
  const assocCurrency = resolveAssociationCurrency(settings);
  const assocCurrencyShort = getCurrencyLabel(assocCurrency, lang);
  const assocCurrencyName = getCurrencyFullName(assocCurrency, lang);
  const { visitorCurrency, convertFromTo } = useCurrency();
  const visitorCurrencyName = getCurrencyFullName(visitorCurrency, lang);
  const minDonationErrorText =
    assocCurrency.code === 'MAD'
      ? tr('الحد الأدنى لمبلغ التبرع هو 100 درهم', lang)
      : `${tr('الحد الأدنى لمبلغ التبرع هو 100', lang)} ${assocCurrencyName}`;

  // Active enabled contribution types sorted by admin order
  const activeTypes = (contributionTypes || [])
    .filter((t) => t.enabled !== false && !t.isDeleted && t.showInStore !== false)
    .sort((a, b) => (a.order || 0) - (b.order || 0));
  const fallbackType: ContributionTypeConfig = {
    id: 'type-charity-donation',
    nameAr: tr('مساهمة مالية في إنجاز مشروع عمل خيري', lang),
    isFinancial: true,
    enabled: true,
    isDefault: false,
    descriptionAr: tr('تبرع ومساعدة خيرية عامة أو مخصصة لصالح المشروع الخيري', lang),
  };

  const defaultType =
    activeTypes.find((t) => t.isDefault) ||
    activeTypes[0] ||
    fallbackType;

  // Presets resolution (strictly >= 100 MAD)
  const rawPresets: number[] =
    presetAmounts && presetAmounts.length > 0
      ? presetAmounts
      : settings.donationPresetAmounts && settings.donationPresetAmounts.length > 0
      ? settings.donationPresetAmounts
      : DEFAULT_DONATION_PRESETS;
  const availablePresets: number[] = rawPresets.filter(
    (amt) => typeof amt === 'number' && Number.isFinite(amt) && amt >= MIN_DONATION_AMOUNT
  );
  const hasDefaultPreset500 = availablePresets.includes(DEFAULT_DONATION_AMOUNT);

  // State - Default to 500 MAD automatically
  const [selectedTypeId, setSelectedTypeId] = useState<string>(defaultType.id);
  const [amountMode, setAmountMode] = useState<'preset' | 'custom'>(
    hasDefaultPreset500 ? 'preset' : 'custom'
  );
  const [selectedPreset, setSelectedPreset] = useState<number>(
    hasDefaultPreset500 ? DEFAULT_DONATION_AMOUNT : availablePresets[0] || DEFAULT_DONATION_AMOUNT
  );
  const [customAmountInput, setCustomAmountInput] = useState<string>(
    hasDefaultPreset500 ? '' : String(DEFAULT_DONATION_AMOUNT)
  );
  const [customAmountError, setCustomAmountError] = useState<string | null>(null);
  const [hasInteractedCustom, setHasInteractedCustom] = useState<boolean>(false);
  const customAmountInputRef = React.useRef<HTMLInputElement | null>(null);

  const [donorName, setDonorName] = useState<string>('');
  const [donorPhone, setDonorPhone] = useState<string>('');
  const [isAnonymous, setIsAnonymous] = useState<boolean>(false);
  const [paymentMethod, setPaymentMethod] = useState<'bank_transfer' | 'cash' | 'check'>('bank_transfer');
  const [notes, setNotes] = useState<string>('');
  const [proofImagePreview, setProofImagePreview] = useState<string>('');
  const [proofImageUrl, setProofImageUrl] = useState<string>('');
  const [proofFileName, setProofFileName] = useState<string>('');
  const [isUploadingProof, setIsUploadingProof] = useState<boolean>(false);
  const [proofUploadProgress, setProofUploadProgress] = useState<number | null>(null);
  const proofFileInputRef = React.useRef<HTMLInputElement | null>(null);
  const [isSubmitting, setIsSubmitting] = useState<boolean>(false);
  const [copiedRib, setCopiedRib] = useState<boolean>(false);
  const [copiedIban, setCopiedIban] = useState<boolean>(false);
  const [showVideo, setShowVideo] = useState<boolean>(false);
  const [successReceipt, setSuccessReceipt] = useState<{
    id: string;
    amount: number;
    donorName: string;
    date: string;
    time: string;
    campaignTitle: string;
    typeName: string;
    status?: string;
    proofImageUrl?: string;
  } | null>(null);

  // Selected contribution type object
  const currentType =
    activeTypes.find((t) => t.id === selectedTypeId) ||
    (selectedTypeId === fallbackType.id ? fallbackType : defaultType);
  const isFinancial = currentType.isFinancial;

  const resetAmountToDefault = () => {
    if (hasDefaultPreset500) {
      setAmountMode('preset');
      setSelectedPreset(DEFAULT_DONATION_AMOUNT);
      setCustomAmountInput('');
    } else {
      setAmountMode('custom');
      setSelectedPreset(availablePresets[0] || DEFAULT_DONATION_AMOUNT);
      setCustomAmountInput(String(DEFAULT_DONATION_AMOUNT));
    }
    setCustomAmountError(null);
    setHasInteractedCustom(false);
  };

  // Reset form when modal opens with 500 MAD default
  useEffect(() => {
    if (isOpen) {
      setSelectedTypeId(defaultType.id);
      resetAmountToDefault();
      setDonorName('');
      setDonorPhone('');
      setIsAnonymous(false);
      setPaymentMethod('bank_transfer');
      setNotes('');
      setProofImagePreview('');
      setProofImageUrl('');
      setProofFileName('');
      setIsUploadingProof(false);
      setProofUploadProgress(null);
      setShowVideo(false);
      setSuccessReceipt(null);
    }
  }, [isOpen, campaign?.id]);

  const dynTr = useDynamicTranslations(
    [
      campaign?.title,
      campaign?.targetProject,
      ...activeTypes.flatMap((t) => [t.nameAr, t.descriptionAr]),
      currentType?.nameAr,
      currentType?.descriptionAr,
      successReceipt?.campaignTitle,
      successReceipt?.typeName,
    ],
    lang
  );

  const resolveField = (raw: string | undefined, prelocalized?: string): string => {
    const cleanRaw = (raw || '').trim();
    if (lang === 'ar') return cleanRaw;
    if (prelocalized && !hasArabicText(prelocalized)) return prelocalized;
    if (!cleanRaw) return prelocalized || '';
    const dict = tr(cleanRaw, lang);
    if (dict !== cleanRaw && !hasArabicText(dict)) return dict;
    return dynTr(cleanRaw);
  };

  if (!isOpen || !campaign) return null;

  // Validation function for custom amount
  const validateCustomAmount = (val: string): string | null => {
    return validateDonationAmountValue(val, assocCurrency, lang).error;
  };

  const handleSelectPreset = (val: number) => {
    if (!Number.isFinite(val) || val < MIN_DONATION_AMOUNT) {
      setCustomAmountError(minDonationErrorText);
      addToast('error', minDonationErrorText);
      return;
    }
    setAmountMode('preset');
    setSelectedPreset(val);
    setCustomAmountError(null);
    setHasInteractedCustom(false);
  };

  const handleSelectCustomMode = () => {
    setAmountMode('custom');
    if (customAmountInput.trim() !== '') {
      setCustomAmountError(validateCustomAmount(customAmountInput));
    } else {
      setCustomAmountError(null);
    }
    setTimeout(() => {
      customAmountInputRef.current?.focus();
    }, 30);
  };

  const handleCustomInputChange = (raw: string) => {
    setHasInteractedCustom(true);
    setCustomAmountInput(raw);
    const err = validateCustomAmount(raw);
    setCustomAmountError(err);
  };

  const handleCustomInputBlur = () => {
    if (amountMode === 'custom') {
      setHasInteractedCustom(true);
      setCustomAmountError(validateCustomAmount(customAmountInput));
    }
  };

  // Compute final effective donation amount
  const customValidation = validateDonationAmountValue(customAmountInput, assocCurrency, lang);
  const effectiveAmount: number =
    !isFinancial
      ? 0
      : amountMode === 'preset'
      ? selectedPreset
      : customValidation.valid
      ? customValidation.amount
      : 0;

  const isAmountValid =
    !isFinancial ||
    (amountMode === 'preset' && Number.isFinite(selectedPreset) && selectedPreset >= MIN_DONATION_AMOUNT) ||
    (amountMode === 'custom' && customValidation.valid);

  const effectiveBank = resolveEffectiveBankSettings(settings);

  const handleCopyRib = () => {
    if (effectiveBank.ribBank) {
      navigator.clipboard.writeText(effectiveBank.ribBank.replace(/\s+/g, ''));
      setCopiedRib(true);
      addToast('info', tr('تم نسخ رقم الحساب البنكي (RIB) للحافظة بنجاح.', lang));
      setTimeout(() => setCopiedRib(false), 2500);
    }
  };

  const handleCopyIban = () => {
    if (effectiveBank.ibanBank) {
      navigator.clipboard.writeText(effectiveBank.ibanBank.replace(/\s+/g, ''));
      setCopiedIban(true);
      addToast('info', tr('تم نسخ رقم الحساب البنكي الدولي (IBAN) للحافظة بنجاح.', lang));
      setTimeout(() => setCopiedIban(false), 2500);
    }
  };

  const handleOpenProofFilePicker = () => {
    if (proofFileInputRef.current) {
      proofFileInputRef.current.value = '';
      proofFileInputRef.current.click();
    }
  };

  const handleRemoveProofImage = () => {
    setProofImagePreview('');
    setProofImageUrl('');
    setProofFileName('');
    setIsUploadingProof(false);
    setProofUploadProgress(null);
    if (proofFileInputRef.current) {
      proofFileInputRef.current.value = '';
    }
  };

  const handleProofFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;

    const validMimeTypes = ['image/jpeg', 'image/jpg', 'image/png', 'image/webp'];
    const validExtensions = ['.jpg', '.jpeg', '.png', '.webp'];
    const lowerName = (file.name || '').toLowerCase();
    const hasValidExt = validExtensions.some((ext) => lowerName.endsWith(ext));
    const hasValidMime = validMimeTypes.includes((file.type || '').toLowerCase());

    if (!hasValidMime && !hasValidExt) {
      addToast('error', tr('يرجى اختيار صورة بصيغة مدعومة فقط: JPG أو JPEG أو PNG أو WEBP.', lang));
      if (e.target) e.target.value = '';
      return;
    }

    if (file.size > MAX_RAW_IMAGE_INPUT_BYTES) {
      addToast('error', tr(OVERSIZED_IMAGE_ERROR_MESSAGE, lang));
      if (e.target) e.target.value = '';
      return;
    }

    setProofFileName(file.name);

    // Upload permanently to Firebase Storage / server disk as optimized WebP
    const targetAssociationId = campaign?.tenantId || campaign?.associationId || associationId || 'tenant_nour';
    setIsUploadingProof(true);
    setProofUploadProgress(15);
    try {
      const permanentUrl = await ensurePermanentImageUrl(file, {
        category: 'donation_proofs',
        tenantId: targetAssociationId,
        fileName: file.name || 'bank-transfer-proof.webp',
        recordId: campaign?.id,
        onProgress: (pct) => setProofUploadProgress(pct),
      });
      setProofImageUrl(permanentUrl);
      setProofImagePreview(permanentUrl);
      addToast('success', tr('تم إرفاق وحفظ صورة إثبات الدفع بصيغة WebP بنجاح.', lang));
    } catch (err: any) {
      console.warn('[CampaignDonationModal] Proof image upload warning:', err);
      setProofImageUrl('');
      setProofImagePreview('');
      setProofFileName('');
      addToast(
        'error',
        isOversizedImageError(err)
          ? tr(OVERSIZED_IMAGE_ERROR_MESSAGE, lang)
          : err?.message || tr('تعذر رفع الصورة، يرجى المحاولة مرة أخرى.', lang)
      );
    } finally {
      setIsUploadingProof(false);
      setProofUploadProgress(null);
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!campaign) return;

    if (isFinancial) {
      if (amountMode === 'custom') {
        setHasInteractedCustom(true);
        const err = validateCustomAmount(customAmountInput);
        if (err) {
          setCustomAmountError(err);
          addToast('error', err);
          customAmountInputRef.current?.focus();
          return;
        }
      }
      if (!Number.isFinite(effectiveAmount) || effectiveAmount < MIN_DONATION_AMOUNT) {
        const minErr = minDonationErrorText;
        setCustomAmountError(minErr);
        addToast('error', minErr);
        if (amountMode === 'custom') {
          customAmountInputRef.current?.focus();
        }
        return;
      }
    }

    if (!isAnonymous && !donorName.trim()) {
      addToast('error', tr('يرجى كتابة اسم المتبرع أو تفعيل خيار "فاعل خير".', lang));
      return;
    }

    const targetAssociationId = campaign.tenantId || campaign.associationId || associationId || 'tenant_nour';
    setIsSubmitting(true);
    try {
      let resolvedProofUrl: string | undefined = undefined;
      if (isFinancial && paymentMethod === 'bank_transfer') {
        const candidateUrl = proofImageUrl || proofImagePreview;
        if (candidateUrl) {
          if (candidateUrl.startsWith('data:') || candidateUrl.startsWith('blob:')) {
            try {
              resolvedProofUrl = await ensurePermanentImageUrl(candidateUrl, {
                category: 'donation_proofs',
                tenantId: targetAssociationId,
                fileName: proofFileName || 'bank-transfer-proof.jpg',
                recordId: campaign.id,
              });
            } catch {
              resolvedProofUrl = candidateUrl;
            }
          } else {
            resolvedProofUrl = candidateUrl;
          }
        }
      }

      const result = await apiSubmitDonationContribution({
        campaignId: campaign.id,
        donorName: isAnonymous ? 'فاعل خير' : donorName.trim(),
        donorPhone: donorPhone.trim() || undefined,
        isAnonymous,
        contributionTypeId: currentType.id,
        amount: effectiveAmount,
        notes: notes.trim() || undefined,
        paymentMethod: isFinancial ? paymentMethod : undefined,
        proofImageUrl: resolvedProofUrl,
        receiptUrl: resolvedProofUrl,
        tenantId: targetAssociationId,
        associationId: targetAssociationId,
        source: 'public_donation',
      });

      if (result.success && result.contribution) {
        const resolvedTenant = result.tenantId || targetAssociationId;
        const localeCode = SUPPORTED_LANGUAGES[lang]?.locale || 'ar-MA';
        const isPaidImmediately = result.contribution.status === 'completed';
        setSuccessReceipt({
          id: result.contribution.id,
          amount: result.contribution.amount,
          donorName: result.contribution.donorName,
          date: result.contribution.date,
          time: result.contribution.time || new Date().toLocaleTimeString(localeCode),
          campaignTitle: resolveField(campaign.title, getLocalizedText(campaign, 'title', lang)),
          typeName: resolveField(result.contribution.contributionTypeName),
          status: result.contribution.status,
          proofImageUrl: result.contribution.proofImageUrl || resolvedProofUrl,
        });

        onDonationSuccess(result.contribution, result.campaign, resolvedTenant);

        addToast(
          'success',
          isPaidImmediately
            ? tr('جزاكم الله خيراً! تم تسجيل وتوثيق مساهمتكم بنجاح.', lang)
            : tr('جزاكم الله خيراً! تم تسجيل مساهمتكم بحالة قيد المراجعة حتى تأكيد التحصيل.', lang)
        );
      } else {
        addToast('error', result.error || tr('تعذر تسجيل المساهمة، يرجى المحاولة لاحقاً.', lang));
      }
    } catch (err: any) {
      addToast('error', tr('حدث خطأ في الاتصال، يرجى المحاولة مرة أخرى.', lang));
    } finally {
      setIsSubmitting(false);
    }
  };

  // Progress metrics calculation
  const target = campaign.targetAmount || 0;
  const currentCollected = campaign.collectedAmount || 0;
  const remaining = Math.max(0, target - currentCollected);
  const percent = target > 0 ? Math.min(100, Math.round((currentCollected / target) * 100)) : 0;

  const localizedCampaignTitle = resolveField(campaign.title, getLocalizedText(campaign, 'title', lang));
  const localizedTargetProject = campaign.targetProject
    ? resolveField(campaign.targetProject)
    : tr('مشروع خيري مستهدف', lang);
  const currentTypeLabel = resolveField(currentType.nameAr, getLocalizedText(currentType, 'name', lang));

  return (
    <div
      className="fixed inset-0 z-50 overflow-y-auto bg-slate-900/80 backdrop-blur-sm flex items-center justify-center p-3 sm:p-4 md:p-6 animate-fadeIn"
      dir={isRtl ? 'rtl' : 'ltr'}
    >
      <div className="bg-white dark:bg-slate-900 rounded-3xl shadow-2xl max-w-2xl w-full border border-slate-200 dark:border-slate-800 overflow-hidden flex flex-col max-h-[92vh]">
        {/* Header */}
        <div className="relative bg-gradient-to-r from-emerald-800 via-emerald-700 to-teal-800 text-white p-5 sm:p-6">
          <button
            type="button"
            onClick={onClose}
            className="absolute top-4 end-4 p-2 rounded-full bg-white/10 hover:bg-white/20 text-white transition-colors cursor-pointer"
            aria-label={tr('إغلاق', lang)}
          >
            <X className="w-5 h-5" />
          </button>

          <div className="flex items-center gap-3 pe-10">
            <div className="p-3 bg-white/10 backdrop-blur-md rounded-2xl border border-white/20">
              <HeartHandshake className="w-7 h-7 text-amber-300" />
            </div>
            <div>
              <div className="flex items-center gap-2 mb-1">
                <span className="px-2.5 py-0.5 rounded-full text-xs font-semibold bg-amber-400/20 text-amber-300 border border-amber-400/30">
                  {localizedTargetProject}
                </span>
                <span className="text-xs text-emerald-200 font-medium">{tr('حملة تبرع رسمية', lang)}</span>
              </div>
              <h2 className="text-lg sm:text-xl font-bold line-clamp-1">{localizedCampaignTitle}</h2>
            </div>
          </div>

          {/* Quick Progress Bar in Header */}
          <div className="mt-4 pt-3 border-t border-white/15">
            <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-emerald-100 mb-1.5 font-medium">
              <span className="inline-flex items-center gap-1">
                <span>{tr('تم جمع:', lang)}</span>
                <strong className="text-white">
                  <SmartAmount
                    amount={currentCollected}
                    baseCurrencyCode={assocCurrency.code}
                    lang={lang}
                    displayMode="visitor"
                    equivalentClassName="text-[11px] font-semibold text-emerald-200/90"
                  />
                </strong>
              </span>
              <span className="inline-flex items-center gap-1">
                <span>{tr('الهدف:', lang)}</span>
                <strong className="text-white">
                  <SmartAmount
                    amount={target}
                    baseCurrencyCode={assocCurrency.code}
                    lang={lang}
                    displayMode="visitor"
                    equivalentClassName="text-[11px] font-semibold text-emerald-200/90"
                  />
                </strong>
              </span>
              <span className="font-bold text-amber-300">{percent}%</span>
            </div>
            <div className="w-full bg-black/25 h-2 rounded-full overflow-hidden">
              <div
                className="bg-gradient-to-r from-amber-400 to-emerald-300 h-full rounded-full transition-all duration-500"
                style={{ width: `${percent}%` }}
              />
            </div>
            {remaining > 0 && (
              <div className="text-[11px] text-emerald-200/80 mt-1 text-end">
                {tr('المتبقي لاكتمال المشروع:', lang)}{' '}
                <SmartAmount
                  amount={remaining}
                  baseCurrencyCode={assocCurrency.code}
                  lang={lang}
                  displayMode="visitor"
                  equivalentClassName="text-[10px] text-emerald-100/90"
                />
              </div>
            )}
          </div>
        </div>

        {/* Modal Body */}
        <div className="p-5 sm:p-6 overflow-y-auto space-y-6">
          {successReceipt ? (
            /* Success Receipt Screen */
            <div className="text-center py-6 space-y-5 animate-fadeIn">
              <div className={`w-16 h-16 rounded-full flex items-center justify-center mx-auto border-4 ${
                successReceipt.status === 'completed'
                  ? 'bg-emerald-100 dark:bg-emerald-900/60 text-emerald-600 dark:text-emerald-400 border-emerald-200 dark:border-emerald-800'
                  : 'bg-amber-100 dark:bg-amber-900/60 text-amber-600 dark:text-amber-400 border-amber-200 dark:border-amber-800'
              }`}>
                <Check className="w-8 h-8 stroke-[3]" />
              </div>

              <div>
                <h3 className="text-xl font-bold text-slate-900 dark:text-white">
                  {tr('تقبل الله منكم صالح الأعمال!', lang)}
                </h3>
                <p className="text-sm text-slate-600 dark:text-slate-400 mt-1">
                  {successReceipt.status === 'completed'
                    ? tr('تم تسجيل مساهمتكم الكريمة في الحملة وتحديث رصيد المشروع بنجاح.', lang)
                    : tr('تم تسجيل طلب مساهمتكم بحالة قيد المراجعة والتحقق، وسيُدرج ضمن رصيد المشروع فور تأكيد الدفع.', lang)}
                </p>
              </div>

              {/* Printable Receipt Card */}
              <div className="bg-slate-50 dark:bg-slate-800/80 p-5 rounded-2xl border border-slate-200 dark:border-slate-700 text-start space-y-3 max-w-md mx-auto shadow-sm">
                <div className="flex items-center justify-between border-b border-slate-200 dark:border-slate-700 pb-3">
                  <div className="flex items-center gap-2">
                    <FileCheck className="w-4 h-4 text-emerald-600 dark:text-emerald-400" />
                    <span className="text-xs font-bold text-slate-700 dark:text-slate-300">
                      {tr('إيصال مساهمة تبرع', lang)}
                    </span>
                  </div>
                  <span className="text-[11px] font-mono text-slate-500">#{successReceipt.id.slice(-8)}</span>
                </div>

                <div className="grid grid-cols-2 gap-3 text-xs">
                  <div>
                    <span className="text-slate-500 dark:text-slate-400 block">{tr('المشروع / الحملة:', lang)}</span>
                    <strong className="text-slate-800 dark:text-slate-200">{successReceipt.campaignTitle}</strong>
                  </div>
                  <div>
                    <span className="text-slate-500 dark:text-slate-400 block">{tr('المتبرع:', lang)}</span>
                    <strong className="text-slate-800 dark:text-slate-200">
                      {successReceipt.donorName === 'فاعل خير' ? tr('فاعل خير', lang) : successReceipt.donorName}
                    </strong>
                  </div>
                  <div>
                    <span className="text-slate-500 dark:text-slate-400 block">{tr('نوع المساهمة:', lang)}</span>
                    <strong className="text-slate-800 dark:text-slate-200">{successReceipt.typeName}</strong>
                  </div>
                  <div>
                    <span className="text-slate-500 dark:text-slate-400 block">{tr('التاريخ والوقت:', lang)}</span>
                    <span className="text-slate-700 dark:text-slate-300">{formatLocalizedDate(successReceipt.date, lang)} - {successReceipt.time}</span>
                  </div>
                </div>

                {successReceipt.amount > 0 && (
                  <div className="mt-3 pt-3 border-t border-slate-200 dark:border-slate-700 flex items-center justify-between">
                    <span className="text-sm font-bold text-slate-700 dark:text-slate-300">{tr('مبلغ التبرع:', lang)}</span>
                    <span className="text-lg font-bold text-emerald-600 dark:text-emerald-400">
                      <SmartAmount
                        amount={successReceipt.amount}
                        baseCurrencyCode={assocCurrency.code}
                        lang={lang}
                        displayMode="visitor"
                        layout="stacked"
                      />
                    </span>
                  </div>
                )}
              </div>

              <div className="flex flex-col sm:flex-row gap-2.5 justify-center pt-2">
                <button
                  type="button"
                  onClick={onClose}
                  className="px-6 py-3 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white font-bold text-sm shadow-md transition-all cursor-pointer"
                >
                  {tr('العودة للحملات', lang)}
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setSuccessReceipt(null);
                    resetAmountToDefault();
                  }}
                  className="px-5 py-3 rounded-xl border border-slate-300 dark:border-slate-700 text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 text-sm font-semibold transition-all cursor-pointer"
                >
                  {tr('تقديم مساهمة أخرى', lang)}
                </button>
              </div>
            </div>
          ) : (
            /* Donation Form */
            <div className="space-y-6">
              {/* Optional Promotional Campaign Video Teaser */}
              {campaign?.videoUrl && (
                <div className="bg-slate-50 dark:bg-slate-800/60 rounded-2xl border border-slate-200 dark:border-slate-700 overflow-hidden shadow-2xs">
                  <button
                    type="button"
                    onClick={() => setShowVideo(!showVideo)}
                    className="w-full p-3.5 flex items-center justify-between text-start hover:bg-slate-100 dark:hover:bg-slate-700/50 transition-colors cursor-pointer"
                  >
                    <div className="flex items-center gap-2.5">
                      <div className="w-8 h-8 rounded-xl bg-rose-600/15 text-rose-600 dark:text-rose-400 flex items-center justify-center shrink-0">
                        <Play className="w-4 h-4 fill-current translate-x-0.5" />
                      </div>
                      <div>
                        <span className="text-xs sm:text-sm font-bold text-slate-900 dark:text-white block">
                          {tr('مشاهدة الفيديو التعريفي للمشروع', lang)}
                        </span>
                        <span className="text-[11px] text-slate-500 dark:text-slate-400">
                          {tr('شاهد أهداف وتفاصيل الحملة الميدانية بالفيديو', lang)}
                        </span>
                      </div>
                    </div>
                    <div className="flex items-center gap-1.5 text-xs text-rose-600 dark:text-rose-400 font-bold">
                      <span>{showVideo ? tr('إخفاء', lang) : tr('تشغيل الفيديو', lang)}</span>
                      {showVideo ? <ChevronUp className="w-4 h-4" /> : <ChevronDown className="w-4 h-4" />}
                    </div>
                  </button>
                  {showVideo && (
                    <div className="p-3 bg-black border-t border-slate-200 dark:border-slate-700">
                      <div className="rounded-xl overflow-hidden shadow-md">
                        <VideoPlayer
                          url={campaign.videoUrl}
                          title={localizedCampaignTitle}
                          aspectRatio="video"
                          showPlatformBadge={true}
                          autoPlay={true}
                          lang={lang}
                        />
                      </div>
                    </div>
                  )}
                </div>
              )}

              <form onSubmit={handleSubmit} className="space-y-6">
              {/* 1. Contribution Type Section */}
              <div className="bg-slate-50/70 dark:bg-slate-800/40 p-4 sm:p-5 rounded-2xl border border-slate-200 dark:border-slate-700/80">
                <div className="flex items-center justify-between mb-3">
                  <h3 className="text-sm sm:text-base font-bold text-slate-900 dark:text-white flex items-center gap-2">
                    <Layers className="w-5 h-5 text-emerald-600 dark:text-emerald-400" />
                    <span>{tr('نوع المساهمة المالية المتاحة بالنظام', lang)}</span>
                  </h3>
                  <span className="text-xs text-slate-500 dark:text-slate-400">
                    {tr('اختر نوع المساهمة', lang)}
                  </span>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                  {activeTypes.map((type) => {
                    const isSelected = selectedTypeId === type.id;
                    const typeName = resolveField(type.nameAr, getLocalizedText(type, 'name', lang));
                    const typeDesc = type.descriptionAr
                      ? resolveField(type.descriptionAr, getLocalizedText(type, 'description', lang))
                      : '';
                    return (
                      <button
                        key={type.id}
                        type="button"
                        onClick={() => setSelectedTypeId(type.id)}
                        className={`p-3.5 rounded-xl border text-start transition-all flex items-start justify-between cursor-pointer ${
                          isSelected
                            ? 'border-emerald-600 bg-emerald-50 dark:bg-emerald-950/40 text-emerald-900 dark:text-emerald-200 ring-2 ring-emerald-500/20 shadow-sm'
                            : 'border-slate-200 dark:border-slate-700 hover:border-emerald-300 dark:hover:border-slate-600 bg-white dark:bg-slate-800 text-slate-700 dark:text-slate-300'
                        }`}
                      >
                        <div className="flex-1 pe-2">
                          <div className="font-bold text-sm flex items-center gap-1.5">
                            {typeName}
                            {type.isDefault && (
                              <span className="text-[10px] px-1.5 py-0.5 rounded bg-emerald-200 dark:bg-emerald-800 text-emerald-800 dark:text-emerald-200 font-semibold">
                                {tr('افتراضي', lang)}
                              </span>
                            )}
                          </div>
                          {typeDesc ? (
                            <p className="text-xs text-slate-500 dark:text-slate-400 mt-1 line-clamp-2">
                              {typeDesc}
                            </p>
                          ) : (
                            <p className="text-xs text-slate-400 dark:text-slate-500 mt-1">
                              {type.isFinancial ? tr('مساهمة مالية نقدية', lang) : tr('مساهمة عينية / لوجستية', lang)}
                            </p>
                          )}
                          <div className="mt-2">
                            <span className={`text-[10px] font-semibold px-2 py-0.5 rounded-full ${
                              type.isFinancial
                                ? 'bg-emerald-100 dark:bg-emerald-900/50 text-emerald-800 dark:text-emerald-300'
                                : 'bg-blue-100 dark:bg-blue-900/50 text-blue-800 dark:text-blue-300'
                            }`}>
                              {type.isFinancial ? tr('مساهمة مالية', lang) : tr('مساهمة عينية', lang)}
                            </span>
                          </div>
                        </div>
                        <span
                          className={`w-5 h-5 rounded-full border flex items-center justify-center mt-0.5 flex-shrink-0 ${
                            isSelected
                              ? 'border-emerald-600 bg-emerald-600 text-white'
                              : 'border-slate-300 dark:border-slate-600'
                          }`}
                        >
                          {isSelected && <Check className="w-3 h-3 stroke-[3]" />}
                        </span>
                      </button>
                    );
                  })}
                </div>
              </div>

              {/* 2. Choose Donation Amount */}
              {isFinancial && (
                <div className="bg-emerald-50/40 dark:bg-emerald-950/20 p-4 sm:p-5 rounded-2xl border border-emerald-200/80 dark:border-emerald-800/60 space-y-4">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <h3 className="text-sm sm:text-base font-bold text-slate-900 dark:text-white flex items-center gap-2">
                      <Coins className="w-5 h-5 text-amber-500" />
                      <span>{tr('اختر مبلغ التبرع', lang)}</span>
                    </h3>
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="text-xs font-semibold px-2.5 py-0.5 rounded-full bg-emerald-100 dark:bg-emerald-900/60 text-emerald-800 dark:text-emerald-200">
                        {tr('العملة الرسمية:', lang)} {assocCurrencyName} ({assocCurrencyShort})
                      </span>
                      {visitorCurrency.code !== assocCurrency.code && (
                        <span className="text-xs font-bold px-2.5 py-0.5 rounded-full bg-amber-100 dark:bg-amber-900/50 text-amber-800 dark:text-amber-200">
                          {tr('عملة العرض:', lang)} {visitorCurrencyName} ({visitorCurrency.code})
                        </span>
                      )}
                    </div>
                  </div>

                  {/* Predefined Amounts Grid */}
                  <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-6 gap-2 sm:gap-2.5">
                    {availablePresets.map((val) => {
                      const isSelected = amountMode === 'preset' && selectedPreset === val;
                      const showConvertedHint = visitorCurrency.code !== assocCurrency.code;
                      const convertedPreset = showConvertedHint
                        ? convertFromTo(val, assocCurrency.code, visitorCurrency.code)
                        : 0;
                      return (
                        <button
                          key={val}
                          type="button"
                          onClick={() => handleSelectPreset(val)}
                          className={`py-2.5 px-3 rounded-xl font-bold text-xs sm:text-sm transition-all duration-150 flex flex-col items-center justify-center gap-0.5 cursor-pointer border ${
                            isSelected
                              ? 'bg-emerald-600 text-white border-emerald-600 shadow-md ring-2 ring-emerald-500/30 scale-[1.02]'
                              : 'bg-white dark:bg-slate-800 text-slate-800 dark:text-slate-200 border-slate-200 dark:border-slate-700 hover:border-emerald-400 dark:hover:border-emerald-500 hover:bg-emerald-50/50 dark:hover:bg-slate-750'
                          }`}
                        >
                          {showConvertedHint ? (
                            <>
                              <span className="tracking-wide">
                                {formatCurrencyValue(convertedPreset, visitorCurrency.code, lang)}
                              </span>
                              <span className="text-[9px] font-semibold opacity-80">
                                ({val.toLocaleString()} {assocCurrencyShort})
                              </span>
                            </>
                          ) : (
                            <>
                              <span className="tracking-wide">{val.toLocaleString()}</span>
                              <span className="text-[10px] font-normal opacity-80">{assocCurrencyShort}</span>
                            </>
                          )}
                        </button>
                      );
                    })}

                    {/* Other Amount Option Button */}
                    <button
                      id="btn-custom-donation-amount"
                      type="button"
                      onClick={handleSelectCustomMode}
                      className={`py-2.5 px-3 rounded-xl font-bold text-xs sm:text-sm transition-all duration-150 flex flex-col items-center justify-center gap-0.5 cursor-pointer border ${
                        amountMode === 'custom'
                          ? 'bg-amber-600 text-white border-amber-600 shadow-md ring-2 ring-amber-500/30 scale-[1.02]'
                          : 'bg-white dark:bg-slate-800 text-amber-700 dark:text-amber-400 border-dashed border-amber-300 dark:border-amber-700/70 hover:border-amber-500 hover:bg-amber-50/60 dark:hover:bg-amber-950/30'
                      }`}
                    >
                      <span className="flex items-center gap-1">
                        <Edit3 className="w-3.5 h-3.5" />
                        <span>{tr('مبلغ آخر', lang)}</span>
                      </span>
                      <span className="text-[10px] font-normal opacity-80">
                        {amountMode === 'custom' && customValidation.valid
                          ? visitorCurrency.code !== assocCurrency.code
                            ? formatCurrencyValue(
                                convertFromTo(customValidation.amount, assocCurrency.code, visitorCurrency.code),
                                visitorCurrency.code,
                                lang
                              )
                            : formatCurrencyValue(customValidation.amount, assocCurrency.code, lang)
                          : tr('تحديد مبلغ يدوي', lang)}
                      </span>
                    </button>
                  </div>

                  {/* Custom Amount Input Field */}
                  {amountMode === 'custom' && (
                    <div className="pt-2 animate-fadeIn">
                      <div className="bg-white dark:bg-slate-900 p-4 rounded-2xl border-2 border-amber-500/80 dark:border-amber-500/80 shadow-sm space-y-2">
                        <div className="flex items-center justify-between gap-2">
                          <label
                            htmlFor="input-custom-donation-amount"
                            className="block text-xs sm:text-sm font-bold text-slate-800 dark:text-slate-100"
                          >
                            {tr('أدخل مبلغ التبرع يدوياً:', lang)}
                          </label>
                          <span className="text-[11px] font-bold text-amber-700 dark:text-amber-400">
                            {tr('الحد الأدنى:', lang)}{' '}
                            <SmartAmount
                              amount={MIN_DONATION_AMOUNT}
                              baseCurrencyCode={assocCurrency.code}
                              lang={lang}
                              displayMode="visitor"
                            />
                          </span>
                        </div>
                        <div className="relative">
                          <input
                            id="input-custom-donation-amount"
                            ref={customAmountInputRef}
                            type="text"
                            inputMode="decimal"
                            dir="ltr"
                            autoFocus
                            value={customAmountInput}
                            onChange={(e) => handleCustomInputChange(e.target.value)}
                            onBlur={handleCustomInputBlur}
                            placeholder={tr('100 أو أكثر (مثال: 150، 500، 1000)', lang)}
                            aria-invalid={Boolean(customAmountError)}
                            className={`w-full text-lg sm:text-xl font-bold p-3 pe-24 rounded-xl border bg-white dark:bg-slate-900 text-slate-900 dark:text-white outline-none transition-all text-start ${
                              customAmountError
                                ? 'border-rose-500 ring-2 ring-rose-400/25'
                                : 'border-slate-300 dark:border-slate-600 focus:border-amber-500 focus:ring-2 focus:ring-amber-500/20'
                            }`}
                          />
                          <span className="absolute end-3 top-1/2 -translate-y-1/2 text-sm font-bold text-slate-600 dark:text-slate-300 pointer-events-none">
                            {assocCurrencyShort}
                          </span>
                        </div>

                        {/* Live Validation Guidance & Error Alert */}
                        {customAmountError ? (
                          <div
                            role="alert"
                            id="donation-amount-error-alert"
                            className="p-2.5 rounded-xl bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-800/70 text-xs text-rose-700 dark:text-rose-300 font-bold flex items-center gap-2 mt-1 animate-fadeIn"
                          >
                            <AlertCircle className="w-4 h-4 flex-shrink-0 text-rose-600 dark:text-rose-400" />
                            <span>{customAmountError}</span>
                          </div>
                        ) : customValidation.valid ? (
                          <p className="text-[11px] text-emerald-700 dark:text-emerald-400 font-semibold flex items-center gap-1.5">
                            <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400 shrink-0" />
                            <span className="inline-flex flex-wrap items-center gap-1">
                              <span>{tr('مبلغ صالح ومعتمد:', lang)}</span>
                              <SmartAmount amount={customValidation.amount} baseCurrencyCode={assocCurrency.code} lang={lang} displayMode="visitor" />
                            </span>
                          </p>
                        ) : (
                          <p className="text-[11px] text-slate-500 dark:text-slate-400 flex items-center gap-1.5">
                            <AlertCircle className="w-3.5 h-3.5 text-amber-500 shrink-0" />
                            <span>{minDonationErrorText}. {tr('يرجى إدخال مبلغ لا يقل عن 100', lang)} {assocCurrencyShort}.</span>
                          </p>
                        )}
                      </div>
                    </div>
                  )}

                  {/* Prominent Live Selected Amount Display Banner */}
                  <div
                    id="selected-donation-amount-banner"
                    className={`p-3.5 rounded-xl border flex items-center justify-between gap-3 transition-colors ${
                      isAmountValid
                        ? 'bg-white dark:bg-slate-900 border-emerald-300 dark:border-emerald-700 shadow-2xs'
                        : 'bg-rose-50/70 dark:bg-rose-950/30 border-rose-300 dark:border-rose-800'
                    }`}
                  >
                    <div className="flex items-center gap-2 text-xs sm:text-sm font-bold text-slate-800 dark:text-slate-200">
                      {isAmountValid ? (
                        <CheckCircle2 className="w-4 h-4 text-emerald-600 dark:text-emerald-400 shrink-0" />
                      ) : (
                        <AlertCircle className="w-4 h-4 text-rose-600 dark:text-rose-400 shrink-0" />
                      )}
                      <span>{tr('مبلغ التبرع المحدد:', lang)}</span>
                    </div>
                    <div
                      id="selected-donation-amount-value"
                      className={`px-3.5 py-1.5 rounded-lg font-black text-sm sm:text-base ${
                        isAmountValid
                          ? 'bg-emerald-100 dark:bg-emerald-900/60 text-emerald-800 dark:text-emerald-200 border border-emerald-200 dark:border-emerald-700'
                          : 'bg-rose-100 dark:bg-rose-900/60 text-rose-700 dark:text-rose-300 border border-rose-200 dark:border-rose-700'
                      }`}
                    >
                      {isAmountValid ? (
                        <SmartAmount
                          amount={effectiveAmount}
                          baseCurrencyCode={assocCurrency.code}
                          lang={lang}
                          displayMode="visitor"
                          equivalentClassName="text-xs font-bold opacity-85"
                        />
                      ) : (
                        `${tr('الحد الأدنى 100', lang)} ${assocCurrencyShort}`
                      )}
                    </div>
                  </div>
                </div>
              )}

              {/* 3. Donor Details */}
              <div className="space-y-3">
                <div className="flex items-center justify-between">
                  <label className="text-sm font-bold text-slate-800 dark:text-slate-200">
                    {tr('بيانات المتبرع', lang)}
                  </label>
                  {/* Anonymous Donor Checkbox */}
                  <label className="flex items-center gap-2 text-xs font-semibold text-emerald-700 dark:text-emerald-400 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={isAnonymous}
                      onChange={(e) => setIsAnonymous(e.target.checked)}
                      className="rounded text-emerald-600 focus:ring-emerald-500 cursor-pointer w-4 h-4"
                    />
                    {tr('التبرع باسم «فاعل خير» (مجهول الاسم)', lang)}
                  </label>
                </div>

                {!isAnonymous ? (
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <div>
                      <input
                        type="text"
                        required={!isAnonymous}
                        value={donorName}
                        onChange={(e) => setDonorName(e.target.value)}
                        placeholder={tr('الاسم الكامل للمتبرع *', lang)}
                        className="w-full p-3 text-sm rounded-xl border border-slate-300 dark:border-slate-600 bg-white dark:bg-slate-800 text-slate-900 dark:text-white focus:ring-2 focus:ring-emerald-500 outline-none"
                      />
                    </div>
                    <div>
                      <input
                        type="tel"
                        value={donorPhone}
                        onChange={(e) => setDonorPhone(e.target.value)}
                        placeholder={tr('رقم الواتساب (اختياري)', lang)}
                        className="w-full p-3 text-sm rounded-xl border border-slate-300 dark:border-slate-600 bg-white dark:bg-slate-800 text-slate-900 dark:text-white focus:ring-2 focus:ring-emerald-500 outline-none"
                      />
                    </div>
                  </div>
                ) : (
                  <div className="p-3 bg-emerald-50 dark:bg-emerald-950/30 rounded-xl border border-emerald-200 dark:border-emerald-800 text-xs text-emerald-800 dark:text-emerald-300 flex items-center gap-2">
                    <ShieldCheck className="w-4 h-4 text-emerald-600 flex-shrink-0" />
                    <span>{tr('سيتم إخفاء اسمك وعرض مساهمتك في قائمة المتبرعين تحت اسم «فاعل خير».', lang)}</span>
                  </div>
                )}
              </div>

              {/* 4. Payment Method & Association Bank Info */}
              {isFinancial && (
                <div className="space-y-2">
                  <label className="text-sm font-bold text-slate-800 dark:text-slate-200 block">
                    {tr('طريقة دفع المساهمة', lang)}
                  </label>
                  <div className="grid grid-cols-3 gap-2">
                    {[
                      { id: 'bank_transfer', label: tr('تحويل بنكي', lang), desc: tr('عبر تطبيق البنك', lang) },
                      { id: 'cash', label: tr('نقداً', lang), desc: tr('بمقر الجمعية', lang) },
                      { id: 'check', label: tr('شيك بنكي', lang), desc: tr('باسم الجمعية', lang) },
                    ].map((m) => (
                      <button
                        key={m.id}
                        type="button"
                        onClick={() => setPaymentMethod(m.id as any)}
                        className={`p-2.5 rounded-xl border text-center transition-all cursor-pointer ${
                          paymentMethod === m.id
                            ? 'border-emerald-600 bg-emerald-50/80 dark:bg-emerald-950/40 text-emerald-800 dark:text-emerald-200 font-bold'
                            : 'border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-400 hover:border-slate-300 bg-white dark:bg-slate-800'
                        }`}
                      >
                        <span className="text-xs sm:text-sm block font-semibold">{m.label}</span>
                        <span className="text-[10px] text-slate-400 block mt-0.5">{m.desc}</span>
                      </button>
                    ))}
                  </div>

                  {/* Bank Details Display */}
                  {paymentMethod === 'bank_transfer' && (
                    <div className="space-y-3 mt-2">
                      {(effectiveBank.ribBank || effectiveBank.ibanBank) && (
                        <div className="p-3 bg-slate-50 dark:bg-slate-800/80 rounded-xl border border-slate-200 dark:border-slate-700 text-xs space-y-2.5">
                          <div className="flex items-center gap-1.5 font-semibold text-slate-700 dark:text-slate-300">
                            <Building className="w-3.5 h-3.5 text-emerald-600" />
                            <span>{tr('الحساب البنكي الرسمي للجمعية', lang)} ({effectiveBank.bankName}):</span>
                          </div>

                          <div>
                            <div className="flex items-center justify-between mb-1">
                              <span className="text-[11px] font-semibold text-slate-600 dark:text-slate-400">
                                {tr('رقم الحساب البنكي (RIB):', lang)}
                              </span>
                              <button
                                type="button"
                                onClick={handleCopyRib}
                                className="flex items-center gap-1 text-emerald-600 dark:text-emerald-400 hover:underline cursor-pointer font-semibold"
                              >
                                {copiedRib ? <Check className="w-3 h-3" /> : <Copy className="w-3 h-3" />}
                                {copiedRib ? tr('تم النسخ!', lang) : tr('نسخ رقم الحساب', lang)}
                              </button>
                            </div>
                            <div className="font-mono font-bold text-slate-900 dark:text-white text-sm bg-white dark:bg-slate-900 p-2 rounded-lg border border-slate-200 dark:border-slate-700 tracking-wider text-center select-all" dir="ltr">
                              {effectiveBank.ribBank}
                            </div>
                          </div>

                          <div className="pt-2 border-t border-slate-200 dark:border-slate-700">
                            <div className="flex items-center justify-between mb-1">
                              <span className="text-[11px] font-semibold text-slate-600 dark:text-slate-400">
                                {tr('رقم الحساب البنكي الدولي (IBAN):', lang)}
                              </span>
                              {effectiveBank.ibanBank && (
                                <button
                                  type="button"
                                  onClick={handleCopyIban}
                                  className="flex items-center gap-1 text-emerald-600 dark:text-emerald-400 hover:underline cursor-pointer font-semibold"
                                >
                                  {copiedIban ? <Check className="w-3 h-3" /> : <Copy className="w-3 h-3" />}
                                  {copiedIban ? tr('تم النسخ!', lang) : tr('نسخ رقم الحساب الدولي (IBAN)', lang)}
                                </button>
                              )}
                            </div>
                            <div
                              className={`bg-white dark:bg-slate-900 p-2 rounded-lg border border-slate-200 dark:border-slate-700 text-center select-all ${effectiveBank.ibanBank ? 'font-mono font-bold text-slate-900 dark:text-white text-sm tracking-wider' : 'text-slate-400 dark:text-slate-500 text-xs font-medium'}`}
                              dir={effectiveBank.ibanBank ? 'ltr' : undefined}
                            >
                              {effectiveBank.ibanBank || tr('غير مسجل حالياً', lang)}
                            </div>
                          </div>
                        </div>
                      )}

                      {/* Optional Payment Proof Upload Field */}
                      <div className="p-3.5 rounded-2xl border border-emerald-200/80 dark:border-emerald-800/60 bg-emerald-50/40 dark:bg-emerald-950/20 space-y-2.5">
                        <div className="flex items-center justify-between gap-2">
                          <label className="text-xs sm:text-sm font-bold text-slate-800 dark:text-slate-200 flex items-center gap-1.5">
                            <ImageIcon className="w-4 h-4 text-emerald-600 dark:text-emerald-400 flex-shrink-0" />
                            <span>{tr('إرفاق صورة إثبات الدفع (اختياري)', lang)}</span>
                          </label>
                          <span className="text-[10px] font-semibold px-2 py-0.5 rounded-md bg-white dark:bg-slate-800 text-slate-500 dark:text-slate-400 border border-slate-200 dark:border-slate-700">
                            JPG, JPEG, PNG, WEBP
                          </span>
                        </div>

                        <p className="text-[11px] text-slate-500 dark:text-slate-400 leading-relaxed">
                          {tr('يمكنك إرفاق صورة وصل التحويل البنكي من معرض الصور أو ملفات جهازك لتوثيق العملية، أو إتمام التبرع مباشرة دون إرفاق صورة.', lang)}
                        </p>

                        <input
                          ref={proofFileInputRef}
                          type="file"
                          accept=".jpg,.jpeg,.png,.webp,image/jpeg,image/png,image/webp"
                          onChange={handleProofFileChange}
                          className="hidden"
                        />

                        {!proofImagePreview ? (
                          <button
                            type="button"
                            onClick={handleOpenProofFilePicker}
                            disabled={isUploadingProof}
                            className="w-full py-2.5 px-4 rounded-xl border-2 border-dashed border-emerald-300 dark:border-emerald-700 hover:border-emerald-500 bg-white dark:bg-slate-800/90 hover:bg-emerald-50/60 dark:hover:bg-slate-800 text-emerald-700 dark:text-emerald-300 font-bold text-xs sm:text-sm transition-all flex items-center justify-center gap-2 cursor-pointer shadow-2xs"
                          >
                            <Upload className="w-4 h-4 text-emerald-600 dark:text-emerald-400" />
                            <span>{tr('رفع صورة', lang)}</span>
                          </button>
                        ) : (
                          <div className="space-y-2.5 bg-white dark:bg-slate-900 p-3 rounded-xl border border-slate-200 dark:border-slate-700">
                            <div className="relative rounded-lg overflow-hidden border border-slate-200 dark:border-slate-700 bg-slate-100 dark:bg-slate-800 max-h-48 flex items-center justify-center">
                              <img
                                src={proofImagePreview}
                                alt={tr('معاينة إثبات الدفع', lang)}
                                className="max-h-48 w-auto object-contain mx-auto"
                              />
                              {isUploadingProof && (
                                <div className="absolute inset-0 bg-black/50 backdrop-blur-2xs flex flex-col items-center justify-center text-white text-xs font-bold gap-1.5">
                                  <span>{tr('جاري حفظ الصورة...', lang)} {proofUploadProgress ? `${proofUploadProgress}%` : ''}</span>
                                </div>
                              )}
                            </div>

                            <div className="flex items-center justify-between gap-2 pt-1">
                              <span className="text-[11px] text-emerald-700 dark:text-emerald-400 font-semibold truncate flex items-center gap-1">
                                <CheckCircle2 className="w-3.5 h-3.5 flex-shrink-0" />
                                <span className="truncate">{proofFileName || tr('تم إرفاق صورة إثبات الدفع', lang)}</span>
                              </span>

                              <div className="flex items-center gap-2 flex-shrink-0">
                                <button
                                  type="button"
                                  onClick={handleOpenProofFilePicker}
                                  disabled={isUploadingProof}
                                  className="px-2.5 py-1.5 rounded-lg bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-200 text-xs font-bold flex items-center gap-1 transition cursor-pointer"
                                >
                                  <RefreshCw className="w-3.5 h-3.5" />
                                  <span>{tr('تغيير الصورة', lang)}</span>
                                </button>
                                <button
                                  type="button"
                                  onClick={handleRemoveProofImage}
                                  disabled={isUploadingProof}
                                  className="px-2.5 py-1.5 rounded-lg bg-rose-50 dark:bg-rose-950/40 hover:bg-rose-100 text-rose-600 dark:text-rose-400 text-xs font-bold flex items-center gap-1 transition cursor-pointer border border-rose-200/60 dark:border-rose-800/50"
                                >
                                  <Trash2 className="w-3.5 h-3.5" />
                                  <span>{tr('حذف الصورة', lang)}</span>
                                </button>
                              </div>
                            </div>
                          </div>
                        )}
                      </div>
                    </div>
                  )}
                </div>
              )}

              {/* 5. Notes - hidden if bank transfer is selected */}
              {(!isFinancial || paymentMethod !== 'bank_transfer') && (
                <div>
                  <label className="text-xs font-semibold text-slate-600 dark:text-slate-400 block mb-1">
                    {tr('ملاحظة إضافية (اختياري)', lang)}
                  </label>
                  <textarea
                    rows={2}
                    value={notes}
                    onChange={(e) => setNotes(e.target.value)}
                    placeholder={tr('وقت التسليم، أو أي تفاصيل إضافية...', lang)}
                    className="w-full p-2.5 text-xs sm:text-sm rounded-xl border border-slate-300 dark:border-slate-600 bg-white dark:bg-slate-800 text-slate-900 dark:text-white focus:ring-2 focus:ring-emerald-500 outline-none"
                  />
                </div>
              )}

              {/* Live Confirmation Summary & Submit Button */}
              <div className="pt-2 space-y-3">
                {isFinancial && (
                  <div className="p-3.5 rounded-2xl bg-slate-50 dark:bg-slate-800/70 border border-slate-200 dark:border-slate-700 flex items-center justify-between gap-2 text-xs">
                    <div className="space-y-0.5">
                      <span className="text-slate-500 dark:text-slate-400 block">
                        {tr('ملخص التأكيد وإتمام الدفع', lang)} ({paymentMethod === 'bank_transfer' ? tr('تحويل بنكي', lang) : paymentMethod === 'cash' ? tr('نقداً', lang) : tr('شيك بنكي', lang)})
                      </span>
                      <span className="font-bold text-slate-800 dark:text-slate-200 block">
                        {currentTypeLabel}
                      </span>
                    </div>
                    <div className="text-end shrink-0">
                      <span className="text-[10px] text-slate-500 dark:text-slate-400 block">{tr('المبلغ المعتمد', lang)}</span>
                      <span className={`text-sm sm:text-base font-black ${isAmountValid ? 'text-emerald-700 dark:text-emerald-400' : 'text-rose-600 dark:text-rose-400'}`}>
                        {isAmountValid ? (
                          <SmartAmount
                            amount={effectiveAmount}
                            baseCurrencyCode={assocCurrency.code}
                            lang={lang}
                            displayMode="visitor"
                            layout="stacked"
                          />
                        ) : (
                          tr('غير محدد', lang)
                        )}
                      </span>
                    </div>
                  </div>
                )}

                <button
                  id="btn-confirm-donation-submit"
                  type="submit"
                  disabled={isSubmitting}
                  aria-disabled={isSubmitting || !isAmountValid}
                  className={`w-full py-4 px-6 rounded-2xl font-bold text-base shadow-lg transition-all flex items-center justify-center gap-2 cursor-pointer ${
                    isSubmitting
                      ? 'bg-slate-400 dark:bg-slate-700 text-white cursor-not-allowed'
                      : isAmountValid
                      ? 'bg-emerald-600 hover:bg-emerald-700 text-white shadow-emerald-700/20'
                      : 'bg-slate-300 hover:bg-slate-400 dark:bg-slate-700 dark:hover:bg-slate-600 text-slate-700 dark:text-slate-200'
                  }`}
                >
                  {isSubmitting ? (
                    <span>{tr('جاري معالجة وتوثيق التبرع...', lang)}</span>
                  ) : (
                    <>
                      <Sparkles className="w-5 h-5 text-amber-300" />
                      <span>
                        {tr('تأكيد التبرع والمساهمة', lang)}
                        {isFinancial && isAmountValid
                          ? visitorCurrency.code !== assocCurrency.code
                            ? ` (${formatCurrencyValue(
                                convertFromTo(effectiveAmount, assocCurrency.code, visitorCurrency.code),
                                visitorCurrency.code,
                                lang
                              )})`
                            : ` (${formatCurrencyValue(effectiveAmount, assocCurrency.code, lang)})`
                          : ''}
                      </span>
                    </>
                  )}
                </button>
              </div>
            </form>
          </div>
        )}
        </div>
      </div>
    </div>
  );
};
