import React, { useState } from 'react';
import {
  Search,
  Filter,
  RefreshCw,
  ExternalLink,
  CheckCircle2,
  XCircle,
  Clock,
  Heart,
  DollarSign,
  Phone,
  Calendar,
  Layers,
  Copy,
  Check,
  ShieldCheck,
  Download
} from 'lucide-react';
import { SupportDonationRecord } from '../types';
import { useLanguage } from '../context/LanguageContext';
import { tr } from '../i18n/tr';
import { formatLocalizedDate } from '../utils/languageEngine';
import {
  formatCommissionMoney,
  isCommissionCountableStatus,
  isCommissionEligiblePaymentMethod,
} from '../utils/paymentCommissionEngine';

interface SupportDonationsTableProps {
  donations: SupportDonationRecord[];
  isLoading: boolean;
  onRefresh: () => void;
  onShowToast: (message: string, type?: 'success' | 'error' | 'info') => void;
}

export const SupportDonationsTable: React.FC<SupportDonationsTableProps> = ({
  donations,
  isLoading,
  onRefresh,
  onShowToast,
}) => {
  const { lang } = useLanguage();
  const isRtl = lang === 'ar';
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState<'all' | 'confirmed' | 'failed' | 'pending'>('all');
  const [modeFilter, setModeFilter] = useState<'all' | 'sandbox' | 'live'>('all');
  const [copiedField, setCopiedField] = useState<string | null>(null);
  const [selectedRecord, setSelectedRecord] = useState<SupportDonationRecord | null>(null);

  const handleCopy = (text: string, fieldId: string) => {
    navigator.clipboard.writeText(text);
    setCopiedField(fieldId);
    onShowToast(tr('تم نسخ المعرّف إلى الحافظة', lang), 'info');
    setTimeout(() => setCopiedField(null), 2000);
  };

  const getMethodLabel = (method?: string) => {
    switch (method) {
      case 'bank_transfer':
        return tr('التجاري وفا بنك (Attijariwafa Bank)', lang);
      case 'bank_transfer_cih':
        return tr('سياش بنك (CIH Bank)', lang);
      case 'cash_plus':
        return tr('كاش بليس (Cash Plus)', lang);
      case 'credit_card':
        return tr('بطاقة بنكية', lang);
      case 'paypal':
        return 'PayPal';
      default:
        return method || 'PayPal';
    }
  };

  // Filter donations
  const filtered = donations.filter((d) => {
    const matchesSearch =
      !search ||
      (d.donorName && d.donorName.toLowerCase().includes(search.toLowerCase())) ||
      (d.donorPhone && d.donorPhone.includes(search)) ||
      (d.paypalOrderId && d.paypalOrderId.toLowerCase().includes(search.toLowerCase())) ||
      (d.transactionId && d.transactionId.toLowerCase().includes(search.toLowerCase())) ||
      (d.paymentMethod && d.paymentMethod.toLowerCase().includes(search.toLowerCase()));

    const matchesStatus =
      statusFilter === 'all' ||
      (statusFilter === 'confirmed' && (d.status === 'confirmed' || (d as any).status === 'completed')) ||
      (statusFilter === 'failed' && d.status === 'failed') ||
      (statusFilter === 'pending' && (d.status === 'pending' || !d.status));

    const matchesMode =
      modeFilter === 'all' ||
      (modeFilter === 'live' && d.mode === 'live') ||
      (modeFilter === 'sandbox' && (d.mode === 'sandbox' || !d.mode));

    return matchesSearch && matchesStatus && matchesMode;
  });

  // Calculate statistics
  const totalCompletedAmount = donations
    .filter((d) => d.status === 'confirmed' || (d as any).status === 'completed')
    .reduce((acc, curr) => acc + (curr.amount || 0), 0);

  const totalCompletedCount = donations.filter(
    (d) => d.status === 'confirmed' || (d as any).status === 'completed'
  ).length;

  const totalFailedCount = donations.filter((d) => d.status === 'failed').length;

  return (
    <div className="space-y-6 animate-fade-in text-slate-800" dir={isRtl ? 'rtl' : 'ltr'}>
      {/* Stats Cards */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        <div className="bg-white p-5 rounded-2xl border border-slate-200 shadow-xs flex items-center gap-4">
          <div className="w-12 h-12 rounded-2xl bg-orange-100 text-orange-600 flex items-center justify-center shrink-0">
            <Heart className="w-6 h-6 fill-orange-500" />
          </div>
          <div>
            <span className="text-xs font-bold text-slate-500 block">{tr('إجمالي عمليات الدعم', lang)}</span>
            <span className="text-2xl font-black text-slate-900 font-mono">{donations.length}</span>
          </div>
        </div>

        <div className="bg-white p-5 rounded-2xl border border-slate-200 shadow-xs flex items-center gap-4">
          <div className="w-12 h-12 rounded-2xl bg-emerald-100 text-emerald-600 flex items-center justify-center shrink-0">
            <CheckCircle2 className="w-6 h-6" />
          </div>
          <div>
            <span className="text-xs font-bold text-slate-500 block">{tr('العمليات الناجحة والمحققة', lang)}</span>
            <span className="text-2xl font-black text-emerald-600 font-mono">{totalCompletedCount}</span>
          </div>
        </div>

        <div className="bg-white p-5 rounded-2xl border border-slate-200 shadow-xs flex items-center gap-4">
          <div className="w-12 h-12 rounded-2xl bg-blue-100 text-blue-600 flex items-center justify-center shrink-0">
            <DollarSign className="w-6 h-6" />
          </div>
          <div>
            <span className="text-xs font-bold text-slate-500 block">{tr('إجمالي مبالغ الدعم المحصلة', lang)}</span>
            <span className="text-xl font-black text-blue-900 font-mono">
              {totalCompletedAmount.toLocaleString()} <span className="text-xs font-bold">{tr('د.م / USD', lang)}</span>
            </span>
          </div>
        </div>

        <div className="bg-white p-5 rounded-2xl border border-slate-200 shadow-xs flex items-center gap-4">
          <div className="w-12 h-12 rounded-2xl bg-rose-100 text-rose-600 flex items-center justify-center shrink-0">
            <XCircle className="w-6 h-6" />
          </div>
          <div>
            <span className="text-xs font-bold text-slate-500 block">{tr('العمليات الملغاة / غير المكتملة', lang)}</span>
            <span className="text-2xl font-black text-rose-600 font-mono">{totalFailedCount}</span>
          </div>
        </div>
      </div>

      {/* Filters & Search Header */}
      <div className="bg-white p-5 rounded-3xl border border-slate-200 shadow-xs space-y-4">
        <div className="flex flex-col md:flex-row md:items-center justify-between gap-3">
          <div className="flex-1 relative">
            <Search className="w-4 h-4 text-slate-400 absolute start-3.5 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              placeholder={tr('البحث بالاسم، الهاتف، PayPal Order ID، أو Transaction ID...', lang)}
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              className="w-full ps-10 pe-4 py-2.5 rounded-xl border border-slate-300 text-xs focus:ring-2 focus:ring-orange-500 focus:border-orange-500"
            />
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {/* Status Filter */}
            <select
              value={statusFilter}
              onChange={(e) => setStatusFilter(e.target.value as any)}
              className="py-2.5 px-3 rounded-xl border border-slate-300 text-xs font-bold bg-white text-slate-700"
            >
              <option value="all">{tr('كافة الحالات', lang)}</option>
              <option value="confirmed">{tr('ناجحة ومؤكدة', lang)}</option>
              <option value="pending">{tr('في انتظار المراجعة', lang)}</option>
              <option value="failed">{tr('غير مكتملة / فاشلة', lang)}</option>
            </select>

            {/* Mode Filter */}
            <select
              value={modeFilter}
              onChange={(e) => setModeFilter(e.target.value as any)}
              className="py-2.5 px-3 rounded-xl border border-slate-300 text-xs font-bold bg-white text-slate-700"
            >
              <option value="all">{tr('كافة البيئات', lang)}</option>
              <option value="live">{tr('الوضع المباشر (Live)', lang)}</option>
              <option value="sandbox">{tr('الوضع التجريبي (Sandbox)', lang)}</option>
            </select>

            <button
              type="button"
              onClick={onRefresh}
              disabled={isLoading}
              className="p-2.5 rounded-xl border border-slate-300 hover:bg-slate-100 text-slate-600 transition-colors cursor-pointer"
              title={tr('تحديث البيانات', lang)}
            >
              <RefreshCw className={`w-4 h-4 ${isLoading ? 'animate-spin text-orange-600' : ''}`} />
            </button>
          </div>
        </div>

        {/* Table Container */}
        <div className="overflow-x-auto rounded-2xl border border-slate-200">
          <table className="w-full text-start text-xs text-slate-700 border-collapse">
            <thead>
              <tr className="bg-slate-100/80 text-slate-800 border-b border-slate-200 font-bold">
                <th className="py-3 px-4">{tr('اسم / معرّف الداعم', lang)}</th>
                <th className="py-3 px-4">{tr('رقم الهاتف / واتساب', lang)}</th>
                <th className="py-3 px-4">{tr('مبلغ الدعم', lang)}</th>
                <th className="py-3 px-4">{tr('طريقة الدفع', lang)}</th>
                <th className="py-3 px-4">{tr('عمولة الدفع الإلكتروني (+3.6%) والإجمالي', lang)}</th>
                <th className="py-3 px-4">PayPal Order ID</th>
                <th className="py-3 px-4">Transaction ID</th>
                <th className="py-3 px-4">{tr('تاريخ العملية', lang)}</th>
                <th className="py-3 px-4">{tr('حالة الدفع', lang)}</th>
                <th className="py-3 px-4 text-center">{tr('البيئة', lang)}</th>
                <th className="py-3 px-4 text-center">{tr('تفاصيل', lang)}</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-200">
              {filtered.length === 0 ? (
                <tr>
                  <td colSpan={11} className="py-8 text-center text-slate-500">
                    <div className="flex flex-col items-center justify-center gap-2">
                      <Heart className="w-8 h-8 text-slate-300" />
                      <span className="font-bold">{tr('لا توجد عمليات دعم مسجلة تطابق معايير البحث', lang)}</span>
                      <span className="text-[11px] text-slate-400">{tr('ستظهر هنا جميع عمليات الدعم التي تتم عبر PayPal والبطاقات وطرق الدفع المعتمدة.', lang)}</span>
                    </div>
                  </td>
                </tr>
              ) : (
                filtered.map((record) => {
                  const isConfirmed = record.status === 'confirmed' || (record as any).status === 'completed';
                  const isFailed = record.status === 'failed';
                  const isLive = record.mode === 'live';

                  return (
                    <tr key={record.id} className="hover:bg-orange-50/40 transition-colors">
                      {/* 1. اسم الداعم */}
                      <td className="py-3 px-4 font-bold text-slate-900">
                        <div className="flex items-center gap-2">
                          <div className="w-7 h-7 rounded-full bg-orange-100 text-orange-700 flex items-center justify-center text-[10px] font-black shrink-0">
                            {record.donorName ? record.donorName.charAt(0) : (isRtl ? 'م' : 'S')}
                          </div>
                          <span className="truncate max-w-[140px]">{record.donorName || tr('مساهم كريم', lang)}</span>
                        </div>
                      </td>

                      {/* 2. رقم الهاتف */}
                      <td className="py-3 px-4 font-mono text-slate-600" dir="ltr">
                        {record.donorPhone ? (
                          <span className="inline-flex items-center gap-1">
                            <Phone className="w-3 h-3 text-slate-400" />
                            <span>{record.donorPhone}</span>
                          </span>
                        ) : (
                          <span className="text-slate-400">-</span>
                        )}
                      </td>

                      {/* 3. المبلغ */}
                      <td className="py-3 px-4 font-bold font-mono">
                        <span className="text-orange-600 text-sm">{record.amount}</span>{' '}
                        <span className="text-[10px] text-slate-500 font-sans">{record.currency || 'د.م'}</span>
                        {record.paidAmount && record.paidCurrency && record.paidCurrency !== record.currency && (
                          <span className="block text-[10px] text-slate-400 font-mono">
                            ({record.paidAmount} {record.paidCurrency})
                          </span>
                        )}
                      </td>

                      {/* 4. طريقة الدفع */}
                      <td className="py-3 px-4">
                        <span className="px-2.5 py-1 rounded-xl bg-slate-100 font-bold text-[11px] text-slate-800 inline-block border border-slate-200">
                          {getMethodLabel(record.paymentMethod)}
                        </span>
                      </td>

                      {/* 4b. عمولة الدفع الإلكتروني +3.6% والإجمالي المدفوع */}
                      <td className="py-3 px-4 text-[11px] whitespace-nowrap">
                        {(() => {
                          const eligible = isCommissionEligiblePaymentMethod(record.paymentMethod);
                          const isExcludedStatus =
                            record.commissionStatus === 'excluded_refunded' ||
                            record.commissionStatus === 'excluded_failed' ||
                            record.status === 'failed' ||
                            (record.status as string) === 'cancelled' ||
                            (record.status as string) === 'rejected' ||
                            (record.status as string) === 'refunded';

                          if (!eligible) {
                            return (
                              <span className="px-2 py-0.5 rounded-md bg-slate-100 text-slate-600 font-semibold border border-slate-200">
                                {tr('معفاة (0%)', lang)}
                              </span>
                            );
                          }
                          if (isExcludedStatus) {
                            return (
                              <span className="px-2 py-0.5 rounded-md bg-rose-50 text-rose-700 font-semibold border border-rose-200">
                                {tr('مستبعدة (0)', lang)}
                              </span>
                            );
                          }
                          if (!isCommissionCountableStatus(record.status)) {
                            return (
                              <span className="px-2 py-0.5 rounded-md bg-amber-50 text-amber-800 font-semibold border border-amber-200">
                                {tr('معلّقة (تُحتسب عند التأكيد)', lang)}
                              </span>
                            );
                          }
                          const rate = Number(record.commissionRate) > 0 ? Number(record.commissionRate) : 3.6;
                          const orig = Number(record.originalAmount ?? record.amount) || 0;
                          const comm =
                            record.commissionAmount !== undefined
                              ? Number(record.commissionAmount)
                              : Math.round(orig * (rate / 100) * 100) / 100;
                          const isAdditive =
                            record.originalAmount !== undefined ||
                            Number(record.grossAmount || 0) > orig + 0.001 ||
                            Math.abs(Number(record.netAmount ?? orig) - orig) < 0.01;
                          const gross =
                            record.grossAmount !== undefined
                              ? Number(record.grossAmount)
                              : isAdditive
                                ? Math.round((orig + comm) * 100) / 100
                                : orig;
                          const net =
                            record.netAmount !== undefined
                              ? Number(record.netAmount)
                              : isAdditive
                                ? orig
                                : Math.round((gross - comm) * 100) / 100;

                          return isAdditive ? (
                            <div className="space-y-0.5 font-mono">
                              <div className="text-amber-700 font-bold" dir="ltr">
                                +{formatCommissionMoney(comm, record.currency || 'MAD')} (+{rate}%)
                              </div>
                              <div className="text-emerald-700 font-black">
                                {tr('الإجمالي المدفوع:', lang)}{' '}
                                <span dir="ltr">{formatCommissionMoney(gross, record.currency || 'MAD')}</span>
                              </div>
                            </div>
                          ) : (
                            <div className="space-y-0.5 font-mono">
                              <div className="text-rose-700 font-bold" dir="ltr">
                                -{formatCommissionMoney(comm, record.currency || 'MAD')} ({rate}%)
                              </div>
                              <div className="text-emerald-700 font-black">
                                {tr('الصافي:', lang)} {formatCommissionMoney(net, record.currency || 'MAD')}
                              </div>
                            </div>
                          );
                        })()}
                      </td>

                      {/* 5. PayPal Order ID */}
                      <td className="py-3 px-4 font-mono text-[11px]" dir="ltr">
                        {record.paypalOrderId ? (
                          <div className="flex items-center gap-1">
                            <span className="truncate max-w-[110px]" title={record.paypalOrderId}>
                              {record.paypalOrderId}
                            </span>
                            <button
                              type="button"
                              onClick={() => handleCopy(record.paypalOrderId!, `order_${record.id}`)}
                              className="text-slate-400 hover:text-orange-600 p-0.5 cursor-pointer"
                              title={tr('نسخ رقم الطلب', lang)}
                            >
                              {copiedField === `order_${record.id}` ? (
                                <Check className="w-3 h-3 text-emerald-600" />
                              ) : (
                                <Copy className="w-3 h-3" />
                              )}
                            </button>
                          </div>
                        ) : (
                          <span className="text-slate-400">-</span>
                        )}
                      </td>

                      {/* 6. Transaction ID */}
                      <td className="py-3 px-4 font-mono text-[11px]" dir="ltr">
                        {record.transactionId ? (
                          <div className="flex items-center gap-1">
                            <span className="truncate max-w-[110px] text-emerald-700 font-bold" title={record.transactionId}>
                              {record.transactionId}
                            </span>
                            <button
                              type="button"
                              onClick={() => handleCopy(record.transactionId!, `tx_${record.id}`)}
                              className="text-slate-400 hover:text-emerald-600 p-0.5 cursor-pointer"
                              title={tr('نسخ معرّف المعاملة', lang)}
                            >
                              {copiedField === `tx_${record.id}` ? (
                                <Check className="w-3 h-3 text-emerald-600" />
                              ) : (
                                <Copy className="w-3 h-3" />
                              )}
                            </button>
                          </div>
                        ) : (
                          <span className="text-slate-400">-</span>
                        )}
                      </td>

                      {/* 7. تاريخ العملية */}
                      <td className="py-3 px-4 text-[11px] text-slate-500 whitespace-nowrap">
                        {record.createdAt ? (
                          <span>{formatLocalizedDate(record.createdAt, lang, {
                            year: 'numeric',
                            month: 'numeric',
                            day: 'numeric',
                            hour: '2-digit',
                            minute: '2-digit',
                          })}</span>
                        ) : (
                          <span>-</span>
                        )}
                      </td>

                      {/* 8. حالة الدفع */}
                      <td className="py-3 px-4 whitespace-nowrap">
                        {isConfirmed ? (
                          <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[10px] font-bold bg-emerald-100 text-emerald-800 border border-emerald-200">
                            <CheckCircle2 className="w-3 h-3" />
                            <span>{tr('ناجحة ومؤكدة', lang)}</span>
                          </span>
                        ) : isFailed ? (
                          <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[10px] font-bold bg-rose-100 text-rose-800 border border-rose-200">
                            <XCircle className="w-3 h-3" />
                            <span>{tr('غير مكتملة / ملغاة', lang)}</span>
                          </span>
                        ) : (
                          <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[10px] font-bold bg-amber-100 text-amber-800 border border-amber-200">
                            <Clock className="w-3 h-3" />
                            <span>{tr('قيد التحقق', lang)}</span>
                          </span>
                        )}
                      </td>

                      {/* 9. البيئة Sandbox / Live */}
                      <td className="py-3 px-4 text-center whitespace-nowrap">
                        <span className={`px-2 py-0.5 rounded-md font-mono text-[10px] font-bold ${
                          isLive
                            ? 'bg-purple-100 text-purple-800 border border-purple-200'
                            : 'bg-amber-100 text-amber-800 border border-amber-200'
                        }`}>
                          {isLive ? 'Live' : 'Sandbox'}
                        </span>
                      </td>

                      {/* 10. زر التفاصيل */}
                      <td className="py-3 px-4 text-center">
                        <button
                          type="button"
                          onClick={() => setSelectedRecord(record)}
                          className="px-2.5 py-1 rounded-lg bg-slate-100 hover:bg-orange-100 hover:text-orange-700 text-slate-600 text-[11px] font-bold transition-colors cursor-pointer"
                        >
                          {tr('معاينة', lang)}
                        </button>
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* Record Details Modal */}
      {selectedRecord && (
        <div className="fixed inset-0 z-50 bg-slate-900/60 backdrop-blur-xs flex items-center justify-center p-4" dir={isRtl ? 'rtl' : 'ltr'}>
          <div className="bg-white w-full max-w-lg rounded-3xl shadow-2xl border border-slate-200 overflow-hidden animate-scale-in">
            <div className="p-5 bg-gradient-to-r from-orange-600 to-amber-600 text-white flex items-center justify-between">
              <div className="flex items-center gap-2 font-bold text-sm">
                <Heart className="w-5 h-5 fill-white" />
                <span>{tr('تفاصيل عملية دعم المنصة', lang)}</span>
              </div>
              <button
                type="button"
                onClick={() => setSelectedRecord(null)}
                className="w-8 h-8 rounded-full bg-white/20 hover:bg-white/30 text-white flex items-center justify-center text-sm font-bold cursor-pointer"
              >
                ✕
              </button>
            </div>

            <div className="p-6 space-y-4 text-xs">
              <div className="grid grid-cols-2 gap-3 p-4 bg-slate-50 rounded-2xl border border-slate-200">
                <div>
                  <span className="text-slate-500 block">{tr('اسم الداعم:', lang)}</span>
                  <span className="font-bold text-slate-900">{selectedRecord.donorName || tr('مساهم كريم', lang)}</span>
                </div>
                <div>
                  <span className="text-slate-500 block">{tr('رقم الهاتف / واتساب:', lang)}</span>
                  <span className="font-mono font-bold text-slate-900" dir="ltr">{selectedRecord.donorPhone || '-'}</span>
                </div>
                <div>
                  <span className="text-slate-500 block">{tr('المبلغ:', lang)}</span>
                  <span className="font-mono font-bold text-orange-600 text-sm">
                    {selectedRecord.amount} {selectedRecord.currency}
                  </span>
                </div>
                <div>
                  <span className="text-slate-500 block">{tr('طريقة الدفع:', lang)}</span>
                  <span className="font-bold text-slate-800">{getMethodLabel(selectedRecord.paymentMethod)}</span>
                </div>
                {isCommissionEligiblePaymentMethod(selectedRecord.paymentMethod) && (() => {
                  const isCountable =
                    isCommissionCountableStatus(selectedRecord.status) &&
                    selectedRecord.commissionStatus !== 'excluded_refunded' &&
                    selectedRecord.commissionStatus !== 'excluded_failed';
                  const rate = Number(selectedRecord.commissionRate) > 0 ? Number(selectedRecord.commissionRate) : 3.6;
                  const orig = Number(selectedRecord.originalAmount ?? selectedRecord.amount ?? 0);
                  const comm =
                    selectedRecord.commissionAmount !== undefined
                      ? Number(selectedRecord.commissionAmount)
                      : Math.round(orig * (rate / 100) * 100) / 100;
                  const isAdditive =
                    selectedRecord.originalAmount !== undefined ||
                    Number(selectedRecord.grossAmount || 0) > orig + 0.001 ||
                    Math.abs(Number(selectedRecord.netAmount ?? orig) - orig) < 0.01;
                  const gross =
                    selectedRecord.grossAmount !== undefined
                      ? Number(selectedRecord.grossAmount)
                      : isAdditive
                        ? Math.round((orig + comm) * 100) / 100
                        : orig;
                  const net =
                    selectedRecord.netAmount !== undefined
                      ? Number(selectedRecord.netAmount)
                      : isAdditive
                        ? orig
                        : Math.round((gross - comm) * 100) / 100;

                  return (
                    <div className="col-span-2 pt-2 border-t border-slate-200 grid grid-cols-2 gap-3">
                      <div>
                        <span className="text-slate-500 block">
                          {isAdditive
                            ? tr('عمولة الدفع الإلكتروني المضافة (+3.6%):', lang)
                            : tr('عمولة الخدمة (3.6%):', lang)}
                        </span>
                        <span className="font-mono font-bold text-amber-700" dir="ltr">
                          {isCountable
                            ? `${isAdditive ? '+' : '-'}${formatCommissionMoney(comm, selectedRecord.currency || 'MAD')}`
                            : tr('0 (مستبعدة / غير مؤكدة)', lang)}
                        </span>
                      </div>
                      <div>
                        <span className="text-slate-500 block">
                          {isAdditive
                            ? tr('المبلغ الإجمالي المدفوع (شاملاً العمولة):', lang)
                            : tr('صافي المبلغ المستحق:', lang)}
                        </span>
                        <span className="font-mono font-black text-emerald-700" dir="ltr">
                          {isCountable
                            ? formatCommissionMoney(isAdditive ? gross : net, selectedRecord.currency || 'MAD')
                            : '-'}
                        </span>
                      </div>
                    </div>
                  );
                })()}
              </div>

              <div className="space-y-2 p-4 bg-white rounded-2xl border border-slate-200">
                <div className="flex items-center justify-between">
                  <span className="text-slate-500">PayPal Order ID:</span>
                  <span className="font-mono text-slate-900 font-bold" dir="ltr">{selectedRecord.paypalOrderId || '-'}</span>
                </div>
                <div className="flex items-center justify-between">
                  <span className="text-slate-500">Transaction ID:</span>
                  <span className="font-mono text-emerald-700 font-bold" dir="ltr">{selectedRecord.transactionId || '-'}</span>
                </div>
                <div className="flex items-center justify-between">
                  <span className="text-slate-500">{tr('البيئة المعتمدة:', lang)}</span>
                  <span className="font-bold font-mono text-purple-700">{selectedRecord.mode || 'sandbox'}</span>
                </div>
                <div className="flex items-center justify-between">
                  <span className="text-slate-500">{tr('تاريخ ووقت التحصيل:', lang)}</span>
                  <span className="font-mono text-slate-700">
                    {selectedRecord.createdAt ? formatLocalizedDate(selectedRecord.createdAt, lang, { year: 'numeric', month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' }) : '-'}
                  </span>
                </div>
                <div className="flex items-center justify-between">
                  <span className="text-slate-500">{tr('حالة العملية:', lang)}</span>
                  <span className="font-bold text-emerald-700">
                    {selectedRecord.status === 'confirmed' || (selectedRecord as any).status === 'completed' ? tr('مؤكدة وناجحة', lang) : selectedRecord.status}
                  </span>
                </div>
                {selectedRecord.donorNote && (
                  <div className="pt-2 border-t border-slate-100">
                    <span className="text-slate-500 block mb-1">{tr('ملاحظة الداعم:', lang)}</span>
                    <p className="p-2.5 bg-slate-50 rounded-xl text-slate-800 leading-relaxed font-sans">
                      {selectedRecord.donorNote}
                    </p>
                  </div>
                )}
              </div>

              <div className="flex justify-end pt-2">
                <button
                  type="button"
                  onClick={() => setSelectedRecord(null)}
                  className="px-5 py-2 rounded-xl bg-slate-800 hover:bg-slate-900 text-white font-bold cursor-pointer"
                >
                  {tr('إغلاق', lang)}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
