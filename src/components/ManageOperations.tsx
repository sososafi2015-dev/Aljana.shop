import React, { useState, useMemo } from 'react';
import {
  FinancialOperation,
  Member,
  CurrentAdminSession,
  SubAdmin,
  ExpenseCategory,
  PaymentMethodType,
  AssociationSettings,
  Language,
} from '../types';
import {
  TrendingUp,
  TrendingDown,
  Search,
  Filter,
  Edit3,
  Trash2,
  History,
  Copy,
  Check,
  Calendar,
  Lock,
  Plus,
  FileSpreadsheet,
  Download,
  Eye,
  CreditCard,
  Banknote,
  FileText,
  AlertCircle,
  RotateCcw,
  CheckCircle2,
  ExternalLink,
  ShieldCheck,
  ShieldAlert,
  ChevronDown,
  ChevronUp,
} from 'lucide-react';
import { EditOperationModal } from './EditOperationModal';
import { OperationRevisionsModal } from './OperationRevisionsModal';
import { SmartAmount } from './SmartAmount';
import { resolveAssociationCurrency, getCurrencyLabel } from '../utils/currencyEngine';
import { useLanguage } from '../context/LanguageContext';
import { tr } from '../i18n/tr';
import {
  isPaidIncomeOperation,
  isApprovedExpenseOperation,
  resolveActualPaymentState,
} from '../utils/paymentStatus';

interface ManageOperationsProps {
  operations: FinancialOperation[];
  members?: Member[];
  currentAdminSession: CurrentAdminSession | null;
  subAdmins?: SubAdmin[];
  canView: boolean;
  canAdd: boolean;
  canEdit: boolean;
  canDelete: boolean;
  onOpenAddOperation: () => void;
  onSaveOperation: (updatedFields: Partial<FinancialOperation>, editId?: string) => Promise<any>;
  onDeleteOperation: (id: string) => void;
  totalIncomes: number;
  totalExpenses: number;
  currentBalance: number;
  approvedIncomesCount?: number;
  approvedExpensesCount?: number;
  settings?: AssociationSettings;
  lang?: Language;
}

