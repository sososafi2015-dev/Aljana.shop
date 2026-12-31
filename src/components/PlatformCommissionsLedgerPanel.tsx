import React, { useEffect, useMemo, useState } from 'react';
import {
  Percent,
  Wallet,
  CreditCard,
  RefreshCw,
  Search,
  Download,
  CheckCircle2,
  XCircle,
  RotateCcw,
  Loader2,
  ShieldCheck,
  Calculator,
  AlertTriangle,
} from 'lucide-react';
import {
  PlatformCommissionRecord,
  PlatformCommissionSummaryStats,
} from '../types';
import {
  formatCommissionMoney,
  getCommissionPurposeLabelAr,
} from '../utils/paymentCommissionEngine';
import { getMasterAuthToken } from '../authSessionClient';
import { getFirebaseIdTokenHeader } from '../firebase';

interface PlatformCommissionsLedgerPanelProps {
  onShowToast?: (message: string, type?: 'success' | 'error' | 'info') => void;
}

export const PlatformCommissionsLedgerPanel: React.FC<PlatformCommissionsLedgerPanelProps> = ({
  onShowToast,
}) => {
  const [records, setRecords] = useState<PlatformCommissionRecord[]>([]);
  const [summary, setSummary] = useState<PlatformCommissionSummaryStats | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [methodFilter, setMethodFilter] = useState<'all' | 'paypal' | 'card'>('all');
  const [purposeFilter, setPurposeFilter] = useState<string>('all');
  const [statusFilter, setStatusFilter] = useState<'all' | 'active' | 'excluded'>('all');
  const [searchQuery, setSearchQuery] = useState('');
  const [actionBusyId, setActionBusyId] = useState<string | null>(null);

  const loadCommissions = async () => {
    setLoading(true);
    setError(null);
    try {
      const token = getMasterAuthToken();
      const fbHeaders = await getFirebaseIdTokenHeader().catch(() => ({} as Record<string, string>));
      const res = await fetch('/api/paypal/commissions', {
        credentials: 'same-origin',
        headers: {
          ...fbHeaders,
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
        },
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.success) {
        throw new Error(data.message || data.error || 'تعذر تحميل سجل العمولات.');
      }
      setRecords(Array.isArray(data.records) ? data.records : []);
      setSummary(data.summary || null);
    } catch (err: any) {
      setError(err?.message || 'حدث خطأ أثناء تحميل سجل العمولات.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void loadCommissions();
  }, []);

  const filteredRecords = useMemo(() => {
    return records.filter((rec) => {
      if (methodFilter === 'paypal' && rec.paymentMethod !== 'paypal') return false;
      if (methodFilter === 'card' && rec.paymentMethod !== 'card' && rec.paymentMethod !== 'credit_card') {
        return false;
      }
      if (purposeFilter !== 'all' && rec.purpose !== purposeFilter) return false;
      if (statusFilter === 'active' && (!rec.isCountable || rec.commissionStatus !== 'active')) {
        return false;
      }
      if (statusFilter === 'excluded' && rec.isCountable && rec.commissionStatus === 'active') {
        return false;
      }
      if (searchQuery.trim()) {
        const q = searchQuery.trim().toLowerCase();
        const text = `${rec.payerName || ''} ${rec.tenantName || ''} ${rec.paypalOrderId || ''} ${rec.transactionId || ''} ${rec.sourceRecordId || ''}`.toLowerCase();
        if (!text.includes(q)) return false;
      }
      return true;
    });
  }, [records, methodFilter, purposeFilter, statusFilter, searchQuery]);

  const handleMarkRefundedOrFailed = async (
    rec: PlatformCommissionRecord,
    targetStatus: 'refunded' | 'cancelled'
  ) => {
    setActionBusyId(rec.id);
    try {
      const token = getMasterAuthToken();
      const fbHeaders = await getFirebaseIdTokenHeader().catch(() => ({} as Record<string, string>));
      const res = await fetch('/api/paypal/commissions/refund-status', {
        method: 'POST',
        credentials: 'same-origin',
        headers: {
          'Content-Type': 'application/json',
          ...fbHeaders,
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
        },
        body: JSON.stringify({
          commissionId: rec.id,
          orderId: rec.paypalOrderId,
          captureId: rec.transactionId,
          sourceRecordId: rec.sourceRecordId,
          targetStatus,
          reason:
            targetStatus === 'refunded'
              ? 'استرداد يدوي موثق من لوحة الإدارة العامة (استبعاد العمولة 3.6%)'
              : 'إلغاء يدوي موثق من لوحة الإدارة العامة (استبعاد العمولة 3.6%)',
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (res.ok && data.success) {
        if (Array.isArray(data.records)) setRecords(data.records);
        if (data.summary) setSummary(data.summary);
        onShowToast?.(
          targetStatus === 'refunded'
            ? 'تم تسجيل استرداد المبلغ واستبعاد عمولة 3.6% بنجاح.'
            : 'تم تسجيل إلغاء العملية واستبعاد عمولة 3.6% بنجاح.',
          'success'
        );
      } else {
        const msg = data.message || 'تعذر تحديث حالة الاستبعاد.';
        setError(msg);
        onShowToast?.(msg, 'error');
      }
    } catch (err: any) {
      const msg = err?.message || 'تعذر تحديث حالة المعاملة.';
      setError(msg);
      onShowToast?.(msg, 'error');
    } finally {
      setActionBusyId(null);
    }
  };

  const exportCsv = () => {
    const header = [
      'ID',
      'Date',
      'Section',
      'Method',
      'Payer/Tenant',
      'PayPal Order ID',
      'Transaction ID',
      'Currency',
      'Original Amount',
      'Rate (%)',
      'Added Commission (+3.6%)',
      'Total Paid (Gross)',
      'Retained Original Amount',
      'Status',
    ];
    const rows = filteredRecords.map((r) => {
      const origAmt = r.originalAmount ?? r.netAmount ?? r.grossAmount;
      return [
        r.id,
        r.createdAt,
        getCommissionPurposeLabelAr(r.purpose),
        r.paymentMethodLabel,
        r.tenantName || r.payerName || '',
        r.paypalOrderId || '',
        r.transactionId || '',
        r.currency,
        origAmt,
        r.commissionRate,
        r.commissionAmount,
        r.grossAmount,
        r.netAmount,
        r.commissionStatus,
      ];
    });
    const csv = [header, ...rows]
      .map((line) => line.map((cell) => `"${String(cell ?? '').replace(/"/g, '""')}"`).join(','))
      .join('\n');
    const blob = new Blob(['\uFEFF' + csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `syomax-commissions-3.6pct-${new Date().toISOString().split('T')[0]}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  return (
    <div className="space-y-6" dir="rtl" data-testid="platform-commissions-ledger-panel">
      {/* Header Banner */}
      <div className="bg-gradient-to-l from-indigo-700 via-indigo-800 to-slate-900 rounded-3xl p-5 sm:p-6 text-white shadow-lg border border-indigo-500/30">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div className="space-y-1.5">
            <div className="inline-flex items-center gap-2 px-3 py-1 rounded-full bg-white/15 text-xs font-black">
              <Percent className="w-3.5 h-3.5 text-amber-300" />
              <span>النظام الآلي الموحد لعمولة الدفع الإلكتروني — +3.6% مضافة على العميل</span>
            </div>
            <h3 className="text-xl sm:text-2xl font-black">
              سجل وإحصائيات عمولة الدفع الإلكتروني (PayPal والبطاقة البنكية)
            </h3>
            <p className="text-xs sm:text-sm text-indigo-100 max-w-2xl leading-relaxed">
              تُضاف عمولة خدمة بنسبة <strong className="text-white">+3.6%</strong> تلقائياً فوق المبلغ الأصلي عند الدفع عبر PayPal أو البطاقة البنكية في جميع أقسام المنصة (يتحملها العميل دون أي اقتطاع من المبلغ الأصلي)، وتُستثنى تماماً التحويلات البنكية (Attijariwafa / CIH) وCash Plus والعمليات الفاشلة أو الملغاة أو المستردة.
            </p>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={loadCommissions}
              disabled={loading}
              className="px-3.5 py-2 rounded-xl bg-white/15 hover:bg-white/25 text-white text-xs font-bold flex items-center gap-1.5 cursor-pointer transition"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
              <span>تحديث السجل</span>
            </button>
            <button
              type="button"
              onClick={exportCsv}
              className="px-3.5 py-2 rounded-xl bg-emerald-500 hover:bg-emerald-600 text-white text-xs font-bold flex items-center gap-1.5 cursor-pointer transition"
            >
              <Download className="w-3.5 h-3.5" />
              <span>تصدير CSV</span>
            </button>
          </div>
        </div>
      </div>

      {/* Policy Clarification Badges */}
      <div className="grid grid-cols-1 md:grid-cols-3 gap-3 text-xs">
        <div className="p-3.5 rounded-2xl bg-emerald-50 border border-emerald-200 flex items-start gap-2.5">
          <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0 mt-0.5" />
          <div>
            <p className="font-black text-emerald-950">العمليات المشمولة بالعمولة المضافة (+3.6%)</p>
            <p className="text-emerald-800/80 mt-0.5">
              دعم المنصة، تفعيل/تجديد اشتراكات الجمعيات، الحملات الإعلانية، وخدمة إعداد المنصة عبر PayPal أو البطاقة البنكية.
            </p>
          </div>
        </div>
        <div className="p-3.5 rounded-2xl bg-sky-50 border border-sky-200 flex items-start gap-2.5">
          <ShieldCheck className="w-4 h-4 text-sky-600 shrink-0 mt-0.5" />
          <div>
            <p className="font-black text-sky-950">طرق معفاة تماماً (0%)</p>
            <p className="text-sky-800/80 mt-0.5">
              التجاري وفا بنك، سياش بنك (CIH Bank)، وكاش بليس (Cash Plus) لا تخضع لأي عمولة إضافية (0.00%).
            </p>
          </div>
        </div>
        <div className="p-3.5 rounded-2xl bg-amber-50 border border-amber-200 flex items-start gap-2.5">
          <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0 mt-0.5" />
          <div>
            <p className="font-black text-amber-950">استبعاد الفشل والإلغاء والاسترداد</p>
            <p className="text-amber-800/80 mt-0.5">
              يتم تصفير العمولة واستبعادها فوراً من الإجمالي عند فشل العملية أو إلغائها أو استردادها (Refund Webhook).
            </p>
          </div>
        </div>
      </div>

      {/* KPI Summary Cards */}
      {summary && (
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
          <div className="bg-white rounded-2xl border border-slate-200 p-4 shadow-sm space-y-1.5">
            <div className="flex items-center justify-between text-xs text-slate-500 font-bold">
              <span>إجمالي العمليات المؤكدة</span>
              <Calculator className="w-4 h-4 text-indigo-600" />
            </div>
            <div className="text-2xl font-black text-slate-900">{summary.activeCount}</div>
            <div className="text-[11px] text-slate-500">
              PayPal: <strong>{summary.byMethod.paypal.count}</strong> | البطاقات البنكية:{' '}
              <strong>{summary.byMethod.card.count}</strong>
            </div>
          </div>

          <div className="bg-white rounded-2xl border border-slate-200 p-4 shadow-sm space-y-1.5">
            <div className="flex items-center justify-between text-xs text-slate-500 font-bold">
              <span>إجمالي المبالغ المدفوعة (مع العمولة)</span>
              <Wallet className="w-4 h-4 text-slate-700" />
            </div>
            <div className="space-y-1">
              {summary.totalsByCurrency.length === 0 ? (
                <div className="text-xl font-black text-slate-400">0.00</div>
              ) : (
                summary.totalsByCurrency.map((t) => (
                  <div key={t.currency} className="text-lg font-black text-slate-900" dir="ltr">
                    {formatCommissionMoney(t.grossTotal, t.currency)}
                  </div>
                ))
              )}
            </div>
          </div>

          <div className="bg-amber-50/70 rounded-2xl border border-amber-200 p-4 shadow-sm space-y-1.5">
            <div className="flex items-center justify-between text-xs text-amber-800 font-bold">
              <span>إجمالي عمولات الدفع الإلكتروني المضافة (+3.6%)</span>
              <Percent className="w-4 h-4 text-amber-600" />
            </div>
            <div className="space-y-1">
              {summary.totalsByCurrency.length === 0 ? (
                <div className="text-xl font-black text-amber-700">0.00</div>
              ) : (
                summary.totalsByCurrency.map((t) => (
                  <div key={t.currency} className="text-lg font-black text-amber-800" dir="ltr">
                    + {formatCommissionMoney(t.commissionTotal, t.currency)}
                  </div>
                ))
              )}
            </div>
          </div>

          <div className="bg-emerald-50/70 rounded-2xl border border-emerald-200 p-4 shadow-sm space-y-1.5">
            <div className="flex items-center justify-between text-xs text-emerald-800 font-bold">
              <span>المبالغ الأصلية المحصّلة (دون اقتطاع)</span>
              <CheckCircle2 className="w-4 h-4 text-emerald-600" />
            </div>
            <div className="space-y-1">
              {summary.totalsByCurrency.length === 0 ? (
                <div className="text-xl font-black text-emerald-700">0.00</div>
              ) : (
                summary.totalsByCurrency.map((t) => (
                  <div key={t.currency} className="text-lg font-black text-emerald-800" dir="ltr">
                    {formatCommissionMoney(t.netTotal, t.currency)}
                  </div>
                ))
              )}
            </div>
            <div className="text-[11px] text-rose-700 font-bold">
              مستبعدة (مسترجعة/فاشلة): {summary.excludedRefundedCount + summary.excludedFailedCount}
            </div>
          </div>
        </div>
      )}

      {/* Filters Bar */}
      <div className="bg-white rounded-2xl border border-slate-200 p-4 flex flex-wrap items-center gap-3">
        <div className="relative flex-1 min-w-[200px]">
          <Search className="w-4 h-4 text-slate-400 absolute right-3 top-1/2 -translate-y-1/2" />
          <input
            type="text"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="بحث باسم الداعم، الجمعية، رقم الطلب أو المعاملة..."
            className="w-full pr-9 pl-3 py-2 rounded-xl border border-slate-200 text-xs focus:ring-2 focus:ring-indigo-500 outline-none"
          />
        </div>

        <select
          value={methodFilter}
          onChange={(e) => setMethodFilter(e.target.value as any)}
          className="px-3 py-2 rounded-xl border border-slate-200 text-xs font-bold bg-white outline-none"
        >
          <option value="all">كل طرق الدفع المشمولة</option>
          <option value="paypal">PayPal فقط</option>
          <option value="card">البطاقة البنكية فقط</option>
        </select>

        <select
          value={purposeFilter}
          onChange={(e) => setPurposeFilter(e.target.value)}
          className="px-3 py-2 rounded-xl border border-slate-200 text-xs font-bold bg-white outline-none"
        >
          <option value="all">كل أقسام المنصة</option>
          <option value="platform_support">دعم المنصة</option>
          <option value="activation">تفعيل اشتراك الجمعية</option>
          <option value="renewal">تجديد اشتراك الجمعية</option>
          <option value="ad_campaign">الحملات الإعلانية</option>
          <option value="setup_service">خدمة إعداد المنصة</option>
        </select>

        <select
          value={statusFilter}
          onChange={(e) => setStatusFilter(e.target.value as any)}
          className="px-3 py-2 rounded-xl border border-slate-200 text-xs font-bold bg-white outline-none"
        >
          <option value="all">كل الحالات ({records.length})</option>
          <option value="active">عمليات محتسبة (مؤكدة)</option>
          <option value="excluded">مستبعدة (مستردة / فاشلة / ملغاة)</option>
        </select>
      </div>

      {error && (
        <div className="p-3.5 rounded-xl bg-rose-50 border border-rose-200 text-rose-800 text-xs font-bold">
          {error}
        </div>
      )}

      {/* Table */}
      <div className="bg-white rounded-3xl border border-slate-200 shadow-sm overflow-hidden">
        {loading ? (
          <div className="p-10 text-center flex flex-col items-center gap-2 text-slate-500 text-xs">
            <Loader2 className="w-6 h-6 animate-spin text-indigo-600" />
            <span>جاري تحميل ومزامنة سجل العمولات (3.6%) من السحابة...</span>
          </div>
        ) : filteredRecords.length === 0 ? (
          <div className="p-10 text-center text-slate-500 text-xs font-bold">
            لا توجد عمليات PayPal أو بطاقات بنكية مطابقة للتصفية الحالية.
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-right text-xs">
              <thead className="bg-slate-50 border-b border-slate-200 text-slate-600 font-black">
                <tr>
                  <th className="py-3.5 px-4">التاريخ</th>
                  <th className="py-3.5 px-4">القسم / الغرض</th>
                  <th className="py-3.5 px-4">الجهة / الداعم</th>
                  <th className="py-3.5 px-4">الوسيلة</th>
                  <th className="py-3.5 px-4">المبلغ الأصلي</th>
                  <th className="py-3.5 px-4">عمولة +3.6% المضافة</th>
                  <th className="py-3.5 px-4">الإجمالي المدفوع (مع العمولة)</th>
                  <th className="py-3.5 px-4">الحالة</th>
                  <th className="py-3.5 px-4">إجراءات</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {filteredRecords.map((rec) => {
                  const isExcluded = !rec.isCountable || rec.commissionStatus !== 'active';
                  const isCard = rec.paymentMethod === 'card' || rec.paymentMethod === 'credit_card';
                  const origAmount = rec.originalAmount ?? rec.netAmount ?? rec.grossAmount;
                  const origPaidAmount = rec.paidOriginalAmount ?? rec.paidNetAmount;
                  return (
                    <tr
                      key={rec.id}
                      className={isExcluded ? 'bg-rose-50/40 text-slate-500' : 'hover:bg-slate-50/80'}
                    >
                      <td className="py-3 px-4 whitespace-nowrap font-mono text-[11px]">
                        {rec.createdAt ? new Date(rec.createdAt).toLocaleDateString('ar-MA') : '—'}
                      </td>
                      <td className="py-3 px-4 font-bold text-slate-800 whitespace-nowrap">
                        {getCommissionPurposeLabelAr(rec.purpose)}
                      </td>
                      <td className="py-3 px-4">
                        <div className="font-bold text-slate-900">
                          {rec.tenantName || rec.payerName || 'داعم للمنصة'}
                        </div>
                        {(rec.paypalOrderId || rec.transactionId) && (
                          <div className="font-mono text-[10px] text-slate-400" dir="ltr">
                            {rec.transactionId || rec.paypalOrderId}
                          </div>
                        )}
                      </td>
                      <td className="py-3 px-4 whitespace-nowrap">
                        <span
                          className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-lg font-bold text-[11px] ${
                            isCard
                              ? 'bg-blue-50 text-blue-800 border border-blue-200'
                              : 'bg-sky-50 text-[#003087] border border-sky-200'
                          }`}
                        >
                          {isCard ? <CreditCard className="w-3 h-3" /> : <Wallet className="w-3 h-3" />}
                          <span>{isCard ? 'بطاقة بنكية' : 'PayPal'}</span>
                        </span>
                      </td>
                      <td className="py-3 px-4 whitespace-nowrap font-black text-slate-900" dir="ltr">
                        {formatCommissionMoney(origAmount, rec.currency)}
                        {origPaidAmount && rec.paidCurrency && rec.paidCurrency !== rec.currency && (
                          <div className="text-[10px] font-normal text-slate-400">
                            ({formatCommissionMoney(origPaidAmount, rec.paidCurrency)})
                          </div>
                        )}
                      </td>
                      <td className="py-3 px-4 whitespace-nowrap font-black text-amber-700" dir="ltr">
                        {isExcluded ? (
                          <span className="line-through text-slate-400">
                            + {formatCommissionMoney(rec.originalCommissionAmount, rec.currency)}
                          </span>
                        ) : (
                          `+ ${formatCommissionMoney(rec.commissionAmount, rec.currency)}`
                        )}
                      </td>
                      <td className="py-3 px-4 whitespace-nowrap font-black text-emerald-700" dir="ltr">
                        {isExcluded ? (
                          <span>0.00 {rec.currency}</span>
                        ) : (
                          <>
                            {formatCommissionMoney(rec.grossAmount, rec.currency)}
                            {rec.paidGrossAmount && rec.paidCurrency && rec.paidCurrency !== rec.currency && (
                              <div className="text-[10px] font-normal text-slate-400">
                                ({formatCommissionMoney(rec.paidGrossAmount, rec.paidCurrency)})
                              </div>
                            )}
                          </>
                        )}
                      </td>
                      <td className="py-3 px-4 whitespace-nowrap">
                        {rec.commissionStatus === 'active' ? (
                          <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-emerald-100 text-emerald-800 font-bold text-[11px]">
                            <CheckCircle2 className="w-3 h-3" />
                            <span>مضافة (+3.6%)</span>
                          </span>
                        ) : rec.commissionStatus === 'excluded_refunded' ? (
                          <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-amber-100 text-amber-800 font-bold text-[11px]">
                            <RotateCcw className="w-3 h-3" />
                            <span>مسترجعة (معفاة)</span>
                          </span>
                        ) : (
                          <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-rose-100 text-rose-800 font-bold text-[11px]">
                            <XCircle className="w-3 h-3" />
                            <span>فاشلة / ملغاة (معفاة)</span>
                          </span>
                        )}
                      </td>
                      <td className="py-3 px-4 whitespace-nowrap">
                        {!isExcluded ? (
                          <div className="flex items-center gap-1.5">
                            <button
                              type="button"
                              disabled={actionBusyId === rec.id}
                              onClick={() => handleMarkRefundedOrFailed(rec, 'refunded')}
                              className="px-2 py-1 rounded-lg bg-amber-50 hover:bg-amber-100 text-amber-800 border border-amber-200 font-bold text-[10px] cursor-pointer transition"
                              title="توثيق استرداد المبلغ واستبعاد العمولة"
                            >
                              {actionBusyId === rec.id ? '...' : 'تسجيل استرداد'}
                            </button>
                            <button
                              type="button"
                              disabled={actionBusyId === rec.id}
                              onClick={() => handleMarkRefundedOrFailed(rec, 'cancelled')}
                              className="px-2 py-1 rounded-lg bg-rose-50 hover:bg-rose-100 text-rose-800 border border-rose-200 font-bold text-[10px] cursor-pointer transition"
                              title="توثيق إلغاء/فشل العملية واستبعاد العمولة"
                            >
                              إلغاء
                            </button>
                          </div>
                        ) : (
                          <span className="text-[10px] text-slate-400">
                            {rec.voidedAt ? new Date(rec.voidedAt).toLocaleDateString('ar-MA') : 'مستبعدة'}
                          </span>
                        )}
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
  );
};
