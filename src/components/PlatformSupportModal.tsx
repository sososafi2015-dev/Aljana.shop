import React, { useState, useEffect, useRef } from 'react';
import {
  Heart,
  Sparkles,
  ShieldCheck,
  CheckCircle2,
  Copy,
  Check,
  Upload,
  X,
  CreditCard,
  Building2,
  DollarSign,
  AlertCircle,
  Loader2,
  Lock,
  FileText,
  Coins,
  ArrowRight,
  Eye,
  CheckCheck,
  MessageSquare,
  ImageIcon,
  Trash2,
  RefreshCw,
  Wallet,
  Link2,
  ExternalLink,
  QrCode,
  Download,
  Clock,
  ZoomIn,
  User
} from 'lucide-react';
import confetti from 'canvas-confetti';
import {
  submitPlatformSupportDonation,
  getPlatformSupportSettings,
  syncPlatformSupportSettingsFromBackend,
  saveAllPlatformSupportDonations,
  getAllPlatformSupportDonations,
} from '../platformSupportStorage';
import { getPlatformPaymentSettings, syncPlatformPaymentSettingsFromBackend } from '../paymentStorage';
import { PaymentMethod, PlatformSupportSettings, SupportDonationRecord } from '../types';
import { PayPalCheckoutButton } from './PayPalCheckoutButton';
import { CardBrandLogos } from './CardBrandLogos';
import { ensurePermanentImageUrl } from '../api/imageApi';
import {
  getDeviceReceiptAcceptAttribute,
  normalizeReceiptFileName,
  validateReceiptFile,
  formatFileSize,
} from '../utils/receiptPicker';
import {
  optimizeImageToWebP,
  isRasterImageMimeOrName,
  isOversizedImageError,
  OVERSIZED_IMAGE_ERROR_MESSAGE,
} from '../utils/webpImageOptimizer';
import {
  isPaymentMethodAllowedInCountry,
} from '../data/countriesData';
import { useCurrency } from '../context/CurrencyContext';
import { useLanguage } from '../context/LanguageContext';
import { tr } from '../i18n/tr';
import { SmartAmount } from './SmartAmount';
import { PaymentVerifiedConfirmationBanner } from './PaymentVerifiedConfirmationBanner';
import { CommissionBreakdownCard } from './CommissionBreakdownCard';
import {
  computeGatewayMarkupAmounts,
  previewOnlineGatewayCommission,
  roundCommissionCurrency,
} from '../utils/paymentCommissionEngine';
import {
  clearPrePaymentStateSnapshot,
  getCurrentSafeInternalPath,
  openVerifiedPaymentConfirmationPage,
  savePrePaymentStateSnapshot,
} from '../utils/paymentReturnState';
import {
  clearReceiptDraftStorage,
  loadReceiptDraftSync,
  loadReceiptProofFromIdb,
  saveReceiptDraftSync,
} from '../utils/receiptDraftStorage';

const SUPPORT_DRAFT_STORAGE_KEY = 'syomax_platform_support_draft';

interface SupportModalDraftData {
  country?: string;
  currency?: 'MAD' | 'USD';
  selectedAmount?: number | 'custom';
  customAmount?: string;
  supporterName?: string;
  supporterPhone?: string;
  supporterMessage?: string;
  selectedMethod?: PaymentMethod;
}

export const PLATFORM_SUPPORT_PRESET_AMOUNTS_MAD: number[] = [
  100, 200, 300, 400, 500, 600, 1000, 1500, 2000, 3000, 4000, 5000
];

export const PLATFORM_SUPPORT_PRESET_AMOUNTS_USD: number[] = [
  10, 20, 30, 40, 50, 60, 100, 150, 200, 300, 400, 500
];

export const POPULAR_SUPPORT_COUNTRIES = [
  { id: 'MA', nameAr: 'المغرب', flag: '🇲🇦' },
  { id: 'FR', nameAr: 'فرنسا', flag: '🇫🇷' },
  { id: 'ES', nameAr: 'إسبانيا', flag: '🇪🇸' },
  { id: 'SA', nameAr: 'السعودية', flag: '🇸🇦' },
  { id: 'AE', nameAr: 'الإمارات', flag: '🇦🇪' },
  { id: 'CA', nameAr: 'كندا', flag: '🇨🇦' },
  { id: 'US', nameAr: 'أمريكا', flag: '🇺🇸' },
  { id: 'BE', nameAr: 'بلجيكا', flag: '🇧🇪' },
  { id: 'QA', nameAr: 'قطر', flag: '🇶🇦' },
  { id: 'DE', nameAr: 'ألمانيا', flag: '🇩🇪' },
  { id: 'GB', nameAr: 'بريطانيا', flag: '🇬🇧' },
  { id: 'IT', nameAr: 'إيطاليا', flag: '🇮🇹' },
];

interface PlatformSupportModalProps {
  isOpen: boolean;
  onClose: () => void;
}

