import React, { useState, useRef } from 'react';
import { motion, AnimatePresence } from 'motion/react';
import confetti from 'canvas-confetti';
import { 
  User, 
  Phone, 
  Mail, 
  CreditCard, 
  Calendar, 
  ShieldCheck, 
  KeyRound, 
  Lock, 
  Eye, 
  EyeOff, 
  Save, 
  Camera, 
  Trash2, 
  LogOut, 
  FileText, 
  Award, 
  CheckCircle2, 
  AlertCircle, 
  Vote, 
  Clock, 
  Coins, 
  Receipt,
  Sparkles,
  Smartphone,
  FolderOpen,
  PlusCircle,
  PenTool,
  Check,
  ArrowRight,
  TrendingUp,
  Download,
  Printer,
  Building2,
  Copy,
  Landmark
} from 'lucide-react';
import { Member, Language, FinancialOperation, Poll, PollVote, MemberContribution, ContributionCategory, PaymentMethodType, ContributionStatus, AssociationSettings } from '../types';
import { translations } from '../translations';
import { hashPasswordWithSalt, generateSalt, verifyMemberPassword } from '../security';
import { BackToHomeButton } from './BackToHomeButton';
import { getStoredDonationPresets, getStoredSettings, resolveEffectiveBankSettings } from '../storage';
import { ensurePermanentImageUrl } from '../api/imageApi';
import { SmartAmount } from './SmartAmount';
import {
  formatCurrencyValue,
  getCurrencyFullName,
  getCurrencyLabel,
  resolveAssociationCurrency,
} from '../utils/currencyEngine';
import { useCurrency } from '../context/CurrencyContext';
import { tr } from '../i18n/tr';
import { formatLocalizedDate, getLocalizedAssociationName, getLocalizedText, SUPPORTED_LANGUAGES } from '../utils/languageEngine';
import {
  isPaidCompletedContribution,
  isPaidIncomeOperation,
  resolveActualPaymentState,
} from '../utils/paymentStatus';
import { optimizeImageFileToWebPDataUrl } from '../utils/webpImageOptimizer';

interface MyAccountSectionProps {
  member: Member;
  allOperations: FinancialOperation[];
  contributions?: MemberContribution[];
  settings?: AssociationSettings;
  polls: Poll[];
  lang: Language;
  onUpdateProfile: (updatedData: Partial<Member>) => Promise<{ success: boolean; message: string }> | void;
  onChangePassword: (currentPass: string, newPass: string) => Promise<{ success: boolean; message: string }>;
  onAddContribution?: (contribution: Omit<MemberContribution, 'id' | 'createdAt'>) => Promise<{ success: boolean; message: string; contribution?: MemberContribution }>;
  onLogout: () => void;
  onPrintMemberCard: (member: Member) => void;
  onVote: (pollId: string, vote: PollVote) => void;
  onOpenReceiptModal?: (op: FinancialOperation) => void;
  setActiveTab: (tab: string) => void;
}

/**
 * Image compression utility for direct phone gallery upload
 */
const compressAvatar = (file: File, maxWidth = 480, maxHeight = 480, quality = 0.85): Promise<string> => {
  if (!file.type.startsWith('image/')) {
    return Promise.reject(new Error('الملف المختار ليس صورة صالحة'));
  }
  return optimizeImageFileToWebPDataUrl(file, {
    category: 'avatars',
    maxWidth,
    maxHeight,
    initialQuality: quality,
    fileName: file.name,
  });
};

