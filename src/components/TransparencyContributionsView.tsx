import React, { useState, useMemo } from 'react';
import { motion, AnimatePresence } from 'motion/react';
import {
  Search,
  Filter,
  CheckCircle2,
  Clock,
  XCircle,
  FileSpreadsheet,
  Download,
  Printer,
  Receipt,
  User,
  ShieldCheck,
  Calendar,
  CreditCard,
  Building2,
  HeartHandshake,
  Landmark,
  Coins,
  ArrowUpRight,
  ChevronDown,
  Sparkles,
  Info,
} from 'lucide-react';
import {
  UnifiedTransparencyContribution,
  getPaymentMethodArabicLabel,
} from '../utils/transparencyUtils';
import { AssociationSettings, Language, PaymentMethodType } from '../types';
import { SmartAmount } from './SmartAmount';
import { getCurrencyLabel, resolveAssociationCurrency } from '../utils/currencyEngine';
import { tr } from '../i18n/tr';
import { getLocalizedText, SUPPORTED_LANGUAGES } from '../utils/languageEngine';

interface TransparencyContributionsViewProps {
  contributions: UnifiedTransparencyContribution[];
  lang: Language;
  onOpenReceipt: (contribution: UnifiedTransparencyContribution) => void;
  onExportCSV?: (items: UnifiedTransparencyContribution[]) => void;
  currency?: string;
}

