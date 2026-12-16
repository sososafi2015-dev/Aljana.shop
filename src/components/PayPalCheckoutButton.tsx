import React, { useEffect, useRef, useState } from 'react';
import { ShieldCheck, AlertCircle, Loader2, Lock, RefreshCw } from 'lucide-react';
import { SupportDonationRecord, SupportedCurrency } from '../types';
import { useLanguage } from '../context/LanguageContext';
import { tr } from '../i18n/tr';
import { getEffectiveAuthTokenForTenant } from '../authSessionClient';
import { ensureTenantRegisteredAndAuthed } from '../tenantStorage';
import { getFirebaseIdTokenHeader } from '../firebase';

export interface PayPalCheckoutButtonProps {
  amount: number;
  currency: SupportedCurrency | string;
  supporterName?: string;
  supporterPhone?: string;
  supporterMessage?: string;
  donorName?: string;
  donorPhone?: string;
  donorNote?: string;
  purpose?: 'platform_support' | 'ad_campaign' | 'setup_service' | 'activation' | 'renewal';
  tenantId?: string;
  tenantName?: string;
  tenantSlug?: string;
  ownerId?: string;
  ownerName?: string;
  ownerPhone?: string;
  requestId?: string;
  monthsCount?: number;
  adCampaignTitle?: string;
  periodStart?: string;
  periodEnd?: string;
  country?: string;
  exchangeRate?: number;
  type?: 'paypal' | 'card' | 'both';
  onSuccess: (donation: SupportDonationRecord, fullResult?: any) => void;
  onError: (errorMessage: string) => void;
  onCancel?: () => void;
}

declare global {
  interface Window {
    paypal?: any;
    __syomaxPayPalSdkKey?: string;
  }
}

const NATIVE_PAYPAL_CURRENCIES = new Set(['USD', 'EUR', 'GBP', 'CAD']);