export const MyAccountSection: React.FC<MyAccountSectionProps> = ({
  member,
  allOperations,
  contributions = [],
  settings,
  polls,
  lang,
  onUpdateProfile,
  onChangePassword,
  onAddContribution,
  onLogout,
  onPrintMemberCard,
  onVote,
  onOpenReceiptModal,
  setActiveTab,
}) => {
  const t = translations[lang] as any;
  const isRtl = lang === 'ar';
  const fileInputRef = useRef<HTMLInputElement>(null);
  const resolvedAssociationSettings = settings || getStoredSettings();
  const assocCurrency = resolveAssociationCurrency(resolvedAssociationSettings);
  const assocCurrLabel = getCurrencyLabel(assocCurrency, lang);
  const assocCurrencyName = getCurrencyFullName(assocCurrency, lang);
  const { visitorCurrency, convertFromTo } = useCurrency();
  const effectiveBank = resolveEffectiveBankSettings(resolvedAssociationSettings);
  const [copiedContributionRib, setCopiedContributionRib] = useState(false);
  const [copiedContributionIban, setCopiedContributionIban] = useState(false);

  const handleCopyContributionRib = () => {
    navigator.clipboard.writeText(effectiveBank.ribBank.replace(/\s+/g, ''));
    setCopiedContributionRib(true);
    setTimeout(() => setCopiedContributionRib(false), 2500);
  };

  const handleCopyContributionIban = () => {
    if (!effectiveBank.ibanBank) return;
    navigator.clipboard.writeText(effectiveBank.ibanBank.replace(/\s+/g, ''));
    setCopiedContributionIban(true);
    setTimeout(() => setCopiedContributionIban(false), 2500);
  };

  // New Contribution State
  const [selectedPreset, setSelectedPreset] = useState<number | 'other'>(1000);
  const [customAmount, setCustomAmount] = useState<string>('');
  const [contributionCategory, setContributionCategory] = useState<ContributionCategory>('membership_fee');
  const [paymentMethod, setPaymentMethod] = useState<PaymentMethodType>('bank_transfer');
  const [notes, setNotes] = useState<string>('');
  const [contributionMessage, setContributionMessage] = useState<{ type: 'success' | 'error'; text: string } | null>(null);
  const [isSubmittingContribution, setIsSubmittingContribution] = useState(false);

  // All Contributions Ledger Controls
  const [showContributionsHistory, setShowContributionsHistory] = useState<boolean>(false);
  const [ledgerSearchQuery, setLedgerSearchQuery] = useState<string>('');
  const [ledgerCategoryFilter, setLedgerCategoryFilter] = useState<string>('all');
  const [ledgerStatusFilter, setLedgerStatusFilter] = useState<string>('all');

  // Profile Form State
  const [fullName, setFullName] = useState(member.fullName || '');
  const [phone, setPhone] = useState(member.phone || '');
  const [email, setEmail] = useState(member.email || '');
  const [cin, setCin] = useState(member.cin || '');
  const [avatarUrl, setAvatarUrl] = useState(member.avatarUrl || '');
  const [profileMessage, setProfileMessage] = useState<{ type: 'success' | 'error'; text: string } | null>(null);
  const [isSavingProfile, setIsSavingProfile] = useState(false);

  // Password Form State
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [showCurrentPass, setShowCurrentPass] = useState(false);
  const [showNewPass, setShowNewPass] = useState(false);
  const [passwordMessage, setPasswordMessage] = useState<{ type: 'success' | 'error'; text: string } | null>(null);
  const [isChangingPassword, setIsChangingPassword] = useState(false);

  // Filter operations and contributions related to this member
  const memberOperations = allOperations.filter(
    (op) => op.memberId === member.id || (op.memberName && op.memberName.trim().toLowerCase() === member.fullName.trim().toLowerCase())
  );
  
  const memberContributionsList = contributions.filter(
    (c) => c.memberId === member.id || (c.memberName && c.memberName.trim().toLowerCase() === member.fullName.trim().toLowerCase())
  );

  // Sort contributions from newest to oldest automatically
  const sortedMemberContributions = [...memberContributionsList].sort(
    (a, b) => new Date(b.createdAt || b.date).getTime() - new Date(a.createdAt || a.date).getTime()
  );

  // Filtered list for the ledger section
  const filteredMemberContributions = sortedMemberContributions.filter((c) => {
    const matchesCat = ledgerCategoryFilter === 'all' || 
      (ledgerCategoryFilter === 'membership_fee' && (c.category === 'membership_fee' || (c.category as string) === 'annual_renewal')) ||
      (ledgerCategoryFilter === 'donation' && (c.category === 'donation' || (c.category as string) === 'donation_support')) ||
      (ledgerCategoryFilter === 'project_support' && (c.category === 'project_support' || (c.category as string) === 'initiative_proposal' || (c.category as string) === 'initiative_with_contribution')) ||
      (ledgerCategoryFilter === 'charity_zakat' && (c.category === 'charity_zakat' || c.category === 'other')) ||
      (ledgerCategoryFilter === 'initiative_idea' && (c.category as string) === 'initiative_idea');

    const matchesStatus =
      ledgerStatusFilter === 'all' ||
      c.status === ledgerStatusFilter ||
      ((ledgerStatusFilter === 'approved' || ledgerStatusFilter === 'unpaid') &&
        (c.status === 'approved' || c.status === 'unpaid'));

    const query = ledgerSearchQuery.trim().toLowerCase();
    const matchesSearch = !query || 
      (c.notes && c.notes.toLowerCase().includes(query)) ||
      (c.id && c.id.toLowerCase().includes(query)) ||
      (c.date && c.date.toLowerCase().includes(query)) ||
      (c.amount && c.amount.toString().includes(query)) ||
      (c.financialOperationId && c.financialOperationId.toLowerCase().includes(query));

    return matchesCat && matchesStatus && matchesSearch;
  });

  const completedMemberContributions = memberContributionsList.filter((c) =>
    isPaidCompletedContribution(c)
  );
  const totalContributionsAmount = completedMemberContributions.reduce((sum, c) => sum + (Number(c.amount) || 0), 0);
  const totalMemberPayments = memberOperations
    .filter((op) => isPaidIncomeOperation(op))
    .reduce((sum, op) => sum + (Number(op.amount) || 0), 0);
  const effectivePaidFee =
    totalContributionsAmount > 0
      ? totalContributionsAmount
      : memberContributionsList.length === 0
      ? totalMemberPayments
      : 0;

  // Category resolver helper
  const getCategoryDetails = (cat: string) => {
    switch (cat) {
      case 'membership_fee':
      case 'annual_renewal':
        return { 
          label: t.catAnnualRenewal || 'تجديد الانخراط السنوي', 
          badgeClass: 'bg-blue-50 text-blue-700 border-blue-200', 
          dotClass: 'bg-blue-500' 
        };
      case 'donation':
      case 'donation_support':
        return { 
          label: t.catDonationSupport || 'تبرع ومساهمة مالية', 
          badgeClass: 'bg-emerald-50 text-emerald-700 border-emerald-200', 
          dotClass: 'bg-emerald-500' 
        };
      case 'project_support':
      case 'initiative_proposal':
      case 'initiative_with_contribution':
        return { 
          label: t.catInitiativeWithContribution || 'اقترح عمل مبادرة خاصة بمساهمتي', 
          badgeClass: 'bg-teal-50 text-teal-700 border-teal-200', 
          dotClass: 'bg-teal-500' 
        };
      case 'charity_zakat':
      case 'other':
        return { 
          label: t.catCharityAndZakat || 'صدقة، زكاة', 
          badgeClass: 'bg-purple-50 text-purple-700 border-purple-200', 
          dotClass: 'bg-purple-500' 
        };
      case 'initiative_idea':
        return { 
          label: t.catInitiativeIdea || 'اقتراح مبادرة', 
          badgeClass: 'bg-amber-50 text-amber-700 border-amber-200', 
          dotClass: 'bg-amber-500' 
        };
      default:
        return { 
          label: cat || tr('مساهمة أخرى', lang), 
          badgeClass: 'bg-slate-50 text-slate-700 border-slate-200', 
          dotClass: 'bg-slate-500' 
        };
    }
  };

  // Active Polls
  const activePolls = polls.filter((p) => p.status === 'active' && p.isVisibleInApp);

  // Effective selected amount calculation
  const effectiveAmount = selectedPreset === 'other' 
    ? (Number(customAmount) > 0 ? Number(customAmount) : 0)
    : selectedPreset;

  // Handle Add Contribution Submit
  const handleAddContributionSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setContributionMessage(null);

    const amount = selectedPreset === 'other' ? Number(customAmount) : selectedPreset;

    if (!amount || isNaN(amount) || amount <= 0) {
      setContributionMessage({
        type: 'error',
        text: t.invalidAmountError || 'يرجى إدخال مبلغ صحيح ورقمي أكبر من 0.'
      });
      return;
    }

    setIsSubmittingContribution(true);

    try {
      if (onAddContribution) {
        const now = new Date();
        const localeCode = SUPPORTED_LANGUAGES[lang]?.locale || 'ar-MA';
        const res = await onAddContribution({
          memberId: member.id,
          memberCode: member.memberCode,
          memberName: member.fullName,
          amount: Number(amount),
          date: now.toISOString().slice(0, 10),
          time: now.toLocaleTimeString(localeCode, { hour: '2-digit', minute: '2-digit', second: '2-digit' }),
          status: 'pending',
          isPaid: false,
          paymentStatus: 'pending',
          category: contributionCategory,
          paymentMethod: paymentMethod,
          notes: notes.trim() || undefined,
        });

        if (res.success) {
          try {
            confetti({
              particleCount: 85,
              spread: 70,
              origin: { y: 0.6 }
            });
          } catch (e) {}

          setContributionMessage({
            type: 'success',
            text:
              res.message ||
              tr('تم استلام مساهمتك بحالة قيد المراجعة والتحقق، ولن تُضاف للرصيد المعتمد إلا بعد تأكيد الدفع.', lang),
          });

          if (selectedPreset === 'other') {
            setCustomAmount('');
          }
          setNotes('');
        } else {
          setContributionMessage({
            type: 'error',
            text: res.message || tr('حدث خطأ أثناء حفظ المساهمة.', lang)
          });
        }
      }
    } catch (err: any) {
      setContributionMessage({
        type: 'error',
        text: err?.message || tr('تعذر تسجيل المساهمة حالياً.', lang)
      });
    } finally {
      setIsSubmittingContribution(false);
    }
  };

  // Handle Photo Upload
  const handlePhotoSelect = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;

    try {
      const compressed = await compressAvatar(file);
      const permanentAvatarUrl = await ensurePermanentImageUrl(compressed, `member_avatar_${member.id}`);
      setAvatarUrl(permanentAvatarUrl);
      const res = await onUpdateProfile({ avatarUrl: permanentAvatarUrl });
      if (res && res.success === false) {
        setProfileMessage({ type: 'error', text: res.message || tr('تعذر حفظ الصورة الشخصية في قاعدة البيانات.', lang) });
      } else {
        setProfileMessage({ type: 'success', text: tr('تم تحديث وحفظ الصورة الشخصية بشكل دائم ونشرها تلقائياً بنجاح!', lang) });
      }
    } catch (err: any) {
      setProfileMessage({ type: 'error', text: tr(err.message || 'فشل تحميل الصورة', lang) });
    }
  };

  // Handle Profile Update
  const handleSaveProfile = async (e: React.FormEvent) => {
    e.preventDefault();
    setProfileMessage(null);

    if (!fullName.trim()) {
      setProfileMessage({ type: 'error', text: tr('الاسم الكامل مطلوب ولا يمكن تركه فارغًا.', lang) });
      return;
    }

    if (!phone.trim()) {
      setProfileMessage({ type: 'error', text: tr('رقم الهاتف مطلوب.', lang) });
      return;
    }

    setIsSavingProfile(true);

    try {
      const res = await onUpdateProfile({
        fullName: fullName.trim(),
        phone: phone.trim(),
        email: email.trim() || undefined,
        cin: cin.trim() || undefined,
        avatarUrl: avatarUrl || undefined,
      });

      if (res && res.success === false) {
        setProfileMessage({ type: 'error', text: res.message || tr('تعذر حفظ التعديلات في قاعدة البيانات.', lang) });
      } else {
        setProfileMessage({ type: 'success', text: t.profileUpdatedSuccess || tr('تم حفظ وتحديث بيانات حسابك ونشرها تلقائياً بنجاح!', lang) });
      }
    } catch (err: any) {
      setProfileMessage({ type: 'error', text: err?.message || tr('حدث خطأ أثناء حفظ البيانات.', lang) });
    } finally {
      setIsSavingProfile(false);
    }
  };

  // Handle Password Change
  const handleChangePasswordSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setPasswordMessage(null);

    if (!currentPassword) {
      setPasswordMessage({ type: 'error', text: tr('يرجى إدخال كلمة المرور الحالية.', lang) });
      return;
    }

    if (!newPassword || newPassword.length < 6) {
      setPasswordMessage({ type: 'error', text: t.passwordTooShort || tr('يجب أن تتكون كلمة المرور الجديدة من 6 أحرف أو أرقام على الأقل.', lang) });
      return;
    }

    if (newPassword !== confirmPassword) {
      setPasswordMessage({ type: 'error', text: t.passwordsDoNotMatch || tr('كلمة المرور الجديدة وتأكيدها غير متطابقين.', lang) });
      return;
    }

    setIsChangingPassword(true);

    try {
      const result = await onChangePassword(currentPassword, newPassword);
      if (result.success) {
        setPasswordMessage({ type: 'success', text: result.message });
        setCurrentPassword('');
        setNewPassword('');
        setConfirmPassword('');
      } else {
        setPasswordMessage({ type: 'error', text: result.message });
      }
    } catch (err: any) {
      setPasswordMessage({ type: 'error', text: err?.message || tr('حدث خطأ أثناء تغيير كلمة المرور.', lang) });
    } finally {
      setIsChangingPassword(false);
    }
  };

  return (
    <div className="space-y-8 animate-fadeIn" dir={isRtl ? 'rtl' : 'ltr'}>
      {/* Return to Home Button */}
      <BackToHomeButton
        onBack={() => setActiveTab('home')}
        lang={lang}
        currentPageTitle={t.myAccount || 'حسابي'}
        id="back-to-home-from-my-account"
      />

      {/* Top Banner & Header Card */}
      <div className="bg-gradient-to-br from-slate-900 via-emerald-950 to-slate-900 text-white rounded-3xl p-6 sm:p-8 shadow-xl border border-emerald-900/40 relative overflow-hidden">
        {/* Background decorative elements */}
        <div className="absolute top-0 right-0 w-96 h-96 bg-emerald-500/10 rounded-full blur-3xl pointer-events-none" />
        <div className="absolute bottom-0 left-0 w-64 h-64 bg-teal-500/10 rounded-full blur-2xl pointer-events-none" />

        <div className="relative z-10 flex flex-col md:flex-row md:items-center justify-between gap-6">
          <div className="flex items-start sm:items-center gap-4 sm:gap-6">
            {/* Avatar with Camera button */}
            <div className="relative flex-shrink-0">
              <div className="w-20 h-20 sm:w-24 sm:h-24 rounded-2xl bg-gradient-to-br from-emerald-600 to-teal-700 p-1 shadow-lg ring-4 ring-white/10 overflow-hidden flex items-center justify-center">
                {avatarUrl ? (
                  <img src={avatarUrl} alt={member.fullName} className="w-full h-full object-cover rounded-xl" />
                ) : (
                  <div className="w-full h-full rounded-xl bg-slate-800 flex items-center justify-center text-2xl font-black text-emerald-400">
                    {member.fullName.charAt(0)}
                  </div>
                )}
              </div>

              {/* Photo change badge */}
              <button
                type="button"
                onClick={() => fileInputRef.current?.click()}
                className="absolute -bottom-2 -end-2 bg-emerald-600 hover:bg-emerald-500 text-white p-2 rounded-xl shadow-md border-2 border-slate-900 transition-transform active:scale-95"
                title={tr('تغيير الصورة من الهاتف أو الجهاز', lang)}
              >
                <Camera className="w-4 h-4" />
              </button>
              <input
                ref={fileInputRef}
                type="file"
                accept="image/*"
                onChange={handlePhotoSelect}
                className="hidden"
              />
            </div>

            {/* Member Details */}
            <div className="space-y-1.5">
              <div className="flex flex-wrap items-center gap-2">
                <span className="bg-emerald-500/20 text-emerald-300 border border-emerald-500/30 text-[11px] font-bold px-2.5 py-0.5 rounded-full">
                  {member.memberCode}
                </span>
                <span className="bg-emerald-600 text-white text-[11px] font-bold px-2.5 py-0.5 rounded-full flex items-center gap-1">
                  <ShieldCheck className="w-3.5 h-3.5" />
                  <span>{t.accountActive || tr('حساب مفعل ونشط 🟢', lang)}</span>
                </span>
              </div>

              <h2 className="text-xl sm:text-2xl font-black tracking-tight text-white">
                {member.fullName}
              </h2>

              <p className="text-xs sm:text-sm text-slate-300 flex items-center gap-4">
                <span className="flex items-center gap-1.5">
                  <Phone className="w-3.5 h-3.5 text-emerald-400" />
                  <span dir="ltr">{member.phone}</span>
                </span>
                {member.cin && (
                  <span className="flex items-center gap-1.5">
                    <CreditCard className="w-3.5 h-3.5 text-teal-400" />
                    <span>{member.cin}</span>
                  </span>
                )}
              </p>
            </div>
          </div>

          {/* Quick Actions */}
          <div className="flex flex-wrap items-center gap-3 pt-4 md:pt-0 border-t border-slate-800 md:border-0">
            <button
              onClick={() => onPrintMemberCard(member)}
              className="py-2.5 px-4 rounded-xl bg-white/10 hover:bg-white/20 text-white font-bold text-xs sm:text-sm flex items-center gap-2 transition border border-white/10"
            >
              <FileText className="w-4 h-4 text-emerald-400" />
              <span>{t.printMemberCard || tr('بطاقة المنخرط / الوصل', lang)}</span>
            </button>

            <button
              onClick={onLogout}
              className="py-2.5 px-4 rounded-xl bg-rose-500/20 hover:bg-rose-500/30 text-rose-300 font-bold text-xs sm:text-sm flex items-center gap-2 transition border border-rose-500/30"
            >
              <LogOut className="w-4 h-4" />
              <span>{t.logoutMember || tr('تسجيل الخروج', lang)}</span>
            </button>
          </div>
        </div>

        {/* Quick Membership Stats Row */}
        <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-3 mt-6 pt-6 border-t border-slate-800/80">
          <div className="bg-slate-800/50 p-3 rounded-xl border border-slate-700/50">
            <span className="text-[11px] text-slate-400 block">{t.joinDate || tr('تاريخ الانخراط', lang)}</span>
            <span className="font-bold text-sm text-white">{formatLocalizedDate(member.joinDate, lang)}</span>
          </div>
          <div className="bg-slate-800/50 p-3 rounded-xl border border-slate-700/50">
            <span className="text-[11px] text-slate-400 block">{tr('مبلغ الإشتراك والمساهمات', lang)}</span>
            <span className="font-bold text-sm text-emerald-400">
              <SmartAmount
                amount={effectivePaidFee}
                baseCurrencyCode={assocCurrency.code}
                lang={lang}
                layout="stacked"
                equivalentClassName="text-[10px] font-semibold text-emerald-200/80 mt-0.5"
              />
            </span>
          </div>
          <div className="bg-slate-800/50 p-3 rounded-xl border border-slate-700/50">
            <span className="text-[11px] text-slate-400 block">{tr('طريقة أداء الانخراط', lang)}</span>
            <span className="font-bold text-sm text-cyan-300">
              {member.membershipPaymentMethod === 'bank_transfer'
                ? tr('الحساب البنكي', lang)
                : member.membershipPaymentMethod === 'cash'
                ? tr('نقدًا', lang)
                : member.membershipPaymentMethod === 'check'
                ? tr('شيك بنكي', lang)
                : tr('الحساب البنكي', lang)}
            </span>
          </div>
          <div className="bg-slate-800/50 p-3 rounded-xl border border-slate-700/50">
            <span className="text-[11px] text-slate-400 block">{t.renewalDate || tr('تاريخ التجديد', lang)}</span>
            <span className="font-bold text-sm text-amber-300">{formatLocalizedDate(member.renewalDate, lang)}</span>
          </div>
          <div className="bg-slate-800/50 p-3 rounded-xl border border-slate-700/50">
            <span className="text-[11px] text-slate-400 block">{tr('إجمالي المساهمات والاشتراكات', lang)}</span>
            <span className="font-bold text-sm text-teal-300">
              <SmartAmount
                amount={totalContributionsAmount > 0 ? totalContributionsAmount : totalMemberPayments}
                baseCurrencyCode={assocCurrency.code}
                lang={lang}
                layout="stacked"
                equivalentClassName="text-[10px] font-semibold text-teal-200/80 mt-0.5"
              />
            </span>
          </div>
        </div>
      </div>

      {/* NEW SECTION: Add new contribution */}
      <div className="bg-white rounded-3xl p-6 sm:p-8 shadow-sm border border-emerald-200/90 relative overflow-hidden space-y-6">
        <div className="absolute top-0 right-0 left-0 h-1.5 bg-gradient-to-r from-emerald-500 via-teal-500 to-emerald-600" />

        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 border-b border-slate-100 pb-5">
          <div className="flex items-start sm:items-center gap-3.5">
            <div className="w-12 h-12 rounded-2xl bg-gradient-to-br from-emerald-600 to-teal-700 text-white flex items-center justify-center font-bold shadow-md shadow-emerald-700/10 flex-shrink-0">
              <Coins className="w-6 h-6" />
            </div>
            <div>
              <div className="flex items-center gap-2">
                <h3 className="font-black text-slate-900 text-lg sm:text-xl">
                  {t.addNewContributionSectionTitle || tr('إضافة مساهمة جديدة (انخراط جديد)', lang)}
                </h3>
                <span className="bg-emerald-100 text-emerald-800 text-[10px] font-extrabold px-2.5 py-0.5 rounded-full">
                  {tr('خدمة فورية', lang)}
                </span>
              </div>
              <p className="text-xs sm:text-sm text-slate-500 mt-0.5">
                {t.addNewContributionSectionDesc || tr('سجل مساهمة مالية أو تجديد انخراط سنوي جديد لحسابك بشكل فوري وموثق', lang)}
              </p>
            </div>
          </div>

          {memberContributionsList.length > 0 && (
            <button
              type="button"
              onClick={() => setShowContributionsHistory(!showContributionsHistory)}
              className="py-2 px-3.5 rounded-xl border border-slate-200 bg-slate-50 hover:bg-emerald-50 hover:border-emerald-200 text-slate-700 hover:text-emerald-800 text-xs font-bold flex items-center gap-2 transition"
            >
              <Clock className="w-4 h-4 text-emerald-600" />
              <span>
                {showContributionsHistory ? tr('إخفاء الأرشيف', lang) : `${tr('سجل مساهماتي', lang)} (${memberContributionsList.length})`}
              </span>
            </button>
          )}
        </div>

        {/* Success or Error Feedback Banner */}
        {contributionMessage && (
          <div
            className={`p-4 sm:p-5 rounded-2xl text-xs sm:text-sm border flex items-start sm:items-center justify-between gap-3 animate-fadeIn ${
              contributionMessage.type === 'success'
                ? 'bg-emerald-50 border-emerald-200 text-emerald-900'
                : 'bg-rose-50 border-rose-200 text-rose-900'
            }`}
          >
            <div className="flex items-center gap-3">
              {contributionMessage.type === 'success' ? (
                <div className="w-9 h-9 rounded-xl bg-emerald-600 text-white flex items-center justify-center flex-shrink-0">
                  <CheckCircle2 className="w-5 h-5" />
                </div>
              ) : (
                <div className="w-9 h-9 rounded-xl bg-rose-600 text-white flex items-center justify-center flex-shrink-0">
                  <AlertCircle className="w-5 h-5" />
                </div>
              )}
              <div>
                <h4 className="font-black text-sm">
                  {contributionMessage.type === 'success' ? tr('تمت العملية بنجاح', lang) : tr('تنبيه في الإدخال', lang)}
                </h4>
                <p className="font-medium text-xs mt-0.5">{contributionMessage.text}</p>
              </div>
            </div>

            {contributionMessage.type === 'success' && (
              <button
                type="button"
                onClick={() => onPrintMemberCard(member)}
                className="py-2 px-3 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold flex items-center gap-1.5 transition flex-shrink-0"
              >
                <Printer className="w-3.5 h-3.5" />
                <span>{tr('طباعة الوصل', lang)}</span>
              </button>
            )}
          </div>
        )}

        {/* Main Contribution Form */}
        <form onSubmit={handleAddContributionSubmit} className="space-y-6">
          {/* 1. Preset Amounts Selection Grid */}
          <div className="space-y-2.5">
            <div className="flex items-center justify-between">
              <label className="block text-xs font-black text-slate-800">
                {t.presetAmountsLabel || tr('اختر مبلغ المساهمة المقترح:', lang)} <span className="text-rose-500">*</span>
              </label>
              <span className="text-[11px] text-slate-500">
                {tr('انقر على المبلغ المطلوب أو اختر «مبلغ آخر»', lang)}
              </span>
            </div>

            <div className="grid grid-cols-3 sm:grid-cols-4 md:grid-cols-6 lg:grid-cols-9 gap-2">
              {getStoredDonationPresets().map((amount) => {
                const isSelected = selectedPreset === amount;
                const showConverted = visitorCurrency.code !== assocCurrency.code;
                const converted = showConverted
                  ? convertFromTo(amount, assocCurrency.code, visitorCurrency.code)
                  : 0;
                return (
                  <button
                    key={amount}
                    type="button"
                    onClick={() => setSelectedPreset(amount)}
                    className={`py-3 px-2 rounded-xl text-center transition-all duration-200 border flex flex-col items-center justify-center gap-0.5 ${
                      isSelected
                        ? 'bg-emerald-600 text-white border-emerald-600 shadow-md ring-2 ring-emerald-400/40 scale-[1.02]'
                        : 'bg-slate-50 hover:bg-emerald-50/70 text-slate-800 border-slate-200 hover:border-emerald-300'
                    }`}
                  >
                    <span className="font-mono font-black text-sm sm:text-base leading-tight">
                      {amount.toLocaleString()}
                    </span>
                    <span className={`text-[10px] font-bold ${isSelected ? 'text-emerald-100' : 'text-slate-500'}`}>
                      {assocCurrLabel}
                    </span>
                    {showConverted && (
                      <span className={`text-[9px] font-semibold ${isSelected ? 'text-emerald-100/90' : 'text-slate-400'}`}>
                        ≈ {formatCurrencyValue(converted, visitorCurrency.code, lang)}
                      </span>
                    )}
                  </button>
                );
              })}

              {/* "Other Amount" Button */}
              <button
                type="button"
                onClick={() => setSelectedPreset('other')}
                className={`py-3 px-2 rounded-xl text-center transition-all duration-200 border-2 flex flex-col items-center justify-center gap-0.5 ${
                  selectedPreset === 'other'
                    ? 'bg-teal-700 text-white border-teal-700 shadow-md ring-2 ring-teal-400/40 scale-[1.02]'
                    : 'bg-slate-50 hover:bg-teal-50/60 text-slate-800 border-dashed border-slate-300 hover:border-teal-400'
                }`}
              >
                <PenTool className="w-4 h-4 mb-0.5" />
                <span className="font-bold text-xs leading-tight">
                  {t.otherAmountOption || 'مبلغ آخر'}
                </span>
                <span className={`text-[9px] ${selectedPreset === 'other' ? 'text-teal-100' : 'text-slate-500'}`}>
                  {tr('يدوي', lang)}
                </span>
              </button>
            </div>
          </div>

          {/* 2. Custom Amount Input */}
          {selectedPreset === 'other' && (
            <motion.div
              initial={{ opacity: 0, y: -8 }}
              animate={{ opacity: 1, y: 0 }}
              className="bg-teal-50/70 p-4 sm:p-5 rounded-2xl border border-teal-200 space-y-2"
            >
              <label className="block text-xs font-bold text-teal-950">
                {tr('أدخل المبلغ المخصص', lang)} ({assocCurrencyName}) <span className="text-rose-500">*</span>
              </label>
              <div className="relative">
                <input
                  type="number"
                  required
                  min="1"
                  step="any"
                  value={customAmount}
                  onChange={(e) => setCustomAmount(e.target.value)}
                  placeholder={t.customAmountPlaceholder || tr('مثال: 750 أو 12000', lang)}
                  className="w-full ps-10 pe-16 py-3 rounded-xl border border-teal-300 focus:border-teal-600 focus:ring-2 focus:ring-teal-200 text-base font-mono font-black outline-none bg-white text-slate-900"
                  autoFocus
                />
                <Coins className="w-4 h-4 text-teal-600 absolute start-3.5 top-1/2 -translate-y-1/2" />
                <span className="absolute end-4 top-1/2 -translate-y-1/2 text-xs font-black text-teal-700">
                  {assocCurrLabel}
                </span>
              </div>
              {effectiveAmount > 0 && visitorCurrency.code !== assocCurrency.code && (
                <p className="text-xs font-bold text-teal-800">
                  {tr('المقابل التقريبي بعملة بلدك:', lang)} ≈ {formatCurrencyValue(convertFromTo(effectiveAmount, assocCurrency.code, visitorCurrency.code), visitorCurrency.code, lang)}
                </p>
              )}
              <p className="text-[11px] text-teal-800">
                {tr('* يرجى إدخال قيمة رقمية وموجبة فقط.', lang)}
              </p>
            </motion.div>
          )}

          {/* 3. Category, Payment Method & Notes Grid */}
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
            {/* Contribution Category */}
            <div className="space-y-1.5">
              <label className="block text-xs font-bold text-slate-700">
                {t.contributionCategoryLabel || tr('تحديد نوع المساهمة', lang)} <span className="text-rose-500">*</span>
              </label>
              <select
                value={contributionCategory}
                onChange={(e) => setContributionCategory(e.target.value as ContributionCategory)}
                className="w-full px-3.5 py-3 rounded-xl border border-slate-300 focus:border-emerald-500 focus:ring-2 focus:ring-emerald-200 text-xs sm:text-sm outline-none transition bg-slate-50/50 focus:bg-white text-slate-900 font-semibold"
              >
                <option value="membership_fee">{t.catAnnualRenewal || tr('تجديد الانخراط السنوي', lang)}</option>
                <option value="donation">{t.catDonationSupport || tr('تبرع ومساهمة مالية', lang)}</option>
                <option value="project_support">{t.catInitiativeWithContribution || tr('اقترح عمل مبادرة خاصة بمساهمتي', lang)}</option>
                <option value="other">{t.catCharityAndZakat || tr('صدقة، زكاة', lang)}</option>
                <option value="initiative_idea">{t.catInitiativeIdea || tr('اقتراح مبادرة', lang)}</option>
              </select>
            </div>

            {/* Payment / Transfer Method */}
            <div className="space-y-1.5">
              <label className="block text-xs font-bold text-slate-700">
                {t.paymentMethodLabel || tr('طريقة التحويل أو الدفع', lang)} <span className="text-rose-500">*</span>
              </label>
              <select
                value={paymentMethod}
                onChange={(e) => setPaymentMethod(e.target.value as PaymentMethodType)}
                className="w-full px-3.5 py-3 rounded-xl border border-slate-300 focus:border-emerald-500 focus:ring-2 focus:ring-emerald-200 text-xs sm:text-sm outline-none transition bg-slate-50/50 focus:bg-white text-slate-900"
              >
                <option value="bank_transfer">{t.methodBankTransfer || tr('تحويل بنكي مباشر (RIB)', lang)}</option>
                <option value="cash">{t.methodCash || tr('دفع نقدي مباشر مع وصل', lang)}</option>
                <option value="check">{t.methodCheck || tr('شيك بنكي', lang)}</option>
                <option value="online">{t.methodOnline || tr('تطبيق بنكي / دفع إلكتروني', lang)}</option>
                <option value="other">{t.methodOther || tr('طريقة أخرى', lang)}</option>
              </select>
            </div>

            {/* Additional Notes */}
            <div className="space-y-1.5 sm:col-span-2 lg:col-span-1">
              <label className="block text-xs font-bold text-slate-700">
                {t.contributionNotesLabel || tr('ملاحظات أو بيان إضافي (اختياري)', lang)}
              </label>
              <input
                type="text"
                value={notes}
                onChange={(e) => setNotes(e.target.value)}
                placeholder={t.contributionNotesPlaceholder || tr('مثال: مساهمة خاصة بالموسم الحالي...', lang)}
                className="w-full px-3.5 py-3 rounded-xl border border-slate-300 focus:border-emerald-500 focus:ring-2 focus:ring-emerald-200 text-xs sm:text-sm outline-none transition bg-slate-50/50 focus:bg-white text-slate-900"
              />
            </div>
          </div>

          {/* 3.5 Official Association Bank Account Box */}
          {paymentMethod === 'bank_transfer' && (
            <div className="p-4 sm:p-5 rounded-2xl bg-emerald-50/70 border border-emerald-200 space-y-3">
              <div className="flex items-center gap-2 text-emerald-900 font-bold text-xs sm:text-sm">
                <Landmark className="w-4 h-4 text-emerald-700 flex-shrink-0" />
                <span>{tr('الحساب البنكي الرسمي للجمعية', lang)} ({effectiveBank.bankName})</span>
              </div>

              <div className="space-y-1.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-[11px] font-bold text-slate-700">{tr('رقم الحساب البنكي (RIB):', lang)}</span>
                  <button
                    type="button"
                    onClick={handleCopyContributionRib}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-white hover:bg-emerald-100 text-emerald-800 border border-emerald-300 text-xs font-bold transition shadow-2xs cursor-pointer"
                  >
                    {copiedContributionRib ? <Check className="w-3.5 h-3.5 text-emerald-600" /> : <Copy className="w-3.5 h-3.5" />}
                    <span>{copiedContributionRib ? tr('تم نسخ رقم الحساب!', lang) : tr('نسخ رقم الحساب (RIB)', lang)}</span>
                  </button>
                </div>
                <div className="font-mono font-black text-slate-900 text-sm sm:text-base bg-white px-3.5 py-2.5 rounded-xl border border-emerald-300 tracking-wider text-center select-all shadow-2xs" dir="ltr">
                  {effectiveBank.ribBank}
                </div>
              </div>

              <div className="space-y-1.5 pt-1">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-[11px] font-bold text-slate-700">{tr('رقم الحساب البنكي الدولي (IBAN):', lang)}</span>
                  {effectiveBank.ibanBank && (
                    <button
                      type="button"
                      onClick={handleCopyContributionIban}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-white hover:bg-emerald-100 text-emerald-800 border border-emerald-300 text-xs font-bold transition shadow-2xs cursor-pointer"
                    >
                      {copiedContributionIban ? <Check className="w-3.5 h-3.5 text-emerald-600" /> : <Copy className="w-3.5 h-3.5" />}
                      <span>{copiedContributionIban ? tr('تم نسخ رقم الحساب الدولي (IBAN)!', lang) : tr('نسخ رقم الحساب الدولي (IBAN)', lang)}</span>
                    </button>
                  )}
                </div>
                <div
                  className={`bg-white px-3.5 py-2.5 rounded-xl border border-emerald-300 text-center select-all shadow-2xs ${effectiveBank.ibanBank ? 'font-mono font-black text-slate-900 text-sm sm:text-base tracking-wider' : 'text-slate-400 text-xs font-medium'}`}
                  dir={effectiveBank.ibanBank ? 'ltr' : undefined}
                >
                  {effectiveBank.ibanBank || tr('غير مسجل حالياً', lang)}
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 text-[11px] text-slate-700">
                <div className="flex items-center gap-1.5">
                  <Building2 className="w-3.5 h-3.5 text-emerald-700 flex-shrink-0" />
                  <span>
                    <strong className="text-slate-900">{tr('صاحب الحساب:', lang)} </strong>
                    {getLocalizedAssociationName(resolvedAssociationSettings, lang) || tr('الجمعية', lang)}
                  </span>
                </div>
                <div>
                  <strong className="text-slate-900">{tr('البنك المعتمد:', lang)} </strong>
                  <span>{effectiveBank.bankName}</span>
                </div>
              </div>

              <p className="text-[11px] text-emerald-800 leading-relaxed">
                {tr('يرجى إجراء التحويل البنكي إلى الحساب أعلاه مع إرفاق اسمك أو رقم انخراطك', lang)} (<span className="font-mono font-bold">{member.memberCode}</span>) {tr('في خانة موضوع التحويل.', lang)}
              </p>
            </div>
          )}

          {/* 4. Live Summary Card & Confirmation Button */}
          <div className="p-4 sm:p-5 rounded-2xl bg-gradient-to-br from-slate-900 via-emerald-950 to-slate-900 text-white flex flex-col md:flex-row md:items-center justify-between gap-4 shadow-lg border border-emerald-900/40">
            <div className="flex items-center gap-4">
              <div className="w-12 h-12 rounded-xl bg-emerald-500/20 border border-emerald-500/30 flex items-center justify-center flex-shrink-0 text-emerald-400">
                <Sparkles className="w-6 h-6" />
              </div>
              <div>
                <span className="text-[11px] text-emerald-300/90 font-bold block">
                  {t.contributionSummary || tr('ملخص المساهمة الجديدة للمنخرط', lang)}
                </span>
                <div className="flex items-baseline gap-2 mt-0.5 flex-wrap">
                  <span className="font-mono text-2xl sm:text-3xl font-black text-white">
                    <SmartAmount
                      amount={effectiveAmount > 0 ? effectiveAmount : 0}
                      baseCurrencyCode={assocCurrency.code}
                      lang={lang}
                      equivalentClassName="text-xs font-bold text-emerald-300"
                    />
                  </span>
                  <span className="text-slate-400 text-xs ms-2">
                    ({member.fullName} - {member.memberCode})
                  </span>
                </div>
              </div>
            </div>

            <button
              type="submit"
              disabled={isSubmittingContribution || effectiveAmount <= 0}
              className="py-3.5 px-6 rounded-xl bg-emerald-500 hover:bg-emerald-400 text-slate-950 font-black text-xs sm:text-sm shadow-md hover:shadow-lg transition flex items-center justify-center gap-2 disabled:opacity-50 disabled:cursor-not-allowed flex-shrink-0"
            >
              {isSubmittingContribution ? (
                <div className="w-5 h-5 border-2 border-slate-950/30 border-t-slate-950 rounded-full animate-spin" />
              ) : (
                <>
                  <CheckCircle2 className="w-4 h-4" />
                  <span>{t.confirmContributionBtn || 'تأكيد وإرسال المساهمة'}</span>
                </>
              )}
            </button>
          </div>
        </form>
      </div>

      {/* ========================================================================= */}
      {/* 2.5 ALL CONTRIBUTIONS RECORD (سجل جميع المساهمات الشامل للمنخرط) */}
      {/* ========================================================================= */}
      <div className="bg-white rounded-3xl p-6 sm:p-7 shadow-sm border border-slate-200 space-y-6">
        {/* Section Header */}
        <div className="flex flex-col md:flex-row md:items-center justify-between gap-4 border-b border-slate-100 pb-5">
          <div className="flex items-center gap-3.5">
            <div className="w-12 h-12 rounded-2xl bg-emerald-50 text-emerald-700 flex items-center justify-center font-black shadow-xs border border-emerald-100">
              <FolderOpen className="w-6 h-6" />
            </div>
            <div>
              <div className="flex items-center gap-2.5">
                <h3 className="font-black text-slate-900 text-lg sm:text-xl">
                  {t.allContributionsLedgerTitle || 'سجل جميع المساهمات'}
                </h3>
                <span className="px-2.5 py-0.5 rounded-full bg-emerald-100 text-emerald-800 text-xs font-black">
                  {memberContributionsList.length} {t.contributionsCount || 'مساهمة'}
                </span>
              </div>
              <p className="text-xs sm:text-sm text-slate-500 mt-0.5">
                {t.allContributionsLedgerSubtitle || 'سجل شامل لجميع المساهمات والانخراطات والتبرعات والمبادرات المسجلة منذ تاريخ الانضمام'}
              </p>
            </div>
          </div>

          {/* Quick Print Member Card / Statement Button */}
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => onPrintMemberCard(member)}
              className="flex items-center gap-2 px-4 py-2.5 rounded-xl bg-slate-900 hover:bg-slate-800 text-white font-bold text-xs sm:text-sm transition shadow-xs"
            >
              <Printer className="w-4 h-4 text-emerald-400" />
              <span>{t.printMemberCard || 'طباعة بطاقة الانخراط والوصل'}</span>
            </button>
          </div>
        </div>

        {/* 4 Summary Metric Tiles */}
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 sm:gap-4">
          <div className="bg-slate-50 border border-slate-200/80 rounded-2xl p-4 flex flex-col justify-between">
            <span className="text-xs text-slate-500 font-bold">{t.totalContributions || 'إجمالي المساهمات المالية'}</span>
            <div className="mt-2 flex items-baseline gap-1">
              <span className="text-xl sm:text-2xl font-black text-emerald-700 font-mono">
                <SmartAmount
                  amount={totalContributionsAmount}
                  baseCurrencyCode={assocCurrency.code}
                  lang={lang}
                  layout="stacked"
                />
              </span>
            </div>
          </div>

          <div className="bg-slate-50 border border-slate-200/80 rounded-2xl p-4 flex flex-col justify-between">
            <span className="text-xs text-slate-500 font-bold">{t.contributionsCount || tr('عدد العمليات والمبادرات', lang)}</span>
            <div className="mt-2 flex items-baseline gap-1">
              <span className="text-xl sm:text-2xl font-black text-slate-900 font-mono">
                {memberContributionsList.length}
              </span>
              <span className="text-xs font-bold text-slate-500">{tr('عملية', lang)}</span>
            </div>
          </div>

          <div className="bg-slate-50 border border-slate-200/80 rounded-2xl p-4 flex flex-col justify-between">
            <span className="text-xs text-slate-500 font-bold">{t.lastContributionDate || tr('تاريخ آخر مساهمة', lang)}</span>
            <div className="mt-2 flex items-baseline gap-1">
              <span className="text-sm sm:text-base font-black text-slate-800 font-mono">
                {sortedMemberContributions[0]?.date
                  ? formatLocalizedDate(sortedMemberContributions[0].date, lang)
                  : member.joinDate
                  ? formatLocalizedDate(member.joinDate, lang)
                  : '—'}
              </span>
            </div>
          </div>

          <div className="bg-slate-50 border border-slate-200/80 rounded-2xl p-4 flex flex-col justify-between">
            <span className="text-xs text-slate-500 font-bold">{t.memberIdCode || tr('رمز العضوية والتسجيل', lang)}</span>
            <div className="mt-2 flex items-baseline gap-1">
              <span className="text-sm sm:text-base font-black text-emerald-800 font-mono">
                {member.memberCode}
              </span>
            </div>
          </div>
        </div>

        {/* Filters & Search Controls */}
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 bg-slate-50/70 p-3.5 rounded-2xl border border-slate-200">
          {/* Search */}
          <div className="relative">
            <input
              type="text"
              value={ledgerSearchQuery}
              onChange={(e) => setLedgerSearchQuery(e.target.value)}
              placeholder={tr('البحث في السجل (رقم، بيان، مبلغ)...', lang)}
              className="w-full ps-9 pe-3 py-2 rounded-xl border border-slate-300 focus:border-emerald-500 focus:ring-2 focus:ring-emerald-200 text-xs bg-white text-slate-900 outline-none"
            />
            <FolderOpen className="w-4 h-4 text-slate-400 absolute start-3 top-1/2 -translate-y-1/2" />
          </div>

          {/* Category Filter */}
          <div>
            <select
              value={ledgerCategoryFilter}
              onChange={(e) => setLedgerCategoryFilter(e.target.value)}
              className="w-full px-3 py-2 rounded-xl border border-slate-300 focus:border-emerald-500 focus:ring-2 focus:ring-emerald-200 text-xs bg-white text-slate-900 outline-none font-medium"
            >
              <option value="all">{tr('جميع أنواع المساهمات (الكل)', lang)}</option>
              <option value="membership_fee">{t.catAnnualRenewal || tr('تجديد الانخراط السنوي', lang)}</option>
              <option value="donation">{t.catDonationSupport || tr('تبرع ومساهمة مالية', lang)}</option>
              <option value="project_support">{t.catInitiativeWithContribution || tr('اقترح عمل مبادرة خاصة بمساهمتي', lang)}</option>
              <option value="charity_zakat">{t.catCharityAndZakat || tr('صدقة، زكاة', lang)}</option>
              <option value="initiative_idea">{t.catInitiativeIdea || tr('اقتراح مبادرة', lang)}</option>
            </select>
          </div>

          {/* Status Filter */}
          <div>
            <select
              value={ledgerStatusFilter}
              onChange={(e) => setLedgerStatusFilter(e.target.value)}
              className="w-full px-3 py-2 rounded-xl border border-slate-300 focus:border-emerald-500 focus:ring-2 focus:ring-emerald-200 text-xs bg-white text-slate-900 outline-none font-medium"
            >
              <option value="all">{tr('جميع الحالات (الكل)', lang)}</option>
              <option value="completed">🟢 {tr('مكتملة وموثقة', lang)}</option>
              <option value="approved">🔴 {tr('لم يتم الدفع', lang)}</option>
              <option value="pending">⏳ {tr('قيد المعالجة والمراجعة', lang)}</option>
              <option value="rejected">❌ {tr('ملغاة', lang)}</option>
            </select>
          </div>
        </div>

        {/* Contributions Ledger Table / Cards */}
        {filteredMemberContributions.length === 0 ? (
          <div className="py-10 text-center bg-slate-50 rounded-2xl border border-dashed border-slate-300 space-y-2">
            <FolderOpen className="w-10 h-10 text-slate-300 mx-auto" />
            <h4 className="text-sm font-bold text-slate-700">{tr('لا توجد مساهمات مطابقة', lang)}</h4>
            <p className="text-xs text-slate-500 max-w-sm mx-auto">
              {tr('لم يتم العثور على أي مساهمة مسجلة تطابق شروط التصفية والبحث الحالية.', lang)}
            </p>
          </div>
        ) : (
          <div className="overflow-x-auto rounded-2xl border border-slate-200 shadow-xs">
            <table className="w-full text-start text-xs">
              <thead>
                <tr className="bg-slate-100/90 text-slate-700 font-bold border-b border-slate-200">
                  <th className="py-3 px-4 whitespace-nowrap">{t.ledgerColMemberName || tr('اسم المنخرط', lang)}</th>
                  <th className="py-3 px-4 whitespace-nowrap">{t.ledgerColType || tr('نوع المساهمة', lang)}</th>
                  <th className="py-3 px-4 whitespace-nowrap">{t.ledgerColAmount || tr('المبلغ المسجل', lang)}</th>
                  <th className="py-3 px-4 whitespace-nowrap">{t.ledgerColDateTime || tr('تاريخ ووقت المساهمة', lang)}</th>
                  <th className="py-3 px-4 whitespace-nowrap">{t.ledgerColOperationId || tr('معرف العملية', lang)}</th>
                  <th className="py-3 px-4 whitespace-nowrap">{t.ledgerColStatus || tr('حالة المساهمة', lang)}</th>
                  <th className="py-3 px-4">{t.ledgerColNotes || tr('البيان والملاحظات', lang)}</th>
                  <th className="py-3 px-4 text-center whitespace-nowrap">{t.ledgerColReceipt || tr('الوصل', lang)}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 bg-white">
                {filteredMemberContributions.map((contrib) => {
                  const catInfo = getCategoryDetails(contrib.category);
                  const actualState = resolveActualPaymentState(contrib);
                  const isCompleted = actualState === 'completed';
                  const isUnpaid = actualState === 'unpaid';
                  const isRejected = actualState === 'rejected';
                  return (
                    <tr key={contrib.id} className="hover:bg-slate-50/80 transition-colors">
                      {/* Member Full Name */}
                      <td className="py-3 px-4 whitespace-nowrap font-bold text-slate-900">
                        <div className="flex items-center gap-2">
                          <span className="w-2 h-2 rounded-full bg-emerald-500 flex-shrink-0" />
                          <span>{member.fullName}</span>
                        </div>
                      </td>

                      {/* Contribution Type / Category */}
                      <td className="py-3 px-4 whitespace-nowrap">
                        <span className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-xs font-bold border ${catInfo.badgeClass}`}>
                          <span className={`w-1.5 h-1.5 rounded-full ${catInfo.dotClass}`} />
                          {catInfo.label}
                        </span>
                      </td>

                      {/* Amount */}
                      <td className="py-3 px-4 whitespace-nowrap">
                        <span
                          className={`font-mono text-sm font-black ${
                            isCompleted
                              ? 'text-emerald-800'
                              : isUnpaid || isRejected
                              ? 'text-rose-700'
                              : 'text-amber-700'
                          }`}
                        >
                          {Number(contrib.amount) > 0 ? (
                            <SmartAmount
                              amount={Math.abs(Number(contrib.amount))}
                              baseCurrencyCode={assocCurrency.code}
                              lang={lang}
                              sign={isUnpaid || isRejected ? '-' : '+'}
                              layout="stacked"
                            />
                          ) : (
                            tr('مبادرة معنوية', lang)
                          )}
                        </span>
                      </td>

                      {/* Date & Time */}
                      <td className="py-3 px-4 whitespace-nowrap font-mono text-slate-700">
                        <div className="flex flex-col">
                          <span className="font-bold">{formatLocalizedDate(contrib.date, lang)}</span>
                          {contrib.time && (
                            <span className="text-[10px] text-slate-400">{tr('الساعة:', lang)} {contrib.time}</span>
                          )}
                        </div>
                      </td>

                      {/* Operation / Reference ID */}
                      <td className="py-3 px-4 whitespace-nowrap font-mono text-[11px] text-slate-500">
                        <span className="px-2 py-0.5 rounded bg-slate-100 border border-slate-200">
                          {contrib.financialOperationId || contrib.id}
                        </span>
                      </td>

                      {/* Status */}
                      <td className="py-3 px-4 whitespace-nowrap">
                        <span className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[11px] font-bold ${
                          isCompleted
                            ? 'bg-emerald-100 text-emerald-800 border border-emerald-200'
                            : isUnpaid || isRejected
                            ? 'bg-rose-100 text-rose-800 border border-rose-200'
                            : 'bg-amber-100 text-amber-800 border border-amber-200'
                        }`}>
                          {isCompleted
                            ? `🟢 ${tr('مكتملة وموثقة', lang)}`
                            : isUnpaid
                            ? `🔴 ${tr('لم يتم الدفع', lang)}`
                            : isRejected
                            ? `❌ ${tr('ملغاة', lang)}`
                            : `⏳ ${tr('قيد المعالجة', lang)}`}
                        </span>
                      </td>

                      {/* Notes / Description */}
                      <td className="py-3 px-4 text-slate-600 max-w-xs text-xs">
                        {contrib.notes || '—'}
                      </td>

                      {/* Print / View Receipt Action */}
                      <td className="py-3 px-4 text-center whitespace-nowrap">
                        <button
                          type="button"
                          onClick={() => onPrintMemberCard(member)}
                          className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-emerald-50 hover:bg-emerald-100 text-emerald-800 font-bold transition border border-emerald-200"
                          title={tr('عرض وطباعة الوصل والبطاقة', lang)}
                        >
                          <Printer className="w-3.5 h-3.5" />
                          <span>{tr('الوصل', lang)}</span>
                        </button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* Main Grid: 2 Columns */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-8">
        
        {/* Column 1: Edit Personal Information */}
        <div className="bg-white rounded-3xl p-6 sm:p-7 shadow-sm border border-slate-200 space-y-6">
          <div className="flex items-center justify-between border-b border-slate-100 pb-4">
            <div className="flex items-center gap-3">
              <div className="w-10 h-10 rounded-xl bg-emerald-50 text-emerald-700 flex items-center justify-center font-bold">
                <User className="w-5 h-5" />
              </div>
              <div>
                <h3 className="font-bold text-slate-900 text-base">
                  {t.editMyInfo || tr('تعديل معلومات الحساب', lang)}
                </h3>
                <p className="text-xs text-slate-500">{tr('تحديث الاسم الكامل ورقم الهاتف والصورة', lang)}</p>
              </div>
            </div>
          </div>

          {profileMessage && (
            <div
              className={`p-4 rounded-xl text-xs sm:text-sm border flex items-center gap-3 ${
                profileMessage.type === 'success'
                  ? 'bg-emerald-50 border-emerald-200 text-emerald-800'
                  : 'bg-rose-50 border-rose-200 text-rose-800'
              }`}
            >
              {profileMessage.type === 'success' ? (
                <CheckCircle2 className="w-5 h-5 text-emerald-600 flex-shrink-0" />
              ) : (
                <AlertCircle className="w-5 h-5 text-rose-600 flex-shrink-0" />
              )}
              <p className="font-semibold">{profileMessage.text}</p>
            </div>
          )}

          <form onSubmit={handleSaveProfile} className="space-y-4">
            {/* Full Name */}
            <div className="space-y-1.5">
              <label className="block text-xs font-bold text-slate-700">
                {t.fullName || tr('الاسم الكامل', lang)} <span className="text-rose-500">*</span>
              </label>
              <div className="relative">
                <input
                  type="text"
                  required
                  value={fullName}
                  onChange={(e) => setFullName(e.target.value)}
                  className="w-full ps-10 pe-4 py-3 rounded-xl border border-slate-300 focus:border-emerald-500 focus:ring-2 focus:ring-emerald-200 text-sm outline-none transition bg-slate-50/50 focus:bg-white text-slate-900"
                />
                <User className="w-4 h-4 text-slate-400 absolute start-3.5 top-1/2 -translate-y-1/2" />
              </div>
            </div>

            {/* Phone */}
            <div className="space-y-1.5">
              <label className="block text-xs font-bold text-slate-700">
                {t.phone || tr('رقم الهاتف', lang)} <span className="text-rose-500">*</span>
              </label>
              <div className="relative">
                <input
                  type="tel"
                  required
                  value={phone}
                  onChange={(e) => setPhone(e.target.value)}
                  className="w-full ps-10 pe-4 py-3 rounded-xl border border-slate-300 focus:border-emerald-500 focus:ring-2 focus:ring-emerald-200 text-sm outline-none transition bg-slate-50/50 focus:bg-white text-slate-900"
                  dir="ltr"
                />
                <Phone className="w-4 h-4 text-slate-400 absolute start-3.5 top-1/2 -translate-y-1/2" />
              </div>
            </div>

            {/* National ID / CIN */}
            <div className="space-y-1.5">
              <label className="block text-xs font-bold text-slate-700">
                {t.nationalIdCin || tr('رقم البطاقة الوطنية (CIN)', lang)}
              </label>
              <div className="relative">
                <input
                  type="text"
                  value={cin}
                  onChange={(e) => setCin(e.target.value)}
                  placeholder={tr('مثال: AB123456', lang)}
                  className="w-full ps-10 pe-4 py-3 rounded-xl border border-slate-300 focus:border-emerald-500 focus:ring-2 focus:ring-emerald-200 text-sm outline-none transition bg-slate-50/50 focus:bg-white text-slate-900 uppercase"
                />
                <CreditCard className="w-4 h-4 text-slate-400 absolute start-3.5 top-1/2 -translate-y-1/2" />
              </div>
            </div>

            {/* Email */}
            <div className="space-y-1.5">
              <label className="block text-xs font-bold text-slate-700">
                {t.email || tr('البريد الإلكتروني (اختياري)', lang)}
              </label>
              <div className="relative">
                <input
                  type="email"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  placeholder="example@mail.com"
                  className="w-full ps-10 pe-4 py-3 rounded-xl border border-slate-300 focus:border-emerald-500 focus:ring-2 focus:ring-emerald-200 text-sm outline-none transition bg-slate-50/50 focus:bg-white text-slate-900"
                  dir="ltr"
                />
                <Mail className="w-4 h-4 text-slate-400 absolute start-3.5 top-1/2 -translate-y-1/2" />
              </div>
            </div>

            {/* Photo upload from phone button */}
            <div className="pt-2">
              <label className="block text-xs font-bold text-slate-700 mb-2">
                {tr('الصورة الشخصية', lang)}
              </label>
              <div className="flex items-center gap-3">
                <button
                  type="button"
                  onClick={() => fileInputRef.current?.click()}
                  className="flex-1 py-3 px-4 rounded-xl border border-dashed border-emerald-300 bg-emerald-50/50 hover:bg-emerald-50 text-emerald-800 text-xs font-bold flex items-center justify-center gap-2 transition"
                >
                  <Smartphone className="w-4 h-4 text-emerald-600" />
                  <span>📷 {tr('اختيار صورة جديدة من الهاتف', lang)}</span>
                </button>
                {avatarUrl && (
                  <button
                    type="button"
                    onClick={() => {
                      setAvatarUrl('');
                      onUpdateProfile({ avatarUrl: undefined });
                    }}
                    className="p-3 rounded-xl border border-slate-200 text-rose-600 hover:bg-rose-50 transition"
                    title={tr('حذف الصورة', lang)}
                  >
                    <Trash2 className="w-4 h-4" />
                  </button>
                )}
              </div>
            </div>

            {/* Submit Button */}
            <div className="pt-3">
              <button
                type="submit"
                disabled={isSavingProfile}
                className="w-full py-3.5 px-5 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white font-bold text-sm shadow-md hover:shadow-lg transition flex items-center justify-center gap-2 disabled:opacity-50"
              >
                {isSavingProfile ? (
                  <div className="w-5 h-5 border-2 border-white/30 border-t-white rounded-full animate-spin" />
                ) : (
                  <>
                    <Save className="w-4 h-4" />
                    <span>{t.saveChanges || tr('حفظ التعديلات', lang)}</span>
                  </>
                )}
              </button>
            </div>
          </form>
        </div>

        {/* Column 2: Change Password & Security */}
        <div className="space-y-8">
          {/* Password Change Form */}
          <div className="bg-white rounded-3xl p-6 sm:p-7 shadow-sm border border-slate-200 space-y-6">
            <div className="flex items-center justify-between border-b border-slate-100 pb-4">
              <div className="flex items-center gap-3">
                <div className="w-10 h-10 rounded-xl bg-teal-50 text-teal-700 flex items-center justify-center font-bold">
                  <KeyRound className="w-5 h-5" />
                </div>
                <div>
                  <h3 className="font-bold text-slate-900 text-base">
                    {t.changePassword || tr('تغيير وتحديث كلمة المرور', lang)}
                  </h3>
                  <p className="text-xs text-slate-500">{tr('تأمين حسابك بكلمة مرور جديدة', lang)}</p>
                </div>
              </div>
            </div>

            {passwordMessage && (
              <div
                className={`p-4 rounded-xl text-xs sm:text-sm border flex items-center gap-3 ${
                  passwordMessage.type === 'success'
                    ? 'bg-emerald-50 border-emerald-200 text-emerald-800'
                    : 'bg-rose-50 border-rose-200 text-rose-800'
                }`}
              >
                {passwordMessage.type === 'success' ? (
                  <CheckCircle2 className="w-5 h-5 text-emerald-600 flex-shrink-0" />
                ) : (
                  <AlertCircle className="w-5 h-5 text-rose-600 flex-shrink-0" />
                )}
                <p className="font-semibold">{passwordMessage.text}</p>
              </div>
            )}

            <form onSubmit={handleChangePasswordSubmit} className="space-y-4">
              {/* Current Password */}
              <div className="space-y-1.5">
                <label className="block text-xs font-bold text-slate-700">
                  {t.currentPassword || tr('كلمة المرور الحالية', lang)} <span className="text-rose-500">*</span>
                </label>
                <div className="relative">
                  <input
                    type={showCurrentPass ? 'text' : 'password'}
                    required
                    value={currentPassword}
                    onChange={(e) => setCurrentPassword(e.target.value)}
                    placeholder={tr('أدخل كلمة المرور الحالية', lang)}
                    className="w-full ps-10 pe-11 py-3 rounded-xl border border-slate-300 focus:border-teal-500 focus:ring-2 focus:ring-teal-200 text-sm outline-none transition bg-slate-50/50 focus:bg-white text-slate-900"
                  />
                  <Lock className="w-4 h-4 text-slate-400 absolute start-3.5 top-1/2 -translate-y-1/2" />
                  <button
                    type="button"
                    onClick={() => setShowCurrentPass(!showCurrentPass)}
                    className="absolute end-3.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600"
                  >
                    {showCurrentPass ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                  </button>
                </div>
              </div>

              {/* New Password */}
              <div className="space-y-1.5">
                <label className="block text-xs font-bold text-slate-700">
                  {t.newPassword || tr('كلمة المرور الجديدة', lang)} <span className="text-rose-500">*</span>
                </label>
                <div className="relative">
                  <input
                    type={showNewPass ? 'text' : 'password'}
                    required
                    value={newPassword}
                    onChange={(e) => setNewPassword(e.target.value)}
                    placeholder={tr('6 أحرف أو أرقام على الأقل', lang)}
                    className="w-full ps-10 pe-11 py-3 rounded-xl border border-slate-300 focus:border-teal-500 focus:ring-2 focus:ring-teal-200 text-sm outline-none transition bg-slate-50/50 focus:bg-white text-slate-900"
                  />
                  <Lock className="w-4 h-4 text-slate-400 absolute start-3.5 top-1/2 -translate-y-1/2" />
                  <button
                    type="button"
                    onClick={() => setShowNewPass(!showNewPass)}
                    className="absolute end-3.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600"
                  >
                    {showNewPass ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                  </button>
                </div>
              </div>

              {/* Confirm New Password */}
              <div className="space-y-1.5">
                <label className="block text-xs font-bold text-slate-700">
                  {t.confirmNewPassword || tr('تأكيد كلمة المرور الجديدة', lang)} <span className="text-rose-500">*</span>
                </label>
                <div className="relative">
                  <input
                    type={showNewPass ? 'text' : 'password'}
                    required
                    value={confirmPassword}
                    onChange={(e) => setConfirmPassword(e.target.value)}
                    placeholder={tr('أعد إدخال كلمة المرور الجديدة', lang)}
                    className="w-full ps-10 pe-11 py-3 rounded-xl border border-slate-300 focus:border-teal-500 focus:ring-2 focus:ring-teal-200 text-sm outline-none transition bg-slate-50/50 focus:bg-white text-slate-900"
                  />
                  <Lock className="w-4 h-4 text-slate-400 absolute start-3.5 top-1/2 -translate-y-1/2" />
                </div>
              </div>

              {/* Submit Password */}
              <div className="pt-3">
                <button
                  type="submit"
                  disabled={isChangingPassword}
                  className="w-full py-3.5 px-5 rounded-xl bg-teal-700 hover:bg-teal-800 text-white font-bold text-sm shadow-md hover:shadow-lg transition flex items-center justify-center gap-2 disabled:opacity-50"
                >
                  {isChangingPassword ? (
                    <div className="w-5 h-5 border-2 border-white/30 border-t-white rounded-full animate-spin" />
                  ) : (
                    <>
                      <ShieldCheck className="w-4 h-4" />
                      <span>{t.updatePasswordButton || tr('تحديث كلمة المرور', lang)}</span>
                    </>
                  )}
                </button>
              </div>
            </form>
          </div>

          {/* Quick Shortcuts: Member Polls & History */}
          {activePolls.length > 0 && (
            <div className="bg-emerald-50/60 rounded-3xl p-6 border border-emerald-200 space-y-4">
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-2 text-emerald-900 font-bold text-sm">
                  <Vote className="w-5 h-5 text-emerald-600" />
                  <span>{tr('استطلاعات وتصويتات الجمعية المفتوحة', lang)} ({activePolls.length})</span>
                </div>
                <button
                  onClick={() => {
                    setActiveTab('home');
                    window.scrollTo({ top: 400, behavior: 'smooth' });
                  }}
                  className="text-xs text-emerald-700 font-bold hover:underline"
                >
                  {tr('عرض في الرئيسية', lang)}
                </button>
              </div>

              <div className="space-y-2">
                {activePolls.slice(0, 2).map((poll) => {
                  const hasVoted = poll.votes.some((v) => v.memberId === member.id);
                  const userVote = poll.votes.find((v) => v.memberId === member.id);
                  return (
                    <div key={poll.id} className="bg-white p-3.5 rounded-xl border border-emerald-100 flex items-center justify-between">
                      <div>
                        <h4 className="font-bold text-xs text-slate-900">{getLocalizedText(poll, 'title', lang)}</h4>
                        <span className="text-[11px] text-slate-500">{poll.votes.length} {tr('صوت مسجل', lang)}</span>
                      </div>
                      {hasVoted ? (
                        <span className="text-xs bg-emerald-100 text-emerald-800 px-2.5 py-1 rounded-full font-bold">
                          {tr('تم التصويت', lang)} ({userVote?.choice === 'for' ? tr('مع', lang) : tr('ضد', lang)})
                        </span>
                      ) : (
                        <span className="text-xs bg-amber-100 text-amber-800 px-2.5 py-1 rounded-full font-bold">
                          {tr('بانتظار تصويتك', lang)}
                        </span>
                      )}
                    </div>
                  );
                })}
              </div>
            </div>
          )}

        </div>
      </div>
    </div>
  );
};
