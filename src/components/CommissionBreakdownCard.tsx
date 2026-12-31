import React from 'react';
import { Calculator, CheckCircle2, ShieldCheck } from 'lucide-react';
import {
  formatCommissionMoney,
  previewOnlineGatewayCommission,
} from '../utils/paymentCommissionEngine';
import { useLanguage } from '../context/LanguageContext';

export interface CommissionBreakdownCardProps {
  originalAmount?: number;
  grossAmount?: number;
  currency?: string;
  paymentMethod?: 'paypal' | 'card' | 'credit_card' | string;
  paidOriginalAmount?: number;
  paidGrossAmount?: number;
  paidCurrency?: string;
  compact?: boolean;
  title?: string;
  className?: string;
}

export const CommissionBreakdownCard: React.FC<CommissionBreakdownCardProps> = ({
  originalAmount,
  grossAmount,
  currency = 'MAD',
  paymentMethod = 'paypal',
  paidOriginalAmount,
  paidGrossAmount,
  paidCurrency,
  compact = false,
  title,
  className = '',
}) => {
  const { tr, dir } = useLanguage();
  const resolvedOriginal = Number(originalAmount ?? grossAmount) || 0;
  const preview = previewOnlineGatewayCommission({
    originalAmount: resolvedOriginal,
    currency,
    paymentMethod,
    paidOriginalAmount,
    paidGrossAmount,
    paidCurrency,
  });

  if (!preview.isEligibleMethod || preview.originalAmount <= 0) {
    return null;
  }

  const isCard = preview.gatewayMethod === 'card';
  const defaultTitle = isCard
    ? tr('تفاصيل مبلغ الدفع بالبطاقة البنكية')
    : tr('تفاصيل مبلغ الدفع عبر PayPal');

  return (
    <div
      dir={dir}
      className={`rounded-2xl border border-indigo-200/80 bg-gradient-to-br from-indigo-50/75 via-white to-slate-50 ${
        compact ? 'p-3' : 'p-3.5 sm:p-4'
      } space-y-2 text-xs shadow-sm ${className}`}
      data-testid="commission-breakdown-card"
    >
      <div className="flex items-center justify-between gap-2 pb-1.5 border-b border-indigo-100">
        <div className="flex items-center gap-1.5 font-black text-indigo-950">
          <Calculator className="w-3.5 h-3.5 text-indigo-600 shrink-0" />
          <span>{title ? tr(title) : defaultTitle}</span>
        </div>
        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-indigo-100 text-indigo-800 border border-indigo-200 font-black text-[10px]">
          <ShieldCheck className="w-2.5 h-2.5" />
          <span>{tr('الدفع الإلكتروني الآمن')}</span>
        </span>
      </div>

      <div className="space-y-1.5">
        <div className="flex items-center justify-between gap-2">
          <span className="text-slate-600 font-bold">{tr('المبلغ الأصلي:')}</span>
          <span className="font-black text-slate-900" dir="ltr">
            {formatCommissionMoney(preview.originalAmount, preview.currency)}
          </span>
        </div>

        <div className="flex items-center justify-between gap-2">
          <span className="text-amber-800 font-bold">{tr('عمولة الخدمة:')}</span>
          <span className="font-black text-amber-700" dir="ltr">
            + {formatCommissionMoney(preview.commissionAmount, preview.currency)}
          </span>
        </div>

        <div className="flex items-center justify-between gap-2 pt-1.5 border-t border-indigo-100">
          <span className="text-emerald-800 font-black inline-flex items-center gap-1">
            <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600 shrink-0" />
            <span>{tr('المبلغ الإجمالي النهائي المطلوب دفعه:')}</span>
          </span>
          <span className="font-black text-emerald-700 text-sm" dir="ltr">
            {formatCommissionMoney(preview.grossAmount, preview.currency)}
          </span>
        </div>
      </div>

      {preview.paidGrossAmount !== undefined &&
        preview.paidCurrency &&
        preview.paidCurrency !== preview.currency && (
          <div className="pt-1.5 border-t border-dashed border-indigo-200/80 flex flex-wrap items-center justify-between gap-2 text-[10px] text-slate-500 font-bold">
            <span>
              {tr('المعادل عبر البوابة')} ({preview.paidCurrency}):
            </span>
            <span dir="ltr">
              {formatCommissionMoney(preview.paidOriginalAmount ?? 0, preview.paidCurrency)} +{' '}
              {formatCommissionMoney(preview.paidCommissionAmount || 0, preview.paidCurrency)} ={' '}
              {formatCommissionMoney(preview.paidGrossAmount, preview.paidCurrency)}
            </span>
          </div>
        )}
    </div>
  );
};
