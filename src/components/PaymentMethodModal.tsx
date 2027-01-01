import React, { useState, useEffect, useRef } from 'react';
import { 
  X, 
  Building2, 
  Wallet, 
  CreditCard, 
  CheckCircle2, 
  Upload, 
  Copy, 
  Check, 
  AlertCircle, 
  Lock, 
  ShieldCheck, 
  Sparkles, 
  ArrowRight,
  ExternalLink,
  DollarSign,
  Globe,
  Smartphone,
  HelpCircle,
  QrCode,
  Eye,
  Download,
  Image as ImageIcon,
  Trash2,
  RefreshCw,
  Send,
  ZoomIn
} from 'lucide-react';
import { AssociationTenant, PaymentMethod, PlatformSupportSettings, CustomSupportPaymentMethod, SupportedCurrency, TenantPaymentRecord, PlatformPaymentSettings } from '../types';
import { 
  getActivationFeeForCountry, 
  getPlatformPaymentSettings,
  syncPlatformPaymentSettingsFromBackend,
  submitTenantPayment,
  getAllTenantPayments,
  saveAllTenantPayments,
  syncPaymentsFromBackend
} from '../paymentStorage';
import { getAllTenants, saveAllTenants, syncTenantsFromBackend } from '../tenantStorage';
import {
  getPlatformSupportSettings,
  syncPlatformSupportSettingsFromBackend,
} from '../platformSupportStorage';
import { PayPalCheckoutButton } from './PayPalCheckoutButton';
import { CardBrandLogos } from './CardBrandLogos';
import { getEffectiveAuthTokenForTenant } from '../authSessionClient';
import { getFirebaseIdTokenHeader } from '../firebase';
import { ensurePermanentImageUrl } from '../api/imageApi';
import {
  syncAdCampaignRequestToFirestore,
  syncTenantPaymentToFirestore,
  syncTenantStatusToFirestore,
} from '../utils/paymentFirestoreSync';
import { isPaymentMethodAllowedInCountry } from '../data/countriesData';
import { createOrUpdateAdCampaignRequest, fetchAdCampaignRequestsFromServer } from '../adCampaignStorage';
import { 
  validateReceiptFile, 
  getDeviceReceiptAcceptAttribute,
  normalizeReceiptFileName,
  formatFileSize 
} from '../utils/receiptPicker';
import {
  optimizeImageToWebP,
  isRasterImageMimeOrName,
  isOversizedImageError,
  OVERSIZED_IMAGE_ERROR_MESSAGE,
} from '../utils/webpImageOptimizer';
import { useLanguage } from '../context/LanguageContext';
import { tr } from '../i18n/tr';
import { getLocalizedAssociationName } from '../utils/languageEngine';
import { PaymentVerifiedConfirmationBanner } from './PaymentVerifiedConfirmationBanner';
import { CommissionBreakdownCard } from './CommissionBreakdownCard';
import {
  computeGatewayMarkupAmounts,
  previewOnlineGatewayCommission,
  roundCommissionCurrency,
} from '../utils/paymentCommissionEngine';
import {
  clearCreateAdDraft,
  clearPrePaymentStateSnapshot,
  getCurrentSafeInternalPath,
  getPaymentPurposeArabicLabel,
  openVerifiedPaymentConfirmationPage,
  savePrePaymentStateSnapshot,
} from '../utils/paymentReturnState';
import {
  clearReceiptDraftStorage,
  loadReceiptDraftSync,
  loadReceiptProofFromIdb,
  saveReceiptDraftSync,
} from '../utils/receiptDraftStorage';

interface PaymentModalDraftData {
  selectedMethod?: PaymentMethod | null;
  step?: 'select' | 'details' | 'success';
  txnRef?: string;
  notes?: string;
}

interface PaymentMethodModalProps {
  isOpen: boolean;
  onClose: () => void;
  tenant: AssociationTenant;
  onPaymentSubmitted: () => void;
  mode?: 'activation' | 'renewal' | 'ad_campaign';
  initialMethod?: PaymentMethod | null;
  customAmount?: number;
  customCurrency?: SupportedCurrency;
  adCampaignData?: {
    requestId?: string;
    startDate: string;
    endDate: string;
    monthsCount: number;
    campaignTitle?: string;
    campaignBannerUrl?: string;
  };
}

