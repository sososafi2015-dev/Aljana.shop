import React, { useState, useMemo } from 'react';
import { motion, AnimatePresence } from 'motion/react';
import { 
  FileSpreadsheet, 
  PlusCircle, 
  ArrowUpRight, 
  ArrowDownRight, 
  Search, 
  Filter, 
  FileText, 
  Eye, 
  Printer, 
  Download, 
  Image as ImageIcon, 
  Play, 
  Receipt,
  Trash2,
  ExternalLink,
  ShieldCheck,
  Coins,
  CheckCircle2,
  Clock,
  TrendingUp,
  RefreshCw,
  Building2,
  Landmark,
  Scale,
  Sparkles,
  HeartHandshake,
  XCircle
} from 'lucide-react';
import {
  FinancialOperation,
  Language,
  UserRole,
  MemberContribution,
  CampaignContribution,
  ContributionTypeConfig,
  DonationCampaign,
  Member,
  AssociationSettings,
} from '../types';
import { translations } from '../translations';
import { BackToHomeButton } from './BackToHomeButton';
import {
  calculateUnifiedAssociationFinancials,
  UnifiedAssociationFinancials,
  UnifiedTransparencyContribution,
} from '../utils/transparencyUtils';
import { TransparencyContributionsView } from './TransparencyContributionsView';
import { canPrintOfficialFinancialReport } from '../utils/visibilityRules';
import { SmartAmount } from './SmartAmount';
import { resolveAssociationCurrency } from '../utils/currencyEngine';
import { tr } from '../i18n/tr';
import { getLocalizedAssociationName } from '../utils/languageEngine';
import { isApprovedExpenseOperation } from '../utils/paymentStatus';

const transparencyPortalBgUrl = new URL(
  '../assets/images/transparency_portal_bg_1795520656509.jpg',
  import.meta.url
).href;

interface ExpensesLedgerProps {
  operations: FinancialOperation[];
  contributions?: MemberContribution[];
  campaignContributions?: CampaignContribution[];
  contributionTypes?: ContributionTypeConfig[];
  campaigns?: DonationCampaign[];
  role: UserRole;
  lang: Language;
  tenantId?: string;
  tenantName?: string;
  currency?: string;
  settings?: AssociationSettings;
  onOpenAddOperation: () => void;
  onOpenReceiptModal: (operation: FinancialOperation) => void;
  onOpenContributionReceipt?: (contribution: UnifiedTransparencyContribution) => void;
  onOpenMediaModal: (media: { title: string; url: string; type: 'image' | 'video' | 'document'; description?: string }) => void;
  onExportCSV: () => void;
  onPrintReport: () => void;
  onDeleteOperation?: (id: string) => void;
  onBackToHome?: () => void;
  onRefreshLiveRecords?: () => Promise<void> | void;
  canAdd?: boolean;
  canEdit?: boolean;
  canDelete?: boolean;
  canPrintReport?: boolean;
  loggedInMember?: Member | null;
  unifiedFinancials?: UnifiedAssociationFinancials;
}

