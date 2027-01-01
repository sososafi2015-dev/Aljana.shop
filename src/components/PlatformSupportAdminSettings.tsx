import React, { useState, useEffect } from 'react';
import {
  Heart,
  Plus,
  Trash2,
  Edit2,
  Save,
  CheckCircle2,
  Building2,
  Coins,
  CreditCard,
  Wallet,
  ArrowUp,
  ArrowDown,
  RotateCcw,
  Sparkles,
  Info,
  Layers,
  DollarSign,
  FileCheck,
  Check,
  HelpCircle,
  Eye,
  Sliders,
  Link2,
  ExternalLink,
  Globe,
  AlertCircle,
  Key,
  ShieldCheck,
  Lock,
  Unlock,
  Loader2,
  RefreshCw,
  SlidersHorizontal,
  Table,
  MapPin,
  QrCode,
  Upload,
  Download,
  Copy,
  Palette,
  Image as ImageIcon,
  Maximize2
} from 'lucide-react';
import {
  PlatformSupportSettings,
  CustomSupportPaymentMethod,
  SupportDonationRecord,
  PaymentConfirmationPageSettings,
} from '../types';
import {
  getPlatformSupportSettings,
  savePlatformSupportSettingsPermanent,
  syncPlatformSupportSettingsFromBackend,
  defaultPlatformSupportSettings,
  DEFAULT_PAYMENT_CONFIRMATION_PAGE_SETTINGS,
  normalizeConfirmationPageSettings,
  getPaymentConfirmationPageUrl,
} from '../platformSupportStorage';
import { SupportDonationsTable } from './SupportDonationsTable';
import { PlatformCommissionsLedgerPanel } from './PlatformCommissionsLedgerPanel';
import { PaymentMethodCountrySelector } from './PaymentMethodCountrySelector';
import { PayPalCheckoutButton } from './PayPalCheckoutButton';
import { PaymentConfirmationPage } from './PaymentConfirmationPage';
import { ensurePermanentImageUrl } from '../api/imageApi';
import {
  optimizeImageToWebP,
  OVERSIZED_IMAGE_ERROR_MESSAGE,
  MAX_RAW_IMAGE_INPUT_BYTES,
  isOversizedImageError,
} from '../utils/webpImageOptimizer';
import { getMasterAuthToken } from '../authSessionClient';
import { auth, getFirebaseIdTokenHeader } from '../firebase';
import { onAuthStateChanged } from 'firebase/auth';
import { FirebaseAdminSyncBanner } from './FirebaseAdminSyncBanner';
import {
  fetchFirestorePayPalGatewayDoc,
  writePayPalGatewayMetadataToFirestoreAndVerify,
} from '../utils/paymentFirestoreSync';

interface PlatformSupportAdminSettingsProps {
  onShowToast: (message: string, type?: 'success' | 'error' | 'info') => void;
  onPreviewSupportModal?: () => void;
}