export const PaymentMethodModal: React.FC<PaymentMethodModalProps> = ({
  isOpen,
  onClose,
  tenant,
  onPaymentSubmitted,
  mode = 'activation',
  initialMethod = null,
  customAmount,
  customCurrency,
  adCampaignData,
}) => {
  const { lang, dir } = useLanguage();
  const localizedTenantName = getLocalizedAssociationName(tenant, lang);
  const isRenewal = mode === 'renewal';
  const isAdCampaign = mode === 'ad_campaign';

  // Unified settings directly from platformSupportStorage (Single source of truth)
  const [settings, setSettings] = useState<PlatformSupportSettings>(() => getPlatformSupportSettings());
  const [paymentSettings, setPaymentSettings] = useState<PlatformPaymentSettings>(() => getPlatformPaymentSettings());

  useEffect(() => {
    let active = true;
    const syncLatest = () => {
      syncPlatformPaymentSettingsFromBackend(true)
        .then((synced) => {
          if (active && synced) setPaymentSettings(synced);
        })
        .catch(() => {});
      syncPlatformSupportSettingsFromBackend(true)
        .then((synced) => {
          if (active && synced) setSettings(synced);
        })
        .catch(() => {});
    };

    syncLatest();

    const handler = (e: any) => {
      if (e?.detail) {
        setSettings(e.detail);
      } else {
        setSettings(getPlatformSupportSettings());
      }
    };
    const paymentSettingsHandler = (e: any) => {
      setPaymentSettings(e?.detail || getPlatformPaymentSettings());
      setSettings(getPlatformSupportSettings());
    };
    window.addEventListener('platform-support-settings-updated', handler);
    window.addEventListener('platform-payment-settings-updated', paymentSettingsHandler);
    return () => {
      active = false;
      window.removeEventListener('platform-support-settings-updated', handler);
      window.removeEventListener('platform-payment-settings-updated', paymentSettingsHandler);
    };
  }, [isOpen]);

  const defaultFeeInfo = getActivationFeeForCountry(tenant.country, paymentSettings);

  const effectiveAmount = customAmount !== undefined ? customAmount : defaultFeeInfo.amount;
  const effectiveCurrency = customCurrency || defaultFeeInfo.currency;
  const formattedFee = customAmount !== undefined 
    ? `${effectiveAmount.toLocaleString()} ${effectiveCurrency}` 
    : defaultFeeInfo.formatted;

  const allowBank = Boolean(settings.bankAccount?.enabled && isPaymentMethodAllowedInCountry(settings.bankAccount, tenant.country));
  const allowCihBank = Boolean(settings.cihBankAccount?.enabled && isPaymentMethodAllowedInCountry(settings.cihBankAccount, tenant.country));
  const allowCashPlus = Boolean(settings.cashPlus?.enabled && isPaymentMethodAllowedInCountry(settings.cashPlus, tenant.country));
  const allowCreditCard = Boolean(settings.creditCard?.enabled && isPaymentMethodAllowedInCountry(settings.creditCard, tenant.country));
  const allowPaypal = Boolean(settings.paypal?.enabled && isPaymentMethodAllowedInCountry(settings.paypal, tenant.country));
  const enabledCustomMethods = (settings.customMethods || []).filter(
    (m) => m.enabled && isPaymentMethodAllowedInCountry(m, tenant.country)
  );
  const hasAnyMethodEnabled =
    allowBank || allowCihBank || allowCashPlus || allowCreditCard || allowPaypal || enabledCustomMethods.length > 0;

  const defaultPreferredMethod: PaymentMethod | null = allowPaypal
    ? 'paypal'
    : allowCreditCard
    ? 'credit_card'
    : allowBank
    ? 'bank_transfer'
    : allowCihBank
    ? 'bank_transfer_cih'
    : allowCashPlus
    ? 'cash_plus'
    : enabledCustomMethods[0]?.id || null;

  const draftStorageKey = `syomax_payment_modal_draft_${tenant.id}_${mode}`;
  const initialDraft = React.useMemo(
    () => loadReceiptDraftSync<PaymentModalDraftData>(draftStorageKey),
    [draftStorageKey]
  );

  const [selectedMethod, setSelectedMethod] = useState<PaymentMethod | null>(
    () => initialMethod || initialDraft?.data?.selectedMethod || defaultPreferredMethod
  );
  const [step, setStep] = useState<'select' | 'details' | 'success'>(
    () => {
      if (initialMethod) return 'details';
      if (initialDraft?.data?.step && initialDraft.data.step !== 'success') {
        return initialDraft.data.step;
      }
      return defaultPreferredMethod ? 'details' : 'select';
    }
  );

  const onlineCardPaypalMarkup = computeGatewayMarkupAmounts({
    originalAmount: effectiveAmount,
    originalCurrency: effectiveCurrency,
    targetCurrency: effectiveCurrency === 'MAD' ? 'USD' : effectiveCurrency,
    exchangeRate: paymentSettings.exchangeRate || 10,
    paymentMethod: selectedMethod === 'credit_card' ? 'credit_card' : 'paypal',
  });

  // Reset state cleanly when modal opens ONLY if no saved draft is preserved
  const prePaymentScrollYRef = useRef<number>(0);
  const pendingActivationCallbackRef = useRef<boolean>(false);
  const wasOpenRef = useRef<boolean>(false);

  // Form states
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [proofFile, setProofFile] = useState<{ name: string; url: string; size: string; file?: File } | null>(() => {
    if (initialDraft?.proofUrl) {
      return {
        name: initialDraft.proofName || 'receipt.webp',
        url: initialDraft.proofUrl,
        size: initialDraft.proofSize || '',
      };
    }
    try {
      const cached = sessionStorage.getItem(`chayef_temp_payment_proof_${tenant.id}`);
      return cached ? JSON.parse(cached) : null;
    } catch {
      return null;
    }
  });
  const [isProcessingProof, setIsProcessingProof] = useState(false);
  const [txnRef, setTxnRef] = useState(() => initialDraft?.data?.txnRef || '');
  const [notes, setNotes] = useState(() => initialDraft?.data?.notes || '');
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [uploadProgress, setUploadProgress] = useState(0);
  const [previewModalOpen, setPreviewModalOpen] = useState(false);
  const [errorMessage, setErrorMessage] = useState('');
  const [isPayPalConfirmedSuccess, setIsPayPalConfirmedSuccess] = useState(false);
  const [confirmedPeriodInfo, setConfirmedPeriodInfo] = useState<{ periodStart?: string; periodEnd?: string; ref?: string } | null>(null);
  const [verifiedGatewayMeta, setVerifiedGatewayMeta] = useState<{
    orderId: string;
    transactionId: string;
    methodType: 'card' | 'paypal';
    originalAmount?: number;
    amount: number;
    currency: string;
    message?: string;
    commissionRate?: number;
    commissionAmount?: number;
    netAmount?: number;
    paidOriginalAmount?: number;
    paidGrossAmount?: number;
    paidCommissionAmount?: number;
    paidNetAmount?: number;
    paidCurrency?: string;
  } | null>(null);

  // Native Gallery / File Input References (no camera invocation)
  const bankFileInputRef = useRef<HTMLInputElement | null>(null);
  const cihBankFileInputRef = useRef<HTMLInputElement | null>(null);
  const cashPlusFileInputRef = useRef<HTMLInputElement | null>(null);
  const customFileInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (isOpen) {
      if (!wasOpenRef.current || initialMethod) {
        wasOpenRef.current = true;
        prePaymentScrollYRef.current =
          typeof window !== 'undefined' ? Math.max(0, Math.round(window.scrollY || 0)) : 0;
        pendingActivationCallbackRef.current = false;
        setErrorMessage('');
        setIsPayPalConfirmedSuccess(false);
        setConfirmedPeriodInfo(null);
        setVerifiedGatewayMeta(null);

        const activeDraft = loadReceiptDraftSync<PaymentModalDraftData>(draftStorageKey);
        if (initialMethod) {
          setSelectedMethod(initialMethod);
          setStep('details');
        } else if (activeDraft?.data?.selectedMethod) {
          setSelectedMethod(activeDraft.data.selectedMethod);
          setStep(activeDraft.data.step && activeDraft.data.step !== 'success' ? activeDraft.data.step : 'details');
          if (typeof activeDraft.data.txnRef === 'string') setTxnRef(activeDraft.data.txnRef);
          if (typeof activeDraft.data.notes === 'string') setNotes(activeDraft.data.notes);
          if (activeDraft.proofUrl && !proofFile) {
            setProofFile({
              name: activeDraft.proofName || 'receipt.webp',
              url: activeDraft.proofUrl,
              size: activeDraft.proofSize || '',
            });
          }
        } else {
          setTxnRef('');
          setNotes('');
          const resolvedMethod = defaultPreferredMethod;
          setSelectedMethod(resolvedMethod);
          setStep(resolvedMethod ? 'details' : 'select');
        }
      }
    } else {
      wasOpenRef.current = false;
    }
  }, [isOpen, initialMethod, draftStorageKey]);

  // Recover oversized receipt proof from IndexedDB once when opening if returning from mobile gallery
  const idbRecoveryDoneRef = useRef<boolean>(false);
  useEffect(() => {
    if (!isOpen) {
      idbRecoveryDoneRef.current = false;
      return;
    }
    if (idbRecoveryDoneRef.current || proofFile) {
      idbRecoveryDoneRef.current = true;
      return;
    }
    idbRecoveryDoneRef.current = true;
    let active = true;
    loadReceiptProofFromIdb(draftStorageKey)
      .then((stored) => {
        if (!active || !stored?.url) return;
        setProofFile({
          name: stored.name || 'receipt.webp',
          url: stored.url,
          size: stored.size || '',
        });
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [isOpen, draftStorageKey]);

  // Persist active payment modal draft & selected proof image continuously while open
  useEffect(() => {
    if (!isOpen || step === 'success') return;
    saveReceiptDraftSync<PaymentModalDraftData>(
      draftStorageKey,
      {
        selectedMethod,
        step,
        txnRef,
        notes,
      },
      proofFile ? { url: proofFile.url, name: proofFile.name, size: proofFile.size } : null
    );
  }, [isOpen, step, draftStorageKey, selectedMethod, txnRef, notes, proofFile]);

  const handleExplicitClose = () => {
    clearReceiptDraftStorage(draftStorageKey);
    try {
      sessionStorage.removeItem(`chayef_temp_payment_proof_${tenant.id}`);
    } catch {}
    setPreviewModalOpen(false);
    onClose();
  };

  // Save preview data to sessionStorage & IndexedDB when changed (excluding non-serializable File)
  const updateProofFile = (fileData: { name: string; url: string; size: string; file?: File } | null) => {
    setProofFile(fileData);
    saveReceiptDraftSync<PaymentModalDraftData>(
      draftStorageKey,
      { selectedMethod, step, txnRef, notes },
      fileData ? { url: fileData.url, name: fileData.name, size: fileData.size } : null
    );
    try {
      if (fileData && fileData.url.length <= 1_800_000) {
        sessionStorage.setItem(
          `chayef_temp_payment_proof_${tenant.id}`,
          JSON.stringify({
            name: fileData.name,
            url: fileData.url,
            size: fileData.size,
          })
        );
      } else if (!fileData) {
        sessionStorage.removeItem(`chayef_temp_payment_proof_${tenant.id}`);
      }
    } catch (e) {
      console.warn('Could not save proof to sessionStorage:', e);
    }
  };

  if (!isOpen) return null;

  const handleCopy = (text: string, key: string) => {
    navigator.clipboard.writeText(text);
    setCopiedKey(key);
    setTimeout(() => setCopiedKey(null), 2500);
  };

  const handleReceiptFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    try {
      e.target.value = '';
    } catch {}
    if (!file) return;

    processSelectedReceiptFile(file);
  };

  const processSelectedReceiptFile = (file: File) => {
    const validation = validateReceiptFile(file);
    if (!validation.valid) {
      setErrorMessage(
        validation.error || tr('صيغة الملف غير مدعومة. يرجى اختيار صورة لوصل الدفع (JPG, JPEG, PNG, WebP) أو ملف PDF من جهازك.', lang)
      );
      return;
    }

    const normalizedName = normalizeReceiptFileName(file);
    setErrorMessage('');
    setIsProcessingProof(true);

    if (isRasterImageMimeOrName(file.type, normalizedName)) {
      (async () => {
        try {
          const optimized = await optimizeImageToWebP(file, {
            category: 'payment_proofs',
            fileName: normalizedName,
            includeDataUrl: true,
          });
          updateProofFile({
            name: optimized.fileName,
            url: optimized.dataUrl || '',
            size: formatFileSize(optimized.compressedSize),
            file: optimized.file,
          });
          setErrorMessage('');
          setUploadProgress(0);
        } catch (err: any) {
          updateProofFile(null);
          const isHeic =
            /\.(heic|heif)$/i.test(normalizedName) ||
            String(file.type).toLowerCase().includes('heic') ||
            String(file.type).toLowerCase().includes('heif');
          setErrorMessage(
            isOversizedImageError(err)
              ? tr(OVERSIZED_IMAGE_ERROR_MESSAGE, lang)
              : isHeic
                ? tr('صيغة HEIC غير مدعومة في هذا المتصفح. يرجى اختيار صورة بصيغة JPG أو PNG أو WebP من معرض الهاتف.', lang)
                : err?.message || tr('تعذر قراءة ملف الوصل المختار من جهازك.', lang)
          );
        } finally {
          setIsProcessingProof(false);
        }
      })();
      return;
    }

    const reader = new FileReader();
    reader.onload = (event) => {
      const dataUrl = event.target?.result as string;
      updateProofFile({
        name: normalizedName,
        url: dataUrl,
        size: formatFileSize(file.size),
        file,
      });
      setErrorMessage('');
      setUploadProgress(0);
      setIsProcessingProof(false);
    };
    reader.onerror = () => {
      setIsProcessingProof(false);
      setErrorMessage(tr('تعذر قراءة ملف الوصل المختار من جهازك.', lang));
    };
    reader.readAsDataURL(file);
  };

  const handleReceiptDrop = (e: React.DragEvent<HTMLElement>) => {
    e.preventDefault();
    e.stopPropagation();
    const file = e.dataTransfer.files?.[0];
    if (file) {
      processSelectedReceiptFile(file);
    }
  };

  const handleRemoveReceipt = () => {
    updateProofFile(null);
    setUploadProgress(0);
    if (bankFileInputRef.current) bankFileInputRef.current.value = '';
    if (cihBankFileInputRef.current) cihBankFileInputRef.current.value = '';
    if (cashPlusFileInputRef.current) cashPlusFileInputRef.current.value = '';
    if (customFileInputRef.current) customFileInputRef.current.value = '';
  };

  const handleSelectMethod = (method: PaymentMethod) => {
    setSelectedMethod(method);
    setErrorMessage('');
    setTxnRef('');
    setStep('details');
  };

  // Find active custom method if selectedMethod matches one
  const selectedCustomMethod = settings.customMethods.find(
    (m) => m.id === selectedMethod || `custom_${m.id}` === selectedMethod
  );

  // Unified handler after backend confirms PayPal / Card COMPLETED status
  const handleOnlineGatewaySuccess = (details: any, fullResult: any, sourceMethod: 'credit_card' | 'paypal') => {
    const orderRef = details.paypalOrderId || details.orderId || details.transactionId || details.id;
    const resolvedMethod: PaymentMethod =
      sourceMethod === 'credit_card' || details.paymentMethod === 'credit_card' || details.paymentMethod === 'card'
        ? 'credit_card'
        : 'paypal';
    const gatewayLabel = resolvedMethod === 'credit_card' ? 'Card via PayPal API' : 'PayPal Automated Gateway';
    const nowIso = new Date().toISOString();

    const periodStart =
      fullResult?.periodStart ||
      details.periodStart ||
      adCampaignData?.startDate ||
      nowIso;
    const periodEnd =
      fullResult?.periodEnd ||
      details.periodEnd ||
      adCampaignData?.endDate ||
      new Date(Date.now() + 365 * 24 * 60 * 60 * 1000).toISOString();

    if (isAdCampaign) {
      // Ad campaign payment confirms the ad request without modifying tenant subscription dates
      if (fullResult?.adRequest) {
        try {
          createOrUpdateAdCampaignRequest(fullResult.adRequest);
          syncAdCampaignRequestToFirestore(fullResult.adRequest).catch(() => {});
        } catch {}
      }
      fetchAdCampaignRequestsFromServer().catch(() => {});
    } else {
      // Activation or renewal: update local tenant snapshot from server-authoritative tenant object
      const allTenants = getAllTenants();
      const tIdx = allTenants.findIndex((t) => t.id === tenant.id);
      if (tIdx !== -1) {
        const curTenant = allTenants[tIdx];
        const serverTenant = fullResult?.tenant;
        const existingHistory = Array.isArray(curTenant.subscriptionStatusHistory)
          ? curTenant.subscriptionStatusHistory
          : [];

        const updatedTenant: AssociationTenant = serverTenant
          ? { ...curTenant, ...serverTenant }
          : {
              ...curTenant,
              status: 'active',
              paymentVerified: true,
              paymentVerifiedAt: nowIso,
              paymentVerifiedBy: gatewayLabel,
              subscriptionStartedAt: curTenant.subscriptionStartedAt || periodStart,
              subscriptionExpiresAt: periodEnd,
              lastRenewalPaymentId: orderRef,
              lastRenewalDate: nowIso,
              activationFeePaid: curTenant.activationFeePaid || effectiveAmount,
              activationFeeCurrency: curTenant.activationFeeCurrency || effectiveCurrency,
              activationFeeDate: curTenant.activationFeeDate || nowIso,
              updatedAt: nowIso,
              subscriptionStatusHistory: [
                ...existingHistory,
                {
                  status: 'active',
                  label: isRenewal
                    ? `تم تجديد الاشتراك عبر ${resolvedMethod === 'credit_card' ? 'البطاقة البنكية' : 'PayPal'}`
                    : `تم تفعيل المنصة وتأكيد الدفع عبر ${resolvedMethod === 'credit_card' ? 'البطاقة البنكية' : 'PayPal'}`,
                  timestamp: nowIso,
                  actor: gatewayLabel,
                  note: `تم تأكيد سداد مبلغ الاشتراك (${effectiveAmount} ${effectiveCurrency}) بنجاح (مرجع: ${orderRef}).`,
                },
              ],
            };

        allTenants[tIdx] = updatedTenant;
        saveAllTenants(allTenants);
        syncTenantStatusToFirestore(updatedTenant).catch(() => {});
      }
    }

    const commObj = fullResult?.commission || {};
    const serverRec = fullResult?.record || fullResult?.adRequest || details;
    const resolvedOriginalAmount = Number(
      commObj.originalAmount ?? serverRec?.originalAmount ?? effectiveAmount
    );
    const paidOrigApprox =
      Number(commObj.paidOriginalAmount ?? serverRec?.paidOriginalAmount ?? 0) ||
      (effectiveCurrency === 'MAD'
        ? roundCommissionCurrency(resolvedOriginalAmount / (paymentSettings.exchangeRate || 10))
        : undefined);
    const fallbackPreview = previewOnlineGatewayCommission({
      originalAmount: resolvedOriginalAmount,
      currency: effectiveCurrency,
      paymentMethod: resolvedMethod,
      paidOriginalAmount: paidOrigApprox,
      paidGrossAmount: Number(commObj.paidGrossAmount ?? serverRec?.paidGrossAmount ?? serverRec?.paidAmount ?? 0) || undefined,
      paidCurrency: String(commObj.paidCurrency || serverRec?.paidCurrency || (effectiveCurrency === 'MAD' ? 'USD' : effectiveCurrency)),
    });
    const resolvedGrossAmount = Number(
      commObj.grossAmount ?? serverRec?.grossAmount ?? fallbackPreview.grossAmount
    );
    const resolvedCommissionRate = Number(
      commObj.commissionRate ?? serverRec?.commissionRate ?? fallbackPreview.commissionRate
    );
    const resolvedCommissionAmount = Number(
      commObj.commissionAmount ?? serverRec?.commissionAmount ?? fallbackPreview.commissionAmount
    );
    const resolvedNetAmount = Number(
      commObj.netAmount ?? serverRec?.netAmount ?? resolvedOriginalAmount
    );
    const resolvedPaidOriginalAmount = Number(
      commObj.paidOriginalAmount ?? serverRec?.paidOriginalAmount ?? fallbackPreview.paidOriginalAmount
    );
    const resolvedPaidGrossAmount = Number(
      commObj.paidGrossAmount ?? serverRec?.paidGrossAmount ?? fallbackPreview.paidGrossAmount
    );
    const resolvedPaidCommissionAmount = Number(
      commObj.paidCommissionAmount ?? serverRec?.paidCommissionAmount ?? fallbackPreview.paidCommissionAmount
    );
    const resolvedPaidNetAmount = Number(
      commObj.paidNetAmount ?? serverRec?.paidNetAmount ?? fallbackPreview.paidNetAmount
    );
    const resolvedPaidCurrency = String(
      commObj.paidCurrency || serverRec?.paidCurrency || fallbackPreview.paidCurrency
    );

    const allPayments = getAllTenantPayments();
    const confirmedPayment: TenantPaymentRecord = {
      id: details.id || `pay_pp_${Date.now()}`,
      tenantId: tenant.id,
      tenantName: tenant.name,
      tenantSlug: tenant.slug,
      ownerId: tenant.ownerId,
      ownerName: tenant.ownerName,
      ownerPhone: tenant.ownerPhone,
      amount: resolvedOriginalAmount,
      originalAmount: resolvedOriginalAmount,
      currency: effectiveCurrency,
      grossAmount: resolvedGrossAmount,
      commissionRate: resolvedCommissionRate,
      commissionAmount: resolvedCommissionAmount,
      netAmount: resolvedNetAmount,
      paidOriginalAmount: resolvedPaidOriginalAmount,
      paidGrossAmount: resolvedPaidGrossAmount,
      paidCommissionAmount: resolvedPaidCommissionAmount,
      paidNetAmount: resolvedPaidNetAmount,
      paidCurrency: resolvedPaidCurrency,
      commissionStatus: 'active',
      country: tenant.country,
      paymentMethod: resolvedMethod,
      status: 'confirmed',
      paymentVerified: true,
      paymentVerifiedAt: nowIso,
      paymentVerifiedBy: gatewayLabel,
      reviewedAt: nowIso,
      reviewedBy: gatewayLabel,
      type: isAdCampaign ? 'ad_campaign' : isRenewal ? 'renewal' : 'activation',
      periodStart,
      periodEnd,
      monthsCount: adCampaignData?.monthsCount,
      adCampaignTitle: adCampaignData?.campaignTitle,
      adCampaignRequestId: fullResult?.adRequest?.id || details.adCampaignRequestId,
      createdAt: nowIso,
      submittedAt: nowIso,
      paypalOrderId: details.paypalOrderId || details.orderId || orderRef,
      transactionId: details.transactionId,
      transactionReference: orderRef,
      adminNotes: `${gatewayLabel} Order ID: ${orderRef} (Confirmed & Verified by Server)`,
      statusHistory: [
        {
          status: 'confirmed',
          label: isAdCampaign
            ? 'تم تأكيد سداد رسوم الحملة الإعلانية آلياً'
            : isRenewal
            ? 'تم تجديد الاشتراك وتأكيد الدفع آلياً'
            : 'تم تفعيل المنصة وتأكيد الدفع آلياً',
          timestamp: nowIso,
          actor: gatewayLabel,
          note: `تم تأكيد الدفع بنجاح من بوابة PayPal (المبلغ الأصلي: ${resolvedOriginalAmount} ${effectiveCurrency} + عمولة الخدمة: ${resolvedCommissionAmount} ${effectiveCurrency} = الإجمالي المدفوع: ${resolvedGrossAmount} ${effectiveCurrency}).`,
        },
      ],
    };

    saveAllTenantPayments([
      confirmedPayment,
      ...allPayments.filter((p) => p.transactionReference !== orderRef && p.id !== confirmedPayment.id),
    ]);

    syncTenantPaymentToFirestore(confirmedPayment).catch(() => {});

    syncTenantsFromBackend(true).catch(() => {});
    syncPaymentsFromBackend(true).catch(() => {});
    setErrorMessage('');
    setConfirmedPeriodInfo({ periodStart, periodEnd, ref: orderRef });

    if (isAdCampaign) {
      clearCreateAdDraft(tenant.id);
    }
    clearReceiptDraftStorage(draftStorageKey);

    const latestSupportCfg = getPlatformSupportSettings();
    const confirmationPageEnabled = latestSupportCfg.confirmationPage?.enabled !== false;

    if (confirmationPageEnabled) {
      const extraPeriodNote = periodEnd
        ? `${isAdCampaign ? tr('فترة الحملة الإعلانية:', lang) : tr('صلاحية الاشتراك الجديد:', lang)} ${
            isAdCampaign && periodStart
              ? `${periodStart.split('T')[0]} → ${periodEnd.split('T')[0]}`
              : `${tr('إلى غاية', lang)} ${periodEnd.split('T')[0]}`
          }`
        : undefined;

      if (mode !== 'activation') {
        onPaymentSubmitted();
      }

      openVerifiedPaymentConfirmationPage(
        {
          orderId: String(fullResult?.orderId || details.paypalOrderId || orderRef),
          transactionId: String(fullResult?.transactionId || details.transactionId || orderRef),
          purpose: isAdCampaign ? 'ad_campaign' : isRenewal ? 'renewal' : 'activation',
          paymentMethod: resolvedMethod === 'credit_card' ? 'card' : 'paypal',
          originalAmount: resolvedOriginalAmount,
          grossAmount: resolvedGrossAmount,
          amount: resolvedGrossAmount,
          currency: effectiveCurrency,
          commissionRate: resolvedCommissionRate,
          commissionAmount: resolvedCommissionAmount,
          netAmount: resolvedNetAmount,
          paidOriginalAmount: resolvedPaidOriginalAmount,
          paidGrossAmount: resolvedPaidGrossAmount,
          paidCommissionAmount: resolvedPaidCommissionAmount,
          paidNetAmount: resolvedPaidNetAmount,
          paidCurrency: resolvedPaidCurrency,
          verifiedByPayPal: true,
          message:
            fullResult?.message ||
            (isAdCampaign
              ? tr('تم التحقق من نجاح المعاملة رسمياً من خادم الدفع وتسجيل طلب الحملة الإعلانية كمدفوع.', lang)
              : tr('تم التحقق من نجاح المعاملة رسمياً من بوابة الدفع والخادم، وتحديث حالة الاشتراك إلى «نشط ومفعّل».', lang)),
          returnPath: getCurrentSafeInternalPath(),
          completedAt: Date.now(),
          record: confirmedPayment,
          tenant: fullResult?.tenant,
          adRequest: fullResult?.adRequest,
        },
        {
          extraNote: extraPeriodNote,
          onAfterReturn: () => {
            const restoreScrollY = prePaymentScrollYRef.current;
            clearPrePaymentStateSnapshot();
            if (mode === 'activation') {
              onPaymentSubmitted();
            }
            if (typeof window !== 'undefined') {
              window.requestAnimationFrame(() => {
                window.scrollTo({ top: restoreScrollY, behavior: 'auto' });
              });
            }
          },
        }
      );
      onClose();
      return;
    }

    setVerifiedGatewayMeta({
      orderId: String(fullResult?.orderId || details.paypalOrderId || orderRef),
      transactionId: String(fullResult?.transactionId || details.transactionId || orderRef),
      methodType: resolvedMethod === 'credit_card' ? 'card' : 'paypal',
      originalAmount: resolvedOriginalAmount,
      amount: resolvedGrossAmount,
      currency: effectiveCurrency,
      message: fullResult?.message,
      commissionRate: resolvedCommissionRate,
      commissionAmount: resolvedCommissionAmount,
      netAmount: resolvedNetAmount,
      paidOriginalAmount: resolvedPaidOriginalAmount,
      paidGrossAmount: resolvedPaidGrossAmount,
      paidCommissionAmount: resolvedPaidCommissionAmount,
      paidNetAmount: resolvedPaidNetAmount,
      paidCurrency: resolvedPaidCurrency,
    });
    setIsPayPalConfirmedSuccess(true);
    setStep('success');

    // For activation, wait for the 3s verified confirmation banner redirect before switching away from PlatformActivationScreen
    if (mode === 'activation') {
      pendingActivationCallbackRef.current = true;
    } else {
      onPaymentSubmitted();
    }
  };

  const handleVerifiedAutoRedirect = () => {
    const restoreScrollY = prePaymentScrollYRef.current;
    clearPrePaymentStateSnapshot();
    clearReceiptDraftStorage(draftStorageKey);
    if (pendingActivationCallbackRef.current) {
      pendingActivationCallbackRef.current = false;
      onPaymentSubmitted();
    }
    onClose();
    if (typeof window !== 'undefined') {
      window.requestAnimationFrame(() => {
        window.scrollTo({ top: restoreScrollY, behavior: 'auto' });
      });
    }
  };

  const handleSubmitPayment = async () => {
    if (!selectedMethod) return;

    // Never allow manual bypass or simulated success for PayPal or PayPal-backed Credit Card
    if (selectedMethod === 'paypal' || (selectedMethod === 'credit_card' && !settings.creditCard?.paymentUrl)) {
      setErrorMessage(
        tr('يرجى الضغط على زر الدفع الإلكتروني (PayPal أو البطاقة البنكية) أعلاه؛ لا تُعتمد العملية إلا بعد تأكيدها من خادم الدفع.', lang)
      );
      return;
    }

    setErrorMessage('');
    setIsSubmitting(true);
    setUploadProgress(10);

    try {
      // Validate inputs depending on method
      const isBankOrCash =
        selectedMethod === 'bank_transfer' ||
        selectedMethod === 'bank_transfer_cih' ||
        selectedMethod === 'cash_plus';
      const isCustomRequiringProof = selectedCustomMethod && selectedCustomMethod.requiresReceipt !== false;

      if ((isBankOrCash || isCustomRequiringProof) && !proofFile) {
        setErrorMessage(tr('يرجى اختيار صورة وصل الدفع من معرض الهاتف أو الجهاز للمتابعة.', lang));
        setIsSubmitting(false);
        return;
      }

      if (selectedMethod === 'credit_card' && settings.creditCard?.paymentUrl && !txnRef.trim() && !proofFile) {
        setErrorMessage(tr('يرجى إدخال مرجع المعاملة أو إرفاق إشعار الأداء بعد إتمام الدفع عبر الرابط الخارجي للمراجعة.', lang));
        setIsSubmitting(false);
        return;
      }

      // Permanent file storage upload for bank transfer / cash plus / custom
      let permanentProofUrl: string | undefined = undefined;

      if (proofFile) {
        try {
          setUploadProgress(25);
          const fileToUpload = proofFile.file || proofFile.url;
          permanentProofUrl = await ensurePermanentImageUrl(fileToUpload, {
            tenantId: tenant.id,
            category: 'receipts',
            fileName: proofFile.name || `receipt_${Date.now()}.jpg`,
            onProgress: (percent) => {
              setUploadProgress(Math.max(25, Math.min(95, percent)));
            },
          });

          if (!permanentProofUrl || permanentProofUrl.startsWith('data:')) {
            throw new Error('فشل الحصول على رابط التخزين الدائم للوصل.');
          }
          setUploadProgress(95);
        } catch (uploadErr: any) {
          console.error('[PaymentMethodModal] Permanent upload failed:', uploadErr);
          setErrorMessage(
            uploadErr?.message
              ? tr(uploadErr.message, lang)
              : tr('تعذر رفع صورة الوصل إلى التخزين الدائم. يرجى التحقق من جودة الاتصال والمحاولة مجدداً.', lang)
          );
          setIsSubmitting(false);
          return;
        }
      }

      const generatedRef = txnRef.trim() || `${isAdCampaign ? 'AD' : isRenewal ? 'RNW' : 'DEP'}-${Date.now().toString().slice(-6)}`;

      const result = submitTenantPayment({
        tenantId: tenant.id,
        tenantName: tenant.name,
        tenantSlug: tenant.slug,
        ownerId: tenant.ownerId,
        ownerName: tenant.ownerName,
        ownerPhone: tenant.ownerPhone,
        amount: effectiveAmount,
        currency: effectiveCurrency,
        country: tenant.country,
        paymentMethod: selectedMethod,
        type: isAdCampaign ? 'ad_campaign' : isRenewal ? 'renewal' : 'activation',
        periodStart: adCampaignData?.startDate,
        periodEnd: adCampaignData?.endDate,
        monthsCount: adCampaignData?.monthsCount,
        adCampaignTitle: adCampaignData?.campaignTitle,
        adCampaignRequestId: adCampaignData?.requestId,
        proofDocumentUrl: permanentProofUrl || proofFile?.url,
        proofFileName: proofFile?.name,
        transactionReference: generatedRef,
        adminNotes: notes.trim() || undefined,
      });

      if (!result.success || !result.payment) {
        setErrorMessage(result.error || tr('تعذر إرسال طلب الدفع.', lang));
        setIsSubmitting(false);
        return;
      }

      // Confirm backend persistence on server disk & Firestore before showing receipt acknowledgement
      const fullPaymentPayload = {
        ...result.payment,
        proofDocumentUrl: permanentProofUrl || result.payment.proofDocumentUrl,
      };
      try {
        const submitToken = getEffectiveAuthTokenForTenant(tenant.id);
        const fbHeaders = await getFirebaseIdTokenHeader().catch(() => ({}));
        const submitHeaders: Record<string, string> = {
          'Content-Type': 'application/json',
          'x-tenant-id': tenant.id,
          ...(submitToken ? { 'Authorization': `Bearer ${submitToken}` } : {}),
          ...fbHeaders,
        };
        const backendRes = await fetch('/api/platform-payments/submit', {
          method: 'POST',
          headers: submitHeaders,
          body: JSON.stringify(fullPaymentPayload),
        });
        const backendData = await backendRes.json().catch(() => null);
        if (!backendRes.ok || !backendData?.success) {
          try {
            saveAllTenantPayments(getAllTenantPayments().filter((p) => p.id !== result.payment!.id));
          } catch {}
          setErrorMessage(
            backendData?.error
              ? tr(backendData.error, lang)
              : tr('تعذر حفظ طلب تأكيد الدفع في قاعدة البيانات. يرجى المحاولة مرة أخرى.', lang)
          );
          setIsSubmitting(false);
          return;
        }
      } catch (srvErr: any) {
        try {
          saveAllTenantPayments(getAllTenantPayments().filter((p) => p.id !== result.payment!.id));
        } catch {}
        setErrorMessage(
          srvErr?.message
            ? tr(srvErr.message, lang)
            : tr('تعذر الاتصال بالخادم لحفظ طلب تأكيد الدفع. يرجى المحاولة مرة أخرى.', lang)
        );
        setIsSubmitting(false);
        return;
      }

      // Persist to Cloud Firestore when authenticated with a verified Google session
      try {
        const nowIso = new Date().toISOString();
        await syncTenantPaymentToFirestore({
          ...fullPaymentPayload,
          status: 'pending',
          _updatedAt: nowIso,
        });

        if (!isRenewal && !isAdCampaign && tenant.status !== 'active') {
          await syncTenantStatusToFirestore({
            id: tenant.id,
            name: tenant.name,
            slug: tenant.slug,
            country: tenant.country,
            city: tenant.city,
            ownerId: tenant.ownerId,
            ownerName: tenant.ownerName,
            ownerPhone: tenant.ownerPhone,
            isTemplate: Boolean(tenant.isTemplate),
            status: 'pending_activation',
            paymentVerified: false,
            _updatedAt: nowIso,
          });
        }
      } catch (fsErr) {
        console.warn('[Firestore] Notice persisting payment to Firestore:', fsErr);
      }

      clearReceiptDraftStorage(draftStorageKey);
      try {
        sessionStorage.removeItem(`chayef_temp_payment_proof_${tenant.id}`);
      } catch {}

      setUploadProgress(100);
      setStep('success');
      onPaymentSubmitted();
    } catch (err: any) {
      console.error('Error submitting payment:', err);
      setErrorMessage(tr('حدث خطأ أثناء معالجة طلب الدفع وحفظ الوصل. يرجى المحاولة لاحقاً.', lang));
    } finally {
      setIsSubmitting(false);
    }
  };

  useEffect(() => {
    if (!isOpen || !selectedMethod) return;
    const isAllowed =
      (selectedMethod === 'bank_transfer' && allowBank) ||
      (selectedMethod === 'bank_transfer_cih' && allowCihBank) ||
      (selectedMethod === 'cash_plus' && allowCashPlus) ||
      (selectedMethod === 'credit_card' && allowCreditCard) ||
      (selectedMethod === 'paypal' && allowPaypal) ||
      enabledCustomMethods.some((cm) => cm.id === selectedMethod || `custom_${cm.id}` === selectedMethod);
    if (!isAllowed && step === 'details') {
      if (defaultPreferredMethod) {
        setSelectedMethod(defaultPreferredMethod);
      } else {
        setSelectedMethod(null);
        setStep('select');
      }
    }
  }, [isOpen, selectedMethod, step, allowBank, allowCihBank, allowCashPlus, allowCreditCard, allowPaypal, enabledCustomMethods, defaultPreferredMethod]);

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-3 sm:p-4 bg-slate-950/75 backdrop-blur-sm overflow-y-auto animate-fade-in" dir={dir}>
      <div className="relative w-full max-w-2xl bg-white rounded-3xl shadow-2xl border border-slate-100 overflow-hidden my-auto max-h-[92vh] flex flex-col">
        
        {/* Modal Header */}
        <div className="bg-gradient-to-l from-indigo-700 via-indigo-800 to-slate-900 text-white p-5 sm:p-6 shrink-0 relative">
          <button
            type="button"
            onClick={handleExplicitClose}
            className="absolute top-5 end-5 text-white/70 hover:text-white p-2 rounded-full hover:bg-white/10 transition-colors cursor-pointer"
            title={tr('إغلاق', lang)}
          >
            <X className="w-5 h-5" />
          </button>

          <div className="flex items-center gap-3 mb-2">
            <div className="w-12 h-12 rounded-2xl bg-white/10 backdrop-blur-md flex items-center justify-center text-white border border-white/20">
              <CreditCard className="w-6 h-6 text-indigo-200" />
            </div>
            <div>
              <span className="text-xs font-semibold px-2.5 py-0.5 rounded-full bg-indigo-500/30 text-indigo-100 border border-indigo-400/30">
                {isAdCampaign
                  ? tr('حملة إعلانية مميزة بالصفحة الأولى', lang)
                  : isRenewal
                  ? tr('تجديد الاشتراك السنوي', lang)
                  : tr('تفعيل المنصة الرسمية', lang)}
              </span>
              <h2 className="text-xl font-bold text-white mt-0.5">
                {step === 'select' && (isAdCampaign ? tr('طرق الدفع المعتمدة لتسديد رسوم الإعلان', lang) : isRenewal ? tr('اختر طريقة أداء واجب التجديد', lang) : tr('اختر طريقة الدفع', lang))}
                {step === 'details' && (isAdCampaign ? tr('إتمام عملية دفع الإعلان وتأكيد الطلب', lang) : isRenewal ? tr('إتمام عملية أداء واجب التجديد السنوي', lang) : tr('إتمام عملية الدفع والتفعيل', lang))}
                {step === 'success' && (isAdCampaign ? tr('تم إرسال طلب تدشين الإعلان بنجاح', lang) : isRenewal ? tr('تم إرسال طلب تجديد الاشتراك', lang) : tr('تم إرسال طلب الدفع', lang))}
              </h2>
            </div>
          </div>

          <p className="text-indigo-100 text-sm leading-relaxed mt-1">
            {tr('منصة:', lang)} <strong>«{localizedTenantName}»</strong> • {isAdCampaign ? tr('المبلغ الإجمالي المستحق ({count} أشهر):', lang, { count: adCampaignData?.monthsCount || 1 }) : isRenewal ? tr('واجب التجديد السنوي (سنة كاملة):', lang) : tr('رسوم التفعيل المطلوبة:', lang)}{' '}
            <span className="inline-block px-2 py-0.5 rounded-md bg-emerald-500/20 text-emerald-300 font-bold border border-emerald-400/30 font-mono ms-1">
              {formattedFee}
            </span>
          </p>
        </div>

        {/* Modal Body */}
        <div className="p-5 sm:p-6 md:p-8 space-y-6 flex-1 overflow-y-auto">

          {errorMessage && (
            <div className="p-4 rounded-2xl bg-rose-50 border border-rose-200 flex items-start gap-3 text-rose-800 text-sm animate-fade-in">
              <AlertCircle className="w-5 h-5 text-rose-600 shrink-0 mt-0.5" />
              <div>
                <p className="font-bold mb-0.5">{tr('تنبيه:', lang)}</p>
                <p>{errorMessage}</p>
              </div>
            </div>
          )}

          {/* STEP 1: METHOD SELECTION */}
          {step === 'select' && (
            <div className="space-y-4">
              <div className="flex items-center justify-between gap-2 flex-wrap">
                <p className="text-sm text-slate-700 font-bold">
                  {isAdCampaign 
                    ? tr('حدد طريقة الدفع المناسبة لجمعيتكم لأداء رسوم الحملة الإعلانية:', lang) 
                    : tr('يرجى تحديد طريقة الدفع المناسبة لكم:', lang)}
                </p>
                <span className="text-[11px] font-semibold text-indigo-700 bg-indigo-50 px-2.5 py-1 rounded-full border border-indigo-200 flex items-center gap-1">
                  <Sparkles className="w-3 h-3 text-indigo-600" />
                  <span>{tr('طرق دفع موحدة مع إدارة المنصة', lang)}</span>
                </span>
              </div>

              {!hasAnyMethodEnabled ? (
                <div className="p-8 text-center bg-slate-50 rounded-2xl border border-slate-200">
                  <AlertCircle className="w-8 h-8 text-amber-500 mx-auto mb-2" />
                  <p className="text-sm font-bold text-slate-800">{tr('لا توجد طرق دفع مفعلة حالياً', lang)}</p>
                  <p className="text-xs text-slate-500 mt-1">
                    {tr('يرجى التواصل مع الإدارة العامة لتفعيل طرق الدفع المعتمدة.', lang)}
                  </p>
                </div>
              ) : (
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">

                  {/* 1. PayPal / International Cards (Default Online Checkout) */}
                  {allowPaypal && (
                    <button
                      type="button"
                      onClick={() => handleSelectMethod('paypal')}
                      className="group relative p-5 rounded-2xl border-2 text-start transition-all duration-200 border-sky-200 hover:border-sky-500 hover:shadow-md bg-white hover:bg-sky-50/20 flex flex-col justify-between cursor-pointer"
                    >
                      <div>
                        <div className="w-12 h-12 rounded-xl bg-sky-50 text-sky-600 flex items-center justify-center mb-3 group-hover:scale-105 transition-transform">
                          <DollarSign className="w-6 h-6" />
                        </div>
                        <div className="flex items-center gap-1.5 mb-1">
                          <h3 className="font-bold text-slate-800 text-base">{tr('PayPal & بطاقات دولية', lang)}</h3>
                          <span className="text-[10px] px-2 py-0.5 rounded-full bg-sky-100 text-sky-800 font-bold">
                            {settings.paypal.mode === 'live' ? tr('بوابة حية', lang) : tr('تكامل ذكي', lang)}
                          </span>
                        </div>
                        <p className="text-xs text-slate-500 leading-relaxed">
                          {tr('دفع إلكتروني آمن وفوري عبر حساب PayPal أو البطاقات الدولية المعتمدة.', lang)}
                        </p>
                      </div>
                      <div className="mt-4 flex items-center justify-between pt-3 border-t border-slate-100 text-xs text-sky-600 font-bold">
                        <span>{tr('المتابعة والدفع عبر PayPal', lang)}</span>
                        <ArrowRight className={`w-4 h-4 transition-transform ${lang === 'ar' ? 'rotate-180 group-hover:-translate-x-1' : 'group-hover:translate-x-1'}`} />
                      </div>
                    </button>
                  )}

                  {/* 2. Credit / Debit Card */}
                  {allowCreditCard && (
                    <button
                      type="button"
                      onClick={() => handleSelectMethod('credit_card')}
                      className="group relative p-5 rounded-2xl border-2 text-start transition-all duration-200 border-emerald-200 hover:border-emerald-500 hover:shadow-md bg-white hover:bg-emerald-50/20 flex flex-col justify-between cursor-pointer"
                    >
                      <div>
                        <div className="w-12 h-12 rounded-xl bg-emerald-50 text-emerald-600 flex items-center justify-center mb-3 group-hover:scale-105 transition-transform">
                          <CreditCard className="w-6 h-6" />
                        </div>
                        <div className="flex items-center gap-1.5 mb-1">
                          <h3 className="font-bold text-slate-800 text-base">{tr('بطاقة بنكية', lang)}</h3>
                          <span className="text-[10px] px-2 py-0.5 rounded-full bg-emerald-100 text-emerald-800 font-bold">
                            {tr('فوري', lang)}
                          </span>
                        </div>
                        <p className="text-xs text-slate-500 leading-relaxed">
                          {tr('دفع آمن بالبطاقة البنكية المغربية والدولية (Visa / Mastercard / CMI).', lang)}
                        </p>
                        <CardBrandLogos size="md" className="mt-2.5" />
                      </div>
                      <div className="mt-4 flex items-center justify-between pt-3 border-t border-slate-100 text-xs text-emerald-600 font-bold">
                        <span>{tr('المتابعة للدفع بالبطاقة البنكية', lang)}</span>
                        <ArrowRight className={`w-4 h-4 transition-transform ${lang === 'ar' ? 'rotate-180 group-hover:-translate-x-1' : 'group-hover:translate-x-1'}`} />
                      </div>
                    </button>
                  )}

                  {/* 3. Bank Transfer - Attijariwafa Bank */}
                  {allowBank && (
                    <button
                      type="button"
                      onClick={() => handleSelectMethod('bank_transfer')}
                      className="group relative p-5 rounded-2xl border-2 text-start transition-all duration-200 border-slate-200 hover:border-indigo-500 hover:shadow-md bg-white hover:bg-indigo-50/20 flex flex-col justify-between cursor-pointer"
                    >
                      <div>
                        <div className="w-12 h-12 rounded-xl bg-blue-50 text-blue-600 flex items-center justify-center mb-3 group-hover:scale-105 transition-transform">
                          <Building2 className="w-6 h-6" />
                        </div>
                        <h3 className="font-bold text-slate-800 text-base mb-1">
                          {settings.bankAccount?.bankName || tr('التجاري وفا بنك (Attijariwafa Bank)', lang)}
                        </h3>
                        <p className="text-xs text-slate-500 leading-relaxed">
                          {tr('تحويل بنكي مباشر إلى الحساب البنكي الرسمي مع إرفاق الوصل.', lang)}
                        </p>
                      </div>
                      <div className="mt-4 flex items-center justify-between pt-3 border-t border-slate-100 text-xs text-indigo-600 font-bold">
                        <span>{tr('عرض بيانات الحساب البنكي', lang)}</span>
                        <ArrowRight className={`w-4 h-4 transition-transform ${lang === 'ar' ? 'rotate-180 group-hover:-translate-x-1' : 'group-hover:translate-x-1'}`} />
                      </div>
                    </button>
                  )}

                  {/* 4. Bank Transfer - CIH Bank */}
                  {allowCihBank && (
                    <button
                      type="button"
                      onClick={() => handleSelectMethod('bank_transfer_cih')}
                      className="group relative p-5 rounded-2xl border-2 text-start transition-all duration-200 border-slate-200 hover:border-cyan-500 hover:shadow-md bg-white hover:bg-cyan-50/20 flex flex-col justify-between cursor-pointer"
                    >
                      <div>
                        <div className="w-12 h-12 rounded-xl bg-cyan-50 text-cyan-600 flex items-center justify-center mb-3 group-hover:scale-105 transition-transform">
                          <Building2 className="w-6 h-6" />
                        </div>
                        <h3 className="font-bold text-slate-800 text-base mb-1">
                          {settings.cihBankAccount?.bankName || tr('سياش بنك (CIH Bank)', lang)}
                        </h3>
                        <p className="text-xs text-slate-500 leading-relaxed">
                          {tr('تحويل بنكي مباشر عبر حساب سياش بنك (CIH Bank) مع إرفاق الوصل.', lang)}
                        </p>
                      </div>
                      <div className="mt-4 flex items-center justify-between pt-3 border-t border-slate-100 text-xs text-cyan-700 font-bold">
                        <span>{tr('عرض بيانات سياش بنك', lang)}</span>
                        <ArrowRight className={`w-4 h-4 transition-transform ${lang === 'ar' ? 'rotate-180 group-hover:-translate-x-1' : 'group-hover:translate-x-1'}`} />
                      </div>
                    </button>
                  )}

                  {/* 5. Cash Plus */}
                  {allowCashPlus && (
                    <button
                      type="button"
                      onClick={() => handleSelectMethod('cash_plus')}
                      className="group relative p-5 rounded-2xl border-2 text-start transition-all duration-200 border-slate-200 hover:border-amber-500 hover:shadow-md bg-white hover:bg-amber-50/20 flex flex-col justify-between cursor-pointer"
                    >
                      <div>
                        <div className="w-12 h-12 rounded-xl bg-amber-50 text-amber-600 flex items-center justify-center mb-3 group-hover:scale-105 transition-transform">
                          <Wallet className="w-6 h-6" />
                        </div>
                        <h3 className="font-bold text-slate-800 text-base mb-1">{tr('Cash Plus / كاش بليس', lang)}</h3>
                        <p className="text-xs text-slate-500 leading-relaxed">
                          {tr('الدفع نقداً في أي وكالة كاش بليس بالمغرب عبر رقم المرجع أو الهاتف.', lang)}
                        </p>
                      </div>
                      <div className="mt-4 flex items-center justify-between pt-3 border-t border-slate-100 text-xs text-amber-600 font-bold">
                        <span>{tr('عرض بيانات كاش بليس', lang)}</span>
                        <ArrowRight className={`w-4 h-4 transition-transform ${lang === 'ar' ? 'rotate-180 group-hover:-translate-x-1' : 'group-hover:translate-x-1'}`} />
                      </div>
                    </button>
                  )}

                  {/* 6. Custom Methods */}
                  {enabledCustomMethods.map((cm) => (
                    <button
                      key={cm.id}
                      type="button"
                      onClick={() => handleSelectMethod(cm.id)}
                      className="group relative p-5 rounded-2xl border-2 text-start transition-all duration-200 border-slate-200 hover:border-purple-500 hover:shadow-md bg-white hover:bg-purple-50/20 flex flex-col justify-between cursor-pointer"
                    >
                      <div>
                        <div className="w-12 h-12 rounded-xl bg-purple-50 text-purple-600 flex items-center justify-center mb-3 group-hover:scale-105 transition-transform">
                          {cm.type === 'bank' ? <Building2 className="w-6 h-6" /> :
                           cm.type === 'wallet' ? <Wallet className="w-6 h-6" /> :
                           cm.type === 'card' ? <CreditCard className="w-6 h-6" /> :
                           cm.type === 'link' ? <ExternalLink className="w-6 h-6" /> :
                           <Globe className="w-6 h-6" />}
                        </div>
                        <h3 className="font-bold text-slate-800 text-base mb-1">{cm.name}</h3>
                        <p className="text-xs text-slate-500 leading-relaxed line-clamp-2">
                          {cm.instructions || tr('طريقة دفع معتمدة من إدارة المنصة.', lang)}
                        </p>
                      </div>
                      <div className="mt-4 flex items-center justify-between pt-3 border-t border-slate-100 text-xs text-purple-600 font-bold">
                        <span>{tr('عرض التفاصيل والدفع', lang)}</span>
                        <ArrowRight className={`w-4 h-4 transition-transform ${lang === 'ar' ? 'rotate-180 group-hover:-translate-x-1' : 'group-hover:translate-x-1'}`} />
                      </div>
                    </button>
                  ))}

                </div>
              )}

              <div className="p-4 rounded-2xl bg-slate-50 border border-slate-200/80 flex items-center gap-3 text-xs text-slate-600">
                <ShieldCheck className="w-5 h-5 text-emerald-600 shrink-0" />
                <span>
                  {tr('جميع طرق الدفع موحدة ومؤمنة بالكامل مع الإدارة المركزية. يتم تدقيق العمليات وتفعيل الإعلانات والخدمات فور التأكيد.', lang)}
                </span>
              </div>
            </div>
          )}

          {/* STEP 2: METHOD DETAILS & SUBMISSION */}
          {step === 'details' && selectedMethod && (
            <div className="space-y-5 animate-fade-in">
              
              <div className="flex items-center justify-between flex-wrap gap-2 pb-3 border-b border-slate-100">
                <button
                  type="button"
                  onClick={() => setStep('select')}
                  className="flex items-center gap-1.5 text-xs text-indigo-600 hover:text-indigo-800 font-bold transition-colors cursor-pointer"
                >
                  <ArrowRight className={`w-4 h-4 ${lang === 'ar' ? '' : 'rotate-180'}`} />
                  <span>{tr('تغيير طريقة الدفع', lang)}</span>
                </button>
                {selectedMethod !== 'paypal' && selectedMethod !== 'credit_card' && (
                  <span className="text-xs font-semibold px-2.5 py-1 rounded-full bg-slate-100 text-slate-700">
                    {tr('المبلغ المطلوب:', lang)} <strong className="text-indigo-600">{formattedFee}</strong>
                  </span>
                )}
              </div>

              {/* Quick Interactive Payment Method Switcher Bar (PayPal / Card first, manual switch to Bank / Cash Plus) */}
              <div className="p-3 rounded-2xl bg-slate-50 border border-slate-200/90 space-y-2">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[11px] font-bold text-slate-700">
                    {tr('طرق الدفع المعتمدة والمتاحة:', lang)}
                  </span>
                  <span className="text-[10px] text-slate-500">
                    {tr('(اختر وسيلة الدفع المناسبة لك)', lang)}
                  </span>
                </div>
                <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
                  {allowPaypal && (
                    <button
                      type="button"
                      onClick={() => handleSelectMethod('paypal')}
                      className={`p-2.5 rounded-xl border text-center transition-all cursor-pointer flex flex-col items-center justify-center gap-1 ${
                        selectedMethod === 'paypal'
                          ? 'border-sky-600 bg-sky-50 text-sky-950 ring-2 ring-sky-500/20 shadow-xs'
                          : 'border-slate-200 bg-white hover:border-slate-300 text-slate-700'
                      }`}
                    >
                      <DollarSign className={`w-4 h-4 ${selectedMethod === 'paypal' ? 'text-sky-600' : 'text-slate-500'}`} />
                      <span className="text-[11px] font-bold leading-tight">{tr('PayPal / بطاقة', lang)}</span>
                    </button>
                  )}

                  {allowCreditCard && (
                    <button
                      type="button"
                      onClick={() => handleSelectMethod('credit_card')}
                      className={`p-2.5 rounded-xl border text-center transition-all cursor-pointer flex flex-col items-center justify-center gap-1 ${
                        selectedMethod === 'credit_card'
                          ? 'border-emerald-600 bg-emerald-50 text-emerald-950 ring-2 ring-emerald-500/20 shadow-xs'
                          : 'border-slate-200 bg-white hover:border-slate-300 text-slate-700'
                      }`}
                    >
                      <CreditCard className={`w-4 h-4 ${selectedMethod === 'credit_card' ? 'text-emerald-600' : 'text-slate-500'}`} />
                      <span className="text-[11px] font-bold leading-tight">{tr('بطاقة بنكية', lang)}</span>
                      <CardBrandLogos size="xs" className="mt-0.5 justify-center" />
                    </button>
                  )}

                  {allowBank && (
                    <button
                      type="button"
                      onClick={() => handleSelectMethod('bank_transfer')}
                      className={`p-2.5 rounded-xl border text-center transition-all cursor-pointer flex flex-col items-center justify-center gap-1 ${
                        selectedMethod === 'bank_transfer'
                          ? 'border-indigo-600 bg-indigo-50 text-indigo-950 ring-2 ring-indigo-500/20 shadow-xs'
                          : 'border-slate-200 bg-white hover:border-slate-300 text-slate-700'
                      }`}
                    >
                      <Building2 className={`w-4 h-4 ${selectedMethod === 'bank_transfer' ? 'text-indigo-600' : 'text-slate-500'}`} />
                      <span className="text-[11px] font-bold leading-tight line-clamp-1">
                        {settings.bankAccount?.bankName || tr('التجاري وفا بنك (Attijariwafa Bank)', lang)}
                      </span>
                    </button>
                  )}

                  {allowCihBank && (
                    <button
                      type="button"
                      onClick={() => handleSelectMethod('bank_transfer_cih')}
                      className={`p-2.5 rounded-xl border text-center transition-all cursor-pointer flex flex-col items-center justify-center gap-1 ${
                        selectedMethod === 'bank_transfer_cih'
                          ? 'border-cyan-600 bg-cyan-50 text-cyan-950 ring-2 ring-cyan-500/20 shadow-xs'
                          : 'border-slate-200 bg-white hover:border-slate-300 text-slate-700'
                      }`}
                    >
                      <Building2 className={`w-4 h-4 ${selectedMethod === 'bank_transfer_cih' ? 'text-cyan-600' : 'text-slate-500'}`} />
                      <span className="text-[11px] font-bold leading-tight line-clamp-1">
                        {settings.cihBankAccount?.bankName || tr('سياش بنك (CIH Bank)', lang)}
                      </span>
                    </button>
                  )}

                  {allowCashPlus && (
                    <button
                      type="button"
                      onClick={() => handleSelectMethod('cash_plus')}
                      className={`p-2.5 rounded-xl border text-center transition-all cursor-pointer flex flex-col items-center justify-center gap-1 ${
                        selectedMethod === 'cash_plus'
                          ? 'border-amber-600 bg-amber-50 text-amber-950 ring-2 ring-amber-500/20 shadow-xs'
                          : 'border-slate-200 bg-white hover:border-slate-300 text-slate-700'
                      }`}
                    >
                      <Wallet className={`w-4 h-4 ${selectedMethod === 'cash_plus' ? 'text-amber-600' : 'text-slate-500'}`} />
                      <span className="text-[11px] font-bold leading-tight">{tr('كاش بليس', lang)}</span>
                    </button>
                  )}

                  {enabledCustomMethods.map((cm) => {
                    const isCmSelected = selectedMethod === cm.id || selectedMethod === `custom_${cm.id}`;
                    return (
                      <button
                        key={cm.id}
                        type="button"
                        onClick={() => handleSelectMethod(cm.id)}
                        className={`p-2.5 rounded-xl border text-center transition-all cursor-pointer flex flex-col items-center justify-center gap-1 ${
                          isCmSelected
                            ? 'border-purple-600 bg-purple-50 text-purple-950 ring-2 ring-purple-500/20 shadow-xs'
                            : 'border-slate-200 bg-white hover:border-slate-300 text-slate-700'
                        }`}
                      >
                        <Globe className={`w-4 h-4 ${isCmSelected ? 'text-purple-600' : 'text-slate-500'}`} />
                        <span className="text-[11px] font-bold leading-tight line-clamp-1">{cm.name}</span>
                      </button>
                    );
                  })}
                </div>
              </div>

              {/* METHOD: BANK TRANSFER */}
              {selectedMethod === 'bank_transfer' && (
                <div className="space-y-4">
                  <div className="bg-slate-50 p-5 rounded-2xl border border-slate-200 space-y-3">
                    <h4 className="font-bold text-slate-800 text-sm flex items-center gap-2">
                      <Building2 className="w-4 h-4 text-blue-600" />
                      {tr('معلومات الحساب البنكي للإدارة', lang)}
                    </h4>

                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
                      <div className="p-3 bg-white rounded-xl border border-slate-200 flex items-center justify-between gap-2">
                        <div>
                          <span className="text-slate-400 block mb-0.5">{tr('صاحب الحساب:', lang)}</span>
                          <span className="font-bold text-slate-800">{settings.bankAccount.accountHolder}</span>
                        </div>
                        <button
                          type="button"
                          onClick={() => handleCopy(settings.bankAccount.accountHolder, 'holder')}
                          className="px-2.5 py-1.5 rounded-lg bg-indigo-50 hover:bg-indigo-100 text-indigo-700 text-xs font-bold flex items-center gap-1 transition-colors shrink-0 cursor-pointer"
                          title={tr('نسخ صاحب الحساب', lang)}
                        >
                          {copiedKey === 'holder' ? <Check className="w-3.5 h-3.5 text-emerald-600" /> : <Copy className="w-3.5 h-3.5" />}
                          <span>{copiedKey === 'holder' ? tr('تم النسخ!', lang) : tr('نسخ', lang)}</span>
                        </button>
                      </div>
                      <div className="p-3 bg-white rounded-xl border border-slate-200 flex items-center justify-between gap-2">
                        <div>
                          <span className="text-slate-400 block mb-0.5">{tr('اسم البنك:', lang)}</span>
                          <span className="font-bold text-slate-800">{settings.bankAccount.bankName}</span>
                        </div>
                        <button
                          type="button"
                          onClick={() => handleCopy(settings.bankAccount.bankName, 'bankName')}
                          className="px-2.5 py-1.5 rounded-lg bg-indigo-50 hover:bg-indigo-100 text-indigo-700 text-xs font-bold flex items-center gap-1 transition-colors shrink-0 cursor-pointer"
                          title={tr('نسخ اسم البنك', lang)}
                        >
                          {copiedKey === 'bankName' ? <Check className="w-3.5 h-3.5 text-emerald-600" /> : <Copy className="w-3.5 h-3.5" />}
                          <span>{copiedKey === 'bankName' ? tr('تم النسخ!', lang) : tr('نسخ', lang)}</span>
                        </button>
                      </div>
                    </div>

                    {/* RIB */}
                    <div className="p-3 bg-white rounded-xl border border-slate-200 flex items-center justify-between gap-2">
                      <div>
                        <span className="text-slate-400 text-xs block mb-0.5">{tr('رقم الحساب / RIB (24 رقماً):', lang)}</span>
                        <span className="font-mono font-bold text-slate-900 text-sm tracking-wide" dir="ltr">
                          {settings.bankAccount.rib}
                        </span>
                      </div>
                      <button
                        type="button"
                        onClick={() => handleCopy(settings.bankAccount.rib, 'rib')}
                        className="px-3 py-1.5 rounded-lg bg-indigo-50 hover:bg-indigo-100 text-indigo-700 text-xs font-bold flex items-center gap-1 transition-colors shrink-0 cursor-pointer"
                      >
                        {copiedKey === 'rib' ? <Check className="w-3.5 h-3.5 text-emerald-600" /> : <Copy className="w-3.5 h-3.5" />}
                        {copiedKey === 'rib' ? tr('تم النسخ!', lang) : tr('نسخ RIB', lang)}
                      </button>
                    </div>

                    {/* IBAN */}
                    <div className="p-3 bg-white rounded-xl border border-slate-200 flex items-center justify-between gap-2">
                      <div>
                        <span className="text-slate-400 text-xs block mb-0.5">IBAN:</span>
                        <span className="font-mono font-bold text-slate-900 text-sm tracking-wide" dir="ltr">
                          {settings.bankAccount.iban}
                        </span>
                      </div>
                      <button
                        type="button"
                        onClick={() => handleCopy(settings.bankAccount.iban, 'iban')}
                        className="px-3 py-1.5 rounded-lg bg-indigo-50 hover:bg-indigo-100 text-indigo-700 text-xs font-bold flex items-center gap-1 transition-colors shrink-0 cursor-pointer"
                      >
                        {copiedKey === 'iban' ? <Check className="w-3.5 h-3.5 text-emerald-600" /> : <Copy className="w-3.5 h-3.5" />}
                        {copiedKey === 'iban' ? tr('تم النسخ!', lang) : tr('نسخ IBAN', lang)}
                      </button>
                    </div>

                    <p className="text-xs text-slate-500 italic bg-amber-50/70 p-3 rounded-xl border border-amber-200/60 text-amber-900">
                      📌 <strong>{tr('ملاحظة:', lang)}</strong> {settings.bankAccount.additionalInstructions}
                    </p>
                  </div>

                  {/* Proof Upload (Bank Transfer) */}
                  <div className="space-y-2">
                    <div className="flex items-center justify-between flex-wrap gap-2">
                      <label htmlFor="pm-bank-receipt-file" className="block text-xs font-bold text-slate-700">
                        {tr('إثبات التحويل البنكي (صورة الوصل من معرض الهاتف أو الجهاز)', lang)} <span className="text-rose-500">*</span>
                      </label>
                      <span className="text-[10px] font-semibold text-indigo-700 bg-indigo-50 border border-indigo-200 px-2 py-0.5 rounded-full flex items-center gap-1">
                        <ImageIcon className="w-3 h-3" />
                        <span>{tr('معرض الصور والملفات فقط (بدون كاميرا)', lang)}</span>
                      </span>
                    </div>

                    <input
                      id="pm-bank-receipt-file"
                      ref={bankFileInputRef}
                      type="file"
                      accept={getDeviceReceiptAcceptAttribute()}
                      onChange={handleReceiptFileChange}
                      className="sr-only"
                    />

                    {isProcessingProof ? (
                      <div className="p-6 bg-white rounded-2xl border-2 border-dashed border-indigo-300 flex flex-col items-center justify-center gap-2 text-indigo-700 animate-fade-in">
                        <div className="w-7 h-7 border-2 border-indigo-200 border-t-indigo-600 rounded-full animate-spin" />
                        <span className="text-xs font-bold">{tr('جاري تجهيز ومعاينة صورة الوصل...', lang)}</span>
                      </div>
                    ) : proofFile ? (
                      /* Receipt Preview Card with 3 Action Buttons */
                      <div className="bg-white rounded-2xl border-2 border-indigo-200 shadow-sm p-4 space-y-3.5">
                        <div className="flex items-center justify-between border-b border-slate-100 pb-2">
                          <div className="flex items-center gap-2">
                            <span className="w-2.5 h-2.5 rounded-full bg-emerald-500 animate-ping" />
                            <span className="text-xs font-bold text-slate-800">{tr('معاينة وصل التحويل البنكي', lang)}</span>
                          </div>
                          <span className="text-[11px] font-bold text-emerald-700 bg-emerald-50 border border-emerald-200 px-2.5 py-0.5 rounded-full">
                            {tr('جاهز للإرسال والمراجعة ✓', lang)}
                          </span>
                        </div>

                        {/* Image / File Preview Box */}
                        <div className="relative rounded-xl overflow-hidden border border-slate-200 bg-slate-950 flex items-center justify-center max-h-64 group">
                          {proofFile.url.startsWith('data:application/pdf') || proofFile.name.toLowerCase().endsWith('.pdf') ? (
                            <div className="py-10 px-6 text-center text-white space-y-2">
                              <ImageIcon className="w-10 h-10 text-indigo-400 mx-auto" />
                              <p className="text-xs font-bold">{proofFile.name}</p>
                              <p className="text-[11px] text-slate-300">{tr('ملف وصل الدفع جاهز للإرسال ({size})', lang, { size: proofFile.size })}</p>
                            </div>
                          ) : (
                            <>
                              <img
                                src={proofFile.url}
                                alt={tr('معاينة وصل التحويل البنكي', lang)}
                                className="max-h-60 w-auto object-contain cursor-pointer transition-transform group-hover:scale-[1.02]"
                                onClick={() => setPreviewModalOpen(true)}
                              />
                              <button
                                type="button"
                                onClick={() => setPreviewModalOpen(true)}
                                className="absolute bottom-2.5 end-2.5 px-3 py-1.5 rounded-xl bg-slate-900/80 hover:bg-slate-900 text-white text-xs font-bold flex items-center gap-1.5 backdrop-blur-md transition-colors cursor-pointer shadow-md"
                                title={tr('تكبير ومعاينة الوصل بالحجم الكامل', lang)}
                              >
                                <ZoomIn className="w-3.5 h-3.5 text-indigo-300" />
                                <span>{tr('معاينة بالحجم الكامل', lang)}</span>
                              </button>
                            </>
                          )}
                        </div>

                        {/* Details Info */}
                        <div className="flex items-center justify-between text-xs bg-slate-50 p-2.5 rounded-xl border border-slate-200">
                          <div className="flex items-center gap-2 truncate">
                            <ImageIcon className="w-4 h-4 text-indigo-600 shrink-0" />
                            <span className="font-bold text-slate-800 truncate" title={proofFile.name}>{proofFile.name}</span>
                          </div>
                          <span className="font-mono text-slate-500 shrink-0 font-bold">{proofFile.size}</span>
                        </div>

                        {/* Upload Progress Bar if submitting */}
                        {isSubmitting && (
                          <div className="p-3 bg-indigo-50/80 rounded-xl border border-indigo-100 space-y-1.5 animate-fade-in">
                            <div className="flex items-center justify-between text-xs font-bold text-indigo-900">
                              <span>{tr('جاري رفع الوصل إلى التخزين الدائم وحفظ السجل...', lang)}</span>
                              <span className="font-mono">{uploadProgress}%</span>
                            </div>
                            <div className="w-full bg-indigo-200/60 rounded-full h-2.5 overflow-hidden">
                              <div
                                className="bg-gradient-to-l from-emerald-500 to-indigo-600 h-2.5 rounded-full transition-all duration-300"
                                style={{ width: `${uploadProgress}%` }}
                              />
                            </div>
                          </div>
                        )}

                        {/* The 3 Required Action Buttons */}
                        <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5 pt-1">
                          {/* Button 1: تغيير الصورة */}
                          <label
                            htmlFor="pm-bank-receipt-file"
                            className={`w-full px-3 py-2.5 rounded-xl border border-slate-300 bg-slate-50 hover:bg-slate-100 text-slate-800 text-xs font-bold flex items-center justify-center gap-1.5 transition-colors cursor-pointer shadow-2xs select-none ${
                              isSubmitting ? 'pointer-events-none opacity-50' : ''
                            }`}
                          >
                            <RefreshCw className="w-3.5 h-3.5 text-indigo-600" />
                            <span>{tr('تغيير الصورة', lang)}</span>
                          </label>

                          {/* Button 2: حذف الصورة */}
                          <button
                            type="button"
                            onClick={handleRemoveReceipt}
                            disabled={isSubmitting}
                            className="w-full px-3 py-2.5 rounded-xl border border-rose-200 bg-rose-50 hover:bg-rose-100 text-rose-700 text-xs font-bold flex items-center justify-center gap-1.5 transition-colors disabled:opacity-50 cursor-pointer shadow-2xs"
                          >
                            <Trash2 className="w-3.5 h-3.5 text-rose-600" />
                            <span>{tr('حذف الصورة', lang)}</span>
                          </button>

                          {/* Button 3: إرسال الوصل */}
                          <button
                            type="button"
                            onClick={handleSubmitPayment}
                            disabled={isSubmitting}
                            className="w-full px-3.5 py-2.5 rounded-xl bg-gradient-to-l from-emerald-600 to-teal-700 hover:from-emerald-700 hover:to-teal-800 text-white text-xs font-black shadow-md hover:shadow-lg transition-all flex items-center justify-center gap-1.5 disabled:opacity-50 cursor-pointer"
                          >
                            {isSubmitting ? (
                              <>
                                <div className="w-3.5 h-3.5 border-2 border-white/30 border-t-white rounded-full animate-spin" />
                                <span>{tr('جاري الإرسال...', lang)}</span>
                              </>
                            ) : (
                              <>
                                <Send className="w-3.5 h-3.5" />
                                <span>{tr('إرسال الوصل', lang)}</span>
                              </>
                            )}
                          </button>
                        </div>
                      </div>
                    ) : (
                      /* Pick receipt from phone gallery or device file browser */
                      <label
                        htmlFor="pm-bank-receipt-file"
                        onDragOver={(e) => e.preventDefault()}
                        onDrop={handleReceiptDrop}
                        className="block border-2 border-dashed border-indigo-200 hover:border-indigo-500 rounded-2xl p-6 text-center transition-all bg-indigo-50/20 cursor-pointer select-none"
                      >
                        <div className="w-14 h-14 rounded-2xl bg-indigo-100 text-indigo-700 flex items-center justify-center mx-auto mb-3 shadow-inner">
                          <ImageIcon className="w-7 h-7" />
                        </div>
                        <span className="px-6 py-3 rounded-2xl bg-indigo-600 hover:bg-indigo-700 text-white font-bold text-sm shadow-md hover:shadow-lg transition-all inline-flex items-center gap-2 active:scale-95 cursor-pointer">
                          <Upload className="w-4 h-4" />
                          <span>{tr('رفع صورة الوصل من معرض الهاتف أو الجهاز', lang)}</span>
                        </span>
                        <p className="text-xs text-slate-500 mt-2 font-medium">
                          {tr('اختر صورة الوصل أو الملف المحفوظ من مدير ملفات جهازك (JPG, JPEG, PNG, WebP, PDF)', lang)}
                        </p>
                        <div className="mt-2.5 inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-[11px] font-semibold bg-white border border-slate-200 text-slate-600 shadow-2xs">
                          <ShieldCheck className="w-3.5 h-3.5 text-emerald-600" />
                          <span>{tr('يفتح معرض الصور ومدير الملفات للهاتف أو الحاسوب مباشرة', lang)}</span>
                        </div>
                      </label>
                    )}
                  </div>
                </div>
              )}

              {/* METHOD: CIH BANK TRANSFER */}
              {selectedMethod === 'bank_transfer_cih' && settings.cihBankAccount && (
                <div className="space-y-4">
                  <div className="bg-slate-50 p-5 rounded-2xl border border-slate-200 space-y-3">
                    <h4 className="font-bold text-slate-800 text-sm flex items-center gap-2">
                      <Building2 className="w-4 h-4 text-cyan-600" />
                      {tr('معلومات الحساب البنكي للإدارة — سياش بنك (CIH Bank)', lang)}
                    </h4>

                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
                      <div className="p-3 bg-white rounded-xl border border-slate-200 flex items-center justify-between gap-2">
                        <div>
                          <span className="text-slate-400 block mb-0.5">{tr('صاحب الحساب:', lang)}</span>
                          <span className="font-bold text-slate-800">{settings.cihBankAccount.accountHolder}</span>
                        </div>
                        <button
                          type="button"
                          onClick={() => handleCopy(settings.cihBankAccount!.accountHolder, 'cihHolder')}
                          className="px-2.5 py-1.5 rounded-lg bg-cyan-50 hover:bg-cyan-100 text-cyan-700 text-xs font-bold flex items-center gap-1 transition-colors shrink-0 cursor-pointer"
                        >
                          {copiedKey === 'cihHolder' ? <Check className="w-3.5 h-3.5 text-emerald-600" /> : <Copy className="w-3.5 h-3.5" />}
                          <span>{copiedKey === 'cihHolder' ? tr('تم النسخ!', lang) : tr('نسخ', lang)}</span>
                        </button>
                      </div>
                      <div className="p-3 bg-white rounded-xl border border-slate-200 flex items-center justify-between gap-2">
                        <div>
                          <span className="text-slate-400 block mb-0.5">{tr('اسم البنك:', lang)}</span>
                          <span className="font-bold text-slate-800">{settings.cihBankAccount.bankName}</span>
                        </div>
                        <button
                          type="button"
                          onClick={() => handleCopy(settings.cihBankAccount!.bankName, 'cihBankName')}
                          className="px-2.5 py-1.5 rounded-lg bg-cyan-50 hover:bg-cyan-100 text-cyan-700 text-xs font-bold flex items-center gap-1 transition-colors shrink-0 cursor-pointer"
                        >
                          {copiedKey === 'cihBankName' ? <Check className="w-3.5 h-3.5 text-emerald-600" /> : <Copy className="w-3.5 h-3.5" />}
                          <span>{copiedKey === 'cihBankName' ? tr('تم النسخ!', lang) : tr('نسخ', lang)}</span>
                        </button>
                      </div>
                    </div>

                    {/* RIB */}
                    <div className="p-3 bg-white rounded-xl border border-slate-200 flex items-center justify-between gap-2">
                      <div>
                        <span className="text-slate-400 text-xs block mb-0.5">{tr('رقم الحساب / RIB (24 رقماً):', lang)}</span>
                        <span className="font-mono font-bold text-slate-900 text-sm tracking-wide" dir="ltr">
                          {settings.cihBankAccount.rib}
                        </span>
                      </div>
                      <button
                        type="button"
                        onClick={() => handleCopy(settings.cihBankAccount!.rib, 'cihRib')}
                        className="px-3 py-1.5 rounded-lg bg-cyan-50 hover:bg-cyan-100 text-cyan-700 text-xs font-bold flex items-center gap-1 transition-colors shrink-0 cursor-pointer"
                      >
                        {copiedKey === 'cihRib' ? <Check className="w-3.5 h-3.5 text-emerald-600" /> : <Copy className="w-3.5 h-3.5" />}
                        {copiedKey === 'cihRib' ? tr('تم النسخ!', lang) : tr('نسخ RIB', lang)}
                      </button>
                    </div>

                    {/* IBAN */}
                    <div className="p-3 bg-white rounded-xl border border-slate-200 flex items-center justify-between gap-2">
                      <div>
                        <span className="text-slate-400 text-xs block mb-0.5">IBAN:</span>
                        <span className="font-mono font-bold text-slate-900 text-sm tracking-wide" dir="ltr">
                          {settings.cihBankAccount.iban}
                        </span>
                      </div>
                      <button
                        type="button"
                        onClick={() => handleCopy(settings.cihBankAccount!.iban, 'cihIban')}
                        className="px-3 py-1.5 rounded-lg bg-cyan-50 hover:bg-cyan-100 text-cyan-700 text-xs font-bold flex items-center gap-1 transition-colors shrink-0 cursor-pointer"
                      >
                        {copiedKey === 'cihIban' ? <Check className="w-3.5 h-3.5 text-emerald-600" /> : <Copy className="w-3.5 h-3.5" />}
                        {copiedKey === 'cihIban' ? tr('تم النسخ!', lang) : tr('نسخ IBAN', lang)}
                      </button>
                    </div>

                    {settings.cihBankAccount.additionalInstructions && (
                      <p className="text-xs text-slate-500 italic bg-amber-50/70 p-3 rounded-xl border border-amber-200/60 text-amber-900">
                        📌 <strong>{tr('ملاحظة:', lang)}</strong> {settings.cihBankAccount.additionalInstructions}
                      </p>
                    )}
                  </div>

                  {/* Proof Upload (CIH Bank Transfer) */}
                  <div className="space-y-2">
                    <div className="flex items-center justify-between flex-wrap gap-2">
                      <label htmlFor="pm-cih-receipt-file" className="block text-xs font-bold text-slate-700">
                        {tr('إثبات التحويل البنكي — سياش بنك (صورة الوصل من معرض الهاتف أو الجهاز)', lang)} <span className="text-rose-500">*</span>
                      </label>
                      <span className="text-[10px] font-semibold text-cyan-700 bg-cyan-50 border border-cyan-200 px-2 py-0.5 rounded-full flex items-center gap-1">
                        <ImageIcon className="w-3 h-3" />
                        <span>{tr('معرض الصور والملفات فقط (بدون كاميرا)', lang)}</span>
                      </span>
                    </div>

                    <input
                      id="pm-cih-receipt-file"
                      ref={cihBankFileInputRef}
                      type="file"
                      accept={getDeviceReceiptAcceptAttribute()}
                      onChange={handleReceiptFileChange}
                      className="sr-only"
                    />

                    {isProcessingProof ? (
                      <div className="p-6 bg-white rounded-2xl border-2 border-dashed border-cyan-300 flex flex-col items-center justify-center gap-2 text-cyan-700 animate-fade-in">
                        <div className="w-7 h-7 border-2 border-cyan-200 border-t-cyan-600 rounded-full animate-spin" />
                        <span className="text-xs font-bold">{tr('جاري تجهيز ومعاينة صورة الوصل...', lang)}</span>
                      </div>
                    ) : proofFile ? (
                      <div className="bg-white rounded-2xl border-2 border-cyan-200 shadow-sm p-4 space-y-3.5">
                        <div className="flex items-center justify-between border-b border-slate-100 pb-2">
                          <div className="flex items-center gap-2">
                            <span className="w-2.5 h-2.5 rounded-full bg-emerald-500 animate-ping" />
                            <span className="text-xs font-bold text-slate-800">{tr('معاينة وصل التحويل البنكي (CIH Bank)', lang)}</span>
                          </div>
                          <span className="text-[11px] font-bold text-emerald-700 bg-emerald-50 border border-emerald-200 px-2.5 py-0.5 rounded-full">
                            {tr('جاهز للإرسال والمراجعة ✓', lang)}
                          </span>
                        </div>

                        <div className="relative rounded-xl overflow-hidden border border-slate-200 bg-slate-950 flex items-center justify-center max-h-64 group">
                          {proofFile.url.startsWith('data:application/pdf') || proofFile.name.toLowerCase().endsWith('.pdf') ? (
                            <div className="py-10 px-6 text-center text-white space-y-2">
                              <ImageIcon className="w-10 h-10 text-cyan-400 mx-auto" />
                              <p className="text-xs font-bold">{proofFile.name}</p>
                              <p className="text-[11px] text-slate-300">{tr('ملف وصل الدفع جاهز للإرسال ({size})', lang, { size: proofFile.size })}</p>
                            </div>
                          ) : (
                            <>
                              <img
                                src={proofFile.url}
                                alt={tr('معاينة وصل التحويل البنكي', lang)}
                                className="max-h-60 w-auto object-contain cursor-pointer transition-transform group-hover:scale-[1.02]"
                                onClick={() => setPreviewModalOpen(true)}
                              />
                              <button
                                type="button"
                                onClick={() => setPreviewModalOpen(true)}
                                className="absolute bottom-2.5 end-2.5 px-3 py-1.5 rounded-xl bg-slate-900/80 hover:bg-slate-900 text-white text-xs font-bold flex items-center gap-1.5 backdrop-blur-md transition-colors cursor-pointer shadow-md"
                                title={tr('تكبير ومعاينة الوصل بالحجم الكامل', lang)}
                              >
                                <ZoomIn className="w-3.5 h-3.5 text-cyan-300" />
                                <span>{tr('معاينة بالحجم الكامل', lang)}</span>
                              </button>
                            </>
                          )}
                        </div>

                        <div className="flex items-center justify-between text-xs bg-slate-50 p-2.5 rounded-xl border border-slate-200">
                          <div className="flex items-center gap-2 truncate">
                            <ImageIcon className="w-4 h-4 text-cyan-600 shrink-0" />
                            <span className="font-bold text-slate-800 truncate" title={proofFile.name}>{proofFile.name}</span>
                          </div>
                          <span className="font-mono text-slate-500 shrink-0 font-bold">{proofFile.size}</span>
                        </div>

                        {isSubmitting && (
                          <div className="p-3 bg-cyan-50/80 rounded-xl border border-cyan-100 space-y-1.5 animate-fade-in">
                            <div className="flex items-center justify-between text-xs font-bold text-cyan-900">
                              <span>{tr('جاري رفع الوصل إلى التخزين الدائم وحفظ السجل...', lang)}</span>
                              <span className="font-mono">{uploadProgress}%</span>
                            </div>
                            <div className="w-full bg-cyan-200/60 rounded-full h-2.5 overflow-hidden">
                              <div
                                className="bg-gradient-to-l from-emerald-500 to-cyan-600 h-2.5 rounded-full transition-all duration-300"
                                style={{ width: `${uploadProgress}%` }}
                              />
                            </div>
                          </div>
                        )}

                        <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5 pt-1">
                          <label
                            htmlFor="pm-cih-receipt-file"
                            className={`w-full px-3 py-2.5 rounded-xl border border-slate-300 bg-slate-50 hover:bg-slate-100 text-slate-800 text-xs font-bold flex items-center justify-center gap-1.5 transition-colors cursor-pointer shadow-2xs select-none ${
                              isSubmitting ? 'pointer-events-none opacity-50' : ''
                            }`}
                          >
                            <RefreshCw className="w-3.5 h-3.5 text-cyan-600" />
                            <span>{tr('تغيير الصورة', lang)}</span>
                          </label>

                          <button
                            type="button"
                            onClick={handleRemoveReceipt}
                            disabled={isSubmitting}
                            className="w-full px-3 py-2.5 rounded-xl border border-rose-200 bg-rose-50 hover:bg-rose-100 text-rose-700 text-xs font-bold flex items-center justify-center gap-1.5 transition-colors disabled:opacity-50 cursor-pointer shadow-2xs"
                          >
                            <Trash2 className="w-3.5 h-3.5 text-rose-600" />
                            <span>{tr('حذف الصورة', lang)}</span>
                          </button>

                          <button
                            type="button"
                            onClick={handleSubmitPayment}
                            disabled={isSubmitting}
                            className="w-full px-3.5 py-2.5 rounded-xl bg-gradient-to-l from-emerald-600 to-teal-700 hover:from-emerald-700 hover:to-teal-800 text-white text-xs font-black shadow-md hover:shadow-lg transition-all flex items-center justify-center gap-1.5 disabled:opacity-50 cursor-pointer"
                          >
                            {isSubmitting ? (
                              <>
                                <div className="w-3.5 h-3.5 border-2 border-white/30 border-t-white rounded-full animate-spin" />
                                <span>{tr('جاري الإرسال...', lang)}</span>
                              </>
                            ) : (
                              <>
                                <Send className="w-3.5 h-3.5" />
                                <span>{tr('إرسال الوصل', lang)}</span>
                              </>
                            )}
                          </button>
                        </div>
                      </div>
                    ) : (
                      <label
                        htmlFor="pm-cih-receipt-file"
                        onDragOver={(e) => e.preventDefault()}
                        onDrop={handleReceiptDrop}
                        className="block border-2 border-dashed border-cyan-200 hover:border-cyan-500 rounded-2xl p-6 text-center transition-all bg-cyan-50/20 cursor-pointer select-none"
                      >
                        <div className="w-14 h-14 rounded-2xl bg-cyan-100 text-cyan-700 flex items-center justify-center mx-auto mb-3 shadow-inner">
                          <ImageIcon className="w-7 h-7" />
                        </div>
                        <span className="px-6 py-3 rounded-2xl bg-cyan-600 hover:bg-cyan-700 text-white font-bold text-sm shadow-md hover:shadow-lg transition-all inline-flex items-center gap-2 active:scale-95 cursor-pointer">
                          <Upload className="w-4 h-4" />
                          <span>{tr('رفع صورة الوصل من معرض الهاتف أو الجهاز', lang)}</span>
                        </span>
                        <p className="text-xs text-slate-500 mt-2 font-medium">
                          {tr('اختر صورة الوصل أو الملف المحفوظ من مدير ملفات جهازك (JPG, JPEG, PNG, WebP, PDF)', lang)}
                        </p>
                        <div className="mt-2.5 inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-[11px] font-semibold bg-white border border-slate-200 text-slate-600 shadow-2xs">
                          <ShieldCheck className="w-3.5 h-3.5 text-emerald-600" />
                          <span>{tr('يفتح معرض الصور ومدير الملفات للهاتف أو الحاسوب مباشرة', lang)}</span>
                        </div>
                      </label>
                    )}
                  </div>
                </div>
              )}

              {/* METHOD: CASH PLUS */}
              {selectedMethod === 'cash_plus' && (
                <div className="space-y-4">
                  <div className="bg-amber-50/50 p-5 rounded-2xl border border-amber-200 space-y-3">
                    <h4 className="font-bold text-slate-800 text-sm flex items-center gap-2">
                      <Wallet className="w-4 h-4 text-amber-600" />
                      {tr('معلومات التحويل والدفع عبر كاش بليس (Cash Plus)', lang)}
                    </h4>

                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
                      <div className="p-3 bg-white rounded-xl border border-amber-200/80 flex items-center justify-between gap-2">
                        <div>
                          <span className="text-slate-400 block mb-0.5">{tr('اسم المستفيد:', lang)}</span>
                          <span className="font-bold text-slate-800">{settings.cashPlus.beneficiaryName}</span>
                        </div>
                        <button
                          type="button"
                          onClick={() => handleCopy(settings.cashPlus.beneficiaryName, 'cpBeneficiary')}
                          className="px-2.5 py-1.5 rounded-lg bg-amber-100 hover:bg-amber-200 text-amber-800 text-xs font-bold flex items-center gap-1 transition-colors shrink-0 cursor-pointer"
                          title={tr('نسخ اسم المستفيد', lang)}
                        >
                          {copiedKey === 'cpBeneficiary' ? <Check className="w-3.5 h-3.5 text-emerald-600" /> : <Copy className="w-3.5 h-3.5" />}
                          <span>{copiedKey === 'cpBeneficiary' ? tr('تم النسخ!', lang) : tr('نسخ', lang)}</span>
                        </button>
                      </div>
                      <div className="p-3 bg-white rounded-xl border border-amber-200/80 flex items-center justify-between gap-2">
                        <div>
                          <span className="text-slate-400 block mb-0.5">{tr('رقم الهاتف:', lang)}</span>
                          <span className="font-bold text-slate-800 font-mono" dir="ltr">{settings.cashPlus.phone}</span>
                        </div>
                        <button
                          type="button"
                          onClick={() => handleCopy(settings.cashPlus.phone, 'cpPhone')}
                          className="px-2.5 py-1.5 rounded-lg bg-amber-100 hover:bg-amber-200 text-amber-800 text-xs font-bold flex items-center gap-1 transition-colors shrink-0 cursor-pointer"
                          title={tr('نسخ رقم الهاتف', lang)}
                        >
                          {copiedKey === 'cpPhone' ? <Check className="w-3.5 h-3.5 text-emerald-600" /> : <Copy className="w-3.5 h-3.5" />}
                          <span>{copiedKey === 'cpPhone' ? tr('تم النسخ!', lang) : tr('نسخ', lang)}</span>
                        </button>
                      </div>
                    </div>

                    {/* Account / Reference */}
                    <div className="p-3 bg-white rounded-xl border border-amber-200/80 flex items-center justify-between gap-2">
                      <div>
                        <span className="text-slate-400 text-xs block mb-0.5">{tr('رقم الحساب / المرجع:', lang)}</span>
                        <span className="font-mono font-bold text-amber-800 text-sm tracking-wide" dir="ltr">
                          {settings.cashPlus.accountOrRef}
                        </span>
                      </div>
                      <button
                        type="button"
                        onClick={() => handleCopy(settings.cashPlus.accountOrRef, 'cpRef')}
                        className="px-3 py-1.5 rounded-lg bg-amber-100 hover:bg-amber-200 text-amber-800 text-xs font-bold flex items-center gap-1 transition-colors shrink-0 cursor-pointer"
                      >
                        {copiedKey === 'cpRef' ? <Check className="w-3.5 h-3.5 text-emerald-600" /> : <Copy className="w-3.5 h-3.5" />}
                        {copiedKey === 'cpRef' ? tr('تم النسخ!', lang) : tr('نسخ المرجع', lang)}
                      </button>
                    </div>

                    {settings.cashPlus.instructions && (
                      <p className="text-xs text-amber-900 bg-amber-100/60 p-3 rounded-xl border border-amber-200">
                        💡 <strong>{tr('تعليمات:', lang)}</strong> {settings.cashPlus.instructions}
                      </p>
                    )}

                    {/* QR Code */}
                    {Boolean(settings.cashPlus?.qrCodeEnabled && settings.cashPlus?.qrCodeUrl) && (
                      <div className="flex flex-col sm:flex-row items-center gap-3.5 p-3.5 bg-white rounded-xl border-2 border-amber-300 shadow-2xs">
                        <img
                          src={settings.cashPlus.qrCodeUrl}
                          alt="QR Code Cash Plus"
                          className="w-28 h-28 object-contain rounded-xl border border-slate-200 bg-white p-1.5 shadow-2xs shrink-0"
                        />
                        <div className="flex-1 space-y-1.5 text-start w-full sm:w-auto">
                          <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[10px] font-bold bg-amber-100 text-amber-900 border border-amber-300">
                            <QrCode className="w-3 h-3 text-amber-700" />
                            <span>{tr('الدفع السريع عبر QR Code', lang)}</span>
                          </span>
                          <p className="text-xs text-slate-700 leading-relaxed font-medium">
                            {settings.cashPlus.qrCodeInstructions || tr('امسح رمز الاستجابة السريعة (QR Code) عبر تطبيق كاش بليس في هاتفك لإتمام التحويل والدفع فوراً.', lang)}
                          </p>
                          <div className="pt-1 flex items-center gap-2 flex-wrap">
                            <a
                              href={settings.cashPlus.qrCodeUrl}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-amber-50 hover:bg-amber-100 text-amber-800 border border-amber-200 text-[11px] font-bold transition-colors"
                            >
                              <Eye className="w-3 h-3" />
                              <span>{tr('عرض الرمز بالحجم الكامل', lang)}</span>
                            </a>
                            <a
                              href={settings.cashPlus.qrCodeUrl}
                              download={settings.cashPlus.qrCodeFileName || 'cashplus-qrcode.png'}
                              className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-slate-100 hover:bg-slate-200 text-slate-700 border border-slate-200 text-[11px] font-bold transition-colors"
                            >
                              <Download className="w-3 h-3" />
                              <span>{tr('تحميل الرمز', lang)}</span>
                            </a>
                          </div>
                        </div>
                      </div>
                    )}
                  </div>

                  {/* Proof Upload (Cash Plus) */}
                  <div className="space-y-2">
                    <div className="flex items-center justify-between flex-wrap gap-2">
                      <label htmlFor="pm-cashplus-receipt-file" className="block text-xs font-bold text-slate-700">
                        {tr('إثبات وصل كاش بليس (صورة الوصل من معرض الهاتف أو الجهاز)', lang)} <span className="text-rose-500">*</span>
                      </label>
                      <span className="text-[10px] font-semibold text-amber-900 bg-amber-100 border border-amber-300 px-2 py-0.5 rounded-full flex items-center gap-1">
                        <ImageIcon className="w-3 h-3 text-amber-700" />
                        <span>{tr('معرض الصور والملفات فقط (بدون كاميرا)', lang)}</span>
                      </span>
                    </div>

                    <input
                      id="pm-cashplus-receipt-file"
                      ref={cashPlusFileInputRef}
                      type="file"
                      accept={getDeviceReceiptAcceptAttribute()}
                      onChange={handleReceiptFileChange}
                      className="sr-only"
                    />

                    {isProcessingProof ? (
                      <div className="p-6 bg-white rounded-2xl border-2 border-dashed border-amber-300 flex flex-col items-center justify-center gap-2 text-amber-700 animate-fade-in">
                        <div className="w-7 h-7 border-2 border-amber-200 border-t-amber-600 rounded-full animate-spin" />
                        <span className="text-xs font-bold">{tr('جاري تجهيز ومعاينة صورة الوصل...', lang)}</span>
                      </div>
                    ) : proofFile ? (
                      /* Receipt Preview Card with 3 Action Buttons */
                      <div className="bg-white rounded-2xl border-2 border-amber-300 shadow-sm p-4 space-y-3.5">
                        <div className="flex items-center justify-between border-b border-amber-100 pb-2">
                          <div className="flex items-center gap-2">
                            <span className="w-2.5 h-2.5 rounded-full bg-emerald-500 animate-ping" />
                            <span className="text-xs font-bold text-slate-800">{tr('معاينة وصل كاش بليس (Cash Plus)', lang)}</span>
                          </div>
                          <span className="text-[11px] font-bold text-emerald-700 bg-emerald-50 border border-emerald-200 px-2.5 py-0.5 rounded-full">
                            {tr('جاهز للإرسال والمراجعة ✓', lang)}
                          </span>
                        </div>

                        {/* Image / File Preview Box */}
                        <div className="relative rounded-xl overflow-hidden border border-slate-200 bg-slate-950 flex items-center justify-center max-h-64 group">
                          {proofFile.url.startsWith('data:application/pdf') || proofFile.name.toLowerCase().endsWith('.pdf') ? (
                            <div className="py-10 px-6 text-center text-white space-y-2">
                              <ImageIcon className="w-10 h-10 text-amber-400 mx-auto" />
                              <p className="text-xs font-bold">{proofFile.name}</p>
                              <p className="text-[11px] text-slate-300">{tr('ملف وصل الدفع جاهز للإرسال ({size})', lang, { size: proofFile.size })}</p>
                            </div>
                          ) : (
                            <>
                              <img
                                src={proofFile.url}
                                alt={tr('معاينة وصل كاش بليس (Cash Plus)', lang)}
                                className="max-h-60 w-auto object-contain cursor-pointer transition-transform group-hover:scale-[1.02]"
                                onClick={() => setPreviewModalOpen(true)}
                              />
                              <button
                                type="button"
                                onClick={() => setPreviewModalOpen(true)}
                                className="absolute bottom-2.5 end-2.5 px-3 py-1.5 rounded-xl bg-slate-900/80 hover:bg-slate-900 text-white text-xs font-bold flex items-center gap-1.5 backdrop-blur-md transition-colors cursor-pointer shadow-md"
                                title={tr('تكبير ومعاينة الوصل بالحجم الكامل', lang)}
                              >
                                <ZoomIn className="w-3.5 h-3.5 text-amber-300" />
                                <span>{tr('معاينة بالحجم الكامل', lang)}</span>
                              </button>
                            </>
                          )}
                        </div>

                        {/* Details Info */}
                        <div className="flex items-center justify-between text-xs bg-amber-50/50 p-2.5 rounded-xl border border-amber-200">
                          <div className="flex items-center gap-2 truncate">
                            <ImageIcon className="w-4 h-4 text-amber-700 shrink-0" />
                            <span className="font-bold text-slate-800 truncate" title={proofFile.name}>{proofFile.name}</span>
                          </div>
                          <span className="font-mono text-slate-500 shrink-0 font-bold">{proofFile.size}</span>
                        </div>

                        {/* Upload Progress Bar if submitting */}
                        {isSubmitting && (
                          <div className="p-3 bg-amber-50 rounded-xl border border-amber-200 space-y-1.5 animate-fade-in">
                            <div className="flex items-center justify-between text-xs font-bold text-amber-950">
                              <span>{tr('جاري رفع الوصل إلى التخزين الدائم وحفظ السجل...', lang)}</span>
                              <span className="font-mono">{uploadProgress}%</span>
                            </div>
                            <div className="w-full bg-amber-200 rounded-full h-2.5 overflow-hidden">
                              <div
                                className="bg-gradient-to-l from-emerald-500 to-amber-600 h-2.5 rounded-full transition-all duration-300"
                                style={{ width: `${uploadProgress}%` }}
                              />
                            </div>
                          </div>
                        )}

                        {/* The 3 Required Action Buttons */}
                        <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5 pt-1">
                          <label
                            htmlFor="pm-cashplus-receipt-file"
                            className={`w-full px-3 py-2.5 rounded-xl border border-slate-300 bg-slate-50 hover:bg-slate-100 text-slate-800 text-xs font-bold flex items-center justify-center gap-1.5 transition-colors cursor-pointer shadow-2xs select-none ${
                              isSubmitting ? 'pointer-events-none opacity-50' : ''
                            }`}
                          >
                            <RefreshCw className="w-3.5 h-3.5 text-amber-700" />
                            <span>{tr('تغيير الصورة', lang)}</span>
                          </label>

                          <button
                            type="button"
                            onClick={handleRemoveReceipt}
                            disabled={isSubmitting}
                            className="w-full px-3 py-2.5 rounded-xl border border-rose-200 bg-rose-50 hover:bg-rose-100 text-rose-700 text-xs font-bold flex items-center justify-center gap-1.5 transition-colors disabled:opacity-50 cursor-pointer shadow-2xs"
                          >
                            <Trash2 className="w-3.5 h-3.5 text-rose-600" />
                            <span>{tr('حذف الصورة', lang)}</span>
                          </button>

                          <button
                            type="button"
                            onClick={handleSubmitPayment}
                            disabled={isSubmitting}
                            className="w-full px-3.5 py-2.5 rounded-xl bg-gradient-to-l from-emerald-600 to-teal-700 hover:from-emerald-700 hover:to-teal-800 text-white text-xs font-black shadow-md hover:shadow-lg transition-all flex items-center justify-center gap-1.5 disabled:opacity-50 cursor-pointer"
                          >
                            {isSubmitting ? (
                              <>
                                <div className="w-3.5 h-3.5 border-2 border-white/30 border-t-white rounded-full animate-spin" />
                                <span>{tr('جاري الإرسال...', lang)}</span>
                              </>
                            ) : (
                              <>
                                <Send className="w-3.5 h-3.5" />
                                <span>{tr('إرسال الوصل', lang)}</span>
                              </>
                            )}
                          </button>
                        </div>
                      </div>
                    ) : (
                      <label
                        htmlFor="pm-cashplus-receipt-file"
                        onDragOver={(e) => e.preventDefault()}
                        onDrop={handleReceiptDrop}
                        className="block border-2 border-dashed border-amber-300 hover:border-amber-500 rounded-2xl p-6 text-center transition-all bg-amber-50/30 cursor-pointer select-none"
                      >
                        <div className="w-14 h-14 rounded-2xl bg-amber-100 text-amber-800 flex items-center justify-center mx-auto mb-3 shadow-inner">
                          <ImageIcon className="w-7 h-7 text-amber-700" />
                        </div>
                        <span className="px-6 py-3 rounded-2xl bg-gradient-to-l from-amber-600 to-amber-700 hover:from-amber-700 hover:to-amber-800 text-white font-bold text-sm shadow-md hover:shadow-lg transition-all inline-flex items-center gap-2 active:scale-95 cursor-pointer">
                          <Upload className="w-4 h-4" />
                          <span>{tr('رفع صورة الوصل من معرض الهاتف أو الجهاز', lang)}</span>
                        </span>
                        <p className="text-xs text-slate-500 mt-2 font-medium">
                          {tr('اختر صورة وصل الإيداع أو الملف المحفوظ من مدير ملفات جهازك (JPG, JPEG, PNG, WebP, PDF)', lang)}
                        </p>
                        <div className="mt-2.5 inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-[11px] font-semibold bg-white border border-amber-200 text-amber-900 shadow-2xs">
                          <ShieldCheck className="w-3.5 h-3.5 text-emerald-600" />
                          <span>{tr('يفتح معرض الصور ومدير الملفات للهاتف أو الحاسوب مباشرة', lang)}</span>
                        </div>
                      </label>
                    )}
                  </div>
                </div>
              )}

              {/* METHOD: CREDIT / DEBIT CARD (Unified PayPal Supported Cards or Configured External Gateway) */}
              {selectedMethod === 'credit_card' && (
                <div className="space-y-4">
                  <div className="bg-emerald-50/70 p-5 rounded-2xl border border-emerald-200 space-y-3">
                    <div className="flex items-center justify-between gap-2 flex-wrap">
                      <h4 className="font-bold text-slate-800 text-sm flex items-center gap-2">
                        <CreditCard className="w-4 h-4 text-emerald-600" />
                        {settings.creditCard.gatewayName || tr('الدفع الإلكتروني الآمن بالبطاقة البنكية (Visa / Mastercard)', lang)}
                      </h4>
                      <span className="text-[10px] px-2.5 py-0.5 rounded-full font-bold bg-emerald-100 text-emerald-800 border border-emerald-200 flex items-center gap-1">
                        <Lock className="w-3 h-3" />
                        <span>{tr('تأكيد رسمي عبر الخادم', lang)}</span>
                      </span>
                    </div>

                    <p className="text-xs text-slate-600 leading-relaxed">
                      {settings.creditCard.instructions || tr('دفع آمن بالبطاقة البنكية المغربية والدولية (Visa / Mastercard). لا تُحتسب العملية مدفوعة إلا بعد تأكيد الخصم بنجاح.', lang)}
                    </p>
                    <CardBrandLogos size="sm" showAcceptedLabel />
                  </div>

                  {settings.creditCard?.paymentUrl ? (
                    <div className="space-y-4">
                      <div className="p-4 bg-white rounded-2xl border border-emerald-200 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                        <div>
                          <span className="font-bold text-slate-900 text-xs block">
                            {tr('بوابة الدفع الخارجية بالبطاقة البنكية', lang)}
                          </span>
                          <span className="text-[11px] text-slate-600 block mt-0.5">
                            {tr('أكمل الأداء عبر الرابط الآمن أدناه ثم أدخل رقم المرجع أو أرفق إشعار الدفع للمراجعة الإدارية.', lang)}
                          </span>
                        </div>
                        <a
                          href={settings.creditCard.paymentUrl}
                          target="_blank"
                          rel="noopener noreferrer"
                          onClick={() =>
                            savePrePaymentStateSnapshot({
                              purpose: isAdCampaign ? 'ad_campaign' : isRenewal ? 'renewal' : 'activation',
                              paymentMethod: 'credit_card',
                              tenantId: tenant.id,
                              originPath: getCurrentSafeInternalPath(),
                              scrollY: prePaymentScrollYRef.current,
                              draftData: isAdCampaign ? adCampaignData : undefined,
                            })
                          }
                          className="inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold transition-colors shrink-0 shadow-sm"
                        >
                          <ExternalLink className="w-4 h-4" />
                          <span>{tr('فتح بوابة الدفع بالبطاقة', lang)}</span>
                        </a>
                      </div>

                      <div className="p-4 bg-slate-50 rounded-2xl border border-slate-200 text-xs space-y-2">
                        <label className="block font-bold text-slate-700">
                          {tr('رقم المرجع / العملية بعد إتمام الأداء:', lang)}
                        </label>
                        <input
                          type="text"
                          value={txnRef}
                          onChange={(e) => setTxnRef(e.target.value)}
                          placeholder={tr('أدخل رقم العملية الظاهر في الوصل', lang)}
                          dir="ltr"
                          className="w-full p-3 rounded-xl border border-slate-300 focus:ring-2 focus:ring-emerald-500 focus:outline-none font-mono text-sm bg-white"
                        />
                      </div>

                      <CommissionBreakdownCard
                        originalAmount={effectiveAmount}
                        currency={effectiveCurrency}
                        paymentMethod="credit_card"
                        paidOriginalAmount={
                          effectiveCurrency === 'MAD'
                            ? onlineCardPaypalMarkup.paidOriginalAmount
                            : undefined
                        }
                        paidGrossAmount={
                          effectiveCurrency === 'MAD'
                            ? onlineCardPaypalMarkup.paidFinalAmount
                            : undefined
                        }
                        paidCurrency={effectiveCurrency === 'MAD' ? 'USD' : undefined}
                        compact
                      />
                    </div>
                  ) : (
                    <div className="bg-white p-5 rounded-2xl border border-emerald-200/90 shadow-sm space-y-3">
                      <div className="flex items-center justify-between gap-2 flex-wrap">
                        <span className="text-xs font-bold text-slate-800">
                          {tr('الدفع الفوري بالبطاقة البنكية المدعومة (Visa / Mastercard):', lang)}
                        </span>
                        <span className="text-[11px] text-emerald-600 font-bold flex items-center gap-1">
                          <CheckCircle2 className="w-3.5 h-3.5" />
                          <span>{tr('تحقق وتوثيق فوري', lang)}</span>
                        </span>
                      </div>

                      <PayPalCheckoutButton
                        type="card"
                        amount={effectiveAmount}
                        currency={effectiveCurrency}
                        country={tenant.country}
                        exchangeRate={paymentSettings.exchangeRate}
                        supporterName={tenant.ownerName || tenant.name}
                        supporterPhone={tenant.ownerPhone || ''}
                        supporterMessage={
                          isAdCampaign
                            ? `رسوم الحملة الإعلانية: ${adCampaignData?.campaignTitle || tenant.name}`
                            : `رسوم ${isRenewal ? 'تجديد اشتراك' : 'تفعيل منصة'}: ${tenant.name}`
                        }
                        donorName={tenant.ownerName || tenant.name}
                        donorPhone={tenant.ownerPhone || ''}
                        donorNote={
                          isAdCampaign
                            ? `رسوم الحملة الإعلانية: ${adCampaignData?.campaignTitle || tenant.name}`
                            : `رسوم ${isRenewal ? 'تجديد اشتراك' : 'تفعيل منصة'}: ${tenant.name}`
                        }
                        purpose={isAdCampaign ? 'ad_campaign' : isRenewal ? 'renewal' : 'activation'}
                        tenantId={tenant.id}
                        tenantName={tenant.name}
                        tenantSlug={tenant.slug}
                        ownerId={tenant.ownerId}
                        ownerName={tenant.ownerName}
                        ownerPhone={tenant.ownerPhone}
                        requestId={isAdCampaign ? adCampaignData?.requestId : undefined}
                        monthsCount={isAdCampaign ? adCampaignData?.monthsCount : undefined}
                        adCampaignTitle={isAdCampaign ? adCampaignData?.campaignTitle : undefined}
                        periodStart={isAdCampaign ? adCampaignData?.startDate : undefined}
                        periodEnd={isAdCampaign ? adCampaignData?.endDate : undefined}
                        draftData={isAdCampaign ? adCampaignData : undefined}
                        onSuccess={(details, fullResult) => handleOnlineGatewaySuccess(details, fullResult, 'credit_card')}
                        onError={(err) => {
                          setErrorMessage(err || tr('حدث خطأ أثناء معالجة الدفع بالبطاقة البنكية.', lang));
                        }}
                        onCancel={() => {
                          setErrorMessage(tr('تم إلغاء عملية الدفع بالبطاقة قبل تأكيدها. لم يتم تسجيل أي عملية مدفوعة.', lang));
                        }}
                      />
                    </div>
                  )}

                  <div className="p-3 bg-emerald-50 rounded-xl border border-emerald-200 flex items-center gap-2 text-xs text-emerald-800">
                    <ShieldCheck className="w-4 h-4 text-emerald-600 shrink-0" />
                    <span>{tr('حماية مصرفية مشفرة: لا نقوم إطلاقاً بتخزين أرقام بطاقتك أو رمز الأمان على خوادمنا.', lang)}</span>
                  </div>
                </div>
              )}

              {/* METHOD: PAYPAL (Smart Integration & Buttons) */}
              {selectedMethod === 'paypal' && (
                <div className="space-y-4">
                  <div className="bg-sky-50/70 p-5 rounded-2xl border border-sky-200 space-y-3">
                    <div className="flex items-center justify-between gap-2 flex-wrap">
                      <h4 className="font-bold text-slate-800 text-sm flex items-center gap-2">
                        <DollarSign className="w-4 h-4 text-sky-600" />
                        {tr('الدفع المباشر والآمن عبر PayPal أو البطاقات الدولية', lang)}
                      </h4>
                      <span className="text-[10px] px-2.5 py-0.5 rounded-full font-bold bg-sky-100 text-sky-800 border border-sky-200">
                        {settings.paypal.mode === 'live' ? tr('وضع حقيقي Live', lang) : tr('وضع تجريبي Sandbox', lang)}
                      </span>
                    </div>

                    <p className="text-xs text-slate-600 leading-relaxed">
                      {settings.paypal.instructions || tr('يمكنكم إتمام عملية الدفع مباشرة وبشكل آمن عبر حسابكم على PayPal أو بواسطة البطاقات البنكية الدولية Visa و Mastercard.', lang)}
                    </p>

                    {settings.paypal.email && (
                      <div className="p-3 bg-white rounded-xl border border-sky-200 flex items-center justify-between gap-2">
                        <div>
                          <span className="text-slate-400 text-xs block mb-0.5">{tr('حساب PayPal الرسمي:', lang)}</span>
                          <span className="font-mono font-bold text-sky-800 text-sm" dir="ltr">
                            {settings.paypal.email}
                          </span>
                        </div>
                        <button
                          type="button"
                          onClick={() => handleCopy(settings.paypal.email, 'ppEmail')}
                          className="px-3 py-1.5 rounded-lg bg-sky-100 hover:bg-sky-200 text-sky-800 text-xs font-bold flex items-center gap-1 transition-colors shrink-0 cursor-pointer"
                        >
                          {copiedKey === 'ppEmail' ? <Check className="w-3.5 h-3.5 text-emerald-600" /> : <Copy className="w-3.5 h-3.5" />}
                          {copiedKey === 'ppEmail' ? tr('تم النسخ!', lang) : tr('نسخ الإيميل', lang)}
                        </button>
                      </div>
                    )}
                  </div>

                  {/* Real PayPal Smart Buttons */}
                  <div className="bg-white p-5 rounded-2xl border border-sky-200/90 shadow-sm space-y-3">
                    <div className="flex items-center justify-between gap-2 flex-wrap">
                      <span className="text-xs font-bold text-slate-800">{tr('بوابة الدفع الفورية (PayPal Smart Buttons):', lang)}</span>
                      <span className="text-[11px] text-emerald-600 font-bold flex items-center gap-1">
                        <CheckCircle2 className="w-3.5 h-3.5" />
                        <span>{tr('تأكيد فوري وآلي', lang)}</span>
                      </span>
                    </div>

                    <PayPalCheckoutButton
                      type="both"
                      amount={effectiveAmount}
                      currency={effectiveCurrency}
                      country={tenant.country}
                      exchangeRate={paymentSettings.exchangeRate}
                      supporterName={tenant.ownerName || tenant.name}
                      supporterPhone={tenant.ownerPhone || ''}
                      supporterMessage={
                        isAdCampaign
                          ? `رسوم الحملة الإعلانية: ${adCampaignData?.campaignTitle || tenant.name}`
                          : `رسوم ${isRenewal ? 'تجديد اشتراك' : 'تفعيل منصة'}: ${tenant.name}`
                      }
                      donorName={tenant.ownerName || tenant.name}
                      donorPhone={tenant.ownerPhone || ''}
                      donorNote={
                        isAdCampaign
                          ? `رسوم الحملة الإعلانية: ${adCampaignData?.campaignTitle || tenant.name}`
                          : `رسوم ${isRenewal ? 'تجديد اشتراك' : 'تفعيل منصة'}: ${tenant.name}`
                      }
                      purpose={isAdCampaign ? 'ad_campaign' : isRenewal ? 'renewal' : 'activation'}
                      tenantId={tenant.id}
                      tenantName={tenant.name}
                      tenantSlug={tenant.slug}
                      ownerId={tenant.ownerId}
                      ownerName={tenant.ownerName}
                      ownerPhone={tenant.ownerPhone}
                      requestId={isAdCampaign ? adCampaignData?.requestId : undefined}
                      monthsCount={isAdCampaign ? adCampaignData?.monthsCount : undefined}
                      adCampaignTitle={isAdCampaign ? adCampaignData?.campaignTitle : undefined}
                      periodStart={isAdCampaign ? adCampaignData?.startDate : undefined}
                      periodEnd={isAdCampaign ? adCampaignData?.endDate : undefined}
                      draftData={isAdCampaign ? adCampaignData : undefined}
                      onSuccess={(details, fullResult) => handleOnlineGatewaySuccess(details, fullResult, 'paypal')}
                      onError={(err) => {
                        setErrorMessage(err || tr('حدث خطأ أثناء معالجة الدفع عبر PayPal.', lang));
                      }}
                      onCancel={() => {
                        setErrorMessage(tr('تم إلغاء عملية الدفع عبر PayPal قبل تأكيدها. لم يتم تسجيل أي عملية مدفوعة.', lang));
                      }}
                    />
                  </div>
                </div>
              )}

              {/* METHOD: CUSTOM METHODS */}
              {selectedCustomMethod && (
                <div className="space-y-4">
                  <div className="bg-purple-50/60 p-5 rounded-2xl border border-purple-200 space-y-3">
                    <h4 className="font-bold text-slate-800 text-sm flex items-center gap-2">
                      <Sparkles className="w-4 h-4 text-purple-600" />
                      {selectedCustomMethod.name}
                    </h4>

                    {selectedCustomMethod.instructions && (
                      <p className="text-xs text-slate-600 leading-relaxed bg-white p-3 rounded-xl border border-purple-100">
                        {selectedCustomMethod.instructions}
                      </p>
                    )}

                    {(selectedCustomMethod.accountName || selectedCustomMethod.accountNumber) && (
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
                        {selectedCustomMethod.accountName && (
                          <div className="p-3 bg-white rounded-xl border border-purple-100">
                            <span className="text-slate-400 block mb-0.5">{tr('اسم المستفيد / الحساب:', lang)}</span>
                            <span className="font-bold text-slate-800">{selectedCustomMethod.accountName}</span>
                          </div>
                        )}
                        {selectedCustomMethod.accountNumber && (
                          <div className="p-3 bg-white rounded-xl border border-purple-100 flex items-center justify-between gap-2">
                            <div>
                              <span className="text-slate-400 block mb-0.5">{tr('الرقم / المعرف / الهاتف:', lang)}</span>
                              <span className="font-mono font-bold text-purple-900" dir="ltr">{selectedCustomMethod.accountNumber}</span>
                            </div>
                            <button
                              type="button"
                              onClick={() => handleCopy(selectedCustomMethod.accountNumber!, 'customRef')}
                              className="px-2.5 py-1 rounded-lg bg-purple-100 text-purple-800 text-xs font-bold cursor-pointer shrink-0"
                            >
                              {copiedKey === 'customRef' ? tr('تم النسخ', lang) : tr('نسخ', lang)}
                            </button>
                          </div>
                        )}
                      </div>
                    )}

                    {selectedCustomMethod.paymentUrl && (
                      <div className="pt-2">
                        <a
                          href={selectedCustomMethod.paymentUrl}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="inline-flex items-center gap-2 px-4 py-2.5 rounded-xl bg-purple-600 hover:bg-purple-700 text-white text-xs font-bold transition-colors shadow-sm"
                        >
                          <ExternalLink className="w-4 h-4" />
                          <span>{tr('فتح رابط الدفع المباشر ({name})', lang, { name: selectedCustomMethod.name })}</span>
                        </a>
                      </div>
                    )}
                  </div>

                  {/* Proof Upload if Required (Custom Method) */}
                  {selectedCustomMethod.requiresReceipt !== false && (
                    <div className="space-y-2">
                      <div className="flex items-center justify-between flex-wrap gap-2">
                        <label htmlFor="pm-custom-receipt-file" className="block text-xs font-bold text-slate-700">
                          {tr('إرفاق صورة الوصل أو الإشعار من معرض الهاتف أو الجهاز', lang)} <span className="text-rose-500">*</span>
                        </label>
                        <span className="text-[10px] font-semibold text-purple-800 bg-purple-100 border border-purple-200 px-2 py-0.5 rounded-full flex items-center gap-1">
                          <ImageIcon className="w-3 h-3 text-purple-700" />
                          <span>{tr('معرض الصور والملفات فقط (بدون كاميرا)', lang)}</span>
                        </span>
                      </div>

                      <input
                        id="pm-custom-receipt-file"
                        ref={customFileInputRef}
                        type="file"
                        accept={getDeviceReceiptAcceptAttribute()}
                        onChange={handleReceiptFileChange}
                        className="sr-only"
                      />

                      {isProcessingProof ? (
                        <div className="p-6 bg-white rounded-2xl border-2 border-dashed border-purple-300 flex flex-col items-center justify-center gap-2 text-purple-700 animate-fade-in">
                          <div className="w-7 h-7 border-2 border-purple-200 border-t-purple-600 rounded-full animate-spin" />
                          <span className="text-xs font-bold">{tr('جاري تجهيز ومعاينة صورة الوصل...', lang)}</span>
                        </div>
                      ) : proofFile ? (
                        <div className="bg-white rounded-2xl border-2 border-purple-200 shadow-sm p-4 space-y-3.5">
                          <div className="flex items-center justify-between border-b border-purple-100 pb-2">
                            <span className="text-xs font-bold text-slate-800">{tr('معاينة وصل الدفع', lang)}</span>
                            <span className="text-[11px] font-bold text-purple-800 bg-purple-50 border border-purple-200 px-2.5 py-0.5 rounded-full">
                              {tr('جاهز للإرسال ✓', lang)}
                            </span>
                          </div>

                          <div className="relative rounded-xl overflow-hidden border border-slate-200 bg-slate-950 flex items-center justify-center max-h-64 group">
                            {proofFile.url.startsWith('data:application/pdf') || proofFile.name.toLowerCase().endsWith('.pdf') ? (
                              <div className="py-10 px-6 text-center text-white space-y-2">
                                <ImageIcon className="w-10 h-10 text-purple-400 mx-auto" />
                                <p className="text-xs font-bold">{proofFile.name}</p>
                                <p className="text-[11px] text-slate-300">{tr('ملف وصل الدفع جاهز للإرسال ({size})', lang, { size: proofFile.size })}</p>
                              </div>
                            ) : (
                              <>
                                <img
                                  src={proofFile.url}
                                  alt={tr('معاينة وصل الدفع', lang)}
                                  className="max-h-60 w-auto object-contain cursor-pointer transition-transform group-hover:scale-[1.02]"
                                  onClick={() => setPreviewModalOpen(true)}
                                />
                                <button
                                  type="button"
                                  onClick={() => setPreviewModalOpen(true)}
                                  className="absolute bottom-2.5 end-2.5 px-3 py-1.5 rounded-xl bg-slate-900/80 hover:bg-slate-900 text-white text-xs font-bold flex items-center gap-1.5 backdrop-blur-md transition-colors cursor-pointer shadow-md"
                                >
                                  <ZoomIn className="w-3.5 h-3.5 text-purple-300" />
                                  <span>{tr('معاينة بالحجم الكامل', lang)}</span>
                                </button>
                              </>
                            )}
                          </div>

                          <div className="flex items-center justify-between text-xs bg-purple-50/50 p-2.5 rounded-xl border border-purple-100">
                            <span className="font-bold text-slate-800 truncate">{proofFile.name}</span>
                            <span className="font-mono text-slate-500 font-bold">{proofFile.size}</span>
                          </div>

                          {isSubmitting && (
                            <div className="p-3 bg-purple-50 rounded-xl border border-purple-100 space-y-1.5 animate-fade-in">
                              <div className="flex items-center justify-between text-xs font-bold text-purple-900">
                                <span>{tr('جاري رفع الوصل إلى التخزين الدائم...', lang)}</span>
                                <span className="font-mono">{uploadProgress}%</span>
                              </div>
                              <div className="w-full bg-purple-200 rounded-full h-2.5 overflow-hidden">
                                <div
                                  className="bg-purple-600 h-2.5 rounded-full transition-all duration-300"
                                  style={{ width: `${uploadProgress}%` }}
                                />
                              </div>
                            </div>
                          )}

                          <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5 pt-1">
                            <label
                              htmlFor="pm-custom-receipt-file"
                              className={`w-full px-3 py-2.5 rounded-xl border border-slate-300 bg-slate-50 hover:bg-slate-100 text-slate-800 text-xs font-bold flex items-center justify-center gap-1.5 transition-colors cursor-pointer select-none ${
                                isSubmitting ? 'pointer-events-none opacity-50' : ''
                              }`}
                            >
                              <RefreshCw className="w-3.5 h-3.5 text-purple-700" />
                              <span>{tr('تغيير الصورة', lang)}</span>
                            </label>
                            <button
                              type="button"
                              onClick={handleRemoveReceipt}
                              disabled={isSubmitting}
                              className="w-full px-3 py-2.5 rounded-xl border border-rose-200 bg-rose-50 hover:bg-rose-100 text-rose-700 text-xs font-bold flex items-center justify-center gap-1.5 transition-colors cursor-pointer"
                            >
                              <Trash2 className="w-3.5 h-3.5 text-rose-600" />
                              <span>{tr('حذف الصورة', lang)}</span>
                            </button>
                            <button
                              type="button"
                              onClick={handleSubmitPayment}
                              disabled={isSubmitting}
                              className="w-full px-3.5 py-2.5 rounded-xl bg-purple-700 hover:bg-purple-800 text-white text-xs font-black shadow-md transition-all flex items-center justify-center gap-1.5 cursor-pointer"
                            >
                              {isSubmitting ? (
                                <>
                                  <div className="w-3.5 h-3.5 border-2 border-white/30 border-t-white rounded-full animate-spin" />
                                  <span>{tr('جاري الإرسال...', lang)}</span>
                                </>
                              ) : (
                                <>
                                  <Send className="w-3.5 h-3.5" />
                                  <span>{tr('إرسال الوصل', lang)}</span>
                                </>
                              )}
                            </button>
                          </div>
                        </div>
                      ) : (
                        <label
                          htmlFor="pm-custom-receipt-file"
                          onDragOver={(e) => e.preventDefault()}
                          onDrop={handleReceiptDrop}
                          className="block border-2 border-dashed border-purple-200 hover:border-purple-500 rounded-2xl p-6 text-center transition-all bg-purple-50/20 cursor-pointer select-none"
                        >
                          <span className="px-6 py-3 rounded-2xl bg-purple-600 hover:bg-purple-700 text-white font-bold text-sm shadow-md transition-all inline-flex items-center gap-2 cursor-pointer">
                            <Upload className="w-4 h-4" />
                            <span>{tr('رفع صورة الوصل من معرض الهاتف أو الجهاز', lang)}</span>
                          </span>
                          <p className="text-xs text-slate-500 mt-2 font-medium">
                            {tr('اختر صورة وصل الإيداع أو الملف المحفوظ من مدير ملفات جهازك (JPG, JPEG, PNG, WebP, PDF)', lang)}
                          </p>
                        </label>
                      )}
                    </div>
                  )}
                </div>
              )}

              {/* Submit Button (For manual receipt methods or configured external card link) */}
              <div className="pt-4 border-t border-slate-100 flex flex-wrap items-center justify-end gap-3">
                <button
                  type="button"
                  onClick={() => setStep('select')}
                  className="px-5 py-3 rounded-xl border border-slate-200 text-slate-600 hover:bg-slate-50 font-bold text-xs transition-colors cursor-pointer"
                >
                  {tr('رجوع', lang)}
                </button>
                {selectedMethod === 'paypal' || (selectedMethod === 'credit_card' && !settings.creditCard?.paymentUrl) ? (
                  <div className="flex-1 sm:flex-none flex items-center justify-center gap-1.5 px-6 py-3 rounded-xl bg-sky-50 text-sky-800 font-bold text-xs border border-sky-200 text-center">
                    <span>{tr('يرجى الضغط على زر PayPal أو البطاقة البنكية أعلاه لإتمام وتأكيد الدفع عبر الخادم الآمن', lang)}</span>
                  </div>
                ) : (
                  <button
                    type="button"
                    onClick={handleSubmitPayment}
                    disabled={isSubmitting}
                    className="px-8 py-3 rounded-xl bg-gradient-to-l from-emerald-600 to-teal-700 hover:from-emerald-700 hover:to-teal-800 text-white font-bold text-sm shadow-md hover:shadow-lg transition-all flex items-center gap-2 disabled:opacity-50 cursor-pointer"
                  >
                    {isSubmitting ? (
                      <>
                        <div className="w-4 h-4 border-2 border-white/30 border-t-white rounded-full animate-spin" />
                        <span>{tr('جاري الرفع والمعالجة الآمنة...', lang)}</span>
                      </>
                    ) : (
                      <>
                        <CheckCircle2 className="w-4 h-4" />
                        <span>
                          {selectedMethod === 'credit_card'
                            ? isAdCampaign
                              ? tr('تأكيد طلب تدشين الإعلان ({fee})', lang, {
                                  fee: `${onlineCardPaypalMarkup.finalAmount.toFixed(2)} ${effectiveCurrency}`,
                                })
                              : tr('تأكيد إرسال الدفع ({fee})', lang, {
                                  fee: `${onlineCardPaypalMarkup.finalAmount.toFixed(2)} ${effectiveCurrency}`,
                                })
                            : isAdCampaign
                            ? tr('تأكيد طلب تدشين الإعلان ({fee})', lang, { fee: formattedFee })
                            : tr('تأكيد إرسال الدفع ({fee})', lang, { fee: formattedFee })}
                        </span>
                      </>
                    )}
                  </button>
                )}
              </div>

            </div>
          )}

          {/* STEP 3: SUCCESS & CONFIRMATION */}
          {step === 'success' && (
            <div className="py-2 space-y-4 animate-fade-in">
              {isPayPalConfirmedSuccess ? (
                <PaymentVerifiedConfirmationBanner
                  title={tr('تمت عملية الدفع بنجاح وتم التحقق من الدفع وتأكيده', lang)}
                  message={
                    verifiedGatewayMeta?.message ||
                    (isAdCampaign
                      ? tr('تم التحقق من نجاح المعاملة رسمياً من خادم الدفع وتسجيل طلب الحملة الإعلانية كمدفوع وبانتظار الاعتماد النهائي.', lang)
                      : tr('تم التحقق من نجاح المعاملة رسمياً من بوابة الدفع والخادم، وتحديث حالة الاشتراك إلى «نشط ومفعّل» بشكل دائم.', lang))
                  }
                  paymentMethodType={verifiedGatewayMeta?.methodType || (selectedMethod === 'credit_card' ? 'card' : 'paypal')}
                  paymentMethodLabel={
                    verifiedGatewayMeta?.methodType === 'card' || selectedMethod === 'credit_card'
                      ? tr('البطاقة البنكية (مؤكدة عبر الخادم)', lang)
                      : 'PayPal'
                  }
                  originalAmount={verifiedGatewayMeta?.originalAmount ?? effectiveAmount}
                  amount={verifiedGatewayMeta?.amount ?? effectiveAmount}
                  currency={verifiedGatewayMeta?.currency || effectiveCurrency}
                  transactionId={verifiedGatewayMeta?.transactionId || confirmedPeriodInfo?.ref}
                  orderId={verifiedGatewayMeta?.orderId || confirmedPeriodInfo?.ref}
                  purposeLabel={getPaymentPurposeArabicLabel(
                    isAdCampaign ? 'ad_campaign' : isRenewal ? 'renewal' : 'activation'
                  )}
                  commissionRate={verifiedGatewayMeta?.commissionRate}
                  commissionAmount={verifiedGatewayMeta?.commissionAmount}
                  netAmount={verifiedGatewayMeta?.netAmount}
                  paidOriginalAmount={verifiedGatewayMeta?.paidOriginalAmount}
                  paidGrossAmount={verifiedGatewayMeta?.paidGrossAmount}
                  paidCommissionAmount={verifiedGatewayMeta?.paidCommissionAmount}
                  paidNetAmount={verifiedGatewayMeta?.paidNetAmount}
                  paidCurrency={verifiedGatewayMeta?.paidCurrency}
                  extraNote={
                    confirmedPeriodInfo?.periodEnd
                      ? `${isAdCampaign ? tr('فترة الحملة الإعلانية:', lang) : tr('صلاحية الاشتراك الجديد:', lang)} ${
                          isAdCampaign && confirmedPeriodInfo.periodStart
                            ? `${confirmedPeriodInfo.periodStart.split('T')[0]} → ${confirmedPeriodInfo.periodEnd.split('T')[0]}`
                            : `${tr('إلى غاية', lang)} ${confirmedPeriodInfo.periodEnd.split('T')[0]}`
                        }`
                      : undefined
                  }
                  redirectLabel={
                    isAdCampaign
                      ? tr('العودة الآن إلى لوحة الإعلان', lang)
                      : isRenewal
                      ? tr('العودة الآن إلى صفحة الاشتراك', lang)
                      : tr('العودة والدخول إلى منصة الجمعية', lang)
                  }
                  countdownSeconds={3}
                  autoRedirect={true}
                  onCompleteRedirect={handleVerifiedAutoRedirect}
                />
              ) : (
                <>
                  <div className="w-16 h-16 rounded-full bg-amber-50 text-amber-600 border-2 border-amber-200 flex items-center justify-center mx-auto animate-bounce">
                    <ClockIcon className="w-8 h-8" />
                  </div>

                  <div className="space-y-2 max-w-md mx-auto">
                    <h3 className="text-xl font-bold text-slate-900">
                      {isAdCampaign ? tr('تم إرسال طلب تدشين الإعلان بنجاح', lang) : isRenewal ? tr('تم إرسال طلب تجديد الاشتراك بنجاح', lang) : tr('تم استلام وصل الدفع بنجاح', lang)}
                    </h3>
                    <p className="text-sm text-slate-600 leading-relaxed font-medium">
                      {isAdCampaign
                        ? tr('شكراً لكم. تم حفظ إشعار الدفع في التخزين الدائم، وسيتم تدقيقه من قبل الإدارة العامة لتفعيل ظهور جمعيتكم في الصفحة الأولى.', lang)
                        : isRenewal
                        ? tr('شكراً لكم. تم رفع وحفظ وصل التجديد بنجاح، وستقوم الإدارة العامة بمراجعته وتحديث صلاحية الاشتراك.', lang)
                        : tr('شكراً لك. تم رفع وصل الدفع بنجاح إلى التخزين السحابي الدائم وحفظه في النظام، وحالة طلبك الآن «قيد مراجعة الدفع». لا يمكن تفعيل المنصة إلا بعد تدقيق الوصل وموافقة الإدارة العامة.', lang)}
                    </p>
                  </div>

                  <div className="p-4 rounded-2xl bg-amber-50/90 border-2 border-amber-300 max-w-md mx-auto space-y-2">
                    <div className="flex items-center justify-between text-xs font-bold text-amber-950">
                      <span>{tr('حالة الطلب الحالية:', lang)}</span>
                      <span className="px-3 py-1 rounded-full bg-amber-200 text-amber-950 font-black border border-amber-400">
                        {tr('قيد مراجعة الدفع ⏳', lang)}
                      </span>
                    </div>
                    {isAdCampaign && adCampaignData && (
                      <div className="pt-2 border-t border-amber-200/60 flex items-center justify-between text-xs text-amber-800">
                        <span>{tr('مدة الحملة:', lang)}</span>
                        <span className="font-bold">{adCampaignData.monthsCount} {tr('شهر / أشهر', lang)}</span>
                      </div>
                    )}
                    <div className="pt-2 border-t border-amber-200/60 flex items-center justify-between text-xs text-amber-800">
                      <span>{tr('المبلغ المسجل:', lang)}</span>
                      <span className="font-bold font-mono">{formattedFee}</span>
                    </div>
                    <div className="pt-2 border-t border-amber-200/60 text-start text-[11px] text-amber-900 leading-relaxed font-semibold">
                      {tr('🔒 تنبيه أمني: تظل المنصة مقفلة ولا يمكن الدخول إلى لوحة إدارتها حتى تتم مطابقة الوصل والموافقة الرسمية من الإدارة العامة.', lang)}
                    </div>
                  </div>

                  <div className="pt-4">
                    <button
                      type="button"
                      onClick={handleExplicitClose}
                      className="px-8 py-3 rounded-xl bg-slate-900 hover:bg-slate-800 text-white font-bold text-sm shadow-md transition-colors cursor-pointer"
                    >
                      {tr('فهمت، العودة لشاشة الحالة', lang)}
                    </button>
                  </div>
                </>
              )}
            </div>
          )}

          {/* Fullscreen Receipt Image Lightbox Modal */}
          {previewModalOpen && proofFile && (
            <div
              className="fixed inset-0 z-60 bg-black/85 backdrop-blur-md flex items-center justify-center p-4 animate-fade-in"
              onClick={() => setPreviewModalOpen(false)}
            >
              <div
                className="relative max-w-4xl max-h-[90vh] bg-slate-900 rounded-2xl overflow-hidden border border-white/20 p-3 shadow-2xl"
                onClick={(e) => e.stopPropagation()}
              >
                <div className="flex items-center justify-between pb-3 border-b border-white/10 text-white">
                  <div className="flex items-center gap-2">
                    <ImageIcon className="w-4 h-4 text-indigo-400" />
                    <span className="text-xs font-bold truncate max-w-md">{proofFile.name}</span>
                    <span className="text-[10px] text-slate-400 font-mono">({proofFile.size})</span>
                  </div>
                  <button
                    type="button"
                    onClick={() => setPreviewModalOpen(false)}
                    className="p-1 rounded-lg bg-white/10 hover:bg-white/20 text-white transition-colors cursor-pointer"
                    title={tr('إغلاق المعاينة', lang)}
                  >
                    <X className="w-5 h-5" />
                  </button>
                </div>
                <div className="p-3 flex items-center justify-center overflow-auto max-h-[75vh]">
                  <img
                    src={proofFile.url}
                    alt={tr('معاينة وصل الدفع', lang)}
                    className="max-h-[70vh] max-w-full object-contain rounded-xl shadow-lg"
                  />
                </div>
              </div>
            </div>
          )}

        </div>

      </div>
    </div>
  );
};

function ClockIcon(props: React.SVGProps<SVGSVGElement>) {
  return (
    <svg
      {...props}
      xmlns="http://www.w3.org/2000/svg"
      fill="none"
      viewBox="0 0 24 24"
      strokeWidth={1.5}
      stroke="currentColor"
    >
      <path strokeLinecap="round" strokeLinejoin="round" d="M12 6v6h4.5m4.5 0a9 9 0 1 1-18 0 9 9 0 0 1 18 0Z" />
    </svg>
  );
}