export const PayPalCheckoutButton: React.FC<PayPalCheckoutButtonProps> = ({
  amount,
  currency,
  supporterName,
  supporterPhone,
  supporterMessage,
  donorName,
  donorPhone,
  donorNote,
  purpose = 'platform_support',
  tenantId,
  tenantName,
  tenantSlug,
  ownerId,
  ownerName,
  ownerPhone,
  requestId,
  monthsCount,
  adCampaignTitle,
  periodStart,
  periodEnd,
  country,
  exchangeRate: propExchangeRate,
  type = 'both',
  onSuccess,
  onError,
  onCancel,
}) => {
  const { lang } = useLanguage();
  const effectiveName = (supporterName || donorName || '').trim();
  const effectivePhone = (supporterPhone || donorPhone || '').trim();
  const effectiveNote = (supporterMessage || donorNote || '').trim();
  const containerRef = useRef<HTMLDivElement>(null);
  const lastGatewayErrorRef = useRef<string | null>(null);
  const [loadingConfig, setLoadingConfig] = useState(true);
  const [config, setConfig] = useState<{
    clientId: string;
    businessEmail: string;
    mode: 'sandbox' | 'live';
    isConnected: boolean;
    hasSecret: boolean;
    isConfigured: boolean;
    exchangeRate: number;
  } | null>(null);
  const [sdkReady, setSdkReady] = useState(false);
  const [sdkError, setSdkError] = useState<string | null>(null);
  const [isCapturing, setIsCapturing] = useState(false);

  const activeOrderSessionRef = useRef<{
    serverOrderToken?: string;
    paypalAmount: number;
    paypalCurrency: string;
    orderSource?: string;
  } | null>(null);

  // Keep latest callbacks and order metadata in a ref so typing into fields never destroys the PayPal SDK iframe
  const latestPropsRef = useRef({
    amount,
    currency,
    effectiveName,
    effectivePhone,
    effectiveNote,
    purpose,
    tenantId,
    tenantName,
    tenantSlug,
    ownerId,
    ownerName,
    ownerPhone,
    requestId,
    monthsCount,
    adCampaignTitle,
    periodStart,
    periodEnd,
    country,
    type,
    onSuccess,
    onError,
    onCancel,
  });
  latestPropsRef.current = {
    amount,
    currency,
    effectiveName,
    effectivePhone,
    effectiveNote,
    purpose,
    tenantId,
    tenantName,
    tenantSlug,
    ownerId,
    ownerName,
    ownerPhone,
    requestId,
    monthsCount,
    adCampaignTitle,
    periodStart,
    periodEnd,
    country,
    type,
    onSuccess,
    onError,
    onCancel,
  };

  const [configError, setConfigError] = useState<string | null>(null);
  const [reloadNonce, setReloadNonce] = useState(0);

  // 1. Fetch public PayPal configuration from central server endpoint (Client Secret is never exposed)
  useEffect(() => {
    let isMounted = true;
    const fetchConfig = async () => {
      try {
        setLoadingConfig(true);
        setConfigError(null);
        const res = await fetch('/api/paypal/config', { cache: 'no-store' });
        const data = await res.json().catch(() => ({}));
        if (isMounted) {
          if (data.success) {
            const hasSecret = Boolean(data.hasSecret);
            const isConfigured = Boolean(data.isConfigured ?? (data.clientId && hasSecret));
            setConfig({
              clientId: data.clientId || '',
              businessEmail: data.businessEmail || '',
              mode: data.mode === 'sandbox' ? 'sandbox' : 'live',
              isConnected: Boolean(data.isConnected && isConfigured),
              hasSecret,
              isConfigured,
              exchangeRate: Number(data.exchangeRate) >= 0.1 ? Number(data.exchangeRate) : 10,
            });
          } else {
            setConfig(null);
            if (!res.ok) {
              setConfigError(data.message || 'تعذر قراءة إعدادات بوابة PayPal من الخادم.');
            }
          }
          setLoadingConfig(false);
        }
      } catch {
        if (isMounted) {
          setConfig(null);
          setConfigError('تعذر الاتصال بالخادم للتحقق من جاهزية بوابة PayPal والبطاقات البنكية.');
          setLoadingConfig(false);
        }
      }
    };

    fetchConfig();

    const handleConfigUpdated = () => {
      if (isMounted) {
        fetchConfig();
      }
    };
    window.addEventListener('paypal-config-updated', handleConfigUpdated);
    window.addEventListener('platform-support-settings-updated', handleConfigUpdated);
    window.addEventListener('platform-payment-settings-updated', handleConfigUpdated);
    return () => {
      isMounted = false;
      window.removeEventListener('paypal-config-updated', handleConfigUpdated);
      window.removeEventListener('platform-support-settings-updated', handleConfigUpdated);
      window.removeEventListener('platform-payment-settings-updated', handleConfigUpdated);
    };
  }, [reloadNonce]);

  const upperCurrency = String(currency || 'USD').toUpperCase();
  const effectiveExchangeRate =
    Number(propExchangeRate) >= 0.1
      ? Number(propExchangeRate)
      : Number(config?.exchangeRate) >= 0.1
      ? Number(config?.exchangeRate)
      : 10;

  // Must match backend NATIVE_PAYPAL_CURRENCIES per service purpose
  const isFixedUsdPurpose =
    purpose === 'activation' || purpose === 'renewal' || purpose === 'setup_service';
  const targetCurrency = isFixedUsdPurpose
    ? 'USD'
    : NATIVE_PAYPAL_CURRENCIES.has(upperCurrency)
    ? upperCurrency
    : 'USD';

  const targetAmount =
    targetCurrency === upperCurrency
      ? Math.max(1, parseFloat(Number(amount || 0).toFixed(2)))
      : Math.max(1, parseFloat((Number(amount || 0) / effectiveExchangeRate).toFixed(2)));

  // 2. Load PayPal JS SDK dynamically (reloading cleanly if clientId or targetCurrency changed)
  useEffect(() => {
    if (!config?.clientId || !config?.hasSecret || !config?.isConfigured) return;

    let isCancelled = false;
    setSdkError(null);

    const desiredSdkKey = `${config.clientId}:${targetCurrency}:${config.mode}:${reloadNonce}`;
    const scriptId = `paypal-sdk-${config.clientId}-${targetCurrency}-${config.mode}`;

    // If loaded SDK matches exact clientId, mode, and currency, reuse immediately
    if (
      window.paypal &&
      typeof window.paypal.Buttons === 'function' &&
      window.__syomaxPayPalSdkKey === desiredSdkKey
    ) {
      setSdkReady(true);
      return;
    }

    // Remove any previous PayPal SDK script with a mismatched client/currency
    const existingScripts = Array.from(document.querySelectorAll('script[data-paypal-sdk="true"], script[id^="paypal-sdk-"]'));
    let matchingScript: HTMLScriptElement | null = null;
    for (const node of existingScripts) {
      if (node.id === scriptId) {
        matchingScript = node as HTMLScriptElement;
      } else {
        node.parentNode?.removeChild(node);
      }
    }

    if (!matchingScript) {
      setSdkReady(false);
      try {
        delete window.paypal;
      } catch {
        window.paypal = undefined;
      }
      window.__syomaxPayPalSdkKey = undefined;

      const script = document.createElement('script');
      script.id = scriptId;
      script.setAttribute('data-paypal-sdk', 'true');
      script.setAttribute('data-paypal-sdk-key', desiredSdkKey);
      script.src = `https://www.paypal.com/sdk/js?client-id=${encodeURIComponent(
        config.clientId
      )}&currency=${encodeURIComponent(targetCurrency)}&components=buttons&intent=capture&enable-funding=card`;
      script.async = true;

      script.onload = () => {
        if (!isCancelled) {
          if (window.paypal && typeof window.paypal.Buttons === 'function') {
            window.__syomaxPayPalSdkKey = desiredSdkKey;
            setSdkReady(true);
          } else {
            setSdkError('تعذر تهيئة مكتبة PayPal Buttons. يرجى المحاولة مرة أخرى.');
          }
        }
      };

      script.onerror = () => {
        if (!isCancelled) {
          setSdkError('فشل تحميل واجهة الدفع من PayPal. يرجى التحقق من اتصال الإنترنت.');
        }
      };

      document.head.appendChild(script);
    } else {
      if (window.paypal && typeof window.paypal.Buttons === 'function') {
        window.__syomaxPayPalSdkKey = desiredSdkKey;
        setSdkReady(true);
      } else {
        const handleLoad = () => {
          if (!isCancelled && window.paypal?.Buttons) {
            window.__syomaxPayPalSdkKey = desiredSdkKey;
            setSdkReady(true);
          }
        };
        matchingScript.addEventListener('load', handleLoad, { once: true });
      }
    }

    return () => {
      isCancelled = true;
    };
  }, [config?.clientId, config?.hasSecret, config?.isConfigured, config?.mode, targetCurrency, reloadNonce]);

  // 3. Render PayPal & Supported Bank Card Buttons when SDK and container are ready
  useEffect(() => {
    if (
      !sdkReady ||
      !window.paypal?.Buttons ||
      !containerRef.current ||
      !config?.clientId ||
      !config?.hasSecret ||
      !config?.isConfigured
    ) {
      return;
    }

    let isMounted = true;
    const containerEl = containerRef.current;
    containerEl.innerHTML = '';

    try {
      const commonCallbacks = {
        createOrder: async () => {
          const p = latestPropsRef.current;
          lastGatewayErrorRef.current = null;
          activeOrderSessionRef.current = null;
          try {
            if (p.tenantId && p.purpose !== 'platform_support') {
              await ensureTenantRegisteredAndAuthed(p.tenantId);
            }
            const authToken = getEffectiveAuthTokenForTenant(p.tenantId);
            const fbHeaders = await getFirebaseIdTokenHeader().catch(() => ({} as Record<string, string>));
            const createHeaders: Record<string, string> = {
              'Content-Type': 'application/json',
              ...fbHeaders,
              ...(p.tenantId ? { 'x-tenant-id': p.tenantId } : {}),
              ...(authToken ? { 'Authorization': `Bearer ${authToken}` } : {}),
            };
            const res = await fetch('/api/paypal/create-order', {
              method: 'POST',
              headers: createHeaders,
              body: JSON.stringify({
                amount: p.amount,
                currency: p.currency,
                donorName: p.effectiveName,
                donorPhone: p.effectivePhone,
                donorNote: p.effectiveNote,
                fundingSource: p.type,
                purpose: p.purpose,
                tenantId: p.tenantId,
                tenantName: p.tenantName,
                tenantSlug: p.tenantSlug,
                ownerId: p.ownerId,
                ownerName: p.ownerName,
                ownerPhone: p.ownerPhone,
                requestId: p.requestId,
                monthsCount: p.monthsCount,
                adCampaignTitle: p.adCampaignTitle,
                periodStart: p.periodStart,
                periodEnd: p.periodEnd,
                country: p.country,
              }),
            });

            const orderRes = await res.json().catch(() => ({}));
            if (!res.ok || !orderRes.success || !orderRes.orderId) {
              const msg =
                orderRes.message ||
                orderRes.error ||
                'تعذر إنشاء طلب الدفع في الخادم الآمن.';
              lastGatewayErrorRef.current = msg;
              p.onError(msg);
              throw new Error(msg);
            }

            activeOrderSessionRef.current = {
              serverOrderToken: orderRes.serverOrderToken,
              paypalAmount: orderRes.paypalAmount,
              paypalCurrency: orderRes.paypalCurrency,
              orderSource: orderRes.orderSource,
            };

            return orderRes.orderId;
          } catch (err: any) {
            activeOrderSessionRef.current = null;
            const rawMsg = typeof err?.message === 'string' ? err.message : '';
            const hasArabic = /[\u0600-\u06FF]/.test(rawMsg);
            const msg =
              lastGatewayErrorRef.current ||
              (hasArabic
                ? rawMsg
                : 'تعذر الاتصال بخادم الدفع لإنشاء طلب PayPal. يرجى التحقق من الاتصال والمحاولة مرة أخرى.');
            lastGatewayErrorRef.current = msg;
            latestPropsRef.current.onError(msg);
            throw new Error(msg);
          }
        },
        onApprove: async (data: any) => {
          const p = latestPropsRef.current;
          lastGatewayErrorRef.current = null;
          setIsCapturing(true);
          try {
            const sessionInfo = activeOrderSessionRef.current;

            if (p.tenantId && p.purpose !== 'platform_support') {
              await ensureTenantRegisteredAndAuthed(p.tenantId);
            }
            const captureToken = getEffectiveAuthTokenForTenant(p.tenantId);
            const fbCaptureHeaders = await getFirebaseIdTokenHeader().catch(() => ({} as Record<string, string>));
            const captureHeaders: Record<string, string> = {
              'Content-Type': 'application/json',
              ...fbCaptureHeaders,
              ...(p.tenantId ? { 'x-tenant-id': p.tenantId } : {}),
              ...(captureToken ? { 'Authorization': `Bearer ${captureToken}` } : {}),
            };

            const res = await fetch('/api/paypal/capture-order', {
              method: 'POST',
              headers: captureHeaders,
              body: JSON.stringify({
                orderId: data.orderID,
                serverOrderToken: sessionInfo?.serverOrderToken,
                expectedAmount: sessionInfo?.paypalAmount || targetAmount,
                expectedCurrency: sessionInfo?.paypalCurrency || targetCurrency,
                originalAmount: p.amount,
                originalCurrency: p.currency,
                donorName: p.effectiveName,
                donorPhone: p.effectivePhone,
                donorNote: p.effectiveNote,
                paymentMethod:
                  data.fundingSource === 'card' || p.type === 'card' ? 'card' : 'paypal',
                purpose: p.purpose,
                tenantId: p.tenantId,
                tenantName: p.tenantName,
                tenantSlug: p.tenantSlug,
                ownerId: p.ownerId,
                ownerName: p.ownerName,
                ownerPhone: p.ownerPhone,
                requestId: p.requestId,
                monthsCount: p.monthsCount,
                adCampaignTitle: p.adCampaignTitle,
                periodStart: p.periodStart,
                periodEnd: p.periodEnd,
                country: p.country,
              }),
            });

            const result = await res.json().catch(() => ({}));
            if (isMounted) setIsCapturing(false);

            // STRICT REQUIREMENT: Never treat as successful unless backend confirmed COMPLETED with PayPal
            if (res.ok && result.success && result.verifiedByPayPal && result.record) {
              lastGatewayErrorRef.current = null;
              activeOrderSessionRef.current = null;
              p.onSuccess(result.record, result);
            } else {
              const msg =
                result.message ||
                result.error ||
                'لم يتم تأكيد عملية الدفع من PayPal. لم يتم احتساب العملية ناجحة.';
              lastGatewayErrorRef.current = msg;
              p.onError(msg);
            }
          } catch (err: any) {
            if (isMounted) setIsCapturing(false);
            const rawMsg = typeof err?.message === 'string' ? err.message : '';
            const hasArabic = /[\u0600-\u06FF]/.test(rawMsg);
            const msg = hasArabic
              ? rawMsg
              : 'تعذر الاتصال بالخادم للتحقق من تأكيد الدفع من PayPal. لم يتم احتساب العملية ناجحة.';
            lastGatewayErrorRef.current = msg;
            latestPropsRef.current.onError(msg);
          }
        },
        onCancel: () => {
          lastGatewayErrorRef.current = null;
          activeOrderSessionRef.current = null;
          if (isMounted) setIsCapturing(false);
          const p = latestPropsRef.current;
          if (p.onCancel) {
            p.onCancel();
          } else {
            p.onError('تم إلغاء عملية الدفع قبل تأكيدها من PayPal. لم يتم احتساب العملية أو خصم أي مبلغ.');
          }
        },
        onError: (err: any) => {
          if (isMounted) setIsCapturing(false);
          activeOrderSessionRef.current = null;
          console.warn('[PayPal SDK Button Error]:', err);
          // Preserve exact server/auth/PayPal error when thrown inside createOrder/onApprove
          if (lastGatewayErrorRef.current) {
            latestPropsRef.current.onError(lastGatewayErrorRef.current);
            return;
          }
          const rawErrMsg = typeof err?.message === 'string' ? err.message.trim() : '';
          const friendlyMsg =
            rawErrMsg && /[\u0600-\u06FF]/.test(rawErrMsg)
              ? rawErrMsg
              : 'تعذر إتمام عملية الدفع عبر PayPal أو البطاقة البنكية. يرجى التأكد من بيانات البطاقة وعدم حظر النوافذ المنبثقة والمحاولة مرة أخرى.';
          latestPropsRef.current.onError(friendlyMsg);
        },
      };

      const renderVerticalStack = () => {
        if (!isMounted) return;
        containerEl.innerHTML = '';
        const stackButtons = window.paypal.Buttons({
          ...commonCallbacks,
          style: {
            layout: 'vertical',
            color: 'gold',
            shape: 'rect',
            label: 'paypal',
            height: 46,
          },
        });
        Promise.resolve(stackButtons.render(containerEl)).catch((renderErr: any) => {
          if (!isMounted) return;
          console.warn('[PayPal Buttons stack render error]:', renderErr);
          setSdkError('حدث خطأ أثناء تحميل أزرار الدفع من PayPal. يرجى المحاولة مرة أخرى.');
        });
      };

      // Note: PayPal JS SDK v5 strictly forbids `style.layout: 'vertical'` when `fundingSource` is specified.
      if (type === 'card' && window.paypal.FUNDING?.CARD) {
        const cardButtons = window.paypal.Buttons({
          ...commonCallbacks,
          fundingSource: window.paypal.FUNDING.CARD,
          style: {
            color: 'black',
            shape: 'rect',
            height: 46,
            tagline: false,
          },
        });
        if (cardButtons.isEligible()) {
          Promise.resolve(cardButtons.render(containerEl)).catch(() => {
            renderVerticalStack();
          });
        } else {
          renderVerticalStack();
        }
      } else if (type === 'paypal' && window.paypal.FUNDING?.PAYPAL) {
        const paypalButtons = window.paypal.Buttons({
          ...commonCallbacks,
          fundingSource: window.paypal.FUNDING.PAYPAL,
          style: {
            color: 'gold',
            shape: 'rect',
            label: 'paypal',
            height: 46,
            tagline: false,
          },
        });
        if (paypalButtons.isEligible()) {
          Promise.resolve(paypalButtons.render(containerEl)).catch(() => {
            renderVerticalStack();
          });
        } else {
          renderVerticalStack();
        }
      } else {
        renderVerticalStack();
      }
    } catch (err: any) {
      console.warn('[PayPal Buttons render error]:', err);
      setSdkError('حدث خطأ أثناء إعداد أزرار الدفع. يرجى إعادة المحاولة.');
    }

    return () => {
      isMounted = false;
      containerEl.innerHTML = '';
    };
  }, [
    sdkReady,
    type,
    targetCurrency,
    purpose,
    tenantId,
    config?.clientId,
    config?.hasSecret,
    config?.isConfigured,
    config?.mode,
  ]);

  if (loadingConfig) {
    return (
      <div className="p-5 text-center flex flex-col items-center justify-center gap-2 bg-white rounded-2xl border border-slate-200">
        <Loader2 className="w-6 h-6 animate-spin text-orange-600" />
        <span className="text-xs text-slate-600 font-medium">{tr('جاري فحص اتصال بوابة PayPal الآمنة...', lang)}</span>
      </div>
    );
  }

  if (configError) {
    return (
      <div className="p-4 bg-rose-50 rounded-2xl border border-rose-200 text-rose-900 space-y-2.5" data-testid="paypal-config-error-notice">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2 font-bold text-xs">
            <AlertCircle className="w-4 h-4 text-rose-600 shrink-0" />
            <span>{tr(configError, lang)}</span>
          </div>
          <button
            type="button"
            onClick={() => setReloadNonce((n) => n + 1)}
            className="px-2.5 py-1 rounded-lg bg-white border border-rose-200 hover:bg-rose-100 text-rose-800 text-[11px] font-bold flex items-center gap-1 cursor-pointer shrink-0"
          >
            <RefreshCw className="w-3 h-3" />
            <span>{tr('إعادة المحاولة', lang)}</span>
          </button>
        </div>
      </div>
    );
  }

  if (!config?.clientId || !config?.hasSecret || !config?.isConfigured) {
    return (
      <div className="p-4 bg-amber-50 rounded-2xl border border-amber-200 text-amber-900 space-y-2" data-testid="paypal-unconfigured-notice">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2 font-bold text-xs">
            <AlertCircle className="w-4 h-4 text-amber-600 shrink-0" />
            <span>{tr('الدفع الإلكتروني عبر PayPal والبطاقات البنكية غير متاح مؤقتاً', lang)}</span>
          </div>
          <button
            type="button"
            onClick={() => setReloadNonce((n) => n + 1)}
            className="px-2.5 py-1 rounded-lg bg-white/80 border border-amber-300 hover:bg-white text-amber-900 text-[10px] font-bold flex items-center gap-1 cursor-pointer shrink-0"
          >
            <RefreshCw className="w-3 h-3" />
            <span>{tr('تحديث', lang)}</span>
          </button>
        </div>
        <p className="text-[11px] text-amber-800 leading-relaxed">
          {tr('بوابة الدفع عبر PayPal والبطاقات البنكية قيد الاستكمال حالياً من طرف إدارة المنصة. يمكنك إتمام عمليتك فوراً عبر وسائل الدفع الأخرى المتاحة، أو إعادة المحاولة بعد قليل.', lang)}
        </p>
      </div>
    );
  }

  return (
    <div className="space-y-3 w-full min-w-0 overflow-hidden" data-testid="paypal-checkout-widget">
      {/* Security & Mode Badge */}
      <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] bg-white px-3.5 py-2 rounded-xl border border-slate-200">
        <div className="flex items-center gap-1.5 text-slate-700">
          <ShieldCheck className="w-3.5 h-3.5 text-emerald-600 shrink-0" />
          <span>{tr('تحقق آمن عبر الخادم (Backend) — لا تُعتمد العملية إلا بعد تأكيد PayPal', lang)}</span>
        </div>
        <span
          className={`px-2.5 py-0.5 rounded-md font-bold text-[10px] ${
            config.mode === 'live'
              ? 'bg-emerald-100 text-emerald-800 border border-emerald-200'
              : 'bg-amber-100 text-amber-900 border border-amber-200'
          }`}
        >
          {config.mode === 'live' ? tr('وضع الدفع الحقيقي (LIVE)', lang) : tr('وضع تجريبي (TEST / SANDBOX)', lang)}
        </span>
      </div>

      {targetCurrency !== upperCurrency && (
        <div className="p-2.5 bg-sky-50 rounded-xl border border-sky-200 text-[11px] text-sky-900 flex items-center justify-between gap-2 flex-wrap">
          <span>
            {tr('المبلغ المطلوب:', lang)} <strong>{amount} {upperCurrency === 'MAD' ? tr('درهم مغربي', lang) : upperCurrency}</strong>
          </span>
          {upperCurrency === 'MAD' && (
            <span className="text-sky-700 font-bold" dir="ltr">
              ≈ {targetAmount.toFixed(2)} {targetCurrency}
            </span>
          )}
        </div>
      )}

      {!sdkReady && !sdkError && (
        <div className="p-4 text-center flex flex-col items-center justify-center gap-2 bg-white rounded-2xl border border-slate-200">
          <Loader2 className="w-5 h-5 animate-spin text-orange-600" />
          <span className="text-xs text-slate-600">
            {tr('جاري تحميل واجهة الدفع الآمنة (PayPal & البطاقات البنكية المدعومة)...', lang)}
          </span>
        </div>
      )}

      {sdkError && (
        <div className="p-3 bg-rose-50 rounded-xl border border-rose-200 text-rose-800 text-xs flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <AlertCircle className="w-4 h-4 text-rose-600 shrink-0" />
            <span>{tr(sdkError, lang)}</span>
          </div>
          <button
            type="button"
            onClick={() => setReloadNonce((n) => n + 1)}
            className="px-2.5 py-1 rounded-lg bg-white border border-rose-200 hover:bg-rose-100 text-rose-800 text-[11px] font-bold flex items-center gap-1 cursor-pointer shrink-0"
          >
            <RefreshCw className="w-3 h-3" />
            <span>{tr('إعادة تحميل', lang)}</span>
          </button>
        </div>
      )}

      {isCapturing && (
        <div className="p-4 bg-orange-50 border border-orange-200 rounded-2xl text-center space-y-2 animate-pulse">
          <div className="flex items-center justify-center gap-2 text-orange-800 font-bold text-xs">
            <Loader2 className="w-4 h-4 animate-spin text-orange-600" />
            <span>{tr('جاري تأكيد عملية الدفع والتحقق منها في خادم PayPal...', lang)}</span>
          </div>
          <p className="text-[10px] text-orange-700">
            {tr('لا يتم اعتبار العملية ناجحة إلا بعد استلام تأكيد COMPLETED ومطابقة المبلغ والعملة على الخادم.', lang)}
          </p>
        </div>
      )}

      {/* PayPal & Supported Bank Cards Button Container */}
      <div
        ref={containerRef}
        className={`w-full min-w-0 min-h-[46px] transition-opacity ${
          isCapturing ? 'opacity-30 pointer-events-none' : 'opacity-100'
        }`}
      />

      <div className="flex items-center justify-center gap-1.5 text-[10px] text-slate-400 pt-1">
        <Lock className="w-3 h-3 text-slate-400 shrink-0" />
        <span>{tr('تتم معالجة الدفع عبر PayPal والبطاقات البنكية المدعومة دون كشف مفاتيح الاعتماد السرية', lang)}</span>
      </div>
    </div>
  );
};

