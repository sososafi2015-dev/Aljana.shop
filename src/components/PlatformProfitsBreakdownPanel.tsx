import React, { useMemo, useState } from 'react';
import {
  Banknote,
  Calendar,
  CalendarCheck,
  CheckCircle2,
  Copy,
  Check,
  Download,
  Eye,
  Heart,
  Layers,
  Megaphone,
  RefreshCw,
  Search,
  Sparkles,
  TrendingUp,
  X,
  Database,
  ArrowUpDown,
} from 'lucide-react';
import { useLanguage } from '../context/LanguageContext';
import type {
  PlatformProfitsBreakdownResult,
  ProfitCategoryId,
  ProfitOperationItem,
} from '../utils/platformProfitsEngine';

interface PlatformProfitsBreakdownPanelProps {
  breakdown: PlatformProfitsBreakdownResult;
  modeFilter: 'all' | 'live' | 'sandbox';
  onModeFilterChange: (mode: 'all' | 'live' | 'sandbox') => void;
  isSyncing: boolean;
  isFirebaseLiveConnected: boolean;
  lastSyncedAt?: string | null;
  onRefresh: () => void;
  onShowToast: (msg: string, type: 'success' | 'error' | 'info') => void;
}

const CATEGORY_STYLES: Record<
  ProfitCategoryId,
  {
    icon: React.FC<{ className?: string }>;
    accentBg: string;
    accentText: string;
    accentBorder: string;
    activeRing: string;
    progressBar: string;
    badgeBg: string;
    badgeText: string;
  }
> = {
  new_subscriptions: {
    icon: Banknote,
    accentBg: 'bg-emerald-50',
    accentText: 'text-emerald-700',
    accentBorder: 'border-emerald-200',
    activeRing: 'ring-2 ring-emerald-500 border-emerald-500 bg-emerald-50/40',
    progressBar: 'bg-emerald-500',
    badgeBg: 'bg-emerald-100',
    badgeText: 'text-emerald-800',
  },
  subscription_renewals: {
    icon: CalendarCheck,
    accentBg: 'bg-indigo-50',
    accentText: 'text-indigo-700',
    accentBorder: 'border-indigo-200',
    activeRing: 'ring-2 ring-indigo-500 border-indigo-500 bg-indigo-50/40',
    progressBar: 'bg-indigo-500',
    badgeBg: 'bg-indigo-100',
    badgeText: 'text-indigo-800',
  },
  platform_support: {
    icon: Heart,
    accentBg: 'bg-orange-50',
    accentText: 'text-orange-700',
    accentBorder: 'border-orange-200',
    activeRing: 'ring-2 ring-orange-500 border-orange-500 bg-orange-50/40',
    progressBar: 'bg-orange-500',
    badgeBg: 'bg-orange-100',
    badgeText: 'text-orange-800',
  },
  ad_creation: {
    icon: Megaphone,
    accentBg: 'bg-amber-50',
    accentText: 'text-amber-700',
    accentBorder: 'border-amber-200',
    activeRing: 'ring-2 ring-amber-500 border-amber-500 bg-amber-50/40',
    progressBar: 'bg-amber-500',
    badgeBg: 'bg-amber-100',
    badgeText: 'text-amber-800',
  },
  setup_service: {
    icon: Sparkles,
    accentBg: 'bg-teal-50',
    accentText: 'text-teal-700',
    accentBorder: 'border-teal-200',
    activeRing: 'ring-2 ring-teal-500 border-teal-500 bg-teal-50/40',
    progressBar: 'bg-teal-500',
    badgeBg: 'bg-teal-100',
    badgeText: 'text-teal-800',
  },
};

function formatDateTimeDisplay(iso: string): { date: string; time: string } {
  if (!iso) return { date: '—', time: '' };
  const d = new Date(iso);
  if (Number.isNaN(d.getTime()) || d.getTime() <= 0) {
    return { date: '—', time: '' };
  }
  return {
    date: d.toLocaleDateString('ar-MA', {
      year: 'numeric',
      month: 'short',
      day: 'numeric',
    }),
    time: d.toLocaleTimeString('ar-MA', {
      hour: '2-digit',
      minute: '2-digit',
    }),
  };
}