export const ManageOperations: React.FC<ManageOperationsProps> = ({
  operations,
  members = [],
  currentAdminSession,
  subAdmins = [],
  canView,
  canAdd,
  canEdit,
  canDelete,
  onOpenAddOperation,
  onSaveOperation,
  onDeleteOperation,
  totalIncomes,
  totalExpenses,
  currentBalance,
  approvedIncomesCount,
  approvedExpensesCount,
  settings,
  lang: propLang,
}) => {
  const { language: ctxLang } = useLanguage();
  const lang = propLang || ctxLang;
  const isRtl = lang === 'ar';
  const assocCurrency = useMemo(() => resolveAssociationCurrency(settings), [settings]);
  const currLabel = getCurrencyLabel(assocCurrency, lang);
  // Search & Filter State
  const [searchQuery, setSearchQuery] = useState('');
  const [typeFilter, setTypeFilter] = useState<'all' | 'income' | 'expense'>('all');
  const [categoryFilter, setCategoryFilter] = useState<string>('all');
  const [paymentMethodFilter, setPaymentMethodFilter] = useState<string>('all');
  const [dateFrom, setDateFrom] = useState<string>('');
  const [dateTo, setDateTo] = useState<string>('');
  const [minAmount, setMinAmount] = useState<string>('');
  const [maxAmount, setMaxAmount] = useState<string>('');

  // UI Modals State
  const [editingOperation, setEditingOperation] = useState<FinancialOperation | null>(null);
  const [revisingOperation, setRevisingOperation] = useState<FinancialOperation | null>(null);
  const [previewProofUrl, setPreviewProofUrl] = useState<string | null>(null);
  const [copiedCode, setCopiedCode] = useState<string | null>(null);
  const [expandedDescId, setExpandedDescId] = useState<string | null>(null);

  // Copy code helper
  const handleCopyCode = (code: string) => {
    navigator.clipboard?.writeText(code);
    setCopiedCode(code);
    setTimeout(() => setCopiedCode(null), 2000);
  };

  // Human-readable labels
  const getCategoryLabel = (cat?: string, type?: 'income' | 'expense') => {
    switch (cat) {
      case 'tree_planting':
        return tr('تشجير ومساحات خضراء', lang);
      case 'social_aid':
        return tr('مساعدات اجتماعية', lang);
      case 'equipment':
        return tr('معدات وتجهيزات', lang);
      case 'education':
        return tr('دعم تعليمي ومدرسي', lang);
      case 'health_caravan':
        return tr('قوافل صحية', lang);
      case 'maintenance':
        return tr('صيانة وبنية تحتية', lang);
      case 'ramadan_aid':
        return tr('قفة رمضان', lang);
      case 'membership_fee':
        return tr('واجبات انخراط', lang);
      case 'donation':
        return tr('تبرعات ومحسنون', lang);
      case 'sponsor':
        return tr('رعاية مشاريع', lang);
      default:
        return cat || (type === 'income' ? tr('مدخول', lang) : tr('مصروف', lang));
    }
  };

  const getMethodLabel = (method?: PaymentMethodType | string) => {
    switch (method) {
      case 'cash':
        return tr('نقداً', lang);
      case 'bank_transfer':
        return tr('تحويل بنكي', lang);
      case 'check':
        return tr('شيك بنكي', lang);
      case 'online':
        return tr('دفع إلكتروني', lang);
      case 'other':
        return tr('أخرى', lang);
      default:
        return method || tr('نقداً', lang);
    }
  };

  // Reset Filters
  const handleResetFilters = () => {
    setSearchQuery('');
    setTypeFilter('all');
    setCategoryFilter('all');
    setPaymentMethodFilter('all');
    setDateFrom('');
    setDateTo('');
    setMinAmount('');
    setMaxAmount('');
  };

  const isFiltered =
    searchQuery.trim() !== '' ||
    typeFilter !== 'all' ||
    categoryFilter !== 'all' ||
    paymentMethodFilter !== 'all' ||
    dateFrom !== '' ||
    dateTo !== '' ||
    minAmount !== '' ||
    maxAmount !== '';

  // Filtered operations (excluding synthetic bookkeeping deduction offsets)
  const filteredOperations = useMemo(() => {
    return operations.filter((op) => {
      if (op.isUnpaidContributionDeduction || String(op.id || '').startsWith('op-unpaid-deduction-')) {
        return false;
      }
      // 1. Text search
      if (searchQuery.trim()) {
        const query = searchQuery.toLowerCase().trim();
        const matchesCode = op.code?.toLowerCase().includes(query);
        const matchesTitle = op.title?.toLowerCase().includes(query);
        const matchesDesc = op.description?.toLowerCase().includes(query);
        const matchesMember = op.memberName?.toLowerCase().includes(query);
        const matchesAddedBy = op.addedBy?.toLowerCase().includes(query);
        if (!matchesCode && !matchesTitle && !matchesDesc && !matchesMember && !matchesAddedBy) {
          return false;
        }
      }

      // 2. Type filter
      if (typeFilter !== 'all' && op.type !== typeFilter) {
        return false;
      }

      // 3. Category filter
      if (categoryFilter !== 'all' && op.category !== categoryFilter) {
        return false;
      }

      // 4. Payment method filter
      if (paymentMethodFilter !== 'all') {
        const actualMethod = op.paymentMethod || (op.type === 'income' ? 'bank_transfer' : 'cash');
        if (actualMethod !== paymentMethodFilter) {
          return false;
        }
      }

      // 5. Date range
      if (dateFrom && op.date < dateFrom) {
        return false;
      }
      if (dateTo && op.date > dateTo) {
        return false;
      }

      // 6. Amount range
      if (minAmount !== '' && Number(op.amount) < Number(minAmount)) {
        return false;
      }
      if (maxAmount !== '' && Number(op.amount) > Number(maxAmount)) {
        return false;
      }

      return true;
    });
  }, [
    operations,
    searchQuery,
    typeFilter,
    categoryFilter,
    paymentMethodFilter,
    dateFrom,
    dateTo,
    minAmount,
    maxAmount,
  ]);

  // Aggregate stats of filtered operations (strictly actually paid incomes & approved expenses)
  const filteredStats = useMemo(() => {
    let inc = 0;
    let exp = 0;
    filteredOperations.forEach((op) => {
      const amt = Number(op.amount) || 0;
      if (op.type === 'income' && isPaidIncomeOperation(op)) inc += amt;
      else if (op.type === 'expense' && isApprovedExpenseOperation(op)) exp += amt;
    });
    return {
      incomes: inc,
      expenses: exp,
      balance: inc - exp,
    };
  }, [filteredOperations]);

  // Export CSV Handler
  const handleExportCSV = () => {
    const headers = [
      tr('رقم العملية', lang),
      tr('النوع', lang),
      tr('البيان', lang),
      `${tr('المبلغ', lang)} (${currLabel})`,
      tr('التاريخ', lang),
      tr('التصنيف', lang),
      tr('طريقة الدفع', lang),
      tr('الرصيد بعدها', lang),
      tr('المسؤول', lang),
      tr('الوصف', lang),
    ];

    const rows = filteredOperations.map((op) => [
      op.code,
      op.type === 'income' ? tr('مدخول', lang) : tr('مصروف', lang),
      `"${op.title.replace(/"/g, '""')}"`,
      op.amount,
      op.date,
      getCategoryLabel(op.category, op.type),
      getMethodLabel(op.paymentMethod),
      op.balanceAfter ?? '',
      `"${(op.addedBy || '').replace(/"/g, '""')}"`,
      `"${(op.description || '').replace(/"/g, '""')}"`,
    ]);

    const csvContent =
      '\uFEFF' + [headers.join(','), ...rows.map((r) => r.join(','))].join('\n');
    const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.setAttribute('href', url);
    link.setAttribute('download', `syomax-operations-${new Date().toISOString().slice(0, 10)}.csv`);
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
  };

  // Permission Gate: if user cannot view operations section
  if (!canView) {
    return (
      <div className="p-8 text-center bg-white rounded-2xl border border-slate-200 shadow-xs" dir={isRtl ? 'rtl' : 'ltr'}>
        <ShieldAlert className="w-12 h-12 text-rose-500 mx-auto mb-3" />
        <h3 className="text-base font-bold text-slate-900">{tr('غير مصرح لك بعرض العمليات المالية', lang)}</h3>
        <p className="text-xs text-slate-500 mt-1">
          {tr('حسابك الإداري لا يملك صلاحية الاطلاع على سجل العمليات المالية والمداخيل والمصاريف.', lang)}
        </p>
      </div>
    );
  }

  return (
    <div className="space-y-6" dir={isRtl ? 'rtl' : 'ltr'}>
      {/* Top Banner & Metrics */}
      <div className="bg-white p-5 sm:p-6 rounded-2xl border border-slate-200 shadow-xs space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div>
            <div className="flex items-center gap-2">
              <h2 className="text-lg sm:text-xl font-black text-slate-900">
                {tr('جميع العمليات المالية (المداخيل والمصاريف)', lang)}
              </h2>
              {/* Permission Badge */}
              <span
                className={`text-[11px] font-bold px-2.5 py-0.5 rounded-full flex items-center gap-1 ${
                  canEdit
                    ? 'bg-emerald-100 text-emerald-800'
                    : 'bg-amber-100 text-amber-800'
                }`}
              >
                {canEdit ? (
                  <>
                    <ShieldCheck className="w-3.5 h-3.5" />
                    <span>{tr('صلاحية عرض وتعديل', lang)}</span>
                  </>
                ) : (
                  <>
                    <Lock className="w-3.5 h-3.5" />
                    <span>{tr('صلاحية عرض فقط', lang)}</span>
                  </>
                )}
              </span>
            </div>
            <p className="text-xs sm:text-sm text-slate-500 mt-1">
              {tr('جدول مالي منظم ومباشر لجميع المداخيل ومصاريف الأنشطة، مع إمكانية البحث والتصفية والتعديل في نفس السجل الأصلي.', lang)}
            </p>
          </div>

          {/* Quick Top Actions */}
          <div className="flex flex-wrap items-center gap-2">
            <button
              onClick={handleExportCSV}
              className="flex items-center gap-1.5 px-3 py-2 bg-slate-100 hover:bg-slate-200 text-slate-700 rounded-xl text-xs font-bold transition-all shadow-2xs"
              title={tr('تصدير السجل إلى ملف Excel/CSV', lang)}
            >
              <Download className="w-4 h-4 text-slate-600" />
              <span>{tr('تصدير CSV', lang)}</span>
            </button>

            {canAdd && (
              <button
                onClick={onOpenAddOperation}
                id="admin-add-operation-main-btn"
                className="flex items-center gap-1.5 px-4 py-2 bg-emerald-600 hover:bg-emerald-700 active:scale-95 text-white rounded-xl text-xs sm:text-sm font-bold transition-all shadow-xs"
              >
                <Plus className="w-4 h-4" />
                <span>{tr('تسجيل عملية جديدة', lang)}</span>
              </button>
            )}
          </div>
        </div>

        {/* 4 Key Real-time Metrics */}
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 pt-2">
          {/* Total Incomes */}
          <div className="p-4 rounded-xl bg-emerald-50/70 border border-emerald-100">
            <div className="flex items-center justify-between">
              <span className="text-xs font-semibold text-emerald-800">{tr('إجمالي المداخيل', lang)}</span>
              <span className="p-1 rounded-lg bg-emerald-200/60 text-emerald-800">
                <TrendingUp className="w-4 h-4" />
              </span>
            </div>
            <div className="mt-2">
              <SmartAmount
                amount={totalIncomes}
                baseCurrencyCode={assocCurrency.code}
                lang={lang}
                sign="+"
                layout="stacked"
                primaryClassName="text-xl sm:text-2xl font-black text-emerald-800 font-mono"
                secondaryClassName="text-[11px] text-emerald-700/80 font-semibold mt-0.5 block"
              />
            </div>
            <span className="text-[10px] text-emerald-600 font-medium block mt-1">
              {approvedIncomesCount ?? operations.filter((o) => isPaidIncomeOperation(o)).length} {tr('عملية معتمدة ومستخلصة', lang)}
            </span>
          </div>

          {/* Total Expenses */}
          <div className="p-4 rounded-xl bg-rose-50/70 border border-rose-100">
            <div className="flex items-center justify-between">
              <span className="text-xs font-semibold text-rose-800">{tr('إجمالي المصاريف', lang)}</span>
              <span className="p-1 rounded-lg bg-rose-200/60 text-rose-800">
                <TrendingDown className="w-4 h-4" />
              </span>
            </div>
            <div className="mt-2">
              <SmartAmount
                amount={totalExpenses}
                baseCurrencyCode={assocCurrency.code}
                lang={lang}
                sign="-"
                layout="stacked"
                primaryClassName="text-xl sm:text-2xl font-black text-rose-800 font-mono"
                secondaryClassName="text-[11px] text-rose-700/80 font-semibold mt-0.5 block"
              />
            </div>
            <span className="text-[10px] text-rose-600 font-medium block mt-1">
              {approvedExpensesCount ?? operations.filter((o) => isApprovedExpenseOperation(o)).length} {tr('عمليات مصروف خيري معتمدة', lang)}
            </span>
          </div>

          {/* Real-time Balance */}
          <div className="p-4 rounded-xl bg-slate-900 text-white">
            <div className="flex items-center justify-between">
              <span className="text-xs font-semibold text-slate-300">{tr('الرصيد الفعلي الحي', lang)}</span>
              <span className="text-[10px] font-bold px-1.5 py-0.5 rounded bg-emerald-500/20 text-emerald-400">
                {tr('مباشر', lang)}
              </span>
            </div>
            <div className="mt-2">
              <SmartAmount
                amount={currentBalance}
                baseCurrencyCode={assocCurrency.code}
                lang={lang}
                layout="stacked"
                primaryClassName="text-xl sm:text-2xl font-black font-mono text-emerald-400"
                secondaryClassName="text-[11px] text-slate-400 font-semibold mt-0.5 block"
              />
            </div>
            <span className="text-[10px] text-slate-400 block mt-1">
              {tr('يُعاد احتسابه آليًا بعد أي تعديل', lang)}
            </span>
          </div>

          {/* Total Operations Count */}
          <div className="p-4 rounded-xl bg-slate-50 border border-slate-200">
            <div className="flex items-center justify-between">
              <span className="text-xs font-semibold text-slate-600">{tr('إجمالي السجلات', lang)}</span>
              <span className="p-1 rounded-lg bg-slate-200 text-slate-700">
                <FileText className="w-4 h-4" />
              </span>
            </div>
            <div className="text-xl sm:text-2xl font-black text-slate-900 font-mono mt-2">
              {operations.length}
              <span className="text-xs font-normal text-slate-500 ms-1">{tr('عملية', lang)}</span>
            </div>
            <span className="text-[10px] text-slate-500 block mt-1">
              {operations.filter((o) => (o.revisions?.length || 0) > 0).length} {tr('خضعت للمراجعة والتعديل', lang)}
            </span>
          </div>
        </div>
      </div>

      {/* Advanced Search & Filtering Section */}
      <div className="bg-white p-4 sm:p-5 rounded-2xl border border-slate-200 shadow-xs space-y-4">
        {/* Row 1: Search Query Input + Type Pills */}
        <div className="flex flex-col lg:flex-row items-stretch lg:items-center gap-3">
          {/* Search bar */}
          <div className="relative flex-1">
            <Search className="w-4 h-4 absolute start-3.5 top-3 text-slate-400" />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder={tr('ابحث برقم العملية، البيان، الوصف، اسم المنخرط، أو المسؤول...', lang)}
              className="w-full pe-3 ps-10 py-2.5 text-xs sm:text-sm bg-slate-50 border border-slate-200 rounded-xl focus:bg-white focus:ring-2 focus:ring-emerald-500 focus:outline-hidden transition-all"
            />
            {searchQuery && (
              <button
                onClick={() => setSearchQuery('')}
                className="absolute end-3 top-3 text-slate-400 hover:text-slate-600"
              >
                ×
              </button>
            )}
          </div>

          {/* Type Filter Buttons */}
          <div className="flex items-center gap-1.5 p-1 bg-slate-100 rounded-xl shrink-0">
            <button
              onClick={() => setTypeFilter('all')}
              className={`px-3 py-1.5 rounded-lg text-xs font-bold transition-all ${
                typeFilter === 'all'
                  ? 'bg-white text-slate-900 shadow-2xs'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              {tr('الكل', lang)} ({operations.length})
            </button>
            <button
              onClick={() => setTypeFilter('income')}
              className={`px-3 py-1.5 rounded-lg text-xs font-bold transition-all flex items-center gap-1 ${
                typeFilter === 'income'
                  ? 'bg-emerald-600 text-white shadow-2xs'
                  : 'text-emerald-700 hover:bg-emerald-50'
              }`}
            >
              <TrendingUp className="w-3.5 h-3.5" />
              <span>{tr('مداخيل', lang)} ({operations.filter((o) => o.type === 'income').length})</span>
            </button>
            <button
              onClick={() => setTypeFilter('expense')}
              className={`px-3 py-1.5 rounded-lg text-xs font-bold transition-all flex items-center gap-1 ${
                typeFilter === 'expense'
                  ? 'bg-rose-600 text-white shadow-2xs'
                  : 'text-rose-700 hover:bg-rose-50'
              }`}
            >
              <TrendingDown className="w-3.5 h-3.5" />
              <span>{tr('مصاريف', lang)} ({operations.filter((o) => o.type === 'expense').length})</span>
            </button>
          </div>
        </div>

        {/* Row 2: Category, Payment Method, Date Range, Amount Range */}
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 pt-1 text-xs">
          {/* Category Filter */}
          <div>
            <label className="block text-[11px] font-bold text-slate-600 mb-1">
              {tr('التصنيف:', lang)}
            </label>
            <select
              value={categoryFilter}
              onChange={(e) => setCategoryFilter(e.target.value)}
              className="w-full px-2.5 py-2 bg-slate-50 border border-slate-200 rounded-xl focus:ring-2 focus:ring-emerald-500 focus:outline-hidden"
            >
              <option value="all">{tr('جميع التصنيفات', lang)}</option>
              <optgroup label={tr('المداخيل', lang)}>
                <option value="membership_fee">{tr('واجبات الانخراط', lang)}</option>
                <option value="donation">{tr('تبرعات ومحسنون', lang)}</option>
                <option value="sponsor">{tr('رعاية مشاريع', lang)}</option>
              </optgroup>
              <optgroup label={tr('المصاريف الخيرية', lang)}>
                <option value="tree_planting">{tr('تشجير ومساحات خضراء', lang)}</option>
                <option value="social_aid">{tr('مساعدات اجتماعية', lang)}</option>
                <option value="equipment">{tr('معدات وتجهيزات', lang)}</option>
                <option value="education">{tr('دعم تعليمي ومدرسي', lang)}</option>
                <option value="health_caravan">{tr('قوافل صحية', lang)}</option>
                <option value="maintenance">{tr('صيانة وبنية تحتية', lang)}</option>
                <option value="ramadan_aid">{tr('قفة رمضان', lang)}</option>
                <option value="other">{tr('مصاريف أخرى', lang)}</option>
              </optgroup>
            </select>
          </div>

          {/* Payment Method Filter */}
          <div>
            <label className="block text-[11px] font-bold text-slate-600 mb-1">
              {tr('طريقة الدفع:', lang)}
            </label>
            <select
              value={paymentMethodFilter}
              onChange={(e) => setPaymentMethodFilter(e.target.value)}
              className="w-full px-2.5 py-2 bg-slate-50 border border-slate-200 rounded-xl focus:ring-2 focus:ring-emerald-500 focus:outline-hidden"
            >
              <option value="all">{tr('جميع طرق الدفع', lang)}</option>
              <option value="cash">{tr('نقداً', lang)}</option>
              <option value="bank_transfer">{tr('تحويل بنكي', lang)}</option>
              <option value="check">{tr('شيك بنكي', lang)}</option>
              <option value="online">{tr('دفع إلكتروني', lang)}</option>
              <option value="other">{tr('طريقة أخرى', lang)}</option>
            </select>
          </div>

          {/* Date Range */}
          <div>
            <label className="block text-[11px] font-bold text-slate-600 mb-1">
              {tr('نطاق التاريخ (من - إلى):', lang)}
            </label>
            <div className="grid grid-cols-2 gap-1.5">
              <input
                type="date"
                value={dateFrom}
                onChange={(e) => setDateFrom(e.target.value)}
                className="w-full px-2 py-1.5 bg-slate-50 border border-slate-200 rounded-lg text-[11px] font-mono focus:ring-2 focus:ring-emerald-500 focus:outline-hidden"
                placeholder={tr('من', lang)}
              />
              <input
                type="date"
                value={dateTo}
                onChange={(e) => setDateTo(e.target.value)}
                className="w-full px-2 py-1.5 bg-slate-50 border border-slate-200 rounded-lg text-[11px] font-mono focus:ring-2 focus:ring-emerald-500 focus:outline-hidden"
                placeholder={tr('إلى', lang)}
              />
            </div>
          </div>

          {/* Amount Range */}
          <div>
            <label className="block text-[11px] font-bold text-slate-600 mb-1">
              {tr('المبلغ (الحد الأدنى - الأقصى):', lang)}
            </label>
            <div className="grid grid-cols-2 gap-1.5">
              <input
                type="number"
                value={minAmount}
                onChange={(e) => setMinAmount(e.target.value)}
                placeholder={`${tr('أدنى', lang)} ${currLabel}`}
                className="w-full px-2 py-1.5 bg-slate-50 border border-slate-200 rounded-lg text-[11px] font-mono focus:ring-2 focus:ring-emerald-500 focus:outline-hidden"
              />
              <input
                type="number"
                value={maxAmount}
                onChange={(e) => setMaxAmount(e.target.value)}
                placeholder={`${tr('أقصى', lang)} ${currLabel}`}
                className="w-full px-2 py-1.5 bg-slate-50 border border-slate-200 rounded-lg text-[11px] font-mono focus:ring-2 focus:ring-emerald-500 focus:outline-hidden"
              />
            </div>
          </div>
        </div>

        {/* Filter Summary & Reset Bar */}
        {isFiltered && (
          <div className="p-3 bg-emerald-50/70 border border-emerald-100 rounded-xl flex flex-wrap items-center justify-between gap-2 text-xs">
            <div className="flex flex-wrap items-center gap-3 text-emerald-900">
              <span className="font-bold">
                {tr('نتائج التصفية:', lang)} {filteredOperations.length} / {operations.length}
              </span>
              <span className="text-slate-400">|</span>
              <span>
                {tr('المداخيل المفلترة:', lang)}{' '}
                <SmartAmount amount={filteredStats.incomes} baseCurrencyCode={assocCurrency.code} lang={lang} sign="+" layout="inline" primaryClassName="font-bold" />
              </span>
              <span className="text-slate-400">|</span>
              <span>
                {tr('المصاريف المفلترة:', lang)}{' '}
                <SmartAmount amount={filteredStats.expenses} baseCurrencyCode={assocCurrency.code} lang={lang} sign="-" layout="inline" primaryClassName="font-bold" />
              </span>
              <span className="text-slate-400">|</span>
              <span>
                {tr('الصافي المفلتر:', lang)}{' '}
                <SmartAmount
                  amount={filteredStats.balance}
                  baseCurrencyCode={assocCurrency.code}
                  lang={lang}
                  layout="inline"
                  primaryClassName={`font-bold ${filteredStats.balance >= 0 ? 'text-emerald-700' : 'text-rose-700'}`}
                />
              </span>
            </div>

            <button
              onClick={handleResetFilters}
              className="flex items-center gap-1 text-xs font-bold text-emerald-800 hover:text-emerald-950 bg-white px-2.5 py-1 rounded-lg border border-emerald-200 shadow-2xs"
            >
              <RotateCcw className="w-3.5 h-3.5" />
              <span>{tr('إعادة ضبط الفلاتر', lang)}</span>
            </button>
          </div>
        )}
      </div>

      {/* Main Operations Table (Desktop) & Cards (Mobile) */}
      <div className="bg-white rounded-2xl border border-slate-200 shadow-xs overflow-hidden">
        {filteredOperations.length === 0 ? (
          <div className="text-center py-16 px-4">
            <FileText className="w-12 h-12 text-slate-300 mx-auto mb-3" />
            <h3 className="text-base font-bold text-slate-800">{tr('لا توجد عمليات مالية مطابقة للبحث والتصفية', lang)}</h3>
            <p className="text-xs text-slate-500 mt-1 max-w-md mx-auto">
              {isFiltered
                ? tr('جرب تعديل خيارات التصفية أو مسح كلمات البحث لعرض مزيد من العمليات المالية.', lang)
                : tr('لم يتم تسجيل أي عملية مالية حتى الآن. انقر على «تسجيل عملية جديدة» للبدء.', lang)}
            </p>
            {isFiltered && (
              <button
                onClick={handleResetFilters}
                className="mt-4 px-4 py-2 bg-emerald-50 text-emerald-700 rounded-xl text-xs font-bold hover:bg-emerald-100 transition-colors"
              >
                {tr('إلغاء جميع الفلاتر', lang)}
              </button>
            )}
          </div>
        ) : (
          <>
            {/* Desktop Table */}
            <div className="hidden md:block overflow-x-auto">
              <table className={`w-full ${isRtl ? 'text-right' : 'text-left'} border-collapse text-xs`}>
                <thead>
                  <tr className="bg-slate-50 text-slate-500 font-bold border-b border-slate-200 text-[11px]">
                    <th className="py-3 px-4 whitespace-nowrap">{tr('رقم العملية', lang)}</th>
                    <th className="py-3 px-4 whitespace-nowrap">{tr('النوع', lang)}</th>
                    <th className="py-3 px-4 whitespace-nowrap">{tr('المبلغ', lang)}</th>
                    <th className="py-3 px-4 whitespace-nowrap">{tr('التاريخ', lang)}</th>
                    <th className="py-3 px-4 whitespace-nowrap">{tr('التصنيف', lang)}</th>
                    <th className="py-3 px-4">{tr('البيان والوصف', lang)}</th>
                    <th className="py-3 px-4 whitespace-nowrap">{tr('طريقة الدفع', lang)}</th>
                    <th className="py-3 px-4 whitespace-nowrap">{tr('الرصيد بعدها', lang)}</th>
                    <th className="py-3 px-4 whitespace-nowrap">{tr('المسؤول / الوصل', lang)}</th>
                    <th className="py-3 px-4 text-center whitespace-nowrap">{tr('الإجراءات', lang)}</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 font-medium text-slate-700">
                  {filteredOperations.map((op) => {
                    const isIncome = op.type === 'income';
                    const hasRevisions = (op.revisions?.length || 0) > 0;
                    const isDescExpanded = expandedDescId === op.id;

                    return (
                      <tr
                        key={op.id}
                        className="hover:bg-slate-50/70 transition-colors group"
                      >
                        {/* 1. Operation Code */}
                        <td className="py-3 px-4 font-mono font-bold text-slate-900 whitespace-nowrap">
                          <div className="flex items-center gap-1.5">
                            <span className="px-2 py-0.5 rounded-md bg-slate-100 text-slate-800 text-[11px]">
                              {op.code}
                            </span>
                            <button
                              onClick={() => handleCopyCode(op.code)}
                              title={tr('نسخ رقم العملية', lang)}
                              className="text-slate-400 hover:text-slate-700 transition-colors"
                            >
                              {copiedCode === op.code ? (
                                <Check className="w-3.5 h-3.5 text-emerald-600" />
                              ) : (
                                <Copy className="w-3.5 h-3.5" />
                              )}
                            </button>
                          </div>
                        </td>

                        {/* 2. Type */}
                        <td className="py-3 px-4 whitespace-nowrap">
                          <div className="flex flex-col items-start gap-1">
                            <span
                              className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[11px] font-bold ${
                                isIncome
                                  ? 'bg-emerald-100 text-emerald-800'
                                  : 'bg-rose-100 text-rose-800'
                              }`}
                            >
                              {isIncome ? (
                                <>
                                  <TrendingUp className="w-3 h-3" />
                                  <span>{tr('مدخول (+)', lang)}</span>
                                </>
                              ) : (
                                <>
                                  <TrendingDown className="w-3 h-3" />
                                  <span>{tr('مصروف (-)', lang)}</span>
                                </>
                              )}
                            </span>
                            {isIncome && !isPaidIncomeOperation(op) && (() => {
                              const pState = resolveActualPaymentState(op);
                              return (
                                <span
                                  className={`text-[10px] font-bold px-2 py-0.5 rounded-full border ${
                                    pState === 'pending'
                                      ? 'bg-amber-50 text-amber-800 border-amber-200'
                                      : 'bg-rose-50 text-rose-800 border-rose-200'
                                  }`}
                                >
                                  {pState === 'pending' ? `⏳ ${tr('بانتظار الدفع/المراجعة', lang)}` : pState === 'rejected' ? `❌ ${tr('ملغاة', lang)}` : `🔴 ${tr('لم يتم الدفع', lang)}`}
                                </span>
                              );
                            })()}
                          </div>
                        </td>

                        {/* 3. Amount */}
                        <td className="py-3 px-4 whitespace-nowrap">
                          {(() => {
                            const isPaidIncome = !isIncome || isPaidIncomeOperation(op);
                            const pState = isIncome && !isPaidIncome ? resolveActualPaymentState(op) : null;
                            const isUnpaidOrRejected = isIncome && (pState === 'unpaid' || pState === 'rejected');
                            const isPendingIncome = isIncome && pState === 'pending';
                            return (
                              <div>
                                <SmartAmount
                                  amount={Math.abs(Number(op.amount))}
                                  baseCurrencyCode={assocCurrency.code}
                                  sign={isIncome && !isUnpaidOrRejected ? '+' : '-'}
                                  layout="stacked"
                                  primaryClassName={`font-mono font-bold text-sm ${
                                    !isIncome || isUnpaidOrRejected
                                      ? 'text-rose-700'
                                      : isPendingIncome
                                      ? 'text-amber-700'
                                      : 'text-emerald-700'
                                  }`}
                                  secondaryClassName="text-[10px] text-slate-500 font-semibold block"
                                />
                                {(isPendingIncome || isUnpaidOrRejected) && (
                                  <span className="text-[9px] font-bold text-slate-500 block mt-0.5">
                                    ({tr('غير محتسب في الرصيد', lang)})
                                  </span>
                                )}
                              </div>
                            );
                          })()}
                        </td>

                        {/* 4. Date */}
                        <td className="py-3 px-4 whitespace-nowrap font-mono text-slate-600">
                          {op.date}
                        </td>

                        {/* 5. Category */}
                        <td className="py-3 px-4 whitespace-nowrap">
                          <span className="px-2 py-0.5 rounded-md bg-slate-100 text-slate-700 text-[11px]">
                            {getCategoryLabel(op.category, op.type)}
                          </span>
                        </td>

                        {/* 6. Title & Description */}
                        <td className="py-3 px-4 max-w-xs">
                          <div className="font-bold text-slate-900">{op.title}</div>
                          {op.description && (
                            <div className="text-[11px] text-slate-500 mt-0.5">
                              {isDescExpanded ? (
                                <span>{op.description}</span>
                              ) : (
                                <span>{op.description.slice(0, 55)}{op.description.length > 55 ? '...' : ''}</span>
                              )}
                              {op.description.length > 55 && (
                                <button
                                  onClick={() => setExpandedDescId(isDescExpanded ? null : op.id)}
                                  className="text-emerald-700 font-bold hover:underline ms-1 text-[10px]"
                                >
                                  {isDescExpanded ? tr('إخفاء', lang) : tr('المزيد', lang)}
                                </button>
                              )}
                            </div>
                          )}
                          {hasRevisions && (
                            <div className="mt-1">
                              <span className="inline-flex items-center gap-1 text-[10px] text-amber-700 font-semibold bg-amber-50 px-1.5 py-0.2 rounded border border-amber-200">
                                <History className="w-3 h-3" />
                                <span>{tr('تم تعديلها', lang)} ({op.revisions?.length})</span>
                              </span>
                            </div>
                          )}
                        </td>

                        {/* 7. Payment Method */}
                        <td className="py-3 px-4 whitespace-nowrap text-slate-600">
                          <span className="inline-flex items-center gap-1">
                            <CreditCard className="w-3 h-3 text-slate-400" />
                            <span>{getMethodLabel(op.paymentMethod)}</span>
                          </span>
                        </td>

                        {/* 8. Running Balance */}
                        <td className="py-3 px-4 whitespace-nowrap font-mono font-bold text-slate-900">
                          {op.balanceAfter !== undefined ? (
                            <SmartAmount
                              amount={Number(op.balanceAfter)}
                              baseCurrencyCode={assocCurrency.code}
                              layout="stacked"
                              primaryClassName="font-mono font-bold text-slate-900"
                              secondaryClassName="text-[10px] text-slate-500 font-semibold block"
                            />
                          ) : (
                            <span className="text-slate-400">-</span>
                          )}
                        </td>

                        {/* 9. Added By / Proof */}
                        <td className="py-3 px-4 whitespace-nowrap text-[11px]">
                          <div className="text-slate-700 font-medium">{op.addedBy || tr('إدارة الجمعية', lang)}</div>
                          {op.proofUrls && op.proofUrls.length > 0 && (
                            <button
                              onClick={() => setPreviewProofUrl(op.proofUrls![0])}
                              className="text-emerald-700 font-bold hover:underline flex items-center gap-1 mt-0.5"
                            >
                              <Eye className="w-3 h-3" />
                              <span>{tr('معاينة الوصل', lang)}</span>
                            </button>
                          )}
                        </td>

                        {/* 10. Actions (Edit in place, Revisions, Delete) */}
                        <td className="py-3 px-4 whitespace-nowrap text-center">
                          <div className="flex items-center justify-center gap-1">
                            {/* Edit Button: Strictly checks canEdit */}
                            <button
                              onClick={() => {
                                if (canEdit) {
                                  setEditingOperation(op);
                                }
                              }}
                              disabled={!canEdit}
                              title={canEdit ? tr('تعديل بيانات العملية في نفس السجل الأصلي', lang) : tr('صلاحية العرض فقط - التعديل غير مصرح به', lang)}
                              className={`p-1.5 rounded-lg transition-all flex items-center gap-1 text-xs font-bold ${
                                canEdit
                                  ? 'text-emerald-700 bg-emerald-50 hover:bg-emerald-100 hover:scale-105 active:scale-95'
                                  : 'text-slate-400 bg-slate-100 cursor-not-allowed opacity-60'
                              }`}
                            >
                              {canEdit ? (
                                <>
                                  <Edit3 className="w-3.5 h-3.5" />
                                  <span>{tr('تعديل', lang)}</span>
                                </>
                              ) : (
                                <>
                                  <Lock className="w-3.5 h-3.5 text-slate-400" />
                                  <span className="text-[10px]">{tr('مغلق', lang)}</span>
                                </>
                              )}
                            </button>

                            {/* Revisions History Button */}
                            {hasRevisions && (
                              <button
                                onClick={() => setRevisingOperation(op)}
                                title={tr('عرض سجل مراجعات وتعديلات هذه العملية', lang)}
                                className="p-1.5 rounded-lg text-amber-700 bg-amber-50 hover:bg-amber-100 transition-colors"
                              >
                                <History className="w-3.5 h-3.5" />
                              </button>
                            )}

                            {/* Delete Button (canDelete permission) */}
                            {canDelete && (
                              <button
                                onClick={() => onDeleteOperation(op.id)}
                                title={tr('حذف العملية المالية', lang)}
                                className="p-1.5 rounded-lg text-rose-600 bg-rose-50 hover:bg-rose-100 transition-colors"
                              >
                                <Trash2 className="w-3.5 h-3.5" />
                              </button>
                            )}
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>

            {/* Mobile Cards View */}
            <div className="block md:hidden divide-y divide-slate-100">
              {filteredOperations.map((op) => {
                const isIncome = op.type === 'income';
                const hasRevisions = (op.revisions?.length || 0) > 0;

                return (
                  <div key={op.id} className="p-4 space-y-3">
                    {/* Header: Code & Type & Amount */}
                    <div className="flex items-start justify-between gap-2">
                      <div>
                        <div className="flex items-center gap-1.5">
                          <span className="font-mono text-xs font-bold px-2 py-0.5 rounded bg-slate-100 text-slate-800">
                            {op.code}
                          </span>
                          <span
                            className={`text-[10px] font-bold px-2 py-0.5 rounded-full ${
                              isIncome ? 'bg-emerald-100 text-emerald-800' : 'bg-rose-100 text-rose-800'
                            }`}
                          >
                            {isIncome ? tr('مدخول (+)', lang) : tr('مصروف (-)', lang)}
                          </span>
                          {isIncome && !isPaidIncomeOperation(op) && (() => {
                            const pState = resolveActualPaymentState(op);
                            return (
                              <span
                                className={`text-[10px] font-bold px-2 py-0.5 rounded-full border ${
                                  pState === 'pending'
                                    ? 'bg-amber-50 text-amber-800 border-amber-200'
                                    : 'bg-rose-50 text-rose-800 border-rose-200'
                                }`}
                              >
                                {pState === 'pending' ? `⏳ ${tr('بانتظار الدفع/المراجعة', lang)}` : pState === 'rejected' ? `❌ ${tr('ملغاة', lang)}` : `🔴 ${tr('لم يتم الدفع', lang)}`}
                              </span>
                            );
                          })()}
                        </div>
                        <h4 className="font-bold text-slate-900 text-sm mt-1.5">{op.title}</h4>
                      </div>

                      <div className="text-end font-mono shrink-0">
                        {(() => {
                          const isPaidIncome = !isIncome || isPaidIncomeOperation(op);
                          const pState = isIncome && !isPaidIncome ? resolveActualPaymentState(op) : null;
                          const isUnpaidOrRejected = isIncome && (pState === 'unpaid' || pState === 'rejected');
                          const isPendingIncome = isIncome && pState === 'pending';
                          return (
                            <>
                              <SmartAmount
                                amount={Math.abs(Number(op.amount))}
                                baseCurrencyCode={assocCurrency.code}
                                sign={isIncome && !isUnpaidOrRejected ? '+' : '-'}
                                layout="stacked"
                                primaryClassName={`text-base font-black ${
                                  !isIncome || isUnpaidOrRejected
                                    ? 'text-rose-700'
                                    : isPendingIncome
                                    ? 'text-amber-700'
                                    : 'text-emerald-700'
                                }`}
                                secondaryClassName="text-[10px] text-slate-500 font-semibold block"
                              />
                              {(isPendingIncome || isUnpaidOrRejected) && (
                                <div className="text-[9px] font-bold text-slate-500">({tr('غير محتسب', lang)})</div>
                              )}
                            </>
                          );
                        })()}
                        <div className="text-[10px] text-slate-400 font-mono mt-0.5">{op.date}</div>
                      </div>
                    </div>

                    {/* Metadata chips */}
                    <div className="flex flex-wrap items-center gap-2 text-[11px] text-slate-600">
                      <span className="px-2 py-0.5 bg-slate-100 rounded text-slate-700">
                        {getCategoryLabel(op.category, op.type)}
                      </span>
                      <span className="px-2 py-0.5 bg-slate-100 rounded text-slate-700 flex items-center gap-1">
                        <CreditCard className="w-3 h-3 text-slate-400" />
                        <span>{getMethodLabel(op.paymentMethod)}</span>
                      </span>
                      {op.balanceAfter !== undefined && (
                        <span className="px-2 py-0.5 bg-emerald-50 text-emerald-800 rounded font-mono font-bold inline-flex items-center gap-1">
                          <span>{tr('الرصيد:', lang)}</span>
                          <SmartAmount
                            amount={Number(op.balanceAfter)}
                            baseCurrencyCode={assocCurrency.code}
                            layout="inline"
                            primaryClassName="font-mono font-bold text-emerald-800"
                          />
                        </span>
                      )}
                    </div>

                    {/* Description */}
                    {op.description && (
                      <p className="text-xs text-slate-500 bg-slate-50 p-2.5 rounded-xl">
                        {op.description}
                      </p>
                    )}

                    {/* Revision Notice on mobile */}
                    {hasRevisions && (
                      <div className="flex items-center justify-between text-[11px] bg-amber-50 p-2 rounded-lg border border-amber-200/60 text-amber-900">
                        <span className="flex items-center gap-1 font-semibold">
                          <History className="w-3 h-3 text-amber-700" />
                          <span>{tr('تم تعديلها', lang)} ({op.revisions?.length})</span>
                        </span>
                        <button
                          onClick={() => setRevisingOperation(op)}
                          className="text-amber-800 font-bold underline text-[10px]"
                        >
                          {tr('معاينة الفروقات', lang)}
                        </button>
                      </div>
                    )}

                    {/* Mobile Actions Toolbar */}
                    <div className="flex items-center justify-between pt-1 border-t border-slate-100">
                      <div className="flex items-center gap-2">
                        {op.proofUrls && op.proofUrls.length > 0 && (
                          <button
                            onClick={() => setPreviewProofUrl(op.proofUrls![0])}
                            className="text-emerald-700 font-bold text-xs hover:underline flex items-center gap-1"
                          >
                            <Eye className="w-3.5 h-3.5" />
                            <span>{tr('معاينة الوصل', lang)}</span>
                          </button>
                        )}
                      </div>

                      <div className="flex items-center gap-1.5">
                        {/* Edit button */}
                        <button
                          onClick={() => {
                            if (canEdit) setEditingOperation(op);
                          }}
                          disabled={!canEdit}
                          className={`flex items-center gap-1 px-3 py-1.5 rounded-lg text-xs font-bold transition-all ${
                            canEdit
                              ? 'bg-emerald-600 text-white active:scale-95 shadow-2xs'
                              : 'bg-slate-200 text-slate-400 cursor-not-allowed'
                          }`}
                        >
                          {canEdit ? (
                            <>
                              <Edit3 className="w-3.5 h-3.5" />
                              <span>{tr('تعديل', lang)}</span>
                            </>
                          ) : (
                            <>
                              <Lock className="w-3.5 h-3.5" />
                              <span>{tr('عرض فقط', lang)}</span>
                            </>
                          )}
                        </button>

                        {/* Delete button */}
                        {canDelete && (
                          <button
                            onClick={() => onDeleteOperation(op.id)}
                            className="p-1.5 bg-rose-50 text-rose-700 rounded-lg"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        )}
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          </>
        )}
      </div>

      {/* Edit Operation Modal */}
      <EditOperationModal
        operation={editingOperation}
        members={members}
        settings={settings}
        isOpen={!!editingOperation}
        onClose={() => setEditingOperation(null)}
        onSave={async (updatedFields) => {
          if (!editingOperation) return;
          return await onSaveOperation(updatedFields, editingOperation.id);
        }}
        canEdit={canEdit}
      />

      {/* Operation Revisions Modal */}
      {revisingOperation && (
        <OperationRevisionsModal
          operation={revisingOperation}
          settings={settings}
          isOpen={!!revisingOperation}
          onClose={() => setRevisingOperation(null)}
        />
      )}

      {/* Proof Lightbox Modal */}
      {previewProofUrl && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-950/80 backdrop-blur-xs"
          onClick={() => setPreviewProofUrl(null)}
        >
          <div
            className="relative max-w-2xl w-full bg-white rounded-2xl overflow-hidden shadow-2xl p-4 space-y-3"
            onClick={(e) => e.stopPropagation()}
            dir={isRtl ? 'rtl' : 'ltr'}
          >
            <div className="flex items-center justify-between pb-2 border-b border-slate-100">
              <h4 className="font-bold text-slate-900 text-sm">{tr('معاينة الوصل / الفاتورة الثبوتية', lang)}</h4>
              <button
                onClick={() => setPreviewProofUrl(null)}
                className="text-slate-400 hover:text-slate-700 p-1 rounded-lg"
              >
                ×
              </button>
            </div>
            <div className="rounded-xl overflow-hidden max-h-[70vh] flex items-center justify-center bg-slate-100 p-1">
              {previewProofUrl.startsWith('data:application/pdf') || previewProofUrl.toLowerCase().includes('.pdf') ? (
                <iframe
                  src={previewProofUrl}
                  title={tr('وثيقة الإثبات الرسمية', lang)}
                  className="w-full h-[65vh] rounded-lg border-0 bg-white"
                />
              ) : (
                <img
                  src={previewProofUrl}
                  alt={tr('وصل أو فاتورة العملية', lang)}
                  className="max-h-[65vh] w-auto object-contain rounded-lg shadow-xs"
                />
              )}
            </div>
            <div className="flex items-center justify-between text-xs text-slate-500 pt-1">
              <a
                href={previewProofUrl}
                target="_blank"
                rel="noreferrer"
                download="document_recu"
                className="text-emerald-700 font-bold hover:underline flex items-center gap-1"
              >
                <ExternalLink className="w-3.5 h-3.5" />
                <span>{tr('فتح الوثيقة بالحجم الكامل في نافذة جديدة', lang)}</span>
              </a>
              <button
                onClick={() => setPreviewProofUrl(null)}
                className="px-3 py-1 bg-slate-900 text-white rounded-lg font-bold text-xs hover:bg-slate-800 transition-colors"
              >
                {tr('إغلاق', lang)}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