export const TransparencyContributionsView: React.FC<TransparencyContributionsViewProps> = ({
  contributions,
  lang,
  onOpenReceipt,
  onExportCSV,
  currency = 'د.م',
}) => {
  const assocCurrency = resolveAssociationCurrency({ currency } as AssociationSettings);
  const currLabel = getCurrencyLabel(assocCurrency, lang);
  const [searchTerm, setSearchTerm] = useState('');
  const [statusFilter, setStatusFilter] = useState<'all' | 'approved' | 'pending' | 'unpaid' | 'rejected'>('all');
  const [sourceFilter, setSourceFilter] = useState<'all' | 'campaign' | 'membership' | 'general'>('all');
  const [paymentFilter, setPaymentFilter] = useState<'all' | PaymentMethodType>('all');
  const [sortBy, setSortBy] = useState<'date' | 'amount_desc' | 'amount_asc' | 'donor'>('date');

  // Filter and sort contributions
  const filteredContributions = useMemo(() => {
    return contributions
      .filter((item) => {
        // Search filter
        const term = searchTerm.toLowerCase().trim();
        const matchesSearch =
          !term ||
          item.donorName.toLowerCase().includes(term) ||
          item.typeNameAr.toLowerCase().includes(term) ||
          (item.campaignTitle && item.campaignTitle.toLowerCase().includes(term)) ||
          (item.notes && item.notes.toLowerCase().includes(term)) ||
          (item.receiptNumber && item.receiptNumber.toLowerCase().includes(term)) ||
          item.id.toLowerCase().includes(term);

        // Status filter (strictly bound to actual payment status)
        const isPaidCompletedItem =
          item.status === 'completed' &&
          item.isPaidCompleted !== false &&
          !item.isNegative &&
          item.amountSign !== '-';
        const isUnpaidItem =
          item.status === 'unpaid' ||
          item.status === 'approved' ||
          ((item.isNegative || item.amountSign === '-') && item.status !== 'rejected');
        const isRejectedItem = item.status === 'rejected';
        const isPendingItem = !isPaidCompletedItem && !isUnpaidItem && !isRejectedItem;

        const matchesStatus =
          statusFilter === 'all' ||
          (statusFilter === 'approved' && isPaidCompletedItem) ||
          (statusFilter === 'pending' && isPendingItem) ||
          (statusFilter === 'unpaid' && isUnpaidItem) ||
          (statusFilter === 'rejected' && isRejectedItem);

        // Source filter
        const matchesSource = sourceFilter === 'all' || item.sourceType === sourceFilter;

        // Payment method filter
        const matchesPayment = paymentFilter === 'all' || item.paymentMethod === paymentFilter;

        return matchesSearch && matchesStatus && matchesSource && matchesPayment;
      })
      .sort((a, b) => {
        if (sortBy === 'amount_desc') return b.amount - a.amount;
        if (sortBy === 'amount_asc') return a.amount - b.amount;
        if (sortBy === 'donor') {
          const localeTag = SUPPORTED_LANGUAGES[lang]?.locale || 'ar';
          return a.donorName.localeCompare(b.donorName, localeTag);
        }
        // Default: date descending
        const timeA = new Date(a.createdAt || a.date).getTime() || 0;
        const timeB = new Date(b.createdAt || b.date).getTime() || 0;
        return timeB - timeA;
      });
  }, [contributions, searchTerm, statusFilter, sourceFilter, paymentFilter, sortBy, lang]);

  // Counts & verified totals for pills and summary bar (strictly bound to actual payment status)
  const { counts, paymentTotals } = useMemo(() => {
    const total = contributions.length;
    let approved = 0;
    let pending = 0;
    let unpaid = 0;
    let rejected = 0;
    let approvedTotal = 0;
    let pendingTotal = 0;
    let unpaidTotal = 0;
    for (const c of contributions) {
      const amt = Math.abs(Number(c.amount) || 0);
      if (c.status === 'rejected') {
        rejected++;
      } else if (c.status === 'unpaid' || c.status === 'approved' || c.isNegative || c.amountSign === '-') {
        unpaid++;
        if (c.isFinancial !== false) unpaidTotal += amt;
      } else if (c.status === 'completed' && c.isPaidCompleted !== false) {
        approved++;
        if (c.isFinancial !== false) approvedTotal += amt;
      } else {
        pending++;
        if (c.isFinancial !== false) pendingTotal += amt;
      }
    }
    return {
      counts: { total, approved, pending, unpaid, rejected },
      paymentTotals: { approvedTotal, pendingTotal, unpaidTotal },
    };
  }, [contributions]);

  // CSV Export handler
  const handleExportCSV = () => {
    if (onExportCSV) {
      onExportCSV(filteredContributions);
      return;
    }
    const headers = [
      tr('المرجع', lang),
      tr('المساهم / المتبرع', lang),
      tr('نوع المساهمة', lang),
      tr('المصدر / الحملة', lang),
      `${tr('المبلغ', lang)} (${currLabel})`,
      tr('التاريخ', lang),
      tr('طريقة الأداء', lang),
      tr('الحالة', lang),
      tr('ملاحظات', lang),
    ];
    const rows = filteredContributions.map((c) => {
      const isPaidComp = c.status === 'completed' && c.isPaidCompleted !== false && !c.isNegative && c.amountSign !== '-';
      const isUnpaidRow = c.status === 'unpaid' || c.status === 'approved' || ((c.isNegative || c.amountSign === '-') && c.status !== 'rejected');
      const isNegative = isUnpaidRow || c.status === 'rejected';
      const signedAmount = isNegative ? `-${Math.abs(c.amount)}` : `+${Math.abs(c.amount)}`;
      const statusText = isPaidComp
        ? tr('معتمدة ومكتملة', lang)
        : isUnpaidRow
        ? tr('لم يتم الدفع', lang)
        : c.status === 'rejected'
        ? tr('ملغاة / مرفوضة', lang)
        : tr('قيد المراجعة', lang);
      return [
        c.receiptNumber || c.id,
        c.isAnonymous ? tr('فاعل خير (معفى من الظهور)', lang) : c.donorName,
        tr(c.typeNameAr, lang),
        c.campaignTitle || tr('مساهمة عامة', lang),
        signedAmount,
        `${c.date} ${c.time || ''}`.trim(),
        tr(getPaymentMethodArabicLabel(c.paymentMethod), lang),
        statusText,
        c.notes || '',
      ];
    });

    const csvContent =
      'data:text/csv;charset=utf-8,\uFEFF' +
      [headers.join(','), ...rows.map((e) => e.map((x) => `"${String(x).replace(/"/g, '""')}"`).join(','))].join('\n');

    const encodedUri = encodeURI(csvContent);
    const link = document.createElement('a');
    link.setAttribute('href', encodedUri);
    const filePrefix = tr('سجل_الشفافية_المساهمات', lang);
    link.setAttribute('download', `${filePrefix}_${new Date().toISOString().slice(0, 10)}.csv`);
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
  };

  return (
    <div className="space-y-4">
      {/* Controls: Search, Filters & Export */}
      <div className="bg-white p-4 sm:p-5 rounded-2xl border border-slate-200 shadow-xs space-y-3.5">
        <div className="flex flex-col lg:flex-row items-stretch lg:items-center justify-between gap-3">
          {/* Search Box */}
          <div className="relative flex-1">
            <Search className="w-4 h-4 text-slate-400 absolute top-3.5 start-3 pointer-events-none" />
            <input
              type="text"
              value={searchTerm}
              onChange={(e) => setSearchTerm(e.target.value)}
              placeholder={tr('بحث باسم المساهم، نوع المساهمة، اسم الحملة، رقم الوصل...', lang)}
              className="w-full bg-slate-50 border border-slate-200 rounded-xl py-2.5 px-9 text-xs sm:text-sm focus:border-emerald-600 focus:bg-white outline-hidden transition-all text-slate-800"
            />
            {searchTerm && (
              <button
                onClick={() => setSearchTerm('')}
                className="absolute top-2.5 end-3 text-xs text-slate-400 hover:text-slate-600 bg-slate-200 rounded-full w-5 h-5 flex items-center justify-center cursor-pointer"
              >
                ✕
              </button>
            )}
          </div>

          {/* Action Tools: Export CSV & Count */}
          <div className="flex items-center gap-2 self-end lg:self-auto">
            <button
              onClick={handleExportCSV}
              className="flex items-center gap-1.5 px-3 py-2 rounded-xl bg-slate-100 hover:bg-emerald-50 text-slate-700 hover:text-emerald-800 text-xs font-bold transition-colors border border-slate-200 cursor-pointer"
              title={tr('تصدير كشف المساهمات بتنسيق CSV', lang)}
            >
              <Download className="w-3.5 h-3.5 text-emerald-600" />
              <span>{tr('تصدير CSV', lang)}</span>
            </button>
            <div className="text-xs text-slate-500 font-mono bg-slate-100 px-3 py-2 rounded-xl border border-slate-200">
              <span className="font-bold text-slate-800">{filteredContributions.length}</span> / {contributions.length} {tr('عملية', lang)}
            </div>
          </div>
        </div>

        {/* Filter Pills & Selectors */}
        <div className="flex flex-wrap items-center justify-between gap-3 pt-1 border-t border-slate-100">
          {/* Status Pills */}
          <div className="flex flex-wrap items-center gap-1.5 p-1 bg-slate-100 rounded-xl">
            <button
              onClick={() => setStatusFilter('all')}
              className={`px-3 py-1.5 rounded-lg text-xs font-bold transition-all cursor-pointer ${
                statusFilter === 'all'
                  ? 'bg-white text-slate-900 shadow-xs'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              {tr('الكل', lang)} ({counts.total})
            </button>
            <button
              onClick={() => setStatusFilter('approved')}
              className={`px-3 py-1.5 rounded-lg text-xs font-bold transition-all flex items-center gap-1 cursor-pointer ${
                statusFilter === 'approved'
                  ? 'bg-emerald-600 text-white shadow-xs'
                  : 'text-emerald-800 hover:bg-emerald-50'
              }`}
            >
              <CheckCircle2 className="w-3.5 h-3.5" />
              <span>{tr('المعتمدة والمكتملة', lang)} ({counts.approved})</span>
            </button>
            <button
              onClick={() => setStatusFilter('pending')}
              className={`px-3 py-1.5 rounded-lg text-xs font-bold transition-all flex items-center gap-1 cursor-pointer ${
                statusFilter === 'pending'
                  ? 'bg-amber-500 text-white shadow-xs'
                  : 'text-amber-800 hover:bg-amber-50'
              }`}
            >
              <Clock className="w-3.5 h-3.5" />
              <span>{tr('قيد المراجعة', lang)} ({counts.pending})</span>
            </button>
            <button
              onClick={() => setStatusFilter('unpaid')}
              className={`px-3 py-1.5 rounded-lg text-xs font-bold transition-all flex items-center gap-1 cursor-pointer ${
                statusFilter === 'unpaid'
                  ? 'bg-rose-600 text-white shadow-xs'
                  : 'text-rose-800 hover:bg-rose-50'
              }`}
            >
              <XCircle className="w-3.5 h-3.5" />
              <span>{tr('لم يتم الدفع', lang)} ({counts.unpaid})</span>
            </button>
            {counts.rejected > 0 && (
              <button
                onClick={() => setStatusFilter('rejected')}
                className={`px-3 py-1.5 rounded-lg text-xs font-bold transition-all flex items-center gap-1 cursor-pointer ${
                  statusFilter === 'rejected'
                    ? 'bg-rose-600 text-white shadow-xs'
                    : 'text-rose-800 hover:bg-rose-50'
                }`}
              >
                <XCircle className="w-3.5 h-3.5" />
                <span>{tr('ملغاة', lang)} ({counts.rejected})</span>
              </button>
            )}
          </div>

          {/* Secondary Dropdown Selectors */}
          <div className="flex flex-wrap items-center gap-2">
            {/* Source selector */}
            <select
              value={sourceFilter}
              onChange={(e) => setSourceFilter(e.target.value as any)}
              className="bg-slate-50 border border-slate-200 rounded-xl py-1.5 px-3 text-xs text-slate-700 font-medium focus:border-emerald-600 outline-hidden"
            >
              <option value="all">{tr('جميع مصادر المساهمات', lang)}</option>
              <option value="campaign">{tr('مرتبطة بحملات التبرع', lang)}</option>
              <option value="membership">{tr('واجبات الانخراط السنوي', lang)}</option>
              <option value="general">{tr('مساهمات وتبرعات عامة', lang)}</option>
            </select>

            {/* Payment method selector */}
            <select
              value={paymentFilter}
              onChange={(e) => setPaymentFilter(e.target.value as any)}
              className="bg-slate-50 border border-slate-200 rounded-xl py-1.5 px-3 text-xs text-slate-700 font-medium focus:border-emerald-600 outline-hidden"
            >
              <option value="all">{tr('جميع طرق الأداء', lang)}</option>
              <option value="bank_transfer">{tr('تحويل بنكي', lang)}</option>
              <option value="cash">{tr('أداء نقدي (كاش)', lang)}</option>
              <option value="check">{tr('شيك بنكي', lang)}</option>
              <option value="online">{tr('دفع إلكتروني', lang)}</option>
            </select>

            {/* Sort selector */}
            <select
              value={sortBy}
              onChange={(e) => setSortBy(e.target.value as any)}
              className="bg-slate-50 border border-slate-200 rounded-xl py-1.5 px-3 text-xs text-slate-700 font-medium focus:border-emerald-600 outline-hidden"
            >
              <option value="date">{tr('الأحدث تاريخاً', lang)}</option>
              <option value="amount_desc">{tr('الأعلى مبلغاً', lang)}</option>
              <option value="amount_asc">{tr('الأقل مبلغاً', lang)}</option>
              <option value="donor">{tr('اسم المساهم (أبجدياً)', lang)}</option>
            </select>
          </div>
        </div>

        {/* Paid-only balance verification strip */}
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5 pt-2.5 border-t border-slate-100 text-xs">
          <div className="flex items-center justify-between px-3 py-2 rounded-xl bg-emerald-50 border border-emerald-200/80">
            <span className="font-bold text-emerald-900">
              {tr('رصيد المساهمات المعتمدة والمكتملة (المدفوعة فعلياً):', lang)}
            </span>
            <span className="font-black font-mono text-emerald-800 whitespace-nowrap ms-2">
              <SmartAmount amount={paymentTotals.approvedTotal} baseCurrencyCode={assocCurrency.code} lang={lang} />
            </span>
          </div>
          <div className="flex items-center justify-between px-3 py-2 rounded-xl bg-amber-50 border border-amber-200/80">
            <span className="font-semibold text-amber-900">
              {tr('بانتظار الدفع/التحقق (مستبعدة من الرصيد):', lang)}
            </span>
            <span className="font-bold font-mono text-amber-800 whitespace-nowrap ms-2">
              <SmartAmount amount={paymentTotals.pendingTotal} baseCurrencyCode={assocCurrency.code} lang={lang} />
            </span>
          </div>
          <div className="flex items-center justify-between px-3 py-2 rounded-xl bg-rose-50 border border-rose-200/80">
            <span className="font-semibold text-rose-900">
              {tr('غير مدفوعة (مستبعدة من الرصيد):', lang)}
            </span>
            <span className="font-bold font-mono text-rose-800 whitespace-nowrap ms-2">
              <SmartAmount amount={paymentTotals.unpaidTotal} baseCurrencyCode={assocCurrency.code} lang={lang} />
            </span>
          </div>
        </div>
      </div>

      {/* Contributions Table / Cards */}
      {filteredContributions.length > 0 ? (
        <div className="bg-white rounded-2xl border border-slate-200 shadow-xs overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full text-start text-xs sm:text-sm">
              <thead className="bg-slate-50 text-slate-600 font-bold border-b border-slate-200">
                <tr>
                  <th className="py-3.5 px-4 whitespace-nowrap">{tr('المرجع', lang)}</th>
                  <th className="py-3.5 px-4 whitespace-nowrap">{tr('المساهم / المتبرع', lang)}</th>
                  <th className="py-3.5 px-4 whitespace-nowrap">{tr('نوع المساهمة', lang)}</th>
                  <th className="py-3.5 px-4 whitespace-nowrap">{tr('المصدر / الغرض', lang)}</th>
                  <th className="py-3.5 px-4 whitespace-nowrap">{tr('المبلغ', lang)}</th>
                  <th className="py-3.5 px-4 whitespace-nowrap">{tr('التاريخ والتوقيت', lang)}</th>
                  <th className="py-3.5 px-4 whitespace-nowrap">{tr('طريقة الأداء', lang)}</th>
                  <th className="py-3.5 px-4 whitespace-nowrap text-center">{tr('الحالة الرسمية', lang)}</th>
                  <th className="py-3.5 px-4 whitespace-nowrap text-center">{tr('الوصل الرسمي', lang)}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {filteredContributions.map((item) => {
                  const isApproved =
                    item.status === 'completed' &&
                    item.isPaidCompleted !== false &&
                    !item.isNegative &&
                    item.amountSign !== '-';
                  const isRejected = item.status === 'rejected';
                  const isUnpaid =
                    !isApproved &&
                    !isRejected &&
                    (item.status === 'unpaid' || item.status === 'approved' || item.isNegative || item.amountSign === '-');
                  const isPending = !isApproved && !isUnpaid && !isRejected;
                  const isNegative = isUnpaid || isRejected;
                  const displaySign = isNegative ? '-' : '+';

                  return (
                    <tr
                      key={item.id}
                      className={`hover:bg-slate-50/80 transition-colors ${
                        isUnpaid ? 'bg-rose-50/30' : ''
                      }`}
                    >
                      {/* Reference Number */}
                      <td className="py-3.5 px-4 font-mono font-bold text-slate-700 whitespace-nowrap">
                        <span className="bg-slate-100 px-2 py-1 rounded-md text-[11px] text-slate-700 border border-slate-200/80">
                          {item.receiptNumber || item.id}
                        </span>
                      </td>

                      {/* Donor Name */}
                      <td className="py-3.5 px-4">
                        <div className="flex items-center gap-2">
                          {item.isAnonymous ? (
                            <div className="flex items-center gap-1.5">
                              <div className="w-6 h-6 rounded-full bg-slate-100 text-slate-600 flex items-center justify-center flex-shrink-0">
                                <ShieldCheck className="w-3.5 h-3.5 text-emerald-600" />
                              </div>
                              <div>
                                <span className="font-bold text-slate-800">{tr('فاعل خير', lang)}</span>
                                <span className="block text-[10px] text-emerald-700 bg-emerald-50 px-1.5 py-0.2 rounded mt-0.5 inline-block font-medium">
                                  {tr('معفى من الظهور العلني', lang)}
                                </span>
                              </div>
                            </div>
                          ) : (
                            <div className="flex items-center gap-1.5">
                              <div className="w-6 h-6 rounded-full bg-emerald-100 text-emerald-800 flex items-center justify-center flex-shrink-0 font-bold text-xs">
                                {item.donorName.charAt(0)}
                              </div>
                              <div>
                                <span className="font-bold text-slate-900 line-clamp-1">
                                  {item.donorName}
                                </span>
                                {item.sourceType === 'membership' && (
                                  <span className="text-[10px] text-slate-500 font-medium">
                                    {tr('منخرط رسمي', lang)}
                                  </span>
                                )}
                              </div>
                            </div>
                          )}
                        </div>
                      </td>

                      {/* Contribution Type */}
                      <td className="py-3.5 px-4 whitespace-nowrap">
                        <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[11px] font-bold bg-slate-100 text-slate-800 border border-slate-200">
                          <Coins className="w-3 h-3 text-emerald-600" />
                          <span>{tr(item.typeNameAr, lang)}</span>
                        </span>
                      </td>

                      {/* Source / Purpose */}
                      <td className="py-3.5 px-4">
                        {item.campaignTitle ? (
                          <div className="max-w-xs">
                            <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-emerald-800 bg-emerald-50 hover:bg-emerald-100 px-2.5 py-1 rounded-lg border border-emerald-200 line-clamp-1 transition-colors">
                              <HeartHandshake className="w-3 h-3 text-emerald-600 flex-shrink-0" />
                              <span className="truncate">{item.campaignTitle}</span>
                            </span>
                            {item.notes && (
                              <p className="text-[10px] text-slate-500 mt-1 line-clamp-1" title={item.notes}>
                                {item.notes}
                              </p>
                            )}
                          </div>
                        ) : (
                          <div>
                            <span className="text-xs text-slate-600 font-medium">
                              {item.sourceType === 'membership'
                                ? tr('واجب الانخراط السنوي', lang)
                                : tr('مساهمة عامة في أنشطة الجمعية', lang)}
                            </span>
                            {item.notes && (
                              <p className="text-[10px] text-slate-500 mt-0.5 line-clamp-1" title={item.notes}>
                                {item.notes}
                              </p>
                            )}
                          </div>
                        )}
                      </td>

                      {/* Amount */}
                      <td className="py-3.5 px-4 whitespace-nowrap">
                        <div className="flex items-baseline gap-1">
                          <span
                            className={`font-black font-mono text-sm sm:text-base ${
                              isApproved
                                ? 'text-emerald-700'
                                : isNegative
                                ? 'text-rose-700'
                                : isPending
                                ? 'text-amber-700'
                                : 'text-slate-400 line-through'
                            }`}
                          >
                            <SmartAmount
                              amount={Math.abs(item.amount)}
                              baseCurrencyCode={assocCurrency.code}
                              lang={lang}
                              sign={displaySign}
                              layout="stacked"
                            />
                          </span>
                        </div>
                      </td>

                      {/* Date & Time */}
                      <td className="py-3.5 px-4 whitespace-nowrap font-mono text-xs text-slate-600">
                        <div className="flex flex-col">
                          <span>{item.date}</span>
                          {item.time && (
                            <span className="text-[10px] text-slate-400">{item.time}</span>
                          )}
                        </div>
                      </td>

                      {/* Payment Method */}
                      <td className="py-3.5 px-4 whitespace-nowrap text-xs text-slate-600">
                        <span className="inline-flex items-center gap-1">
                          <CreditCard className="w-3 h-3 text-slate-400" />
                          <span>{tr(getPaymentMethodArabicLabel(item.paymentMethod), lang)}</span>
                        </span>
                      </td>

                      {/* Official Status */}
                      <td className="py-3.5 px-4 whitespace-nowrap text-center">
                        {isApproved ? (
                          <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[11px] font-bold bg-emerald-100 text-emerald-800 border border-emerald-200">
                            <CheckCircle2 className="w-3 h-3 text-emerald-700" />
                            <span>{tr('معتمدة وموثقة', lang)}</span>
                          </span>
                        ) : isUnpaid ? (
                          <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[11px] font-bold bg-rose-100 text-rose-800 border border-rose-200">
                            <XCircle className="w-3 h-3 text-rose-700" />
                            <span>{tr('لم يتم الدفع', lang)}</span>
                          </span>
                        ) : isPending ? (
                          <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[11px] font-bold bg-amber-100 text-amber-900 border border-amber-200">
                            <Clock className="w-3 h-3 text-amber-700" />
                            <span>{tr('قيد المراجعة', lang)}</span>
                          </span>
                        ) : (
                          <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[11px] font-bold bg-rose-100 text-rose-800 border border-rose-200">
                            <XCircle className="w-3 h-3 text-rose-700" />
                            <span>{tr('ملغاة / مرفوضة', lang)}</span>
                          </span>
                        )}
                      </td>

                      {/* Receipt Action */}
                      <td className="py-3.5 px-4 whitespace-nowrap text-center">
                        <button
                          onClick={() => onOpenReceipt(item)}
                          className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-xl bg-slate-100 hover:bg-emerald-100 text-slate-700 hover:text-emerald-900 text-xs font-bold transition-colors cursor-pointer border border-slate-200/80"
                          title={tr('معاينة وطباعة الوصل المعتمد للمساهمة', lang)}
                        >
                          <Receipt className="w-3.5 h-3.5 text-emerald-700" />
                          <span>{tr('معاينة الوصل', lang)}</span>
                        </button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      ) : (
        <div className="bg-white p-12 rounded-2xl border border-slate-200 text-center space-y-3">
          <FileSpreadsheet className="w-12 h-12 text-slate-300 mx-auto" />
          <h4 className="font-bold text-slate-800">{tr('لا توجد مساهمات مطابقة لشروط البحث والفرز', lang)}</h4>
          <p className="text-xs text-slate-500 max-w-md mx-auto">
            {tr('يمكنك مسح كلمات البحث أو إزالة المرشحات للاطلاع على كامل سجل المساهمات المسجلة.', lang)}
          </p>
          {(searchTerm || statusFilter !== 'all' || sourceFilter !== 'all' || paymentFilter !== 'all') && (
            <button
              onClick={() => {
                setSearchTerm('');
                setStatusFilter('all');
                setSourceFilter('all');
                setPaymentFilter('all');
              }}
              className="px-4 py-2 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-700 text-xs font-bold transition-colors cursor-pointer inline-block mt-2"
            >
              {tr('إعادة ضبط عوامل التصفية', lang)}
            </button>
          )}
        </div>
      )}
    </div>
  );
};