export const ExpensesLedger: React.FC<ExpensesLedgerProps> = ({
  operations,
  contributions = [],
  campaignContributions = [],
  contributionTypes = [],
  campaigns = [],
  role,
  lang,
  tenantId = 'tenant_nour',
  tenantName = 'جمعية النور للتنمية والتضامن',
  currency = 'د.م',
  settings,
  onOpenAddOperation,
  onOpenReceiptModal,
  onOpenContributionReceipt,
  onOpenMediaModal,
  onExportCSV,
  onPrintReport,
  onDeleteOperation,
  onBackToHome,
  onRefreshLiveRecords,
  canAdd = true,
  canEdit = true,
  canDelete = false,
  canPrintReport,
  loggedInMember = null,
  unifiedFinancials: propUnifiedFinancials,
}) => {
  const t = translations[lang] as any;
  const assocCurrency = resolveAssociationCurrency(
    settings || ({ currency } as AssociationSettings)
  );
  const canViewBalance = role === 'admin' || Boolean(loggedInMember);
  const hasPrintReportPermission =
    canPrintReport !== undefined
      ? Boolean(canPrintReport)
      : canPrintOfficialFinancialReport({
          isAdmin: role === 'admin',
          isMember: Boolean(loggedInMember && loggedInMember.status === 'active'),
        });

  const handlePrintOfficialReport = () => {
    if (!hasPrintReportPermission) return;
    onPrintReport();
  };

  // Active Tab inside Transparency Portal
  const [activeLedgerTab, setActiveLedgerTab] = useState<'contributions' | 'operations' | 'charter'>('contributions');

  // Operations Table State
  const [searchTerm, setSearchTerm] = useState('');
  const [isRefreshing, setIsRefreshing] = useState(false);

  // Single Unified Financial Engine shared identically with ManageContributions & AdminPanel
  const effectiveUnified = useMemo(() => {
    if (propUnifiedFinancials) return propUnifiedFinancials;
    return calculateUnifiedAssociationFinancials({
      operations,
      contributions,
      campaignContributions,
      contributionTypes,
      campaigns,
      tenantId,
    });
  }, [
    propUnifiedFinancials,
    operations,
    contributions,
    campaignContributions,
    contributionTypes,
    campaigns,
    tenantId,
  ]);

  const {
    contributions: unifiedContributions,
    metrics,
    totalApprovedExpenses: totalApprovedCompletedExpenses,
    approvedCompletedExpenses,
    operationalIncomes,
    operationalExpenses,
    currentBalance: currentOperationalBalance,
    processedOperations,
  } = effectiveUnified;

  // Strict display-only filter for "سجل المصاريف": actual expense operations ONLY
  // Excludes all incomes, donations, revenues, and unpaid-contribution deductions without modifying stored data
  const expenseOperations = useMemo(() => {
    return processedOperations.filter(
      (op) =>
        op &&
        op.type === 'expense' &&
        !op.isUnpaidContributionDeduction &&
        !String(op.id || '').startsWith('op-unpaid-deduction-')
    );
  }, [processedOperations]);

  // Search filter strictly over actual expense operations for Tab 2 ("سجل المصاريف")
  const filteredOperations = useMemo(() => {
    const q = searchTerm.trim().toLowerCase();
    if (!q) return expenseOperations;
    return expenseOperations.filter(
      (op) =>
        op.title.toLowerCase().includes(q) ||
        op.code.toLowerCase().includes(q) ||
        (op.description && op.description.toLowerCase().includes(q)) ||
        (op.memberName && op.memberName.toLowerCase().includes(q))
    );
  }, [expenseOperations, searchTerm]);

  // Handle Refresh Trigger
  const handleTriggerRefresh = async () => {
    if (isRefreshing) return;
    setIsRefreshing(true);
    try {
      if (onRefreshLiveRecords) {
        await onRefreshLiveRecords();
      }
      // Also dispatch refresh event to sync listeners
      window.dispatchEvent(new CustomEvent('transparency_records_updated', { detail: { tenantId } }));
    } catch (e) {
      console.warn('Failed to refresh transparency records:', e);
    } finally {
      setTimeout(() => setIsRefreshing(false), 600);
    }
  };

  // Convert contribution to an operation-like receipt for printable viewing
  const handleViewContributionReceipt = (c: UnifiedTransparencyContribution) => {
    if (onOpenContributionReceipt) {
      onOpenContributionReceipt(c);
      return;
    }
    const isPaidComp =
      c.status === 'completed' &&
      c.isPaidCompleted !== false &&
      !c.isNegative &&
      c.amountSign !== '-';
    const isRejected = c.status === 'rejected';
    const isUnpaid =
      !isPaidComp &&
      !isRejected &&
      (c.status === 'unpaid' || c.status === 'approved' || c.isNegative || c.amountSign === '-');
    const resolvedOpStatus = isPaidComp
      ? 'completed'
      : isRejected
      ? 'rejected'
      : isUnpaid
      ? 'unpaid'
      : 'pending';
    const syntheticOp: FinancialOperation = {
      id: c.financialOperationId || `op-${c.id}`,
      code: c.receiptNumber || `REC-${c.id.slice(-6).toUpperCase()}`,
      type: 'income',
      category: c.category as any,
      title: `${tr(c.typeNameAr, lang)}: ${c.donorName}`,
      description: c.campaignTitle
        ? `${tr('مساهمة موجهة لصالح:', lang)} ${c.campaignTitle}${c.notes ? ` • ${c.notes}` : ''}`
        : c.notes ||
          (isPaidComp
            ? tr('مساهمة مالية مدفوعة فعلياً ومعتمدة وموثقة بالجمعية', lang)
            : isUnpaid
            ? tr('لم يتم الدفع — غير محتسب في رصيد المساهمات المعتمدة', lang)
            : isRejected
            ? tr('مساهمة ملغاة — مستبعدة من الرصيد', lang)
            : tr('مساهمة في انتظار الدفع أو التحقق — غير محتسبة في الرصيد', lang)),
      amount: c.amount,
      date: c.date,
      memberId: c.id,
      memberName: c.donorName,
      addedBy: tr('إدارة وأمانة مال الجمعية', lang),
      createdAt: c.createdAt,
      tenantId: c.tenantId,
      associationId: c.tenantId,
      status: resolvedOpStatus,
      isPaid: isPaidComp,
      paymentStatus: isPaidComp ? 'paid' : resolvedOpStatus,
      isNegative: isUnpaid || isRejected,
      amountSign: isUnpaid || isRejected ? '-' : '+',
    };
    onOpenReceiptModal(syntheticOp);
  };

  const displayTenantName = getLocalizedAssociationName(
    settings || ({ name: tenantName } as AssociationSettings),
    lang
  ) || tenantName;

  return (
    <div className="space-y-6" dir={lang === 'ar' ? 'rtl' : 'ltr'}>
      {/* Return to Home Button */}
      {onBackToHome && (
        <BackToHomeButton
          onBack={onBackToHome}
          lang={lang}
          currentPageTitle={tr('بوابة سجل الشفافية المباشر', lang)}
          id="back-to-home-from-ledger"
        />
      )}

      {/* Main Header Card with Live Status */}
      <div className="relative overflow-hidden bg-gradient-to-br from-white via-emerald-50/30 to-white p-5 sm:p-7 rounded-3xl border border-slate-200/90 shadow-sm">
        <img
          src={transparencyPortalBgUrl}
          alt=""
          aria-hidden="true"
          referrerPolicy="no-referrer"
          className="absolute inset-0 w-full h-full object-cover object-center pointer-events-none select-none"
        />
        <div
          aria-hidden="true"
          className="absolute inset-0 bg-gradient-to-br from-white/78 via-emerald-50/68 to-white/75 backdrop-blur-[1px] pointer-events-none"
        />
        <div className="relative z-10 space-y-4">
        <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
          <div className="flex items-start gap-4">
            <div className="p-3.5 rounded-2xl bg-emerald-600 text-white shadow-md shadow-emerald-600/25 flex-shrink-0">
              <Scale className="w-7 h-7" />
            </div>
            <div>
              <div className="flex flex-wrap items-center gap-2 mb-1">
                <span className="px-2.5 py-0.5 rounded-full text-[11px] font-bold bg-emerald-100 text-emerald-800 border border-emerald-200">
                  {displayTenantName}
                </span>
                <span className="inline-flex items-center gap-1.5 px-3 py-0.5 rounded-full text-[11px] font-bold bg-emerald-50 text-emerald-700 border border-emerald-200/80 shadow-2xs">
                  <span className="relative flex h-2 w-2">
                    <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-emerald-400 opacity-75"></span>
                    <span className="relative inline-flex rounded-full h-2 w-2 bg-emerald-600"></span>
                  </span>
                  <span>{tr('متصل لحظياً بقاعدة بيانات الشفافية (Firebase Live Sync)', lang)}</span>
                </span>
              </div>
              <h2 className="text-xl sm:text-2xl font-black text-slate-900">
                {tr('بوابة سجل الشفافية والحكامة المالية المباشرة', lang)}
              </h2>
              <p className="text-xs sm:text-sm text-slate-500 mt-0.5 leading-relaxed">
                {tr('توثيق رقمي فوري لجميع المساهمات المالية، التبرعات، واجبات الانخراط، والمصاريف التشغيلية لضمان الحكامة والمصداقية المطلقة.', lang)}
              </p>
            </div>
          </div>

          {/* Action Tools */}
          <div className="flex flex-wrap items-center gap-2 self-start md:self-auto">
            <button
              onClick={handleTriggerRefresh}
              disabled={isRefreshing}
              className={`flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-white hover:bg-slate-50 text-slate-700 text-xs font-bold transition-all border border-slate-200 shadow-2xs cursor-pointer ${
                isRefreshing ? 'opacity-70 pointer-events-none' : ''
              }`}
              title={tr('تحديث البيانات لحظياً من قاعدة البيانات', lang)}
            >
              <RefreshCw className={`w-3.5 h-3.5 text-emerald-700 ${isRefreshing ? 'animate-spin' : ''}`} />
              <span>{isRefreshing ? tr('جارٍ التحديث...', lang) : tr('تحديث السجل', lang)}</span>
            </button>

            {hasPrintReportPermission && (
              <button
                onClick={handlePrintOfficialReport}
                className="flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-white hover:bg-slate-50 text-slate-700 text-xs font-bold transition-all border border-slate-200 shadow-2xs cursor-pointer"
                title={tr('طباعة كشف الحساب والبيان المالي المعتمد', lang)}
              >
                <Printer className="w-3.5 h-3.5 text-slate-600" />
                <span>{t.printReport || tr('طباعة البيان المالي', lang)}</span>
              </button>
            )}

            {role === 'admin' && canAdd && (
              <button
                onClick={onOpenAddOperation}
                className="flex items-center justify-center gap-1.5 px-4 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white font-bold text-xs sm:text-sm transition-all shadow-sm shadow-emerald-700/20 cursor-pointer"
              >
                <PlusCircle className="w-4 h-4" />
                <span>{tr('تسجيل عملية مالية', lang)}</span>
              </button>
            )}
          </div>
        </div>

        {/* Financial Key Metric Cards Grid */}
        <div className={`grid grid-cols-1 sm:grid-cols-2 ${canViewBalance ? 'lg:grid-cols-3' : 'lg:grid-cols-3 xl:grid-cols-5'} gap-3.5 pt-3 border-t border-slate-200/80`}>
          {/* Card 1: Total Approved Contributions (CRITICAL: Completed & Approved ONLY!) */}
          <div className="p-4 rounded-2xl bg-gradient-to-br from-emerald-600 to-teal-700 text-white shadow-sm flex flex-col justify-between space-y-2">
            <div className="flex items-center justify-between">
              <span className="text-xs text-emerald-100 font-medium">{tr('رصيد المساهمات المعتمدة والمكتملة', lang)}</span>
              <div className="p-1.5 rounded-lg bg-white/15 text-white">
                <Coins className="w-4 h-4" />
              </div>
            </div>
            <div>
              <div className="text-2xl font-black font-mono tracking-tight">
                <SmartAmount
                  amount={metrics.totalApprovedAmount}
                  baseCurrencyCode={assocCurrency.code}
                  lang={lang}
                  layout="stacked"
                  equivalentClassName="text-xs font-semibold text-emerald-100 mt-1"
                />
              </div>
              <div className="flex items-center gap-1 mt-1 text-[11px] text-emerald-100">
                <CheckCircle2 className="w-3.5 h-3.5 text-emerald-200" />
                <span>{tr('المدفوعة فعلياً والمعتمدة فقط', lang)} ({metrics.approvedCount} {tr('عملية معتمدة', lang)})</span>
              </div>
            </div>
            <div className="pt-1 border-t border-white/20 text-[10px] text-emerald-100/90 font-medium flex items-center justify-between">
              <span>{tr('مستبعد: غير المدفوعة وبانتظار التحقق', lang)}</span>
              <span className="bg-white/20 px-1.5 py-0.5 rounded text-[9px] font-bold">{tr('محصلة فعلياً', lang)}</span>
            </div>
          </div>

          {/* Card 2: Total Approved & Completed Expenses (CRITICAL: Approved & Completed Actual Expenses ONLY!) */}
          <div className="p-4 rounded-2xl bg-gradient-to-br from-rose-600 to-rose-700 text-white shadow-sm flex flex-col justify-between space-y-2">
            <div className="flex items-center justify-between">
              <span className="text-xs text-rose-100 font-medium">{tr('إجمالي المصاريف المعتمدة والمكتملة', lang)}</span>
              <div className="p-1.5 rounded-lg bg-white/15 text-white">
                <ArrowDownRight className="w-4 h-4" />
              </div>
            </div>
            <div>
              <div className="text-2xl font-black font-mono tracking-tight">
                <SmartAmount
                  amount={totalApprovedCompletedExpenses}
                  baseCurrencyCode={assocCurrency.code}
                  lang={lang}
                  layout="stacked"
                  equivalentClassName="text-xs font-semibold text-rose-100 mt-1"
                />
              </div>
              <div className="flex items-center gap-1 mt-1 text-[11px] text-rose-100">
                <CheckCircle2 className="w-3.5 h-3.5 text-rose-200" />
                <span>{tr('مصروفة وموثقة', lang)} ({approvedCompletedExpenses.length} {tr('عملية معتمدة', lang)})</span>
              </div>
            </div>
            <div className="pt-1 border-t border-white/20 text-[10px] text-rose-100/90 font-medium flex items-center justify-between">
              <span>{tr('مصاريف مكتملة فقط', lang)}</span>
              <span className="bg-white/20 px-1.5 py-0.5 rounded text-[9px] font-bold">{tr('معتمدة رسمياً', lang)}</span>
            </div>
          </div>

          {/* Card 3: Total Unpaid Contributions (CRITICAL: «لم يتم الدفع» status ONLY!) */}
          <div className="p-4 rounded-2xl bg-rose-50/80 border border-rose-200 shadow-2xs flex flex-col justify-between space-y-2">
            <div className="flex items-center justify-between">
              <span className="text-xs text-rose-900 font-bold">{tr('إجمالي المساهمات لم يتم دفعها', lang)}</span>
              <div className="p-1.5 rounded-lg bg-rose-100 text-rose-800 border border-rose-200">
                <XCircle className="w-4 h-4" />
              </div>
            </div>
            <div>
              <div className="text-2xl font-black font-mono text-rose-900 tracking-tight">
                <SmartAmount
                  amount={metrics.totalUnpaidAmount}
                  baseCurrencyCode={assocCurrency.code}
                  lang={lang}
                  layout="stacked"
                  equivalentClassName="text-xs font-semibold text-rose-700 mt-1"
                />
              </div>
              <p className="text-[11px] text-rose-800 mt-1 font-medium">
                {metrics.unpaidCount} {tr('مساهمة بحالة لم يتم الدفع', lang)}
              </p>
            </div>
            <div className="pt-1 border-t border-rose-200/80 text-[10px] text-rose-800 font-medium flex items-center justify-between">
              <span>{tr('مستبعدة من رصيد المساهمات المعتمدة', lang)}</span>
              <span className="bg-rose-200 text-rose-900 px-1.5 py-0.5 rounded text-[9px] font-bold">
                {tr('لم يتم الدفع', lang)}
              </span>
            </div>
          </div>

          {/* Card 4: Approved Transactions Count */}
          <div className="p-4 rounded-2xl bg-white border border-slate-200 shadow-2xs flex flex-col justify-between space-y-2">
            <div className="flex items-center justify-between">
              <span className="text-xs text-slate-500 font-medium">{tr('العمليات المعتمدة والموثقة', lang)}</span>
              <div className="p-1.5 rounded-lg bg-emerald-50 text-emerald-700 border border-emerald-100">
                <CheckCircle2 className="w-4 h-4" />
              </div>
            </div>
            <div>
              <div className="text-2xl font-black font-mono text-slate-900 tracking-tight">
                {metrics.approvedCount}{' '}
                <span className="text-xs font-normal text-slate-500">{tr('عملية مسجلة', lang)}</span>
              </div>
              <p className="text-[11px] text-slate-500 mt-1">
                {metrics.campaignContributionsCount} {tr('من حملات التبرع', lang)} • {metrics.generalContributionsCount} {tr('مساهمات عامة', lang)}
              </p>
            </div>
            <div className="pt-1 border-t border-slate-100 text-[10px] text-slate-500 flex items-center justify-between">
              <span>{tr('إجمالي العمليات:', lang)} {metrics.totalOperationsCount}</span>
              <span className="text-emerald-700 font-bold">{tr('موثقة بالسجلات', lang)}</span>
            </div>
          </div>

          {/* Card 3: Pending Operations (Distinctly separate - NOT in total collected) */}
          <div className="p-4 rounded-2xl bg-amber-50/80 border border-amber-200 shadow-2xs flex flex-col justify-between space-y-2">
            <div className="flex items-center justify-between">
              <span className="text-xs text-amber-900 font-bold">{tr('مساهمات قيد التحقق والمراجعة', lang)}</span>
              <div className="p-1.5 rounded-lg bg-amber-100 text-amber-800 border border-amber-200">
                <Clock className="w-4 h-4" />
              </div>
            </div>
            <div>
              <div className="text-2xl font-black font-mono text-amber-900 tracking-tight">
                <SmartAmount
                  amount={metrics.totalPendingAmount}
                  baseCurrencyCode={assocCurrency.code}
                  lang={lang}
                  layout="stacked"
                  equivalentClassName="text-xs font-semibold text-amber-700 mt-1"
                />
              </div>
              <p className="text-[11px] text-amber-800 mt-1 font-medium">
                {metrics.pendingCount} {tr('مساهمة في انتظار الدفع أو التحقق', lang)}
              </p>
            </div>
            <div className="pt-1 border-t border-amber-200/80 text-[10px] text-amber-800 font-medium flex items-center justify-between">
              <span>{tr('مستبعدة من الرصيد حتى تأكيد الدفع', lang)}</span>
              <span className="bg-amber-200 text-amber-900 px-1.5 py-0.5 rounded text-[9px] font-bold">
                {tr('قيد التدقيق', lang)}
              </span>
            </div>
          </div>

          {/* Card 4: Current Association Operational Balance (Visible ONLY to logged-in members and admins) */}
          {canViewBalance && (
            <div className="p-4 rounded-2xl bg-white border border-slate-200 shadow-2xs flex flex-col justify-between space-y-2">
              <div className="flex items-center justify-between">
                <span className="text-xs text-slate-500 font-medium">{tr('الرصيد المالي التشغيلي الحالي', lang)}</span>
                <div className="p-1.5 rounded-lg bg-slate-100 text-slate-700 border border-slate-200">
                  <TrendingUp className="w-4 h-4" />
                </div>
              </div>
              <div>
                <div className="text-2xl font-black font-mono text-slate-900 tracking-tight">
                  <SmartAmount
                    amount={currentOperationalBalance}
                    baseCurrencyCode={assocCurrency.code}
                    lang={lang}
                    layout="stacked"
                    equivalentClassName="text-xs font-semibold text-slate-500 mt-1"
                  />
                </div>
                <p className="text-[11px] text-slate-500 mt-1">
                  {tr('المساهمات المعتمدة والمكتملة', lang)} (+{metrics.totalApprovedAmount.toLocaleString()}) − {tr('المصاريف', lang)} (-{totalApprovedCompletedExpenses.toLocaleString()})
                </p>
              </div>
              <div className="pt-1 border-t border-slate-100 text-[10px] text-slate-500 flex items-center justify-between">
                <span>{processedOperations.length} {tr('عملية تشغيلية', lang)}</span>
                <span className="text-slate-700 font-bold">{tr('ميزانية الجمعية', lang)}</span>
              </div>
            </div>
          )}
        </div>
        </div>
      </div>

      {/* Sub-Navigation Tabs inside Transparency Portal */}
      <div className="flex items-center gap-2 p-1 bg-slate-100/90 rounded-2xl border border-slate-200/80 max-w-2xl overflow-x-auto">
        <button
          onClick={() => setActiveLedgerTab('contributions')}
          className={`flex-1 flex items-center justify-center gap-2 py-2.5 px-4 rounded-xl text-xs sm:text-sm font-bold transition-all cursor-pointer whitespace-nowrap ${
            activeLedgerTab === 'contributions'
              ? 'bg-white text-emerald-800 shadow-xs'
              : 'text-slate-600 hover:text-slate-900'
          }`}
        >
          <Coins className="w-4 h-4 text-emerald-600" />
          <span>{tr('سجل المساهمات والتبرعات المباشر', lang)}</span>
          <span className="bg-emerald-100 text-emerald-800 text-[10px] px-2 py-0.5 rounded-full font-mono">
            {unifiedContributions.length}
          </span>
        </button>

        <button
          onClick={() => setActiveLedgerTab('operations')}
          className={`flex-1 flex items-center justify-center gap-2 py-2.5 px-4 rounded-xl text-xs sm:text-sm font-bold transition-all cursor-pointer whitespace-nowrap ${
            activeLedgerTab === 'operations'
              ? 'bg-white text-slate-900 shadow-xs'
              : 'text-slate-600 hover:text-slate-900'
          }`}
        >
          <FileSpreadsheet className="w-4 h-4 text-slate-600" />
          <span>{tr('سجل المصاريف', lang)}</span>
          <span className="bg-slate-200 text-slate-700 text-[10px] px-2 py-0.5 rounded-full font-mono">
            {expenseOperations.length}
          </span>
        </button>

        <button
          onClick={() => setActiveLedgerTab('charter')}
          className={`flex-1 flex items-center justify-center gap-2 py-2.5 px-4 rounded-xl text-xs sm:text-sm font-bold transition-all cursor-pointer whitespace-nowrap ${
            activeLedgerTab === 'charter'
              ? 'bg-white text-slate-900 shadow-xs'
              : 'text-slate-600 hover:text-slate-900'
          }`}
        >
          <ShieldCheck className="w-4 h-4 text-teal-600" />
          <span>{tr('ميثاق الشفافية والتدقيق', lang)}</span>
        </button>
      </div>

      {/* =========================================================================
          TAB 1: COMPREHENSIVE FINANCIAL CONTRIBUTIONS LEDGER (DEFAULT)
         ========================================================================= */}
      {activeLedgerTab === 'contributions' && (
        <TransparencyContributionsView
          contributions={unifiedContributions}
          lang={lang}
          onOpenReceipt={handleViewContributionReceipt}
          currency={assocCurrency.code}
        />
      )}

      {/* =========================================================================
          TAB 2: GENERAL FINANCIAL OPERATIONS & EXPENSES LEDGER
         ========================================================================= */}
      {activeLedgerTab === 'operations' && (
        <div className="space-y-4">
          {/* Operations Header & Search Bar */}
          <div className="bg-white p-4 sm:p-5 rounded-2xl border border-slate-200 shadow-xs space-y-3">
            <div className="flex flex-col md:flex-row items-stretch md:items-center justify-between gap-3">
              {/* Search Box */}
              <div className="flex-1 relative">
                <Search className="w-4 h-4 text-slate-400 absolute top-3.5 start-3 pointer-events-none" />
                <input
                  type="text"
                  value={searchTerm}
                  onChange={(e) => setSearchTerm(e.target.value)}
                  placeholder={tr('بحث في سجل المصاريف، رمز الوصل، أو البيان...', lang)}
                  className="w-full bg-slate-50 border border-slate-300 rounded-xl py-2.5 px-9 text-xs sm:text-sm focus:border-emerald-600 focus:bg-white outline-hidden transition-all text-slate-800"
                />
              </div>

              {/* Expenses Only Badge */}
              <div className="flex items-center p-1 bg-slate-100 rounded-xl self-start md:self-auto">
                <span className="px-3 py-1.5 rounded-lg text-xs font-bold bg-white text-rose-800 shadow-xs flex items-center gap-1.5">
                  <ArrowDownRight className="w-3.5 h-3.5 text-rose-600" />
                  <span>{t.filterExpenses} ({expenseOperations.length})</span>
                </span>
              </div>

              {/* Export CSV for Operations */}
              <button
                onClick={onExportCSV}
                className="flex items-center gap-1.5 px-3 py-2 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-700 text-xs font-bold transition-colors cursor-pointer self-start md:self-auto"
              >
                <Download className="w-3.5 h-3.5 text-emerald-700" />
                <span>{t.exportCSV}</span>
              </button>
            </div>
          </div>

          {/* Operations Ledger Table */}
          {filteredOperations.length > 0 ? (
            <div className="bg-white rounded-2xl border border-slate-200 shadow-xs overflow-hidden">
              <div className="overflow-x-auto">
                <table className="w-full text-start text-xs sm:text-sm">
                  <thead className="bg-slate-50 text-slate-600 font-bold border-b border-slate-200">
                    <tr>
                      <th className="py-3.5 px-4">{t.operationCode}</th>
                      <th className="py-3.5 px-4">{t.operationTitle}</th>
                      <th className="py-3.5 px-4">{t.operationType}</th>
                      <th className="py-3.5 px-4">{t.amount}</th>
                      <th className="py-3.5 px-4">{t.date}</th>
                      {canViewBalance && <th className="py-3.5 px-4">{t.balanceAfter}</th>}
                      <th className="py-3.5 px-4">{t.proofs}</th>
                      <th className="py-3.5 px-4 text-center">{tr('وصل / إجراء', lang)}</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {filteredOperations.map((op) => (
                      <tr key={op.id} className="hover:bg-slate-50/80 transition-colors">
                        {/* Code */}
                        <td className="py-3.5 px-4 font-mono font-bold text-slate-700 whitespace-nowrap">
                          {op.code}
                        </td>

                        {/* Title & Description */}
                        <td className="py-3.5 px-4">
                          <div>
                            <div className="font-bold text-slate-900 line-clamp-1">{op.title}</div>
                            {op.description && (
                              <div className="text-[11px] text-slate-500 line-clamp-1 mt-0.5">
                                {op.description}
                              </div>
                            )}
                            {op.memberName && (
                              <span className="text-[10px] text-emerald-800 bg-emerald-50 px-1.5 py-0.2 rounded mt-1 inline-block font-medium">
                                {tr('المنخرط:', lang)} {op.memberName}
                              </span>
                            )}
                          </div>
                        </td>

                        {/* Type Badge */}
                        <td className="py-3.5 px-4 whitespace-nowrap">
                          <div className="flex flex-col items-start gap-1">
                            <span
                              className={`inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[11px] font-bold ${
                                op.type === 'income'
                                  ? 'bg-emerald-100 text-emerald-900 border border-emerald-200'
                                  : 'bg-rose-100 text-rose-900 border border-rose-200'
                              }`}
                            >
                              {op.type === 'income' ? (
                                <>
                                  <ArrowUpRight className="w-3 h-3 text-emerald-700" />
                                  <span>{t.incomeType}</span>
                                </>
                              ) : (
                                <>
                                  <ArrowDownRight className="w-3 h-3 text-rose-700" />
                                  <span>{t.expenseType}</span>
                                </>
                              )}
                            </span>
                            {op.type === 'expense' && !isApprovedExpenseOperation(op) && (
                              <span className="text-[10px] font-bold px-2 py-0.5 rounded-full bg-amber-50 text-amber-800 border border-amber-200">
                                {tr('قيد المراجعة — مستبعد من الإجمالي', lang)}
                              </span>
                            )}
                          </div>
                        </td>

                        {/* Amount */}
                        <td className="py-3.5 px-4 whitespace-nowrap">
                          <span
                            className={`font-black font-mono text-sm sm:text-base ${
                              op.type === 'income'
                                ? 'text-emerald-700'
                                : isApprovedExpenseOperation(op)
                                ? 'text-rose-700'
                                : 'text-amber-700'
                            }`}
                          >
                            <SmartAmount
                              amount={op.amount}
                              baseCurrencyCode={assocCurrency.code}
                              lang={lang}
                              sign={op.type === 'income' ? '+' : '-'}
                              layout="stacked"
                            />
                          </span>
                        </td>

                        {/* Date */}
                        <td className="py-3.5 px-4 text-slate-600 whitespace-nowrap font-mono">
                          {op.date}
                        </td>

                        {/* Balance After */}
                        {canViewBalance && (
                          <td className="py-3.5 px-4 whitespace-nowrap">
                            <span className="font-bold text-slate-800 font-mono text-xs sm:text-sm bg-slate-100 px-2 py-0.5 rounded-md inline-block">
                              {op.balanceAfter !== undefined ? (
                                <SmartAmount
                                  amount={op.balanceAfter}
                                  baseCurrencyCode={assocCurrency.code}
                                  lang={lang}
                                />
                              ) : (
                                '---'
                              )}
                            </span>
                          </td>
                        )}

                        {/* Proof Media Preview Link */}
                        <td className="py-3.5 px-4 whitespace-nowrap">
                          {op.proofUrls && op.proofUrls.length > 0 ? (
                            <button
                              onClick={() =>
                                onOpenMediaModal({
                                  title: `${tr('وثيقة إثبات:', lang)} ${op.title}`,
                                  url: op.proofUrls![0],
                                  type: 'image',
                                  description: op.description,
                                })
                              }
                              className="flex items-center gap-1 text-xs font-bold text-emerald-700 hover:text-emerald-900 bg-emerald-50 hover:bg-emerald-100 px-2 py-1 rounded-lg border border-emerald-200/60 transition-colors cursor-pointer"
                            >
                              <ImageIcon className="w-3.5 h-3.5" />
                              <span>{t.viewProof}</span>
                            </button>
                          ) : op.videoUrl ? (
                            <button
                              onClick={() =>
                                onOpenMediaModal({
                                  title: op.title,
                                  url: op.videoUrl!,
                                  type: 'video',
                                  description: op.description,
                                })
                              }
                              className="flex items-center gap-1 text-xs font-bold text-rose-700 hover:text-rose-900 bg-rose-50 hover:bg-rose-100 px-2 py-1 rounded-lg border border-rose-200/60 transition-colors cursor-pointer"
                            >
                              <Play className="w-3.5 h-3.5" />
                              <span>{tr('فيديو', lang)}</span>
                            </button>
                          ) : (
                            <span className="text-slate-400 text-xs">{t.noProofAttached}</span>
                          )}
                        </td>

                        {/* Receipt & Action */}
                        <td className="py-3.5 px-4 whitespace-nowrap text-center">
                          <div className="flex items-center justify-center gap-1.5">
                            <button
                              onClick={() => onOpenReceiptModal(op)}
                              className="p-1.5 rounded-lg bg-slate-100 hover:bg-emerald-100 text-slate-600 hover:text-emerald-800 transition-colors cursor-pointer"
                              title={tr('معاينة وطباعة الوصل المعتمد', lang)}
                            >
                              <Receipt className="w-4 h-4" />
                            </button>

                            {role === 'admin' && canDelete && onDeleteOperation && (
                              <button
                                onClick={() => onDeleteOperation(op.id)}
                                className="p-1.5 rounded-lg bg-rose-50 hover:bg-rose-100 text-rose-600 transition-colors cursor-pointer"
                                title={t.delete}
                              >
                                <Trash2 className="w-4 h-4" />
                              </button>
                            )}
                          </div>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          ) : (
            <div className="bg-white p-12 rounded-2xl border border-slate-200 text-center space-y-3">
              <FileSpreadsheet className="w-12 h-12 text-slate-300 mx-auto" />
              <h4 className="font-bold text-slate-800">{tr('لا توجد مصاريف مسجلة مطابقة للبحث', lang)}</h4>
              <p className="text-xs text-slate-500">
                {tr('يمكنك تسجيل مصروف جديد أو تعديل عبارة البحث.', lang)}
              </p>
            </div>
          )}
        </div>
      )}

      {/* =========================================================================
          TAB 3: GOVERNANCE CHARTER & AUDIT POLICIES
         ========================================================================= */}
      {activeLedgerTab === 'charter' && (
        <div className="bg-white p-6 sm:p-8 rounded-3xl border border-slate-200 shadow-xs space-y-6">
          <div className="flex items-center gap-3 border-b border-slate-100 pb-4">
            <div className="p-3 rounded-2xl bg-teal-50 text-teal-800 border border-teal-200">
              <ShieldCheck className="w-6 h-6" />
            </div>
            <div>
              <h3 className="text-lg font-bold text-slate-900">
                {tr('ميثاق الشفافية الرقمية والحكامة المالية بالجمعية', lang)}
              </h3>
              <p className="text-xs text-slate-500">
                {tr('المرجعيات والمعايير المعتمدة في توثيق ونشر المعاملات المالية المباشرة', lang)}
              </p>
            </div>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
            <div className="p-5 rounded-2xl bg-slate-50 border border-slate-200 space-y-2">
              <div className="w-8 h-8 rounded-xl bg-emerald-100 text-emerald-800 flex items-center justify-center font-bold text-sm">
                1
              </div>
              <h4 className="text-sm font-bold text-slate-900">{tr('التوثيق اللحظي الإلزامي', lang)}</h4>
              <p className="text-xs text-slate-600 leading-relaxed">
                {tr('يتم قيد وتسجيل كافة التبرعات والمساهمات وواجبات الانخراط مباشرة وبشكل آلي في قاعدة بيانات Firebase المشفرة بمجرد تنفيذها أو اعتمادها من أمانة المال.', lang)}
              </p>
            </div>

            <div className="p-5 rounded-2xl bg-slate-50 border border-slate-200 space-y-2">
              <div className="w-8 h-8 rounded-xl bg-teal-100 text-teal-800 flex items-center justify-center font-bold text-sm">
                2
              </div>
              <h4 className="text-sm font-bold text-slate-900">{tr('احترام خصوصية المتبرعين', lang)}</h4>
              <p className="text-xs text-slate-600 leading-relaxed">
                {tr('يُحترم خيار المتبرع في إخفاء هويته العلنية، حيث يُسجل كـ "فاعل خير (معفى من الظهور العلني)" مع حفظ كافة الإثباتات والوصولات البنكية القانونية للتدقيق الرسمي.', lang)}
              </p>
            </div>

            <div className="p-5 rounded-2xl bg-slate-50 border border-slate-200 space-y-2">
              <div className="w-8 h-8 rounded-xl bg-amber-100 text-amber-800 flex items-center justify-center font-bold text-sm">
                3
              </div>
              <h4 className="text-sm font-bold text-slate-900">{tr('فصل المبالغ قيد التحقق', lang)}</h4>
              <p className="text-xs text-slate-600 leading-relaxed">
                {tr('لا تُضاف أي مساهمة إلى الرصيد المالي المعتمد أو إجمالي الأموال المحصلة إلا بعد التحقق النهائي من وصول التحويل البنكي أو السند المالي، لتفادي أي تضخيم غير واقعي للأرصدة.', lang)}
              </p>
            </div>
          </div>

          <div className="p-4 rounded-2xl bg-emerald-50/70 border border-emerald-200 text-xs text-emerald-900 flex items-center gap-3">
            <Sparkles className="w-5 h-5 text-emerald-700 flex-shrink-0" />
            <p className="leading-relaxed">
              {tr('تضمن الجمعية مطابقة جميع الأرقام والوصولات المعروضة في هذه البوابة مع كشوفات الحساب البنكي الرسمي وسجلات المنخرطين السنوية المعتمدة لدى السلطات المختصة.', lang)}
            </p>
          </div>
        </div>
      )}
    </div>
  );
};