function formatMoney(amount: number, currency = 'MAD'): string {
  const safe = Number.isFinite(amount) ? amount : 0;
  return `${safe.toLocaleString('en-US', {
    minimumFractionDigits: safe % 1 === 0 ? 0 : 2,
    maximumFractionDigits: 2,
  })} ${currency}`;
}

export const PlatformProfitsBreakdownPanel: React.FC<PlatformProfitsBreakdownPanelProps> = ({
  breakdown,
  modeFilter,
  onModeFilterChange,
  isSyncing,
  isFirebaseLiveConnected,
  lastSyncedAt,
  onRefresh,
  onShowToast,
}) => {
  const { dir } = useLanguage();
  const [selectedCategory, setSelectedCategory] = useState<'all' | ProfitCategoryId>('all');
  const [dateRange, setDateRange] = useState<'all' | 'today' | '7d' | '30d' | 'this_month' | 'this_year'>('all');
  const [searchQuery, setSearchQuery] = useState('');
  const [sortOrder, setSortOrder] = useState<'date_desc' | 'date_asc' | 'amount_desc' | 'amount_asc'>('date_desc');
  const [selectedOperation, setSelectedOperation] = useState<ProfitOperationItem | null>(null);
  const [copiedRef, setCopiedRef] = useState<string | null>(null);

  const handleCopyText = (text: string) => {
    if (!text) return;
    navigator.clipboard?.writeText(text).catch(() => {});
    setCopiedRef(text);
    onShowToast('تم نسخ المرجع بنجاح', 'info');
    setTimeout(() => setCopiedRef(null), 1800);
  };

  const filteredOperations = useMemo(() => {
    const baseOps =
      selectedCategory === 'all'
        ? breakdown.allOperations
        : breakdown.categories.find((c) => c.id === selectedCategory)?.operations || [];

    const now = new Date();
    const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
    const startOfMonth = new Date(now.getFullYear(), now.getMonth(), 1).getTime();
    const startOfYear = new Date(now.getFullYear(), 0, 1).getTime();

    const filtered = baseOps.filter((op) => {
      if (dateRange !== 'all') {
        const ts = new Date(op.dateIso).getTime();
        if (!Number.isFinite(ts) || ts <= 0) return false;
        if (dateRange === 'today' && ts < startOfToday) return false;
        if (dateRange === '7d' && ts < Date.now() - 7 * 24 * 60 * 60 * 1000) return false;
        if (dateRange === '30d' && ts < Date.now() - 30 * 24 * 60 * 60 * 1000) return false;
        if (dateRange === 'this_month' && ts < startOfMonth) return false;
        if (dateRange === 'this_year' && ts < startOfYear) return false;
      }

      if (searchQuery.trim()) {
        const q = searchQuery.trim().toLowerCase();
        const haystack = `${op.title} ${op.subtitle || ''} ${op.payerName || ''} ${op.payerPhone || ''} ${op.reference || ''} ${op.paypalOrderId || ''} ${op.transactionId || ''} ${op.paymentMethodLabel} ${op.categoryLabel}`.toLowerCase();
        if (!haystack.includes(q)) return false;
      }

      return true;
    });

    return [...filtered].sort((a, b) => {
      if (sortOrder === 'date_asc') {
        return new Date(a.dateIso).getTime() - new Date(b.dateIso).getTime();
      }
      if (sortOrder === 'amount_desc') {
        return b.amountMad - a.amountMad;
      }
      if (sortOrder === 'amount_asc') {
        return a.amountMad - b.amountMad;
      }
      return new Date(b.dateIso).getTime() - new Date(a.dateIso).getTime();
    });
  }, [breakdown, selectedCategory, dateRange, searchQuery, sortOrder]);

  const filteredSummary = useMemo(() => {
    let totalMad = 0;
    const byCurrency: Record<string, number> = {};
    for (const op of filteredOperations) {
      totalMad = Math.round((totalMad + op.amountMad + Number.EPSILON) * 100) / 100;
      byCurrency[op.currency] =
        Math.round(((byCurrency[op.currency] || 0) + op.amount + Number.EPSILON) * 100) / 100;
    }
    return { totalMad, byCurrency };
  }, [filteredOperations]);

  const exportCsv = () => {
    const header = [
      'التاريخ',
      'نوع العملية',
      'الجهة / الجمعية / الداعم',
      'المبلغ الأصلي',
      'العملة',
      'المعادل بالدرهم (MAD)',
      'طريقة الدفع',
      'المرجع',
      'الحالة',
      'المصدر',
    ];
    const rows = filteredOperations.map((op) => [
      op.dateIso,
      op.categoryLabel,
      op.title,
      op.amount,
      op.currency,
      op.amountMad,
      op.paymentMethodLabel,
      op.reference || op.sourceId,
      op.statusLabel,
      op.sourceCollection,
    ]);
    const csvContent =
      '\uFEFF' +
      [header, ...rows]
        .map((row) =>
          row
            .map((cell) => `"${String(cell ?? '').replace(/"/g, '""')}"`)
            .join(',')
        )
        .join('\n');

    const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `syomax_profits_breakdown_${new Date().toISOString().slice(0, 10)}.csv`;
    a.click();
    URL.revokeObjectURL(url);
    onShowToast('تم تصدير تقرير الأرباح بصيغة CSV بنجاح', 'success');
  };

  const currencyEntries = Object.entries(breakdown.grandTotalsByCurrency);
  const selectedCategoryObj =
    selectedCategory === 'all'
      ? null
      : breakdown.categories.find((c) => c.id === selectedCategory) || null;

  return (
    <div className="space-y-6" dir={dir}>
      {/* ================= GRAND TOTAL SUMMARY BANNER ================= */}
      <div className="rounded-3xl bg-gradient-to-br from-slate-900 via-slate-800 to-emerald-950 text-white p-6 sm:p-7 shadow-lg border border-slate-800">
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-6">
          <div className="space-y-2.5">
            <div className="flex flex-wrap items-center gap-2">
              <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-emerald-500/20 border border-emerald-400/30 text-emerald-200 text-xs font-bold">
                <Database className="w-3.5 h-3.5" />
                <span>
                  {isFirebaseLiveConnected
                    ? 'متصل ومحدث لحظياً من Firebase Firestore'
                    : 'بيانات فعلية متزامنة مع قاعدة بيانات المنصة'}
                </span>
              </span>
              {lastSyncedAt && (
                <span className="text-[11px] text-slate-300/90 font-mono">
                  آخر تحديث: {formatDateTimeDisplay(lastSyncedAt).time || formatDateTimeDisplay(lastSyncedAt).date}
                </span>
              )}
            </div>

            <h2 className="text-xl sm:text-2xl font-black tracking-tight flex items-center gap-2.5">
              <TrendingUp className="w-6 h-6 text-amber-400 shrink-0" />
              <span>تفصيل أرباح الاشتراكات وجميع مصادر الدخل</span>
            </h2>
            <p className="text-xs sm:text-sm text-slate-300 max-w-2xl leading-relaxed">
              عرض دقيق ومفصل لإجمالي الأرباح المحصلة فعلياً حسب نوع العملية عبر 5 بنود مستقلة، مع احتساب الإجمالي العام تلقائياً واستعراض تفاصيل وتواريخ كل معاملة دون تكرار.
            </p>
          </div>

          <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-3 shrink-0">
            <div className="bg-white/10 backdrop-blur-md border border-white/15 rounded-2xl px-5 py-4 min-w-[240px]">
              <div className="text-[11px] font-bold text-amber-200 mb-1">
                الإجمالي العام لجميع الأرباح (تلقائي)
              </div>
              <div className="text-2xl sm:text-3xl font-black text-white tabular-nums">
                {breakdown.grandTotalMad.toLocaleString('en-US', {
                  minimumFractionDigits: breakdown.grandTotalMad % 1 === 0 ? 0 : 2,
                  maximumFractionDigits: 2,
                })}{' '}
                <span className="text-sm font-bold text-amber-300">د.م</span>
              </div>
              <div className="mt-1.5 flex flex-wrap items-center gap-2 text-[11px] text-slate-200">
                <span className="font-bold">{breakdown.totalOperationsCount} عملية مؤكدة</span>
                <span>•</span>
                <span>{breakdown.activeCategoriesCount} / 5 مصادر نشطة</span>
              </div>
              {currencyEntries.length > 0 && (
                <div className="mt-2 pt-2 border-t border-white/10 flex flex-wrap gap-2 text-[11px] font-mono text-emerald-200">
                  {currencyEntries.map(([cur, val]) => (
                    <span key={cur} className="bg-black/25 px-2 py-0.5 rounded-md">
                      {formatMoney(val, cur)}
                    </span>
                  ))}
                  {currencyEntries.some(([c]) => c !== 'MAD') && (
                    <span className="text-slate-300 text-[10px] self-center">
                      (سعر الصرف: 1 USD = {breakdown.exchangeRate} MAD)
                    </span>
                  )}
                </div>
              )}
            </div>

            <button
              type="button"
              onClick={onRefresh}
              disabled={isSyncing}
              className="px-4 py-3 rounded-2xl bg-amber-500 hover:bg-amber-400 text-slate-950 font-black text-xs flex items-center justify-center gap-2 transition-colors shadow-sm cursor-pointer disabled:opacity-60"
            >
              <RefreshCw className={`w-4 h-4 ${isSyncing ? 'animate-spin' : ''}`} />
              <span>{isSyncing ? 'جاري المزامنة...' : 'تحديث فوري'}</span>
            </button>
          </div>
        </div>
      </div>

      {/* ================= 5 INDEPENDENT PROFIT SOURCE CARDS ================= */}
      <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-5 gap-4">
        {breakdown.categories.map((cat) => {
          const style = CATEGORY_STYLES[cat.id];
          const IconComponent = style.icon;
          const isSelected = selectedCategory === cat.id;
          const subCurrencies = Object.entries(cat.totalsByCurrency);

          return (
            <button
              key={cat.id}
              type="button"
              onClick={() =>
                setSelectedCategory((prev) => (prev === cat.id ? 'all' : cat.id))
              }
              className={`text-start bg-white rounded-2xl p-4 sm:p-5 border transition-all flex flex-col justify-between gap-4 cursor-pointer hover:shadow-md ${
                isSelected ? style.activeRing : 'border-slate-200/90 hover:border-slate-300'
              }`}
            >
              <div className="space-y-3 w-full">
                <div className="flex items-start justify-between gap-2">
                  <div className={`w-10 h-10 rounded-xl ${style.accentBg} ${style.accentText} border ${style.accentBorder} flex items-center justify-center shrink-0`}>
                    <IconComponent className="w-5 h-5" />
                  </div>
                  <span className={`px-2 py-0.5 rounded-md text-[11px] font-black ${style.badgeBg} ${style.badgeText}`}>
                    بند {cat.order}
                  </span>
                </div>

                <div>
                  <h3 className="text-sm font-black text-slate-900 leading-snug">
                    {cat.title}
                  </h3>
                  <p className="text-[11px] text-slate-500 mt-1 leading-relaxed">
                    {cat.description}
                  </p>
                </div>
              </div>

              <div className="space-y-2.5 w-full pt-2 border-t border-slate-100">
                <div>
                  <div className="text-xl font-black text-slate-900 tabular-nums">
                    {cat.totalMad.toLocaleString('en-US', {
                      minimumFractionDigits: cat.totalMad % 1 === 0 ? 0 : 2,
                      maximumFractionDigits: 2,
                    })}{' '}
                    <span className="text-xs font-bold text-slate-500">د.م</span>
                  </div>
                  {subCurrencies.length > 0 &&
                    (subCurrencies.length > 1 || subCurrencies[0][0] !== 'MAD') && (
                      <div className="flex flex-wrap gap-1 mt-1">
                        {subCurrencies.map(([cur, val]) => (
                          <span
                            key={cur}
                            className="text-[10px] font-mono bg-slate-100 text-slate-700 px-1.5 py-0.5 rounded"
                          >
                            {formatMoney(val, cur)}
                          </span>
                        ))}
                      </div>
                    )}
                </div>

                <div className="space-y-1">
                  <div className="flex items-center justify-between text-[11px] text-slate-600 font-bold">
                    <span>{cat.operationsCount} عملية</span>
                    <span className="tabular-nums">{cat.sharePercent}%</span>
                  </div>
                  <div className="w-full h-1.5 bg-slate-100 rounded-full overflow-hidden">
                    <div
                      className={`h-full rounded-full transition-all ${style.progressBar}`}
                      style={{ width: `${Math.min(100, Math.max(cat.operationsCount > 0 ? 4 : 0, cat.sharePercent))}%` }}
                    />
                  </div>
                </div>

                <div className={`text-[11px] font-bold flex items-center justify-between pt-1 ${style.accentText}`}>
                  <span>{isSelected ? '✓ معروض بالجدول (انقر لإظهار الكل)' : 'استعراض العمليات'}</span>
                  <Eye className="w-3.5 h-3.5" />
                </div>
              </div>
            </button>
          );
        })}
      </div>

      {/* ================= OPERATIONS DETAILS & FILTERS ================= */}
      <div className="bg-white rounded-3xl border border-slate-200 shadow-xs overflow-hidden">
        <div className="p-5 sm:p-6 border-b border-slate-100 space-y-4">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div>
              <h3 className="text-base font-black text-slate-900 flex items-center gap-2">
                <Layers className="w-4 h-4 text-emerald-600" />
                <span>
                  {selectedCategoryObj
                    ? `تفاصيل عمليات: ${selectedCategoryObj.title}`
                    : 'سجل تفاصيل العمليات لجميع مصادر الأرباح'}
                </span>
              </h3>
              <p className="text-xs text-slate-500 mt-0.5">
                عرض {filteredOperations.length} عملية بإجمالي{' '}
                <strong className="text-slate-900">
                  {filteredSummary.totalMad.toLocaleString('en-US', {
                    minimumFractionDigits: filteredSummary.totalMad % 1 === 0 ? 0 : 2,
                    maximumFractionDigits: 2,
                  })}{' '}
                  د.م
                </strong>
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              {selectedCategory !== 'all' && (
                <button
                  type="button"
                  onClick={() => setSelectedCategory('all')}
                  className="px-3 py-2 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-700 text-xs font-bold cursor-pointer"
                >
                  عرض جميع البنود (5)
                </button>
              )}
              <button
                type="button"
                onClick={exportCsv}
                disabled={filteredOperations.length === 0}
                className="px-3.5 py-2 rounded-xl bg-slate-900 hover:bg-slate-800 text-white text-xs font-bold flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
              >
                <Download className="w-3.5 h-3.5" />
                <span>تصدير CSV</span>
              </button>
            </div>
          </div>

          {/* Filter Toolbar */}
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
            <div className="relative">
              <Search className="w-4 h-4 text-slate-400 absolute start-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="بحث بالجمعية، الاسم، المرجع، أو الطريقة..."
                className="w-full ps-10 pe-3.5 py-2.5 text-xs bg-slate-50 border border-slate-200 rounded-xl focus:bg-white focus:border-emerald-500 outline-none"
              />
            </div>

            <select
              value={selectedCategory}
              onChange={(e) => setSelectedCategory(e.target.value as 'all' | ProfitCategoryId)}
              className="px-3 py-2.5 text-xs font-bold bg-slate-50 border border-slate-200 rounded-xl outline-none focus:border-emerald-500 text-slate-700"
            >
              <option value="all">جميع أنواع العمليات (5 بنود)</option>
              {breakdown.categories.map((cat) => (
                <option key={cat.id} value={cat.id}>
                  {cat.order}. {cat.title} ({cat.operationsCount})
                </option>
              ))}
            </select>

            <div className="flex items-center gap-2">
              <Calendar className="w-4 h-4 text-slate-400 shrink-0 hidden sm:block" />
              <select
                value={dateRange}
                onChange={(e) => setDateRange(e.target.value as any)}
                className="w-full px-3 py-2.5 text-xs font-bold bg-slate-50 border border-slate-200 rounded-xl outline-none focus:border-emerald-500 text-slate-700"
              >
                <option value="all">كل التواريخ</option>
                <option value="today">اليوم</option>
                <option value="7d">آخر 7 أيام</option>
                <option value="30d">آخر 30 يوماً</option>
                <option value="this_month">هذا الشهر</option>
                <option value="this_year">هذه السنة</option>
              </select>
            </div>

            <div className="flex items-center gap-2">
              <select
                value={modeFilter}
                onChange={(e) => onModeFilterChange(e.target.value as 'all' | 'live' | 'sandbox')}
                className="w-full px-3 py-2.5 text-xs font-bold bg-slate-50 border border-slate-200 rounded-xl outline-none focus:border-emerald-500 text-slate-700"
              >
                <option value="all">جميع المعاملات (الحقيقية + التجريبية)</option>
                <option value="live">الحقيقية / المؤكدة فقط (LIVE & يدوي)</option>
                <option value="sandbox">الاختبارية فقط (SANDBOX)</option>
              </select>

              <button
                type="button"
                title="تبديل الترتيب"
                onClick={() =>
                  setSortOrder((prev) =>
                    prev === 'date_desc'
                      ? 'amount_desc'
                      : prev === 'amount_desc'
                      ? 'date_asc'
                      : 'date_desc'
                  )
                }
                className="p-2.5 rounded-xl bg-slate-50 hover:bg-slate-100 border border-slate-200 text-slate-700 shrink-0 cursor-pointer"
              >
                <ArrowUpDown className="w-4 h-4" />
              </button>
            </div>
          </div>
        </div>

        {/* Table */}
        {filteredOperations.length === 0 ? (
          <div className="p-12 text-center space-y-2">
            <div className="w-12 h-12 rounded-2xl bg-slate-100 text-slate-400 flex items-center justify-center mx-auto">
              <Layers className="w-6 h-6" />
            </div>
            <p className="text-sm font-bold text-slate-700">
              لا توجد عمليات أرباح مطابقة لمعايير التصفية الحالية
            </p>
            <p className="text-xs text-slate-400">
              تُحتسب فقط العمليات المؤكدة والمدفوعة فعلياً في قاعدة بيانات Firebase (يتم استبعاد العمليات المعلقة أو المرفوضة أو المسترجعة تلقائياً).
            </p>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-start border-collapse">
              <thead>
                <tr className="bg-slate-50/90 border-b border-slate-200 text-[11px] font-black text-slate-600">
                  <th className="py-3.5 px-4 text-start">التاريخ والوقت</th>
                  <th className="py-3.5 px-4 text-start">نوع العملية</th>
                  <th className="py-3.5 px-4 text-start">الجمعية / الداعم</th>
                  <th className="py-3.5 px-4 text-start">طريقة الدفع والمرجع</th>
                  <th className="py-3.5 px-4 text-start">المبلغ</th>
                  <th className="py-3.5 px-4 text-start">المعادل (MAD)</th>
                  <th className="py-3.5 px-4 text-start">الحالة</th>
                  <th className="py-3.5 px-4 text-center">التفاصيل</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 text-xs">
                {filteredOperations.map((op) => {
                  const style = CATEGORY_STYLES[op.category];
                  const dt = formatDateTimeDisplay(op.dateIso);
                  return (
                    <tr
                      key={op.id}
                      className="hover:bg-slate-50/80 transition-colors"
                    >
                      <td className="py-3.5 px-4 whitespace-nowrap">
                        <div className="font-bold text-slate-800">{dt.date}</div>
                        {dt.time && (
                          <div className="text-[11px] text-slate-400 font-mono">{dt.time}</div>
                        )}
                      </td>

                      <td className="py-3.5 px-4">
                        <span
                          className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-[11px] font-bold ${style.badgeBg} ${style.badgeText}`}
                        >
                          {op.categoryLabel}
                        </span>
                      </td>

                      <td className="py-3.5 px-4 max-w-[240px]">
                        <div className="font-bold text-slate-900 truncate" title={op.title}>
                          {op.title}
                        </div>
                        {op.subtitle && (
                          <div className="text-[11px] text-slate-500 truncate" title={op.subtitle}>
                            {op.subtitle}
                          </div>
                        )}
                      </td>

                      <td className="py-3.5 px-4">
                        <div className="font-semibold text-slate-800">{op.paymentMethodLabel}</div>
                        {op.reference && (
                          <button
                            type="button"
                            onClick={() => handleCopyText(op.reference!)}
                            className="mt-0.5 inline-flex items-center gap-1 text-[10px] font-mono text-slate-500 hover:text-slate-900 cursor-pointer"
                            title="نسخ المرجع"
                          >
                            <span className="max-w-[140px] truncate" dir="ltr">
                              {op.reference}
                            </span>
                            {copiedRef === op.reference ? (
                              <Check className="w-3 h-3 text-emerald-600" />
                            ) : (
                              <Copy className="w-3 h-3" />
                            )}
                          </button>
                        )}
                      </td>

                      <td className="py-3.5 px-4 whitespace-nowrap font-mono font-bold text-slate-900">
                        {formatMoney(op.amount, op.currency)}
                      </td>

                      <td className="py-3.5 px-4 whitespace-nowrap font-mono font-black text-emerald-700">
                        {op.amountMad.toLocaleString('en-US', {
                          minimumFractionDigits: op.amountMad % 1 === 0 ? 0 : 2,
                          maximumFractionDigits: 2,
                        })}{' '}
                        د.م
                      </td>

                      <td className="py-3.5 px-4 whitespace-nowrap">
                        <div className="flex flex-col items-start gap-1">
                          <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[11px] font-bold bg-emerald-50 text-emerald-700 border border-emerald-200">
                            <CheckCircle2 className="w-3 h-3" />
                            <span>{op.statusLabel}</span>
                          </span>
                          {op.mode === 'sandbox' && (
                            <span className="px-1.5 py-0.5 rounded text-[10px] font-bold bg-amber-100 text-amber-800">
                              SANDBOX
                            </span>
                          )}
                        </div>
                      </td>

                      <td className="py-3.5 px-4 text-center">
                        <button
                          type="button"
                          onClick={() => setSelectedOperation(op)}
                          className="p-2 rounded-lg bg-slate-100 hover:bg-slate-200 text-slate-700 transition-colors cursor-pointer"
                          title="عرض تفاصيل العملية"
                        >
                          <Eye className="w-4 h-4" />
                        </button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
              <tfoot>
                <tr className="bg-slate-900 text-white text-xs font-black">
                  <td colSpan={4} className="py-3.5 px-4">
                    إجمالي العمليات المعروضة ({filteredOperations.length} عملية)
                  </td>
                  <td className="py-3.5 px-4 font-mono text-[11px] text-slate-200">
                    {Object.entries(filteredSummary.byCurrency)
                      .map(([cur, val]) => formatMoney(val, cur))
                      .join(' + ')}
                  </td>
                  <td className="py-3.5 px-4 font-mono text-amber-300">
                    {filteredSummary.totalMad.toLocaleString('en-US', {
                      minimumFractionDigits: filteredSummary.totalMad % 1 === 0 ? 0 : 2,
                      maximumFractionDigits: 2,
                    })}{' '}
                    د.م
                  </td>
                  <td colSpan={2} className="py-3.5 px-4" />
                </tr>
              </tfoot>
            </table>
          </div>
        )}
      </div>

      {/* ================= OPERATION DETAIL MODAL ================= */}
      {selectedOperation && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-950/60 backdrop-blur-xs"
          onClick={() => setSelectedOperation(null)}
        >
          <div
            className="bg-white rounded-3xl max-w-lg w-full p-6 shadow-2xl border border-slate-200 space-y-5 max-h-[90vh] overflow-y-auto"
            dir={dir}
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-start justify-between gap-3 pb-3 border-b border-slate-100">
              <div>
                <span
                  className={`inline-block px-2.5 py-1 rounded-lg text-[11px] font-bold mb-1.5 ${CATEGORY_STYLES[selectedOperation.category].badgeBg} ${CATEGORY_STYLES[selectedOperation.category].badgeText}`}
                >
                  {selectedOperation.categoryLabel}
                </span>
                <h4 className="text-base font-black text-slate-900">{selectedOperation.title}</h4>
                {selectedOperation.subtitle && (
                  <p className="text-xs text-slate-500 mt-0.5">{selectedOperation.subtitle}</p>
                )}
              </div>
              <button
                type="button"
                onClick={() => setSelectedOperation(null)}
                className="p-2 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-600 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="grid grid-cols-2 gap-3 text-xs">
              <div className="p-3 rounded-xl bg-emerald-50 border border-emerald-200">
                <div className="text-[11px] text-emerald-700 font-bold mb-0.5">صافي ربح العملية</div>
                <div className="text-lg font-black text-emerald-900 font-mono">
                  {formatMoney(selectedOperation.amount, selectedOperation.currency)}
                </div>
                {selectedOperation.currency !== 'MAD' && (
                  <div className="text-[11px] text-emerald-700 font-mono mt-0.5">
                    ≈ {selectedOperation.amountMad.toLocaleString('en-US')} د.م
                  </div>
                )}
              </div>

              <div className="p-3 rounded-xl bg-slate-50 border border-slate-200">
                <div className="text-[11px] text-slate-500 font-bold mb-0.5">تاريخ العملية</div>
                <div className="font-bold text-slate-900">
                  {formatDateTimeDisplay(selectedOperation.dateIso).date}
                </div>
                <div className="text-[11px] text-slate-500 font-mono mt-0.5">
                  {formatDateTimeDisplay(selectedOperation.dateIso).time}
                </div>
              </div>

              <div className="p-3 rounded-xl bg-slate-50 border border-slate-200">
                <div className="text-[11px] text-slate-500 font-bold mb-0.5">طريقة الدفع</div>
                <div className="font-bold text-slate-900">{selectedOperation.paymentMethodLabel}</div>
              </div>

              <div className="p-3 rounded-xl bg-slate-50 border border-slate-200">
                <div className="text-[11px] text-slate-500 font-bold mb-0.5">الحالة</div>
                <div className="font-bold text-emerald-700">{selectedOperation.statusLabel}</div>
              </div>

              {selectedOperation.reference && (
                <div className="col-span-2 p-3 rounded-xl bg-slate-50 border border-slate-200 flex items-center justify-between gap-2">
                  <div className="min-w-0">
                    <div className="text-[11px] text-slate-500 font-bold mb-0.5">المرجع / معرف المعاملة</div>
                    <div className="font-mono text-xs text-slate-900 truncate" dir="ltr">
                      {selectedOperation.reference}
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => handleCopyText(selectedOperation.reference!)}
                    className="px-2.5 py-1.5 rounded-lg bg-white border border-slate-200 hover:bg-slate-100 text-xs font-bold flex items-center gap-1 shrink-0 cursor-pointer"
                  >
                    <Copy className="w-3.5 h-3.5" />
                    <span>نسخ</span>
                  </button>
                </div>
              )}

              {selectedOperation.grossAmount && selectedOperation.commissionAmount ? (
                <div className="col-span-2 p-3 rounded-xl bg-blue-50/70 border border-blue-200 text-blue-950">
                  <div className="text-[11px] font-bold mb-1">تفاصيل بوابة الدفع (+3.6% رسوم الخدمة المضافة على الدافع)</div>
                  <div className="flex flex-wrap gap-3 text-[11px] font-mono">
                    <span>المبلغ الأساسي: {formatMoney(selectedOperation.amount, selectedOperation.currency)}</span>
                    <span>العمولة المضافة: {formatMoney(selectedOperation.commissionAmount, selectedOperation.currency)}</span>
                    <span>الإجمالي المدفوع: {formatMoney(selectedOperation.grossAmount, selectedOperation.currency)}</span>
                  </div>
                </div>
              ) : null}

              {(selectedOperation.periodStart || selectedOperation.periodEnd) && (
                <div className="col-span-2 p-3 rounded-xl bg-slate-50 border border-slate-200">
                  <div className="text-[11px] text-slate-500 font-bold mb-0.5">الفترة المشمولة</div>
                  <div className="text-xs font-semibold text-slate-800">
                    من {formatDateTimeDisplay(selectedOperation.periodStart || '').date} إلى{' '}
                    {formatDateTimeDisplay(selectedOperation.periodEnd || '').date}
                  </div>
                </div>
              )}

              {selectedOperation.reviewedBy && (
                <div className="col-span-2 p-3 rounded-xl bg-slate-50 border border-slate-200">
                  <div className="text-[11px] text-slate-500 font-bold mb-0.5">تم التحقق / الاعتماد بواسطة</div>
                  <div className="text-xs font-semibold text-slate-800">{selectedOperation.reviewedBy}</div>
                </div>
              )}

              {selectedOperation.notes && (
                <div className="col-span-2 p-3 rounded-xl bg-slate-50 border border-slate-200">
                  <div className="text-[11px] text-slate-500 font-bold mb-0.5">ملاحظات</div>
                  <div className="text-xs text-slate-700 leading-relaxed">{selectedOperation.notes}</div>
                </div>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