export const PlatformSupportAdminSettings: React.FC<PlatformSupportAdminSettingsProps> = ({
  onShowToast,
  onPreviewSupportModal
}) => {
  const [settings, setSettings] = useState<PlatformSupportSettings>(() => getPlatformSupportSettings());
  const [activeCurrencyTab, setActiveCurrencyTab] = useState<'MAD' | 'USD'>('MAD');
  const [newAmountInput, setNewAmountInput] = useState('');
  const [editingAmountIndex, setEditingAmountIndex] = useState<{ currency: 'MAD' | 'USD'; index: number } | null>(null);
  const [editingAmountValue, setEditingAmountValue] = useState('');
  
  // Custom Payment Method Modal / State
  const [showAddCustomModal, setShowAddCustomModal] = useState(false);
  const [editingCustomMethodId, setEditingCustomMethodId] = useState<string | null>(null);
  const [customMethodForm, setCustomMethodForm] = useState<Omit<CustomSupportPaymentMethod, 'id'>>({
    name: '',
    enabled: true,
    type: 'link',
    paymentUrl: '',
    accountName: '',
    accountNumber: '',
    instructions: '',
    requiresReceipt: false,
    countriesMode: 'all',
    allowedCountries: ['المغرب'],
  });
  const [urlValidationError, setUrlValidationError] = useState<string | null>(null);

  // Cash Plus QR Code upload & preview states
  const [isUploadingQr, setIsUploadingQr] = useState(false);
  const [qrUploadError, setQrUploadError] = useState<string | null>(null);
  const [previewQrModal, setPreviewQrModal] = useState<string | null>(null);

  const [hasUnsavedChanges, setHasUnsavedChanges] = useState(false);
  const hasUnsavedChangesRef = React.useRef(false);
  const [isSaving, setIsSaving] = useState(false);
  const [saveSuccessMessage, setSaveSuccessMessage] = useState<string | null>(null);
  const [saveErrorMessage, setSaveErrorMessage] = useState<string | null>(null);
  const [requiresFirebaseAuthPrompt, setRequiresFirebaseAuthPrompt] = useState(false);

  // Sub-tabs: إعدادات الدفع | عمليات الدعم | سجل عمولات 3.6%
  const [activeSubTab, setActiveSubTab] = useState<'settings' | 'operations' | 'commissions'>('settings');

  // PayPal REST API Server Configuration State (Client Secret is never exposed in plaintext in frontend)
  const [paypalConfig, setPaypalConfig] = useState<{
    clientId: string;
    businessEmail: string;
    webhookId: string;
    webhookConfigured: boolean;
    recommendedWebhookUrl: string;
    apiEndpoint: string;
    mode: 'sandbox' | 'live';
    activeMode: 'sandbox' | 'live';
    isConnected: boolean;
    sandboxPaypalTested: boolean;
    sandboxCardTested: boolean;
    livePaypalTested: boolean;
    liveCardTested: boolean;
    liveVerified: boolean;
    liveVerifiedAt?: string | null;
    lastTestedAt?: string;
    lastTestReport?: { step: string; title: string; passed: boolean; details: string; timestamp: string }[];
    lastLiveTestReport?: { step: string; title: string; passed: boolean; details: string; timestamp: string }[];
    recentWebhookEventsCount?: number;
    hasSecret: boolean;
    secretMasked?: string;
    hasSandboxPassword?: boolean;
    sandboxPasswordMasked?: string;
    secretSource?: string;
    persistentVaultActive?: boolean;
    detectedEnvVars?: string[];
    vaultDecryptionWarning?: boolean;
    sandboxSummary?: {
      clientId: string;
      businessEmail: string;
      webhookId?: string;
      hasSecret: boolean;
      secretMasked?: string;
      secretSource?: string;
      isConnected: boolean;
      lastTestedAt?: string | null;
    };
    liveSummary?: {
      clientId: string;
      businessEmail: string;
      webhookId?: string;
      hasSecret: boolean;
      secretMasked?: string;
      secretSource?: string;
      isConnected: boolean;
      lastTestedAt?: string | null;
    };
  }>({
    clientId: '',
    businessEmail: '',
    webhookId: '',
    webhookConfigured: false,
    recommendedWebhookUrl: '',
    apiEndpoint: 'https://api-m.paypal.com',
    mode: 'live',
    activeMode: 'live',
    isConnected: false,
    sandboxPaypalTested: false,
    sandboxCardTested: false,
    livePaypalTested: false,
    liveCardTested: false,
    liveVerified: false,
    liveVerifiedAt: null,
    recentWebhookEventsCount: 0,
    hasSecret: false,
    secretMasked: '',
    hasSandboxPassword: false,
    sandboxPasswordMasked: '',
    secretSource: 'none',
    persistentVaultActive: false,
    detectedEnvVars: [],
    vaultDecryptionWarning: false,
  });
  const [newApiSecretInput, setNewApiSecretInput] = useState('');
  const [newSandboxPasswordInput, setNewSandboxPasswordInput] = useState('');
  const [isTestingPayPal, setIsTestingPayPal] = useState(false);
  const [isTestingSandboxFlows, setIsTestingSandboxFlows] = useState(false);
  const [isTestingLiveReadiness, setIsTestingLiveReadiness] = useState(false);
  const [isRegisteringWebhook, setIsRegisteringWebhook] = useState(false);
  const [isSavingPayPal, setIsSavingPayPal] = useState(false);
  const [showInteractiveSandboxPreview, setShowInteractiveSandboxPreview] = useState(false);

  // Payment Confirmation & Thank-You Page Admin Controls State
  const [copiedConfirmationUrl, setCopiedConfirmationUrl] = useState(false);
  const [isUploadingConfirmationLogo, setIsUploadingConfirmationLogo] = useState(false);
  const [confirmationLogoError, setConfirmationLogoError] = useState<string | null>(null);
  const [showFullScreenConfirmationPreview, setShowFullScreenConfirmationPreview] = useState(false);

  // Support Donations Records State
  const [donations, setDonations] = useState<SupportDonationRecord[]>([]);
  const [loadingDonations, setLoadingDonations] = useState(false);

  const buildMasterPayPalHeaders = async (includeJson = false): Promise<Record<string, string>> => {
    const masterToken = getMasterAuthToken();
    const fbHeaders = await getFirebaseIdTokenHeader().catch(() => ({} as Record<string, string>));
    return {
      ...(includeJson ? { 'Content-Type': 'application/json' } : {}),
      ...fbHeaders,
      ...(masterToken ? { Authorization: `Bearer ${masterToken}` } : {}),
    };
  };

  const paypalViewModeRef = React.useRef<'sandbox' | 'live'>(paypalConfig.mode);
  paypalViewModeRef.current = paypalConfig.mode;

  const loadPayPalConfig = async (
    preserveViewMode?: 'sandbox' | 'live'
  ): Promise<{
    ok: boolean;
    isAdminView: boolean;
    activeMode: 'sandbox' | 'live';
    liveHasSecret: boolean;
    sandboxHasSecret: boolean;
  } | null> => {
    try {
      const headers = await buildMasterPayPalHeaders(false);
      const [res, firestoreGw] = await Promise.all([
        fetch('/api/paypal/config', {
          cache: 'no-store',
          headers,
        }),
        fetchFirestorePayPalGatewayDoc(true).catch(() => null),
      ]);
      const data = await res.json().catch(() => ({}));
      if (res.ok && data.success) {
        const serverActiveMode: 'sandbox' | 'live' = data.mode === 'sandbox' ? 'sandbox' : 'live';
        const isAdminView = data.isAdminView !== false && Boolean(data.liveSummary || data.sandboxSummary);
        const viewMode: 'sandbox' | 'live' = preserveViewMode || serverActiveMode;
        const summary = viewMode === 'live' ? data.liveSummary : data.sandboxSummary;
        const fsProfile = viewMode === 'live' ? firestoreGw?.live : firestoreGw?.sandbox;

        let computedHasSecret = false;
        setPaypalConfig((prev) => {
          const prevSummary = viewMode === 'live' ? prev.liveSummary : prev.sandboxSummary;
          const hasSecret =
            viewMode === serverActiveMode
              ? Boolean(data.hasSecret)
              : isAdminView
              ? Boolean(summary?.hasSecret)
              : Boolean(prevSummary?.hasSecret);
          computedHasSecret = hasSecret;

          const resolvedClientId =
            (viewMode === serverActiveMode ? data.clientId : summary?.clientId) ||
            fsProfile?.clientId ||
            (viewMode === firestoreGw?.mode ? firestoreGw?.clientId : '') ||
            (!isAdminView ? prevSummary?.clientId || '' : '');
          const resolvedBusinessEmail =
            (viewMode === serverActiveMode ? data.businessEmail : summary?.businessEmail) ||
            fsProfile?.businessEmail ||
            (viewMode === firestoreGw?.mode ? firestoreGw?.businessEmail : '') ||
            (!isAdminView ? prevSummary?.businessEmail || '' : '');
          const resolvedWebhookId =
            (viewMode === serverActiveMode ? data.webhookId : summary?.webhookId) ||
            fsProfile?.webhookId ||
            (viewMode === firestoreGw?.mode ? firestoreGw?.webhookId : '') ||
            (!isAdminView ? prevSummary?.webhookId || '' : '');

          return {
            ...prev,
            clientId: resolvedClientId,
            businessEmail: resolvedBusinessEmail,
            webhookId: resolvedWebhookId,
            webhookConfigured: Boolean(resolvedWebhookId),
            recommendedWebhookUrl: data.recommendedWebhookUrl || prev.recommendedWebhookUrl || '',
            apiEndpoint:
              viewMode === 'live' ? 'https://api-m.paypal.com' : 'https://api-m.sandbox.paypal.com',
            mode: viewMode,
            activeMode: serverActiveMode,
            isConnected:
              viewMode === serverActiveMode
                ? Boolean(data.isConnected && hasSecret)
                : isAdminView
                ? Boolean(summary?.isConnected && hasSecret)
                : Boolean(prevSummary?.isConnected && hasSecret),
            sandboxPaypalTested: Boolean(data.sandboxPaypalTested || firestoreGw?.sandboxPaypalTested || prev.sandboxPaypalTested),
            sandboxCardTested: Boolean(data.sandboxCardTested || firestoreGw?.sandboxCardTested || prev.sandboxCardTested),
            livePaypalTested: Boolean(data.livePaypalTested || firestoreGw?.livePaypalTested || prev.livePaypalTested),
            liveCardTested: Boolean(data.liveCardTested || firestoreGw?.liveCardTested || prev.liveCardTested),
            liveVerified: Boolean(data.liveVerified || (data.livePaypalTested && data.liveCardTested) || prev.liveVerified),
            liveVerifiedAt: data.liveVerifiedAt || firestoreGw?.liveVerifiedAt || prev.liveVerifiedAt || null,
            lastTestedAt: data.lastTestedAt || firestoreGw?.lastTestedAt || prev.lastTestedAt,
            lastTestReport: Array.isArray(data.lastTestReport) ? data.lastTestReport : prev.lastTestReport,
            lastLiveTestReport: Array.isArray(data.lastLiveTestReport)
              ? data.lastLiveTestReport
              : prev.lastLiveTestReport,
            recentWebhookEventsCount: Number(data.recentWebhookEventsCount ?? prev.recentWebhookEventsCount ?? 0),
            hasSecret,
            secretMasked:
              viewMode === serverActiveMode
                ? data.secretMasked || prev.secretMasked || ''
                : isAdminView
                ? summary?.secretMasked || ''
                : prevSummary?.secretMasked || '',
            hasSandboxPassword: isAdminView ? Boolean(data.hasSandboxPassword) : prev.hasSandboxPassword,
            sandboxPasswordMasked: isAdminView ? data.sandboxPasswordMasked || '' : prev.sandboxPasswordMasked,
            secretSource:
              viewMode === serverActiveMode
                ? data.secretSource || prev.secretSource || 'none'
                : isAdminView
                ? summary?.secretSource || 'none'
                : prevSummary?.secretSource || 'none',
            persistentVaultActive: isAdminView ? Boolean(data.persistentVaultActive) : prev.persistentVaultActive,
            detectedEnvVars: Array.isArray(data.detectedEnvVars) ? data.detectedEnvVars : prev.detectedEnvVars,
            vaultDecryptionWarning: isAdminView ? Boolean(data.vaultDecryptionWarning) : prev.vaultDecryptionWarning,
            sandboxSummary: data.sandboxSummary || prev.sandboxSummary,
            liveSummary: data.liveSummary || prev.liveSummary,
          };
        });

        const liveHasSecret = isAdminView
          ? Boolean(data.liveSummary?.hasSecret)
          : serverActiveMode === 'live'
          ? Boolean(data.hasSecret)
          : computedHasSecret;
        const sandboxHasSecret = isAdminView
          ? Boolean(data.sandboxSummary?.hasSecret)
          : serverActiveMode === 'sandbox'
          ? Boolean(data.hasSecret)
          : computedHasSecret;

        return {
          ok: true,
          isAdminView,
          activeMode: serverActiveMode,
          liveHasSecret,
          sandboxHasSecret,
        };
      }
      return null;
    } catch (err) {
      console.error('Failed to load PayPal config:', err);
      return null;
    }
  };

  const handleSwitchPayPalModeView = (targetMode: 'sandbox' | 'live') => {
    setNewApiSecretInput('');
    setPaypalConfig((prev) => {
      const summary = targetMode === 'live' ? prev.liveSummary : prev.sandboxSummary;
      const updatedCurrentSummary = {
        clientId: prev.clientId,
        businessEmail: prev.businessEmail,
        webhookId: prev.webhookId,
        hasSecret: prev.hasSecret,
        secretMasked: prev.secretMasked,
        secretSource: prev.secretSource,
        isConnected: prev.isConnected,
        lastTestedAt: prev.lastTestedAt || null,
      };
      return {
        ...prev,
        mode: targetMode,
        apiEndpoint:
          targetMode === 'live' ? 'https://api-m.paypal.com' : 'https://api-m.sandbox.paypal.com',
        sandboxSummary: prev.mode === 'sandbox' ? updatedCurrentSummary : prev.sandboxSummary,
        liveSummary: prev.mode === 'live' ? updatedCurrentSummary : prev.liveSummary,
        clientId: summary?.clientId ?? '',
        businessEmail: summary?.businessEmail ?? '',
        webhookId: summary?.webhookId ?? '',
        webhookConfigured: Boolean(summary?.webhookId),
        hasSecret: Boolean(summary?.hasSecret),
        secretMasked: summary?.secretMasked || '',
        secretSource: summary?.secretSource || 'none',
        isConnected: Boolean(summary?.isConnected && summary?.hasSecret),
      };
    });
  };

  const loadDonations = async () => {
    try {
      setLoadingDonations(true);
      const headers = await buildMasterPayPalHeaders(false);
      const res = await fetch('/api/paypal/donations', {
        headers,
      });
      const data = await res.json().catch(() => ({}));
      if (data.success && Array.isArray(data.donations)) {
        setDonations(data.donations);
      }
    } catch (err) {
      console.error('Failed to load donations:', err);
    } finally {
      setLoadingDonations(false);
    }
  };

  useEffect(() => {
    loadPayPalConfig();
    loadDonations();
    const unsubAuth = onAuthStateChanged(auth, (fbUser) => {
      if (fbUser) {
        loadPayPalConfig(paypalViewModeRef.current);
      }
    });
    const handlePayPalUpdated = () => {
      loadPayPalConfig(paypalViewModeRef.current);
    };
    window.addEventListener('paypal-config-updated', handlePayPalUpdated);
    return () => {
      unsubAuth();
      window.removeEventListener('paypal-config-updated', handlePayPalUpdated);
    };
  }, []);

  const handleTestPayPalConnection = async () => {
    if (!paypalConfig.clientId.trim()) {
      onShowToast('يرجى إدخال مفتاح API (PayPal Client ID) لإجراء الاختبار', 'error');
      return;
    }

    setIsTestingPayPal(true);
    try {
      const headers = await buildMasterPayPalHeaders(true);
      const res = await fetch('/api/paypal/test-connection', {
        method: 'POST',
        headers,
        body: JSON.stringify({
          clientId: paypalConfig.clientId,
          clientSecret: newApiSecretInput.trim() || undefined,
          businessEmail: paypalConfig.businessEmail,
          mode: paypalConfig.mode,
        }),
      });
      const data = await res.json().catch(() => ({}));
      setIsTestingPayPal(false);
      if (data.success && data.isConnected) {
        await writePayPalGatewayMetadataToFirestoreAndVerify(
          {
            mode: paypalConfig.activeMode,
            clientId: paypalConfig.clientId.trim(),
            businessEmail: paypalConfig.businessEmail.trim(),
            isConnected: true,
            sandboxPaypalTested: paypalConfig.sandboxPaypalTested,
            sandboxCardTested: paypalConfig.sandboxCardTested,
            lastTestedAt: data.lastTestedAt || new Date().toISOString(),
          },
          'الإدارة العامة للمنصة'
        ).catch(() => ({ ok: false }));
        await loadPayPalConfig(paypalConfig.mode);
        window.dispatchEvent(new CustomEvent('paypal-config-updated'));
        onShowToast(data.message, 'success');
      } else {
        setPaypalConfig((prev) => ({
          ...prev,
          isConnected: false,
        }));
        onShowToast(data.message || 'فشل الاتصال بـ PayPal', 'error');
      }
    } catch {
      setIsTestingPayPal(false);
      onShowToast('حدث خطأ في الاتصال بالخادم', 'error');
    }
  };

  const handleRunSandboxVerificationSuite = async () => {
    setIsTestingSandboxFlows(true);
    try {
      const headers = await buildMasterPayPalHeaders(true);
      const sandboxPayload =
        paypalConfig.mode === 'sandbox'
          ? {
              clientId: paypalConfig.clientId.trim() || undefined,
              clientSecret: newApiSecretInput.trim() || undefined,
              businessEmail: paypalConfig.businessEmail.trim() || undefined,
            }
          : {};
      const res = await fetch('/api/paypal/test-sandbox-flows', {
        method: 'POST',
        headers,
        body: JSON.stringify(sandboxPayload),
      });
      const data = await res.json().catch(() => ({}));
      setIsTestingSandboxFlows(false);
      if (data.success) {
        await writePayPalGatewayMetadataToFirestoreAndVerify(
          {
            mode: paypalConfig.activeMode,
            clientId: paypalConfig.clientId.trim(),
            businessEmail: paypalConfig.businessEmail.trim(),
            isConnected: Boolean(data.isConnected),
            sandboxPaypalTested: true,
            sandboxCardTested: true,
            lastTestedAt: data.lastTestedAt || new Date().toISOString(),
          },
          'الإدارة العامة للمنصة'
        ).catch(() => ({ ok: false }));
        await loadPayPalConfig(paypalConfig.mode);
        window.dispatchEvent(new CustomEvent('paypal-config-updated'));
        onShowToast(data.message, 'success');
      } else {
        setPaypalConfig((prev) => ({
          ...prev,
          isConnected: Boolean(data.isConnected),
          sandboxPaypalTested: Boolean(data.sandboxPaypalTested),
          sandboxCardTested: Boolean(data.sandboxCardTested),
          lastTestedAt: data.lastTestedAt || prev.lastTestedAt,
          lastTestReport: Array.isArray(data.report) ? data.report : prev.lastTestReport,
        }));
        onShowToast(data.message || 'فشل أحد اختبارات التحقق في بيئة Sandbox', 'error');
      }
    } catch {
      setIsTestingSandboxFlows(false);
      onShowToast('تعذر تشغيل اختبارات التحقق في الخادم', 'error');
    }
  };

  const handleRunLiveVerificationSuite = async () => {
    setIsTestingLiveReadiness(true);
    try {
      const headers = await buildMasterPayPalHeaders(true);
      const livePayload =
        paypalConfig.mode === 'live'
          ? {
              clientId: paypalConfig.clientId.trim() || undefined,
              clientSecret: newApiSecretInput.trim() || undefined,
              businessEmail: paypalConfig.businessEmail.trim() || undefined,
            }
          : {};
      const res = await fetch('/api/paypal/verify-live-readiness', {
        method: 'POST',
        headers,
        body: JSON.stringify(livePayload),
      });
      const data = await res.json().catch(() => ({}));
      setIsTestingLiveReadiness(false);
      if (data.success) {
        await writePayPalGatewayMetadataToFirestoreAndVerify(
          {
            mode: 'live',
            clientId: paypalConfig.clientId.trim(),
            businessEmail: paypalConfig.businessEmail.trim(),
            webhookId: paypalConfig.webhookId.trim(),
            isConnected: true,
            livePaypalTested: true,
            liveCardTested: true,
            liveVerifiedAt: data.liveVerifiedAt || new Date().toISOString(),
            lastTestedAt: data.liveVerifiedAt || new Date().toISOString(),
          },
          'الإدارة العامة للمنصة'
        ).catch(() => ({ ok: false }));
        await loadPayPalConfig('live');
        window.dispatchEvent(new CustomEvent('paypal-config-updated'));
        onShowToast(data.message || 'نجحت جميع فحوصات الدفع الحقيقي (LIVE) بنجاح!', 'success');
      } else {
        setPaypalConfig((prev) => ({
          ...prev,
          lastLiveTestReport: Array.isArray(data.report) ? data.report : prev.lastLiveTestReport,
        }));
        onShowToast(data.message || 'فشل أحد اختبارات جاهزية الوضع الحقيقي (LIVE)', 'error');
      }
    } catch {
      setIsTestingLiveReadiness(false);
      onShowToast('تعذر الاتصال بالخادم لتشغيل فحص جاهزية LIVE', 'error');
    }
  };

  const handleRegisterPayPalWebhook = async () => {
    setIsRegisteringWebhook(true);
    try {
      const headers = await buildMasterPayPalHeaders(true);
      const res = await fetch('/api/paypal/register-webhook', {
        method: 'POST',
        headers,
        body: JSON.stringify({
          mode: paypalConfig.mode,
          webhookUrl: paypalConfig.recommendedWebhookUrl || undefined,
        }),
      });
      const data = await res.json().catch(() => ({}));
      setIsRegisteringWebhook(false);
      if (res.ok && data.success && data.webhookId) {
        await writePayPalGatewayMetadataToFirestoreAndVerify(
          {
            mode: paypalConfig.activeMode,
            clientId: paypalConfig.clientId.trim(),
            businessEmail: paypalConfig.businessEmail.trim(),
            webhookId: data.webhookId,
            isConnected: paypalConfig.isConnected,
            livePaypalTested: paypalConfig.livePaypalTested,
            liveCardTested: paypalConfig.liveCardTested,
            liveVerifiedAt: paypalConfig.liveVerifiedAt,
          },
          'الإدارة العامة للمنصة'
        ).catch(() => ({ ok: false }));
        await loadPayPalConfig(paypalConfig.mode);
        window.dispatchEvent(new CustomEvent('paypal-config-updated'));
        onShowToast(data.message || 'تم تسجيل وربط PayPal Webhook بنجاح.', 'success');
      } else {
        onShowToast(data.message || 'تعذر تسجيل Webhook تلقائياً — يمكنك إدخال Webhook ID يدوياً وحفظه.', 'error');
      }
    } catch {
      setIsRegisteringWebhook(false);
      onShowToast('تعذر الاتصال بالخادم لتسجيل PayPal Webhook.', 'error');
    }
  };

  const persistPayPalConfigToServer = async (silentOnSuccess = false): Promise<{ ok: boolean; message?: string }> => {
    const targetMode: 'sandbox' | 'live' = paypalConfig.mode;
    const submittedSecret = newApiSecretInput.trim();
    if (!paypalConfig.clientId.trim()) {
      const msg = 'يرجى إدخال مفتاح API (PayPal Client ID)';
      onShowToast(msg, 'error');
      return { ok: false, message: msg };
    }

    setIsSavingPayPal(true);
    try {
      const headers = await buildMasterPayPalHeaders(true);
      const res = await fetch('/api/paypal/config', {
        method: 'POST',
        headers,
        body: JSON.stringify({
          clientId: paypalConfig.clientId.trim(),
          clientSecret: submittedSecret || undefined,
          businessEmail: paypalConfig.businessEmail.trim(),
          webhookId: paypalConfig.webhookId.trim(),
          sandboxAccountPassword: newSandboxPasswordInput.trim() || undefined,
          mode: targetMode,
          profileMode: targetMode,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.success || data.storageVerified === false) {
        const errMsg =
          data.message ||
          (res.status === 401 || res.status === 403
            ? 'هذه العملية محصورة بمدير المنصة الرئيسي (Super Admin) فقط. يرجى إعادة تسجيل الدخول.'
            : 'فشل حفظ إعدادات PayPal بشكل دائم في الخادم.');
        onShowToast(errMsg, 'error');
        return { ok: false, message: errMsg };
      }

      const resolvedSavedMode: 'sandbox' | 'live' = data.mode === 'sandbox' ? 'sandbox' : 'live';
      const readback = await loadPayPalConfig(targetMode);
      const targetConfirmedHasSecret =
        targetMode === 'live'
          ? Boolean(data.liveSummary?.hasSecret ?? readback?.liveHasSecret)
          : Boolean(data.sandboxSummary?.hasSecret ?? readback?.sandboxHasSecret);

      if (submittedSecret && !targetConfirmedHasSecret) {
        const errMsg =
          'تعذر تأكيد استرجاع المفتاح السري من خزنة الخادم بعد الحفظ. لم يتم اعتماد الحفظ — يرجى المحاولة مجدداً.';
        onShowToast(errMsg, 'error');
        return { ok: false, message: errMsg };
      }

      setNewApiSecretInput('');
      setNewSandboxPasswordInput('');
      const fsSync = await writePayPalGatewayMetadataToFirestoreAndVerify(
        {
          mode: resolvedSavedMode,
          clientId: data.clientId || paypalConfig.clientId.trim(),
          businessEmail: data.businessEmail ?? paypalConfig.businessEmail.trim(),
          webhookId: data.webhookId ?? paypalConfig.webhookId.trim(),
          isConnected: Boolean(data.isConnected),
          sandboxPaypalTested: Boolean(data.sandboxPaypalTested),
          sandboxCardTested: Boolean(data.sandboxCardTested),
          livePaypalTested: Boolean(data.livePaypalTested),
          liveCardTested: Boolean(data.liveCardTested),
          liveVerifiedAt: data.liveVerifiedAt || paypalConfig.liveVerifiedAt || null,
          lastTestedAt: new Date().toISOString(),
          sandbox: data.sandboxSummary
            ? {
                clientId: data.sandboxSummary.clientId || '',
                businessEmail: data.sandboxSummary.businessEmail || '',
                webhookId: data.sandboxSummary.webhookId || '',
                isConnected: Boolean(data.sandboxSummary.isConnected),
                lastTestedAt: data.sandboxSummary.lastTestedAt || null,
              }
            : undefined,
          live: data.liveSummary
            ? {
                clientId: data.liveSummary.clientId || '',
                businessEmail: data.liveSummary.businessEmail || '',
                webhookId: data.liveSummary.webhookId || '',
                isConnected: Boolean(data.liveSummary.isConnected),
                lastTestedAt: data.liveSummary.lastTestedAt || null,
              }
            : undefined,
        },
        'الإدارة العامة للمنصة'
      ).catch(() => ({ ok: false }));

      await syncPlatformSupportSettingsFromBackend(true).catch(() => {});
      setSettings((prev) => ({
        ...prev,
        paypal: {
          ...prev.paypal,
          clientId: data.clientId || prev.paypal.clientId,
          email: data.businessEmail ?? prev.paypal.email,
          mode: resolvedSavedMode,
          isConnected: Boolean(data.isConnected),
        },
      }));
      window.dispatchEvent(new CustomEvent('paypal-config-updated'));
      if (!silentOnSuccess) {
        const syncedToFirebase = Boolean(data.firebaseSynced || fsSync.ok);
        onShowToast(
          (data.message || 'تم حفظ وتأكيد بيانات اعتماد PayPal بشكل دائم وآمن في خزنة الخادم') +
            (syncedToFirebase ? ' (تمت المزامنة والتحقق الدائم مع Firebase)' : ''),
          data.oauthVerified === false ? 'error' : 'success'
        );
      }
      return { ok: true, message: data.message };
    } catch {
      const msg = 'حدث خطأ أثناء حفظ إعدادات PayPal';
      onShowToast(msg, 'error');
      return { ok: false, message: msg };
    } finally {
      setIsSavingPayPal(false);
    }
  };

  const handleSavePayPalConfig = async () => {
    await persistPayPalConfigToServer(false);
  };

  useEffect(() => {
    let active = true;
    syncPlatformSupportSettingsFromBackend(true)
      .then((synced) => {
        if (active && !hasUnsavedChangesRef.current) {
          setSettings(synced);
        }
      })
      .catch(() => {});

    // Listen to external updates only when admin is not actively editing unsaved changes
    const handleUpdate = (e: any) => {
      if (!hasUnsavedChangesRef.current) {
        setSettings(e?.detail || getPlatformSupportSettings());
      }
    };
    window.addEventListener('platform-support-settings-updated', handleUpdate);
    return () => {
      active = false;
      window.removeEventListener('platform-support-settings-updated', handleUpdate);
    };
  }, []);

  const markChanged = () => {
    hasUnsavedChangesRef.current = true;
    setHasUnsavedChanges(true);
    setSaveSuccessMessage(null);
    setSaveErrorMessage(null);
  };

  // Cash Plus QR Code upload handler
  const handleQrImageUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;

    if (file.size > MAX_RAW_IMAGE_INPUT_BYTES) {
      setQrUploadError(OVERSIZED_IMAGE_ERROR_MESSAGE);
      e.target.value = '';
      return;
    }

    const validMimes = ['image/jpeg', 'image/png', 'image/webp', 'image/jpg'];
    if (!validMimes.includes(file.type.toLowerCase()) && !/\.(png|jpe?g|webp)$/i.test(file.name)) {
      setQrUploadError('يرجى اختيار صورة صحيحة لرمز QR بصيغة (PNG, JPG, JPEG, WEBP).');
      e.target.value = '';
      return;
    }

    setIsUploadingQr(true);
    setQrUploadError(null);

    try {
      const optimized = await optimizeImageToWebP(file, {
        category: 'qr',
        fileName: file.name || 'qr-code.webp',
        includeDataUrl: true,
      });

      let finalUrl = '';
      try {
        finalUrl = await ensurePermanentImageUrl(optimized.file, {
          category: 'qr',
          fileName: optimized.fileName,
          contentType: 'image/webp',
        });
      } catch (uploadErr) {
        if (isOversizedImageError(uploadErr)) {
          throw uploadErr;
        }
        finalUrl = optimized.dataUrl || '';
      }

      if (!finalUrl) {
        throw new Error('تعذر معالجة صورة رمز QR. يرجى المحاولة بصورة أخرى.');
      }

      setSettings(prev => ({
        ...prev,
        cashPlus: {
          ...prev.cashPlus,
          qrCodeUrl: finalUrl,
          qrCodeFileName: optimized.fileName,
        }
      }));
      markChanged();
      onShowToast('تم رفع صورة رمز QR Code بصيغة WebP بنجاح. انقر على «حفظ التعديلات» لحفظها بشكل دائم.', 'success');
    } catch (err: any) {
      setQrUploadError(
        isOversizedImageError(err)
          ? OVERSIZED_IMAGE_ERROR_MESSAGE
          : err?.message || 'تعذر معالجة صورة رمز QR. يرجى المحاولة بصورة أخرى.'
      );
    } finally {
      setIsUploadingQr(false);
      e.target.value = '';
    }
  };

  // Cash Plus QR Code delete handler
  const handleDeleteQrImage = () => {
    if (window.confirm('هل أنت متأكد من رغبتك في حذف صورة رمز QR Code الخاص بكاش بليس؟')) {
      setSettings(prev => ({
        ...prev,
        cashPlus: {
          ...prev.cashPlus,
          qrCodeUrl: '',
          qrCodeFileName: '',
        }
      }));
      markChanged();
      onShowToast('تم حذف صورة رمز QR بنجاح.', 'info');
    }
  };

  // ==================== PAYMENT CONFIRMATION PAGE HANDLERS ====================
  const confirmationDraft: PaymentConfirmationPageSettings = normalizeConfirmationPageSettings(
    settings.confirmationPage || DEFAULT_PAYMENT_CONFIRMATION_PAGE_SETTINGS
  );
  const confirmationPageUrl = getPaymentConfirmationPageUrl();

  const updateConfirmationDraft = (patch: Partial<PaymentConfirmationPageSettings>) => {
    setSettings((prev) => ({
      ...prev,
      confirmationPage: {
        ...normalizeConfirmationPageSettings(prev.confirmationPage),
        ...patch,
      },
    }));
    markChanged();
  };

  const handleCopyConfirmationUrl = async () => {
    try {
      await navigator.clipboard.writeText(confirmationPageUrl);
      setCopiedConfirmationUrl(true);
      onShowToast('تم نسخ رابط صفحة تأكيد الدفع لاستخدامه في إعدادات PayPal بنجاح.', 'success');
      window.setTimeout(() => setCopiedConfirmationUrl(false), 2500);
    } catch {
      onShowToast('تعذر النسخ التلقائي، يرجى تحديد الرابط ونسخه يدوياً.', 'info');
    }
  };

  const handleConfirmationLogoUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    if (file.size > MAX_RAW_IMAGE_INPUT_BYTES) {
      setConfirmationLogoError(OVERSIZED_IMAGE_ERROR_MESSAGE);
      e.target.value = '';
      return;
    }
    const validMimes = ['image/jpeg', 'image/png', 'image/webp', 'image/jpg'];
    if (!validMimes.includes(file.type.toLowerCase()) && !/\.(png|jpe?g|webp)$/i.test(file.name)) {
      setConfirmationLogoError('يرجى اختيار صورة صالحة للشعار بصيغة (PNG, JPG, JPEG, WEBP).');
      e.target.value = '';
      return;
    }
    setIsUploadingConfirmationLogo(true);
    setConfirmationLogoError(null);
    try {
      const optimized = await optimizeImageToWebP(file, {
        category: 'logo',
        fileName: file.name || 'confirmation-logo.webp',
        includeDataUrl: true,
      });
      let finalUrl = '';
      try {
        finalUrl = await ensurePermanentImageUrl(optimized.file, {
          category: 'logo',
          fileName: optimized.fileName,
          contentType: 'image/webp',
        });
      } catch (uploadErr) {
        if (isOversizedImageError(uploadErr)) throw uploadErr;
        finalUrl = optimized.dataUrl || '';
      }
      if (!finalUrl) {
        throw new Error('تعذر رفع أو معالجة صورة الشعار. يرجى المحاولة بصورة أخرى.');
      }
      updateConfirmationDraft({ logoUrl: finalUrl });
      onShowToast('تم رفع شعار صفحة تأكيد الدفع بنجاح. اضغط «حفظ التعديلات» لتثبيته.', 'success');
    } catch (err: any) {
      setConfirmationLogoError(
        isOversizedImageError(err)
          ? OVERSIZED_IMAGE_ERROR_MESSAGE
          : err?.message || 'تعذر معالجة صورة الشعار، يرجى المحاولة مجدداً.'
      );
    } finally {
      setIsUploadingConfirmationLogo(false);
      e.target.value = '';
    }
  };

  const handleResetConfirmationDefaults = () => {
    setSettings((prev) => ({
      ...prev,
      confirmationPage: {
        ...DEFAULT_PAYMENT_CONFIRMATION_PAGE_SETTINGS,
        enabled: prev.confirmationPage?.enabled ?? true,
      },
    }));
    markChanged();
    onShowToast('تمت استعادة النصوص والألوان الافتراضية لصفحة التأكيد. اضغط «حفظ التعديلات» لتثبيتها.', 'info');
  };

  // Helper to validate and normalize URL
  const sanitizeAndValidateUrl = (url: string): { isValid: boolean; formattedUrl: string; error?: string } => {
    const trimmed = url.trim();
    if (!trimmed) {
      return { isValid: false, formattedUrl: '', error: 'رابط الدفع لا يمكن أن يكون فارغاً' };
    }
    
    let formatted = trimmed;
    // Auto-prepend https:// if missing
    if (!/^https?:\/\//i.test(formatted)) {
      formatted = `https://${formatted}`;
    }
    
    try {
      const parsed = new URL(formatted);
      if (!['http:', 'https:'].includes(parsed.protocol)) {
        return { isValid: false, formattedUrl: '', error: 'يجب أن يبدأ الرابط بـ https:// أو http://' };
      }
      if (!parsed.hostname || !parsed.hostname.includes('.')) {
        return { isValid: false, formattedUrl: '', error: 'رابط الدفع غير صالح (اسم النطاق غير مكتمل مثل: paypal.me)' };
      }
      return { isValid: true, formattedUrl: formatted };
    } catch {
      return { isValid: false, formattedUrl: '', error: 'صيغة الرابط غير صحيحة، يرجى كتابة رابط صالح (مثال: https://paypal.me/yourname)' };
    }
  };

  // ==================== AMOUNTS HANDLERS ====================

  const handleAddAmount = (e: React.FormEvent) => {
    e.preventDefault();
    const val = parseFloat(newAmountInput);
    if (isNaN(val) || val <= 0) {
      onShowToast('يرجى إدخال مبلغ صحيح أكبر من الصفر', 'error');
      return;
    }

    const currentList = activeCurrencyTab === 'MAD' ? [...settings.presetAmountsMad] : [...settings.presetAmountsUsd];
    if (currentList.includes(val)) {
      onShowToast('هذا المبلغ موجود مسبقاً في القائمة', 'info');
      return;
    }

    const updatedList = [...currentList, val];
    if (activeCurrencyTab === 'MAD') {
      setSettings(prev => ({ ...prev, presetAmountsMad: updatedList }));
    } else {
      setSettings(prev => ({ ...prev, presetAmountsUsd: updatedList }));
    }

    setNewAmountInput('');
    markChanged();
    onShowToast(`تمت إضافة المبلغ (${val} ${activeCurrencyTab}) إلى قائمة الدعم`, 'success');
  };

  const handleRemoveAmount = (amount: number, curr: 'MAD' | 'USD') => {
    if (curr === 'MAD') {
      const filtered = settings.presetAmountsMad.filter(a => a !== amount);
      if (filtered.length === 0) {
        onShowToast('يجب الاحتفاظ بمبلغ واحد على الأقل في القائمة', 'error');
        return;
      }
      setSettings(prev => ({ ...prev, presetAmountsMad: filtered }));
    } else {
      const filtered = settings.presetAmountsUsd.filter(a => a !== amount);
      if (filtered.length === 0) {
        onShowToast('يجب الاحتفاظ بمبلغ واحد على الأقل في القائمة', 'error');
        return;
      }
      setSettings(prev => ({ ...prev, presetAmountsUsd: filtered }));
    }
    markChanged();
    onShowToast(`تم حذف المبلغ ${amount} ${curr}`, 'info');
  };

  const handleStartEditAmount = (index: number, curr: 'MAD' | 'USD') => {
    const list = curr === 'MAD' ? settings.presetAmountsMad : settings.presetAmountsUsd;
    setEditingAmountIndex({ currency: curr, index });
    setEditingAmountValue(list[index].toString());
  };

  const handleSaveEditAmount = () => {
    if (!editingAmountIndex) return;
    const val = parseFloat(editingAmountValue);
    if (isNaN(val) || val <= 0) {
      onShowToast('يرجى إدخال مبلغ صحيح', 'error');
      return;
    }

    const { currency, index } = editingAmountIndex;
    if (currency === 'MAD') {
      const next = [...settings.presetAmountsMad];
      next[index] = val;
      setSettings(prev => ({ ...prev, presetAmountsMad: next }));
    } else {
      const next = [...settings.presetAmountsUsd];
      next[index] = val;
      setSettings(prev => ({ ...prev, presetAmountsUsd: next }));
    }

    setEditingAmountIndex(null);
    setEditingAmountValue('');
    markChanged();
    onShowToast('تم تحديث المبلغ بنجاح', 'success');
  };

  const handleMoveAmount = (index: number, direction: 'up' | 'down', curr: 'MAD' | 'USD') => {
    const list = curr === 'MAD' ? [...settings.presetAmountsMad] : [...settings.presetAmountsUsd];
    const targetIndex = direction === 'up' ? index - 1 : index + 1;
    if (targetIndex < 0 || targetIndex >= list.length) return;

    const temp = list[index];
    list[index] = list[targetIndex];
    list[targetIndex] = temp;

    if (curr === 'MAD') {
      setSettings(prev => ({ ...prev, presetAmountsMad: list }));
    } else {
      setSettings(prev => ({ ...prev, presetAmountsUsd: list }));
    }
    markChanged();
  };

  const handleSortAmountsAscending = (curr: 'MAD' | 'USD') => {
    if (curr === 'MAD') {
      const sorted = [...settings.presetAmountsMad].sort((a, b) => a - b);
      setSettings(prev => ({ ...prev, presetAmountsMad: sorted }));
    } else {
      const sorted = [...settings.presetAmountsUsd].sort((a, b) => a - b);
      setSettings(prev => ({ ...prev, presetAmountsUsd: sorted }));
    }
    markChanged();
    onShowToast('تم ترتيب المبالغ تصاعدياً', 'success');
  };

  const handleResetAmountsToDefault = (curr: 'MAD' | 'USD') => {
    if (curr === 'MAD') {
      setSettings(prev => ({ ...prev, presetAmountsMad: [...defaultPlatformSupportSettings.presetAmountsMad] }));
    } else {
      setSettings(prev => ({ ...prev, presetAmountsUsd: [...defaultPlatformSupportSettings.presetAmountsUsd] }));
    }
    markChanged();
    onShowToast('تم استعادة المبالغ الافتراضية بنجاح', 'info');
  };

  // ==================== CUSTOM PAYMENT METHODS HANDLERS ====================

  const handleOpenAddCustomMethod = () => {
    setEditingCustomMethodId(null);
    setUrlValidationError(null);
    setCustomMethodForm({
      name: '',
      enabled: true,
      type: 'link',
      paymentUrl: '',
      accountName: '',
      accountNumber: '',
      instructions: '',
      requiresReceipt: false,
      countriesMode: 'all',
      allowedCountries: ['المغرب'],
    });
    setShowAddCustomModal(true);
  };

  const handleOpenEditCustomMethod = (method: CustomSupportPaymentMethod) => {
    setEditingCustomMethodId(method.id);
    setUrlValidationError(null);
    setCustomMethodForm({
      name: method.name,
      enabled: method.enabled,
      type: method.type,
      paymentUrl: method.paymentUrl || '',
      accountName: method.accountName || '',
      accountNumber: method.accountNumber || '',
      instructions: method.instructions || '',
      requiresReceipt: method.requiresReceipt ?? false,
      countriesMode: method.countriesMode || 'all',
      allowedCountries: Array.isArray(method.allowedCountries) ? method.allowedCountries : ['المغرب'],
    });
    setShowAddCustomModal(true);
  };

  const handleSaveCustomMethod = async (e: React.FormEvent) => {
    e.preventDefault();
    setUrlValidationError(null);

    const trimmedName = customMethodForm.name.trim();
    if (!trimmedName) {
      onShowToast('يرجى إدخال اسم طريقة الدفع', 'error');
      return;
    }

    // Validate paymentUrl if provided or if method type is 'link'
    let finalPaymentUrl = customMethodForm.paymentUrl?.trim() || '';
    if (customMethodForm.type === 'link' || finalPaymentUrl) {
      if (!finalPaymentUrl) {
        const err = 'يرجى إدخال رابط الدفع المخصص (مثل رابط PayPal أو Stripe)';
        setUrlValidationError(err);
        onShowToast(err, 'error');
        return;
      }
      const validation = sanitizeAndValidateUrl(finalPaymentUrl);
      if (!validation.isValid) {
        setUrlValidationError(validation.error || 'رابط الدفع غير صالح');
        onShowToast(validation.error || 'يرجى إدخال رابط دفع صالح', 'error');
        return;
      }
      finalPaymentUrl = validation.formattedUrl;
    }

    const payload: Omit<CustomSupportPaymentMethod, 'id'> = {
      ...customMethodForm,
      name: trimmedName,
      paymentUrl: finalPaymentUrl || undefined,
    };

    let updatedSettings: PlatformSupportSettings;
    if (editingCustomMethodId) {
      const nextCustomMethods = settings.customMethods.map(m =>
        m.id === editingCustomMethodId ? { ...m, ...payload } : m
      );
      updatedSettings = {
        ...settings,
        customMethods: nextCustomMethods,
      };
    } else {
      const newMethod: CustomSupportPaymentMethod = {
        id: `cpm_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`,
        ...payload
      };
      updatedSettings = {
        ...settings,
        customMethods: [...settings.customMethods, newMethod],
      };
    }

    setIsSaving(true);
    setSaveErrorMessage(null);
    try {
      const res = await savePlatformSupportSettingsPermanent(updatedSettings, 'الإدارة العامة للمنصة');
      if (!res.ok) {
        setRequiresFirebaseAuthPrompt(Boolean(res.requiresFirebaseAuth));
        const errMsg = res.error || 'تعذر حفظ طريقة الدفع في Firebase Firestore.';
        setSaveErrorMessage(errMsg);
        onShowToast(errMsg, 'error');
        return;
      }
      hasUnsavedChangesRef.current = false;
      setHasUnsavedChanges(false);
      setRequiresFirebaseAuthPrompt(false);
      setSettings(res.settings);
      setShowAddCustomModal(false);
      onShowToast(
        editingCustomMethodId
          ? 'تم تعديل وحفظ طريقة الدفع بنجاح وتأكيدها في Firebase Firestore'
          : 'تمت إضافة وحفظ طريقة الدفع الجديدة بنجاح وتأكيدها في Firebase Firestore',
        'success'
      );
    } finally {
      setIsSaving(false);
    }
  };

  const handleDeleteCustomMethod = async (id: string) => {
    const updated: PlatformSupportSettings = {
      ...settings,
      customMethods: settings.customMethods.filter(m => m.id !== id)
    };
    setIsSaving(true);
    try {
      const res = await savePlatformSupportSettingsPermanent(updated, 'الإدارة العامة للمنصة');
      if (!res.ok) {
        setRequiresFirebaseAuthPrompt(Boolean(res.requiresFirebaseAuth));
        const errMsg = res.error || 'تعذر حذف طريقة الدفع في Firebase Firestore.';
        setSaveErrorMessage(errMsg);
        onShowToast(errMsg, 'error');
        return;
      }
      hasUnsavedChangesRef.current = false;
      setHasUnsavedChanges(false);
      setRequiresFirebaseAuthPrompt(false);
      setSettings(res.settings);
      onShowToast('تم حذف طريقة الدفع المخصصة وتحديث قاعدة بيانات Firebase بنجاح', 'info');
    } finally {
      setIsSaving(false);
    }
  };

  const handleToggleCustomMethod = async (id: string) => {
    const updated: PlatformSupportSettings = {
      ...settings,
      customMethods: settings.customMethods.map(m =>
        m.id === id ? { ...m, enabled: !m.enabled } : m
      )
    };
    setIsSaving(true);
    try {
      const res = await savePlatformSupportSettingsPermanent(updated, 'الإدارة العامة للمنصة');
      if (!res.ok) {
        setRequiresFirebaseAuthPrompt(Boolean(res.requiresFirebaseAuth));
        const errMsg = res.error || 'تعذر تحديث حالة طريقة الدفع في Firebase Firestore.';
        setSaveErrorMessage(errMsg);
        onShowToast(errMsg, 'error');
        return;
      }
      hasUnsavedChangesRef.current = false;
      setHasUnsavedChanges(false);
      setRequiresFirebaseAuthPrompt(false);
      setSettings(res.settings);
      const isNowEnabled = res.settings.customMethods.find(m => m.id === id)?.enabled;
      onShowToast(isNowEnabled ? 'تم تفعيل طريقة الدفع وتأكيدها في Firebase بنجاح' : 'تم تعطيل طريقة الدفع وتحديث Firebase بنجاح', 'info');
    } finally {
      setIsSaving(false);
    }
  };

  // ==================== SAVE SETTINGS ====================

  const handleSaveAll = async () => {
    setIsSaving(true);
    setSaveErrorMessage(null);
    setSaveSuccessMessage(null);
    try {
      // If admin entered a new PayPal Client Secret (LIVE or Sandbox) and clicked the top Save button,
      // persist and verify it on the server vault FIRST — never silently drop it while showing a success banner!
      const hadPendingPayPalSecret = Boolean(newApiSecretInput.trim() || newSandboxPasswordInput.trim());
      if (hadPendingPayPalSecret) {
        const ppRes = await persistPayPalConfigToServer(true);
        if (!ppRes.ok) {
          setSaveErrorMessage(ppRes.message || 'فشل حفظ المفتاح السري لـ PayPal في الخادم.');
          return;
        }
      }

      const activeMode = paypalConfig.activeMode || 'live';
      const activeSummary = activeMode === 'live' ? paypalConfig.liveSummary : paypalConfig.sandboxSummary;
      const effectivePayPalClientId =
        (activeMode === paypalConfig.mode ? paypalConfig.clientId : activeSummary?.clientId) ||
        settings.paypal.clientId ||
        '';
      const effectivePayPalConnected =
        activeMode === paypalConfig.mode
          ? Boolean(paypalConfig.isConnected && paypalConfig.hasSecret)
          : Boolean(activeSummary?.isConnected && activeSummary?.hasSecret);

      const settingsToSave: PlatformSupportSettings = {
        ...settings,
        paypal: {
          ...settings.paypal,
          clientId: effectivePayPalClientId.trim(),
          mode: activeMode,
          isConnected: effectivePayPalConnected,
        },
        confirmationPage: normalizeConfirmationPageSettings(settings.confirmationPage),
      };

      const res = await savePlatformSupportSettingsPermanent(settingsToSave, 'الإدارة العامة للمنصة');
      if (!res.ok) {
        setRequiresFirebaseAuthPrompt(Boolean(res.requiresFirebaseAuth));
        const errMsg = res.error || 'تعذر تأكيد حفظ الإعدادات في قاعدة بيانات Firebase Firestore.';
        setSaveErrorMessage(errMsg);
        onShowToast(errMsg, 'error');
        return;
      }
      hasUnsavedChangesRef.current = false;
      setHasUnsavedChanges(false);
      setRequiresFirebaseAuthPrompt(false);
      setSaveErrorMessage(null);
      setSettings(res.settings);
      const okMsg = hadPendingPayPalSecret
        ? 'تم حفظ وتأكيد مفاتيح PayPal السرية بالخادم وكافة إعدادات طرق الدعم بشكل دائم!'
        : 'تم حفظ وتأكيد كافة إعدادات الحساب البنكي وCash Plus وطرق الدعم بشكل دائم في Firebase Firestore!';
      setSaveSuccessMessage(okMsg);
      onShowToast(okMsg, 'success');
      setTimeout(() => {
        setSaveSuccessMessage(null);
      }, 5000);
    } catch (err: any) {
      const errMsg = err?.message || 'حدث خطأ أثناء حفظ الإعدادات في Firebase Firestore، يرجى المحاولة ثانية';
      setSaveErrorMessage(errMsg);
      onShowToast(errMsg, 'error');
    } finally {
      setIsSaving(false);
    }
  };

  const activeAmountsList = activeCurrencyTab === 'MAD' ? settings.presetAmountsMad : settings.presetAmountsUsd;

  return (
    <div className="space-y-6 animate-fade-in text-slate-800" dir="rtl">
      {/* Top Header Card */}
      <div className="p-6 bg-gradient-to-r from-orange-600 via-amber-600 to-orange-700 text-white rounded-3xl shadow-lg relative overflow-hidden">
        <div className="absolute top-0 right-0 w-96 h-96 bg-white/10 rounded-full blur-3xl pointer-events-none -mr-20 -mt-20" />
        <div className="relative z-10 flex flex-col md:flex-row md:items-center justify-between gap-4">
          <div className="space-y-2">
            <div className="inline-flex items-center gap-2 px-3 py-1 rounded-full bg-white/20 backdrop-blur-md text-xs font-bold text-orange-100 border border-white/20">
              <Heart className="w-3.5 h-3.5 fill-white" />
              <span>الإدارة المركزية لدعم وتطوير المنصة</span>
            </div>
            <h2 className="text-2xl font-black tracking-tight text-white flex items-center gap-2">
              <span>إدارة قسم «دعم المنصة»</span>
            </h2>
            <p className="text-sm text-orange-100/90 max-w-2xl leading-relaxed">
              تحكم كامل في مبالغ الدعم المعروضة، خيار المبلغ المخصص، وطرق الدفع المعتمدة للمساهمين والداعمين عند الضغط على زر <strong>«دعم المنصة»</strong> أسفل الواجهة الرئيسية.
            </p>
          </div>

          <div className="flex items-center gap-3 shrink-0">
            {onPreviewSupportModal && (
              <button
                type="button"
                onClick={onPreviewSupportModal}
                className="px-4 py-2.5 rounded-2xl bg-white/15 hover:bg-white/25 text-white font-bold text-xs transition-all border border-white/25 flex items-center gap-2 cursor-pointer"
              >
                <Eye className="w-4 h-4" />
                <span>معاينة واجهة الدعم</span>
              </button>
            )}

            <button
              id="btn-save-platform-support-settings"
              type="button"
              onClick={handleSaveAll}
              disabled={isSaving}
              className={`px-6 py-2.5 rounded-2xl font-black text-sm shadow-md transition-all flex items-center gap-2 cursor-pointer ${
                hasUnsavedChanges
                  ? 'bg-white text-orange-700 hover:bg-orange-50 ring-4 ring-white/30 animate-pulse'
                  : 'bg-emerald-600 hover:bg-emerald-700 text-white'
              }`}
            >
              {isSaving ? (
                <span>جاري الحفظ...</span>
              ) : (
                <>
                  <Save className="w-4 h-4" />
                  <span>حفظ التعديلات</span>
                </>
              )}
            </button>
          </div>
        </div>

        {/* Independence Notice */}
        <div className="mt-4 pt-3 border-t border-white/20 flex items-center gap-2 text-xs text-orange-100">
          <Info className="w-4 h-4 shrink-0 text-amber-200" />
          <span>
            <strong>تأكيد الاستقلالية التامة:</strong> هذه الإعدادات خاصة حصرياً برابط وزر «دعم المنصة» ولا تؤثر إطلاقاً على مبالغ أو طرق دفع «إنشاء منصة جديدة للجمعيات».
          </span>
        </div>
      </div>

      <FirebaseAdminSyncBanner
        highlightPrompt={requiresFirebaseAuthPrompt}
        onAuthenticated={() => {
          setRequiresFirebaseAuthPrompt(false);
          setSaveErrorMessage(null);
        }}
      />

      {saveErrorMessage && (
        <div className="p-4 bg-rose-50 border border-rose-300 rounded-2xl flex items-center gap-3 text-rose-900 shadow-sm text-sm font-bold">
          <AlertCircle className="w-5 h-5 text-rose-600 shrink-0" />
          <span>{saveErrorMessage}</span>
        </div>
      )}

      {/* Success Notification Banner */}
      {saveSuccessMessage && (
        <div className="p-4 bg-emerald-50 border border-emerald-300 rounded-2xl flex items-center justify-between text-emerald-900 shadow-sm animate-fade-in">
          <div className="flex items-center gap-3 text-sm font-bold">
            <CheckCircle2 className="w-5 h-5 text-emerald-600 shrink-0" />
            <span>{saveSuccessMessage}</span>
          </div>
          <span className="text-xs bg-emerald-200/60 px-3 py-1 rounded-xl text-emerald-800 font-mono">
            تم التأكيد في Firebase
          </span>
        </div>
      )}

      {/* Sub-Navigation Tabs: إعدادات الدفع | عمليات الدعم | سجل عمولات 3.6% */}
      <div className="flex flex-wrap items-center gap-2 p-1.5 bg-slate-100 rounded-2xl border border-slate-200 text-xs sm:text-sm font-bold">
        <button
          type="button"
          onClick={() => setActiveSubTab('settings')}
          className={`flex-1 min-w-[160px] py-2.5 px-4 rounded-xl flex items-center justify-center gap-2 transition-all cursor-pointer ${
            activeSubTab === 'settings'
              ? 'bg-white text-orange-700 shadow-sm border border-slate-200'
              : 'text-slate-600 hover:text-slate-900'
          }`}
        >
          <Sliders className="w-4 h-4" />
          <span>إعدادات مبالغ وطرق الدفع</span>
        </button>

        <button
          type="button"
          onClick={() => {
            setActiveSubTab('operations');
            loadDonations();
          }}
          className={`flex-1 min-w-[160px] py-2.5 px-4 rounded-xl flex items-center justify-center gap-2 transition-all cursor-pointer ${
            activeSubTab === 'operations'
              ? 'bg-white text-orange-700 shadow-sm border border-slate-200'
              : 'text-slate-600 hover:text-slate-900'
          }`}
        >
          <Heart className="w-4 h-4" />
          <span>عمليات الدعم (سجل المعاملات)</span>
          {donations.length > 0 && (
            <span className="px-2 py-0.5 rounded-full text-[10px] bg-orange-100 text-orange-800 font-mono">
              {donations.length}
            </span>
          )}
        </button>

        <button
          type="button"
          onClick={() => setActiveSubTab('commissions')}
          data-testid="tab-platform-commissions-ledger"
          className={`flex-1 min-w-[180px] py-2.5 px-4 rounded-xl flex items-center justify-center gap-2 transition-all cursor-pointer ${
            activeSubTab === 'commissions'
              ? 'bg-white text-indigo-700 shadow-sm border border-indigo-200'
              : 'text-slate-600 hover:text-slate-900'
          }`}
        >
          <Coins className="w-4 h-4" />
          <span>سجل عمولات 3.6% (PayPal والبطاقات)</span>
        </button>
      </div>

      {activeSubTab === 'commissions' ? (
        <PlatformCommissionsLedgerPanel onShowToast={onShowToast} />
      ) : activeSubTab === 'operations' ? (
        <SupportDonationsTable
          donations={donations}
          isLoading={loadingDonations}
          onRefresh={loadDonations}
          onShowToast={onShowToast}
        />
      ) : (
        <>
      {/* ================= SECTION 1: إدارة مبالغ الدعم ================= */}
      <div className="bg-white rounded-3xl p-6 border border-slate-200 shadow-sm space-y-6">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 pb-4 border-b border-slate-100">
          <div>
            <h3 className="text-lg font-black text-slate-900 flex items-center gap-2">
              <Coins className="w-5 h-5 text-orange-600" />
              <span>مبالغ الدعم المعروضة للمستخدمين</span>
            </h3>
            <p className="text-xs text-slate-500 mt-0.5">
              إضافة، تعديل، حذف، وإعادة ترتيب المبالغ الجاهزة التي تظهر في شبكة مبالغ الدعم.
            </p>
          </div>

          <div className="flex items-center gap-2">
            <div className="bg-slate-100 p-1 rounded-2xl flex items-center text-xs font-bold border border-slate-200">
              <button
                type="button"
                onClick={() => setActiveCurrencyTab('MAD')}
                className={`px-4 py-1.5 rounded-xl transition-all cursor-pointer ${
                  activeCurrencyTab === 'MAD'
                    ? 'bg-orange-600 text-white shadow-xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                الدرهم المغربي (MAD)
              </button>
              <button
                type="button"
                onClick={() => setActiveCurrencyTab('USD')}
                className={`px-4 py-1.5 rounded-xl transition-all cursor-pointer ${
                  activeCurrencyTab === 'USD'
                    ? 'bg-orange-600 text-white shadow-xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                الدولار الأمريكي (USD)
              </button>
            </div>

            <button
              type="button"
              onClick={() => handleSortAmountsAscending(activeCurrencyTab)}
              className="px-3 py-2 rounded-xl border border-slate-200 text-slate-600 hover:text-orange-600 hover:border-orange-300 text-xs font-bold transition-colors cursor-pointer"
              title="ترتيب المبالغ من الأصغر إلى الأكبر"
            >
              ترتيب تصاعدي ⤤
            </button>

            <button
              type="button"
              onClick={() => handleResetAmountsToDefault(activeCurrencyTab)}
              className="p-2 rounded-xl border border-slate-200 text-slate-500 hover:text-slate-800 text-xs transition-colors cursor-pointer"
              title="استعادة القيم الافتراضية"
            >
              <RotateCcw className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* Add New Amount Form */}
        <form onSubmit={handleAddAmount} className="flex items-center gap-2 max-w-md">
          <div className="relative flex-1">
            <input
              type="number"
              min="1"
              step="any"
              placeholder={`أدخل مبلغاً جديداً (${activeCurrencyTab === 'MAD' ? 'درهم' : 'USD'})...`}
              value={newAmountInput}
              onChange={(e) => setNewAmountInput(e.target.value)}
              className="w-full p-2.5 pr-4 pl-16 rounded-xl border border-slate-300 text-sm focus:ring-2 focus:ring-orange-500 focus:border-orange-500"
            />
            <span className="absolute left-3 top-2.5 text-xs font-bold text-slate-400">
              {activeCurrencyTab === 'MAD' ? 'درهم' : 'USD'}
            </span>
          </div>
          <button
            type="submit"
            className="px-4 py-2.5 rounded-xl bg-orange-600 hover:bg-orange-700 text-white font-bold text-xs transition-colors flex items-center gap-1.5 shadow-xs cursor-pointer"
          >
            <Plus className="w-4 h-4" />
            <span>إضافة مبلغ</span>
          </button>
        </form>

        {/* Amounts Grid */}
        <div className="space-y-2">
          <div className="flex items-center justify-between text-xs text-slate-500 font-bold">
            <span>المبالغ المعروضة حالياً بالترتيب ({activeAmountsList.length} مبالغ):</span>
            <span>انقر على الأسهم لتغيير الترتيب</span>
          </div>

          <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-6 gap-3">
            {activeAmountsList.map((amount, index) => {
              const isEditing = editingAmountIndex?.currency === activeCurrencyTab && editingAmountIndex?.index === index;

              return (
                <div
                  key={`${activeCurrencyTab}-${index}-${amount}`}
                  className="p-3 bg-slate-50 hover:bg-orange-50/40 rounded-2xl border border-slate-200 transition-all flex flex-col justify-between group shadow-2xs"
                >
                  <div className="flex items-center justify-between pb-2 border-b border-slate-200/60">
                    <span className="text-[10px] font-bold text-slate-400">#{index + 1}</span>
                    <div className="flex items-center gap-1">
                      <button
                        type="button"
                        disabled={index === 0}
                        onClick={() => handleMoveAmount(index, 'up', activeCurrencyTab)}
                        className="p-0.5 text-slate-400 hover:text-orange-600 disabled:opacity-20 cursor-pointer"
                        title="تحريك لليمين (ترتيب أسبق)"
                      >
                        <ArrowUp className="w-3 h-3" />
                      </button>
                      <button
                        type="button"
                        disabled={index === activeAmountsList.length - 1}
                        onClick={() => handleMoveAmount(index, 'down', activeCurrencyTab)}
                        className="p-0.5 text-slate-400 hover:text-orange-600 disabled:opacity-20 cursor-pointer"
                        title="تحريك لليسار (ترتيب لاحق)"
                      >
                        <ArrowDown className="w-3 h-3" />
                      </button>
                    </div>
                  </div>

                  {/* Value / Edit input */}
                  <div className="my-2 text-center">
                    {isEditing ? (
                      <div className="flex items-center gap-1">
                        <input
                          type="number"
                          value={editingAmountValue}
                          onChange={(e) => setEditingAmountValue(e.target.value)}
                          className="w-full p-1 text-center font-bold text-xs border border-orange-400 rounded-lg bg-white"
                          autoFocus
                        />
                        <button
                          type="button"
                          onClick={handleSaveEditAmount}
                          className="p-1 bg-emerald-600 text-white rounded-lg hover:bg-emerald-700"
                          title="حفظ"
                        >
                          <Check className="w-3 h-3" />
                        </button>
                      </div>
                    ) : (
                      <div className="font-black text-lg text-slate-900 font-mono">
                        {amount.toLocaleString()} <span className="text-xs font-normal text-slate-500">{activeCurrencyTab === 'MAD' ? 'درهم' : 'USD'}</span>
                      </div>
                    )}
                  </div>

                  {/* Action buttons */}
                  <div className="flex items-center justify-between pt-1 text-[11px]">
                    <button
                      type="button"
                      onClick={() => handleStartEditAmount(index, activeCurrencyTab)}
                      className="text-slate-500 hover:text-orange-600 p-1 flex items-center gap-1 cursor-pointer"
                      title="تعديل المبلغ"
                    >
                      <Edit2 className="w-3 h-3" />
                      <span>تعديل</span>
                    </button>

                    <button
                      type="button"
                      onClick={() => handleRemoveAmount(amount, activeCurrencyTab)}
                      className="text-slate-400 hover:text-rose-600 p-1 flex items-center gap-1 cursor-pointer"
                      title="حذف المبلغ"
                    >
                      <Trash2 className="w-3 h-3" />
                      <span>حذف</span>
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        </div>

        {/* Custom Amount (مبلغ آخر) Option Control */}
        <div className="p-4 bg-orange-50/50 rounded-2xl border border-orange-200/80 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div className="flex items-start gap-3">
            <div className="w-10 h-10 rounded-xl bg-orange-100 text-orange-600 flex items-center justify-center shrink-0 mt-0.5">
              <Sparkles className="w-5 h-5" />
            </div>
            <div>
              <div className="flex items-center gap-2">
                <span className="font-black text-sm text-slate-900">خيار «مبلغ آخر» المخصص</span>
                <span className={`px-2 py-0.5 rounded-full text-[10px] font-bold ${
                  settings.allowCustomAmount ? 'bg-emerald-100 text-emerald-800' : 'bg-slate-200 text-slate-600'
                }`}>
                  {settings.allowCustomAmount ? 'مفعل ومتاح للمستخدمين' : 'معطل ومخفي'}
                </span>
              </div>
              <p className="text-xs text-slate-600 mt-1 max-w-xl">
                إتاحة حقل إدخال حر يتيح للمتبرع أو الداعم كتابة أي مبلغ يرغب فيه يدوياً إذا لم يجد المبلغ المناسب في الشبكة.
              </p>
            </div>
          </div>

          <div className="flex items-center gap-3 shrink-0">
            <label className="relative inline-flex items-center cursor-pointer">
              <input
                type="checkbox"
                checked={settings.allowCustomAmount}
                onChange={(e) => {
                  setSettings(prev => ({ ...prev, allowCustomAmount: e.target.checked }));
                  markChanged();
                }}
                className="sr-only peer"
              />
              <div className="w-12 h-6 bg-slate-300 peer-focus:outline-none rounded-full peer peer-checked:after:translate-x-full peer-checked:after:border-white after:content-[''] after:absolute after:top-[2px] after:right-[2px] after:bg-white after:border-slate-300 after:border after:rounded-full after:h-5 after:w-5 after:transition-all peer-checked:bg-orange-600"></div>
              <span className="mr-2 text-xs font-bold text-slate-700">
                {settings.allowCustomAmount ? 'تفعيل الخيار' : 'تعطيل الخيار'}
              </span>
            </label>
          </div>
        </div>
      </div>

      {/* ================= SECTION 2: إدارة طرق الدفع لدعم المنصة ================= */}
      <div className="bg-white rounded-3xl p-6 border border-slate-200 shadow-sm space-y-6">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 pb-4 border-b border-slate-100">
          <div>
            <h3 className="text-lg font-black text-slate-900 flex items-center gap-2">
              <CreditCard className="w-5 h-5 text-orange-600" />
              <span>طرق الدفع المعتمدة لدعم المنصة</span>
            </h3>
            <p className="text-xs text-slate-500 mt-0.5">
              تفعيل، تعطيل، وتعديل بيانات كل طريقة دفع تظهر في واجهة دعم المنصة، مع إمكانية إضافة طرق دفع مخصصة جديدة.
            </p>
          </div>

          <button
            type="button"
            onClick={handleOpenAddCustomMethod}
            className="px-4 py-2 rounded-xl bg-orange-50 hover:bg-orange-100 text-orange-700 border border-orange-200 text-xs font-bold transition-colors flex items-center gap-1.5 cursor-pointer shadow-2xs"
          >
            <Plus className="w-4 h-4" />
            <span>إضافة طريقة دفع جديدة</span>
          </button>
        </div>

        {/* 1. التحويل البنكي - التجاري وفا بنك (Attijariwafa Bank) */}
        <div className="p-5 rounded-2xl border border-slate-200 bg-slate-50/50 space-y-4">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-3">
              <div className="w-10 h-10 rounded-xl bg-orange-100 text-orange-600 flex items-center justify-center shrink-0">
                <Building2 className="w-5 h-5" />
              </div>
              <div>
                <span className="font-bold text-sm text-slate-900 block">التحويل البنكي — التجاري وفا بنك (Attijariwafa Bank)</span>
                <span className="text-[11px] text-slate-500">يتضمن اسم البنك، صاحب الحساب، RIB، IBAN، ورفع صورة الوصل من المعرض</span>
              </div>
            </div>

            <label className="relative inline-flex items-center cursor-pointer">
              <input
                type="checkbox"
                checked={settings.bankAccount.enabled}
                onChange={(e) => {
                  setSettings(prev => ({
                    ...prev,
                    bankAccount: { ...prev.bankAccount, enabled: e.target.checked }
                  }));
                  markChanged();
                }}
                className="sr-only peer"
              />
              <div className="w-11 h-6 bg-slate-300 peer-focus:outline-none rounded-full peer peer-checked:after:translate-x-full peer-checked:after:border-white after:content-[''] after:absolute after:top-[2px] after:right-[2px] after:bg-white after:border-slate-300 after:border after:rounded-full after:h-5 after:w-5 after:transition-all peer-checked:bg-orange-600"></div>
              <span className="mr-2 text-xs font-bold text-slate-700">
                {settings.bankAccount.enabled ? 'مفعلة' : 'معطلة'}
              </span>
            </label>
          </div>

          {settings.bankAccount.enabled && (
            <div className="grid grid-cols-1 md:grid-cols-2 gap-3 pt-3 border-t border-slate-200/80 text-xs">
              <div>
                <label className="block text-slate-700 font-bold mb-1">اسم البنك:</label>
                <input
                  type="text"
                  value={settings.bankAccount.bankName}
                  onChange={(e) => {
                    setSettings(prev => ({
                      ...prev,
                      bankAccount: { ...prev.bankAccount, bankName: e.target.value }
                    }));
                    markChanged();
                  }}
                  className="w-full p-2.5 rounded-xl border border-slate-300 bg-white text-xs"
                />
              </div>

              <div>
                <label className="block text-slate-700 font-bold mb-1">صاحب الحساب:</label>
                <input
                  type="text"
                  value={settings.bankAccount.accountHolder}
                  onChange={(e) => {
                    setSettings(prev => ({
                      ...prev,
                      bankAccount: { ...prev.bankAccount, accountHolder: e.target.value }
                    }));
                    markChanged();
                  }}
                  className="w-full p-2.5 rounded-xl border border-slate-300 bg-white text-xs"
                />
              </div>

              <div>
                <label className="block text-slate-700 font-bold mb-1">رقم الحساب (RIB - 24 رقماً):</label>
                <input
                  type="text"
                  dir="ltr"
                  value={settings.bankAccount.rib}
                  onChange={(e) => {
                    setSettings(prev => ({
                      ...prev,
                      bankAccount: { ...prev.bankAccount, rib: e.target.value }
                    }));
                    markChanged();
                  }}
                  className="w-full p-2.5 rounded-xl border border-slate-300 bg-white text-xs font-mono font-bold"
                />
              </div>

              <div>
                <label className="block text-slate-700 font-bold mb-1">رقم الحساب الدولي (IBAN):</label>
                <input
                  type="text"
                  dir="ltr"
                  value={settings.bankAccount.iban || ''}
                  onChange={(e) => {
                    setSettings(prev => ({
                      ...prev,
                      bankAccount: { ...prev.bankAccount, iban: e.target.value }
                    }));
                    markChanged();
                  }}
                  className="w-full p-2.5 rounded-xl border border-slate-300 bg-white text-xs font-mono font-bold"
                />
              </div>

              <div className="md:col-span-2">
                <label className="block text-slate-700 font-bold mb-1">تعليمات التحويل الإضافية:</label>
                <input
                  type="text"
                  value={settings.bankAccount.additionalInstructions}
                  onChange={(e) => {
                    setSettings(prev => ({
                      ...prev,
                      bankAccount: { ...prev.bankAccount, additionalInstructions: e.target.value }
                    }));
                    markChanged();
                  }}
                  className="w-full p-2.5 rounded-xl border border-slate-300 bg-white text-xs"
                />
              </div>

              {/* تخصيص ظهور التحويل البنكي حسب الدولة */}
              <div className="md:col-span-2">
                <PaymentMethodCountrySelector
                  methodName="التجاري وفا بنك (Attijariwafa Bank)"
                  countriesMode={settings.bankAccount.countriesMode || 'all'}
                  allowedCountries={settings.bankAccount.allowedCountries || ['المغرب']}
                  onChange={(mode, countries) => {
                    setSettings(prev => ({
                      ...prev,
                      bankAccount: {
                        ...prev.bankAccount,
                        countriesMode: mode,
                        allowedCountries: countries,
                      },
                    }));
                    markChanged();
                  }}
                />
              </div>
            </div>
          )}
        </div>

        {/* 1b. التحويل البنكي المستقل - سياش بنك (CIH Bank) */}
        {(() => {
          const cih = settings.cihBankAccount || defaultPlatformSupportSettings.cihBankAccount!;
          const updateCih = (patch: Partial<typeof cih>) => {
            setSettings(prev => ({
              ...prev,
              cihBankAccount: {
                ...(prev.cihBankAccount || defaultPlatformSupportSettings.cihBankAccount!),
                ...patch,
              },
            }));
            markChanged();
          };
          return (
            <div className="p-5 rounded-2xl border border-indigo-200 bg-indigo-50/30 space-y-4">
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-3">
                  <div className="w-10 h-10 rounded-xl bg-indigo-100 text-indigo-700 flex items-center justify-center shrink-0">
                    <Building2 className="w-5 h-5" />
                  </div>
                  <div>
                    <span className="font-bold text-sm text-slate-900 block">التحويل البنكي المستقل — سياش بنك (CIH Bank)</span>
                    <span className="text-[11px] text-slate-500">طريقة دفع بنكية مستقلة متاحة لجميع الدول (RIB و IBAN)</span>
                  </div>
                </div>

                <label className="relative inline-flex items-center cursor-pointer">
                  <input
                    type="checkbox"
                    checked={Boolean(cih.enabled)}
                    onChange={(e) => updateCih({ enabled: e.target.checked })}
                    className="sr-only peer"
                  />
                  <div className="w-11 h-6 bg-slate-300 peer-focus:outline-none rounded-full peer peer-checked:after:translate-x-full peer-checked:after:border-white after:content-[''] after:absolute after:top-[2px] after:right-[2px] after:bg-white after:border-slate-300 after:border after:rounded-full after:h-5 after:w-5 after:transition-all peer-checked:bg-indigo-600"></div>
                  <span className="mr-2 text-xs font-bold text-slate-700">
                    {cih.enabled ? 'مفعلة' : 'معطلة'}
                  </span>
                </label>
              </div>

              {cih.enabled && (
                <div className="grid grid-cols-1 md:grid-cols-2 gap-3 pt-3 border-t border-indigo-200/70 text-xs">
                  <div>
                    <label className="block text-slate-700 font-bold mb-1">اسم البنك:</label>
                    <input
                      type="text"
                      value={cih.bankName}
                      onChange={(e) => updateCih({ bankName: e.target.value })}
                      className="w-full p-2.5 rounded-xl border border-slate-300 bg-white text-xs"
                    />
                  </div>

                  <div>
                    <label className="block text-slate-700 font-bold mb-1">صاحب الحساب:</label>
                    <input
                      type="text"
                      value={cih.accountHolder}
                      onChange={(e) => updateCih({ accountHolder: e.target.value })}
                      className="w-full p-2.5 rounded-xl border border-slate-300 bg-white text-xs"
                    />
                  </div>

                  <div>
                    <label className="block text-slate-700 font-bold mb-1">رقم الحساب (RIB - 24 رقماً):</label>
                    <input
                      type="text"
                      dir="ltr"
                      value={cih.rib}
                      onChange={(e) => updateCih({ rib: e.target.value })}
                      className="w-full p-2.5 rounded-xl border border-slate-300 bg-white text-xs font-mono font-bold"
                    />
                  </div>

                  <div>
                    <label className="block text-slate-700 font-bold mb-1">رقم الحساب الدولي (IBAN):</label>
                    <input
                      type="text"
                      dir="ltr"
                      value={cih.iban}
                      onChange={(e) => updateCih({ iban: e.target.value })}
                      className="w-full p-2.5 rounded-xl border border-slate-300 bg-white text-xs font-mono font-bold"
                    />
                  </div>

                  <div className="md:col-span-2">
                    <label className="block text-slate-700 font-bold mb-1">تعليمات التحويل الإضافية:</label>
                    <input
                      type="text"
                      value={cih.additionalInstructions}
                      onChange={(e) => updateCih({ additionalInstructions: e.target.value })}
                      className="w-full p-2.5 rounded-xl border border-slate-300 bg-white text-xs"
                    />
                  </div>

                  <div className="md:col-span-2">
                    <PaymentMethodCountrySelector
                      methodName="سياش بنك (CIH Bank)"
                      countriesMode={cih.countriesMode || 'all'}
                      allowedCountries={cih.allowedCountries || ['المغرب']}
                      onChange={(mode, countries) =>
                        updateCih({ countriesMode: mode, allowedCountries: countries })
                      }
                    />
                  </div>
                </div>
              )}
            </div>
          );
        })()}

        {/* 2. كاش بليس (Cash Plus) */}
        <div className="p-5 rounded-2xl border border-slate-200 bg-slate-50/50 space-y-4">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-3">
              <div className="w-10 h-10 rounded-xl bg-amber-100 text-amber-600 flex items-center justify-center shrink-0">
                <Coins className="w-5 h-5" />
              </div>
              <div>
                <span className="font-bold text-sm text-slate-900 block">كاش بليس (Cash Plus)</span>
                <span className="text-[11px] text-slate-500">التحويل السريع عبر وكالات كاش بليس بالمغرب مع رقم الهاتف أو المرجع</span>
              </div>
            </div>

            <label className="relative inline-flex items-center cursor-pointer">
              <input
                type="checkbox"
                checked={settings.cashPlus.enabled}
                onChange={(e) => {
                  setSettings(prev => ({
                    ...prev,
                    cashPlus: { ...prev.cashPlus, enabled: e.target.checked }
                  }));
                  markChanged();
                }}
                className="sr-only peer"
              />
              <div className="w-11 h-6 bg-slate-300 peer-focus:outline-none rounded-full peer peer-checked:after:translate-x-full peer-checked:after:border-white after:content-[''] after:absolute after:top-[2px] after:right-[2px] after:bg-white after:border-slate-300 after:border after:rounded-full after:h-5 after:w-5 after:transition-all peer-checked:bg-orange-600"></div>
              <span className="mr-2 text-xs font-bold text-slate-700">
                {settings.cashPlus.enabled ? 'مفعلة' : 'معطلة'}
              </span>
            </label>
          </div>

          {settings.cashPlus.enabled && (
            <div className="space-y-4 pt-3 border-t border-slate-200/80 text-xs">
              {/* قسم: معلومات التحويل والدفع عبر كاش بليس (Cash Plus) */}
              <div className="p-4 bg-white/90 rounded-2xl border border-slate-200 shadow-2xs space-y-3.5">
                <div className="flex items-center justify-between pb-2 border-b border-slate-100">
                  <div className="flex items-center gap-2">
                    <Coins className="w-4 h-4 text-amber-600" />
                    <span className="font-bold text-xs text-slate-900">
                      معلومات التحويل والدفع عبر كاش بليس (Cash Plus)
                    </span>
                  </div>
                  <span className="text-[10px] text-slate-500">
                    البيانات المصرفية ومعلومات الاستلام الرسمية
                  </span>
                </div>

                <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
                  <div>
                    <label className="block text-slate-700 font-bold mb-1">اسم المستفيد:</label>
                    <input
                      type="text"
                      value={settings.cashPlus.beneficiaryName}
                      onChange={(e) => {
                        setSettings(prev => ({
                          ...prev,
                          cashPlus: { ...prev.cashPlus, beneficiaryName: e.target.value }
                        }));
                        markChanged();
                      }}
                      className="w-full p-2.5 rounded-xl border border-slate-300 bg-white text-xs"
                    />
                  </div>

                  <div>
                    <label className="block text-slate-700 font-bold mb-1">رقم الهاتف:</label>
                    <input
                      type="text"
                      dir="ltr"
                      value={settings.cashPlus.phone}
                      onChange={(e) => {
                        setSettings(prev => ({
                          ...prev,
                          cashPlus: { ...prev.cashPlus, phone: e.target.value }
                        }));
                        markChanged();
                      }}
                      className="w-full p-2.5 rounded-xl border border-slate-300 bg-white text-xs font-mono"
                    />
                  </div>

                  <div>
                    <label className="block text-slate-700 font-bold mb-1">رقم المرجع (إن وجد):</label>
                    <input
                      type="text"
                      dir="ltr"
                      value={settings.cashPlus.accountOrRef}
                      onChange={(e) => {
                        setSettings(prev => ({
                          ...prev,
                          cashPlus: { ...prev.cashPlus, accountOrRef: e.target.value }
                        }));
                        markChanged();
                      }}
                      className="w-full p-2.5 rounded-xl border border-slate-300 bg-white text-xs font-mono"
                    />
                  </div>
                </div>

                {/* تخصيص ظهور كاش بليس حسب الدولة */}
                <div className="pt-2 border-t border-slate-100">
                  <PaymentMethodCountrySelector
                    methodName="كاش بليس (Cash Plus)"
                    countriesMode={settings.cashPlus.countriesMode || 'specific'}
                    allowedCountries={settings.cashPlus.allowedCountries || ['المغرب']}
                    onChange={(mode, countries) => {
                      setSettings(prev => ({
                        ...prev,
                        cashPlus: {
                          ...prev.cashPlus,
                          countriesMode: mode,
                          allowedCountries: countries,
                        },
                      }));
                      markChanged();
                    }}
                  />
                </div>
              </div>

              {/* حقل الدفع السريع عبر QR Code (يظهر في أسفل الصفحة مباشرةً أسفل قسم معلومات التحويل والدفع) */}
              <div className="p-4 bg-white rounded-2xl border-2 border-amber-300/90 shadow-2xs space-y-3.5">
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 pb-2.5 border-b border-amber-100">
                  <div className="flex items-center gap-2.5">
                    <div className="w-8 h-8 rounded-xl bg-amber-100 text-amber-700 flex items-center justify-center shrink-0">
                      <QrCode className="w-4 h-4" />
                    </div>
                    <div>
                      <div className="flex items-center gap-2">
                        <span className="font-bold text-sm text-slate-900 block">الدفع السريع عبر QR Code</span>
                        <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-amber-100 text-amber-800 border border-amber-200">
                          كاش بليس
                        </span>
                      </div>
                      <span className="text-[11px] text-slate-500">
                        إتاحة التحويل المباشر لمستخدمي كاش بليس عبر مسح رمز الاستجابة السريعة (QR Code)
                      </span>
                    </div>
                  </div>

                  <label className="relative inline-flex items-center cursor-pointer shrink-0">
                    <input
                      type="checkbox"
                      checked={Boolean(settings.cashPlus.qrCodeEnabled)}
                      onChange={(e) => {
                        setSettings(prev => ({
                          ...prev,
                          cashPlus: { ...prev.cashPlus, qrCodeEnabled: e.target.checked }
                        }));
                        markChanged();
                      }}
                      className="sr-only peer"
                    />
                    <div className="w-10 h-5.5 bg-slate-300 peer-focus:outline-none rounded-full peer peer-checked:after:translate-x-full peer-checked:after:border-white after:content-[''] after:absolute after:top-[2px] after:right-[2px] after:bg-white after:border-slate-300 after:border after:rounded-full after:h-4.5 after:w-4.5 after:transition-all peer-checked:bg-amber-600"></div>
                    <span className="mr-2 text-xs font-bold text-slate-700">
                      {settings.cashPlus.qrCodeEnabled ? 'مفعل للمستخدمين' : 'معطل'}
                    </span>
                  </label>
                </div>

                {qrUploadError && (
                  <div className="p-2.5 bg-rose-50 border border-rose-200 rounded-xl text-rose-800 text-xs flex items-center gap-2">
                    <AlertCircle className="w-4 h-4 text-rose-600 shrink-0" />
                    <span>{qrUploadError}</span>
                  </div>
                )}

                {/* Status Notice about the requirement */}
                {settings.cashPlus.qrCodeEnabled && !settings.cashPlus.qrCodeUrl && (
                  <div className="p-3 bg-amber-50/90 border border-amber-300 rounded-xl text-amber-900 text-xs flex items-start gap-2.5">
                    <AlertCircle className="w-4 h-4 text-amber-600 shrink-0 mt-0.5" />
                    <div className="space-y-0.5">
                      <p className="font-bold">تنبيه لظهور الخيار للمستخدمين:</p>
                      <p className="text-[11px] text-amber-800">
                        لقد تم تفعيل خيار «الدفع عبر QR Code»، ولكن لم يتم رفع صورة الرمز بعد. وفقاً للشروط، لن يظهر خيار رمز QR للمستخدمين حتى يتم رفع الصورة وتفعيلها معاً.
                      </p>
                    </div>
                  </div>
                )}

                {settings.cashPlus.qrCodeEnabled && settings.cashPlus.qrCodeUrl && (
                  <div className="p-2.5 bg-emerald-50 border border-emerald-200 rounded-xl text-emerald-900 text-xs flex items-center gap-2">
                    <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
                    <span>
                      ✓ صورة رمز QR Code محفوظة وجاهزة، وستظهر الآن للمستخدمين ضمن خيارات دعم المنصة بجانب معلومات التحويل عبر كاش بليس.
                    </span>
                  </div>
                )}

                {/* QR Code Image Upload / Display Area */}
                <div className="grid grid-cols-1 md:grid-cols-2 gap-4 items-start">
                  <div>
                    <label className="block text-slate-700 font-bold mb-1.5 text-xs">
                      صورة رمز QR Code الخاص بكاش بليس:
                    </label>

                    {settings.cashPlus.qrCodeUrl ? (
                      <div className="p-3 bg-slate-50 border border-slate-200 rounded-2xl flex items-center gap-3">
                        <div className="relative group shrink-0">
                          <img
                            src={settings.cashPlus.qrCodeUrl}
                            alt="QR Code Cash Plus"
                            className="w-20 h-20 object-contain rounded-xl border border-slate-200 bg-white p-1 cursor-pointer shadow-2xs hover:border-amber-500 transition-colors"
                            onClick={() => setPreviewQrModal(settings.cashPlus.qrCodeUrl || null)}
                          />
                          <button
                            type="button"
                            onClick={() => setPreviewQrModal(settings.cashPlus.qrCodeUrl || null)}
                            className="absolute inset-0 bg-slate-900/40 rounded-xl opacity-0 group-hover:opacity-100 flex items-center justify-center text-white text-[10px] font-bold transition-opacity cursor-pointer gap-1"
                          >
                            <Eye className="w-3.5 h-3.5" />
                            <span>تكبير</span>
                          </button>
                        </div>

                        <div className="flex-1 min-w-0 space-y-1.5">
                          <div className="flex items-center gap-1.5 text-xs font-bold text-slate-800">
                            <span className="truncate" title={settings.cashPlus.qrCodeFileName || 'رمز QR كاش بليس'}>
                              {settings.cashPlus.qrCodeFileName || 'رمز QR كاش بليس'}
                            </span>
                          </div>
                          <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-bold bg-emerald-100 text-emerald-800 border border-emerald-200">
                            <Check className="w-3 h-3 text-emerald-600" />
                            <span>محفوظة في قاعدة البيانات</span>
                          </span>

                          <div className="flex items-center gap-2 pt-1 flex-wrap">
                            <label className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-white hover:bg-amber-50 text-slate-700 hover:text-amber-800 border border-slate-300 text-[11px] font-bold cursor-pointer transition-colors shadow-2xs">
                              {isUploadingQr ? (
                                <Loader2 className="w-3 h-3 animate-spin text-amber-600" />
                              ) : (
                                <RefreshCw className="w-3 h-3 text-amber-600" />
                              )}
                              <span>{isUploadingQr ? 'جاري الاستبدال...' : 'استبدال الصورة'}</span>
                              <input
                                type="file"
                                accept="image/jpeg,image/png,image/webp,image/jpg"
                                onChange={handleQrImageUpload}
                                disabled={isUploadingQr}
                                className="hidden"
                              />
                            </label>

                            <button
                              type="button"
                              onClick={() => setPreviewQrModal(settings.cashPlus.qrCodeUrl || null)}
                              className="inline-flex items-center gap-1 px-2 py-1 rounded-lg bg-slate-100 hover:bg-slate-200 text-slate-700 text-[11px] font-bold cursor-pointer transition-colors"
                              title="معاينة بالحجم الكامل"
                            >
                              <Eye className="w-3 h-3 text-slate-600" />
                              <span>معاينة</span>
                            </button>

                            <button
                              type="button"
                              onClick={handleDeleteQrImage}
                              className="inline-flex items-center gap-1 px-2 py-1 rounded-lg bg-rose-50 hover:bg-rose-100 text-rose-700 border border-rose-200 text-[11px] font-bold cursor-pointer transition-colors"
                              title="حذف صورة QR Code"
                            >
                              <Trash2 className="w-3 h-3 text-rose-600" />
                              <span>حذف</span>
                            </button>
                          </div>
                        </div>
                      </div>
                    ) : (
                      <div>
                        <label className={`flex flex-col items-center justify-center p-4 border-2 border-dashed rounded-2xl cursor-pointer transition-colors ${
                          isUploadingQr
                            ? 'bg-amber-50/50 border-amber-300'
                            : 'bg-slate-50/50 hover:bg-amber-50/30 border-slate-300 hover:border-amber-500'
                        }`}>
                          {isUploadingQr ? (
                            <div className="flex flex-col items-center py-2 text-amber-700">
                              <Loader2 className="w-7 h-7 animate-spin mb-1 text-amber-600" />
                              <span className="text-xs font-bold">جاري رفع وحفظ صورة الرمز في قاعدة البيانات والخادم...</span>
                            </div>
                          ) : (
                            <>
                              <div className="w-10 h-10 rounded-xl bg-amber-100 text-amber-600 flex items-center justify-center mb-1.5 shadow-2xs">
                                <QrCode className="w-5 h-5" />
                              </div>
                              <span className="text-xs font-bold text-slate-800 hover:text-amber-700 block">
                                اضغط هنا لرفع صورة رمز QR Code الخاص بكاش بليس
                              </span>
                              <span className="text-[10px] text-slate-400 mt-0.5 block">
                                يدعم ملفات الصور (PNG, JPG, JPEG, WEBP) حتى 10 ميغابايت — يتم الحفظ الدائم
                              </span>
                            </>
                          )}
                          <input
                            type="file"
                            accept="image/jpeg,image/png,image/webp,image/jpg"
                            onChange={handleQrImageUpload}
                            disabled={isUploadingQr}
                            className="hidden"
                          />
                        </label>
                      </div>
                    )}
                  </div>

                  <div>
                    <label className="block text-slate-700 font-bold mb-1 text-xs">
                      إرشادات المسح والتحويل للمستخدمين:
                    </label>
                    <textarea
                      rows={3}
                      value={settings.cashPlus.qrCodeInstructions || ''}
                      placeholder="امسح رمز الاستجابة السريعة (QR Code) عبر تطبيق كاش بليس لإتمام التحويل والدعم فوراً وبكل سهولة."
                      onChange={(e) => {
                        setSettings(prev => ({
                          ...prev,
                          cashPlus: { ...prev.cashPlus, qrCodeInstructions: e.target.value }
                        }));
                        markChanged();
                      }}
                      className="w-full p-2.5 rounded-xl border border-slate-300 bg-white text-xs leading-relaxed focus:ring-2 focus:ring-amber-500"
                    />
                    <p className="text-[10px] text-slate-400 mt-1">
                      تظهر هذه الإرشادات للمستخدمين مباشرة بجانب صورة رمز QR في نافذة دعم المنصة.
                    </p>
                  </div>
                </div>
              </div>
            </div>
          )}
        </div>

        {/* 3. البطاقة البنكية (Credit Card) */}
        <div className="p-5 rounded-2xl border border-slate-200 bg-slate-50/50 space-y-4">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-3">
              <div className="w-10 h-10 rounded-xl bg-blue-100 text-blue-600 flex items-center justify-center shrink-0">
                <CreditCard className="w-5 h-5" />
              </div>
              <div>
                <div className="flex items-center gap-2 flex-wrap">
                  <span className="font-bold text-sm text-slate-900 block">البطاقة البنكية الإلكترونية (CMI / Visa / Mastercard)</span>
                  <span className="px-2 py-0.5 rounded-md text-[10px] font-black bg-indigo-100 text-indigo-800 border border-indigo-200">
                    عمولة مضافة +3.6% (يتحملها العميل)
                  </span>
                </div>
                <span className="text-[11px] text-slate-500">
                  الدفع الفوري المؤمن عبر بطاقات الدفع البنكية — تُضاف عمولة خدمة +3.6% تلقائياً فوق المبلغ الأصلي عند الدفع (دون اقتطاع من الأصل، وتُعفى التحويلات البنكية وكاش بليس)
                </span>
              </div>
            </div>

            <label className="relative inline-flex items-center cursor-pointer">
              <input
                type="checkbox"
                checked={settings.creditCard.enabled}
                onChange={(e) => {
                  setSettings(prev => ({
                    ...prev,
                    creditCard: { ...prev.creditCard, enabled: e.target.checked }
                  }));
                  markChanged();
                }}
                className="sr-only peer"
              />
              <div className="w-11 h-6 bg-slate-300 peer-focus:outline-none rounded-full peer peer-checked:after:translate-x-full peer-checked:after:border-white after:content-[''] after:absolute after:top-[2px] after:right-[2px] after:bg-white after:border-slate-300 after:border after:rounded-full after:h-5 after:w-5 after:transition-all peer-checked:bg-orange-600"></div>
              <span className="mr-2 text-xs font-bold text-slate-700">
                {settings.creditCard.enabled ? 'مفعلة' : 'معطلة'}
              </span>
            </label>
          </div>

          {settings.creditCard.enabled && (
            <div className="grid grid-cols-1 md:grid-cols-3 gap-3 pt-3 border-t border-slate-200/80 text-xs">
              <div>
                <label className="block text-slate-700 font-bold mb-1">اسم البوابة / العرض:</label>
                <input
                  type="text"
                  value={settings.creditCard.gatewayName}
                  onChange={(e) => {
                    setSettings(prev => ({
                      ...prev,
                      creditCard: { ...prev.creditCard, gatewayName: e.target.value }
                    }));
                    markChanged();
                  }}
                  className="w-full p-2.5 rounded-xl border border-slate-300 bg-white text-xs"
                />
              </div>

              <div>
                <label className="block text-slate-700 font-bold mb-1">رابط بوابة الدفع الإلكتروني (اختياري):</label>
                <input
                  type="url"
                  dir="ltr"
                  placeholder="https://buy.stripe.com/..."
                  value={settings.creditCard.paymentUrl || ''}
                  onChange={(e) => {
                    setSettings(prev => ({
                      ...prev,
                      creditCard: { ...prev.creditCard, paymentUrl: e.target.value }
                    }));
                    markChanged();
                  }}
                  className="w-full p-2.5 rounded-xl border border-slate-300 bg-white text-xs font-mono"
                />
              </div>

              <div>
                <label className="block text-slate-700 font-bold mb-1">إرشادات الدفع بالبطاقة:</label>
                <input
                  type="text"
                  value={settings.creditCard.instructions}
                  onChange={(e) => {
                    setSettings(prev => ({
                      ...prev,
                      creditCard: { ...prev.creditCard, instructions: e.target.value }
                    }));
                    markChanged();
                  }}
                  className="w-full p-2.5 rounded-xl border border-slate-300 bg-white text-xs"
                />
              </div>

              {/* تخصيص ظهور البطاقة البنكية حسب الدولة */}
              <div className="md:col-span-3">
                <PaymentMethodCountrySelector
                  methodName="البطاقة البنكية الإلكترونية"
                  countriesMode={settings.creditCard.countriesMode || 'all'}
                  allowedCountries={settings.creditCard.allowedCountries || []}
                  onChange={(mode, countries) => {
                    setSettings(prev => ({
                      ...prev,
                      creditCard: {
                        ...prev.creditCard,
                        countriesMode: mode,
                        allowedCountries: countries,
                      },
                    }));
                    markChanged();
                  }}
                />
              </div>
            </div>
          )}
        </div>

        {/* 4. بايبال (PayPal) وتكامل الدفع المباشر */}
        <div
          id="paypal-api-integration-section"
          data-testid="paypal-api-integration-section"
          className="p-5 rounded-3xl border border-slate-200 bg-slate-50/70 space-y-4 shadow-xs"
        >
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-3">
              <div className="w-10 h-10 rounded-2xl bg-sky-100 text-sky-600 flex items-center justify-center shrink-0">
                <DollarSign className="w-5 h-5" />
              </div>
              <div>
                <div className="flex items-center gap-2 flex-wrap">
                  <span className="font-bold text-sm text-slate-900 block">بوابة بايبال (PayPal API Integration)</span>
                  <span className="px-2 py-0.5 rounded-md text-[10px] font-bold bg-sky-100 text-sky-800 border border-sky-200">
                    REST API + Checkout
                  </span>
                  <span className="px-2 py-0.5 rounded-md text-[10px] font-black bg-indigo-100 text-indigo-800 border border-indigo-200">
                    عمولة مضافة +3.6% (يتحملها العميل)
                  </span>
                </div>
                <span className="text-[11px] text-slate-500">
                  تكامل آمن عبر الخادم (Backend) للدفع عبر PayPal والبطاقات البنكية المدعومة — تُضاف عمولة +3.6% تلقائياً فوق المبلغ الأصلي وتُستبعد العمليات الفاشلة والمستردة
                </span>
              </div>
            </div>

            <label className="relative inline-flex items-center cursor-pointer">
              <input
                type="checkbox"
                checked={settings.paypal.enabled}
                onChange={(e) => {
                  setSettings((prev) => ({
                    ...prev,
                    paypal: { ...prev.paypal, enabled: e.target.checked },
                  }));
                  markChanged();
                }}
                className="sr-only peer"
              />
              <div className="w-11 h-6 bg-slate-300 peer-focus:outline-none rounded-full peer peer-checked:after:translate-x-full peer-checked:after:border-white after:content-[''] after:absolute after:top-[2px] after:right-[2px] after:bg-white after:border-slate-300 after:border after:rounded-full after:h-5 after:w-5 after:transition-all peer-checked:bg-orange-600"></div>
              <span className="mr-2 text-xs font-bold text-slate-700">
                {settings.paypal.enabled ? 'مفعلة' : 'معطلة'}
              </span>
            </label>
          </div>

          {settings.paypal.enabled && (
            <div className="space-y-4 pt-3 border-t border-slate-200 text-xs">
              {/* Connection & Active Payment Mode Indicator Bar (LIVE vs TEST/SANDBOX) */}
              <div
                data-testid="support-paypal-mode-status-bar"
                className={`p-3.5 rounded-2xl border flex flex-col sm:flex-row sm:items-center justify-between gap-3 ${
                  paypalConfig.activeMode === 'live' && paypalConfig.isConnected
                    ? 'bg-emerald-50/90 border-emerald-300 text-emerald-950'
                    : paypalConfig.activeMode === 'sandbox'
                    ? 'bg-amber-50/90 border-amber-300 text-amber-950'
                    : 'bg-rose-50/90 border-rose-300 text-rose-950'
                }`}
              >
                <div className="flex items-center gap-2.5">
                  <span className="relative flex h-3 w-3 shrink-0">
                    {paypalConfig.isConnected && paypalConfig.activeMode === 'live' && (
                      <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-emerald-400 opacity-75"></span>
                    )}
                    <span
                      className={`relative inline-flex rounded-full h-3 w-3 ${
                        paypalConfig.isConnected && paypalConfig.activeMode === 'live'
                          ? 'bg-emerald-600'
                          : paypalConfig.activeMode === 'sandbox'
                          ? 'bg-amber-500'
                          : 'bg-rose-500'
                      }`}
                    ></span>
                  </span>
                  <div>
                    <span className="font-black text-xs block">
                      وضع الدفع النشط في المنصة:{' '}
                      <strong
                        className={
                          paypalConfig.activeMode === 'live' ? 'text-emerald-700' : 'text-amber-800'
                        }
                      >
                        {paypalConfig.activeMode === 'live'
                          ? 'LIVE — الدفع الحقيقي المباشر'
                          : 'TEST / SANDBOX — الوضع التجريبي'}
                      </strong>{' '}
                      ({paypalConfig.isConnected ? 'متصل ومفعّل بنجاح' : 'غير متصل'})
                    </span>
                    <span className="text-[10px] text-slate-600 block">
                      بوابة الخادم المعتمدة:{' '}
                      <span className="font-mono font-bold">
                        {paypalConfig.activeMode === 'live'
                          ? 'https://api-m.paypal.com'
                          : 'https://api-m.sandbox.paypal.com'}
                      </span>
                      {paypalConfig.liveVerifiedAt || paypalConfig.lastTestedAt
                        ? ` • آخر تحقق: ${new Date(
                            paypalConfig.liveVerifiedAt || paypalConfig.lastTestedAt || ''
                          ).toLocaleString('ar-MA')}`
                        : ''}
                    </span>
                  </div>
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  <span
                    className={`px-2.5 py-1 rounded-xl text-[10px] font-bold border ${
                      paypalConfig.liveVerified || (paypalConfig.activeMode === 'live' && paypalConfig.isConnected)
                        ? 'bg-emerald-100 text-emerald-800 border-emerald-300'
                        : 'bg-slate-100 text-slate-700 border-slate-300'
                    }`}
                  >
                    {paypalConfig.liveVerified
                      ? '✓ تم التحقق من LIVE (PayPal + البطاقات)'
                      : paypalConfig.activeMode === 'live' && paypalConfig.isConnected
                      ? '✓ مفاتيح LIVE متصلة (OAuth 2.0)'
                      : 'بانتظار فحص LIVE'}
                  </span>
                  <span
                    className={`px-2.5 py-1 rounded-xl text-[10px] font-bold font-mono border ${
                      paypalConfig.activeMode === 'live'
                        ? 'bg-emerald-700 text-white border-emerald-700'
                        : 'bg-amber-200 text-amber-950 border-amber-300'
                    }`}
                  >
                    {paypalConfig.activeMode === 'live' ? 'LIVE' : 'TEST / SANDBOX'}
                  </span>
                </div>
              </div>

              {/* PayPal REST API Credentials & Environment Section (No Frontend Secret Exposure) */}
              <div className="p-4 bg-white rounded-2xl border border-slate-200 space-y-4 shadow-2xs">
                <div className="flex flex-wrap items-center justify-between gap-2 pb-2 border-b border-slate-100">
                  <div className="flex items-center gap-2">
                    <Key className="w-4 h-4 text-orange-600" />
                    <span className="font-bold text-slate-800">
                      إدارة بيانات اعتماد PayPal REST API ({paypalConfig.mode === 'live' ? 'LIVE — الدفع الحقيقي' : 'TEST / SANDBOX — تجريبي'})
                    </span>
                  </div>
                  <span className="text-[10px] text-emerald-700 bg-emerald-50 border border-emerald-200 px-2.5 py-0.5 rounded-md font-bold flex items-center gap-1">
                    <ShieldCheck className="w-3.5 h-3.5 text-emerald-600" />
                    <span>مفاتيح المرور مشفرة ومحمية على الخادم فقط</span>
                  </span>
                </div>

                {/* Mode Selector: LIVE (Default) vs TEST / SANDBOX */}
                <div className="p-3 rounded-xl bg-slate-50 border border-slate-200 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                  <div>
                    <label className="block text-slate-800 font-bold mb-0.5">
                      وضع التشغيل وبيئة المعاملات (PAYPAL_MODE):
                    </label>
                    <span className="text-[11px] text-slate-600">
                      {paypalConfig.mode === 'live'
                        ? 'الوضع الافتراضي والرئيسي هو LIVE لمعالجة المدفوعات الحقيقية عبر PayPal والبطاقات البنكية في جميع أقسام المنصة.'
                        : 'وضع TEST / SANDBOX مخصص للاختبارات التقنية فقط ولا يعالج مدفوعات حقيقية.'}
                    </span>
                  </div>

                  <div className="flex items-center gap-2 p-1 bg-white rounded-xl border border-slate-200 shrink-0">
                    <button
                      type="button"
                      data-testid="paypal-mode-live-btn"
                      onClick={() => handleSwitchPayPalModeView('live')}
                      className={`px-3.5 py-1.5 rounded-lg font-bold text-xs transition-all cursor-pointer ${
                        paypalConfig.mode === 'live'
                          ? 'bg-emerald-600 text-white shadow-xs'
                          : 'text-slate-600 hover:text-slate-900'
                      }`}
                    >
                      LIVE (الدفع الحقيقي — الافتراضي)
                    </button>
                    <button
                      type="button"
                      data-testid="paypal-mode-sandbox-btn"
                      onClick={() => handleSwitchPayPalModeView('sandbox')}
                      className={`px-3.5 py-1.5 rounded-lg font-bold text-xs transition-all cursor-pointer ${
                        paypalConfig.mode === 'sandbox'
                          ? 'bg-amber-500 text-white shadow-xs'
                          : 'text-slate-600 hover:text-slate-900'
                      }`}
                    >
                      TEST / SANDBOX (تجريبي)
                    </button>
                  </div>
                </div>

                {/* 1. مفاتيح REST API (Client ID + Client Secret) */}
                <div className="grid grid-cols-1 md:grid-cols-2 gap-3.5">
                  {/* PayPal Client ID */}
                  <div>
                    <label className="block text-slate-700 font-bold mb-1">
                      مفتاح API ({paypalConfig.mode === 'live' ? 'PayPal LIVE Client ID' : 'PayPal Sandbox Client ID'}): *
                    </label>
                    <input
                      type="text"
                      dir="ltr"
                      data-testid="paypal-client-id-input"
                      placeholder={
                        paypalConfig.mode === 'live'
                          ? 'أدخل PayPal LIVE Client ID من لوحة PayPal Developer'
                          : 'أدخل PayPal Sandbox Client ID'
                      }
                      value={paypalConfig.clientId}
                      onChange={(e) => {
                        const val = e.target.value.trim();
                        setPaypalConfig((prev) => ({ ...prev, clientId: val }));
                        setSettings((prev) => ({
                          ...prev,
                          paypal: { ...prev.paypal, clientId: val },
                        }));
                      }}
                      className="w-full p-2.5 rounded-xl border border-slate-300 font-mono text-xs focus:ring-2 focus:ring-emerald-500 bg-white"
                      required
                    />
                    <span className="text-[10px] text-slate-500 mt-1 block">
                      {paypalConfig.mode === 'live'
                        ? 'مفتاح الإنتاج الحقيقي (LIVE) المعتمد للدفع عبر PayPal والبطاقات البنكية (Visa / Mastercard).'
                        : 'مفتاح الاختبار التجريبي (Sandbox) فقط.'}
                    </span>
                  </div>

                  {/* PayPal Client Secret (Write-Only) */}
                  <div>
                    <div className="flex items-center justify-between mb-1">
                      <label className="block text-slate-700 font-bold">
                        المفتاح السري ({paypalConfig.mode === 'live' ? 'LIVE Client Secret' : 'Sandbox Client Secret'}):
                      </label>
                      {paypalConfig.hasSecret && (
                        <span className="text-[10px] font-mono font-bold text-emerald-700 bg-emerald-50 px-2 py-0.5 rounded border border-emerald-200">
                          ✓ مفعّل بالخادم ({paypalConfig.secretMasked || '••••••••'})
                        </span>
                      )}
                    </div>
                    <input
                      type="password"
                      dir="ltr"
                      data-testid="paypal-client-secret-input"
                      placeholder={
                        paypalConfig.hasSecret
                          ? `${paypalConfig.secretMasked || '••••••••'} (محفوظ ومشفّر بالخادم — اكتب هنا لتحديثه)`
                          : 'أدخل PAYPAL_CLIENT_SECRET'
                      }
                      value={newApiSecretInput}
                      onChange={(e) => setNewApiSecretInput(e.target.value)}
                      className="w-full p-2.5 rounded-xl border border-slate-300 font-mono text-xs focus:ring-2 focus:ring-emerald-500 bg-white"
                    />
                    <span className="text-[10px] text-slate-500 mt-1 block">
                      يُحفظ المفتاح السري في الخادم الآمن فقط ولا يُخزن في الواجهة الأمامية أو GitHub إطلاقاً.
                    </span>
                  </div>
                </div>

                {/* 2. حساب التاجر + إعدادات Webhook الموثّقة */}
                <div className="p-3.5 rounded-2xl bg-slate-50 border border-slate-200 space-y-3">
                  <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 pb-2">
                    <span className="font-black text-xs text-slate-800">
                      {paypalConfig.mode === 'live'
                        ? 'حساب الأعمال الحقيقي (LIVE Merchant) وإشعارات Webhook الفورية'
                        : 'بيانات حساب الأعمال التجريبي (Sandbox Business Account)'}
                    </span>
                    <span
                      className={`text-[10px] font-bold px-2.5 py-0.5 rounded-full border ${
                        paypalConfig.mode === 'live'
                          ? 'text-emerald-800 bg-emerald-100 border-emerald-200'
                          : 'text-amber-800 bg-amber-100 border-amber-200'
                      }`}
                    >
                      {paypalConfig.mode === 'live' ? 'حساب تاجر LIVE' : 'حساب اختبار Sandbox'}
                    </span>
                  </div>

                  <div className="grid grid-cols-1 md:grid-cols-2 gap-3.5">
                    {/* Merchant Email */}
                    <div>
                      <label className="block text-slate-700 font-bold mb-1">
                        {paypalConfig.mode === 'live'
                          ? 'البريد الإلكتروني لحساب PayPal التجاري (LIVE):'
                          : 'اسم المستخدم (Sandbox Business Account):'}
                      </label>
                      <input
                        type="email"
                        dir="ltr"
                        data-testid="paypal-business-email-input"
                        placeholder={
                          paypalConfig.mode === 'live'
                            ? 'payments@syomax.com'
                            : 'sb-...@business.example.com'
                        }
                        value={paypalConfig.businessEmail}
                        onChange={(e) => {
                          const val = e.target.value.trim();
                          setPaypalConfig((prev) => ({ ...prev, businessEmail: val }));
                          setSettings((prev) => ({
                            ...prev,
                            paypal: { ...prev.paypal, email: val },
                          }));
                          markChanged();
                        }}
                        className="w-full p-2.5 rounded-xl border border-slate-300 font-mono text-xs focus:ring-2 focus:ring-emerald-500 bg-white"
                      />
                    </div>

                    {/* Webhook ID OR Sandbox Password */}
                    {paypalConfig.mode === 'live' ? (
                      <div>
                        <div className="flex items-center justify-between mb-1">
                          <label className="block text-slate-700 font-bold">
                            معرّف التحقق التلقائي (PayPal LIVE Webhook ID):
                          </label>
                          {paypalConfig.webhookConfigured && (
                            <span className="text-[10px] font-bold text-emerald-700 bg-emerald-50 px-2 py-0.5 rounded border border-emerald-200">
                              ✓ Webhook موثّق
                            </span>
                          )}
                        </div>
                        <div className="flex items-center gap-2">
                          <input
                            type="text"
                            dir="ltr"
                            data-testid="paypal-webhook-id-input"
                            placeholder="أدخل Webhook ID أو اضغط «تسجيل تلقائي»"
                            value={paypalConfig.webhookId}
                            onChange={(e) =>
                              setPaypalConfig((prev) => ({
                                ...prev,
                                webhookId: e.target.value.trim(),
                                webhookConfigured: Boolean(e.target.value.trim()),
                              }))
                            }
                            className="flex-1 p-2.5 rounded-xl border border-slate-300 font-mono text-xs focus:ring-2 focus:ring-emerald-500 bg-white"
                          />
                          <button
                            type="button"
                            onClick={handleRegisterPayPalWebhook}
                            disabled={isRegisteringWebhook}
                            className="px-3 py-2.5 rounded-xl bg-slate-900 hover:bg-slate-800 text-white font-bold text-[11px] shrink-0 cursor-pointer disabled:opacity-60 flex items-center gap-1"
                          >
                            {isRegisteringWebhook ? (
                              <Loader2 className="w-3.5 h-3.5 animate-spin" />
                            ) : (
                              <RefreshCw className="w-3.5 h-3.5" />
                            )}
                            <span>تسجيل Webhook</span>
                          </button>
                        </div>
                        {paypalConfig.recommendedWebhookUrl && (
                          <span className="text-[10px] text-slate-500 mt-1 block font-mono truncate" dir="ltr">
                            Endpoint: {paypalConfig.recommendedWebhookUrl}
                          </span>
                        )}
                      </div>
                    ) : (
                      <div>
                        <div className="flex items-center justify-between mb-1">
                          <label className="block text-slate-700 font-bold">
                            كلمة المرور (Sandbox Password):
                          </label>
                          {paypalConfig.hasSandboxPassword && (
                            <span className="text-[10px] font-mono font-bold text-emerald-700 bg-emerald-50 px-2 py-0.5 rounded border border-emerald-200">
                              ✓ محفوظة بالخادم ({paypalConfig.sandboxPasswordMasked || '••••••••'})
                            </span>
                          )}
                        </div>
                        <input
                          type="password"
                          dir="ltr"
                          data-testid="paypal-sandbox-password-input"
                          placeholder={
                            paypalConfig.hasSandboxPassword
                              ? `${paypalConfig.sandboxPasswordMasked || '••••••••'} (محفوظة بالخادم)`
                              : 'أدخل كلمة مرور حساب Sandbox'
                          }
                          value={newSandboxPasswordInput}
                          onChange={(e) => setNewSandboxPasswordInput(e.target.value)}
                          className="w-full p-2.5 rounded-xl border border-slate-300 font-mono text-xs focus:ring-2 focus:ring-amber-500 bg-white"
                        />
                      </div>
                    )}
                  </div>
                </div>

                {/* Server-Side Secret Protection Notice */}
                <div
                  className={`p-3.5 rounded-xl flex flex-col sm:flex-row sm:items-center justify-between gap-3 ${
                    paypalConfig.hasSecret
                      ? 'bg-slate-900 text-white'
                      : 'bg-rose-50 border border-rose-300 text-rose-950'
                  }`}
                >
                  <div className="flex items-start gap-2.5">
                    <Lock
                      className={`w-4 h-4 shrink-0 mt-0.5 ${
                        paypalConfig.hasSecret ? 'text-emerald-400' : 'text-rose-600'
                      }`}
                    />
                    <div className="space-y-0.5">
                      <span
                        className={`font-bold text-xs block ${
                          paypalConfig.hasSecret ? 'text-white' : 'text-rose-950'
                        }`}
                      >
                        {paypalConfig.hasSecret
                          ? `تم ربط وتفعيل بيانات اعتماد PayPal OAuth 2.0 (${
                              paypalConfig.secretSource === 'env_secrets'
                                ? 'من متغيرات البيئة Environment Variables'
                                : paypalConfig.secretSource === 'dotenv_file'
                                ? 'من ملف .env الآمن على الخادم'
                                : 'من خزنة الخادم المشفرة AES-256'
                            })`
                          : 'تنبيه: المفتاح السري (PAYPAL_CLIENT_SECRET) غير مضاف على الخادم حالياً'}
                      </span>
                      <p
                        className={`text-[11px] leading-relaxed ${
                          paypalConfig.hasSecret ? 'text-slate-300' : 'text-rose-800'
                        }`}
                      >
                        {paypalConfig.hasSecret
                          ? `تتم جميع عمليات إنشاء الطلبات وتأكيد الدفع عبر خادم المنصة الخلفي (Backend) بربط مباشر مع ${
                              paypalConfig.mode === 'live' ? 'api-m.paypal.com (LIVE)' : 'api-m.sandbox.paypal.com (SANDBOX)'
                            }.${
                              paypalConfig.persistentVaultActive
                                ? ' الإعدادات محفوظة بشكل دائم ولا تُفقد عند تحديث التطبيق أو إعادة نشره.'
                                : ''
                            }`
                          : 'أدخل PAYPAL_CLIENT_SECRET أعلاه ثم اضغط «حفظ وتفعيل» لتشغيل الدفع عبر PayPal والبطاقات البنكية في جميع أقسام المنصة.'}
                      </p>
                      {paypalConfig.vaultDecryptionWarning && (
                        <p className="text-[10px] font-bold text-amber-300 mt-1">
                          تنبيه: تعذر فك تشفير مفتاح سري قديم — يرجى إعادة إدخال PAYPAL_CLIENT_SECRET وحفظه لتحديث الخزنة المشفرة.
                        </p>
                      )}
                    </div>
                  </div>
                  <span
                    className={`px-3 py-1.5 rounded-lg font-bold text-[10px] shrink-0 text-center ${
                      paypalConfig.hasSecret
                        ? 'bg-emerald-500/20 border border-emerald-400/30 text-emerald-200'
                        : 'bg-rose-100 border border-rose-300 text-rose-900'
                    }`}
                  >
                    {paypalConfig.hasSecret
                      ? paypalConfig.mode === 'live'
                        ? '✓ مفاتيح LIVE مفعّلة بالخادم'
                        : '✓ مفاتيح Sandbox مفعّلة بالخادم'
                      : 'مطلوب API Secret Key'}
                  </span>
                </div>

                {/* Action Buttons: Verify LIVE/Sandbox, Test OAuth & Save Config */}
                <div className="pt-3 border-t border-slate-100 flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-2">
                    {paypalConfig.mode === 'live' ? (
                      <button
                        type="button"
                        onClick={handleRunLiveVerificationSuite}
                        disabled={isTestingLiveReadiness}
                        data-testid="run-paypal-live-verification-btn"
                        className="px-4 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white font-bold text-xs transition-all flex items-center gap-2 cursor-pointer shadow-xs disabled:opacity-60"
                      >
                        {isTestingLiveReadiness ? (
                          <>
                            <Loader2 className="w-3.5 h-3.5 animate-spin text-white" />
                            <span>جاري فحص جاهزية LIVE (5 خطوات)...</span>
                          </>
                        ) : (
                          <>
                            <ShieldCheck className="w-3.5 h-3.5" />
                            <span>فحص جاهزية الدفع الحقيقي LIVE (PayPal + البطاقات)</span>
                          </>
                        )}
                      </button>
                    ) : (
                      <>
                        <button
                          type="button"
                          onClick={handleRunSandboxVerificationSuite}
                          disabled={isTestingSandboxFlows}
                          data-testid="run-paypal-sandbox-tests-btn"
                          className="px-4 py-2 rounded-xl bg-sky-600 hover:bg-sky-700 text-white font-bold text-xs transition-all flex items-center gap-2 cursor-pointer shadow-xs"
                        >
                          {isTestingSandboxFlows ? (
                            <>
                              <Loader2 className="w-3.5 h-3.5 animate-spin text-white" />
                              <span>جاري فحص Sandbox...</span>
                            </>
                          ) : (
                            <>
                              <ShieldCheck className="w-3.5 h-3.5" />
                              <span>اختبار PayPal والبطاقات (Sandbox)</span>
                            </>
                          )}
                        </button>
                        <button
                          type="button"
                          onClick={() => setShowInteractiveSandboxPreview((prev) => !prev)}
                          data-testid="toggle-interactive-paypal-test-btn"
                          className="px-3.5 py-2 rounded-xl border border-sky-300 bg-sky-50 hover:bg-sky-100 text-sky-900 font-bold text-xs transition-all flex items-center gap-1.5 cursor-pointer"
                        >
                          <CreditCard className="w-3.5 h-3.5 text-sky-700" />
                          <span>
                            {showInteractiveSandboxPreview
                              ? 'إخفاء نافذة تجربة الدفع'
                              : 'تجربة تفاعلية (Sandbox)'}
                          </span>
                        </button>
                      </>
                    )}
                  </div>

                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      onClick={handleTestPayPalConnection}
                      disabled={isTestingPayPal}
                      data-testid="test-paypal-connection-btn"
                      className="px-4 py-2 rounded-xl border border-slate-300 hover:bg-slate-50 text-slate-700 font-bold text-xs transition-all flex items-center gap-2 cursor-pointer shadow-2xs"
                    >
                      {isTestingPayPal ? (
                        <>
                          <Loader2 className="w-3.5 h-3.5 animate-spin text-emerald-600" />
                          <span>جاري اختبار OAuth...</span>
                        </>
                      ) : (
                        <>
                          <RefreshCw className="w-3.5 h-3.5" />
                          <span>اختبار الاتصال بـ PayPal</span>
                        </>
                      )}
                    </button>

                    <button
                      type="button"
                      onClick={handleSavePayPalConfig}
                      disabled={isSavingPayPal}
                      data-testid="save-paypal-config-btn"
                      className={`px-5 py-2 rounded-xl text-white font-bold text-xs transition-all flex items-center gap-2 cursor-pointer shadow-sm ${
                        paypalConfig.mode === 'live'
                          ? 'bg-emerald-700 hover:bg-emerald-800 shadow-emerald-700/20'
                          : 'bg-amber-600 hover:bg-amber-700 shadow-amber-600/20'
                      }`}
                    >
                      {isSavingPayPal ? (
                        <>
                          <Loader2 className="w-3.5 h-3.5 animate-spin text-white" />
                          <span>جاري الحفظ والتفعيل...</span>
                        </>
                      ) : (
                        <>
                          <Save className="w-3.5 h-3.5" />
                          <span>
                            {paypalConfig.mode === 'live'
                              ? 'حفظ وتفعيل الدفع الحقيقي (LIVE)'
                              : 'حفظ وتفعيل الوضع التجريبي (Sandbox)'}
                          </span>
                        </>
                      )}
                    </button>
                  </div>
                </div>

                {/* Verification Suite Report (LIVE or Sandbox) */}
                {(() => {
                  const activeReport =
                    paypalConfig.mode === 'live'
                      ? paypalConfig.lastLiveTestReport
                      : paypalConfig.lastTestReport;
                  if (!activeReport || activeReport.length === 0) return null;
                  return (
                    <div
                      data-testid="paypal-verification-report"
                      className="p-3.5 rounded-2xl bg-slate-50 border border-slate-200 space-y-2"
                    >
                      <div className="flex items-center justify-between">
                        <span className="font-black text-slate-800 text-xs">
                          {paypalConfig.mode === 'live'
                            ? 'تقرير التحقق من جاهزية الدفع الحقيقي LIVE (PayPal + البطاقات البنكية + Webhooks):'
                            : 'تقرير التحقق في بيئة Sandbox (Backend Verification):'}
                        </span>
                        <span className="text-[10px] font-bold text-emerald-700 bg-emerald-100 px-2 py-0.5 rounded">
                          مؤكد عبر الخادم الآمن
                        </span>
                      </div>
                      <div className="grid grid-cols-1 md:grid-cols-2 gap-2">
                        {activeReport.map((item) => (
                          <div
                            key={item.step}
                            className={`p-2.5 rounded-xl border flex items-start gap-2 ${
                              item.passed
                                ? 'bg-white border-emerald-200 text-slate-800'
                                : 'bg-rose-50 border-rose-200 text-rose-900'
                            }`}
                          >
                            <CheckCircle2
                              className={`w-4 h-4 shrink-0 mt-0.5 ${
                                item.passed ? 'text-emerald-600' : 'text-rose-600'
                              }`}
                            />
                            <div>
                              <div className="font-bold text-[11px]">{item.title}</div>
                              <div className="text-[10px] text-slate-500 mt-0.5 leading-relaxed">
                                {item.details}
                              </div>
                            </div>
                          </div>
                        ))}
                      </div>
                    </div>
                  );
                })()}

                {/* Interactive Sandbox Checkout Tester (PayPal Wallet + Supported Bank Cards) */}
                {showInteractiveSandboxPreview && (
                  <div className="p-4 rounded-2xl bg-sky-50/70 border border-sky-200 space-y-3">
                    <div className="flex items-center justify-between">
                      <div>
                        <h5 className="font-black text-xs text-slate-900">
                          بيئة الاختبار التفاعلية (PayPal Sandbox & البطاقات البنكية المدعومة)
                        </h5>
                        <p className="text-[11px] text-slate-600 mt-0.5">
                          اختبر الدفع الفعلي بمبلغ تجريبي (100 درهم ≈ 10.00 USD) عبر حساب PayPal التجريبي أو البطاقة البنكية. لا تُعتبر أي عملية ناجحة إلا بعد تأكيد COMPLETED من PayPal.
                        </p>
                      </div>
                      <span className="px-2.5 py-1 rounded-lg bg-amber-100 text-amber-900 font-mono text-[10px] font-bold">
                        {paypalConfig.businessEmail}
                      </span>
                    </div>

                    <div className="max-w-md mx-auto bg-white p-4 rounded-2xl border border-slate-200 shadow-2xs">
                      <PayPalCheckoutButton
                        amount={100}
                        currency="MAD"
                        supporterName="اختبار الإدارة العامة (Sandbox)"
                        supporterMessage="اختبار تكامل PayPal والبطاقات البنكية المدعومة"
                        type="both"
                        disableAutoSnapshot={true}
                        onSuccess={(donation) => {
                          loadDonations();
                          loadPayPalConfig();
                          onShowToast(
                            `تم تأكيد عملية الدفع التجريبية من PayPal بنجاح (رقم العملية: ${
                              donation.transactionId || donation.paypalOrderId
                            })`,
                            'success'
                          );
                        }}
                        onError={(errMsg) => {
                          onShowToast(errMsg, 'error');
                        }}
                      />
                    </div>
                  </div>
                )}
              </div>

              {/* Instructions for Supporters */}
              <div className="grid grid-cols-1 md:grid-cols-2 gap-3 pt-1">
                <div>
                  <label className="block text-slate-700 font-bold mb-1">
                    البريد الإلكتروني لحساب PayPal المعتمد:
                  </label>
                  <input
                    type="email"
                    dir="ltr"
                    value={settings.paypal.email}
                    onChange={(e) => {
                      const val = e.target.value.trim();
                      setSettings((prev) => ({
                        ...prev,
                        paypal: { ...prev.paypal, email: val },
                      }));
                      setPaypalConfig((prev) => ({ ...prev, businessEmail: val }));
                      markChanged();
                    }}
                    className="w-full p-2.5 rounded-xl border border-slate-300 bg-white text-xs font-mono"
                  />
                </div>

                <div>
                  <label className="block text-slate-700 font-bold mb-1">إرشادات الدفع للمساهمين:</label>
                  <input
                    type="text"
                    value={settings.paypal.instructions}
                    onChange={(e) => {
                      setSettings((prev) => ({
                        ...prev,
                        paypal: { ...prev.paypal, instructions: e.target.value },
                      }));
                      markChanged();
                    }}
                    className="w-full p-2.5 rounded-xl border border-slate-300 bg-white text-xs"
                  />
                </div>
              </div>

              {/* تخصيص ظهور بايبال حسب الدولة */}
              <div className="pt-2 border-t border-slate-200">
                <PaymentMethodCountrySelector
                  methodName="بوابة بايبال (PayPal)"
                  countriesMode={settings.paypal.countriesMode || 'all'}
                  allowedCountries={settings.paypal.allowedCountries || []}
                  onChange={(mode, countries) => {
                    setSettings((prev) => ({
                      ...prev,
                      paypal: {
                        ...prev.paypal,
                        countriesMode: mode,
                        allowedCountries: countries,
                      },
                    }));
                    markChanged();
                  }}
                />
              </div>
            </div>
          )}
        </div>

        {/* 5. طرق الدفع المخصصة المضافة (Custom Payment Methods) */}
        {settings.customMethods.length > 0 && (
          <div className="space-y-3 pt-2">
            <h4 className="text-xs font-bold text-slate-500">طرق الدفع الإضافية المخصصة ({settings.customMethods.length}):</h4>
            <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
              {settings.customMethods.map((method) => (
                <div
                  key={method.id}
                  className="p-4 rounded-2xl border border-slate-200 bg-slate-50 flex items-start justify-between gap-3 shadow-xs hover:border-orange-300 transition-colors"
                >
                  <div className="space-y-1.5 flex-1 min-w-0">
                    <div className="flex items-center gap-2 flex-wrap">
                      <span className="font-bold text-sm text-slate-900">{method.name}</span>
                      <span className={`px-2 py-0.5 rounded-full text-[10px] font-bold ${
                        method.enabled ? 'bg-emerald-100 text-emerald-800' : 'bg-slate-200 text-slate-600'
                      }`}>
                        {method.enabled ? 'مفعلة' : 'معطلة'}
                      </span>
                      {method.countriesMode === 'specific' ? (
                        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-bold bg-amber-100 text-amber-900 border border-amber-200">
                          <MapPin className="w-3 h-3 text-amber-600" />
                          <span>مخصصة لـ ({method.allowedCountries?.length || 0}) دول</span>
                        </span>
                      ) : (
                        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-bold bg-emerald-50 text-emerald-800 border border-emerald-200">
                          <Globe className="w-3 h-3 text-emerald-600" />
                          <span>جميع الدول</span>
                        </span>
                      )}
                      {method.paymentUrl && (
                        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-bold bg-orange-100 text-orange-800 border border-orange-200">
                          <Link2 className="w-3 h-3 text-orange-600" />
                          <span>رابط مباشر</span>
                        </span>
                      )}
                    </div>
                    {method.paymentUrl && (
                      <div className="flex items-center gap-1.5 text-xs text-orange-700 bg-orange-50/80 px-2.5 py-1 rounded-lg border border-orange-200/60 font-mono" dir="ltr">
                        <Globe className="w-3 h-3 shrink-0 text-orange-500" />
                        <span className="truncate max-w-[220px]" title={method.paymentUrl}>{method.paymentUrl}</span>
                        <button
                          type="button"
                          onClick={() => {
                            const url = method.paymentUrl?.startsWith('http') ? method.paymentUrl : `https://${method.paymentUrl}`;
                            window.open(url, '_blank', 'noopener,noreferrer');
                          }}
                          className="text-orange-600 hover:text-orange-800 p-0.5 ml-auto cursor-pointer"
                          title="تجربة فتح الرابط في نافذة جديدة"
                        >
                          <ExternalLink className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    )}
                    {method.accountNumber && (
                      <p className="text-xs text-slate-600 font-mono" dir="ltr">
                        {method.accountNumber}
                      </p>
                    )}
                    {method.instructions && (
                      <p className="text-[11px] text-slate-500 line-clamp-2">
                        {method.instructions}
                      </p>
                    )}
                  </div>

                  <div className="flex items-center gap-1 shrink-0 pt-0.5">
                    <button
                      type="button"
                      onClick={() => handleToggleCustomMethod(method.id)}
                      className={`px-2.5 py-1 rounded-lg text-xs font-bold cursor-pointer transition-colors ${
                        method.enabled ? 'bg-amber-100 text-amber-800 hover:bg-amber-200' : 'bg-emerald-100 text-emerald-800 hover:bg-emerald-200'
                      }`}
                    >
                      {method.enabled ? 'تعطيل' : 'تفعيل'}
                    </button>
                    <button
                      type="button"
                      onClick={() => handleOpenEditCustomMethod(method)}
                      className="p-1.5 text-slate-500 hover:text-orange-600 hover:bg-orange-50 rounded-lg cursor-pointer transition-colors"
                      title="تعديل"
                    >
                      <Edit2 className="w-3.5 h-3.5" />
                    </button>
                    <button
                      type="button"
                      onClick={() => handleDeleteCustomMethod(method.id)}
                      className="p-1.5 text-slate-400 hover:text-rose-600 hover:bg-rose-50 rounded-lg cursor-pointer transition-colors"
                      title="حذف"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>
              ))}
            </div>
          </div>
        )}
      </div>

      {/* ================= SECTION 3: إعدادات صفحة تأكيد نجاح الدفع والشكر ================= */}
      <div
        id="section-payment-confirmation-settings"
        className="bg-white rounded-3xl p-6 border border-slate-200 shadow-sm space-y-6"
      >
        <div className="flex flex-col md:flex-row md:items-center justify-between gap-4 pb-4 border-b border-slate-100">
          <div>
            <h3 className="text-lg font-black text-slate-900 flex items-center gap-2">
              <FileCheck className="w-5 h-5 text-emerald-600" />
              <span>إعدادات صفحة تأكيد نجاح الدفع والشكر (PayPal والبطاقات البنكية)</span>
            </h3>
            <p className="text-xs text-slate-500 mt-1 leading-relaxed">
              تُعرض هذه الصفحة تلقائياً بعد التحقق الفعلي من نجاح الدفع عبر PayPal أو البطاقة البنكية في جميع أقسام المنصة. لا تُفتح الصفحة إطلاقاً لأي عملية غير مؤكدة من الخادم وبوابة الدفع.
            </p>
          </div>

          <div className="flex items-center gap-2.5 shrink-0">
            <label className="inline-flex items-center gap-2.5 px-4 py-2.5 rounded-2xl border border-slate-200 bg-slate-50 cursor-pointer select-none">
              <input
                type="checkbox"
                checked={confirmationDraft.enabled}
                onChange={(e) => updateConfirmationDraft({ enabled: e.target.checked })}
                className="w-4 h-4 rounded text-emerald-600 focus:ring-emerald-500 cursor-pointer"
              />
              <span className="text-xs font-black text-slate-800">
                {confirmationDraft.enabled ? 'مفعّلة لجميع عمليات الدفع' : 'معطّلة (استخدام التنبيه المصغّر)'}
              </span>
            </label>
          </div>
        </div>

        {/* Copy Page Link for PayPal Auto Return */}
        <div className="rounded-2xl bg-emerald-50/70 border border-emerald-200 p-4 space-y-2.5">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
            <div className="flex items-center gap-2 text-emerald-950 font-black text-xs sm:text-sm">
              <Link2 className="w-4 h-4 text-emerald-700 shrink-0" />
              <span>رابط صفحة تأكيد الدفع لإعداده في PayPal (Return URL / Auto Return):</span>
            </div>
            <button
              type="button"
              onClick={handleCopyConfirmationUrl}
              className={`inline-flex items-center justify-center gap-1.5 px-4 py-2 rounded-xl font-black text-xs transition-all cursor-pointer shrink-0 ${
                copiedConfirmationUrl
                  ? 'bg-emerald-700 text-white shadow-sm'
                  : 'bg-emerald-600 hover:bg-emerald-700 text-white shadow-sm'
              }`}
            >
              {copiedConfirmationUrl ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
              <span>{copiedConfirmationUrl ? 'تم نسخ الرابط' : 'نسخ رابط الصفحة'}</span>
            </button>
          </div>
          <div className="flex items-center gap-2 bg-white border border-emerald-200/80 rounded-xl px-3.5 py-2.5 font-mono text-xs text-slate-800 select-all overflow-x-auto" dir="ltr">
            <Globe className="w-3.5 h-3.5 text-emerald-600 shrink-0" />
            <span className="truncate">{confirmationPageUrl}</span>
          </div>
          <p className="text-[11px] text-emerald-900/80 leading-relaxed flex items-start gap-1.5">
            <ShieldCheck className="w-3.5 h-3.5 text-emerald-700 shrink-0 mt-0.5" />
            <span>
              انسخ هذا الرابط وضعه في إعدادات Auto Return داخل حساب PayPal Business. عند رجوع العميل عبر الرابط، يتحقق خادم المنصة تلقائياً من معرّف المعاملة عبر PayPal API قبل عرض صفحة التأكيد.
            </span>
          </p>
        </div>

        {/* Configuration + Live Preview Split Grid */}
        <div className="grid grid-cols-1 xl:grid-cols-12 gap-6 items-start">
          {/* Controls Column (5 cols on xl) */}
          <div className="xl:col-span-5 space-y-5">
            {/* Texts */}
            <div className="rounded-2xl border border-slate-200 bg-slate-50/70 p-4 space-y-3">
              <div className="flex items-center justify-between">
                <h4 className="text-xs font-black text-slate-800">النصوص والرسائل المعروضة للعميل</h4>
                <button
                  type="button"
                  onClick={handleResetConfirmationDefaults}
                  className="inline-flex items-center gap-1 text-[11px] font-bold text-slate-600 hover:text-orange-700 cursor-pointer"
                >
                  <RotateCcw className="w-3 h-3" />
                  <span>استعادة الافتراضي</span>
                </button>
              </div>

              <div>
                <label className="block text-[11px] font-bold text-slate-700 mb-1">عنوان الصفحة الرئيسي:</label>
                <input
                  type="text"
                  value={confirmationDraft.title}
                  onChange={(e) => updateConfirmationDraft({ title: e.target.value })}
                  className="w-full p-2.5 rounded-xl border border-slate-300 bg-white text-xs font-bold focus:ring-2 focus:ring-emerald-500"
                />
              </div>

              <div>
                <label className="block text-[11px] font-bold text-slate-700 mb-1">العنوان الفرعي (أسفل العنوان):</label>
                <input
                  type="text"
                  value={confirmationDraft.subtitle}
                  onChange={(e) => updateConfirmationDraft({ subtitle: e.target.value })}
                  className="w-full p-2.5 rounded-xl border border-slate-300 bg-white text-xs focus:ring-2 focus:ring-emerald-500"
                />
              </div>

              <div>
                <label className="block text-[11px] font-bold text-slate-700 mb-1">رسالة الشكر والتقدير:</label>
                <textarea
                  rows={3}
                  value={confirmationDraft.thankYouMessage}
                  onChange={(e) => updateConfirmationDraft({ thankYouMessage: e.target.value })}
                  className="w-full p-2.5 rounded-xl border border-slate-300 bg-white text-xs leading-relaxed focus:ring-2 focus:ring-emerald-500"
                />
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                <div>
                  <label className="block text-[11px] font-bold text-slate-700 mb-1">عنوان قسم التفاصيل:</label>
                  <input
                    type="text"
                    value={confirmationDraft.detailsHeading}
                    onChange={(e) => updateConfirmationDraft({ detailsHeading: e.target.value })}
                    className="w-full p-2.5 rounded-xl border border-slate-300 bg-white text-xs"
                  />
                </div>
                <div>
                  <label className="block text-[11px] font-bold text-slate-700 mb-1">نص زر العودة للمنصة:</label>
                  <input
                    type="text"
                    value={confirmationDraft.returnButtonText}
                    onChange={(e) => updateConfirmationDraft({ returnButtonText: e.target.value })}
                    className="w-full p-2.5 rounded-xl border border-slate-300 bg-white text-xs"
                  />
                </div>
              </div>

              <div>
                <label className="block text-[11px] font-bold text-slate-700 mb-1">ملاحظة التذييل (أسفل البطاقة):</label>
                <input
                  type="text"
                  value={confirmationDraft.footerNote}
                  onChange={(e) => updateConfirmationDraft({ footerNote: e.target.value })}
                  className="w-full p-2.5 rounded-xl border border-slate-300 bg-white text-xs"
                />
              </div>
            </div>

            {/* Logo Upload / URL */}
            <div className="rounded-2xl border border-slate-200 bg-slate-50/70 p-4 space-y-3">
              <div className="flex items-center justify-between">
                <h4 className="text-xs font-black text-slate-800 flex items-center gap-1.5">
                  <ImageIcon className="w-4 h-4 text-emerald-600" />
                  <span>شعار صفحة التأكيد</span>
                </h4>
                {confirmationDraft.logoUrl && (
                  <button
                    type="button"
                    onClick={() => {
                      updateConfirmationDraft({ logoUrl: '' });
                      onShowToast('تمت إزالة الشعار المخصص واستعادة الشعار الافتراضي.', 'info');
                    }}
                    className="text-[11px] font-bold text-rose-600 hover:text-rose-800 cursor-pointer flex items-center gap-1"
                  >
                    <Trash2 className="w-3 h-3" />
                    <span>إزالة الشعار</span>
                  </button>
                )}
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <label className="inline-flex items-center gap-2 px-3.5 py-2 rounded-xl bg-white border border-slate-300 hover:border-emerald-500 text-xs font-bold text-slate-700 cursor-pointer transition-colors">
                  {isUploadingConfirmationLogo ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin text-emerald-600" />
                  ) : (
                    <Upload className="w-3.5 h-3.5 text-emerald-600" />
                  )}
                  <span>{isUploadingConfirmationLogo ? 'جارٍ رفع الشعار...' : 'رفع صورة شعار'}</span>
                  <input
                    type="file"
                    accept="image/png,image/jpeg,image/jpg,image/webp"
                    onChange={handleConfirmationLogoUpload}
                    disabled={isUploadingConfirmationLogo}
                    className="hidden"
                  />
                </label>

                <input
                  type="text"
                  dir="ltr"
                  placeholder="أو الصق رابط صورة الشعار (https://...)"
                  value={confirmationDraft.logoUrl}
                  onChange={(e) => updateConfirmationDraft({ logoUrl: e.target.value })}
                  className="flex-1 min-w-[180px] p-2 rounded-xl border border-slate-300 bg-white text-xs font-mono"
                />
              </div>

              {confirmationLogoError && (
                <p className="text-[11px] font-bold text-rose-600">{confirmationLogoError}</p>
              )}
            </div>

            {/* Colors & Display Options */}
            <div className="rounded-2xl border border-slate-200 bg-slate-50/70 p-4 space-y-4">
              <div className="flex items-center justify-between">
                <h4 className="text-xs font-black text-slate-800 flex items-center gap-1.5">
                  <Palette className="w-4 h-4 text-emerald-600" />
                  <span>الألوان والمظهر</span>
                </h4>
                <div className="flex items-center gap-1.5">
                  {[
                    { label: 'أخضر', primary: '#059669', bg: '#f8fafc', card: '#ffffff', text: '#0f172a' },
                    { label: 'أزرق', primary: '#1d4ed8', bg: '#f1f5f9', card: '#ffffff', text: '#0f172a' },
                    { label: 'عنابي', primary: '#b45309', bg: '#fffbeb', card: '#ffffff', text: '#1e293b' },
                    { label: 'داكن', primary: '#10b981', bg: '#0f172a', card: '#1e293b', text: '#f8fafc' },
                  ].map((preset) => (
                    <button
                      key={preset.label}
                      type="button"
                      onClick={() =>
                        updateConfirmationDraft({
                          primaryColor: preset.primary,
                          backgroundColor: preset.bg,
                          cardColor: preset.card,
                          textColor: preset.text,
                        })
                      }
                      className="px-2 py-1 rounded-lg bg-white border border-slate-200 hover:border-slate-400 text-[10px] font-bold text-slate-700 cursor-pointer"
                    >
                      {preset.label}
                    </button>
                  ))}
                </div>
              </div>

              <div className="grid grid-cols-2 gap-3">
                {[
                  { key: 'primaryColor' as const, label: 'اللون الرئيسي' },
                  { key: 'backgroundColor' as const, label: 'لون الخلفية' },
                  { key: 'cardColor' as const, label: 'لون البطاقة' },
                  { key: 'textColor' as const, label: 'لون النص' },
                ].map((cItem) => (
                  <div key={cItem.key} className="bg-white rounded-xl border border-slate-200 p-2.5">
                    <label className="block text-[11px] font-bold text-slate-700 mb-1.5">{cItem.label}</label>
                    <div className="flex items-center gap-2">
                      <input
                        type="color"
                        value={confirmationDraft[cItem.key]}
                        onChange={(e) => updateConfirmationDraft({ [cItem.key]: e.target.value })}
                        className="w-8 h-8 rounded-lg border border-slate-200 cursor-pointer p-0.5 bg-white"
                      />
                      <input
                        type="text"
                        dir="ltr"
                        value={confirmationDraft[cItem.key]}
                        onChange={(e) => updateConfirmationDraft({ [cItem.key]: e.target.value })}
                        className="w-full p-1.5 rounded-lg border border-slate-200 text-[11px] font-mono"
                      />
                    </div>
                  </div>
                ))}
              </div>

              <div className="pt-2 border-t border-slate-200 space-y-2 text-xs">
                <div className="font-bold text-slate-700 text-[11px]">العناصر المعروضة في بطاقة المعاملة:</div>
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                  <label className="flex items-center gap-2 bg-white p-2 rounded-xl border border-slate-200 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={confirmationDraft.showAmount}
                      onChange={(e) => updateConfirmationDraft({ showAmount: e.target.checked })}
                      className="w-3.5 h-3.5 text-emerald-600 rounded"
                    />
                    <span className="font-bold text-[11px]">مبلغ العملية</span>
                  </label>
                  <label className="flex items-center gap-2 bg-white p-2 rounded-xl border border-slate-200 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={confirmationDraft.showPaymentMethod}
                      onChange={(e) => updateConfirmationDraft({ showPaymentMethod: e.target.checked })}
                      className="w-3.5 h-3.5 text-emerald-600 rounded"
                    />
                    <span className="font-bold text-[11px]">طريقة الدفع</span>
                  </label>
                  <label className="flex items-center gap-2 bg-white p-2 rounded-xl border border-slate-200 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={confirmationDraft.showTransactionId}
                      onChange={(e) => updateConfirmationDraft({ showTransactionId: e.target.checked })}
                      className="w-3.5 h-3.5 text-emerald-600 rounded"
                    />
                    <span className="font-bold text-[11px]">رقم المعاملة</span>
                  </label>
                </div>

                <div className="flex flex-wrap items-center justify-between gap-2 bg-white p-2.5 rounded-xl border border-slate-200">
                  <label className="flex items-center gap-2 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={confirmationDraft.autoRedirectEnabled}
                      onChange={(e) => updateConfirmationDraft({ autoRedirectEnabled: e.target.checked })}
                      className="w-3.5 h-3.5 text-emerald-600 rounded"
                    />
                    <span className="font-bold text-[11px]">إعادة توجيه تلقائية بعد العرض</span>
                  </label>
                  {confirmationDraft.autoRedirectEnabled && (
                    <div className="flex items-center gap-1.5">
                      <span className="text-[11px] text-slate-500">المدة (ثوانٍ):</span>
                      <input
                        type="number"
                        min={3}
                        max={60}
                        value={confirmationDraft.autoRedirectSeconds}
                        onChange={(e) =>
                          updateConfirmationDraft({
                            autoRedirectSeconds: Math.max(3, Math.min(60, Number(e.target.value) || 8)),
                          })
                        }
                        className="w-16 p-1 rounded-lg border border-slate-300 text-xs font-mono text-center"
                      />
                    </div>
                  )}
                </div>
              </div>
            </div>
          </div>

          {/* Live Preview Column (7 cols on xl) */}
          <div className="xl:col-span-7 space-y-3">
            <div className="flex items-center justify-between bg-slate-900 text-white px-4 py-3 rounded-2xl">
              <div className="flex items-center gap-2">
                <Eye className="w-4 h-4 text-emerald-400" />
                <span className="text-xs font-black">معاينة مباشرة للصفحة قبل النشر</span>
              </div>
              <button
                type="button"
                onClick={() => setShowFullScreenConfirmationPreview(true)}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-white/15 hover:bg-white/25 text-white text-[11px] font-bold cursor-pointer transition-colors"
              >
                <Maximize2 className="w-3.5 h-3.5" />
                <span>معاينة ملء الشاشة</span>
              </button>
            </div>

            <PaymentConfirmationPage
              mode="preview"
              fullScreen={false}
              config={confirmationDraft}
              onReturn={() => {
                onShowToast('هذه معاينة مباشرة لزر العودة إلى المنصة.', 'info');
              }}
            />
          </div>
        </div>
      </div>

      {/* Floating / Bottom Save Bar */}
      <div className="p-4 bg-slate-900 text-white rounded-2xl flex items-center justify-between shadow-lg sticky bottom-4 z-20">
        <div className="flex items-center gap-2 text-xs">
          <Sliders className="w-4 h-4 text-orange-400" />
          <span>
            {hasUnsavedChanges
              ? 'توجد تعديلات غير محفوظة، اضغط على زر الحفظ لحفظها دائمياً في قاعدة البيانات.'
              : 'كافة إعدادات دعم المنصة محفوظة ومزامنة بنجاح.'}
          </span>
        </div>

        <button
          type="button"
          onClick={handleSaveAll}
          disabled={isSaving}
          className={`px-6 py-2.5 rounded-xl font-bold text-xs transition-all flex items-center gap-2 cursor-pointer ${
            hasUnsavedChanges
              ? 'bg-orange-600 hover:bg-orange-700 text-white ring-2 ring-orange-400 animate-pulse'
              : 'bg-emerald-600 hover:bg-emerald-700 text-white'
          }`}
        >
          <Save className="w-4 h-4" />
          <span>حفظ التعديلات</span>
        </button>
      </div>
      </>
      )}

      {/* ================= MODAL: ADD / EDIT CUSTOM PAYMENT METHOD ================= */}
      {showAddCustomModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/60 backdrop-blur-xs animate-fade-in overflow-y-auto">
          <div className="bg-white rounded-3xl p-6 max-w-lg w-full border border-slate-200 shadow-2xl space-y-4 text-right my-8 max-h-[90vh] overflow-y-auto">
            <div className="flex items-center justify-between pb-3 border-b border-slate-100 sticky top-0 bg-white z-10">
              <h4 className="font-black text-base text-slate-900 flex items-center gap-2">
                <CreditCard className="w-5 h-5 text-orange-600" />
                <span>{editingCustomMethodId ? 'تعديل طريقة الدفع' : 'إضافة طريقة دفع جديدة'}</span>
              </h4>
              <button
                type="button"
                onClick={() => setShowAddCustomModal(false)}
                className="text-slate-400 hover:text-slate-600 p-1.5 rounded-full hover:bg-slate-100 transition-colors"
              >
                ✕
              </button>
            </div>

            <form onSubmit={handleSaveCustomMethod} className="space-y-3.5 text-xs">
              {/* اسم طريقة الدفع */}
              <div>
                <label className="block font-bold text-slate-800 mb-1">
                  اسم طريقة الدفع (مثال: PayPal، سترايب، بريد بنك، وفاش كاش): *
                </label>
                <input
                  type="text"
                  required
                  placeholder="مثال: حساب PayPal المباشر / Stripe / بريد بنك"
                  value={customMethodForm.name}
                  onChange={(e) => setCustomMethodForm(prev => ({ ...prev, name: e.target.value }))}
                  className="w-full p-2.5 rounded-xl border border-slate-300 text-xs focus:ring-2 focus:ring-orange-500 focus:border-orange-500"
                />
              </div>

              {/* رابط الدفع المخصص */}
              <div className="p-3 bg-orange-50/70 border border-orange-200 rounded-2xl space-y-1.5">
                <div className="flex items-center justify-between">
                  <label className="block font-black text-orange-950 flex items-center gap-1.5">
                    <Link2 className="w-4 h-4 text-orange-600" />
                    <span>رابط الدفع المباشر (مثل رابط PayPal أو صفحة الدفع):</span>
                  </label>
                  {customMethodForm.paymentUrl && (
                    <button
                      type="button"
                      onClick={() => {
                        const url = customMethodForm.paymentUrl?.startsWith('http') ? customMethodForm.paymentUrl : `https://${customMethodForm.paymentUrl}`;
                        window.open(url, '_blank', 'noopener,noreferrer');
                      }}
                      className="text-[11px] font-bold text-orange-700 hover:text-orange-900 underline flex items-center gap-1 cursor-pointer"
                    >
                      <ExternalLink className="w-3 h-3" />
                      <span>تجربة الرابط</span>
                    </button>
                  )}
                </div>
                <input
                  type="text"
                  dir="ltr"
                  placeholder="https://paypal.me/yourname أو https://buy.stripe.com/..."
                  value={customMethodForm.paymentUrl || ''}
                  onChange={(e) => {
                    setCustomMethodForm(prev => ({ ...prev, paymentUrl: e.target.value }));
                    setUrlValidationError(null);
                  }}
                  className="w-full p-2.5 rounded-xl border border-orange-300 bg-white text-xs font-mono placeholder:text-slate-400 focus:ring-2 focus:ring-orange-500 focus:border-orange-500"
                />
                <p className="text-[11px] text-slate-600">
                  الصق هنا رابط الدفع المباشر الخاص بك (مثلاً رابط PayPal.me). عند ضغط الداعم على طريقة الدفع سينتقل مباشرة لصفحة الدفع.
                </p>
                {urlValidationError && (
                  <div className="flex items-center gap-1.5 text-rose-600 font-bold text-[11px] mt-1 bg-rose-50 p-2 rounded-lg border border-rose-200">
                    <AlertCircle className="w-3.5 h-3.5 shrink-0" />
                    <span>{urlValidationError}</span>
                  </div>
                )}
              </div>

              {/* نوع الطريقة + اسم المستفيد */}
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block font-bold text-slate-700 mb-1">نوع الطريقة:</label>
                  <select
                    value={customMethodForm.type}
                    onChange={(e) => setCustomMethodForm(prev => ({ ...prev, type: e.target.value as any }))}
                    className="w-full p-2.5 rounded-xl border border-slate-300 text-xs bg-white focus:ring-2 focus:ring-orange-500"
                  >
                    <option value="link">رابط دفع خارجي / PayPal</option>
                    <option value="wallet">محفظة إلكترونية / هاتف</option>
                    <option value="bank">حساب بنكي / RIB</option>
                    <option value="card">بوابة بطاقات</option>
                    <option value="cash">وكالة نقدية</option>
                    <option value="other">أخرى</option>
                  </select>
                </div>

                <div>
                  <label className="block font-bold text-slate-700 mb-1">اسم المستفيد / الجهة (اختياري):</label>
                  <input
                    type="text"
                    placeholder="اسم صاحب الحساب أو الخدمة"
                    value={customMethodForm.accountName || ''}
                    onChange={(e) => setCustomMethodForm(prev => ({ ...prev, accountName: e.target.value }))}
                    className="w-full p-2.5 rounded-xl border border-slate-300 text-xs"
                  />
                </div>
              </div>

              {/* رقم الحساب / المعرف */}
              <div>
                <label className="block font-bold text-slate-700 mb-1">رقم الحساب / الهاتف / المعرّف (اختياري):</label>
                <input
                  type="text"
                  dir="ltr"
                  placeholder="رقم الحساب أو الهاتف أو المعرف الإضافي"
                  value={customMethodForm.accountNumber || ''}
                  onChange={(e) => setCustomMethodForm(prev => ({ ...prev, accountNumber: e.target.value }))}
                  className="w-full p-2.5 rounded-xl border border-slate-300 text-xs font-mono"
                />
              </div>

              {/* إرشادات وتعليمات الدفع */}
              <div>
                <label className="block font-bold text-slate-700 mb-1">إرشادات وتعليمات الدفع للداعم:</label>
                <textarea
                  rows={2}
                  placeholder="اكتب خطوات الدفع أو التحويل التي تظهر للمستخدم..."
                  value={customMethodForm.instructions || ''}
                  onChange={(e) => setCustomMethodForm(prev => ({ ...prev, instructions: e.target.value }))}
                  className="w-full p-2.5 rounded-xl border border-slate-300 text-xs"
                />
              </div>

              {/* خيارات الوصل والتفعيل */}
              <div className="flex flex-col sm:flex-row sm:items-center gap-3 pt-2 bg-slate-50 p-3 rounded-2xl border border-slate-200">
                <label className="flex items-center gap-2 cursor-pointer text-slate-700 font-medium">
                  <input
                    type="checkbox"
                    checked={customMethodForm.requiresReceipt}
                    onChange={(e) => setCustomMethodForm(prev => ({ ...prev, requiresReceipt: e.target.checked }))}
                    className="w-4 h-4 rounded text-orange-600 focus:ring-orange-500"
                  />
                  <span>طلب إرفاق صورة الوصل من الداعم</span>
                </label>

                <label className="flex items-center gap-2 cursor-pointer text-slate-700 font-bold sm:mr-auto">
                  <input
                    type="checkbox"
                    checked={customMethodForm.enabled}
                    onChange={(e) => setCustomMethodForm(prev => ({ ...prev, enabled: e.target.checked }))}
                    className="w-4 h-4 rounded text-emerald-600 focus:ring-emerald-500"
                  />
                  <span>تفعيل هذه الطريقة فوراً</span>
                </label>
              </div>

              {/* تخصيص ظهور طريقة الدفع المخصصة حسب الدولة */}
              <PaymentMethodCountrySelector
                methodName={customMethodForm.name || 'طريقة الدفع المخصصة'}
                countriesMode={customMethodForm.countriesMode || 'all'}
                allowedCountries={customMethodForm.allowedCountries || ['المغرب']}
                onChange={(mode, countries) => {
                  setCustomMethodForm(prev => ({
                    ...prev,
                    countriesMode: mode,
                    allowedCountries: countries,
                  }));
                }}
              />

              <div className="flex items-center justify-end gap-2 pt-3 border-t border-slate-100">
                <button
                  type="button"
                  onClick={() => setShowAddCustomModal(false)}
                  className="px-4 py-2.5 rounded-xl border border-slate-300 text-slate-700 hover:bg-slate-50 font-bold cursor-pointer"
                >
                  إلغاء
                </button>
                <button
                  type="submit"
                  className="px-6 py-2.5 rounded-xl bg-orange-600 hover:bg-orange-700 text-white font-black cursor-pointer shadow-md shadow-orange-600/20"
                >
                  {editingCustomMethodId ? 'حفظ التعديلات' : 'إضافة وحفظ طريقة الدفع'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* نافذة معاينة صورة QR Code بالحجم الكامل */}
      {previewQrModal && (
        <div className="fixed inset-0 z-50 bg-slate-900/80 backdrop-blur-sm flex items-center justify-center p-4 animate-fade-in" onClick={() => setPreviewQrModal(null)}>
          <div className="bg-white rounded-3xl p-6 max-w-sm w-full text-center space-y-4 shadow-2xl animate-scale-up" onClick={(e) => e.stopPropagation()}>
            <div className="flex items-center justify-between pb-3 border-b border-slate-100">
              <div className="flex items-center gap-2">
                <QrCode className="w-5 h-5 text-amber-600" />
                <h3 className="font-bold text-sm text-slate-900">رمز QR Code الخاص بكاش بليس</h3>
              </div>
              <button
                type="button"
                onClick={() => setPreviewQrModal(null)}
                className="p-1 rounded-lg text-slate-400 hover:text-slate-600 hover:bg-slate-100"
              >
                ✕
              </button>
            </div>

            <div className="p-4 bg-amber-50/50 rounded-2xl border border-amber-200 flex items-center justify-center">
              <img
                src={previewQrModal}
                alt="QR Code Preview"
                className="max-h-72 w-auto object-contain rounded-xl bg-white p-2 shadow-sm"
              />
            </div>

            <p className="text-xs text-slate-600 font-medium leading-relaxed">
              {settings.cashPlus.qrCodeInstructions || 'يمكن للمستخدمين مسح هذا الرمز مباشرة عبر تطبيق Cash Plus لإتمام التحويل.'}
            </p>

            <div className="flex items-center justify-center gap-2 pt-2 border-t border-slate-100">
              <a
                href={previewQrModal}
                download={settings.cashPlus.qrCodeFileName || 'cashplus-qrcode.png'}
                className="px-4 py-2 rounded-xl bg-amber-600 hover:bg-amber-700 text-white font-bold text-xs flex items-center gap-1.5 shadow-sm shadow-amber-600/20"
              >
                <Download className="w-4 h-4" />
                <span>تحميل الصورة</span>
              </a>
              <button
                type="button"
                onClick={() => setPreviewQrModal(null)}
                className="px-4 py-2 rounded-xl border border-slate-300 hover:bg-slate-50 text-slate-700 font-bold text-xs"
              >
                إغلاق
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Full-Screen Live Preview Modal for Payment Confirmation Page */}
      {showFullScreenConfirmationPreview && (
        <PaymentConfirmationPage
          mode="preview"
          fullScreen={true}
          config={confirmationDraft}
          onReturn={() => setShowFullScreenConfirmationPreview(false)}
        />
      )}
    </div>
  );
};
