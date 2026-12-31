import React from 'react';
import { motion } from 'motion/react';
import { X, Printer, CheckCircle2, Clock, XCircle, Building2, Phone, Mail, FileCheck, Shield, QrCode, UserCheck } from 'lucide-react';
import { Member, FinancialOperation, AssociationSettings, Language, MemberCardSettings, MemberCardField, MemberContribution } from '../types';
import { translations } from '../translations';
import { initialMemberCardSettings } from '../initialData';
import { resolveEffectiveBankSettings, calculateFinancials } from '../storage';
import { calculateApprovedExpenses, UnifiedAssociationFinancials } from '../utils/transparencyUtils';
import { SmartAmount } from './SmartAmount';
import { resolveAssociationCurrency, getCurrencyLabel } from '../utils/currencyEngine';
import { tr } from '../i18n/tr';
import {
  getLocalizedAssociationName,
  getLocalizedAssociationTagline,
  getLocalizedText,
  formatLocalizedDate,
} from '../utils/languageEngine';
import {
  isPaidCompletedContribution,
  isPaidIncomeOperation,
  isApprovedExpenseOperation,
  resolveActualPaymentState,
} from '../utils/paymentStatus';

interface ReceiptModalProps {
  isOpen: boolean;
  onClose: () => void;
  type: 'member_card' | 'operation_receipt' | 'financial_statement';
  member?: Member;
  operation?: FinancialOperation;
  operations?: FinancialOperation[];
  members?: Member[];
  contributions?: MemberContribution[];
  settings: AssociationSettings;
  cardSettings?: MemberCardSettings;
  lang: Language;
  canViewBalance?: boolean;
  canPrintFinancialStatement?: boolean;
  unifiedFinancials?: UnifiedAssociationFinancials;
}