export const PlatformSupportModal: React.FC<PlatformSupportModalProps> = ({ isOpen, onClose }) => {
  const { visitorCountryCode, visitorCountryNameAr, visitorCurrency } = useCurrency();
  const { lang, dir } = useLanguage();
  const initialDraft = React.useMemo(
    () => loadReceiptDraftSync<SupportModalDraftData>(SUPPORT_DRAFT_STORAGE_KEY),
    []
  );
  const hasRestoredDraftRef = React.useRef<boolean>(Boolean(initialDraft?.data));

  const [settings, setSettings] = useState<PlatformSupportSettings>(() => getPlatformSupportSettings());
  const [exchangeRate, setExchangeRate] = useState<number>(() => getPlatformPaymentSettings().exchangeRate || 10);
  const [country, setCountry] = useState<string>(
    () => initialDraft?.data?.country || visitorCountryNameAr || 'المغرب'
  );
  const [previewQrModal, setPreviewQrModal] = useState<string | null>(null);
  const [previewProofModal, setPreviewProofModal] = useState<string | null>(null);
  const [currency, setCurrency] = useState<'MAD' | 'USD'>(
    () => initialDraft?.data?.currency || (visitorCurrency.code === 'MAD' ? 'MAD' : 'USD')
  );
  const [selectedAmount, setSelectedAmount] = useState<number | 'custom'>(
    () => initialDraft?.data?.selectedAmount ?? 100
  );
  const [customAmount, setCustomAmount] = useState<string>(() => initialDraft?.data?.customAmount || '');

  // Supporter contact
  const [supporterName, setSupporterName] = useState(() => initialDraft?.data?.supporterName || '');
  const [supporterPhone, setSupporterPhone] = useState(() => initialDraft?.data?.supporterPhone || '');
  const [supporterMessage, setSupporterMessage] = useState(() => initialDraft?.data?.supporterMessage || '');

  // Payment method (restored from draft if returning from mobile gallery, else PayPal / Card default)
  const [selectedMethod, setSelectedMethod] = useState<PaymentMethod>(
    () => initialDraft?.data?.selectedMethod || 'paypal'
  );
  const wasOpenRef = React.useRef<boolean>(false);

  // Bank / CashPlus proof
  const [proofDocumentUrl, setProofDocumentUrl] = useState<string | undefined>(
    () => initialDraft?.proofUrl
  );
  const [proofFileName, setProofFileName] = useState<string | undefined>(
    () => initialDraft?.proofName
  );
  const [proofFileSize, setProofFileSize] = useState<string | undefined>(
    () => initialDraft?.proofSize
  );
  const [proofRawFile, setProofRawFile] = useState<File | null>(null);
  const [isProcessingProof, setIsProcessingProof] = useState<boolean>(false);
  const bankSupportInputRef = React.useRef<HTMLInputElement | null>(null);
  const cihBankSupportInputRef = React.useRef<HTMLInputElement | null>(null);
  const cashPlusSupportInputRef = React.useRef<HTMLInputElement | null>(null);
  const customSupportInputRef = React.useRef<HTMLInputElement | null>(null);
  const [copiedField, setCopiedField] = useState<string | null>(null);

  // Credit Card fields
  const [cardHolder, setCardHolder] = useState('');
  const [cardNumber, setCardNumber] = useState('');
  const [cardExpiry, setCardExpiry] = useState('');
  const [cardCvv, setCardCvv] = useState('');

  // Statuses
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [completedDonation, setCompletedDonation] = useState<SupportDonationRecord | null>(null);
  const [verifiedOnlineGateway, setVerifiedOnlineGateway] = useState<{
    orderId: string;
    transactionId: string;
    paymentMethodType: 'card' | 'paypal';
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
  const prePaymentScrollYRef = React.useRef<number>(0);

  // Compute available payment methods for the active country (PayPal / Card first by default)
  const availableMethods = React.useMemo(() => {
    const list: {
      id: PaymentMethod;
      name: string;
      iconType: 'bank' | 'cash_plus' | 'credit_card' | 'paypal' | 'wallet';
      hasDirectUrl?: boolean;
      directUrl?: string;
    }[] = [];

    // 1. PayPal / Card (Default instant electronic checkout)
    if (settings.paypal?.enabled && isPaymentMethodAllowedInCountry(settings.paypal, country)) {
      list.push({
        id: 'paypal',
        name: tr('PayPal / بطاقة', lang),
        iconType: 'paypal',
      });
    }

    // 2. Credit Card (Visa / Mastercard)
    if (settings.creditCard?.enabled && isPaymentMethodAllowedInCountry(settings.creditCard, country)) {
      list.push({
        id: 'credit_card',
        name: tr('بطاقة بنكية', lang),
        iconType: 'credit_card',
        hasDirectUrl: Boolean(settings.creditCard?.paymentUrl),
        directUrl: settings.creditCard?.paymentUrl,
      });
    }

    // 3. Bank Account (Attijariwafa Bank - Worldwide)
    if (settings.bankAccount?.enabled && isPaymentMethodAllowedInCountry(settings.bankAccount, country)) {
      list.push({
        id: 'bank_transfer',
        name: settings.bankAccount.bankName || tr('التجاري وفا بنك (Attijariwafa Bank)', lang),
        iconType: 'bank',
      });
    }

    // 4. CIH Bank Account (Worldwide)
    if (settings.cihBankAccount?.enabled && isPaymentMethodAllowedInCountry(settings.cihBankAccount, country)) {
      list.push({
        id: 'bank_transfer_cih',
        name: settings.cihBankAccount.bankName || tr('سياش بنك (CIH Bank)', lang),
        iconType: 'bank',
      });
    }

    // 5. Cash Plus
    if (settings.cashPlus?.enabled && isPaymentMethodAllowedInCountry(settings.cashPlus, country)) {
      list.push({
        id: 'cash_plus',
        name: tr('كاش بليس', lang),
        iconType: 'cash_plus',
      });
    }

    // 6. Custom Methods
    if (Array.isArray(settings.customMethods)) {
      for (const m of settings.customMethods) {
        if (m.enabled && isPaymentMethodAllowedInCountry(m, country)) {
          list.push({
            id: `custom_${m.id}` as PaymentMethod,
            name: m.name,
            iconType: 'wallet',
            hasDirectUrl: Boolean(m.paymentUrl),
            directUrl: m.paymentUrl,
          });
        }
      }
    }

    return list;
  }, [settings, country, lang]);

  // Synchronize selectedMethod when availableMethods change
  useEffect(() => {
    if (availableMethods.length > 0) {
      const isStillAvailable = availableMethods.some((m) => m.id === selectedMethod);
      if (!isStillAvailable) {
        setSelectedMethod(availableMethods[0].id);
      }
    }
  }, [availableMethods, selectedMethod]);

  // Listen to live settings changes dispatched from Admin & Firestore realtime sync
  useEffect(() => {
    const handleSettingsUpdate = (e: Event) => {
      const customEvent = e as CustomEvent<PlatformSupportSettings>;
      if (customEvent.detail) {
        setSettings(customEvent.detail);
      } else {
        setSettings(getPlatformSupportSettings());
      }
    };
    const handlePaymentSettingsUpdate = () => {
      setSettings(getPlatformSupportSettings());
      setExchangeRate(getPlatformPaymentSettings().exchangeRate || 10);
    };
    window.addEventListener('platform-support-settings-updated', handleSettingsUpdate);
    window.addEventListener('platform-payment-settings-updated', handlePaymentSettingsUpdate);
    return () => {
      window.removeEventListener('platform-support-settings-updated', handleSettingsUpdate);
      window.removeEventListener('platform-payment-settings-updated', handlePaymentSettingsUpdate);
    };
  }, []);

  // Keep PlatformSupportModal aligned with global top-bar visitor currency ONLY if no active draft is preserved
  useEffect(() => {
    if (hasRestoredDraftRef.current || proofDocumentUrl || supporterName.trim() || supporterPhone.trim()) {
      return;
    }
    setCountry(visitorCountryNameAr || 'المغرب');
    setCurrency(visitorCurrency.code === 'MAD' ? 'MAD' : 'USD');
  }, [visitorCountryCode, visitorCountryNameAr, visitorCurrency.code, proofDocumentUrl, supporterName, supporterPhone]);

  // Recover oversized receipt proof from IndexedDB once when opening if sessionStorage omitted the raw base64 string
  const idbRecoveryDoneRef = useRef<boolean>(false);
  useEffect(() => {
    if (!isOpen) {
      idbRecoveryDoneRef.current = false;
      return;
    }
    if (idbRecoveryDoneRef.current || proofDocumentUrl) {
      idbRecoveryDoneRef.current = true;
      return;
    }
    idbRecoveryDoneRef.current = true;
    let active = true;
    loadReceiptProofFromIdb(SUPPORT_DRAFT_STORAGE_KEY)
      .then((stored) => {
        if (!active || !stored?.url) return;
        setProofDocumentUrl(stored.url);
        if (stored.name) setProofFileName(stored.name);
        if (stored.size) setProofFileSize(stored.size);
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [isOpen]);

  // Auto-persist active support payment draft & selected receipt image across mobile gallery switches/tab reloads
  useEffect(() => {
    if (!isOpen || completedDonation) return;
    saveReceiptDraftSync<SupportModalDraftData>(
      SUPPORT_DRAFT_STORAGE_KEY,
      {
        country,
        currency,
        selectedAmount,
        customAmount,
        supporterName,
        supporterPhone,
        supporterMessage,
        selectedMethod,
      },
      proofDocumentUrl
        ? { url: proofDocumentUrl, name: proofFileName, size: proofFileSize }
        : null
    );
  }, [
    isOpen,
    completedDonation,
    country,
    currency,
    selectedAmount,
    customAmount,
    supporterName,
    supporterPhone,
    supporterMessage,
    selectedMethod,
    proofDocumentUrl,
    proofFileName,
    proofFileSize,
  ]);

  const handleExplicitClose = () => {
    clearReceiptDraftStorage(SUPPORT_DRAFT_STORAGE_KEY);
    hasRestoredDraftRef.current = false;
    setPreviewProofModal(null);
    onClose();
  };

  // Load latest settings directly from Cloud Firestore whenever modal opens without wiping user draft
  useEffect(() => {
    if (isOpen) {
      let active = true;
      prePaymentScrollYRef.current =
        typeof window !== 'undefined' ? Math.max(0, Math.round(window.scrollY || 0)) : 0;
      const freshSettings = getPlatformSupportSettings();
      setSettings(freshSettings);
      setExchangeRate(getPlatformPaymentSettings().exchangeRate || 10);
      setErrorMessage(null);
      setCompletedDonation(null);
      setVerifiedOnlineGateway(null);

      if (!wasOpenRef.current) {
        wasOpenRef.current = true;
        const savedDraft = loadReceiptDraftSync<SupportModalDraftData>(SUPPORT_DRAFT_STORAGE_KEY);
        if (savedDraft?.data?.selectedMethod) {
          setSelectedMethod(savedDraft.data.selectedMethod);
        } else if (!hasRestoredDraftRef.current) {
          setCountry(visitorCountryNameAr || 'المغرب');
          setSelectedMethod(availableMethods[0]?.id || 'paypal');
        }
      }

      const validPresets = currency === 'MAD' ? freshSettings.presetAmountsMad : freshSettings.presetAmountsUsd;
      if (selectedAmount !== 'custom' && !validPresets.includes(selectedAmount as number)) {
        setSelectedAmount(validPresets[0] || 100);
      }
      if (!freshSettings.allowCustomAmount && selectedAmount === 'custom') {
        setSelectedAmount(validPresets[0] || 100);
      }

      syncPlatformSupportSettingsFromBackend(true)
        .then((synced) => {
          if (active && synced) {
            setSettings(synced);
          }
        })
        .catch(() => {});

      syncPlatformPaymentSettingsFromBackend(true)
        .then((syncedPay) => {
          if (active && syncedPay?.exchangeRate && Number(syncedPay.exchangeRate) >= 0.1) {
            setExchangeRate(Number(syncedPay.exchangeRate));
          }
        })
        .catch(() => {});

      return () => {
        active = false;
      };
    } else {
      wasOpenRef.current = false;
    }
  }, [isOpen]);

  if (!isOpen) return null;

  const presetList = currency === 'MAD' ? (settings.presetAmountsMad || []) : (settings.presetAmountsUsd || []);

  const handleCurrencyChange = (newCurrency: 'MAD' | 'USD') => {
    setCurrency(newCurrency);
    const newPresets = newCurrency === 'MAD' ? settings.presetAmountsMad : settings.presetAmountsUsd;
    if (selectedAmount !== 'custom') {
      setSelectedAmount(newPresets[0] || (newCurrency === 'MAD' ? 100 : 10));
    }
  };

  // Current active amount
  const getActiveAmount = (): number => {
    if (selectedAmount === 'custom') {
      const parsed = parseFloat(customAmount);
      return isNaN(parsed) ? 0 : parsed;
    }
    return typeof selectedAmount === 'number' ? selectedAmount : 0;
  };

  const activeAmount = getActiveAmount();
  const onlineMarkupPreview = computeGatewayMarkupAmounts({
    originalAmount: activeAmount,
    originalCurrency: currency,
    targetCurrency: currency === 'MAD' ? 'USD' : currency,
    exchangeRate: exchangeRate || 10,
    paymentMethod: selectedMethod === 'credit_card' ? 'credit_card' : 'paypal',
  });

  const handleCopy = (text: string, fieldId: string) => {
    navigator.clipboard.writeText(text);
    setCopiedField(fieldId);
    setTimeout(() => setCopiedField(null), 2500);
  };

  const openPaymentDirectly = (rawUrl?: string) => {
    if (!rawUrl) return;
    const trimmed = rawUrl.trim();
    if (!trimmed) return;
    savePrePaymentStateSnapshot({
      purpose: 'platform_support',
      paymentMethod: selectedMethod || 'credit_card',
      originPath: getCurrentSafeInternalPath(),
      scrollY: prePaymentScrollYRef.current,
      draftData: {
        supporterName,
        supporterPhone,
        supporterMessage,
        selectedAmount,
        customAmount,
        currency,
        country,
      },
    });
    const targetUrl = /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;
    try {
      window.open(targetUrl, '_blank', 'noopener,noreferrer');
    } catch (err) {
      console.error('Failed to open payment link:', err);
    }
  };

  const handleClearProof = () => {
    setProofDocumentUrl(undefined);
    setProofFileName(undefined);
    setProofFileSize(undefined);
    setProofRawFile(null);
    setPreviewProofModal(null);
    if (bankSupportInputRef.current) bankSupportInputRef.current.value = '';
    if (cihBankSupportInputRef.current) cihBankSupportInputRef.current.value = '';
    if (cashPlusSupportInputRef.current) cashPlusSupportInputRef.current.value = '';
    if (customSupportInputRef.current) customSupportInputRef.current.value = '';
  };

  const processSelectedFile = (file: File) => {
    const validation = validateReceiptFile(file);
    if (!validation.valid) {
      setErrorMessage(
        validation.error
          ? tr(validation.error, lang)
          : tr('صيغة الملف غير مدعومة.', lang)
      );
      return;
    }

    const normalizedName = normalizeReceiptFileName(file);
    setErrorMessage(null);
    setIsProcessingProof(true);

    if (isRasterImageMimeOrName(file.type, normalizedName)) {
      (async () => {
        try {
          const optimized = await optimizeImageToWebP(file, {
            category: 'platform_support',
            fileName: normalizedName,
            includeDataUrl: true,
          });
          setProofFileName(optimized.fileName);
          setProofFileSize(formatFileSize(optimized.compressedSize));
          setProofRawFile(optimized.file);
          setProofDocumentUrl(optimized.dataUrl || '');
        } catch (err: any) {
          setProofFileName('');
          setProofFileSize('');
          setProofRawFile(null);
          setProofDocumentUrl('');
          const isHeic = /\.(heic|heif)$/i.test(normalizedName) || String(file.type).toLowerCase().includes('heic') || String(file.type).toLowerCase().includes('heif');
          setErrorMessage(
            isOversizedImageError(err)
              ? tr(OVERSIZED_IMAGE_ERROR_MESSAGE, lang)
              : isHeic
                ? tr('صيغة HEIC غير مدعومة في هذا المتصفح. يرجى اختيار صورة بصيغة JPG أو PNG أو WebP من معرض الهاتف.', lang)
                : tr(err?.message || 'تعذر قراءة ملف الوصل من جهازك.', lang)
          );
        } finally {
          setIsProcessingProof(false);
        }
      })();
      return;
    }

    setProofFileName(normalizedName);
    setProofFileSize(formatFileSize(file.size));
    setProofRawFile(file);

    const reader = new FileReader();
    reader.onload = () => {
      setProofDocumentUrl(reader.result as string);
      setIsProcessingProof(false);
    };
    reader.onerror = () => {
      setIsProcessingProof(false);
      setErrorMessage(tr('تعذر قراءة ملف الوصل من جهازك.', lang));
    };
    reader.readAsDataURL(file);
  };

  const handleFileUpload = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    try {
      e.target.value = '';
    } catch {}
    if (!file) return;
    processSelectedFile(file);
  };

  // PayPal / Card checkout callback
  const handlePayPalSuccess = (donation: SupportDonationRecord, fullResult?: any) => {
    const existing = getAllPlatformSupportDonations();
    const updated = [donation, ...existing.filter((d) => d.id !== donation.id)];
    saveAllPlatformSupportDonations(updated);

    const isCardTx =
      selectedMethod === 'credit_card' ||
      String(donation.paymentMethod || '').includes('بطاقة') ||
      donation.paymentMethod === 'credit_card';

    const commObj = fullResult?.commission || {};
    const origVal =
      Number(commObj.originalAmount ?? donation.originalAmount ?? donation.amount ?? activeAmount) || 0;
    const currencyCode = donation.currency || currency;
    const paidOrigApprox =
      Number(commObj.paidOriginalAmount ?? donation.paidOriginalAmount ?? 0) ||
      (currencyCode === 'MAD' ? roundCommissionCurrency(origVal / (exchangeRate || 10)) : undefined);
    const fallbackPreview = previewOnlineGatewayCommission({
      originalAmount: origVal,
      currency: currencyCode,
      paymentMethod: isCardTx ? 'credit_card' : 'paypal',
      paidOriginalAmount: paidOrigApprox,
      paidGrossAmount: Number(commObj.paidGrossAmount ?? donation.paidGrossAmount ?? donation.paidAmount ?? 0) || undefined,
      paidCurrency: String(commObj.paidCurrency || donation.paidCurrency || (currencyCode === 'MAD' ? 'USD' : currencyCode)),
    });
    const grossVal =
      Number(commObj.grossAmount ?? donation.grossAmount ?? fallbackPreview.grossAmount) || origVal;

    const orderRef = String(fullResult?.orderId || donation.paypalOrderId || donation.id);
    const txRef = String(
      fullResult?.transactionId || donation.transactionId || donation.paypalOrderId || donation.id
    );
    const commRate = Number(
      commObj.commissionRate ?? donation.commissionRate ?? fallbackPreview.commissionRate
    );
    const commAmt = Number(
      commObj.commissionAmount ?? donation.commissionAmount ?? fallbackPreview.commissionAmount
    );
    const netAmt = Number(commObj.netAmount ?? donation.netAmount ?? fallbackPreview.netAmount);
    const paidOrigAmt = Number(
      commObj.paidOriginalAmount ?? donation.paidOriginalAmount ?? fallbackPreview.paidOriginalAmount
    );
    const paidGrossAmt = Number(
      commObj.paidGrossAmount ?? donation.paidGrossAmount ?? fallbackPreview.paidGrossAmount
    );
    const paidCommAmt = Number(
      commObj.paidCommissionAmount ??
        donation.paidCommissionAmount ??
        fallbackPreview.paidCommissionAmount
    );
    const paidNetAmt = Number(
      commObj.paidNetAmount ?? donation.paidNetAmount ?? fallbackPreview.paidNetAmount
    );
    const paidCurr = String(
      commObj.paidCurrency || donation.paidCurrency || fallbackPreview.paidCurrency
    );

    const latestSupportSettings = getPlatformSupportSettings();
    const confirmationPageEnabled = latestSupportSettings.confirmationPage?.enabled !== false;

    if (confirmationPageEnabled) {
      try {
        confetti({
          particleCount: 100,
          spread: 80,
          origin: { y: 0.6 },
          colors: ['#0070ba', '#003087', '#f97316', '#10b981', '#fbbf24'],
        });
      } catch {
        // ignore
      }
      openVerifiedPaymentConfirmationPage(
        {
          orderId: orderRef,
          transactionId: txRef,
          purpose: 'platform_support',
          paymentMethod: isCardTx ? 'card' : 'paypal',
          originalAmount: origVal,
          grossAmount: grossVal,
          amount: grossVal,
          currency: currencyCode,
          commissionRate: commRate,
          commissionAmount: commAmt,
          netAmount: netAmt,
          paidOriginalAmount: paidOrigAmt,
          paidGrossAmount: paidGrossAmt,
          paidCommissionAmount: paidCommAmt,
          paidNetAmount: paidNetAmt,
          paidCurrency: paidCurr,
          verifiedByPayPal: true,
          message:
            fullResult?.message ||
            tr('تم تأكيد عملية دعم المنصة بنجاح من PayPal، شكراً لمساهمتك ودعمك للمنصة.', lang),
          returnPath: getCurrentSafeInternalPath(),
          completedAt: Date.now(),
          record: donation,
        },
        {
          onAfterReturn: handleVerifiedAutoReturn,
        }
      );
      onClose();
      return;
    }

    setVerifiedOnlineGateway({
      orderId: orderRef,
      transactionId: txRef,
      paymentMethodType: isCardTx ? 'card' : 'paypal',
      originalAmount: origVal,
      amount: grossVal,
      currency: currencyCode,
      message: fullResult?.message,
      commissionRate: commRate,
      commissionAmount: commAmt,
      netAmount: netAmt,
      paidOriginalAmount: paidOrigAmt,
      paidGrossAmount: paidGrossAmt,
      paidCommissionAmount: paidCommAmt,
      paidNetAmount: paidNetAmt,
      paidCurrency: paidCurr,
    });
    setCompletedDonation(donation);
    try {
      confetti({
        particleCount: 100,
        spread: 80,
        origin: { y: 0.6 },
        colors: ['#0070ba', '#003087', '#f97316', '#10b981', '#fbbf24']
      });
    } catch {
      // ignore
    }
  };

  const handleVerifiedAutoReturn = () => {
    const restoreScrollY = prePaymentScrollYRef.current;
    clearPrePaymentStateSnapshot();
    clearReceiptDraftStorage(SUPPORT_DRAFT_STORAGE_KEY);
    hasRestoredDraftRef.current = false;
    onClose();
    if (typeof window !== 'undefined') {
      window.requestAnimationFrame(() => {
        window.scrollTo({ top: restoreScrollY, behavior: 'auto' });
      });
    }
  };

  // Submit payment
  const handleSubmitPayment = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMessage(null);

    if (!activeAmount || activeAmount <= 0) {
      setErrorMessage(tr('يرجى تحديد مبلغ دعم صحيح أكبر من الصفر.', lang));
      return;
    }

    // Proof validation for transfer methods
    if (
      (selectedMethod === 'bank_transfer' || selectedMethod === 'bank_transfer_cih' || selectedMethod === 'cash_plus') &&
      !proofDocumentUrl
    ) {
      setErrorMessage(tr('يرجى إرفاق وصل التحويل أو إشعار الإيداع لتأكيد مساهمتك في دعم المنصة.', lang));
      return;
    }

    // Custom method validation
    const isCustomMethod = typeof selectedMethod === 'string' && selectedMethod.startsWith('custom_');
    const customMethodObj = isCustomMethod 
      ? settings.customMethods?.find(m => `custom_${m.id}` === selectedMethod)
      : null;

    if (isCustomMethod && customMethodObj?.requiresReceipt && !proofDocumentUrl) {
      setErrorMessage(tr('يرجى إرفاق صورة الوصل أو إشعار الإيداع من المعرض لتأكيد مساهمتك.', lang));
      return;
    }

    // Card validation: require PayPal card checkout confirmation unless external payment URL is configured
    if (selectedMethod === 'credit_card' && !settings.creditCard?.paymentUrl) {
      setErrorMessage(tr('يرجى إتمام الدفع عبر زر البطاقة البنكية المدعومة (Visa / Mastercard عبر PayPal) أعلاه؛ لا تُعتبر أي عملية ناجحة قبل تأكيدها من PayPal.', lang));
      return;
    }

    setIsSubmitting(true);

    try {
      // Simulate real-time secure network processing
      await new Promise((resolve) => setTimeout(resolve, 900));

      const cardLast4 = selectedMethod === 'credit_card' 
        ? cardNumber.replace(/\s+/g, '').slice(-4) 
        : undefined;

      const customNotes = [
        isCustomMethod && customMethodObj ? `طريقة الدفع: ${customMethodObj.name}` : null,
        supporterMessage.trim() ? `رسالة التشجيع: ${supporterMessage.trim()}` : null
      ].filter(Boolean).join(' | ');

      let permanentProofUrl = proofDocumentUrl;
      if (proofRawFile || (proofDocumentUrl && proofDocumentUrl.startsWith('data:'))) {
        permanentProofUrl = await ensurePermanentImageUrl(proofRawFile || proofDocumentUrl!, {
          tenantId: 'portal',
          category: 'support_receipts',
          fileName: proofFileName || `support_receipt_${Date.now()}.jpg`,
        });
        if (!permanentProofUrl || permanentProofUrl.startsWith('data:')) {
          setIsSubmitting(false);
          setErrorMessage(tr('تعذر رفع صورة الوصل إلى خدمة التخزين الدائم. يرجى التحقق من الاتصال والمحاولة مرة أخرى.', lang));
          return;
        }
      }

      const result = await submitPlatformSupportDonation({
        supporterName: supporterName.trim() || tr('فاعل خير', lang),
        supporterPhone: supporterPhone.trim() || undefined,
        amount: activeAmount,
        currency,
        country: country || (currency === 'MAD' ? 'المغرب' : 'دولي'),
        paymentMethod: isCustomMethod ? (customMethodObj?.name || 'other') : (selectedMethod as PaymentMethod),
        proofDocumentUrl: permanentProofUrl,
        proofFileName,
        cardLast4,
        notes: customNotes || undefined,
      });

      if (result.success && result.donation) {
        clearReceiptDraftStorage(SUPPORT_DRAFT_STORAGE_KEY);
        hasRestoredDraftRef.current = false;
        setCompletedDonation(result.donation);
        setIsSubmitting(false);

        if (result.donation.status === 'confirmed') {
          try {
            confetti({
              particleCount: 80,
              spread: 70,
              origin: { y: 0.6 },
              colors: ['#f97316', '#10b981', '#fbbf24', '#3b82f6', '#ec4899']
            });
          } catch {
            // ignore if confetti fails
          }
        }
      } else {
        setIsSubmitting(false);
        setErrorMessage(
          result.error
            ? tr(result.error, lang)
            : tr('تعذر تسجيل عملية الدعم. يرجى المحاولة مرة أخرى.', lang)
        );
      }
    } catch (err: any) {
      setIsSubmitting(false);
      setErrorMessage(
        err?.message
          ? tr(err.message, lang)
          : tr('حدث خطأ أثناء معالجة عملية الدفع.', lang)
      );
    }
  };

  const currencyShort = currency === 'MAD' ? (lang === 'ar' ? 'درهم' : 'MAD') : 'USD';

  return (
    <div
      id="modal-platform-support"
      className="fixed inset-0 z-50 flex items-center justify-center p-3 sm:p-4 bg-slate-950/80 backdrop-blur-md overflow-y-auto animate-fade-in"
      dir={dir}
    >
      <div className="relative w-full max-w-2xl bg-white rounded-3xl shadow-2xl border border-slate-100 overflow-hidden my-auto max-h-[92vh] flex flex-col">
        
        {/* Header */}
        <div className="bg-gradient-to-r from-orange-600 via-amber-600 to-orange-500 text-white p-5 sm:p-6 shrink-0 relative overflow-hidden">
          <div className="absolute top-0 end-0 w-48 h-48 bg-white/10 rounded-full blur-2xl -me-20 -mt-20 pointer-events-none" />
          <div className="flex items-start justify-between gap-4 relative z-10">
            <div className="flex items-center gap-3">
              <div className="w-12 h-12 rounded-2xl bg-white/15 backdrop-blur-sm border border-white/20 flex items-center justify-center text-white shrink-0 shadow-sm">
                <Heart className="w-6 h-6 fill-white/30 text-white animate-pulse" />
              </div>
              <div>
                <div className="flex items-center gap-2">
                  <h2 className="text-lg sm:text-xl font-black tracking-tight text-white">
                    {tr('دعم SYOMAX منصة العمل الجمعوي', lang)}
                  </h2>
                  <span className="text-[10px] px-2 py-0.5 rounded-full bg-white/20 font-bold">
                    {tr('مساهمة رسمية', lang)}
                  </span>
                </div>
                <p className="text-xs sm:text-sm text-orange-100 mt-0.5 leading-relaxed">
                  {tr('مساهمتكم الكريمة تسهم في استدامة وتطوير المنصة لخدمة الجمعيات والمجتمع', lang)}
                </p>
              </div>
            </div>

            <button
              type="button"
              onClick={handleExplicitClose}
              className="p-2 rounded-xl bg-white/10 hover:bg-white/20 text-white/90 transition-colors shrink-0 cursor-pointer"
              title={tr('إغلاق', lang)}
            >
              <X className="w-5 h-5" />
            </button>
          </div>
        </div>

        {/* Modal Body */}
        <div className="p-5 sm:p-6 overflow-y-auto space-y-6 text-slate-800">
          
          {/* SUCCESS SCREEN */}
          {completedDonation ? (
            verifiedOnlineGateway ? (
              <div className="py-2 animate-fade-in">
                <PaymentVerifiedConfirmationBanner
                  title={tr('تمت عملية الدفع بنجاح وتم التحقق من الدفع وتأكيده', lang)}
                  message={
                    verifiedOnlineGateway.message ||
                    tr('شكراً جزيلاً لك على دعمك لـ SYOMAX منصة العمل الجمعوي. تم التحقق رسمياً من دفعتك وتوثيقها في حساب المنصة.', lang)
                  }
                  paymentMethodType={verifiedOnlineGateway.paymentMethodType}
                  paymentMethodLabel={
                    verifiedOnlineGateway.paymentMethodType === 'card'
                      ? tr('البطاقة البنكية (مؤكدة عبر الخادم)', lang)
                      : 'PayPal'
                  }
                  originalAmount={verifiedOnlineGateway.originalAmount}
                  amount={verifiedOnlineGateway.amount}
                  currency={verifiedOnlineGateway.currency}
                  transactionId={verifiedOnlineGateway.transactionId}
                  orderId={verifiedOnlineGateway.orderId}
                  purposeLabel={tr('دعم تطوير المنصة', lang)}
                  commissionRate={verifiedOnlineGateway.commissionRate}
                  commissionAmount={verifiedOnlineGateway.commissionAmount}
                  netAmount={verifiedOnlineGateway.netAmount}
                  paidOriginalAmount={verifiedOnlineGateway.paidOriginalAmount}
                  paidGrossAmount={verifiedOnlineGateway.paidGrossAmount}
                  paidCommissionAmount={verifiedOnlineGateway.paidCommissionAmount}
                  paidNetAmount={verifiedOnlineGateway.paidNetAmount}
                  paidCurrency={verifiedOnlineGateway.paidCurrency}
                  redirectLabel={tr('العودة الآن إلى صفحتك السابقة', lang)}
                  countdownSeconds={3}
                  autoRedirect={true}
                  onCompleteRedirect={handleVerifiedAutoReturn}
                />
              </div>
            ) : (
            <div className="py-6 text-center space-y-6 animate-fade-in">
              {completedDonation.status === 'confirmed' ? (
                <div className="w-20 h-20 mx-auto rounded-3xl bg-gradient-to-tr from-emerald-500 to-teal-500 text-white flex items-center justify-center shadow-xl shadow-emerald-500/30">
                  <CheckCheck className="w-10 h-10 text-white" />
                </div>
              ) : (
                <div className="w-20 h-20 mx-auto rounded-3xl bg-gradient-to-tr from-amber-500 to-orange-500 text-white flex items-center justify-center shadow-xl shadow-amber-500/30">
                  <Clock className="w-10 h-10 text-white animate-pulse" />
                </div>
              )}

              <div className="space-y-3 max-w-lg mx-auto">
                {completedDonation.status === 'confirmed' ? (
                  <div className="inline-flex items-center gap-2 px-3.5 py-1 rounded-full bg-emerald-100 text-emerald-800 text-xs font-bold border border-emerald-300">
                    <CheckCheck className="w-4 h-4" />
                    <span>{tr('تم تأكيد وتوثيق عملية الدعم بنجاح في حساب دعم المنصة', lang)}</span>
                  </div>
                ) : (
                  <div className="inline-flex items-center gap-2 px-3.5 py-1 rounded-full bg-amber-100 text-amber-900 text-xs font-bold border border-amber-300">
                    <Clock className="w-4 h-4 text-amber-700" />
                    <span>{tr('تم استلام طلب تأكيد الدفع — قيد المراجعة', lang)}</span>
                  </div>
                )}

                <h3 className="text-xl sm:text-2xl font-black text-slate-900 leading-snug">
                  {tr('شكراً جزيلاً لك على دعمك لـ SYOMAX منصة العمل الجمعوي ❤️', lang)}
                </h3>

                {completedDonation.status === 'confirmed' ? (
                  <p className="text-sm sm:text-base text-emerald-950 font-medium leading-relaxed bg-emerald-50/80 p-4 rounded-2xl border border-emerald-200/80">
                    {tr('مساهمتك تساعدنا على تطوير المنصة وتحسين خدماتها لخدمة الجمعيات والمجتمع بشكل أفضل.', lang)}
                  </p>
                ) : (
                  <div className="text-sm text-amber-950 font-medium leading-relaxed bg-amber-50/90 p-4 rounded-2xl border border-amber-300 text-start space-y-2">
                    <p className="font-bold text-amber-900">
                      {tr('تم استلام طلب تأكيد الدفع وإثبات التحويل البنكي بنجاح وحفظهما في قاعدة البيانات.', lang)}
                    </p>
                    <p className="text-xs sm:text-sm text-amber-900/90 leading-relaxed">
                      {tr('ملاحظة هامة: تخضع العملية حالياً للمراجعة («قيد المراجعة»)، ولا يُعتبر الدفع مكتملًا أو معتمداً بشكل نهائي إلا بعد التحقق الفعلي من التحويل البنكي واعتماده من طرف الإدارة العامة.', lang)}
                    </p>
                  </div>
                )}
              </div>

              {/* Payment Summary Ticket */}
              <div className="bg-slate-50 border border-slate-200 rounded-2xl p-4 max-w-md mx-auto text-xs text-slate-700 space-y-2 text-start">
                <div className="flex justify-between items-center py-1 border-b border-slate-200">
                  <span className="text-slate-500">{tr('رقم العملية المرجعي:', lang)}</span>
                  <span className="font-mono font-bold text-slate-900">
                    {completedDonation.transactionReference || completedDonation.paypalOrderId || completedDonation.transactionId || completedDonation.id}
                  </span>
                </div>
                <div className="flex justify-between items-center py-1 border-b border-slate-200">
                  <span className="text-slate-500">{tr('مبلغ الدعم:', lang)}</span>
                  <span className="font-black text-orange-600 text-sm">
                    {completedDonation.amount} {completedDonation.currency}
                  </span>
                </div>
                <div className="flex justify-between items-center py-1 border-b border-slate-200">
                  <span className="text-slate-500">{tr('طريقة الدفع:', lang)}</span>
                  <span className="font-bold text-slate-800">
                    {completedDonation.paymentMethod === 'bank_transfer' && (settings.bankAccount?.bankName || tr('التجاري وفا بنك (Attijariwafa Bank)', lang))}
                    {completedDonation.paymentMethod === 'bank_transfer_cih' && (settings.cihBankAccount?.bankName || tr('سياش بنك (CIH Bank)', lang))}
                    {completedDonation.paymentMethod === 'cash_plus' && tr('كاش بليس', lang)}
                    {completedDonation.paymentMethod === 'credit_card' && tr('بطاقة بنكية', lang)}
                    {completedDonation.paymentMethod === 'paypal' && 'PayPal'}
                    {!['bank_transfer', 'bank_transfer_cih', 'cash_plus', 'credit_card', 'paypal'].includes(completedDonation.paymentMethod) && completedDonation.paymentMethod}
                  </span>
                </div>
                <div className="flex justify-between items-center py-1 border-b border-slate-200">
                  <span className="text-slate-500">{tr('اسم الداعم / المساهم:', lang)}</span>
                  <span className="font-bold text-slate-800">{completedDonation.donorName}</span>
                </div>
                {completedDonation.donorNote && (
                  <div className="flex justify-between items-center py-1 border-b border-slate-200">
                    <span className="text-slate-500">{tr('رسالة التشجيع:', lang)}</span>
                    <span className="font-medium text-slate-800 italic">«{completedDonation.donorNote}»</span>
                  </div>
                )}
                <div className="flex justify-between items-center py-1">
                  <span className="text-slate-500">{tr('حالة العملية:', lang)}</span>
                  <span className={`font-bold ${completedDonation.status === 'confirmed' ? 'text-emerald-700' : 'text-amber-700'}`}>
                    {completedDonation.status === 'confirmed'
                      ? tr('✓ تم التحقق والاعتماد النهائي', lang)
                      : tr('⏳ قيد المراجعة إلى حين التحقق من التحويل البنكي', lang)}
                  </span>
                </div>
              </div>

              <div className="pt-2">
                <button
                  type="button"
                  onClick={handleExplicitClose}
                  className="px-8 py-3.5 rounded-2xl bg-orange-500 hover:bg-orange-600 active:scale-95 text-white font-bold text-sm shadow-lg shadow-orange-500/25 transition-all cursor-pointer"
                >
                  {tr('إغلاق والعودة للمنصة', lang)}
                </button>
              </div>
            </div>
            )
          ) : (
            /* PAYMENT FORM */
            <form onSubmit={handleSubmitPayment} className="space-y-6">
              
              {/* Error banner if any */}
              {errorMessage && (
                <div className="p-4 rounded-2xl bg-rose-50 border border-rose-200 text-rose-800 text-xs flex items-start gap-2.5 animate-fade-in">
                  <AlertCircle className="w-5 h-5 text-rose-600 shrink-0 mt-0.5" />
                  <div className="space-y-1">
                    <p className="font-bold">{tr('تنبيه:', lang)}</p>
                    <p>{errorMessage}</p>
                  </div>
                </div>
              )}

              {/* 1. Platform Support Amount Selection (Strictly for Platform Support) */}
              <div className="space-y-3">
                <div className="flex items-center justify-between flex-wrap gap-2">
                  <label className="text-sm font-black text-slate-900 flex items-center gap-2">
                    <Coins className="w-4 h-4 text-orange-600" />
                    <span>{tr('تحديد مبلغ دعم المنصة:', lang)}</span>
                  </label>

                  {/* Currency Switcher */}
                  <div className="inline-flex rounded-xl bg-slate-100 p-1 border border-slate-200 text-xs font-bold">
                    <button
                      type="button"
                      onClick={() => handleCurrencyChange('MAD')}
                      className={`px-3 py-1 rounded-lg transition-all ${
                        currency === 'MAD' ? 'bg-white text-orange-600 shadow-sm' : 'text-slate-600 hover:text-slate-900'
                      }`}
                    >
                      {tr('درهم مغربي (MAD)', lang)}
                    </button>
                    <button
                      type="button"
                      onClick={() => handleCurrencyChange('USD')}
                      className={`px-3 py-1 rounded-lg transition-all ${
                        currency === 'USD' ? 'bg-white text-orange-600 shadow-sm' : 'text-slate-600 hover:text-slate-900'
                      }`}
                    >
                      {tr('دولار أمريكي (USD)', lang)}
                    </button>
                  </div>
                </div>

                <p className="text-xs text-slate-500 leading-relaxed">
                  {tr('اختر أحد المبالغ المحددة لدعم المنصة، أو اضغط على «مبلغ آخر» لتحديد أي مبلغ ترغب به يدوياً:', lang)}
                </p>

                {/* 12 Presets Grid: 100, 200, 300, 400, 500, 600, 1000, 1500, 2000, 3000, 4000, 5000 */}
                <div className="grid grid-cols-3 sm:grid-cols-4 md:grid-cols-6 gap-2">
                  {presetList.map((amt) => {
                    const isSelected = selectedAmount === amt;
                    return (
                      <button
                        key={amt}
                        type="button"
                        onClick={() => {
                          setSelectedAmount(amt);
                          setErrorMessage(null);
                        }}
                        className={`py-3 px-2 rounded-2xl border text-center transition-all cursor-pointer flex flex-col items-center justify-center gap-1 ${
                          isSelected
                            ? 'border-orange-500 bg-gradient-to-b from-orange-500 to-amber-600 text-white shadow-md shadow-orange-500/25 ring-2 ring-orange-400/40 scale-[1.02]'
                            : 'border-slate-200 hover:border-orange-300 bg-white hover:bg-orange-50/50 text-slate-800'
                        }`}
                      >
                        <SmartAmount
                          amount={amt}
                          baseCurrencyCode={currency}
                          lang={lang}
                          displayMode="visitor"
                          layout="stacked"
                          primaryClassName={`text-sm sm:text-base font-black font-mono leading-none ${isSelected ? 'text-white' : 'text-slate-900'}`}
                          equivalentClassName={`text-[9px] font-bold ${isSelected ? 'text-orange-100' : 'text-slate-500'}`}
                        />
                      </button>
                    );
                  })}
                </div>

                {/* Independent Option: «مبلغ آخر» - Only shown if allowed in admin settings */}
                {settings.allowCustomAmount && (
                  <div className="pt-1">
                    <button
                      id="btn-support-custom-amount"
                      type="button"
                      onClick={() => {
                        setSelectedAmount('custom');
                        setErrorMessage(null);
                      }}
                      className={`w-full p-3.5 rounded-2xl border transition-all cursor-pointer flex items-center justify-between gap-3 ${
                        selectedAmount === 'custom'
                          ? 'border-orange-500 bg-orange-50/80 shadow-sm ring-2 ring-orange-400/30'
                          : 'border-slate-200 hover:border-slate-300 bg-slate-50/60'
                      }`}
                    >
                      <div className="flex items-center gap-3">
                        <div className={`w-9 h-9 rounded-xl flex items-center justify-center transition-colors ${
                          selectedAmount === 'custom' ? 'bg-orange-500 text-white shadow-sm' : 'bg-slate-200 text-slate-600'
                        }`}>
                          <Coins className="w-4 h-4" />
                        </div>
                        <div className="text-start">
                          <span className="text-sm font-black text-slate-900 block">{tr('مبلغ آخر', lang)}</span>
                          <span className="text-[11px] text-slate-500 block">{tr('إدخال المبلغ الذي ترغب في دعمه يدوياً', lang)}</span>
                        </div>
                      </div>
                      <div className="flex items-center gap-1.5">
                        <span className={`text-xs font-black px-3 py-1.5 rounded-xl transition-colors ${
                          selectedAmount === 'custom' ? 'bg-orange-500 text-white' : 'bg-slate-200/80 text-slate-700'
                        }`}>
                          {selectedAmount === 'custom' && customAmount ? `${customAmount} ${currencyShort}` : tr('تحديد يدوي', lang)}
                        </span>
                      </div>
                    </button>

                    {/* Custom Amount Input field if «مبلغ آخر» chosen */}
                    {selectedAmount === 'custom' && (
                      <div className="mt-2.5 p-3.5 bg-white rounded-2xl border border-orange-300 space-y-2 animate-fade-in shadow-inner">
                        <label className="text-xs font-bold text-slate-800 block">
                          {lang === 'ar'
                            ? `أدخل المبلغ الذي ترغب في المساهمة به (${currency === 'MAD' ? 'بالدرهم المغربي' : 'بالدولار'}):`
                            : tr('أدخل المبلغ الذي ترغب في المساهمة به ({currency}):', lang, { currency: currencyShort })}
                        </label>
                        <div className="relative">
                          <input
                            id="input-custom-support-amount"
                            type="number"
                            min="1"
                            step="1"
                            placeholder={tr('أدخل المبلغ يدوياً، مثلاً: 250', lang)}
                            value={customAmount}
                            onChange={(e) => setCustomAmount(e.target.value)}
                            className="w-full p-3 rounded-xl border border-slate-300 focus:ring-2 focus:ring-orange-500 font-mono text-base font-bold pe-20 text-slate-900 bg-slate-50 focus:bg-white"
                            autoFocus
                          />
                          <span className="absolute end-3.5 top-3.5 text-xs font-black text-orange-600 bg-orange-50 px-2.5 py-0.5 rounded-lg border border-orange-200">
                            {currencyShort}
                          </span>
                        </div>
                        <p className="text-[11px] text-slate-500">
                          {tr('يمكنك كتابة أي مبلغ تراه مناسباً لدعم المنصة ومشاريعها.', lang)}
                        </p>
                      </div>
                    )}
                  </div>
                )}

                {/* Selected Amount Live Summary Banner */}
                <div className="p-3.5 bg-gradient-to-r from-orange-50 via-amber-50 to-orange-50 border border-orange-200/80 rounded-2xl flex items-center justify-between text-xs">
                  <div className="flex items-center gap-2 text-slate-800">
                    <Heart className="w-4 h-4 text-orange-600 fill-orange-500 shrink-0" />
                    <span className="font-bold">{tr('المبلغ المحدد لدعم المنصة:', lang)}</span>
                  </div>
                  <div className="font-black text-base text-orange-700 font-mono bg-white px-3 py-1 rounded-xl border border-orange-200 shadow-sm">
                    <SmartAmount
                      amount={activeAmount > 0 ? activeAmount : 0}
                      baseCurrencyCode={currency}
                      lang={lang}
                      displayMode="visitor"
                      equivalentClassName="text-[11px] font-bold text-slate-500"
                    />
                  </div>
                </div>
              </div>

              {/* Encouragement message (Optional) */}
              <div className="p-3.5 bg-slate-50/80 rounded-2xl border border-slate-200/80 text-xs">
                <label
                  htmlFor="input-support-message"
                  className="block text-slate-800 font-bold mb-1.5 flex items-center gap-1.5"
                >
                  <MessageSquare className="w-3.5 h-3.5 text-orange-600" />
                  <span>{tr('رسالة تشجيع أو إهداء (اختياري):', lang)}</span>
                </label>
                <input
                  id="input-support-message"
                  type="text"
                  placeholder={tr('كلمة دعم لفريق المنصة والجمعيات...', lang)}
                  value={supporterMessage}
                  onChange={(e) => setSupporterMessage(e.target.value)}
                  className="w-full p-2.5 rounded-xl border border-slate-300 bg-white text-xs focus:ring-2 focus:ring-orange-500 text-slate-900"
                />
              </div>

              {/* Full Name (Optional) */}
              <div className="p-3.5 bg-slate-50/80 rounded-2xl border border-slate-200/80 text-xs">
                <label
                  htmlFor="input-support-full-name"
                  className="block text-slate-800 font-bold mb-1.5 flex items-center gap-1.5"
                >
                  <User className="w-3.5 h-3.5 text-orange-600" />
                  <span>{tr('الاسم الكامل (اختياري):', lang)}</span>
                </label>
                <input
                  id="input-support-full-name"
                  type="text"
                  maxLength={160}
                  placeholder={tr('أدخل اسمك الكامل (اختياري)...', lang)}
                  value={supporterName}
                  onChange={(e) => setSupporterName(e.target.value)}
                  className="w-full p-2.5 rounded-xl border border-slate-300 bg-white text-xs focus:ring-2 focus:ring-orange-500 text-slate-900"
                />
              </div>

              {/* 3. Auto-Filtered Payment Methods by Visitor Country */}
              <div className="space-y-3.5 p-4 rounded-2xl bg-gradient-to-b from-slate-50 to-orange-50/20 border border-slate-200">
                {/* Methods Grid for Active Country */}
                <div className="space-y-2">
                  <div className="flex items-center justify-between flex-wrap gap-1">
                    <label className="text-xs font-black text-slate-900 flex items-center gap-1.5">
                      <span>
                        {tr('طرق الدفع المعتمدة والمتاحة:', lang)}
                      </span>
                    </label>
                    <span className="text-[10px] text-slate-500">
                      {tr('(اختر وسيلة الدفع المناسبة لك)', lang)}
                    </span>
                  </div>

                  {availableMethods.length === 0 ? (
                    <div className="p-4 text-center bg-amber-50/80 rounded-2xl border border-amber-200 space-y-2">
                      <div className="w-8 h-8 rounded-full bg-amber-100 text-amber-700 flex items-center justify-center mx-auto">
                        <AlertCircle className="w-4 h-4" />
                      </div>
                      <p className="text-xs font-bold text-amber-900">
                        {tr('لا تتوفر طرق دفع مفعلة حالياً', lang)}
                      </p>
                      <p className="text-[11px] text-slate-600 max-w-md mx-auto">
                        {tr('يرجى المحاولة لاحقاً أو التواصل مع إدارة المنصة.', lang)}
                      </p>
                    </div>
                  ) : (
                    <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                      {availableMethods.map((m) => {
                        const isSelected = selectedMethod === m.id;
                        return (
                          <button
                            key={m.id}
                            type="button"
                            onClick={() => {
                              setSelectedMethod(m.id);
                              if (m.hasDirectUrl && m.directUrl) {
                                openPaymentDirectly(m.directUrl);
                              }
                            }}
                            className={`p-3 rounded-2xl border text-center transition-all cursor-pointer flex flex-col items-center justify-center gap-1.5 relative ${
                              isSelected
                                ? 'border-orange-500 bg-orange-50/70 ring-2 ring-orange-400/20 shadow-sm'
                                : 'border-slate-200 hover:border-slate-300 bg-white'
                            }`}
                          >
                            {m.hasDirectUrl && (
                              <span className="absolute top-1.5 end-1.5 w-2 h-2 rounded-full bg-orange-500" title={tr('رابط دفع مباشر', lang)}></span>
                            )}
                            {m.iconType === 'bank' && <Building2 className={`w-5 h-5 ${isSelected ? 'text-orange-600' : 'text-slate-500'}`} />}
                            {m.iconType === 'cash_plus' && <Coins className={`w-5 h-5 ${isSelected ? 'text-orange-600' : 'text-slate-500'}`} />}
                            {m.iconType === 'credit_card' && <CreditCard className={`w-5 h-5 ${isSelected ? 'text-orange-600' : 'text-slate-500'}`} />}
                            {m.iconType === 'paypal' && <DollarSign className={`w-5 h-5 ${isSelected ? 'text-orange-600' : 'text-slate-500'}`} />}
                            {m.iconType === 'wallet' && <Wallet className={`w-5 h-5 ${isSelected ? 'text-orange-600' : 'text-slate-500'}`} />}
                            <span className="text-[11px] font-bold text-slate-800 line-clamp-2 leading-tight text-center" title={m.name}>
                              {m.name}
                            </span>
                            {m.iconType === 'credit_card' && (
                              <CardBrandLogos size="xs" className="mt-0.5 justify-center" />
                            )}
                          </button>
                        );
                      })}
                    </div>
                  )}
                </div>
              </div>

              {/* METHOD 1: Bank Transfer details */}
              {selectedMethod === 'bank_transfer' && (
                <div className="p-4 bg-slate-50 rounded-2xl border border-slate-200 space-y-4 animate-fade-in text-xs">
                  <div className="flex items-center justify-between pb-2 border-b border-slate-200">
                    <div className="flex items-center gap-2">
                      <Building2 className="w-4 h-4 text-orange-600" />
                      <span className="font-bold text-slate-800">{tr('معلومات الحساب البنكي المعتمد', lang)}</span>
                    </div>
                    <span className="text-[11px] text-slate-500">{settings.bankAccount.bankName}</span>
                  </div>

                  <div className="space-y-2">
                    <div className="flex items-center justify-between p-2.5 bg-white rounded-xl border border-slate-200">
                      <div>
                        <span className="text-slate-500 block text-[10px]">{tr('اسم البنك:', lang)}</span>
                        <span className="font-bold text-slate-900">{settings.bankAccount.bankName}</span>
                      </div>
                      <button
                        type="button"
                        onClick={() => handleCopy(settings.bankAccount.bankName, 'bankName')}
                        className="text-slate-500 hover:text-orange-600 p-1 cursor-pointer"
                        title={tr('نسخ اسم البنك', lang)}
                      >
                        {copiedField === 'bankName' ? <Check className="w-4 h-4 text-emerald-600" /> : <Copy className="w-4 h-4" />}
                      </button>
                    </div>

                    <div className="flex items-center justify-between p-2.5 bg-white rounded-xl border border-slate-200">
                      <div>
                        <span className="text-slate-500 block text-[10px]">{tr('صاحب الحساب:', lang)}</span>
                        <span className="font-bold text-slate-900">{settings.bankAccount.accountHolder}</span>
                      </div>
                      <button
                        type="button"
                        onClick={() => handleCopy(settings.bankAccount.accountHolder, 'holder')}
                        className="text-slate-500 hover:text-orange-600 p-1 cursor-pointer"
                        title={tr('نسخ', lang)}
                      >
                        {copiedField === 'holder' ? <Check className="w-4 h-4 text-emerald-600" /> : <Copy className="w-4 h-4" />}
                      </button>
                    </div>

                    <div className="flex items-center justify-between p-2.5 bg-white rounded-xl border border-slate-200">
                      <div>
                        <span className="text-slate-500 block text-[10px]">{tr('رقم الحساب (RIB):', lang)}</span>
                        <span className="font-mono font-bold text-slate-900 tracking-wider" dir="ltr">
                          {settings.bankAccount.rib}
                        </span>
                      </div>
                      <button
                        type="button"
                        onClick={() => handleCopy(settings.bankAccount.rib, 'rib')}
                        className="text-slate-500 hover:text-orange-600 p-1"
                        title={tr('نسخ RIB', lang)}
                      >
                        {copiedField === 'rib' ? <Check className="w-4 h-4 text-emerald-600" /> : <Copy className="w-4 h-4" />}
                      </button>
                    </div>

                    {settings.bankAccount.iban && (
                      <div className="flex items-center justify-between p-2.5 bg-white rounded-xl border border-slate-200">
                        <div>
                          <span className="text-slate-500 block text-[10px]">{tr('رقم الحساب الدولي (IBAN):', lang)}</span>
                          <span className="font-mono font-bold text-slate-900 tracking-wider" dir="ltr">
                            {settings.bankAccount.iban}
                          </span>
                        </div>
                        <button
                          type="button"
                          onClick={() => handleCopy(settings.bankAccount.iban, 'iban')}
                          className="text-slate-500 hover:text-orange-600 p-1"
                          title={tr('نسخ IBAN', lang)}
                        >
                          {copiedField === 'iban' ? <Check className="w-4 h-4 text-emerald-600" /> : <Copy className="w-4 h-4" />}
                        </button>
                      </div>
                    )}
                  </div>

                  {settings.bankAccount.additionalInstructions && (
                    <p className="text-[11px] text-slate-500 leading-relaxed bg-white/60 p-2.5 rounded-xl border border-slate-200">
                      {settings.bankAccount.additionalInstructions}
                    </p>
                  )}

                  {/* Upload Receipt (Gallery / Device Files Only - Camera Disabled) */}
                  <div className="pt-2 border-t border-slate-200 space-y-2.5">
                    <div className="flex items-center justify-between flex-wrap gap-1">
                      <label htmlFor="support-bank-receipt-file" className="block font-bold text-slate-800 text-xs">
                        {tr('إرفاق وصل أو إشعار التحويل البنكي', lang)} <span className="text-rose-600">*</span>:
                      </label>
                      <span className="text-[10px] font-bold text-slate-600 bg-slate-100 px-2 py-0.5 rounded-md border border-slate-200 flex items-center gap-1">
                        <ImageIcon className="w-3 h-3 text-orange-600" />
                        <span>{tr('معرض الصور والملفات فقط (بدون كاميرا)', lang)}</span>
                      </span>
                    </div>

                    <input
                      id="support-bank-receipt-file"
                      ref={bankSupportInputRef}
                      type="file"
                      accept={getDeviceReceiptAcceptAttribute()}
                      onChange={handleFileUpload}
                      className="sr-only"
                    />

                    {isProcessingProof ? (
                      <div className="p-6 bg-white rounded-2xl border-2 border-dashed border-orange-300 flex flex-col items-center justify-center gap-2 text-orange-700 animate-fade-in">
                        <Loader2 className="w-7 h-7 animate-spin" />
                        <span className="text-xs font-bold">{tr('جاري تجهيز ومعاينة صورة الوصل...', lang)}</span>
                      </div>
                    ) : proofDocumentUrl ? (
                      <div className="p-3.5 bg-white rounded-2xl border-2 border-emerald-300 shadow-sm space-y-3 animate-fade-in">
                        <div className="flex items-center gap-3 overflow-hidden">
                          {proofDocumentUrl.startsWith('data:application/pdf') || proofDocumentUrl.toLowerCase().includes('.pdf') || proofFileName?.toLowerCase().endsWith('.pdf') ? (
                            <div className="w-16 h-16 sm:w-20 sm:h-20 rounded-xl bg-rose-50 border border-rose-200 flex flex-col items-center justify-center text-rose-600 shrink-0">
                              <FileText className="w-8 h-8" />
                              <span className="text-[10px] font-bold mt-0.5">PDF</span>
                            </div>
                          ) : (
                            <div className="relative group shrink-0">
                              <img
                                src={proofDocumentUrl}
                                alt={tr('معاينة', lang)}
                                onClick={() => setPreviewProofModal(proofDocumentUrl)}
                                className="w-16 h-16 sm:w-20 sm:h-20 object-cover rounded-xl border border-slate-200 shadow-xs cursor-pointer"
                              />
                              <button
                                type="button"
                                onClick={() => setPreviewProofModal(proofDocumentUrl)}
                                className="absolute -bottom-1 -end-1 w-6 h-6 rounded-full bg-slate-900/85 text-white flex items-center justify-center shadow-sm cursor-pointer"
                                title={tr('معاينة بالحجم الكامل', lang)}
                              >
                                <ZoomIn className="w-3.5 h-3.5" />
                              </button>
                            </div>
                          )}
                          <div className="text-start overflow-hidden flex-1">
                            <span className="inline-flex items-center gap-1 text-[11px] font-bold text-emerald-700 bg-emerald-50 px-2 py-0.5 rounded-md mb-1 border border-emerald-200">
                              <CheckCircle2 className="w-3.5 h-3.5" />
                              <span>{tr('جاهز للإرسال ✓', lang)}</span>
                            </span>
                            <p className="text-xs font-bold text-slate-800 truncate" title={proofFileName}>
                              {proofFileName}
                            </p>
                            {proofFileSize && (
                              <p className="text-[11px] font-mono text-slate-500 mt-0.5">
                                {proofFileSize}
                              </p>
                            )}
                          </div>
                        </div>

                        {/* Action buttons: Change image or Remove image */}
                        <div className="flex items-center gap-2 pt-2 border-t border-slate-100">
                          <label
                            htmlFor="support-bank-receipt-file"
                            className="flex-1 py-2 px-3 rounded-xl bg-orange-50 hover:bg-orange-100 text-orange-700 font-bold text-xs text-center cursor-pointer transition-colors border border-orange-200 flex items-center justify-center gap-1.5 shadow-2xs select-none"
                          >
                            <RefreshCw className="w-3.5 h-3.5" />
                            <span>{tr('تغيير الصورة', lang)}</span>
                          </label>

                          <button
                            type="button"
                            onClick={handleClearProof}
                            className="py-2 px-3 rounded-xl bg-rose-50 hover:bg-rose-100 text-rose-600 font-bold text-xs transition-colors border border-rose-200 flex items-center gap-1 cursor-pointer"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                            <span>{tr('حذف الصورة', lang)}</span>
                          </button>
                        </div>
                      </div>
                    ) : (
                      <label
                        htmlFor="support-bank-receipt-file"
                        className="block border-2 border-dashed border-slate-300 hover:border-orange-500 rounded-2xl p-5 text-center transition-all bg-slate-50/50 hover:bg-orange-50/20 cursor-pointer select-none"
                      >
                        <div className="w-12 h-12 rounded-2xl bg-orange-100 text-orange-600 flex items-center justify-center mx-auto mb-2.5 shadow-xs">
                          <ImageIcon className="w-6 h-6" />
                        </div>
                        <span className="px-6 py-2.5 rounded-xl bg-orange-600 hover:bg-orange-700 text-white font-bold text-xs sm:text-sm shadow-md transition-all inline-flex items-center gap-2 cursor-pointer">
                          <Upload className="w-4 h-4" />
                          <span>{tr('رفع صورة الوصل من معرض الهاتف أو الجهاز', lang)}</span>
                        </span>
                        <span className="text-[11px] text-slate-500 mt-2 block font-medium">
                          {tr('ألبوم وصور الجهاز (JPG, PNG, WEBP, PDF)', lang)}
                        </span>
                      </label>
                    )}
                  </div>
                </div>
              )}

              {/* METHOD 1B: CIH Bank Transfer details */}
              {selectedMethod === 'bank_transfer_cih' && settings.cihBankAccount && (
                <div className="p-4 bg-slate-50 rounded-2xl border border-slate-200 space-y-4 animate-fade-in text-xs">
                  <div className="flex items-center justify-between pb-2 border-b border-slate-200">
                    <div className="flex items-center gap-2">
                      <Building2 className="w-4 h-4 text-orange-600" />
                      <span className="font-bold text-slate-800">{tr('معلومات الحساب البنكي — سياش بنك (CIH Bank)', lang)}</span>
                    </div>
                    <span className="text-[11px] text-slate-500">{settings.cihBankAccount.bankName}</span>
                  </div>

                  <div className="space-y-2">
                    <div className="flex items-center justify-between p-2.5 bg-white rounded-xl border border-slate-200">
                      <div>
                        <span className="text-slate-500 block text-[10px]">{tr('اسم البنك:', lang)}</span>
                        <span className="font-bold text-slate-900">{settings.cihBankAccount.bankName}</span>
                      </div>
                      <button
                        type="button"
                        onClick={() => handleCopy(settings.cihBankAccount!.bankName, 'cihBankName')}
                        className="text-slate-500 hover:text-orange-600 p-1 cursor-pointer"
                        title={tr('نسخ اسم البنك', lang)}
                      >
                        {copiedField === 'cihBankName' ? <Check className="w-4 h-4 text-emerald-600" /> : <Copy className="w-4 h-4" />}
                      </button>
                    </div>

                    <div className="flex items-center justify-between p-2.5 bg-white rounded-xl border border-slate-200">
                      <div>
                        <span className="text-slate-500 block text-[10px]">{tr('صاحب الحساب:', lang)}</span>
                        <span className="font-bold text-slate-900">{settings.cihBankAccount.accountHolder}</span>
                      </div>
                      <button
                        type="button"
                        onClick={() => handleCopy(settings.cihBankAccount!.accountHolder, 'cihHolder')}
                        className="text-slate-500 hover:text-orange-600 p-1 cursor-pointer"
                        title={tr('نسخ', lang)}
                      >
                        {copiedField === 'cihHolder' ? <Check className="w-4 h-4 text-emerald-600" /> : <Copy className="w-4 h-4" />}
                      </button>
                    </div>

                    <div className="flex items-center justify-between p-2.5 bg-white rounded-xl border border-slate-200">
                      <div>
                        <span className="text-slate-500 block text-[10px]">{tr('رقم الحساب (RIB):', lang)}</span>
                        <span className="font-mono font-bold text-slate-900 tracking-wider" dir="ltr">
                          {settings.cihBankAccount.rib}
                        </span>
                      </div>
                      <button
                        type="button"
                        onClick={() => handleCopy(settings.cihBankAccount!.rib, 'cihRib')}
                        className="text-slate-500 hover:text-orange-600 p-1 cursor-pointer"
                        title={tr('نسخ RIB', lang)}
                      >
                        {copiedField === 'cihRib' ? <Check className="w-4 h-4 text-emerald-600" /> : <Copy className="w-4 h-4" />}
                      </button>
                    </div>

                    {settings.cihBankAccount.iban && (
                      <div className="flex items-center justify-between p-2.5 bg-white rounded-xl border border-slate-200">
                        <div>
                          <span className="text-slate-500 block text-[10px]">{tr('رقم الحساب الدولي (IBAN):', lang)}</span>
                          <span className="font-mono font-bold text-slate-900 tracking-wider" dir="ltr">
                            {settings.cihBankAccount.iban}
                          </span>
                        </div>
                        <button
                          type="button"
                          onClick={() => handleCopy(settings.cihBankAccount!.iban, 'cihIban')}
                          className="text-slate-500 hover:text-orange-600 p-1 cursor-pointer"
                          title={tr('نسخ IBAN', lang)}
                        >
                          {copiedField === 'cihIban' ? <Check className="w-4 h-4 text-emerald-600" /> : <Copy className="w-4 h-4" />}
                        </button>
                      </div>
                    )}
                  </div>

                  {settings.cihBankAccount.additionalInstructions && (
                    <p className="text-[11px] text-slate-500 leading-relaxed bg-white/60 p-2.5 rounded-xl border border-slate-200">
                      {settings.cihBankAccount.additionalInstructions}
                    </p>
                  )}

                  {/* Upload Receipt (CIH Bank - Gallery / Device Files Only - Camera Disabled) */}
                  <div className="pt-2 border-t border-slate-200 space-y-2.5">
                    <div className="flex items-center justify-between flex-wrap gap-1">
                      <label htmlFor="support-cih-receipt-file" className="block font-bold text-slate-800 text-xs">
                        {tr('إرفاق وصل أو إشعار التحويل البنكي (CIH Bank)', lang)} <span className="text-rose-600">*</span>:
                      </label>
                      <span className="text-[10px] font-bold text-slate-600 bg-slate-100 px-2 py-0.5 rounded-md border border-slate-200 flex items-center gap-1">
                        <ImageIcon className="w-3 h-3 text-orange-600" />
                        <span>{tr('معرض الصور والملفات فقط (بدون كاميرا)', lang)}</span>
                      </span>
                    </div>

                    <input
                      id="support-cih-receipt-file"
                      ref={cihBankSupportInputRef}
                      type="file"
                      accept={getDeviceReceiptAcceptAttribute()}
                      onChange={handleFileUpload}
                      className="sr-only"
                    />

                    {isProcessingProof ? (
                      <div className="p-6 bg-white rounded-2xl border-2 border-dashed border-orange-300 flex flex-col items-center justify-center gap-2 text-orange-700 animate-fade-in">
                        <Loader2 className="w-7 h-7 animate-spin" />
                        <span className="text-xs font-bold">{tr('جاري تجهيز ومعاينة صورة الوصل...', lang)}</span>
                      </div>
                    ) : proofDocumentUrl ? (
                      <div className="p-3.5 bg-white rounded-2xl border-2 border-emerald-300 shadow-sm space-y-3 animate-fade-in">
                        <div className="flex items-center gap-3 overflow-hidden">
                          {proofDocumentUrl.startsWith('data:application/pdf') || proofDocumentUrl.toLowerCase().includes('.pdf') || proofFileName?.toLowerCase().endsWith('.pdf') ? (
                            <div className="w-16 h-16 sm:w-20 sm:h-20 rounded-xl bg-rose-50 border border-rose-200 flex flex-col items-center justify-center text-rose-600 shrink-0">
                              <FileText className="w-8 h-8" />
                              <span className="text-[10px] font-bold mt-0.5">PDF</span>
                            </div>
                          ) : (
                            <div className="relative group shrink-0">
                              <img
                                src={proofDocumentUrl}
                                alt={tr('معاينة', lang)}
                                onClick={() => setPreviewProofModal(proofDocumentUrl)}
                                className="w-16 h-16 sm:w-20 sm:h-20 object-cover rounded-xl border border-slate-200 shadow-xs cursor-pointer"
                              />
                              <button
                                type="button"
                                onClick={() => setPreviewProofModal(proofDocumentUrl)}
                                className="absolute -bottom-1 -end-1 w-6 h-6 rounded-full bg-slate-900/85 text-white flex items-center justify-center shadow-sm cursor-pointer"
                                title={tr('معاينة بالحجم الكامل', lang)}
                              >
                                <ZoomIn className="w-3.5 h-3.5" />
                              </button>
                            </div>
                          )}
                          <div className="text-start overflow-hidden flex-1">
                            <span className="inline-flex items-center gap-1 text-[11px] font-bold text-emerald-700 bg-emerald-50 px-2 py-0.5 rounded-md mb-1 border border-emerald-200">
                              <CheckCircle2 className="w-3.5 h-3.5" />
                              <span>{tr('جاهز للإرسال ✓', lang)}</span>
                            </span>
                            <p className="text-xs font-bold text-slate-800 truncate" title={proofFileName}>
                              {proofFileName}
                            </p>
                            {proofFileSize && (
                              <p className="text-[11px] font-mono text-slate-500 mt-0.5">
                                {proofFileSize}
                              </p>
                            )}
                          </div>
                        </div>

                        <div className="flex items-center gap-2 pt-2 border-t border-slate-100">
                          <label
                            htmlFor="support-cih-receipt-file"
                            className="flex-1 py-2 px-3 rounded-xl bg-orange-50 hover:bg-orange-100 text-orange-700 font-bold text-xs text-center cursor-pointer transition-colors border border-orange-200 flex items-center justify-center gap-1.5 shadow-2xs select-none"
                          >
                            <RefreshCw className="w-3.5 h-3.5" />
                            <span>{tr('تغيير الصورة', lang)}</span>
                          </label>

                          <button
                            type="button"
                            onClick={handleClearProof}
                            className="py-2 px-3 rounded-xl bg-rose-50 hover:bg-rose-100 text-rose-600 font-bold text-xs transition-colors border border-rose-200 flex items-center gap-1 cursor-pointer"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                            <span>{tr('حذف الصورة', lang)}</span>
                          </button>
                        </div>
                      </div>
                    ) : (
                      <label
                        htmlFor="support-cih-receipt-file"
                        className="block border-2 border-dashed border-slate-300 hover:border-orange-500 rounded-2xl p-5 text-center transition-all bg-slate-50/50 hover:bg-orange-50/20 cursor-pointer select-none"
                      >
                        <div className="w-12 h-12 rounded-2xl bg-orange-100 text-orange-600 flex items-center justify-center mx-auto mb-2.5 shadow-xs">
                          <ImageIcon className="w-6 h-6" />
                        </div>
                        <span className="px-6 py-2.5 rounded-xl bg-orange-600 hover:bg-orange-700 text-white font-bold text-xs sm:text-sm shadow-md transition-all inline-flex items-center gap-2 cursor-pointer">
                          <Upload className="w-4 h-4" />
                          <span>{tr('رفع صورة الوصل من معرض الهاتف أو الجهاز', lang)}</span>
                        </span>
                        <span className="text-[11px] text-slate-500 mt-2 block font-medium">
                          {tr('ألبوم وصور الجهاز (JPG, PNG, WEBP, PDF)', lang)}
                        </span>
                      </label>
                    )}
                  </div>
                </div>
              )}

              {/* METHOD 2: Cash Plus details */}
              {selectedMethod === 'cash_plus' && (
                <div className="p-4 bg-slate-50 rounded-2xl border border-slate-200 space-y-4 animate-fade-in text-xs">
                  <div className="flex items-center justify-between pb-2 border-b border-slate-200">
                    <div className="flex items-center gap-2">
                      <Coins className="w-4 h-4 text-orange-600" />
                      <span className="font-bold text-slate-800">{tr('معلومات التحويل والدفع عبر كاش بليس (Cash Plus)', lang)}</span>
                    </div>
                  </div>

                  {/* Cash Plus info fields */}
                  <div className="space-y-2">
                    <div className="flex items-center justify-between p-2.5 bg-white rounded-xl border border-slate-200">
                      <div>
                        <span className="text-slate-500 block text-[10px]">{tr('اسم المستفيد:', lang)}</span>
                        <span className="font-bold text-slate-900">{settings.cashPlus.beneficiaryName}</span>
                      </div>
                      <button
                        type="button"
                        onClick={() => handleCopy(settings.cashPlus.beneficiaryName, 'cashHolder')}
                        className="text-slate-500 hover:text-orange-600 p-1 cursor-pointer"
                        title={tr('نسخ', lang)}
                      >
                        {copiedField === 'cashHolder' ? <Check className="w-4 h-4 text-emerald-600" /> : <Copy className="w-4 h-4" />}
                      </button>
                    </div>

                    <div className="flex items-center justify-between p-2.5 bg-white rounded-xl border border-slate-200">
                      <div>
                        <span className="text-slate-500 block text-[10px]">{tr('رقم الهاتف للتحويل:', lang)}</span>
                        <span className="font-mono font-bold text-slate-900" dir="ltr">
                          {settings.cashPlus.phone}
                        </span>
                      </div>
                      <button
                        type="button"
                        onClick={() => handleCopy(settings.cashPlus.phone, 'cashPhone')}
                        className="text-slate-500 hover:text-orange-600 p-1 cursor-pointer"
                        title={tr('نسخ', lang)}
                      >
                        {copiedField === 'cashPhone' ? <Check className="w-4 h-4 text-emerald-600" /> : <Copy className="w-4 h-4" />}
                      </button>
                    </div>

                    {settings.cashPlus.accountOrRef && (
                      <div className="flex items-center justify-between p-2.5 bg-white rounded-xl border border-slate-200">
                        <div>
                          <span className="text-slate-500 block text-[10px]">{tr('رقم الحساب أو المرجع:', lang)}</span>
                          <span className="font-mono font-bold text-slate-900" dir="ltr">
                            {settings.cashPlus.accountOrRef}
                          </span>
                        </div>
                        <button
                          type="button"
                          onClick={() => handleCopy(settings.cashPlus.accountOrRef, 'cashRef')}
                          className="text-slate-500 hover:text-orange-600 p-1 cursor-pointer"
                          title={tr('نسخ', lang)}
                        >
                          {copiedField === 'cashRef' ? <Check className="w-4 h-4 text-emerald-600" /> : <Copy className="w-4 h-4" />}
                        </button>
                      </div>
                    )}
                  </div>

                  {settings.cashPlus.instructions && (
                    <p className="text-[11px] text-slate-500 leading-relaxed bg-white/60 p-2.5 rounded-xl border border-slate-200">
                      {settings.cashPlus.instructions}
                    </p>
                  )}

                  {/* Quick QR Code */}
                  {Boolean(settings.cashPlus?.qrCodeEnabled && settings.cashPlus?.qrCodeUrl) && (
                    <div className="p-3.5 sm:p-4 bg-gradient-to-r from-amber-50 via-orange-50 to-amber-50 rounded-2xl border-2 border-amber-300 shadow-sm space-y-3 animate-fade-in">
                      <div className="flex items-center justify-between pb-2 border-b border-amber-200">
                        <div className="flex items-center gap-2">
                          <div className="w-6 h-6 rounded-lg bg-amber-600 text-white flex items-center justify-center shrink-0">
                            <QrCode className="w-3.5 h-3.5" />
                          </div>
                          <div>
                            <span className="font-bold text-slate-900 text-xs block">{tr('الدفع السريع عبر QR Code', lang)}</span>
                            <span className="text-[10px] text-amber-800">
                              {tr('مسح الرمز ضوئياً عبر تطبيق كاش بليس في الهاتف', lang)}
                            </span>
                          </div>
                        </div>
                        <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[10px] font-bold bg-amber-100 text-amber-900 border border-amber-300">
                          <span>{tr('دفع فوري', lang)}</span>
                        </span>
                      </div>

                      <div className="flex flex-col sm:flex-row items-center gap-4 bg-white p-3.5 rounded-xl border border-amber-200/80 shadow-2xs">
                        {/* QR Code Image Preview */}
                        <div className="relative group shrink-0">
                          <img
                            src={settings.cashPlus.qrCodeUrl}
                            alt={tr('رمز الدفع عبر Cash Plus', lang)}
                            className="w-32 h-32 sm:w-36 sm:h-36 object-contain rounded-xl border-2 border-amber-100 bg-white p-2 shadow-xs cursor-pointer hover:border-amber-500 transition-colors"
                            onClick={() => setPreviewQrModal(settings.cashPlus.qrCodeUrl || null)}
                          />
                          <button
                            type="button"
                            onClick={() => setPreviewQrModal(settings.cashPlus.qrCodeUrl || null)}
                            className="absolute inset-0 bg-slate-900/40 rounded-xl opacity-0 group-hover:opacity-100 flex items-center justify-center text-white text-xs font-bold transition-opacity cursor-pointer gap-1"
                            title={tr('معاينة بالحجم الكامل', lang)}
                          >
                            <Eye className="w-4 h-4" />
                            <span>{tr('معاينة', lang)}</span>
                          </button>
                        </div>

                        {/* Text and Actions */}
                        <div className="flex-1 space-y-2.5 text-start w-full sm:w-auto">
                          <p className="text-xs text-slate-700 leading-relaxed font-medium">
                            {settings.cashPlus.qrCodeInstructions ||
                              tr('امسح رمز الاستجابة السريعة (QR Code) أعلاه عبر تطبيق كاش بليس في هاتفك لإتمام التحويل والدعم فوراً وبكل سهولة.', lang)}
                          </p>

                          <div className="flex items-center gap-2 pt-1 flex-wrap">
                            <button
                              type="button"
                              onClick={() => setPreviewQrModal(settings.cashPlus.qrCodeUrl || null)}
                              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-amber-500 hover:bg-amber-600 text-white text-xs font-bold transition-colors cursor-pointer shadow-xs"
                            >
                              <Eye className="w-3.5 h-3.5" />
                              <span>{tr('الاطلاع على الرمز بوضوح وتكبيره', lang)}</span>
                            </button>

                            <a
                              href={settings.cashPlus.qrCodeUrl}
                              download={settings.cashPlus.qrCodeFileName || 'cashplus-qrcode.png'}
                              className="inline-flex items-center gap-1 px-3 py-1.5 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-700 border border-slate-200 text-xs font-bold transition-colors cursor-pointer"
                            >
                              <Download className="w-3.5 h-3.5" />
                              <span>{tr('تحميل الرمز', lang)}</span>
                            </a>
                          </div>
                        </div>
                      </div>
                    </div>
                  )}

                  {/* Upload Receipt (Cash Plus - Gallery / Device Files Only - Camera Disabled) */}
                  <div className="pt-2 border-t border-slate-200 space-y-2.5">
                    <div className="flex items-center justify-between flex-wrap gap-1">
                      <label htmlFor="support-cashplus-receipt-file" className="block font-bold text-slate-800 text-xs">
                        {tr('إرفاق وصل كاش بليس', lang)} <span className="text-rose-600">*</span>:
                      </label>
                      <span className="text-[10px] font-bold text-amber-900 bg-amber-100 px-2 py-0.5 rounded-md border border-amber-300 flex items-center gap-1">
                        <ImageIcon className="w-3 h-3 text-amber-700" />
                        <span>{tr('معرض الصور والملفات فقط (بدون كاميرا)', lang)}</span>
                      </span>
                    </div>

                    <input
                      id="support-cashplus-receipt-file"
                      ref={cashPlusSupportInputRef}
                      type="file"
                      accept={getDeviceReceiptAcceptAttribute()}
                      onChange={handleFileUpload}
                      className="sr-only"
                    />

                    {isProcessingProof ? (
                      <div className="p-6 bg-white rounded-2xl border-2 border-dashed border-amber-300 flex flex-col items-center justify-center gap-2 text-amber-700 animate-fade-in">
                        <Loader2 className="w-7 h-7 animate-spin" />
                        <span className="text-xs font-bold">{tr('جاري تجهيز ومعاينة صورة الوصل...', lang)}</span>
                      </div>
                    ) : proofDocumentUrl ? (
                      <div className="p-3.5 bg-white rounded-2xl border-2 border-amber-300 shadow-sm space-y-3 animate-fade-in">
                        <div className="flex items-center gap-3 overflow-hidden">
                          {proofDocumentUrl.startsWith('data:application/pdf') || proofDocumentUrl.toLowerCase().includes('.pdf') || proofFileName?.toLowerCase().endsWith('.pdf') ? (
                            <div className="w-16 h-16 sm:w-20 sm:h-20 rounded-xl bg-amber-50 border border-amber-200 flex flex-col items-center justify-center text-amber-700 shrink-0">
                              <FileText className="w-8 h-8" />
                              <span className="text-[10px] font-bold mt-0.5">PDF</span>
                            </div>
                          ) : (
                            <div className="relative group shrink-0">
                              <img
                                src={proofDocumentUrl}
                                alt={tr('معاينة', lang)}
                                onClick={() => setPreviewProofModal(proofDocumentUrl)}
                                className="w-16 h-16 sm:w-20 sm:h-20 object-cover rounded-xl border border-slate-200 shadow-xs cursor-pointer"
                              />
                              <button
                                type="button"
                                onClick={() => setPreviewProofModal(proofDocumentUrl)}
                                className="absolute -bottom-1 -end-1 w-6 h-6 rounded-full bg-slate-900/85 text-white flex items-center justify-center shadow-sm cursor-pointer"
                                title={tr('معاينة بالحجم الكامل', lang)}
                              >
                                <ZoomIn className="w-3.5 h-3.5" />
                              </button>
                            </div>
                          )}
                          <div className="text-start overflow-hidden flex-1">
                            <span className="inline-flex items-center gap-1 text-[11px] font-bold text-emerald-700 bg-emerald-50 px-2 py-0.5 rounded-md mb-1 border border-emerald-200">
                              <CheckCircle2 className="w-3.5 h-3.5" />
                              <span>{tr('جاهز للإرسال ✓', lang)}</span>
                            </span>
                            <p className="text-xs font-bold text-slate-800 truncate" title={proofFileName}>
                              {proofFileName}
                            </p>
                            {proofFileSize && (
                              <p className="text-[11px] font-mono text-slate-500 mt-0.5">
                                {proofFileSize}
                              </p>
                            )}
                          </div>
                        </div>

                        {/* Action buttons: Change image or Remove image */}
                        <div className="flex items-center gap-2 pt-2 border-t border-slate-100">
                          <label
                            htmlFor="support-cashplus-receipt-file"
                            className="flex-1 py-2 px-3 rounded-xl bg-amber-50 hover:bg-amber-100 text-amber-900 font-bold text-xs text-center cursor-pointer transition-colors border border-amber-200 flex items-center justify-center gap-1.5 shadow-2xs select-none"
                          >
                            <RefreshCw className="w-3.5 h-3.5 text-amber-700" />
                            <span>{tr('تغيير الصورة', lang)}</span>
                          </label>

                          <button
                            type="button"
                            onClick={handleClearProof}
                            className="py-2 px-3 rounded-xl bg-rose-50 hover:bg-rose-100 text-rose-600 font-bold text-xs transition-colors border border-rose-200 flex items-center gap-1 cursor-pointer"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                            <span>{tr('حذف الصورة', lang)}</span>
                          </button>
                        </div>
                      </div>
                    ) : (
                      <label
                        htmlFor="support-cashplus-receipt-file"
                        className="block border-2 border-dashed border-amber-300 hover:border-amber-500 rounded-2xl p-5 text-center transition-all bg-amber-50/20 hover:bg-amber-50/40 cursor-pointer select-none"
                      >
                        <div className="w-12 h-12 rounded-2xl bg-amber-100 text-amber-800 flex items-center justify-center mx-auto mb-2.5 shadow-xs">
                          <ImageIcon className="w-6 h-6 text-amber-700" />
                        </div>
                        <span className="px-6 py-2.5 rounded-xl bg-amber-600 hover:bg-amber-700 text-white font-bold text-xs sm:text-sm shadow-md transition-all inline-flex items-center gap-2 cursor-pointer">
                          <Upload className="w-4 h-4" />
                          <span>{tr('رفع صورة الوصل من معرض الهاتف أو الجهاز', lang)}</span>
                        </span>
                        <span className="text-[11px] text-slate-500 mt-2 block font-medium">
                          {tr('ألبوم وصور الجهاز (JPG, PNG, WEBP, PDF)', lang)}
                        </span>
                      </label>
                    )}
                  </div>
                </div>
              )}

              {/* METHOD 3: Credit Card via PayPal Supported Cards or External Gateway */}
              {selectedMethod === 'credit_card' && (
                <div className="p-4 bg-slate-50 rounded-2xl border border-slate-200 space-y-4 animate-fade-in text-xs">
                  <div className="flex items-center justify-between pb-2 border-b border-slate-200 flex-wrap gap-2">
                    <div className="flex flex-col gap-1.5">
                      <div className="flex items-center gap-2">
                        <CreditCard className="w-4 h-4 text-orange-600" />
                        <span className="font-bold text-slate-800">
                          {tr('الدفع الإلكتروني الآمن بالبطاقة البنكية المدعومة (Visa / Mastercard)', lang)}
                        </span>
                      </div>
                      <CardBrandLogos size="sm" showAcceptedLabel />
                    </div>
                    <div className="flex items-center gap-1 text-[11px] text-emerald-700 font-bold">
                      <Lock className="w-3.5 h-3.5" />
                      <span>{tr('تأكيد رسمي عبر PayPal API', lang)}</span>
                    </div>
                  </div>

                  {settings.creditCard?.paymentUrl ? (
                    <div className="space-y-3">
                      <CommissionBreakdownCard
                        originalAmount={activeAmount}
                        currency={currency}
                        paymentMethod="credit_card"
                        paidOriginalAmount={currency === 'MAD' ? onlineMarkupPreview.paidOriginalAmount : undefined}
                        paidGrossAmount={currency === 'MAD' ? onlineMarkupPreview.paidFinalAmount : undefined}
                        paidCurrency={currency === 'MAD' ? 'USD' : undefined}
                        compact
                      />
                      <div className="p-3.5 bg-gradient-to-r from-orange-50 via-amber-50 to-orange-50 rounded-2xl border border-orange-200 flex items-center justify-between gap-3">
                        <div className="flex items-center gap-2.5">
                          <div className="w-8 h-8 rounded-xl bg-orange-100 text-orange-600 flex items-center justify-center shrink-0">
                            <CreditCard className="w-4 h-4" />
                          </div>
                          <div>
                            <span className="font-bold text-orange-950 block text-xs">
                              {tr('تم فتح بوابة الدفع الآمنة بالبطاقة البنكية', lang)}
                            </span>
                            <span className="text-[10px] text-slate-600 block">
                              {tr('أكمل عملية الدفع بأمان عبر البوابة المعتمدة ثم قم بتأكيد بياناتك أدناه للمراجعة.', lang)}
                            </span>
                          </div>
                        </div>
                        <button
                          type="button"
                          onClick={() => openPaymentDirectly(settings.creditCard.paymentUrl)}
                          className="px-3 py-1.5 bg-orange-600 hover:bg-orange-700 text-white rounded-xl font-bold text-[11px] transition-colors shrink-0 flex items-center gap-1 cursor-pointer shadow-xs"
                        >
                          <ExternalLink className="w-3.5 h-3.5" />
                          <span>{tr('إعادة الفتح', lang)}</span>
                        </button>
                      </div>
                    </div>
                  ) : (
                    <div className="space-y-3">
                      <PayPalCheckoutButton
                        type="card"
                        amount={activeAmount}
                        currency={currency}
                        country={country}
                        exchangeRate={exchangeRate}
                        supporterName={supporterName}
                        supporterPhone={supporterPhone}
                        supporterMessage={supporterMessage}
                        draftData={{
                          supporterName,
                          supporterPhone,
                          supporterMessage,
                          selectedAmount,
                          customAmount,
                          currency,
                          country,
                        }}
                        onSuccess={handlePayPalSuccess}
                        onError={(err) => setErrorMessage(err)}
                        onCancel={() =>
                          setErrorMessage(
                            tr('تم إلغاء عملية الدفع بالبطاقة قبل تأكيدها. لم يتم تسجيل أي عملية مدفوعة.', lang)
                          )
                        }
                      />
                    </div>
                  )}

                  {settings.creditCard.instructions && (
                    <p className="text-[11px] text-slate-500 leading-relaxed bg-white/60 p-2.5 rounded-xl border border-slate-200">
                      {settings.creditCard.instructions}
                    </p>
                  )}
                </div>
              )}

              {/* METHOD 4: PayPal & Cards Checkout */}
              {selectedMethod === 'paypal' && (
                <div className="p-4 bg-slate-50 rounded-2xl border border-slate-200 space-y-4 animate-fade-in text-xs">
                  <div className="flex items-center justify-between pb-2 border-b border-slate-200 flex-wrap gap-1">
                    <div className="flex items-center gap-2">
                      <DollarSign className="w-4 h-4 text-sky-600" />
                      <span className="font-bold text-slate-800">
                        {tr('الدفع الإلكتروني الآمن عبر PayPal أو البطاقة البنكية', lang)}
                      </span>
                    </div>
                    <span className="text-[10px] font-bold text-emerald-700 bg-emerald-50 px-2.5 py-0.5 rounded-full border border-emerald-200 flex items-center gap-1">
                      <ShieldCheck className="w-3.5 h-3.5 text-emerald-600" />
                      <span>{tr('تشفير وتحقق آمن بالخادم', lang)}</span>
                    </span>
                  </div>

                  {/* PayPal & Credit/Debit Card Checkout Component */}
                  <PayPalCheckoutButton
                    type="both"
                    amount={activeAmount}
                    currency={currency}
                    country={country}
                    exchangeRate={exchangeRate}
                    supporterName={supporterName}
                    supporterPhone={supporterPhone}
                    supporterMessage={supporterMessage}
                    draftData={{
                      supporterName,
                      supporterPhone,
                      supporterMessage,
                      selectedAmount,
                      customAmount,
                      currency,
                      country,
                    }}
                    onSuccess={handlePayPalSuccess}
                    onError={(err) => setErrorMessage(err)}
                    onCancel={() =>
                      setErrorMessage(
                        tr('تم إلغاء عملية الدفع عبر PayPal قبل تأكيدها. لم يتم تسجيل أي عملية مدفوعة.', lang)
                      )
                    }
                  />

                  {settings.paypal?.instructions && (
                    <p className="text-[11px] text-slate-500 leading-relaxed bg-white/60 p-2.5 rounded-xl border border-slate-200">
                      {settings.paypal.instructions}
                    </p>
                  )}

                  {settings.paypal?.email && (
                    <div className="flex items-center justify-between p-2.5 bg-white/80 rounded-xl border border-slate-200/80 text-[11px]">
                      <div>
                        <span className="text-slate-500 block text-[10px]">
                          {tr('البريد الإلكتروني لحساب PayPal:', lang)}
                        </span>
                        <span className="font-mono font-bold text-slate-800" dir="ltr">{settings.paypal.email}</span>
                      </div>
                      <button
                        type="button"
                        onClick={() => handleCopy(settings.paypal.email, 'paypalEmail')}
                        className="text-slate-500 hover:text-orange-600 p-1 cursor-pointer"
                        title={tr('نسخ', lang)}
                      >
                        {copiedField === 'paypalEmail' ? <Check className="w-3.5 h-3.5 text-emerald-600" /> : <Copy className="w-3.5 h-3.5" />}
                      </button>
                    </div>
                  )}
                </div>
              )}

              {/* METHOD: Custom Payment Method */}
              {typeof selectedMethod === 'string' && selectedMethod.startsWith('custom_') && (() => {
                const customId = selectedMethod.replace('custom_', '');
                const customMethod = settings.customMethods?.find(m => m.id === customId);
                if (!customMethod) return null;

                return (
                  <div className="p-4 bg-slate-50 rounded-2xl border border-slate-200 space-y-4 animate-fade-in text-xs">
                    <div className="flex items-center justify-between pb-2 border-b border-slate-200">
                      <div className="flex items-center gap-2">
                        <Wallet className="w-4 h-4 text-orange-600" />
                        <span className="font-bold text-slate-800">{customMethod.name}</span>
                      </div>
                      {customMethod.paymentUrl && (
                        <span className="text-[10px] font-bold text-orange-700 bg-orange-50 px-2.5 py-0.5 rounded-full border border-orange-200 flex items-center gap-1">
                          <Link2 className="w-3 h-3" />
                          <span>{tr('رابط دفع مباشر', lang)}</span>
                        </span>
                      )}
                    </div>

                    {/* Direct Payment Notice with re-open trigger if needed */}
                    {customMethod.paymentUrl && (
                      <div className="p-3.5 bg-gradient-to-r from-orange-50 via-amber-50 to-orange-50 rounded-2xl border border-orange-200 flex items-center justify-between gap-3 shadow-xs">
                        <div className="flex items-center gap-2.5">
                          <div className="w-8 h-8 rounded-xl bg-orange-100 text-orange-600 flex items-center justify-center shrink-0">
                            <Wallet className="w-4 h-4" />
                          </div>
                          <div>
                            <span className="font-bold text-orange-950 block text-xs">
                              {tr('تم فتح صفحة الدفع الخاصة بـ ({name})', lang, { name: customMethod.name })}
                            </span>
                            <span className="text-[10px] text-slate-600 block">
                              {tr('أكمل عملية الدفع بأمان ثم قم بتأكيد بيانات مساهمتك أدناه.', lang)}
                            </span>
                          </div>
                        </div>
                        <button
                          type="button"
                          onClick={() => openPaymentDirectly(customMethod.paymentUrl)}
                          className="px-3 py-1.5 bg-orange-600 hover:bg-orange-700 text-white rounded-xl font-bold text-[11px] transition-colors shrink-0 flex items-center gap-1 cursor-pointer shadow-xs"
                        >
                          <ExternalLink className="w-3.5 h-3.5" />
                          <span>{tr('إعادة الفتح', lang)}</span>
                        </button>
                      </div>
                    )}

                    {customMethod.accountName && (
                      <div className="flex items-center justify-between p-2.5 bg-white rounded-xl border border-slate-200">
                        <div>
                          <span className="text-slate-500 block text-[10px]">
                            {tr('المستفيد / الجهة:', lang)}
                          </span>
                          <span className="font-bold text-slate-900">{customMethod.accountName}</span>
                        </div>
                      </div>
                    )}

                    {customMethod.accountNumber && (
                      <div className="flex items-center justify-between p-2.5 bg-white rounded-xl border border-slate-200">
                        <div>
                          <span className="text-slate-500 block text-[10px]">{tr('رقم الحساب / المرجع:', lang)}</span>
                          <span className="font-mono font-bold text-slate-900 tracking-wider" dir="ltr">
                            {customMethod.accountNumber}
                          </span>
                        </div>
                        <button
                          type="button"
                          onClick={() => handleCopy(customMethod.accountNumber!, 'customAccount')}
                          className="text-slate-500 hover:text-orange-600 p-1 cursor-pointer"
                          title={tr('نسخ', lang)}
                        >
                          {copiedField === 'customAccount' ? <Check className="w-4 h-4 text-emerald-600" /> : <Copy className="w-4 h-4" />}
                        </button>
                      </div>
                    )}

                    {customMethod.instructions && (
                      <p className="text-[11px] text-slate-500 leading-relaxed bg-white/60 p-2.5 rounded-xl border border-slate-200">
                        {customMethod.instructions}
                      </p>
                    )}

                    {customMethod.requiresReceipt && (
                      <div className="p-3.5 bg-white rounded-xl border border-slate-200 space-y-2">
                        <label htmlFor="support-custom-receipt-file" className="block text-slate-700 font-bold flex items-center gap-1.5">
                          <Upload className="w-3.5 h-3.5 text-orange-600" />
                          <span>{tr('رفع صورة الوصل من معرض الهاتف أو الجهاز', lang)} *</span>
                        </label>

                        <input
                          id="support-custom-receipt-file"
                          ref={customSupportInputRef}
                          type="file"
                          accept={getDeviceReceiptAcceptAttribute()}
                          onChange={handleFileUpload}
                          className="sr-only"
                        />

                        {isProcessingProof ? (
                          <div className="p-5 rounded-xl border-2 border-dashed border-orange-300 flex flex-col items-center justify-center gap-2 text-orange-700">
                            <Loader2 className="w-6 h-6 animate-spin" />
                            <span className="text-xs font-bold">{tr('جاري تجهيز ومعاينة صورة الوصل...', lang)}</span>
                          </div>
                        ) : !proofDocumentUrl ? (
                          <label
                            htmlFor="support-custom-receipt-file"
                            className="w-full p-4 rounded-xl border-2 border-dashed border-orange-300 hover:border-orange-500 bg-orange-50/40 hover:bg-orange-50 transition-all flex flex-col items-center justify-center gap-2 cursor-pointer group select-none"
                          >
                            <div className="w-10 h-10 rounded-full bg-orange-100 group-hover:bg-orange-200 text-orange-600 flex items-center justify-center transition-colors">
                              <ImageIcon className="w-5 h-5" />
                            </div>
                            <div className="text-center">
                              <span className="font-bold text-xs text-orange-950 block">
                                {tr('رفع صورة الوصل من معرض الهاتف أو الجهاز', lang)}
                              </span>
                              <span className="text-[10px] text-slate-500 mt-0.5 block">
                                {tr('ألبوم وصور الجهاز (JPG, PNG, WEBP, PDF)', lang)}
                              </span>
                            </div>
                          </label>
                        ) : (
                          <div className="p-2.5 rounded-xl border border-emerald-300 bg-emerald-50/60 flex items-center justify-between gap-3">
                            <div className="flex items-center gap-2.5 min-w-0">
                              <img
                                src={proofDocumentUrl}
                                alt={tr('معاينة', lang)}
                                onClick={() => setPreviewProofModal(proofDocumentUrl)}
                                className="w-12 h-12 rounded-lg object-cover border border-emerald-400 shrink-0 cursor-pointer"
                              />
                              <div className="min-w-0">
                                <span className="text-xs font-bold text-emerald-900 block truncate">
                                  {proofFileName || tr('تم إرفاق الوثيقة', lang)}
                                </span>
                                <span className="text-[10px] text-emerald-700">{tr('جاهز للإرسال ✓', lang)}</span>
                              </div>
                            </div>
                            <div className="flex items-center gap-1.5 shrink-0">
                              <label
                                htmlFor="support-custom-receipt-file"
                                className="px-2.5 py-1.5 rounded-lg bg-white hover:bg-orange-50 text-orange-600 border border-orange-200 text-[11px] font-bold cursor-pointer select-none"
                              >
                                {tr('تغيير الصورة', lang)}
                              </label>
                              <button
                                type="button"
                                onClick={handleClearProof}
                                className="p-1.5 text-rose-500 hover:text-rose-700 hover:bg-rose-50 rounded-lg cursor-pointer"
                                title={tr('حذف الصورة', lang)}
                              >
                                <Trash2 className="w-4 h-4" />
                              </button>
                            </div>
                          </div>
                        )}
                      </div>
                    )}
                  </div>
                );
              })()}

              {/* Action Button */}
              <div className="pt-3 border-t border-slate-100 flex flex-col sm:flex-row items-center justify-between gap-3">
                <div className="text-xs text-slate-500 flex items-center gap-1.5">
                  <ShieldCheck className="w-4 h-4 text-emerald-600" />
                  <span>{tr('معاملة مشفرة وآمنة بنسبة 100%', lang)}</span>
                </div>

                <div className="flex items-center gap-2 w-full sm:w-auto">
                  <button
                    type="button"
                    onClick={handleExplicitClose}
                    disabled={isSubmitting}
                    className="flex-1 sm:flex-none px-5 py-3 rounded-2xl bg-slate-100 hover:bg-slate-200 text-slate-700 font-bold text-xs transition-colors cursor-pointer"
                  >
                    {tr('إلغاء', lang)}
                  </button>

                  {selectedMethod === 'paypal' || (selectedMethod === 'credit_card' && !settings.creditCard?.paymentUrl) ? (
                    <div className="flex-1 sm:flex-none flex items-center justify-center gap-1.5 px-5 py-3 rounded-2xl bg-sky-50 text-sky-800 font-bold text-xs border border-sky-200 text-center">
                      <span>
                        {tr('يرجى الضغط على زر PayPal أو بطاقة الدفع أعلاه لإتمام وتأكيد المساهمة', lang)}
                      </span>
                    </div>
                  ) : (
                    <button
                      id="btn-confirm-platform-support"
                      type="submit"
                      disabled={isSubmitting || activeAmount <= 0}
                      className="flex-1 sm:flex-none px-7 py-3 rounded-2xl bg-orange-500 hover:bg-orange-600 active:scale-95 text-white font-black text-xs shadow-lg shadow-orange-500/25 hover:shadow-orange-500/40 transition-all flex items-center justify-center gap-2 cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
                    >
                      {isSubmitting ? (
                        <>
                          <Loader2 className="w-4 h-4 animate-spin" />
                          <span>{tr('جاري الإرسال...', lang)}</span>
                        </>
                      ) : (
                        <>
                          <Heart className="w-4 h-4 fill-white/30 text-white" />
                          <span>
                            {tr('تأكيد دعم المنصة بمبلغ ({amount} {currency})', lang, {
                              amount: (
                                selectedMethod === 'credit_card'
                                  ? onlineMarkupPreview.finalAmount
                                  : activeAmount
                              ).toLocaleString(),
                              currency: currencyShort,
                            })}
                          </span>
                        </>
                      )}
                    </button>
                  )}
                </div>
              </div>

            </form>
          )}

        </div>

      </div>

      {/* Fullscreen QR Code Preview Modal */}
      {previewQrModal && (
        <div 
          className="fixed inset-0 z-50 bg-slate-950/80 backdrop-blur-md flex items-center justify-center p-4 animate-fade-in"
          onClick={() => setPreviewQrModal(null)}
        >
          <div 
            className="bg-white rounded-3xl p-6 max-w-sm w-full text-center space-y-4 shadow-2xl border border-amber-200 animate-scale-up"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between pb-3 border-b border-slate-100">
              <div className="flex items-center gap-2">
                <div className="w-7 h-7 rounded-lg bg-amber-100 text-amber-700 flex items-center justify-center">
                  <QrCode className="w-4 h-4" />
                </div>
                <h3 className="font-bold text-sm text-slate-900">{tr('رمز الدفع عبر Cash Plus', lang)}</h3>
              </div>
              <button
                type="button"
                onClick={() => setPreviewQrModal(null)}
                className="p-1.5 rounded-xl text-slate-400 hover:text-slate-600 hover:bg-slate-100 transition-colors cursor-pointer"
                title={tr('إغلاق', lang)}
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="p-4 bg-amber-50/60 rounded-2xl border border-amber-200 flex items-center justify-center">
              <img
                src={previewQrModal}
                alt={tr('رمز الدفع عبر Cash Plus', lang)}
                className="max-h-72 w-auto object-contain rounded-xl bg-white p-3 shadow-sm border border-amber-100"
              />
            </div>

            <div className="space-y-1">
              <span className="inline-flex items-center gap-1 text-[11px] font-bold text-amber-800 bg-amber-100 px-3 py-1 rounded-full">
                <span>
                  {tr('مسح ضوئي عبر تطبيق كاش بليس', lang)}
                </span>
              </span>
              <p className="text-xs text-slate-600 font-medium leading-relaxed pt-1">
                {settings.cashPlus.qrCodeInstructions ||
                  tr('وجه كاميرا هاتفك أو افتح تطبيق كاش بليس لمسح الرمز ضوئياً وإتمام عملية التحويل والدعم فوراً.', lang)}
              </p>
            </div>

            <div className="flex items-center justify-center gap-2 pt-2 border-t border-slate-100">
              <a
                href={previewQrModal}
                download={settings.cashPlus.qrCodeFileName || 'cashplus-qrcode.png'}
                className="flex-1 py-2.5 px-3 rounded-xl bg-amber-600 hover:bg-amber-700 text-white font-bold text-xs flex items-center justify-center gap-1.5 shadow-sm shadow-amber-600/20 cursor-pointer transition-colors"
              >
                <Download className="w-4 h-4" />
                <span>{tr('تحميل الرمز', lang)}</span>
              </a>
              <button
                type="button"
                onClick={() => setPreviewQrModal(null)}
                className="py-2.5 px-4 rounded-xl border border-slate-300 hover:bg-slate-50 text-slate-700 font-bold text-xs cursor-pointer transition-colors"
              >
                {tr('إغلاق', lang)}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Fullscreen Uploaded Receipt Proof Preview Modal */}
      {previewProofModal && (
        <div
          className="fixed inset-0 z-50 bg-slate-950/85 backdrop-blur-md flex items-center justify-center p-4 animate-fade-in"
          onClick={() => setPreviewProofModal(null)}
        >
          <div
            className="bg-white rounded-3xl p-4 sm:p-6 max-w-xl w-full space-y-4 shadow-2xl border border-slate-200 animate-scale-up"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between pb-3 border-b border-slate-100">
              <h3 className="font-bold text-sm text-slate-900">{tr('معاينة وصل الدفع بالحجم الكامل', lang)}</h3>
              <button
                type="button"
                onClick={() => setPreviewProofModal(null)}
                className="p-1.5 rounded-xl text-slate-400 hover:text-slate-600 hover:bg-slate-100 transition-colors cursor-pointer"
                title={tr('إغلاق', lang)}
              >
                <X className="w-5 h-5" />
              </button>
            </div>
            <div className="bg-slate-950 rounded-2xl p-3 flex items-center justify-center max-h-[70vh] overflow-auto">
              <img
                src={previewProofModal}
                alt={tr('معاينة', lang)}
                className="max-h-[65vh] w-auto object-contain rounded-xl"
              />
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