export const ReceiptModal: React.FC<ReceiptModalProps> = ({
  isOpen,
  onClose,
  type,
  member,
  operation,
  operations = [],
  members = [],
  contributions = [],
  settings,
  cardSettings = initialMemberCardSettings,
  lang,
  canViewBalance = false,
  canPrintFinancialStatement = false,
  unifiedFinancials,
}) => {
  const t = translations[lang] as any;
  const assocCurrency = resolveAssociationCurrency(settings);
  const currLabel = getCurrencyLabel(assocCurrency, lang);
  const assocName = getLocalizedAssociationName(settings, lang);
  const assocTagline = getLocalizedAssociationTagline(settings, lang);

  if (!isOpen) return null;
  if (type === 'financial_statement' && !canPrintFinancialStatement) return null;

  const handlePrint = () => {
    if (type === 'financial_statement' && !canPrintFinancialStatement) return;
    window.print();
  };

  const fallbackPaidIncomes = (operations || [])
    .filter((op) => isPaidIncomeOperation(op))
    .reduce((sum, op) => sum + Math.abs(Number(op.amount) || 0), 0);
  const fallbackExpenses = calculateApprovedExpenses(operations);
  const totalIncomes = unifiedFinancials ? unifiedFinancials.totalIncomes : fallbackPaidIncomes;
  const totalExpenses = unifiedFinancials ? unifiedFinancials.totalExpenses : fallbackExpenses.totalApprovedExpenses;
  const balance = unifiedFinancials ? unifiedFinancials.currentBalance : totalIncomes - totalExpenses;

  // Theme styling helpers
  const getThemeClasses = (theme?: string) => {
    switch (theme) {
      case 'navy':
        return {
          border: 'border-blue-900',
          accentBg: 'bg-blue-50/80',
          accentBorder: 'border-blue-200',
          badgeBg: 'bg-blue-200 text-blue-950',
          headerText: 'text-blue-900',
          primary: 'text-blue-800',
          avatarBg: 'bg-blue-800',
        };
      case 'slate':
        return {
          border: 'border-slate-800',
          accentBg: 'bg-slate-50',
          accentBorder: 'border-slate-300',
          badgeBg: 'bg-slate-200 text-slate-900',
          headerText: 'text-slate-900',
          primary: 'text-slate-800',
          avatarBg: 'bg-slate-800',
        };
      case 'gold':
        return {
          border: 'border-amber-700',
          accentBg: 'bg-amber-50/70',
          accentBorder: 'border-amber-200',
          badgeBg: 'bg-amber-200 text-amber-950',
          headerText: 'text-amber-900',
          primary: 'text-amber-800',
          avatarBg: 'bg-amber-800',
        };
      case 'rose':
        return {
          border: 'border-rose-700',
          accentBg: 'bg-rose-50/70',
          accentBorder: 'border-rose-200',
          badgeBg: 'bg-rose-200 text-rose-950',
          headerText: 'text-rose-900',
          primary: 'text-rose-800',
          avatarBg: 'bg-rose-700',
        };
      case 'indigo':
        return {
          border: 'border-indigo-800',
          accentBg: 'bg-indigo-50/70',
          accentBorder: 'border-indigo-200',
          badgeBg: 'bg-indigo-200 text-indigo-950',
          headerText: 'text-indigo-900',
          primary: 'text-indigo-800',
          avatarBg: 'bg-indigo-800',
        };
      case 'emerald':
      default:
        return {
          border: 'border-emerald-700',
          accentBg: 'bg-emerald-50/70',
          accentBorder: 'border-emerald-200',
          badgeBg: 'bg-emerald-200 text-emerald-950',
          headerText: 'text-emerald-800',
          primary: 'text-emerald-800',
          avatarBg: 'bg-emerald-700',
        };
    }
  };

  const themeStyle = getThemeClasses(cardSettings.cardTheme);

  // Helper to compute member's total completed & actually paid contributions
  const getMemberTotalPaidContributions = (m: Member) => {
    const memberContribsAll = contributions.filter(
      (c) =>
        c.memberId === m.id ||
        (c.memberCode && c.memberCode === m.memberCode) ||
        (c.memberName && c.memberName.trim().toLowerCase() === m.fullName.trim().toLowerCase())
    );
    const memberPaidContribs = memberContribsAll.filter((c) => isPaidCompletedContribution(c));

    if (memberPaidContribs.length > 0) {
      return memberPaidContribs.reduce((sum, c) => sum + (Number(c.amount) || 0), 0);
    }

    return 0;
  };

  // Field value resolver
  const resolveFieldValue = (field: MemberCardField, m: Member) => {
    if (field.type === 'static_text' && field.staticContentAr) {
      const localizedStatic = getLocalizedText(field as any, 'staticContent', lang);
      return localizedStatic === field.staticContentAr ? tr(field.staticContentAr, lang) : localizedStatic;
    }

    const key = field.key;
    if (key === 'fullName') return m.fullName;
    if (key === 'memberCode') return m.memberCode;
    if (key === 'phone') return m.phone;
    if (key === 'email') return m.email || tr('غير مسجل', lang);
    if (key === 'cin') return m.cin || '---';
    if (key === 'joinDate') return m.joinDate;
    if (key === 'renewalDate') return m.renewalDate;
    if (key === 'annualFee') {
      const totalPaid = getMemberTotalPaidContributions(m);
      return `${totalPaid.toLocaleString()} ${currLabel}`;
    }
    if (key === 'status') return m.status === 'active' ? (t.statusActive || tr('نشط ومؤدى', lang)) : (t.statusPending || tr('قيد التجديد', lang));
    if (key === 'membershipPaymentMethod' || key === 'paymentMethod') {
      const p = m.membershipPaymentMethod || 'bank_transfer';
      return p === 'bank_transfer'
        ? tr('الحساب البنكي (تحويل)', lang)
        : p === 'cash'
        ? tr('نقدًا', lang)
        : p === 'check'
        ? tr('شيك بنكي', lang)
        : p;
    }
    if (key === 'transparencyPledge') {
      if (field.staticContentAr) {
        const localizedStatic = getLocalizedText(field as any, 'staticContent', lang);
        return localizedStatic === field.staticContentAr ? tr(field.staticContentAr, lang) : localizedStatic;
      }
      if (t.transparencyPledge && lang !== 'ar') return t.transparencyPledge;
      return tr('تعهد الشفافية المالي الرسمي للجمعية ({assoc})', lang, { assoc: assocName });
    }

    if (m.customFields && m.customFields[key] !== undefined) {
      return String(m.customFields[key]);
    }

    if (field.staticContentAr) {
      const localizedStatic = getLocalizedText(field as any, 'staticContent', lang);
      return localizedStatic === field.staticContentAr ? tr(field.staticContentAr, lang) : localizedStatic;
    }
    return '---';
  };

  const activeCardFields = cardSettings.fields || initialMemberCardSettings.fields;

  return (
    <div dir={lang === 'ar' ? 'rtl' : 'ltr'} className="fixed inset-0 z-50 flex items-center justify-center p-3 sm:p-6 bg-slate-950/80 backdrop-blur-xs overflow-y-auto">
      <motion.div
        initial={{ opacity: 0, scale: 0.95 }}
        animate={{ opacity: 1, scale: 1 }}
        exit={{ opacity: 0, scale: 0.95 }}
        className="bg-white rounded-2xl border border-slate-200 shadow-2xl w-full max-w-2xl overflow-hidden my-auto"
      >
        {/* Modal Controls (Not printed) */}
        <div className="flex items-center justify-between p-4 bg-slate-900 text-white print:hidden">
          <div className="flex items-center gap-2">
            <Shield className="w-5 h-5 text-emerald-400" />
            <h3 className="font-bold text-sm sm:text-base">
              {type === 'member_card' && (
                lang === 'ar'
                  ? (cardSettings.titleAr || tr('وصل وبطاقة انخراط رسمية', lang))
                  : lang === 'fr'
                  ? (cardSettings.titleFr || tr('وصل وبطاقة انخراط رسمية', lang))
                  : lang === 'en'
                  ? ((cardSettings as any).titleEn || tr('وصل وبطاقة انخراط رسمية', lang))
                  : tr(cardSettings.titleAr || 'وصل وبطاقة انخراط رسمية', lang)
              )}
              {type === 'operation_receipt' && tr('وصل معاملة مالية معتمد', lang)}
              {type === 'financial_statement' && tr('الكشف المالي والتقرير العام', lang)}
            </h3>
          </div>
          <div className="flex items-center gap-2">
            <button
              onClick={handlePrint}
              className="flex items-center gap-1.5 px-3.5 py-1.5 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white font-bold text-xs sm:text-sm transition-colors shadow-xs"
            >
              <Printer className="w-4 h-4" />
              <span>{t.print || tr('طباعة', lang)}</span>
            </button>
            <button
              onClick={onClose}
              className="p-1.5 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-300 hover:text-white transition-colors"
            >
              <X className="w-5 h-5" />
            </button>
          </div>
        </div>

        {/* Printable Document Body */}
        <div dir={lang === 'ar' ? 'rtl' : 'ltr'} className="p-6 sm:p-8 bg-white text-slate-900 printable-area font-sans">
          {/* Header of the Official Document */}
          <div className={`border-b-2 ${type === 'member_card' ? themeStyle.border : 'border-emerald-700'} pb-4 mb-6 flex flex-col sm:flex-row items-center justify-between gap-4`}>
            <div className="flex items-center gap-3 text-center sm:text-start">
              {cardSettings.showLogo && settings.logoUrl && (
                <div className="w-14 h-14 rounded-xl border border-slate-200 p-1 flex items-center justify-center overflow-hidden flex-shrink-0 bg-white">
                  <img src={settings.logoUrl} alt={assocName} className="w-full h-full object-contain" />
                </div>
              )}
              <div>
                {cardSettings.showHeaderKingdom && (
                  <span className={`text-xs font-bold uppercase tracking-widest ${type === 'member_card' ? themeStyle.headerText : 'text-emerald-800'}`}>
                    {lang === 'ar'
                      ? (cardSettings.subtitleAr || 'المملكة المغربية • ROYAUME DU MAROC')
                      : tr(cardSettings.subtitleAr || 'المملكة المغربية • ROYAUME DU MAROC', lang)}
                  </span>
                )}
                <h1 className="text-2xl font-extrabold text-slate-900 mt-0.5">{assocName}</h1>
                {(settings.nameFr || settings.nameEn) && (
                  <p className="text-xs text-slate-600">
                    {[settings.nameFr, settings.nameEn].filter(Boolean).join(' | ')}
                  </p>
                )}
                <p className="text-xs font-medium text-emerald-700 mt-0.5">{assocTagline}</p>
              </div>
            </div>
            {cardSettings.showLicenseInfo && (
              <div className="text-center sm:text-end text-xs text-slate-600 bg-slate-50 p-3 rounded-xl border border-slate-200">
                <p className="font-semibold text-slate-800">{tr('وصل ترخيص:', lang)} {settings.licenseNumber}</p>
                <p>{tr('سنة التأسيس:', lang)} {settings.foundingYear}</p>
                <p>{tr('تاريخ الإصدار:', lang)} {formatLocalizedDate(new Date(), lang)}</p>
              </div>
            )}
          </div>

          {/* Type 1: Member Card / Subscription Receipt (DYNAMIC CUSTOMIZED) */}
          {type === 'member_card' && member && (
            <div className="space-y-6">
              {/* Hero Section */}
              {activeCardFields.some((f) => f.section === 'hero' && f.enabled) && (
                <div className={`${themeStyle.accentBg} border ${themeStyle.accentBorder} rounded-2xl p-5 relative overflow-hidden`}>
                  <div className="flex flex-col sm:flex-row items-center gap-5">
                    {/* Photo / Avatar */}
                    {activeCardFields.find((f) => f.key === 'avatarUrl' && f.enabled) && (
                      <div className={`w-20 h-20 rounded-2xl ${themeStyle.avatarBg} text-white flex items-center justify-center font-bold text-2xl shadow-md overflow-hidden flex-shrink-0`}>
                        {member.avatarUrl ? (
                          <img src={member.avatarUrl} alt={member.fullName} className="w-full h-full object-cover" />
                        ) : (
                          member.fullName.charAt(0)
                        )}
                      </div>
                    )}
                    
                    <div className="flex-1 text-center sm:text-start">
                      {/* Status Badge */}
                      {activeCardFields.find((f) => f.key === 'status' && f.enabled) && (
                        <span className={`inline-block px-2.5 py-0.5 rounded-full text-xs font-bold ${themeStyle.badgeBg} mb-1`}>
                          {resolveFieldValue(activeCardFields.find((f) => f.key === 'status')!, member)}
                        </span>
                      )}

                      {/* Full Name */}
                      {activeCardFields.find((f) => f.key === 'fullName' && f.enabled) && (
                        <h2 className="text-xl font-black text-slate-900">{member.fullName}</h2>
                      )}

                      {/* Member Code & CIN */}
                      <div className="text-xs font-mono text-slate-600 mt-0.5 flex flex-wrap items-center gap-2 justify-center sm:justify-start">
                        {activeCardFields.find((f) => f.key === 'memberCode' && f.enabled) && (
                          <span>{tr('رقم العضوية:', lang)} {member.memberCode}</span>
                        )}
                        {activeCardFields.find((f) => f.key === 'cin' && f.enabled) && (
                          <span>| {tr('بطاقة الهوية:', lang)} {member.cin || '---'}</span>
                        )}
                      </div>
                    </div>

                    {/* Annual Fee Box */}
                    {activeCardFields.find((f) => f.key === 'annualFee' && f.enabled) && (
                      <div className="text-center sm:text-end bg-white p-3 rounded-xl border border-slate-200 shadow-xs">
                        <span className="text-xs text-slate-500 block">
                          {(() => {
                            const f = activeCardFields.find((item) => item.key === 'annualFee');
                            if (!f) return tr('مبلغ الإشتراك والمساهمات', lang);
                            if (lang === 'ar') return f.labelAr || tr('مبلغ الإشتراك والمساهمات', lang);
                            if (lang === 'fr') return f.labelFr || tr(f.labelAr || 'مبلغ الإشتراك والمساهمات', lang);
                            if (lang === 'en') return f.labelEn || tr(f.labelAr || 'مبلغ الإشتراك والمساهمات', lang);
                            return tr(f.labelAr || 'مبلغ الإشتراك والمساهمات', lang);
                          })()}
                        </span>
                        <SmartAmount
                          amount={getMemberTotalPaidContributions(member)}
                          baseCurrencyCode={assocCurrency.code}
                          lang={lang}
                          layout="stacked"
                          primaryClassName={`text-xl font-extrabold ${themeStyle.primary} font-mono`}
                          secondaryClassName="text-[10px] text-slate-500 font-semibold block"
                        />
                      </div>
                    )}
                  </div>
                </div>
              )}

              {/* Main Information Grid */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 text-xs sm:text-sm">
                {activeCardFields
                  .filter((f) => f.section === 'body_grid' && f.enabled)
                  .sort((a, b) => a.order - b.order)
                  .map((field) => (
                    <div
                      key={field.id}
                      className={`p-3.5 bg-slate-50 rounded-xl border border-slate-200 ${
                        field.gridWidth === 'full' ? 'sm:col-span-2' : ''
                      }`}
                    >
                      <span className="text-slate-500 block text-xs mb-1 font-medium">
                        {lang === 'ar' ? field.labelAr : lang === 'fr' ? (field.labelFr || tr(field.labelAr, lang)) : lang === 'en' ? (field.labelEn || tr(field.labelAr, lang)) : tr(field.labelAr, lang)}:
                      </span>
                      <span className="font-semibold text-slate-800">
                        {resolveFieldValue(field, member)}
                      </span>
                    </div>
                  ))}
              </div>

              {/* Member Contributions Ledger */}
              {(() => {
                const memberContribs = contributions
                  .filter((c) => c.memberId === member.id || (c.memberName && c.memberName.trim().toLowerCase() === member.fullName.trim().toLowerCase()))
                  .sort((a, b) => new Date(b.createdAt || b.date).getTime() - new Date(a.createdAt || a.date).getTime());

                const getCatLabel = (cat: string) => {
                  switch (cat) {
                    case 'membership_fee': return tr('تجديد / واجب الانخراط السنوي', lang);
                    case 'donation': return tr('تبرع ومساهمة مالية', lang);
                    case 'project_support':
                    case 'initiative_proposal':
                      return tr('اقترح عمل مبادرة خاصة بمساهمتي', lang);
                    case 'initiative_idea':
                      return tr('اقتراح مبادرة', lang);
                    case 'charity_zakat':
                    case 'other':
                    default:
                      return tr('صدقة، زكاة', lang);
                  }
                };

                return (
                  <div className="space-y-2.5 pt-2">
                    <div className="flex items-center justify-between border-b border-slate-200 pb-1.5">
                      <span className={`text-xs font-bold ${themeStyle.headerText} flex items-center gap-1.5`}>
                        <FileCheck className="w-4 h-4" />
                        <span>{tr('سجل المساهمات والاشتراكات المسجلة:', lang)}</span>
                      </span>
                      <span className="text-[11px] font-mono font-bold text-slate-500">
                        {memberContribs.length > 0 ? `${memberContribs.length} ${tr('مساهمات مسجلة', lang)}` : tr('مساهمة الانخراط التأسيسي', lang)}
                      </span>
                    </div>

                    {memberContribs.length > 0 ? (
                      <div className="overflow-hidden rounded-xl border border-slate-200 bg-slate-50/50">
                        <table className="w-full text-xs text-start">
                          <thead className="bg-slate-100/80 text-slate-600 font-bold border-b border-slate-200 text-[11px]">
                            <tr>
                              <th className="py-2 px-3">{tr('نوع المساهمة', lang)}</th>
                              <th className="py-2 px-3">{tr('تاريخ المساهمة', lang)}</th>
                              <th className="py-2 px-3">{tr('المبلغ', lang)}</th>
                              <th className="py-2 px-3 text-center">{tr('الحالة', lang)}</th>
                            </tr>
                          </thead>
                          <tbody className="divide-y divide-slate-200/60 bg-white">
                            {memberContribs.slice(0, 6).map((c) => (
                              <tr key={c.id}>
                                <td className="py-2 px-3 font-medium text-slate-800">
                                  {getCatLabel(c.category)}
                                  <span className="block text-[10px] text-slate-500">
                                    {tr('طريقة الأداء:', lang)}{' '}
                                    {c.paymentMethod === 'bank_transfer'
                                      ? tr('الحساب البنكي', lang)
                                      : c.paymentMethod === 'cash'
                                      ? tr('نقدًا', lang)
                                      : c.paymentMethod === 'check'
                                      ? tr('شيك بنكي', lang)
                                      : c.paymentMethod}
                                    {c.notes && ` • ${c.notes}`}
                                  </span>
                                </td>
                                <td className="py-2 px-3 font-mono text-slate-600 whitespace-nowrap">
                                  {c.date}
                                </td>
                                <td className="py-2 px-3 font-mono font-bold whitespace-nowrap">
                                  {(() => {
                                    const rowState = resolveActualPaymentState(c);
                                    const isRowNeg = rowState === 'unpaid' || rowState === 'rejected';
                                    return (
                                      <SmartAmount
                                        amount={Math.abs(Number(c.amount) || 0)}
                                        baseCurrencyCode={assocCurrency.code}
                                        lang={lang}
                                        sign={isRowNeg ? '-' : '+'}
                                        layout="stacked"
                                        primaryClassName={`font-mono font-bold ${
                                          rowState === 'completed'
                                            ? 'text-emerald-800'
                                            : isRowNeg
                                            ? 'text-rose-700'
                                            : 'text-amber-700'
                                        }`}
                                        secondaryClassName="text-[10px] text-slate-500 font-semibold block"
                                      />
                                    );
                                  })()}
                                </td>
                                <td className="py-2 px-3 text-center whitespace-nowrap">
                                  {(() => {
                                    const actualState = resolveActualPaymentState(c);
                                    return (
                                      <span className={`inline-block px-2 py-0.5 rounded-full text-[10px] font-bold ${
                                        actualState === 'completed'
                                          ? 'bg-emerald-100 text-emerald-800'
                                          : actualState === 'unpaid' || actualState === 'rejected'
                                          ? 'bg-rose-100 text-rose-800'
                                          : 'bg-amber-100 text-amber-800'
                                      }`}>
                                        {actualState === 'completed'
                                          ? tr('مكتملة وموثقة', lang)
                                          : actualState === 'unpaid'
                                          ? tr('لم يتم الدفع', lang)
                                          : actualState === 'rejected'
                                          ? tr('ملغاة', lang)
                                          : tr('قيد المعالجة', lang)}
                                      </span>
                                    );
                                  })()}
                                </td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    ) : (
                      <div className="p-3 bg-slate-50 rounded-xl border border-slate-200 text-xs text-slate-600 flex items-center justify-between">
                        <span>{tr('مبلغ الإشتراك والمساهمات:', lang)}</span>
                        <span className="font-mono font-bold text-emerald-800">{getMemberTotalPaidContributions(member).toLocaleString()} {currLabel} ({tr('تاريخ الانضمام:', lang)} {member.joinDate})</span>
                      </div>
                    )}
                  </div>
                );
              })()}

              {/* Notice / Transparency Section */}
              {activeCardFields
                .filter((f) => f.section === 'notice' && f.enabled)
                .map((field) => (
                  <div
                    key={field.id}
                    className={`p-4 ${themeStyle.accentBg} rounded-xl border ${themeStyle.accentBorder} text-xs text-slate-700`}
                  >
                    <p className={`font-semibold ${themeStyle.headerText} mb-1 flex items-center gap-1.5`}>
                      <Shield className="w-4 h-4" />
                      <span>{lang === 'ar' ? field.labelAr : lang === 'fr' ? (field.labelFr || tr(field.labelAr, lang)) : lang === 'en' ? (field.labelEn || tr(field.labelAr, lang)) : tr(field.labelAr, lang)}:</span>
                    </p>
                    <p>{resolveFieldValue(field, member)}</p>
                  </div>
                ))}
            </div>
          )}

          {/* Type 2: Operation Receipt */}
          {type === 'operation_receipt' && operation && (() => {
            const isIncome = operation.type === 'income';
            const opActualState = isIncome
              ? resolveActualPaymentState(operation as any)
              : isApprovedExpenseOperation(operation)
              ? 'completed'
              : 'pending';
            const isCompletedPaid = isIncome && opActualState === 'completed';
            const isPendingOp = opActualState === 'pending';
            const isUnpaidOrRejectedIncome = isIncome && (opActualState === 'unpaid' || opActualState === 'rejected');

            return (
              <div className="space-y-6">
                <div className={`p-5 rounded-2xl border ${
                  !isIncome || isUnpaidOrRejectedIncome
                    ? 'bg-rose-50/70 border-rose-200'
                    : isPendingOp
                    ? 'bg-amber-50/70 border-amber-200'
                    : 'bg-emerald-50/70 border-emerald-200'
                }`}>
                  <div className="flex justify-between items-center mb-3 gap-2 flex-wrap">
                    <span className="text-xs font-mono text-slate-600">{tr('رقم الوصل:', lang)} {operation.code}</span>
                    <div className="flex items-center gap-2">
                      <span className={`text-xs font-bold px-2.5 py-1 rounded-full ${
                        !isIncome || isUnpaidOrRejectedIncome
                          ? 'bg-rose-200 text-rose-900'
                          : isPendingOp
                          ? 'bg-amber-200 text-amber-900'
                          : 'bg-emerald-200 text-emerald-900'
                      }`}>
                        {isIncome
                          ? isCompletedPaid
                            ? (t.incomeType || tr('مدخول معتمد', lang))
                            : opActualState === 'rejected'
                            ? tr('ملغاة', lang)
                            : opActualState === 'unpaid'
                            ? tr('لم يتم الدفع', lang)
                            : tr('في انتظار الدفع/التحقق', lang)
                          : (t.expenseType || tr('مصروف', lang))}
                      </span>
                    </div>
                  </div>
                  <h2 className="text-xl font-black text-slate-900">{getLocalizedText(operation, 'title', lang)}</h2>
                  <p className="text-xs text-slate-600 mt-1">{getLocalizedText(operation, 'description', lang)}</p>
                  <div className="mt-4 pt-3 border-t border-slate-200/80 flex items-center justify-between">
                    <span className="text-sm text-slate-600">
                      {isCompletedPaid || !isIncome ? tr('المبلغ المالي المؤدى:', lang) : tr('المبلغ المسجل بالطلب:', lang)}
                    </span>
                    <SmartAmount
                      amount={Math.abs(Number(operation.amount) || 0)}
                      baseCurrencyCode={assocCurrency.code}
                      lang={lang}
                      sign={isIncome && !isUnpaidOrRejectedIncome ? '+' : '-'}
                      layout="stacked"
                      primaryClassName={`text-2xl font-black font-mono ${
                        !isIncome || isUnpaidOrRejectedIncome
                          ? 'text-rose-700'
                          : isPendingOp
                          ? 'text-amber-700'
                          : 'text-emerald-700'
                      }`}
                      secondaryClassName="text-xs text-slate-500 font-semibold block text-end"
                    />
                  </div>
                </div>

                <div className="grid grid-cols-2 gap-4 text-xs sm:text-sm">
                  <div className="p-3.5 bg-slate-50 rounded-xl border border-slate-200">
                    <span className="text-slate-500 block text-xs mb-1">{tr('تاريخ المعاملة:', lang)}</span>
                    <span className="font-semibold text-slate-800">{operation.date}</span>
                  </div>
                  {canViewBalance && (
                    <div className="p-3.5 bg-slate-50 rounded-xl border border-slate-200">
                      <span className="text-slate-500 block text-xs mb-1">{tr('الرصيد بعد المعاملة:', lang)}</span>
                      {operation.balanceAfter !== undefined && (!isIncome || isCompletedPaid) ? (
                        <SmartAmount
                          amount={operation.balanceAfter}
                          baseCurrencyCode={assocCurrency.code}
                          lang={lang}
                          layout="stacked"
                          primaryClassName="font-semibold text-slate-800 font-mono"
                          secondaryClassName="text-[10px] text-slate-500 font-semibold block"
                        />
                      ) : (
                        <span className="font-semibold text-slate-500 font-mono">
                          {isIncome && !isCompletedPaid ? tr('غير محتسب في الرصيد', lang) : `--- ${currLabel}`}
                        </span>
                      )}
                    </div>
                  )}
                  <div className="p-3.5 bg-slate-50 rounded-xl border border-slate-200">
                    <span className="text-slate-500 block text-xs mb-1">{tr('المسؤول عن التسجيل:', lang)}</span>
                    <span className="font-semibold text-slate-800">{operation.addedBy}</span>
                  </div>
                  <div className={`p-3.5 bg-slate-50 rounded-xl border border-slate-200 ${!canViewBalance ? 'col-span-2' : ''}`}>
                    <span className="text-slate-500 block text-xs mb-1">{tr('حالة التوثيق:', lang)}</span>
                    {isPendingOp ? (
                      <span className="font-semibold text-amber-700 flex items-center gap-1">
                        <Clock className="w-4 h-4 flex-shrink-0" /> {tr('قيد المراجعة والتحقق — غير محتسب في الرصيد', lang)}
                      </span>
                    ) : isUnpaidOrRejectedIncome ? (
                      <span className="font-semibold text-rose-700 flex items-center gap-1">
                        <XCircle className="w-4 h-4 flex-shrink-0" /> {tr('لم يتم التحصيل — مستبعد من الرصيد', lang)}
                      </span>
                    ) : (
                      <span className="font-semibold text-emerald-700 flex items-center gap-1">
                        <CheckCircle2 className="w-4 h-4 flex-shrink-0" /> {tr('موثق ومطابق للسجلات', lang)}
                      </span>
                    )}
                  </div>
                </div>
              </div>
            );
          })()}

          {/* Type 3: Comprehensive Financial Statement */}
          {type === 'financial_statement' && (
            <div className="space-y-6">
              <div className="text-center bg-slate-50 p-4 rounded-xl border border-slate-200">
                <h2 className="text-lg font-bold text-slate-900">{tr('الكشف المالي والبيان التراكمي للجمعية', lang)}</h2>
                <p className="text-xs text-slate-500">{tr('سجل الشفافية المالية وتوزيع الاعتمادات', lang)}</p>
              </div>

              {/* Stats Summary */}
              <div className={`grid ${canViewBalance ? 'grid-cols-3' : 'grid-cols-2'} gap-3 text-center`}>
                <div className="p-3 rounded-xl bg-emerald-50 border border-emerald-200">
                  <span className="text-xs text-emerald-800 block font-medium">{tr('مجموع المداخيل', lang)}</span>
                  <SmartAmount
                    amount={totalIncomes}
                    baseCurrencyCode={assocCurrency.code}
                    lang={lang}
                    sign="+"
                    layout="stacked"
                    primaryClassName="text-lg font-black text-emerald-900 font-mono"
                    secondaryClassName="text-[10px] text-emerald-700 font-semibold block"
                  />
                </div>
                <div className="p-3 rounded-xl bg-rose-50 border border-rose-200">
                  <span className="text-xs text-rose-800 block font-medium">{tr('مجموع المصاريف', lang)}</span>
                  <SmartAmount
                    amount={totalExpenses}
                    baseCurrencyCode={assocCurrency.code}
                    lang={lang}
                    sign="-"
                    layout="stacked"
                    primaryClassName="text-lg font-black text-rose-900 font-mono"
                    secondaryClassName="text-[10px] text-rose-700 font-semibold block"
                  />
                </div>
                {canViewBalance && (
                  <div className="p-3 rounded-xl bg-sky-50 border border-sky-200">
                    <span className="text-xs text-sky-800 block font-medium">{tr('الرصيد الصافي المتبقي', lang)}</span>
                    <SmartAmount
                      amount={balance}
                      baseCurrencyCode={assocCurrency.code}
                      lang={lang}
                      layout="stacked"
                      primaryClassName="text-lg font-black text-sky-900 font-mono"
                      secondaryClassName="text-[10px] text-sky-700 font-semibold block"
                    />
                  </div>
                )}
              </div>

              {/* Transactions Mini-table */}
              <div className="border border-slate-200 rounded-xl overflow-hidden text-xs">
                <table className="w-full text-start">
                  <thead className="bg-slate-100 text-slate-700 font-semibold border-b border-slate-200">
                    <tr>
                      <th className="p-2">{tr('التاريخ', lang)}</th>
                      <th className="p-2">{tr('البيان', lang)}</th>
                      <th className="p-2">{tr('النوع', lang)}</th>
                      <th className="p-2">{tr('المبلغ', lang)}</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-200">
                    {operations
                      .filter((op) => (op.type === 'income' ? isPaidIncomeOperation(op) : isApprovedExpenseOperation(op)))
                      .map((op) => (
                      <tr key={op.id} className="hover:bg-slate-50">
                        <td className="p-2 text-slate-600 whitespace-nowrap">{op.date}</td>
                        <td className="p-2 font-medium text-slate-800">{getLocalizedText(op, 'title', lang)}</td>
                        <td className="p-2">
                          <span className={`px-2 py-0.5 rounded text-[11px] font-bold ${
                            op.type === 'income' ? 'bg-emerald-100 text-emerald-800' : 'bg-rose-100 text-rose-800'
                          }`}>
                            {op.type === 'income' ? tr('مدخول', lang) : tr('مصروف', lang)}
                          </span>
                        </td>
                        <td className="p-2 font-mono font-bold whitespace-nowrap">
                          <SmartAmount
                            amount={op.amount}
                            baseCurrencyCode={assocCurrency.code}
                            lang={lang}
                            sign={op.type === 'income' ? '+' : '-'}
                            layout="stacked"
                            primaryClassName="font-mono font-bold"
                            secondaryClassName="text-[10px] text-slate-500 font-semibold block"
                          />
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          {/* Footer & Official Signatures */}
          <div className="mt-8 pt-6 border-t border-slate-300 flex flex-col sm:flex-row justify-between items-end gap-6 text-xs text-slate-600">
            {cardSettings.showFooterBank && (
              <div className="space-y-1 w-full sm:w-auto">
                <p className="flex items-center gap-1">
                  <Building2 className="w-3.5 h-3.5 text-slate-500" />
                  <span>{settings.address}</span>
                </p>
                <p className="flex items-center gap-1 font-mono">
                  <Phone className="w-3.5 h-3.5 text-slate-500" />
                  <span>
                    {tr('الهاتف:', lang)} {settings.phone}
                    {settings.whatsapp && settings.whatsapp !== settings.phone
                      ? ` | ${tr('واتساب:', lang)} ${settings.whatsapp}`
                      : settings.whatsapp
                      ? ` (${tr('واتساب:', lang)} ${settings.whatsapp})`
                      : ''}
                  </span>
                </p>
                <p className="font-mono text-slate-500">
                  RIB: {resolveEffectiveBankSettings(settings).ribBank}
                  {resolveEffectiveBankSettings(settings).ibanBank
                    ? ` | IBAN: ${resolveEffectiveBankSettings(settings).ibanBank}`
                    : ''}{' '}
                  ({resolveEffectiveBankSettings(settings).bankName})
                </p>
              </div>
            )}

            <div className="flex items-center gap-4 w-full sm:w-auto justify-between sm:justify-end">
              {/* QR Code */}
              {type === 'member_card' && member && activeCardFields.find((f) => f.key === 'qrCode' && f.enabled) && (
                <div className="p-2 bg-white rounded-xl border border-slate-200 shadow-xs text-center flex flex-col items-center">
                  <div className="w-14 h-14 bg-slate-900 text-white rounded-lg flex items-center justify-center p-1 font-mono text-[9px] text-center">
                    <QrCode className="w-10 h-10 text-white" />
                  </div>
                  <span className="text-[9px] font-mono text-slate-500 mt-1">
                    {member.memberCode}
                  </span>
                </div>
              )}

              {/* Stamp & Official Signature Section */}
              {activeCardFields.find((f) => f.key === 'stamp' && f.enabled) && (cardSettings.showStamp || cardSettings.showSignature) && (
                <div className="relative border border-dashed border-slate-300 rounded-xl p-3 bg-white/80 min-w-[220px] max-w-[340px] text-center shadow-2xs print:border-slate-400">
                  <div className="flex items-center justify-center gap-4 min-h-[68px]">
                    {/* Official Stamp (Independent Setting) */}
                    {cardSettings.showStamp && (
                      <div className="flex flex-col items-center justify-center">
                        {cardSettings.stampImageUrl ? (
                          <img
                            src={cardSettings.stampImageUrl}
                            alt={tr('الخاتم الرسمي', lang)}
                            className="w-16 h-16 object-contain drop-shadow-xs print:w-16 print:h-16"
                            referrerPolicy="no-referrer"
                          />
                        ) : (
                          <div className="w-16 h-16 rounded-full border-2 border-dashed border-blue-600/70 flex items-center justify-center text-[9px] font-bold text-blue-700 text-center p-1">
                            {lang === 'ar'
                              ? (cardSettings.stampTitleAr || 'الخاتم الرسمي')
                              : tr(cardSettings.stampTitleAr || 'الخاتم الرسمي', lang)}
                          </div>
                        )}
                        <span className="text-[10px] font-bold text-slate-700 mt-1 block">
                          {lang === 'ar'
                            ? (cardSettings.stampTitleAr || 'خاتم إدارة الجمعية')
                            : tr(cardSettings.stampTitleAr || 'خاتم إدارة الجمعية', lang)}
                        </span>
                      </div>
                    )}

                    {/* Official Signature (Independent Setting) */}
                    {cardSettings.showSignature && (
                      <div className="flex flex-col items-center justify-center">
                        {cardSettings.signatureImageUrl ? (
                          <img
                            src={cardSettings.signatureImageUrl}
                            alt={tr('التوقيع الرسمي للجمعية', lang)}
                            className="h-14 max-w-[140px] object-contain drop-shadow-xs print:h-14"
                            referrerPolicy="no-referrer"
                          />
                        ) : (
                          <div className="h-14 w-28 border-b-2 border-dashed border-slate-400 flex items-end justify-center pb-1">
                            <span className="text-[9px] text-slate-400">{tr('مكان التوقيع', lang)}</span>
                          </div>
                        )}
                        <span className="text-[10px] font-bold text-slate-700 mt-1 block">
                          {lang === 'ar'
                            ? (cardSettings.signatureTitleAr || 'توقيع رئيس الجمعية')
                            : tr(cardSettings.signatureTitleAr || 'توقيع رئيس الجمعية', lang)}
                        </span>
                      </div>
                    )}
                  </div>
                  <div className="text-[9px] text-slate-400 mt-1 pt-1 border-t border-slate-200/60 font-medium">
                    {tr('وثيقة إلكترونية رسمية صادرة من المنصة', lang)}
                  </div>
                </div>
              )}
            </div>
          </div>
        </div>
      </motion.div>
    </div>
  );
};

