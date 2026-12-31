import React, { useState, useEffect, useMemo } from 'react';
import { motion } from 'motion/react';
import { 
  Settings, 
  ShieldCheck, 
  Users, 
  TrendingUp, 
  HeartHandshake, 
  Database, 
  History, 
  Download, 
  Upload, 
  RotateCcw, 
  Save, 
  PlusCircle, 
  KeyRound, 
  Building, 
  Phone, 
  Mail, 
  MapPin, 
  CreditCard,
  CheckCircle2,
  FileCheck,
  SlidersHorizontal,
  Eye,
  Layout,
  Coins,
  UserPlus,
  ShieldAlert,
  Key,
  EyeOff,
  ArrowRight,
  ArrowLeft,
  LayoutDashboard,
  Sparkles,
  LogOut,
  User,
  Globe,
  Info
} from 'lucide-react';
import { 
  AssociationSettings, 
  AuditLog, 
  Language, 
  Member, 
  MemberStatus,
  FinancialOperation, 
  ActivityItem,
  MemberRegistrationField,
  UIElementConfig,
  Poll,
  MemberCardSettings,
  MemberContribution,
  ContributionStatus,
  BoardMember,
  SubAdmin,
  CurrentAdminSession,
  AdminSectionKey,
  DonationCampaign,
  CampaignContribution,
  ContributionTypeConfig
} from '../types';
import { translations } from '../translations';
import { ManageRegistrationFields } from './ManageRegistrationFields';
import { ManageUIElements } from './ManageUIElements';
import { ManagePolls } from './ManagePolls';
import { ManageActivities } from './ManageActivities';
import { ManageBranding } from './ManageBranding';
import { ManageMembersList } from './ManageMembersList';
import { ManageMemberCard } from './ManageMemberCard';
import { ManageContributions } from './ManageContributions';
import { ManageBoardMembers } from './ManageBoardMembers';
import { ManageSubAdmins } from './ManageSubAdmins';
import { initialMemberCardSettings, defaultStoreThemeColors } from '../initialData';
import { Vote, Image as ImageIcon, Award, RefreshCw, Megaphone, GraduationCap, Menu, X, Layers, ChevronRight, ChevronLeft, ChevronDown, Search, Check, Tag } from 'lucide-react';
import { ManageOperations } from './ManageOperations';
import { CampaignsAdminManager } from './CampaignsAdminManager';
import { ManageDonationsBenefit } from './ManageDonationsBenefit';
import { SubscriptionRenewalSection } from './SubscriptionRenewalSection';
import { PlatformTutorialsSection } from './PlatformTutorialsSection';
import { PlatformSetupServiceSection } from './PlatformSetupServiceSection';
import { CreateAdSection } from './CreateAdSection';
import { ContactPlatformAdminButton } from './ContactPlatformAdminButton';
import { getTenantById, defaultTenants, getMasterAdminSession, getOwnerUsernameForTenant } from '../tenantStorage';
import { getTenantSubscriptionDetails } from '../paymentStorage';
import { useAssociationSectionsConfig } from '../associationSectionsStorage';
import { WhatsAppIcon, validateWhatsAppPhone, buildWhatsAppChatUrl } from '../utils/whatsappUtils';
import { resolveEffectiveBankSettings } from '../storage';
import { apiChangeTenantPassword } from '../api/settingsApi';
import {
  calculateUnifiedAssociationFinancials,
  UnifiedAssociationFinancials,
} from '../utils/transparencyUtils';
import {
  ALL_ASSOCIATION_DOMAINS,
  ASSOCIATION_SPECIFIC_DOMAINS,
  normalizeAssociationDomains,
  toggleAssociationDomain,
} from '../utils/associationDomains';
import { SmartAmount } from './SmartAmount';
import { LanguageSwitcher } from './LanguageSwitcher';
import {
  CURRENCY_DEFINITIONS,
  getCountryDisplayName,
  getCurrencyByCode,
  getCurrencyForCountry,
  getCurrencyFullName,
  getCurrencyLabel,
  resolveAssociationCurrency,
} from '../utils/currencyEngine';
import { useLanguage } from '../context/LanguageContext';
import { tr } from '../i18n/tr';
import {
  formatLocalizedDate,
  getDefaultLanguageForCountry,
  getLocalizedAssociationName,
  getLocalizedText,
  LANGUAGE_LIST,
} from '../utils/languageEngine';
import {
  loadTenantAdminTabState,
  saveTenantAdminTabState,
  SYOMAX_RESTORE_ADMIN_TAB_EVENT,
} from '../utils/paymentReturnState';

interface AdminPanelProps {
  settings: AssociationSettings;
  onUpdateSettings: (settings: AssociationSettings) => Promise<boolean | void> | void;
  memberCardSettings: MemberCardSettings;
  onUpdateMemberCardSettings: (cardSettings: MemberCardSettings) => void;
  registrationFields: MemberRegistrationField[];
  onUpdateRegistrationFields: (fields: MemberRegistrationField[]) => void;
  uiElements: UIElementConfig[];
  onUpdateUIElements: (elements: UIElementConfig[]) => void;
  polls: Poll[];
  onUpdatePolls: (polls: Poll[]) => void;
  boardMembers?: BoardMember[];
  onUpdateBoardMembers?: (boardMembers: BoardMember[]) => void;
  contributions?: MemberContribution[];
  onAddContribution?: (contribution: Omit<MemberContribution, 'id' | 'createdAt'>) => void;
  onUpdateContributionStatus?: (id: string, status: ContributionStatus) => void;
  onDeleteContribution?: (id: string) => void;
  onPrintContributionReceipt?: (contribution: MemberContribution) => void;
  auditLogs: AuditLog[];
  members: Member[];
  operations: FinancialOperation[];
  activities: ActivityItem[];
  campaigns?: DonationCampaign[];
  onUpdateCampaigns?: (campaigns: DonationCampaign[]) => void;
  onDeleteCampaign?: (campaignId: string) => Promise<{ success: boolean; error?: string }>;
  campaignContributions?: CampaignContribution[];
  onUpdateCampaignContributions?: (contributions: CampaignContribution[]) => void;
  contributionTypes?: ContributionTypeConfig[];
  onUpdateContributionTypes?: (types: ContributionTypeConfig[]) => void;
  addToast?: (type: 'success' | 'error' | 'info', message: string) => void;
  lang: Language;
  onOpenAddMember: () => void;
  onEditMember?: (member: Member) => void;
  onDeleteMember?: (id: string) => void;
  onToggleMemberStatus?: (id: string, targetStatus?: MemberStatus) => void;
  onPrintMemberCard?: (member: Member) => void;
  onOpenAddOperation: () => void;
  onSaveOperation?: (updatedFields: Partial<FinancialOperation>, editId?: string) => Promise<any>;
  onDeleteOperation?: (id: string) => void;
  totalIncomes?: number;
  totalExpenses?: number;
  currentBalance?: number;
  unifiedFinancials?: UnifiedAssociationFinancials;
  onOpenAddActivity: () => void;
  onEditActivity: (activity: ActivityItem) => void;
  onDeleteActivity: (id: string) => Promise<boolean> | void;
  onToggleActivityStatus: (id: string) => void;
  onAddGalleryImages?: (activityId: string, newUrls: string[]) => Promise<boolean | void> | void;
  onDeleteGalleryImage?: (activityId: string, imageIndex: number, imageUrl?: string) => Promise<boolean> | void;
  onDeleteAllGalleryImages?: (activityId: string) => Promise<boolean> | void;
  onOpenMediaModal: (media: { title: string; url: string; type: 'image' | 'video' | 'document'; description?: string }) => void;
  onExportBackup: () => void;
  onResetDefaults: () => void;
  onImportBackup: (file: File) => void;
  onLogAudit: (action: 'create' | 'update' | 'delete' | 'login' | 'logout' | 'export' | 'backup', description: string) => void;
  subAdmins?: SubAdmin[];
  onUpdateSubAdmins?: (subAdmins: SubAdmin[]) => void;
  currentAdminSession?: CurrentAdminSession | null;
  isMasterTemplate?: boolean;
  onPublishReferenceActivities?: () => Promise<void> | void;
  onSyncReferenceActivities?: () => Promise<void> | void;
  activeTenantId?: string;
  onBackToMasterAdmin?: () => void;
  onLogoutAdmin?: () => void;
}

export type AdminTabType = 
  | 'overview' 
  | 'createAd'
  | 'donationsBenefit'
  | 'subscriptionRenewal'
  | 'platformTutorials'
  | 'platformSetupService'
  | 'operations'
  | 'campaigns'
  | 'members' 
  | 'boardMembers' 
  | 'contributions' 
  | 'memberCard' 
  | 'activities' 
  | 'branding' 
  | 'polls' 
  | 'uiElements' 
  | 'fields' 
  | 'settings' 
  | 'audit' 
  | 'backup'
  | 'subAdmins';

export const AdminPanel: React.FC<AdminPanelProps> = ({
  settings,
  onUpdateSettings,
  memberCardSettings,
  onUpdateMemberCardSettings,
  registrationFields,
  onUpdateRegistrationFields,
  uiElements,
  onUpdateUIElements,
  polls,
  onUpdatePolls,
  boardMembers = [],
  onUpdateBoardMembers,
  contributions = [],
  onAddContribution,
  onUpdateContributionStatus,
  onDeleteContribution,
  onPrintContributionReceipt,
  auditLogs,
  members,
  operations,
  activities,
  campaigns = [],
  onUpdateCampaigns,
  onDeleteCampaign,
  campaignContributions = [],
  onUpdateCampaignContributions,
  contributionTypes = [],
  onUpdateContributionTypes,
  addToast,
  lang: propLang,
  onOpenAddMember,
  onEditMember,
  onDeleteMember,
  onToggleMemberStatus,
  onPrintMemberCard,
  onOpenAddOperation,
  onSaveOperation,
  onDeleteOperation,
  totalIncomes: propTotalIncomes,
  totalExpenses: propTotalExpenses,
  currentBalance: propCurrentBalance,
  unifiedFinancials: propUnifiedFinancials,
  onOpenAddActivity,
  onEditActivity,
  onDeleteActivity,
  onToggleActivityStatus,
  onAddGalleryImages,
  onDeleteGalleryImage,
  onDeleteAllGalleryImages,
  onOpenMediaModal,
  onExportBackup,
  onResetDefaults,
  onImportBackup,
  onLogAudit,
  subAdmins = [],
  onUpdateSubAdmins,
  currentAdminSession,
  isMasterTemplate = false,
  onPublishReferenceActivities,
  onSyncReferenceActivities,
  activeTenantId,
  onBackToMasterAdmin,
  onLogoutAdmin,
}) => {
  const { lang: ctxLang, clearScopeOverride } = useLanguage();
  const lang = propLang || ctxLang;
  const t = translations[lang] as any;

  const isSubAdminSession =
    currentAdminSession?.type === 'sub_admin' || currentAdminSession?.role === 'secondary_admin';
  const isPlatformSuperAdmin =
    !isSubAdminSession && currentAdminSession?.isMasterPlatformAdmin === true;

  const isSuperAdmin =
    !isSubAdminSession &&
    Boolean(
      currentAdminSession &&
        (currentAdminSession.type === 'super_admin' ||
          currentAdminSession.role === 'main_admin' ||
          currentAdminSession.isMasterPlatformAdmin === true)
    );

  // Strict Association ID isolation guard (blocks cross-tenant access even on direct URL tampering)
  const isTenantMismatched =
    !isPlatformSuperAdmin &&
    Boolean(
      currentAdminSession?.tenantId &&
        activeTenantId &&
        activeTenantId !== 'portal' &&
        currentAdminSession.tenantId !== activeTenantId
    );

  // Global Section Visibility from Master Platform Admin
  const { isEnabled: isSectionGloballyEnabled } = useAssociationSectionsConfig();

  // Resolve live sub-admin permissions directly from the subAdmins database/state (strictly scoped to activeTenantId)
  const liveSubAdmin = (!isSuperAdmin && currentAdminSession && !isTenantMismatched)
    ? (subAdmins.find(
        (a) =>
          (!a.tenantId || !activeTenantId || activeTenantId === 'portal' || a.tenantId === activeTenantId) &&
          (a.id === currentAdminSession.id ||
            (currentAdminSession.username &&
              a.username &&
              a.username.trim().toLowerCase() === currentAdminSession.username.trim().toLowerCase()) ||
            (currentAdminSession.phone &&
              a.phone &&
              a.phone.replace(/[\s\-\.\(\)]/g, '') === currentAdminSession.phone.replace(/[\s\-\.\(\)]/g, '')))
      ) || currentAdminSession.subAdmin)
    : null;
  const currentSubAdmin = liveSubAdmin;

  // Granular section check (respects tenant binding + central Master Admin configuration FIRST, then Super Admin role, then Sub-Admin permissions)
  const canViewSection = (sectionKey: AdminSectionKey | 'subAdmins') => {
    if (!currentAdminSession || isTenantMismatched) return false;
    // 1. Central Platform Master Admin setting check: if disabled centrally, it is hidden for ALL associations and ALL admins immediately
    if (!isSectionGloballyEnabled(sectionKey)) {
      return false;
    }
    // 2. Association Super Admin or Platform Super Admin sees all enabled sections
    if (isSuperAdmin || isPlatformSuperAdmin) return true;
    // 3. Secondary admins can NEVER view the subAdmins management section
    if (sectionKey === 'subAdmins') return false;
    // 4. Sub-admin permissions check
    if (!currentSubAdmin || currentSubAdmin.status !== 'active' || !currentSubAdmin.permissions) return false;
    return !!currentSubAdmin.permissions[sectionKey as AdminSectionKey]?.canView;
  };

  const hasPermission = (
    sectionKey: AdminSectionKey | 'subAdmins', 
    action: 'canView' | 'canAdd' | 'canEdit' | 'canDelete'
  ) => {
    if (!currentAdminSession || isTenantMismatched) return false;
    // 1. Central Platform Master Admin setting check: if disabled centrally, block all actions
    if (!isSectionGloballyEnabled(sectionKey)) {
      return false;
    }
    // 1.5 Contributions & memberships ledger records are strictly non-deletable for all association admins
    if (sectionKey === 'contributions' && action === 'canDelete') {
      return false;
    }
    if (isSuperAdmin || isPlatformSuperAdmin) return true;
    if (sectionKey === 'subAdmins') return false;
    if (!currentSubAdmin || currentSubAdmin.status !== 'active' || !currentSubAdmin.permissions) return false;
    const p = currentSubAdmin.permissions[sectionKey as AdminSectionKey];
    return !!p?.[action];
  };

  // Resolve current active tenant object and subscription details
  const currentTenant = useMemo(() => {
    return getTenantById(activeTenantId || 'tenant_nour') || defaultTenants[0];
  }, [activeTenantId]);

  const tenantSubInfo = useMemo(() => {
    return getTenantSubscriptionDetails(currentTenant);
  }, [currentTenant]);

  const allSectionOrder: AdminTabType[] = [
    'overview', 'createAd', 'donationsBenefit', 'subscriptionRenewal', 'platformTutorials', 'platformSetupService', 'operations', 'campaigns', 'members', 'boardMembers', 'contributions', 'memberCard',
    'activities', 'branding', 'polls', 'uiElements', 'fields', 'settings',
    'audit', 'backup', 'subAdmins'
  ];

  // Determine initial active tab (supports direct URL query/hash AND saved pre-payment admin tab)
  const [activeAdminTab, setActiveAdminTab] = useState<AdminTabType>(() => {
    if (typeof window !== 'undefined') {
      try {
        const params = new URLSearchParams(window.location.search);
        const requestedSection = (params.get('adminTab') || params.get('section') || '').trim() as AdminTabType;
        if (requestedSection && allSectionOrder.includes(requestedSection)) {
          return requestedSection;
        }
        const hashSection = window.location.hash.replace(/^#\/?(admin\/)?/, '').trim() as AdminTabType;
        if (hashSection && allSectionOrder.includes(hashSection)) {
          return hashSection;
        }
        const savedTab = loadTenantAdminTabState(activeTenantId) as AdminTabType | null;
        if (savedTab && allSectionOrder.includes(savedTab)) {
          return savedTab;
        }
      } catch {}
    }

    for (const key of allSectionOrder) {
      if (!isSectionGloballyEnabled(key)) continue;
      if (isSuperAdmin || isPlatformSuperAdmin) {
        return key;
      }
      if (key !== 'subAdmins' && currentSubAdmin?.permissions?.[key as AdminSectionKey]?.canView) {
        return key;
      }
    }
    return 'overview';
  });

  useEffect(() => {
    if (activeTenantId && activeAdminTab) {
      saveTenantAdminTabState(activeTenantId, activeAdminTab);
    }
  }, [activeTenantId, activeAdminTab]);

  // Listen to direct URL navigation (popstate / hashchange) and post-payment tab restoration events
  useEffect(() => {
    const handleUrlChange = () => {
      try {
        const params = new URLSearchParams(window.location.search);
        const requestedSection = (params.get('adminTab') || params.get('section') || '').trim() as AdminTabType;
        if (requestedSection && allSectionOrder.includes(requestedSection)) {
          setActiveAdminTab(requestedSection);
          return;
        }
        const hashSection = window.location.hash.replace(/^#\/?(admin\/)?/, '').trim() as AdminTabType;
        if (hashSection && allSectionOrder.includes(hashSection)) {
          setActiveAdminTab(hashSection);
        }
      } catch {}
    };
    const handleRestoreAdminTab = (e: Event) => {
      const detail = (e as CustomEvent<{ adminTab?: string; tenantId?: string }>).detail;
      if (!detail?.adminTab) return;
      if (detail.tenantId && activeTenantId && detail.tenantId !== activeTenantId) return;
      const targetTab = detail.adminTab as AdminTabType;
      if (allSectionOrder.includes(targetTab)) {
        setActiveAdminTab(targetTab);
      }
    };
    window.addEventListener('popstate', handleUrlChange);
    window.addEventListener('hashchange', handleUrlChange);
    window.addEventListener(SYOMAX_RESTORE_ADMIN_TAB_EVENT, handleRestoreAdminTab);
    return () => {
      window.removeEventListener('popstate', handleUrlChange);
      window.removeEventListener('hashchange', handleUrlChange);
      window.removeEventListener(SYOMAX_RESTORE_ADMIN_TAB_EVENT, handleRestoreAdminTab);
    };
  }, [activeTenantId]);

  // Auto-fallback if currently active tab is not permitted for the logged-in Secondary Admin or gets disabled centrally
  useEffect(() => {
    if (!canViewSection(activeAdminTab)) {
      for (const key of allSectionOrder) {
        if (canViewSection(key)) {
          setActiveAdminTab(key);
          return;
        }
      }
    }
  }, [activeAdminTab, isSectionGloballyEnabled, currentAdminSession, currentSubAdmin, subAdmins]);

  const [isSidebarOpen, setIsSidebarOpen] = useState(false);
  const [sidebarSearch, setSidebarSearch] = useState('');

  // Structured catalogue of all 23 association sections for the sidebar navigation
  const sidebarCategories = useMemo(() => {
    const rawCategories: {
      categoryKey: string;
      categoryTitle: string;
      items: { key: AdminTabType; title: string; icon: React.ReactNode; isCore?: boolean }[];
    }[] = [
      {
        categoryKey: 'overview',
        categoryTitle: 'الرئيسية والإحصائيات',
        items: [
          { key: 'overview', title: 'نظرة عامة والإحصائيات العامة', icon: <LayoutDashboard className="w-4 h-4 text-emerald-600" />, isCore: true },
        ],
      },
      {
        categoryKey: 'financial',
        categoryTitle: 'المالية والمحاسبة',
        items: [
          { key: 'operations', title: 'جميع العمليات المالية (مداخيل ومصاريف)', icon: <TrendingUp className="w-4 h-4 text-emerald-600" />, isCore: true },
          { key: 'contributions', title: 'سجل المساهمات والانخراطات', icon: <Coins className="w-4 h-4 text-emerald-600" />, isCore: true },
          { key: 'donationsBenefit', title: 'اجعل منصتك ظاهرة للعموم للحصول على التبرعات المالية', icon: <Sparkles className="w-4 h-4 text-emerald-600" /> },
        ],
      },
      {
        categoryKey: 'activities',
        categoryTitle: 'الأنشطة والمشاريع',
        items: [
          { key: 'activities', title: 'أبرز الأعمال والأنشطة الخيرية', icon: <HeartHandshake className="w-4 h-4 text-emerald-600" />, isCore: true },
          { key: 'campaigns', title: 'حملة تبرع والمشاريع الخيرية', icon: <HeartHandshake className="w-4 h-4 text-amber-500" /> },
        ],
      },
      {
        categoryKey: 'members',
        categoryTitle: 'المنخرطون والمكتب المسير',
        items: [
          { key: 'members', title: 'إدارة وقائمة المنخرطين والاشتراكات', icon: <Users className="w-4 h-4 text-emerald-600" />, isCore: true },
          { key: 'boardMembers', title: 'أعضاء مكتب الجمعية', icon: <Award className="w-4 h-4 text-emerald-600" />, isCore: true },
          { key: 'fields', title: 'إدارة حقول تسجيل المنخرطين', icon: <SlidersHorizontal className="w-4 h-4 text-emerald-600" /> },
        ],
      },
      {
        categoryKey: 'branding',
        categoryTitle: 'الهوية والتخصيص',
        items: [
          { key: 'branding', title: 'شعار التطبيق وغلاف البانر وألوان الهوية', icon: <ImageIcon className="w-4 h-4 text-emerald-600" />, isCore: true },
          { key: 'memberCard', title: 'تعديل وصل / بطاقة المنخرط', icon: <CreditCard className="w-4 h-4 text-emerald-600" /> },
          { key: 'uiElements', title: 'إدارة ظهور أقسام الواجهة العامة', icon: <Eye className="w-4 h-4 text-emerald-600" /> },
        ],
      },
      {
        categoryKey: 'governance',
        categoryTitle: 'الحكامة والقرارات',
        items: [
          { key: 'polls', title: 'التصويت والقرارات التشاركية', icon: <Vote className="w-4 h-4 text-emerald-600" /> },
        ],
      },
      {
        categoryKey: 'marketing',
        categoryTitle: 'التسويق والإعلام',
        items: [
          { key: 'createAd', title: 'إنشاء إعلان وترويج الجمعية', icon: <Megaphone className="w-4 h-4 text-indigo-600" /> },
        ],
      },
      {
        categoryKey: 'security',
        categoryTitle: 'الأمان والإدارة',
        items: [
          { key: 'settings', title: 'بيانات الجمعية والإعدادات', icon: <Settings className="w-4 h-4 text-emerald-600" />, isCore: true },
          { key: 'subAdmins', title: 'إدارة أدمن من الدرجة الثانية', icon: <UserPlus className="w-4 h-4 text-emerald-600" /> },
          { key: 'audit', title: 'سجل التدقيق والرقابة الإدارية', icon: <History className="w-4 h-4 text-emerald-600" /> },
          { key: 'backup', title: 'النسخ الاحتياطي واسترجاع البيانات', icon: <Database className="w-4 h-4 text-emerald-600" /> },
          { key: 'subscriptionRenewal', title: 'تجديد الاشتراك ومعلومات المنظومة', icon: <RefreshCw className="w-4 h-4 text-indigo-600" /> },
          { key: 'platformTutorials', title: 'تعلم كيفية استخدام المنصة', icon: <GraduationCap className="w-4 h-4 text-indigo-600" /> },
          { key: 'platformSetupService', title: 'سنقوم بإعداد منصة جمعيتك نيابة عنك', icon: <Sparkles className="w-4 h-4 text-emerald-600" /> },
        ],
      },
    ];

    return rawCategories
      .map((cat) => ({
        ...cat,
        items: cat.items.filter((item) => {
          // Strictly filtered: If Master Platform Admin centrally disabled this section, it is NEVER shown in the sidebar
          if (!isSectionGloballyEnabled(item.key)) return false;
          if (item.key === 'subAdmins' && !isSuperAdmin) return false;
          return canViewSection(item.key);
        }),
      }))
      .filter((cat) => cat.items.length > 0);
  }, [isSectionGloballyEnabled, isSuperAdmin, currentSubAdmin]);

  const totalVisibleSectionsCount = useMemo(() => {
    return sidebarCategories.reduce((acc, cat) => acc + cat.items.length, 0);
  }, [sidebarCategories]);

  const isRtl = lang === 'ar';
  const BackArrow = isRtl ? ArrowRight : ArrowLeft;

  const getActiveSectionInfo = (tab: AdminTabType): { title: string; icon: React.ReactNode } => {
    switch (tab) {
      case 'createAd':
        return { title: tr('إنشاء إعلان وترويج الجمعية', lang), icon: <Megaphone className="w-4 h-4 text-indigo-600" /> };
      case 'donationsBenefit':
        return { title: tr('اجعل منصتك ظاهرة للعموم للحصول على التبرعات المالية', lang), icon: <HeartHandshake className="w-4 h-4 text-emerald-600" /> };
      case 'subscriptionRenewal':
        return { title: tr('تجديد الاشتراك ومعلومات المنظومة', lang), icon: <RefreshCw className="w-4 h-4 text-indigo-600" /> };
      case 'platformTutorials':
        return { title: tr('تعلم كيفية استخدام المنصة', lang), icon: <GraduationCap className="w-4 h-4 text-indigo-600" /> };
      case 'platformSetupService':
        return { title: tr('سنقوم بإعداد منصة جمعيتك نيابة عنك', lang), icon: <Sparkles className="w-4 h-4 text-emerald-600" /> };
      case 'subAdmins':
        return { title: tr('إدارة أدمن من الدرجة الثانية', lang), icon: <UserPlus className="w-4 h-4 text-emerald-600" /> };
      case 'operations':
        return { title: t.manageFinances || tr('جميع العمليات المالية (مداخيل ومصاريف)', lang), icon: <TrendingUp className="w-4 h-4 text-emerald-600" /> };
      case 'campaigns':
        return { title: t.campaignsSection || tr('حملة تبرع', lang), icon: <HeartHandshake className="w-4 h-4 text-amber-500" /> };
      case 'members':
        return { title: t.manageMembers || tr('إدارة المنخرطين', lang), icon: <Users className="w-4 h-4 text-emerald-600" /> };
      case 'boardMembers':
        return { title: t.boardMembers || tr('أعضاء المكتب المسير', lang), icon: <Award className="w-4 h-4 text-emerald-600" /> };
      case 'contributions':
        return { title: t.manageContributions || tr('إدارة المساهمات', lang), icon: <CreditCard className="w-4 h-4 text-emerald-600" /> };
      case 'memberCard':
        return { title: t.manageMemberCard || tr('تخصيص بطاقة الانخراط', lang), icon: <CreditCard className="w-4 h-4 text-emerald-600" /> };
      case 'activities':
        return { title: t.manageFeaturedActivitiesTitle || tr('أبرز الأعمال والأنشطة الخيرية', lang), icon: <HeartHandshake className="w-4 h-4 text-emerald-600" /> };
      case 'branding':
        return { title: t.manageBrandingTitle || tr('شعار التطبيق وغلاف البانر', lang), icon: <ImageIcon className="w-4 h-4 text-emerald-600" /> };
      case 'polls':
        return { title: t.polls || tr('التصويت والقرارات', lang), icon: <Vote className="w-4 h-4 text-emerald-600" /> };
      case 'uiElements':
        return { title: t.manageUIElements || tr('إدارة ظهور أقسام الواجهة', lang), icon: <Eye className="w-4 h-4 text-emerald-600" /> };
      case 'fields':
        return { title: t.manageRegistrationFields || tr('حقول استمارة الانخراط', lang), icon: <SlidersHorizontal className="w-4 h-4 text-emerald-600" /> };
      case 'settings':
        return { title: t.associationSettings || tr('إعدادات الجمعية والتواصل', lang), icon: <Settings className="w-4 h-4 text-emerald-600" /> };
      case 'audit':
        return { title: t.auditTrailTitle || tr('سجل العمليات والرقابة', lang), icon: <History className="w-4 h-4 text-emerald-600" /> };
      case 'backup':
        return { title: t.backupAndRestore || tr('النسخ الاحتياطي والاستعادة', lang), icon: <Database className="w-4 h-4 text-emerald-600" /> };
      default:
        return { title: t.adminDashboard || tr('لوحة التحكم الإدارية', lang), icon: <LayoutDashboard className="w-4 h-4 text-emerald-600" /> };
    }
  };

  const resolveAccountUsername = (sourceSettings: AssociationSettings): string => {
    if (typeof sourceSettings.adminUsername === 'string' && sourceSettings.adminUsername.trim()) {
      return sourceSettings.adminUsername.trim();
    }
    const tid = activeTenantId && activeTenantId !== 'portal' ? activeTenantId : 'tenant_nour';
    return getOwnerUsernameForTenant(tid);
  };

  const initialResolvedBank = resolveEffectiveBankSettings(settings);
  const [formData, setFormData] = useState<AssociationSettings>({
    ...settings,
    adminUsername: resolveAccountUsername(settings),
    ribBank: initialResolvedBank.ribBank,
    ibanBank: initialResolvedBank.ibanBank,
    bankName: initialResolvedBank.bankName,
    associationDomains: normalizeAssociationDomains(settings.associationDomains),
  });
  const [savedSuccess, setSavedSuccess] = useState(false);
  const [isDomainsDropdownOpen, setIsDomainsDropdownOpen] = useState(false);
  const [domainsSearchQuery, setDomainsSearchQuery] = useState('');

  // Dedicated password state (isolated from formData so external settings refreshes never wipe typed passwords)
  const [newAdminPassword, setNewAdminPassword] = useState('');
  const [confirmAdminPassword, setConfirmAdminPassword] = useState('');
  const [showNewAdminPassword, setShowNewAdminPassword] = useState(false);
  const [showConfirmAdminPassword, setShowConfirmAdminPassword] = useState(false);
  const [isSavingPassword, setIsSavingPassword] = useState(false);
  const [passwordSuccessMsg, setPasswordSuccessMsg] = useState('');
  const [passwordErrorMsg, setPasswordErrorMsg] = useState('');

  // Reset password fields only when switching between different associations
  useEffect(() => {
    setNewAdminPassword('');
    setConfirmAdminPassword('');
    setShowNewAdminPassword(false);
    setShowConfirmAdminPassword(false);
    setPasswordSuccessMsg('');
    setPasswordErrorMsg('');
  }, [activeTenantId]);

  // Keep formData in sync whenever external settings or active tenant change
  useEffect(() => {
    const resolvedBank = resolveEffectiveBankSettings(settings);
    setFormData({
      ...settings,
      adminPin: '',
      adminUsername: resolveAccountUsername(settings),
      ribBank: resolvedBank.ribBank,
      ibanBank: resolvedBank.ibanBank,
      bankName: resolvedBank.bankName,
      associationDomains: normalizeAssociationDomains(settings.associationDomains),
    });
  }, [settings, activeTenantId]);

  const effectiveSettingsTenantId = activeTenantId || currentTenant?.id || 'tenant_nour';
  const canEditOwnerPassword =
    isSuperAdmin &&
    (currentAdminSession?.type !== 'sub_admin' && currentAdminSession?.role !== 'secondary_admin');

  // Automatic real-time password match validation (applies uniformly across all associations)
  const trimmedNewAdminPassword = newAdminPassword.trim();
  const trimmedConfirmAdminPassword = confirmAdminPassword.trim();
  const isPasswordDraftActive = trimmedNewAdminPassword.length > 0 || trimmedConfirmAdminPassword.length > 0;
  const isPasswordMismatch =
    (trimmedNewAdminPassword.length > 0 &&
      trimmedConfirmAdminPassword.length > 0 &&
      trimmedNewAdminPassword !== trimmedConfirmAdminPassword) ||
    (trimmedNewAdminPassword.length === 0 && trimmedConfirmAdminPassword.length > 0);
  const isConfirmPasswordMissing =
    trimmedNewAdminPassword.length > 0 && trimmedConfirmAdminPassword.length === 0;
  const isPasswordTooShort = trimmedNewAdminPassword.length > 0 && trimmedNewAdminPassword.length < 6;
  const isPasswordMatchReady =
    trimmedNewAdminPassword.length >= 6 &&
    trimmedConfirmAdminPassword.length > 0 &&
    trimmedNewAdminPassword === trimmedConfirmAdminPassword;

  const focusPasswordConfirmField = () => {
    try {
      const el = document.getElementById('admin-settings-confirm-password-input');
      el?.scrollIntoView({ behavior: 'smooth', block: 'center' });
      el?.focus();
    } catch {
      // Ignore scroll/focus errors in non-DOM environments
    }
  };

  const handleChangePasswordDirect = async (): Promise<boolean> => {
    setPasswordErrorMsg('');
    setPasswordSuccessMsg('');

    const cleanNew = newAdminPassword.trim();
    const cleanConfirm = confirmAdminPassword.trim();

    if (!cleanNew && cleanConfirm) {
      const msg = tr('كلمتا المرور غير متطابقتين، يرجى التأكد وإعادة المحاولة', lang);
      setPasswordErrorMsg(msg);
      addToast?.('error', msg);
      focusPasswordConfirmField();
      return false;
    }
    if (!cleanNew) {
      setPasswordErrorMsg(tr('يرجى إدخال كلمة المرور الجديدة أولاً.', lang));
      return false;
    }
    if (cleanNew.length < 6) {
      const msg = tr('يجب أن تتكون كلمة المرور الجديدة من 6 أحرف أو أرقام على الأقل.', lang);
      setPasswordErrorMsg(msg);
      addToast?.('error', msg);
      return false;
    }
    if (cleanNew.length > 128) {
      const msg = tr('كلمة المرور طويلة جداً (الحد الأقصى 128 حرفاً).', lang);
      setPasswordErrorMsg(msg);
      addToast?.('error', msg);
      return false;
    }
    if (cleanConfirm !== cleanNew) {
      const msg = tr('كلمتا المرور غير متطابقتين، يرجى التأكد وإعادة المحاولة', lang);
      setPasswordErrorMsg(msg);
      addToast?.('error', msg);
      focusPasswordConfirmField();
      return false;
    }

    setIsSavingPassword(true);
    try {
      const res = await apiChangeTenantPassword({
        tenantId: effectiveSettingsTenantId,
        newPassword: cleanNew,
        confirmPassword: cleanConfirm,
      });

      if (!res.success) {
        const errMsg = res.error || tr('تعذر تحديث كلمة المرور. يرجى المحاولة مرة أخرى.', lang);
        setPasswordErrorMsg(errMsg);
        addToast?.('error', errMsg);
        return false;
      }

      const okMsg =
        res.message ||
        tr('تم تحديث كلمة المرور وتفعيلها بنجاح في نظام المصادقة (Firebase Authentication).', lang);
      setNewAdminPassword('');
      setConfirmAdminPassword('');
      setShowNewAdminPassword(false);
      setShowConfirmAdminPassword(false);
      setPasswordSuccessMsg(okMsg);
      addToast?.('success', okMsg);
      return true;
    } finally {
      setIsSavingPassword(false);
    }
  };

  const selectedDomains = useMemo(
    () => normalizeAssociationDomains(formData.associationDomains),
    [formData.associationDomains]
  );

  const isAllDomainsSelected =
    selectedDomains.length === 1 && selectedDomains[0] === ALL_ASSOCIATION_DOMAINS;

  const filteredSpecificDomains = useMemo(() => {
    const q = domainsSearchQuery.trim();
    if (!q) return ASSOCIATION_SPECIFIC_DOMAINS;
    return ASSOCIATION_SPECIFIC_DOMAINS.filter((d) => d.includes(q));
  }, [domainsSearchQuery]);

  const handleToggleDomainOption = (domain: string) => {
    setFormData((prev) => ({
      ...prev,
      associationDomains: toggleAssociationDomain(prev.associationDomains, domain),
    }));
  };

  const handleSettingsSubmit = async (e: React.FormEvent) => {
    e.preventDefault();

    // If the admin typed a new password inside the settings form, update it authoritatively in Firebase Auth first
    if (newAdminPassword.trim() || confirmAdminPassword.trim()) {
      const passOk = await handleChangePasswordDirect();
      if (!passOk) {
        return;
      }
    }

    const resolvedBank = resolveEffectiveBankSettings(formData, settings);
    const selectedCurrDef = formData.currencyCode
      ? getCurrencyByCode(formData.currencyCode)
      : resolveAssociationCurrency(formData, formData.country || currentTenant?.country);
    const trimmedUsername =
      typeof formData.adminUsername === 'string'
        ? formData.adminUsername.trim()
        : resolveAccountUsername(settings);
    const mergedSettings: AssociationSettings = {
      ...settings,
      ...formData,
      adminPin: '',
      currency: selectedCurrDef.shortAr,
      currencyFr: selectedCurrDef.shortFr,
      currencyEn: selectedCurrDef.code,
      currencyCode: selectedCurrDef.code,
      adminUsername: trimmedUsername,
      ribBank: resolvedBank.ribBank,
      ibanBank: resolvedBank.ibanBank,
      bankName: resolvedBank.bankName,
      associationDomains: normalizeAssociationDomains(formData.associationDomains),
      // Preserve critical branding settings so they are never erased
      logoUrl: formData.logoUrl !== undefined ? formData.logoUrl : settings.logoUrl,
      bannerImageUrl: formData.bannerImageUrl !== undefined ? formData.bannerImageUrl : settings.bannerImageUrl,
      bannerDarknessOverlay: settings.bannerDarknessOverlay !== undefined ? settings.bannerDarknessOverlay : 40,
      heroBadgeText: settings.heroBadgeText || '',
      heroBadgeTextFr: settings.heroBadgeTextFr,
      heroBadgeTextEn: settings.heroBadgeTextEn,
      themeColors: {
        ...defaultStoreThemeColors,
        ...(settings.themeColors || {}),
        ...(formData.themeColors || {}),
      },
    };
    const ok = await onUpdateSettings(mergedSettings);
    if (ok !== false) {
      setSavedSuccess(true);
      setIsDomainsDropdownOpen(false);
      setTimeout(() => setSavedSuccess(false), 3000);
    }
  };

  const handleSaveLanguageAndCurrency = async () => {
    const resolvedBank = resolveEffectiveBankSettings(formData, settings);
    const effectiveCountry = formData.country || currentTenant?.country || settings.country || 'المغرب';
    const selectedCurrDef = formData.currencyCode
      ? getCurrencyByCode(formData.currencyCode)
      : getCurrencyForCountry(effectiveCountry);
    const nextLang = formData.defaultLanguage || getDefaultLanguageForCountry(effectiveCountry);
    const mergedSettings: AssociationSettings = {
      ...settings,
      ...formData,
      adminPin: '',
      country: effectiveCountry,
      defaultLanguage: nextLang,
      isAutoLanguage: formData.isAutoLanguage ?? false,
      currency: selectedCurrDef.shortAr,
      currencyFr: selectedCurrDef.shortFr,
      currencyEn: selectedCurrDef.code,
      currencyCode: selectedCurrDef.code,
      isAutoCurrency: formData.isAutoCurrency ?? false,
      ribBank: resolvedBank.ribBank,
      ibanBank: resolvedBank.ibanBank,
      bankName: resolvedBank.bankName,
      associationDomains: normalizeAssociationDomains(formData.associationDomains),
    };
    const ok = await onUpdateSettings(mergedSettings);
    if (ok !== false) {
      clearScopeOverride(activeTenantId || currentTenant?.id);
      setSavedSuccess(true);
      setTimeout(() => setSavedSuccess(false), 3000);
      addToast?.('success', tr('تم حفظ واعتماد إعدادات اللغة والعملة بشكل دائم.', nextLang));
    }
  };

  const handleResetLanguageAndCurrencyToAuto = async () => {
    const resolvedBank = resolveEffectiveBankSettings(formData, settings);
    const effectiveCountry = formData.country || currentTenant?.country || settings.country || 'المغرب';
    const autoLang = getDefaultLanguageForCountry(effectiveCountry);
    const autoCurr = getCurrencyForCountry(effectiveCountry);

    const nextFormData: AssociationSettings = {
      ...formData,
      adminPin: '',
      country: effectiveCountry,
      defaultLanguage: autoLang,
      isAutoLanguage: true,
      currency: autoCurr.shortAr,
      currencyFr: autoCurr.shortFr,
      currencyEn: autoCurr.code,
      currencyCode: autoCurr.code,
      isAutoCurrency: true,
    };
    setFormData(nextFormData);

    const mergedSettings: AssociationSettings = {
      ...settings,
      ...nextFormData,
      adminPin: '',
      ribBank: resolvedBank.ribBank,
      ibanBank: resolvedBank.ibanBank,
      bankName: resolvedBank.bankName,
      associationDomains: normalizeAssociationDomains(formData.associationDomains),
    };
    const ok = await onUpdateSettings(mergedSettings);
    if (ok !== false) {
      clearScopeOverride(activeTenantId || currentTenant?.id);
      setSavedSuccess(true);
      setTimeout(() => setSavedSuccess(false), 3000);
      addToast?.('info', tr('تمت استعادة اللغة والعملة التلقائيتين حسب بلد الجمعية بنجاح.', autoLang));
    }
  };

  const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (file) {
      onImportBackup(file);
    }
  };

  const effectiveUnifiedFinancials = useMemo(() => {
    if (propUnifiedFinancials) return propUnifiedFinancials;
    return calculateUnifiedAssociationFinancials({
      operations,
      contributions,
      campaignContributions,
      contributionTypes,
      campaigns,
      tenantId: activeTenantId,
    });
  }, [
    propUnifiedFinancials,
    operations,
    contributions,
    campaignContributions,
    contributionTypes,
    campaigns,
    activeTenantId,
  ]);

  const totalIncomes = propTotalIncomes !== undefined ? propTotalIncomes : effectiveUnifiedFinancials.totalIncomes;
  const totalExpenses = propTotalExpenses !== undefined ? propTotalExpenses : effectiveUnifiedFinancials.totalExpenses;
  const totalPendingContributions = effectiveUnifiedFinancials.metrics.totalPendingAmount;
  const pendingFinancialContributionsCount = useMemo(
    () =>
      effectiveUnifiedFinancials.contributions.filter(
        (c) =>
          c.status === 'pending' &&
          c.isFinancial !== false &&
          Number.isFinite(Number(c.amount)) &&
          Math.abs(Number(c.amount)) > 0
      ).length,
    [effectiveUnifiedFinancials.contributions]
  );
  const balance = propCurrentBalance !== undefined ? propCurrentBalance : effectiveUnifiedFinancials.currentBalance;
  const assocCurrency = useMemo(() => resolveAssociationCurrency(settings), [settings]);
  const localizedTenantName = getLocalizedAssociationName(currentTenant, lang) || getLocalizedAssociationName(settings, lang) || currentTenant?.name || settings.name;

  return (
    <div className="space-y-6" dir={isRtl ? 'rtl' : 'ltr'}>
      {/* Super Admin Notice if Association is Suspended or Pending */}
      {currentAdminSession?.isMasterPlatformAdmin && currentTenant && (currentTenant.status === 'inactive' || currentTenant.status === 'pending_activation') && (
        <div className={`p-4 rounded-2xl border flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-xs font-bold ${
          currentTenant.status === 'inactive'
            ? 'bg-rose-500/10 border-rose-500/30 text-rose-300'
            : 'bg-amber-500/10 border-amber-500/30 text-amber-300'
        }`}>
          <div className="flex items-center gap-2.5">
            <ShieldAlert className="w-5 h-5 flex-shrink-0 text-amber-400" />
            <span>
              {currentTenant.status === 'inactive'
                ? `${tr('تنبيه إداري: هذه الجمعية معطلة حالياً عن العرض العام للمستخدمين.', lang)} (${localizedTenantName}) ${tr('أنت تتصفح لوحة التحكم وتدير بياناتها بصفتك الأدمن الرئيسي للمنصة.', lang)}`
                : `${tr('تنبيه إداري: هذه الجمعية في انتظار إتمام التفعيل.', lang)} (${localizedTenantName}) ${tr('أنت تتصفح لوحة التحكم وتدير بياناتها بصفتك الأدمن الرئيسي للمنصة.', lang)}`
              }
            </span>
          </div>
          {onBackToMasterAdmin && (
            <button
              type="button"
              onClick={onBackToMasterAdmin}
              className="px-3 py-1.5 bg-slate-800 hover:bg-slate-700 text-amber-300 border border-amber-500/30 rounded-xl transition-all flex items-center gap-1.5 cursor-pointer whitespace-nowrap text-xs shadow-xs self-end sm:self-auto"
            >
              <ShieldCheck className="w-4 h-4 text-amber-400" />
              <span>{tr('العودة للإدارة العامة للمنصة', lang)}</span>
            </button>
          )}
        </div>
      )}

      {/* Admin Header */}
      <div className="bg-gradient-to-r from-slate-900 via-slate-800 to-slate-900 text-white p-6 rounded-3xl shadow-lg border border-slate-700/50 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div className="flex items-center gap-3.5">
          <div className={`p-3 rounded-2xl border ${
            currentAdminSession?.isMasterPlatformAdmin
              ? 'bg-amber-500/20 border-amber-500/40 text-amber-400'
              : isSuperAdmin
                ? 'bg-emerald-500/20 border-emerald-500/30 text-emerald-400'
                : 'bg-blue-500/20 border-blue-500/30 text-blue-300'
          }`}>
            {currentAdminSession?.isMasterPlatformAdmin ? (
              <ShieldCheck className="w-7 h-7 text-amber-400" />
            ) : isSuperAdmin ? (
              <ShieldCheck className="w-7 h-7" />
            ) : (
              <Key className="w-7 h-7" />
            )}
          </div>
          <div>
            <div className="flex items-center gap-2">
              <span className={`text-[11px] font-black uppercase tracking-wider px-2.5 py-0.5 rounded-full border ${
                currentAdminSession?.isMasterPlatformAdmin
                  ? 'text-amber-300 bg-amber-950/80 border-amber-500/40'
                  : isSuperAdmin 
                    ? 'text-emerald-300 bg-emerald-950/80 border-emerald-500/40'
                    : 'text-blue-300 bg-blue-950/80 border-blue-500/40'
              }`}>
                {currentAdminSession?.isMasterPlatformAdmin
                  ? tr('الأدمن الرئيسي للمنصة (Master Admin) - صلاحيات الإدارة العامة', lang)
                  : isSuperAdmin
                    ? tr('الأدمن الرئيسي (Super Admin) - صلاحيات كاملة', lang)
                    : tr('أدمن من الدرجة الثانية - صلاحيات مخصصة', lang)}
              </span>
              {!isSuperAdmin && (currentSubAdmin || currentAdminSession) && (
                <span className="text-xs text-slate-300 font-bold flex items-center gap-1.5 flex-wrap">
                  <span>{currentSubAdmin?.fullName || currentAdminSession?.fullName}</span>
                  {(currentSubAdmin?.username || currentAdminSession?.username) && (
                    <span className="font-mono text-blue-300 bg-blue-950/60 px-2 py-0.5 rounded-md border border-blue-500/30 text-[11px]" dir="ltr">
                      @{currentSubAdmin?.username || currentAdminSession?.username}
                    </span>
                  )}
                  {(currentSubAdmin?.phone || currentAdminSession?.phone) && (
                    <span className="font-mono text-slate-400 text-[11px]" dir="ltr">
                      ({currentSubAdmin?.phone || currentAdminSession?.phone})
                    </span>
                  )}
                </span>
              )}
            </div>
            <h2 className="text-xl font-bold mt-1.5">{t.adminDashboard}</h2>
            <p className="text-xs text-slate-300">
              {currentAdminSession?.isMasterPlatformAdmin
                ? tr('مرحباً بك! أنت تدير هذه الجمعية بصلاحيات الأدمن الرئيسي الشاملة للإدارة العامة للمنصة.', lang)
                : isSuperAdmin
                  ? t.adminWelcome
                  : tr('مرحباً بك! الأقسام والأزرار المتاحة مطابقة بدقة للصلاحيات الممنوحة لك من طرف الأدمن الرئيسي.', lang)}
            </p>
          </div>
        </div>

        {/* Quick Add Buttons, Language Switcher, Return to Overview & Logout Button */}
        <div className="flex flex-wrap items-center gap-2">
          <LanguageSwitcher variant="dark" compact />
          {currentAdminSession?.isMasterPlatformAdmin && onBackToMasterAdmin && (
            <button
              type="button"
              onClick={onBackToMasterAdmin}
              className="flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-amber-500 hover:bg-amber-400 text-slate-950 text-xs font-black transition-all shadow-xs cursor-pointer"
              title={tr('الرجوع إلى لوحة الإدارة العامة للمنصة', lang)}
            >
              <ShieldCheck className="w-4 h-4 text-slate-950" />
              <span>{tr('العودة للإدارة العامة', lang)}</span>
            </button>
          )}
          {activeAdminTab !== 'overview' && (
            <button
              type="button"
              id="admin-header-back-to-overview-btn"
              onClick={() => {
                setActiveAdminTab('overview');
                window.scrollTo({ top: 0, behavior: 'smooth' });
              }}
              className="flex items-center gap-2 px-3.5 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-bold transition-all shadow-xs cursor-pointer group"
              title={t.backToAdminDashboard || tr('الرجوع إلى لوحة التحكم الإدارية', lang)}
            >
              <BackArrow className="w-4 h-4 transition-transform group-hover:-translate-x-1 rtl:group-hover:translate-x-1" />
              <span>{t.backToAdminDashboardShort || tr('الرجوع للوحة التحكم', lang)}</span>
            </button>
          )}
          {hasPermission('members', 'canAdd') && (
            <button
              onClick={onOpenAddMember}
              className="flex items-center gap-1.5 px-3 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-bold transition-colors shadow-xs cursor-pointer"
            >
              <PlusCircle className="w-4 h-4" />
              <span>{t.addMember}</span>
            </button>
          )}

          {hasPermission('operations', 'canAdd') && (
            <button
              onClick={onOpenAddOperation}
              className="flex items-center gap-1.5 px-3 py-2 rounded-xl bg-slate-700 hover:bg-slate-600 text-white text-xs font-bold transition-colors shadow-xs cursor-pointer"
            >
              <PlusCircle className="w-4 h-4 text-emerald-400" />
              <span>{tr('تسجيل عملية مالية', lang)}</span>
            </button>
          )}

          {hasPermission('activities', 'canAdd') && (
            <button
              onClick={onOpenAddActivity}
              className="flex items-center gap-1.5 px-3 py-2 rounded-xl bg-slate-700 hover:bg-slate-600 text-white text-xs font-bold transition-colors shadow-xs cursor-pointer"
            >
              <PlusCircle className="w-4 h-4 text-emerald-400" />
              <span>{t.addActivity}</span>
            </button>
          )}

          {onLogoutAdmin && (
            <button
              type="button"
              id="admin-header-logout-btn"
              onClick={onLogoutAdmin}
              className="flex items-center gap-2 px-4 py-2 rounded-xl bg-rose-600 hover:bg-rose-500 active:bg-rose-700 text-white text-xs font-black transition-all shadow-sm hover:shadow cursor-pointer border border-rose-400/30"
              title={tr('تسجيل الخروج وإنهاء جلسة الدخول الحالية بشكل آمن', lang)}
            >
              <LogOut className="w-4 h-4" />
              <span>{tr('تسجيل الخروج', lang)}</span>
            </button>
          )}
        </div>
      </div>

      {/* Dedicated Secondary Admin Account Bar */}
      {!isSuperAdmin && (currentSubAdmin || currentAdminSession) && (
        <div
          id="secondary-admin-account-card"
          className="bg-white rounded-2xl border border-blue-200/80 shadow-xs p-4 sm:p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-4"
          dir={isRtl ? 'rtl' : 'ltr'}
        >
          <div className="flex items-start sm:items-center gap-3.5">
            <div className="w-12 h-12 rounded-2xl bg-blue-50 border border-blue-200 text-blue-600 flex items-center justify-center shrink-0 shadow-2xs">
              <User className="w-6 h-6" />
            </div>
            <div className="space-y-1">
              <div className="flex items-center gap-2 flex-wrap">
                <h3 className="font-black text-slate-900 text-sm sm:text-base">
                  {tr('حساب الأدمن من الدرجة الثانية:', lang)} {currentSubAdmin?.fullName || currentAdminSession?.fullName}
                </h3>
                <span className="px-2.5 py-0.5 rounded-full text-[11px] font-bold bg-emerald-50 text-emerald-700 border border-emerald-200 flex items-center gap-1">
                  <span className="w-1.5 h-1.5 rounded-full bg-emerald-500 animate-pulse" />
                  <span>{tr('جلسة نشطة • صلاحيات مفعلة', lang)}</span>
                </span>
              </div>
              <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-slate-600">
                {(currentSubAdmin?.username || currentAdminSession?.username) && (
                  <span className="flex items-center gap-1">
                    <span className="text-slate-400 font-semibold">{tr('اسم المستخدم:', lang)}</span>
                    <span className="font-mono font-bold text-blue-700 bg-blue-50 px-1.5 py-0.5 rounded border border-blue-200/60" dir="ltr">
                      {currentSubAdmin?.username || currentAdminSession?.username}
                    </span>
                  </span>
                )}
                {(currentSubAdmin?.phone || currentAdminSession?.phone) && (
                  <span className="flex items-center gap-1">
                    <span className="text-slate-400 font-semibold">{tr('رقم الهاتف:', lang)}</span>
                    <span className="font-mono font-semibold text-slate-700" dir="ltr">
                      {currentSubAdmin?.phone || currentAdminSession?.phone}
                    </span>
                  </span>
                )}
                <span className="flex items-center gap-1">
                  <span className="text-slate-400 font-semibold">{tr('الأقسام المصرح بها:', lang)}</span>
                  <span className="font-bold text-emerald-700">{totalVisibleSectionsCount} {tr('أقسام', lang)}</span>
                </span>
              </div>
            </div>
          </div>

          {onLogoutAdmin && (
            <button
              type="button"
              id="secondary-admin-account-logout-btn"
              onClick={onLogoutAdmin}
              className="w-full sm:w-auto inline-flex items-center justify-center gap-2 px-5 py-2.5 rounded-xl bg-rose-600 hover:bg-rose-700 active:bg-rose-800 text-white font-black text-xs sm:text-sm shadow-sm hover:shadow transition-all cursor-pointer shrink-0"
              title={tr('إنهاء الجلسة الحالية وتسجيل الخروج إلى صفحة تسجيل الدخول', lang)}
            >
              <LogOut className="w-4 h-4" />
              <span>{tr('تسجيل الخروج', lang)}</span>
            </button>
          )}
        </div>
      )}

      {/* Admin Top Bar: Overview (Stats), Sidebar Drawer Trigger, Active Section Indicator, and Quick Logout */}
      <div className="flex items-center justify-between gap-2 border-b border-slate-200 pb-2 overflow-x-auto">
        <div className="flex items-center gap-2">
          {/* Sidebar Toggle Button */}
          <button
            type="button"
            id="admin-toggle-sidebar-btn"
            onClick={() => setIsSidebarOpen((prev) => !prev)}
            className="flex items-center gap-2 px-3.5 py-2 rounded-xl bg-slate-900 hover:bg-slate-800 text-white text-xs font-bold transition-all shadow-xs cursor-pointer group"
            title={tr('فتح القائمة الجانبية لأقسام لوحة التحكم', lang)}
          >
            <Menu className="w-4 h-4 text-emerald-400 group-hover:scale-110 transition-transform" />
            <span className="hidden sm:inline">{tr('القائمة الجانبية للأقسام', lang)}</span>
            <span className="sm:hidden">{tr('الأقسام', lang)}</span>
            <span className="px-2 py-0.5 rounded-full text-[10px] bg-emerald-500/20 text-emerald-300 border border-emerald-500/30 font-mono font-bold">
              {totalVisibleSectionsCount}
            </span>
          </button>

          {canViewSection('overview') && (
            <button
              onClick={() => {
                setActiveAdminTab('overview');
                window.scrollTo({ top: 0, behavior: 'smooth' });
              }}
              className={`flex items-center gap-2 px-4 py-2 rounded-xl text-xs sm:text-sm font-bold transition-all whitespace-nowrap ${
                activeAdminTab === 'overview'
                  ? 'bg-emerald-600 text-white shadow-xs'
                  : 'bg-white text-slate-600 hover:bg-slate-100 border border-slate-200'
              }`}
            >
              <TrendingUp className="w-4 h-4" />
              <span>{t.adminStats}</span>
            </button>
          )}

          {activeAdminTab !== 'overview' && (
            <div className="flex items-center gap-2 px-3 py-1.5 rounded-xl bg-emerald-50 border border-emerald-200 text-emerald-800 text-xs font-bold">
              {getActiveSectionInfo(activeAdminTab).icon}
              <span>{getActiveSectionInfo(activeAdminTab).title}</span>
            </div>
          )}
        </div>

        {onLogoutAdmin && (
          <button
            type="button"
            id="admin-topbar-logout-btn"
            onClick={onLogoutAdmin}
            className="flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-rose-50 hover:bg-rose-600 text-rose-700 hover:text-white border border-rose-200 hover:border-rose-600 text-xs font-bold transition-all whitespace-nowrap cursor-pointer shrink-0"
            title={tr('تسجيل الخروج وإنهاء الجلسة الحالية', lang)}
          >
            <LogOut className="w-3.5 h-3.5" />
            <span>{tr('تسجيل الخروج', lang)}</span>
          </button>
        )}
      </div>

      {/* Comprehensive Sidebar Drawer for Association Sections */}
      {isSidebarOpen && (
        <div className="fixed inset-0 z-50 overflow-hidden animate-fade-in" dir={isRtl ? 'rtl' : 'ltr'}>
          {/* Backdrop overlay */}
          <div
            className="fixed inset-0 bg-slate-950/60 backdrop-blur-xs transition-opacity cursor-pointer"
            onClick={() => setIsSidebarOpen(false)}
          />

          <div className="fixed inset-y-0 start-0 max-w-full flex pe-10 pointer-events-none">
            <div className="w-screen max-w-sm sm:max-w-md bg-white shadow-2xl flex flex-col border-e border-slate-200 pointer-events-auto">
              {/* Sidebar Header */}
              <div className="p-4 bg-gradient-to-r from-slate-900 via-slate-800 to-slate-900 text-white flex items-center justify-between border-b border-slate-700">
                <div className="flex items-center gap-2.5">
                  <div className="p-2 rounded-xl bg-emerald-500/20 text-emerald-400 border border-emerald-500/30">
                    <Layers className="w-5 h-5" />
                  </div>
                  <div>
                    <h3 className="font-black text-sm text-white">{tr('القائمة الجانبية للأقسام', lang)}</h3>
                    <p className="text-[11px] text-slate-300">
                      {totalVisibleSectionsCount} {tr('قسم متاح ومفعّل حالياً', lang)}
                    </p>
                  </div>
                </div>

                <button
                  type="button"
                  onClick={() => setIsSidebarOpen(false)}
                  className="p-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-300 hover:text-white transition-colors cursor-pointer"
                  title={tr('إغلاق القائمة الجانبية', lang)}
                >
                  <X className="w-5 h-5" />
                </button>
              </div>

              {/* Search input in sidebar */}
              <div className="p-3 bg-slate-50 border-b border-slate-200">
                <div className="relative">
                  <input
                    type="text"
                    value={sidebarSearch}
                    onChange={(e) => setSidebarSearch(e.target.value)}
                    placeholder={tr('ابحث في الأقسام المتاحة...', lang)}
                    className="w-full bg-white border border-slate-300 rounded-xl py-2 px-3 ps-8 text-xs focus:border-emerald-600 focus:outline-hidden"
                  />
                  <Layers className="w-4 h-4 text-slate-400 absolute start-2.5 top-2.5" />
                  {sidebarSearch && (
                    <button
                      type="button"
                      onClick={() => setSidebarSearch('')}
                      className="absolute end-2.5 top-2.5 text-xs text-slate-400 hover:text-slate-600 font-bold"
                    >
                      ✕
                    </button>
                  )}
                </div>
              </div>

              {/* Sidebar Categories & Sections List */}
              <div className="flex-1 overflow-y-auto p-4 space-y-5">
                {sidebarCategories.map((category) => {
                  const translatedCatTitle = tr(category.categoryTitle, lang);
                  const filteredItems = category.items.filter((item) => {
                    if (!sidebarSearch.trim()) return true;
                    const q = sidebarSearch.toLowerCase().trim();
                    return (
                      item.title.toLowerCase().includes(q) ||
                      tr(item.title, lang).toLowerCase().includes(q)
                    );
                  });

                  if (filteredItems.length === 0) return null;

                  return (
                    <div key={category.categoryKey} className="space-y-1.5">
                      <div className="flex items-center justify-between text-[11px] font-bold text-slate-400 px-2 pb-1 border-b border-slate-100">
                        <span>{translatedCatTitle}</span>
                        <span className="text-[10px] font-mono text-slate-400">({filteredItems.length})</span>
                      </div>

                      <div className="space-y-1">
                        {filteredItems.map((item) => {
                          const isActive = activeAdminTab === item.key;
                          const translatedItemTitle = tr(item.title, lang);
                          return (
                            <button
                              key={item.key}
                              type="button"
                              onClick={() => {
                                setActiveAdminTab(item.key);
                                setIsSidebarOpen(false);
                                window.scrollTo({ top: 0, behavior: 'smooth' });
                              }}
                              className={`w-full flex items-center justify-between gap-2.5 p-2.5 rounded-xl text-xs font-bold transition-all text-start cursor-pointer ${
                                isActive
                                  ? 'bg-emerald-600 text-white shadow-xs'
                                  : 'bg-white hover:bg-slate-100 text-slate-700 hover:text-emerald-900 border border-slate-100 hover:border-slate-200'
                              }`}
                            >
                              <div className="flex items-center gap-2.5 min-w-0">
                                <span className={isActive ? 'text-white' : 'text-slate-500'}>
                                  {item.icon}
                                </span>
                                <span className="truncate">{translatedItemTitle}</span>
                              </div>

                              {isActive && (
                                <span className="w-2 h-2 rounded-full bg-white shrink-0" />
                              )}
                            </button>
                          );
                        })}
                      </div>
                    </div>
                  );
                })}
              </div>

              {/* Sidebar Footer info & Logout */}
              <div className="p-3 bg-slate-50 border-t border-slate-200 space-y-2.5">
                {onLogoutAdmin && (
                  <button
                    type="button"
                    onClick={() => {
                      setIsSidebarOpen(false);
                      onLogoutAdmin();
                    }}
                    className="w-full py-2.5 px-4 rounded-xl bg-rose-600 hover:bg-rose-700 text-white font-bold text-xs flex items-center justify-center gap-2 transition-all shadow-xs cursor-pointer"
                  >
                    <LogOut className="w-4 h-4" />
                    <span>{tr('تسجيل الخروج', lang)}</span>
                  </button>
                )}
                <div className="text-center text-[11px] text-slate-500 leading-relaxed">
                  {tr('يتم التحكم في ظهور وإخفاء الأقسام مركزياً من طرف الإدارة العامة للمنصة.', lang)}
                </div>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Sticky Back Navigation Bar for all Admin Sub-sections and Sub-pages */}
      {activeAdminTab !== 'overview' && (
        <div
          id="admin-subpage-back-bar"
          className="sticky top-2 sm:top-4 z-30 mb-6 bg-white/95 backdrop-blur-md rounded-2xl border-2 border-emerald-500/30 p-3 sm:p-4 shadow-md flex flex-wrap items-center justify-between gap-3 transition-all"
        >
          <div className="flex items-center gap-2.5 sm:gap-3">
            <button
              type="button"
              id="admin-back-to-dashboard-btn"
              onClick={() => {
                setActiveAdminTab('overview');
                window.scrollTo({ top: 0, behavior: 'smooth' });
              }}
              className="inline-flex items-center gap-2.5 px-4 py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 active:bg-emerald-800 text-white font-bold text-xs sm:text-sm shadow-sm hover:shadow transition-all duration-200 cursor-pointer group select-none min-h-[44px]"
              title={t.backToAdminDashboard || tr('الرجوع إلى لوحة التحكم الإدارية', lang)}
            >
              <span className="p-1 rounded-lg bg-emerald-700/80 text-white group-hover:bg-emerald-800 transition-colors">
                <BackArrow className="w-4 h-4 transition-transform duration-200 group-hover:-translate-x-1 rtl:group-hover:translate-x-1" />
              </span>
              <span className="hidden sm:inline leading-none font-bold">
                {t.backToAdminDashboard || tr('الرجوع إلى لوحة التحكم الإدارية', lang)}
              </span>
              <span className="sm:hidden leading-none font-bold">
                {t.backToAdminDashboardShort || tr('الرجوع للوحة التحكم', lang)}
              </span>
            </button>

            {/* Breadcrumbs & Active Section Title */}
            <div className="flex items-center gap-1.5 sm:gap-2 text-xs text-slate-500 font-medium">
              <button
                type="button"
                onClick={() => {
                  setActiveAdminTab('overview');
                  window.scrollTo({ top: 0, behavior: 'smooth' });
                }}
                className="hidden md:flex items-center gap-1.5 font-bold text-slate-600 hover:text-emerald-700 transition-colors cursor-pointer"
              >
                <LayoutDashboard className="w-3.5 h-3.5 text-emerald-600" />
                <span>{t.adminDashboard}</span>
              </button>
              <span className="hidden md:inline text-slate-300">/</span>
              <span className="flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-emerald-50 border border-emerald-200 text-emerald-800 font-bold text-xs max-w-[200px] sm:max-w-none truncate">
                {getActiveSectionInfo(activeAdminTab).icon}
                <span className="truncate">{getActiveSectionInfo(activeAdminTab).title}</span>
              </span>
            </div>
          </div>

          {/* Quick Return and Sidebar Shortcut Buttons */}
          <div className="flex items-center gap-2">
            <button
              type="button"
              id="admin-subpage-sidebar-shortcut-btn"
              onClick={() => setIsSidebarOpen(true)}
              className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl bg-slate-900 hover:bg-slate-800 text-white text-xs font-bold transition-all cursor-pointer min-h-[40px] shadow-xs"
              title={tr('فتح القائمة الجانبية للتنقل بين الأقسام', lang)}
            >
              <Menu className="w-3.5 h-3.5 text-emerald-400" />
              <span className="hidden sm:inline">{tr('القائمة الجانبية', lang)}</span>
              <span className="px-1.5 py-0.2 rounded-full text-[10px] bg-emerald-500/20 text-emerald-300 font-mono font-bold">
                {totalVisibleSectionsCount}
              </span>
            </button>

            <button
              type="button"
              id="admin-overview-shortcut-btn"
              onClick={() => {
                setActiveAdminTab('overview');
                window.scrollTo({ top: 0, behavior: 'smooth' });
              }}
              className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl bg-slate-100 hover:bg-emerald-50 hover:text-emerald-800 text-slate-700 border border-slate-200 hover:border-emerald-200 text-xs font-bold transition-all cursor-pointer min-h-[40px]"
            >
              <TrendingUp className="w-3.5 h-3.5 text-emerald-600" />
              <span>{t.adminStats || tr('الإحصائيات العامة', lang)}</span>
            </button>
          </div>
        </div>
      )}

      {/* Tab 1: Overview */}
      {activeAdminTab === 'overview' && canViewSection('overview') && (
        <div className="space-y-6">
          {/* Quick Metrics */}
          <div className="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-5 gap-4">
            <div className="bg-white p-5 rounded-2xl border border-slate-200 shadow-xs">
              <span className="text-xs text-slate-500 font-semibold block">{t.totalMembers}</span>
              <span className="text-2xl font-black text-slate-900 font-mono mt-1 block">
                {members.length}
              </span>
              <span className="text-[11px] text-emerald-600 font-bold mt-1 block">
                {members.filter((m) => m.status === 'active').length} {tr('نشط مؤدى', lang)}
              </span>
            </div>

            <div className="bg-white p-5 rounded-2xl border border-slate-200 shadow-xs">
              <span className="text-xs text-slate-500 font-semibold block">{t.totalIncomes}</span>
              <div className="mt-1">
                <SmartAmount
                  amount={totalIncomes}
                  baseCurrencyCode={assocCurrency.code}
                  lang={lang}
                  sign="+"
                  layout="stacked"
                  primaryClassName="text-2xl font-black text-emerald-700 font-mono"
                  secondaryClassName="text-[11px] text-slate-500 font-semibold mt-0.5 block"
                />
              </div>
            </div>

            <div className="bg-white p-5 rounded-2xl border border-slate-200 shadow-xs">
              <span className="text-xs text-slate-500 font-semibold block">{t.totalExpenses}</span>
              <div className="mt-1">
                <SmartAmount
                  amount={totalExpenses}
                  baseCurrencyCode={assocCurrency.code}
                  lang={lang}
                  sign="-"
                  layout="stacked"
                  primaryClassName="text-2xl font-black text-rose-700 font-mono"
                  secondaryClassName="text-[11px] text-slate-500 font-semibold mt-0.5 block"
                />
              </div>
            </div>

            <div className="bg-white p-5 rounded-2xl border border-slate-200 shadow-xs">
              <span className="text-xs text-slate-500 font-semibold block">
                {t.totalPendingContributions || tr('إجمالي المساهمات قيد التحقق والمراجعة', lang)}
              </span>
              <div className="mt-1">
                <SmartAmount
                  amount={totalPendingContributions}
                  baseCurrencyCode={assocCurrency.code}
                  lang={lang}
                  layout="stacked"
                  primaryClassName="text-2xl font-black text-amber-600 font-mono"
                  secondaryClassName="text-[11px] text-slate-500 font-semibold mt-0.5 block"
                />
              </div>
              <span className="text-[11px] text-amber-700 font-bold mt-1 block">
                {pendingFinancialContributionsCount} {tr('مساهمة قيد المراجعة', lang)}
              </span>
            </div>

            <div className="bg-white p-5 rounded-2xl border border-slate-200 shadow-xs">
              <span className="text-xs text-slate-500 font-semibold block">{t.currentBalance}</span>
              <div className="mt-1">
                <SmartAmount
                  amount={balance}
                  baseCurrencyCode={assocCurrency.code}
                  lang={lang}
                  layout="stacked"
                  primaryClassName="text-2xl font-black text-slate-900 font-mono"
                  secondaryClassName="text-[11px] text-slate-500 font-semibold mt-0.5 block"
                />
              </div>
              <span className="text-[11px] text-emerald-700 font-bold mt-1 block">{tr('رصيد حي مباشر', lang)}</span>
            </div>
          </div>

          {/* Quick Management Shortcuts */}
          <div className="bg-white p-6 rounded-2xl border border-slate-200 shadow-xs space-y-4">
            <h3 className="font-bold text-slate-900 text-sm sm:text-base">
              {tr('الإجراءات الإدارية المتاحة:', lang)}
            </h3>
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
              {/* إضافة أدمن من الدرجة الثانية (Super Admin only & Enabled by Platform Master Admin) */}
              {isSuperAdmin && canViewSection('subAdmins') && (
                <div
                  onClick={() => setActiveAdminTab('subAdmins')}
                  id="admin-action-subadmins-card"
                  className="p-4 rounded-xl bg-slate-50 hover:bg-emerald-50 border border-slate-200 hover:border-emerald-300 transition-all cursor-pointer group"
                >
                  <div className="flex items-center justify-between mb-2">
                    <UserPlus className="w-6 h-6 text-emerald-700 group-hover:scale-110 transition-transform" />
                    <span className="px-2 py-0.5 rounded-full text-[11px] bg-emerald-100 text-emerald-800 font-mono font-bold">
                      {subAdmins.length}
                    </span>
                  </div>
                  <h4 className="font-bold text-slate-900 text-sm">{tr('إضافة أدمن من الدرجة الثانية', lang)}</h4>
                  <p className="text-xs text-slate-500 mt-1">
                    {tr('تعيين مسؤولي ومساعدي الإدارة وضبط صلاحيات الوصول لكل قسم ومهمة بدقة', lang)}
                  </p>
                </div>
              )}

              {/* حملة تبرع */}
              {canViewSection('campaigns') && (
                <div
                  onClick={() => setActiveAdminTab('campaigns')}
                  id="admin-action-campaigns-card"
                  className="p-4 rounded-xl bg-slate-50 hover:bg-emerald-50 border border-slate-200 hover:border-emerald-300 transition-all cursor-pointer group"
                >
                  <div className="flex items-center justify-between mb-2">
                    <HeartHandshake className="w-6 h-6 text-amber-600 group-hover:scale-110 transition-transform" />
                    <span className="px-2 py-0.5 rounded-full text-[11px] bg-amber-100 text-amber-800 font-mono font-bold">
                      {campaigns.length}
                    </span>
                  </div>
                  <h4 className="font-bold text-slate-900 text-sm">{tr('حملة تبرع', lang)}</h4>
                  <p className="text-xs text-slate-500 mt-1">
                    {tr('إنشاء وإدارة حملات التبرع والمشاريع الخيرية، وتتبع التبرعات المجمعة والهدف المالي', lang)}
                  </p>
                </div>
              )}

              {/* جميع العمليات المالية (مداخيل ومصاريف) */}
              {canViewSection('operations') && (
                <div
                  onClick={() => setActiveAdminTab('operations')}
                  id="admin-action-operations-card"
                  className="p-4 rounded-xl bg-slate-50 hover:bg-emerald-50 border border-slate-200 hover:border-emerald-300 transition-all cursor-pointer group"
                >
                  <div className="flex items-center justify-between mb-2">
                    <TrendingUp className="w-6 h-6 text-emerald-700 group-hover:scale-110 transition-transform" />
                    <span className="px-2 py-0.5 rounded-full text-[11px] bg-emerald-100 text-emerald-800 font-mono font-bold">
                      {operations.length}
                    </span>
                  </div>
                  <h4 className="font-bold text-slate-900 text-sm">{tr('جميع العمليات المالية (مداخيل ومصاريف)', lang)}</h4>
                  <p className="text-xs text-slate-500 mt-1">
                    {tr('جدول جميع المداخيل والمصاريف، البحث والتصفية، تعديل السجلات وإعادة احتساب الرصيد', lang)}
                  </p>
                </div>
              )}

              {/* سجل المساهمات والانخراطات */}
              {canViewSection('contributions') && (
                <div
                  onClick={() => setActiveAdminTab('contributions')}
                  id="admin-action-contributions-card"
                  className="p-4 rounded-xl bg-slate-50 hover:bg-emerald-50 border border-slate-200 hover:border-emerald-300 transition-all cursor-pointer group"
                >
                  <div className="flex items-center justify-between mb-2">
                    <Coins className="w-6 h-6 text-emerald-700 group-hover:scale-110 transition-transform" />
                    <span className="px-2 py-0.5 rounded-full text-[11px] bg-emerald-100 text-emerald-800 font-mono font-bold">
                      {effectiveUnifiedFinancials.metrics.totalOperationsCount}
                    </span>
                  </div>
                  <h4 className="font-bold text-slate-900 text-sm">{t.manageContributionsTitle || tr('سجل المساهمات والانخراطات', lang)}</h4>
                  <p className="text-xs text-slate-500 mt-1">
                    {tr('سجل مدفوعات الانخراطات والمساهمات السنوية وإصدار الوصولات وإثباتات الأداء', lang)}
                  </p>
                </div>
              )}

              {/* بيانات الجمعية والإعدادات */}
              {canViewSection('settings') && (
                <div
                  onClick={() => setActiveAdminTab('settings')}
                  id="admin-action-settings-card"
                  className="p-4 rounded-xl bg-slate-50 hover:bg-emerald-50 border border-slate-200 hover:border-emerald-300 transition-all cursor-pointer group"
                >
                  <Settings className="w-6 h-6 text-emerald-700 mb-2 group-hover:scale-110 transition-transform" />
                  <h4 className="font-bold text-slate-900 text-sm">{t.associationSettings || tr('بيانات الجمعية والإعدادات', lang)}</h4>
                  <p className="text-xs text-slate-500 mt-1">
                    {tr('تعديل البيانات الأساسية، الحساب البنكي RIB، رقم الترخيص، أرقام التواصل والعنوان', lang)}
                  </p>
                </div>
              )}

              {/* تعديل وصل / بطاقة المنخرط */}
              {canViewSection('memberCard') && (
                <div
                  onClick={() => setActiveAdminTab('memberCard')}
                  id="admin-action-member-card-card"
                  className="p-4 rounded-xl bg-slate-50 hover:bg-emerald-50 border border-slate-200 hover:border-emerald-300 transition-all cursor-pointer group"
                >
                  <CreditCard className="w-6 h-6 text-emerald-700 mb-2 group-hover:scale-110 transition-transform" />
                  <h4 className="font-bold text-slate-900 text-sm">{t.manageMemberCardTitle || tr('تعديل وصل / بطاقة المنخرط', lang)}</h4>
                  <p className="text-xs text-slate-500 mt-1">
                    {tr('تخصيص تصميم وهوية بطاقة الانخراط ووصل المساهمة وتحديد الحقول المطبوعة والباركود', lang)}
                  </p>
                </div>
              )}

              {/* إدارة حقول تسجيل المنخرطين */}
              {canViewSection('fields') && (
                <div
                  onClick={() => setActiveAdminTab('fields')}
                  id="admin-action-fields-card"
                  className="p-4 rounded-xl bg-slate-50 hover:bg-emerald-50 border border-slate-200 hover:border-emerald-300 transition-all cursor-pointer group"
                >
                  <SlidersHorizontal className="w-6 h-6 text-emerald-700 mb-2 group-hover:scale-110 transition-transform" />
                  <h4 className="font-bold text-slate-900 text-sm">{t.manageRegistrationFields || tr('إدارة حقول تسجيل المنخرطين', lang)}</h4>
                  <p className="text-xs text-slate-500 mt-1">
                    {tr('إضافة وتعديل وترتيب حقول استمارة المنخرطين وتفعيلها أو تعطيلها', lang)}
                  </p>
                </div>
              )}

              {/* سجل التدقيق والرقابة الإدارية */}
              {canViewSection('audit') && (
                <div
                  onClick={() => setActiveAdminTab('audit')}
                  id="admin-action-audit-card"
                  className="p-4 rounded-xl bg-slate-50 hover:bg-emerald-50 border border-slate-200 hover:border-emerald-300 transition-all cursor-pointer group"
                >
                  <div className="flex items-center justify-between mb-2">
                    <History className="w-6 h-6 text-emerald-700 group-hover:scale-110 transition-transform" />
                    <span className="px-2 py-0.5 rounded-full text-[11px] bg-slate-200 text-slate-800 font-mono font-bold">
                      {auditLogs.length}
                    </span>
                  </div>
                  <h4 className="font-bold text-slate-900 text-sm">{t.auditTrailTitle || tr('سجل التدقيق والرقابة الإدارية', lang)}</h4>
                  <p className="text-xs text-slate-500 mt-1">
                    {tr('تتبع كافة العمليات والتعديلات والإجراءات المتخذة بالمنصة مع هوية المسؤول وتوقيت الإجراء', lang)}
                  </p>
                </div>
              )}

              {/* النسخ الاحتياطي واسترجاع البيانات */}
              {canViewSection('backup') && (
                <div
                  onClick={() => setActiveAdminTab('backup')}
                  id="admin-action-backup-card"
                  className="p-4 rounded-xl bg-slate-50 hover:bg-emerald-50 border border-slate-200 hover:border-emerald-300 transition-all cursor-pointer group"
                >
                  <Database className="w-6 h-6 text-emerald-700 mb-2 group-hover:scale-110 transition-transform" />
                  <h4 className="font-bold text-slate-900 text-sm">{t.backupAndRestore || tr('النسخ الاحتياطي واسترجاع البيانات', lang)}</h4>
                  <p className="text-xs text-slate-500 mt-1">
                    {tr('تصدير نسخة احتياطية كاملة بصيغة JSON واسترجاع البيانات أو إعادة ضبط النظام', lang)}
                  </p>
                </div>
              )}

              {/* قائمة المنخرطين والاشتراكات */}
              {canViewSection('members') && (
                <div
                  onClick={() => setActiveAdminTab('members')}
                  id="admin-action-members-card"
                  className="p-4 rounded-xl bg-slate-50 hover:bg-emerald-50 border border-slate-200 hover:border-emerald-300 transition-all cursor-pointer group"
                >
                  <div className="flex items-center justify-between mb-2">
                    <Users className="w-6 h-6 text-emerald-700 group-hover:scale-110 transition-transform" />
                    <span className="px-2 py-0.5 rounded-full text-[11px] bg-emerald-100 text-emerald-800 font-mono font-bold">
                      {members.filter((m) => m.status === 'active').length}/{members.length}
                    </span>
                  </div>
                  <h4 className="font-bold text-slate-900 text-sm">{t.manageMembersListTitle || tr('قائمة المنخرطين والاشتراكات', lang)}</h4>
                  <p className="text-xs text-slate-500 mt-1">
                    {tr('عرض وتعديل وتفعيل وإلغاء تفعيل المنخرطين ومتابعة الاشتراكات السنوية', lang)}
                  </p>
                </div>
              )}

              {/* أعضاء مكتب الجمعية */}
              {canViewSection('boardMembers') && (
                <div
                  onClick={() => setActiveAdminTab('boardMembers')}
                  id="admin-action-board-members-card"
                  className="p-4 rounded-xl bg-slate-50 hover:bg-emerald-50 border border-slate-200 hover:border-emerald-300 transition-all cursor-pointer group"
                >
                  <div className="flex items-center justify-between mb-2">
                    <Award className="w-6 h-6 text-emerald-700 group-hover:scale-110 transition-transform" />
                    <span className="px-2 py-0.5 rounded-full text-[11px] bg-emerald-100 text-emerald-800 font-mono font-bold">
                      {boardMembers.length}
                    </span>
                  </div>
                  <h4 className="font-bold text-slate-900 text-sm">{t.manageBoardMembersTitle || tr('أعضاء مكتب الجمعية', lang)}</h4>
                  <p className="text-xs text-slate-500 mt-1">
                    {tr('تعيين وتوزيع مناصب المكتب المسير وترتيب الهرم القيادي للظهور في واجهة المتجر', lang)}
                  </p>
                </div>
              )}

              {/* تسجيل منخرط جديد */}
              {hasPermission('members', 'canAdd') && (
                <div
                  onClick={onOpenAddMember}
                  id="admin-action-add-member-card"
                  className="p-4 rounded-xl bg-slate-50 hover:bg-emerald-50 border border-slate-200 hover:border-emerald-300 transition-all cursor-pointer group"
                >
                  <PlusCircle className="w-6 h-6 text-emerald-700 mb-2 group-hover:scale-110 transition-transform" />
                  <h4 className="font-bold text-slate-900 text-sm">{t.addMember}</h4>
                  <p className="text-xs text-slate-500 mt-1">
                    {tr('تسجيل منخرط جديد وتحديد مبلغ الانخراط وتاريخ التجديد', lang)}
                  </p>
                </div>
              )}

              {/* التصويت والقرارات */}
              {canViewSection('polls') && (
                <div
                  onClick={() => setActiveAdminTab('polls')}
                  id="admin-action-polls-card"
                  className="p-4 rounded-xl bg-slate-50 hover:bg-emerald-50 border border-slate-200 hover:border-emerald-300 transition-all cursor-pointer group"
                >
                  <Vote className="w-6 h-6 text-emerald-700 mb-2 group-hover:scale-110 transition-transform" />
                  <h4 className="font-bold text-slate-900 text-sm">{t.polls || tr('التصويت والقرارات', lang)}</h4>
                  <p className="text-xs text-slate-500 mt-1">
                    {tr('طرح وتعديل قرارات التصويت، تتبع النتائج، وحصيلة أصوات المنخرطين مع/ضد', lang)}
                  </p>
                </div>
              )}

              {/* أبرز الأعمال والأنشطة الخيرية */}
              {canViewSection('activities') && (
                <div
                  onClick={() => setActiveAdminTab('activities')}
                  id="admin-action-activities-card"
                  className="p-4 rounded-xl bg-slate-50 hover:bg-emerald-50 border border-slate-200 hover:border-emerald-300 transition-all cursor-pointer group"
                >
                  <HeartHandshake className="w-6 h-6 text-emerald-700 mb-2 group-hover:scale-110 transition-transform" />
                  <h4 className="font-bold text-slate-900 text-sm">{t.manageFeaturedActivitiesTitle || tr('أبرز الأعمال والأنشطة الخيرية', lang)}</h4>
                  <p className="text-xs text-slate-500 mt-1">
                    {tr('إدارة وتفعيل وتعديل وحذف الأنشطة الخيرية والتحكم في ظهورها للمستخدمين', lang)}
                  </p>
                </div>
              )}

              {/* شعار التطبيق وغلاف البانر */}
              {canViewSection('branding') && (
                <div
                  onClick={() => setActiveAdminTab('branding')}
                  id="admin-action-branding-card"
                  className="p-4 rounded-xl bg-slate-50 hover:bg-emerald-50 border border-slate-200 hover:border-emerald-300 transition-all cursor-pointer group"
                >
                  <ImageIcon className="w-6 h-6 text-emerald-700 mb-2 group-hover:scale-110 transition-transform" />
                  <h4 className="font-bold text-slate-900 text-sm">{t.manageBrandingTitle || tr('شعار التطبيق وغلاف البانر', lang)}</h4>
                  <p className="text-xs text-slate-500 mt-1">
                    {tr('رفع وتغيير شعار الجمعية وصورة غلاف الصفحة الرئيسية مباشرة من الهاتف', lang)}
                  </p>
                </div>
              )}

              {/* إدارة عناصر الواجهة */}
              {canViewSection('uiElements') && (
                <div
                  onClick={() => setActiveAdminTab('uiElements')}
                  id="admin-action-ui-elements-card"
                  className="p-4 rounded-xl bg-slate-50 hover:bg-emerald-50 border border-slate-200 hover:border-emerald-300 transition-all cursor-pointer group"
                >
                  <Eye className="w-6 h-6 text-emerald-700 mb-2 group-hover:scale-110 transition-transform" />
                  <h4 className="font-bold text-slate-900 text-sm">{t.manageUIElements}</h4>
                  <p className="text-xs text-slate-500 mt-1">
                    {tr('التحكم في إظهار أو إخفاء أقسام وبانرات وأدوات وسجلات الواجهة', lang)}
                  </p>
                </div>
              )}

              {/* إنشاء إعلان وترويج الجمعية */}
              {canViewSection('createAd') && (
                <div
                  onClick={() => setActiveAdminTab('createAd')}
                  id="admin-action-create-ad-card"
                  className="p-4 rounded-xl bg-gradient-to-br from-indigo-50/90 to-amber-50/70 hover:from-indigo-100 hover:to-amber-100 border border-indigo-200 hover:border-indigo-400 transition-all cursor-pointer group"
                >
                  <div className="flex items-center justify-between mb-2">
                    <Megaphone className="w-6 h-6 text-indigo-700 group-hover:scale-110 transition-transform" />
                    <span className="text-[10px] font-bold px-2 py-0.5 rounded-full bg-amber-200 text-amber-900 border border-amber-300">
                      {tr('الصفحة الأولى ⭐', lang)}
                    </span>
                  </div>
                  <h4 className="font-bold text-slate-900 text-sm">{tr('إنشاء إعلان وترويج الجمعية', lang)}</h4>
                  <p className="text-xs text-slate-600 mt-1 leading-relaxed">
                    {tr('سيتم إظهار جمعيتك في الصفحة الأولى بواجهة المنصة في قسم تلقي التبرعات', lang)}
                  </p>
                </div>
              )}

              {/* اجعل منصتك ظاهرة للعموم للحصول على التبرعات المالية */}
              {canViewSection('donationsBenefit') && (
                <div
                  onClick={() => setActiveAdminTab('donationsBenefit')}
                  id="admin-action-donations-benefit-card"
                  className="p-4 rounded-xl bg-slate-50 hover:bg-emerald-50 border border-slate-200 hover:border-emerald-300 transition-all cursor-pointer group"
                >
                  <Sparkles className="w-6 h-6 text-emerald-700 mb-2 group-hover:scale-110 transition-transform" />
                  <h4 className="font-bold text-slate-900 text-sm">{tr('اجعل منصتك ظاهرة للعموم للحصول على التبرعات المالية', lang)}</h4>
                  <p className="text-xs text-slate-500 mt-1">
                    {tr('التحكم في ظهور الجمعية بواجهة المنصة واستقبال مساهمات المحسنين والداعمين', lang)}
                  </p>
                </div>
              )}

              {/* تجديد الاشتراك */}
              {canViewSection('subscriptionRenewal') && (
                <div
                  onClick={() => setActiveAdminTab('subscriptionRenewal')}
                  id="admin-action-renewal-card"
                  className="p-4 rounded-xl bg-indigo-50/70 hover:bg-indigo-100/80 border border-indigo-200 hover:border-indigo-400 transition-all cursor-pointer group"
                >
                  <RefreshCw className="w-6 h-6 text-indigo-700 mb-2 group-hover:rotate-180 transition-transform duration-500" />
                  <div className="flex items-center justify-between">
                    <h4 className="font-bold text-indigo-950 text-sm">{tr('تجديد الاشتراك', lang)}</h4>
                    <span className={`text-[10px] font-bold px-2 py-0.5 rounded-full ${
                      tenantSubInfo.status === 'active' 
                        ? 'bg-emerald-100 text-emerald-800' 
                        : tenantSubInfo.status === 'expiring_soon'
                        ? 'bg-amber-100 text-amber-800 animate-pulse'
                        : 'bg-red-100 text-red-800'
                    }`}>
                      {tenantSubInfo.remainingDays > 0 ? `${tenantSubInfo.remainingDays} ${tr('يوم متبقي', lang)}` : tr('منتهي', lang)}
                    </span>
                  </div>
                  <p className="text-xs text-slate-600 mt-1">
                    {tr('متابعة مدة الصلاحية، أداء واجب التجديد السنوي، وسجل المعاملات', lang)}
                  </p>
                </div>
              )}

              {/* تعلم كيفية استخدام المنصة - مباشرة أسفل قسم تجديد الاشتراك */}
              {canViewSection('platformTutorials') && (
                <div
                  onClick={() => setActiveAdminTab('platformTutorials')}
                  id="admin-action-tutorials-card"
                  className="p-4 rounded-xl bg-gradient-to-br from-indigo-50/90 to-blue-50/90 hover:from-indigo-100 hover:to-blue-100 border border-indigo-200 hover:border-indigo-400 transition-all cursor-pointer group"
                >
                  <div className="flex items-center justify-between mb-2">
                    <GraduationCap className="w-6 h-6 text-indigo-700 group-hover:scale-110 transition-transform duration-300" />
                    <span className="text-[10px] font-bold px-2 py-0.5 rounded-full bg-indigo-100 text-indigo-800 border border-indigo-200">
                      {tr('فيديوهات وشروحات 🎥', lang)}
                    </span>
                  </div>
                  <h4 className="font-bold text-indigo-950 text-sm">{tr('تعلم كيفية استخدام المنصة', lang)}</h4>
                  <p className="text-xs text-slate-600 mt-1">
                    {tr('دليل شامل وفيديوهات مسجلة لشرح جميع وظائف المنصة خطوة بخطوة وإمكانية إضافة وإدارة الشروحات', lang)}
                  </p>
                </div>
              )}

              {/* سنقوم بإعداد منصة جمعيتك نيابة عنك */}
              {canViewSection('platformSetupService') && (
                <div
                  onClick={() => setActiveAdminTab('platformSetupService')}
                  id="admin-action-setup-service-card"
                  className="p-4 rounded-xl bg-gradient-to-br from-emerald-50/90 to-teal-50/90 hover:from-emerald-100 hover:to-teal-100 border border-emerald-200 hover:border-emerald-400 transition-all cursor-pointer group"
                >
                  <div className="flex items-center justify-between mb-2">
                    <Sparkles className="w-6 h-6 text-emerald-700 group-hover:scale-110 transition-transform duration-300" />
                    <span className="text-[10px] font-bold px-2 py-0.5 rounded-full bg-emerald-100 text-emerald-800 border border-emerald-200">
                      {tr('خدمة الإعداد المتكامل ✨', lang)}
                    </span>
                  </div>
                  <h4 className="font-bold text-emerald-950 text-sm">{tr('سنقوم بإعداد منصة جمعيتك نيابة عنك', lang)}</h4>
                  <p className="text-xs text-slate-600 mt-1">
                    {tr('سنتولى إعداد وتجهيز واجهة منصة جمعيتك بعناية واحترافية، مع إدخال جميع معلوماتها وبياناتها الأساسية لتكون جاهزة للانطلاق', lang)}
                  </p>
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {/* Tab: Create Ad (إنشاء إعلان) */}
      {activeAdminTab === 'createAd' && canViewSection('createAd') && (
        <CreateAdSection
          tenant={currentTenant}
          onRefreshTenant={() => {
            // Can reload or trigger tenant updates
          }}
          onNavigateToPublicDonations={() => {
            if (canViewSection('donationsBenefit')) {
              setActiveAdminTab('donationsBenefit');
            }
          }}
        />
      )}

      {/* Tab: Donations Benefit (الاستفادة من التبرعات) */}
      {activeAdminTab === 'donationsBenefit' && canViewSection('donationsBenefit') && (
        <ManageDonationsBenefit
          settings={settings}
          onUpdateSettings={onUpdateSettings}
          activeTenantId={activeTenantId}
          addToast={addToast}
          lang={lang}
          onLogAudit={onLogAudit}
          currentAdminSession={currentAdminSession}
        />
      )}

      {/* Tab: Subscription Renewal (تجديد الاشتراك) */}
      {activeAdminTab === 'subscriptionRenewal' && canViewSection('subscriptionRenewal') && (
        <SubscriptionRenewalSection
          tenant={currentTenant}
          lang={lang}
          addToast={addToast}
        />
      )}

      {/* Tab: Platform Tutorials (تعلم كيفية استخدام المنصة) - مباشرة أسفل قسم تجديد الاشتراك */}
      {activeAdminTab === 'platformTutorials' && canViewSection('platformTutorials') && (
        <PlatformTutorialsSection
          activeTenantId={activeTenantId}
          tenant={currentTenant}
          lang={lang}
          addToast={addToast}
          isSuperAdmin={isSuperAdmin || currentAdminSession?.isMasterPlatformAdmin === true}
          isMasterPlatformAdmin={currentAdminSession?.isMasterPlatformAdmin === true}
          currentAdminSession={currentAdminSession}
        />
      )}

      {/* Tab: Platform Setup Service (سنقوم بإعداد منصة جمعيتك نيابة عنك) */}
      {activeAdminTab === 'platformSetupService' && canViewSection('platformSetupService') && (
        <PlatformSetupServiceSection
          tenant={currentTenant}
          adminSession={currentAdminSession}
          isMasterAdminView={currentAdminSession?.isMasterPlatformAdmin === true}
          onSaveSuccess={() => {
            if (addToast) addToast('success', tr('تم حفظ التعديلات بنجاح', lang));
          }}
        />
      )}

      {/* Tab: Operations Management (جميع العمليات المالية والمداخيل والمصاريف) */}
      {activeAdminTab === 'operations' && canViewSection('operations') && (
        <ManageOperations
          operations={operations}
          members={members}
          currentAdminSession={currentAdminSession || null}
          subAdmins={subAdmins}
          canView={hasPermission('operations', 'canView')}
          canAdd={hasPermission('operations', 'canAdd')}
          canEdit={hasPermission('operations', 'canEdit')}
          canDelete={hasPermission('operations', 'canDelete')}
          onOpenAddOperation={onOpenAddOperation}
          onSaveOperation={onSaveOperation || (async () => {})}
          onDeleteOperation={onDeleteOperation || (() => {})}
          totalIncomes={totalIncomes}
          totalExpenses={totalExpenses}
          currentBalance={balance}
          approvedIncomesCount={effectiveUnifiedFinancials.metrics.approvedCount}
          approvedExpensesCount={effectiveUnifiedFinancials.approvedExpensesCount}
          settings={settings}
          lang={lang}
        />
      )}

      {/* Tab: Campaigns Management (حملة تبرع) */}
      {activeAdminTab === 'campaigns' && canViewSection('campaigns') && (
        <CampaignsAdminManager
          campaigns={campaigns}
          contributions={campaignContributions}
          contributionTypes={contributionTypes}
          currentSession={currentAdminSession || null}
          settings={settings}
          canAdd={hasPermission('campaigns', 'canAdd')}
          canEdit={hasPermission('campaigns', 'canEdit')}
          canDelete={hasPermission('campaigns', 'canDelete')}
          onCampaignsUpdated={onUpdateCampaigns || (() => {})}
          onDeleteCampaign={onDeleteCampaign}
          onContributionsUpdated={onUpdateCampaignContributions || (() => {})}
          onContributionTypesUpdated={onUpdateContributionTypes || (() => {})}
          addToast={addToast || ((_, msg) => alert(msg))}
          lang={lang}
        />
      )}

      {/* Tab: Manage Members & Subscriptions (قائمة المنخرطين والاشتراكات) */}
      {activeAdminTab === 'members' && canViewSection('members') && (
        <ManageMembersList
          members={members}
          operations={operations}
          contributions={contributions || []}
          registrationFields={registrationFields}
          settings={settings}
          lang={lang}
          canAdd={hasPermission('members', 'canAdd')}
          canEdit={hasPermission('members', 'canEdit')}
          canDelete={hasPermission('members', 'canDelete')}
          onOpenAddMember={() => {
            if (!hasPermission('members', 'canAdd')) return;
            onOpenAddMember();
          }}
          onEditMember={(member) => {
            if (!hasPermission('members', 'canEdit')) return;
            if (onEditMember) {
              onEditMember(member);
            }
          }}
          onDeleteMember={(id) => {
            if (!hasPermission('members', 'canDelete')) return;
            if (onDeleteMember) {
              onDeleteMember(id);
            }
          }}
          onToggleMemberStatus={(id, targetStatus) => {
            if (!hasPermission('members', 'canEdit')) return;
            if (onToggleMemberStatus) {
              onToggleMemberStatus(id, targetStatus);
            }
          }}
          onPrintMemberCard={(member) => {
            if (onPrintMemberCard) {
              onPrintMemberCard(member);
            }
          }}
          onLogAudit={onLogAudit}
        />
      )}

      {/* Tab: Manage Board Members (أعضاء مكتب الجمعية) */}
      {activeAdminTab === 'boardMembers' && canViewSection('boardMembers') && (
        <ManageBoardMembers
          boardMembers={boardMembers}
          members={members}
          onUpdateBoardMembers={(updated) => {
            if (onUpdateBoardMembers) {
              onUpdateBoardMembers(updated);
            }
          }}
          lang={lang}
          onLogAudit={onLogAudit}
          canAdd={hasPermission('boardMembers', 'canAdd')}
          canEdit={hasPermission('boardMembers', 'canEdit')}
          canDelete={hasPermission('boardMembers', 'canDelete')}
        />
      )}

      {/* Tab: Manage Contributions & Subscriptions Ledger */}
      {activeAdminTab === 'contributions' && canViewSection('contributions') && (
        <ManageContributions
          contributions={contributions || []}
          campaignContributions={campaignContributions || []}
          contributionTypes={contributionTypes || []}
          campaigns={campaigns || []}
          members={members || []}
          operations={operations || []}
          tenantId={activeTenantId}
          unifiedFinancials={effectiveUnifiedFinancials}
          settings={settings}
          lang={lang}
          canAdd={hasPermission('contributions', 'canAdd')}
          canEdit={hasPermission('contributions', 'canEdit')}
          canDelete={false}
          onAddContribution={(contribution) => {
            if (!hasPermission('contributions', 'canAdd')) return;
            if (onAddContribution) {
              onAddContribution(contribution);
            }
          }}
          onUpdateContributionStatus={(id, status) => {
            if (!hasPermission('contributions', 'canEdit')) return;
            if (onUpdateContributionStatus) {
              onUpdateContributionStatus(id, status);
            }
          }}
          onPrintReceipt={(contribution) => {
            if (onPrintContributionReceipt) {
              onPrintContributionReceipt(contribution);
            } else if (onPrintMemberCard) {
              const targetMember = members.find(m => m.id === contribution.memberId);
              if (targetMember) onPrintMemberCard(targetMember);
            }
          }}
        />
      )}

      {/* Tab: Manage Featured Activities (أبرز الأعمال والأنشطة الخيرية المنجزة) */}
      {activeAdminTab === 'activities' && canViewSection('activities') && (
        <ManageActivities
          activities={activities}
          settings={settings}
          featuredActivityId={settings.featuredActivityId}
          canAdd={hasPermission('activities', 'canAdd')}
          canEdit={hasPermission('activities', 'canEdit')}
          canDelete={hasPermission('activities', 'canDelete')}
          isMasterTemplate={isMasterTemplate}
          onPublishReferenceActivities={onPublishReferenceActivities}
          onSyncReferenceActivities={onSyncReferenceActivities}
          onSetFeaturedActivity={(activityId) => {
            if (!hasPermission('activities', 'canEdit')) return;
            const updatedSettings = {
              ...settings,
              featuredActivityId: activityId || undefined,
            };
            onUpdateSettings(updatedSettings);
            if (onLogAudit) {
              const act = activities.find(a => a.id === activityId);
              onLogAudit(
                'update',
                activityId
                  ? `تحديد النشاط «${act?.title || activityId}» ليكون النشاط المعروض في واجهة المتجر الرئيسية`
                  : 'إلغاء تعيين النشاط المعروض في واجهة المتجر الرئيسية'
              );
            }
          }}
          onUpdateSettings={onUpdateSettings}
          onLogAudit={onLogAudit}
          onOpenAddActivity={() => {
            if (!hasPermission('activities', 'canAdd')) return;
            onOpenAddActivity();
          }}
          onEditActivity={(act) => {
            if (!hasPermission('activities', 'canEdit')) return;
            onEditActivity(act);
          }}
          onDeleteActivity={(id) => {
            if (!hasPermission('activities', 'canDelete')) return;
            return onDeleteActivity(id);
          }}
          onToggleActivityStatus={(id) => {
            if (!hasPermission('activities', 'canEdit')) return;
            onToggleActivityStatus(id);
          }}
          onAddGalleryImages={onAddGalleryImages}
          onDeleteGalleryImage={onDeleteGalleryImage}
          onDeleteAllGalleryImages={onDeleteAllGalleryImages}
          activeTenantId={activeTenantId}
          onOpenMediaModal={onOpenMediaModal}
          lang={lang}
        />
      )}

      {/* Tab: Manage App Branding & Banner (إدارة شعار التطبيق وصورة غلاف البانر الرئيسية) */}
      {activeAdminTab === 'branding' && canViewSection('branding') && (
        <ManageBranding
          settings={settings}
          onUpdateSettings={onUpdateSettings}
          lang={lang}
          onLogAudit={onLogAudit}
          onOpenMediaModal={onOpenMediaModal}
        />
      )}

      {/* Tab: Manage Member Card & Receipt Customizer */}
      {activeAdminTab === 'memberCard' && canViewSection('memberCard') && (
        <ManageMemberCard
          cardSettings={memberCardSettings || initialMemberCardSettings}
          onUpdateCardSettings={onUpdateMemberCardSettings}
          members={members || []}
          contributions={contributions || []}
          associationSettings={settings}
          registrationFields={registrationFields || []}
          lang={lang}
          onLogAudit={onLogAudit}
        />
      )}

      {/* Tab: Manage Polls & Resolutions */}
      {activeAdminTab === 'polls' && canViewSection('polls') && (
        <ManagePolls
          polls={polls}
          members={members}
          onUpdatePolls={onUpdatePolls}
          lang={lang}
          onAddAuditLog={onLogAudit}
          currentSession={currentAdminSession || null}
          addToast={addToast}
          canAdd={hasPermission('polls', 'canAdd')}
          canEdit={hasPermission('polls', 'canEdit')}
          canDelete={hasPermission('polls', 'canDelete')}
        />
      )}

      {/* Tab: Manage App UI Elements */}
      {activeAdminTab === 'uiElements' && canViewSection('uiElements') && (
        <ManageUIElements
          elements={uiElements}
          onUpdateElements={onUpdateUIElements}
          lang={lang}
          onLogAudit={onLogAudit}
          settings={settings}
          onUpdateSettings={onUpdateSettings}
          activeTenantId={activeTenantId}
          addToast={addToast}
        />
      )}

      {/* Tab: Manage Registration Fields */}
      {activeAdminTab === 'fields' && canViewSection('fields') && (
        <ManageRegistrationFields
          fields={registrationFields}
          onUpdateFields={onUpdateRegistrationFields}
          lang={lang}
          onLogAudit={onLogAudit}
          canAdd={hasPermission('fields', 'canAdd')}
          canEdit={hasPermission('fields', 'canEdit')}
          canDelete={hasPermission('fields', 'canDelete')}
        />
      )}

      {/* Tab: Association Settings */}
      {activeAdminTab === 'settings' && canViewSection('settings') && (
        <div className="bg-white p-6 rounded-2xl border border-slate-200 shadow-xs space-y-5">
          <form onSubmit={handleSettingsSubmit} className="space-y-4 max-w-3xl">
            <h3 className="font-bold text-base text-slate-900 mb-2">
              {`${tr('بيانات وهوية', lang)} ${getLocalizedAssociationName(settings, lang) || tr('الجمعية', lang)}`}
            </h3>

            {savedSuccess && (
              <div className="p-3 bg-emerald-100 border border-emerald-300 text-emerald-900 rounded-xl text-xs font-bold flex items-center gap-2">
                <CheckCircle2 className="w-4 h-4 text-emerald-700" />
                {t.successSaved}
              </div>
            )}

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div>
                <label className="block text-xs font-bold text-slate-700 mb-1">{tr('إسم الجمعية باللغة الرسمية', lang)}</label>
                <input
                  type="text"
                  required
                  value={formData.name}
                  onChange={(e) => setFormData({ ...formData, name: e.target.value })}
                  className="w-full bg-slate-50 border border-slate-300 rounded-xl p-2.5 text-xs sm:text-sm focus:border-emerald-600 focus:bg-white outline-hidden"
                />
              </div>

              <div>
                <label className="block text-xs font-bold text-slate-700 mb-1">{tr('إسم الجمعية باللغة الأجنبية', lang)}</label>
                <input
                  type="text"
                  value={formData.nameFr}
                  onChange={(e) => setFormData({ ...formData, nameFr: e.target.value })}
                  className="w-full bg-slate-50 border border-slate-300 rounded-xl p-2.5 text-xs sm:text-sm focus:border-emerald-600 focus:bg-white outline-hidden"
                />
              </div>
            </div>

            <div>
              <label className="block text-xs font-bold text-slate-700 mb-1">{tr('شعار وأهداف الجمعية', lang)}</label>
              <input
                type="text"
                value={formData.tagline}
                onChange={(e) => setFormData({ ...formData, tagline: e.target.value })}
                className="w-full bg-slate-50 border border-slate-300 rounded-xl p-2.5 text-xs sm:text-sm focus:border-emerald-600 focus:bg-white outline-hidden"
              />
            </div>

            <div className="space-y-4">
              <div>
                <label className="block text-xs font-bold text-slate-700 mb-1">{t.ribBank}</label>
                <input
                  type="text"
                  required
                  value={formData.ribBank}
                  onChange={(e) => setFormData({ ...formData, ribBank: e.target.value })}
                  className="w-full bg-slate-50 border border-slate-300 rounded-xl p-2.5 text-xs sm:text-sm font-mono focus:border-emerald-600 focus:bg-white outline-hidden"
                />
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div>
                  <label className="block text-xs font-bold text-slate-700 mb-1">
                    {tr('الحساب البنكي الدولي (IBAN)', lang)}
                  </label>
                  <input
                    type="text"
                    dir="ltr"
                    value={formData.ibanBank || ''}
                    onChange={(e) => setFormData({ ...formData, ibanBank: e.target.value })}
                    placeholder={tr('أدخل رقم الحساب البنكي الدولي IBAN (مثال: MA64...)', lang)}
                    className="w-full bg-slate-50 border border-slate-300 rounded-xl p-2.5 text-xs sm:text-sm font-mono focus:border-emerald-600 focus:bg-white outline-hidden"
                  />
                </div>

                <div>
                  <label className="block text-xs font-bold text-slate-700 mb-1">{t.bankName}</label>
                  <input
                    type="text"
                    value={formData.bankName}
                    onChange={(e) => setFormData({ ...formData, bankName: e.target.value })}
                    className="w-full bg-slate-50 border border-slate-300 rounded-xl p-2.5 text-xs sm:text-sm focus:border-emerald-600 focus:bg-white outline-hidden"
                  />
                </div>
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
              <div>
                <label className="block text-xs font-bold text-slate-700 mb-1">{tr('رقم الترخيص', lang)}</label>
                <input
                  type="text"
                  value={formData.licenseNumber}
                  onChange={(e) => setFormData({ ...formData, licenseNumber: e.target.value })}
                  className="w-full bg-slate-50 border border-slate-300 rounded-xl p-2.5 text-xs sm:text-sm font-mono focus:border-emerald-600 focus:bg-white outline-hidden"
                />
              </div>

              <div>
                <label className="block text-xs font-bold text-slate-700 mb-1">{t.phone}</label>
                <input
                  type="text"
                  value={formData.phone}
                  onChange={(e) => setFormData({ ...formData, phone: e.target.value })}
                  placeholder="0661000001"
                  className="w-full bg-slate-50 border border-slate-300 rounded-xl p-2.5 text-xs sm:text-sm font-mono focus:border-emerald-600 focus:bg-white outline-hidden"
                  dir="ltr"
                />
              </div>

              <div>
                <div className="flex items-center justify-between mb-1">
                  <label htmlFor="admin-settings-whatsapp-input" className="block text-xs font-bold text-emerald-900 flex items-center gap-1.5">
                    <WhatsAppIcon className="w-3.5 h-3.5 fill-[#25D366]" />
                    <span>{tr('رقم واتساب الجمعية', lang)}</span>
                  </label>
                  {formData.whatsapp && (
                    <span className={`text-[10px] font-bold px-1.5 py-0.2 rounded ${
                      validateWhatsAppPhone(formData.whatsapp).valid
                        ? 'bg-emerald-100 text-emerald-800'
                        : 'bg-amber-100 text-amber-800'
                    }`}>
                      {validateWhatsAppPhone(formData.whatsapp).valid ? tr('✓ رقم صحيح', lang) : tr('تنسيق غير مكتمل', lang)}
                    </span>
                  )}
                </div>
                <input
                  type="text"
                  id="admin-settings-whatsapp-input"
                  value={formData.whatsapp || ''}
                  onChange={(e) => setFormData({ ...formData, whatsapp: e.target.value })}
                  placeholder={tr('0661000001 أو 002126...', lang)}
                  className="w-full bg-slate-50 border border-emerald-300 rounded-xl p-2.5 text-xs sm:text-sm font-mono font-bold text-emerald-900 focus:border-emerald-600 focus:bg-white outline-hidden"
                  dir="ltr"
                />
                <div className="mt-1 flex items-center justify-between text-[11px]">
                  <span className="text-slate-500">{tr('يدعم أرقام المغرب (+212 / 06 / 07 / 05) والدولية', lang)}</span>
                  {formData.whatsapp && validateWhatsAppPhone(formData.whatsapp).valid && (
                    <a
                      href={buildWhatsAppChatUrl(formData.whatsapp, `${tr('السلام عليكم، تجربة تواصل مع', lang)} ${getLocalizedAssociationName(formData, lang) || tr('الجمعية', lang)}`)}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="text-emerald-700 hover:text-emerald-800 font-bold hover:underline inline-flex items-center gap-1"
                      title={tr('تجربة فتح محادثة واتساب للتأكد من صحة الرقم', lang)}
                    >
                      <span>{tr('تجربة الرابط', lang)}</span>
                      <span>↗</span>
                    </a>
                  )}
                </div>
              </div>

              <div className="space-y-3">
                <div>
                  <label htmlFor="admin-settings-password-input" className="block text-xs font-bold text-slate-700 mb-1 flex items-center gap-1.5">
                    <KeyRound className="w-3.5 h-3.5 text-emerald-700" />
                    <span>{tr('كلمة المرور / الرمز السري للإدارة', lang)}</span>
                  </label>
                  <div className="relative">
                    <input
                      id="admin-settings-password-input"
                      type={showNewAdminPassword ? 'text' : 'password'}
                      autoComplete="new-password"
                      disabled={!canEditOwnerPassword || isSavingPassword}
                      value={newAdminPassword}
                      onChange={(e) => {
                        setNewAdminPassword(e.target.value);
                        if (passwordErrorMsg) setPasswordErrorMsg('');
                        if (passwordSuccessMsg) setPasswordSuccessMsg('');
                      }}
                      placeholder={
                        canEditOwnerPassword
                          ? tr('أدخل كلمة مرور جديدة (6 أحرف على الأقل)', lang)
                          : tr('مقتصر على المدير الرئيسي للجمعية', lang)
                      }
                      dir="ltr"
                      className="w-full bg-slate-50 border border-slate-300 rounded-xl p-2.5 pe-10 text-xs sm:text-sm font-mono font-bold text-start focus:border-emerald-600 focus:bg-white outline-hidden disabled:opacity-60"
                    />
                    {canEditOwnerPassword && (
                      <button
                        type="button"
                        onClick={() => setShowNewAdminPassword((prev) => !prev)}
                        className="absolute inset-y-0 end-0 px-2.5 flex items-center text-slate-500 hover:text-emerald-700"
                        title={showNewAdminPassword ? tr('إخفاء كلمة المرور', lang) : tr('إظهار كلمة المرور', lang)}
                      >
                        {showNewAdminPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                      </button>
                    )}
                  </div>
                </div>

                <div>
                  <label htmlFor="admin-settings-confirm-password-input" className="block text-xs font-bold text-slate-700 mb-1 flex items-center gap-1.5">
                    <ShieldCheck className="w-3.5 h-3.5 text-emerald-700" />
                    <span>{tr('تأكيد كلمة المرور / الرمز السري للإدارة', lang)}</span>
                  </label>
                  <div className="relative">
                    <input
                      id="admin-settings-confirm-password-input"
                      type={showConfirmAdminPassword ? 'text' : 'password'}
                      autoComplete="new-password"
                      disabled={!canEditOwnerPassword || isSavingPassword}
                      value={confirmAdminPassword}
                      onChange={(e) => {
                        setConfirmAdminPassword(e.target.value);
                        if (passwordErrorMsg) setPasswordErrorMsg('');
                        if (passwordSuccessMsg) setPasswordSuccessMsg('');
                      }}
                      placeholder={
                        canEditOwnerPassword
                          ? tr('أعد إدخال كلمة المرور الجديدة للتأكيد', lang)
                          : tr('مقتصر على المدير الرئيسي للجمعية', lang)
                      }
                      dir="ltr"
                      aria-invalid={isPasswordMismatch}
                      className={`w-full rounded-xl p-2.5 pe-10 text-xs sm:text-sm font-mono font-bold text-start outline-hidden disabled:opacity-60 transition-colors border ${
                        isPasswordMismatch
                          ? 'bg-rose-50/40 border-rose-400 focus:border-rose-600 focus:bg-white'
                          : isPasswordMatchReady
                          ? 'bg-emerald-50/30 border-emerald-400 focus:border-emerald-600 focus:bg-white'
                          : 'bg-slate-50 border-slate-300 focus:border-emerald-600 focus:bg-white'
                      }`}
                    />
                    {canEditOwnerPassword && (
                      <button
                        type="button"
                        onClick={() => setShowConfirmAdminPassword((prev) => !prev)}
                        className="absolute inset-y-0 end-0 px-2.5 flex items-center text-slate-500 hover:text-emerald-700"
                        title={showConfirmAdminPassword ? tr('إخفاء كلمة المرور', lang) : tr('إظهار كلمة المرور', lang)}
                      >
                        {showConfirmAdminPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                      </button>
                    )}
                  </div>
                </div>

                {isPasswordMismatch && (
                  <p role="alert" className="text-[11px] font-bold text-rose-700 bg-rose-50 border border-rose-200 rounded-lg px-2.5 py-1.5">
                    {tr('كلمتا المرور غير متطابقتين، يرجى التأكد وإعادة المحاولة', lang)}
                  </p>
                )}

                {!isPasswordMismatch && passwordErrorMsg && (
                  <p role="alert" className="text-[11px] font-bold text-rose-700 bg-rose-50 border border-rose-200 rounded-lg px-2.5 py-1.5">
                    {passwordErrorMsg}
                  </p>
                )}

                {!isPasswordMismatch && !passwordErrorMsg && isConfirmPasswordMissing && (
                  <p className="text-[11px] font-bold text-amber-800 bg-amber-50 border border-amber-200 rounded-lg px-2.5 py-1.5">
                    {tr('يرجى إعادة إدخال كلمة المرور الجديدة في حقل التأكيد قبل الحفظ.', lang)}
                  </p>
                )}

                {!isPasswordMismatch && !passwordErrorMsg && isPasswordMatchReady && (
                  <p className="text-[11px] font-bold text-emerald-800 bg-emerald-50 border border-emerald-200 rounded-lg px-2.5 py-1.5 flex items-center gap-1.5">
                    <CheckCircle2 className="w-3.5 h-3.5 shrink-0 text-emerald-600" />
                    <span>{tr('كلمتا المرور متطابقتان', lang)}</span>
                  </p>
                )}

                {passwordSuccessMsg && (
                  <p className="text-[11px] font-bold text-emerald-800 bg-emerald-50 border border-emerald-200 rounded-lg px-2.5 py-1.5 flex items-center gap-1.5">
                    <CheckCircle2 className="w-3.5 h-3.5 shrink-0 text-emerald-600" />
                    <span>{passwordSuccessMsg}</span>
                  </p>
                )}

                {canEditOwnerPassword && isPasswordDraftActive && (
                  <button
                    type="button"
                    disabled={isSavingPassword || isPasswordMismatch || isConfirmPasswordMissing || isPasswordTooShort}
                    onClick={handleChangePasswordDirect}
                    className="w-full inline-flex items-center justify-center gap-1.5 px-3 py-2 rounded-xl bg-emerald-700 hover:bg-emerald-800 text-white text-xs font-bold transition-colors disabled:opacity-50 disabled:cursor-not-allowed cursor-pointer"
                  >
                    <ShieldCheck className="w-3.5 h-3.5" />
                    <span>
                      {isSavingPassword
                        ? tr('جاري حفظ وتفعيل كلمة المرور...', lang)
                        : tr('تحديث وتفعيل كلمة المرور', lang)}
                    </span>
                  </button>
                )}

                {!isPasswordMismatch && !passwordErrorMsg && !passwordSuccessMsg && !isConfirmPasswordMissing && !isPasswordMatchReady && (
                  <p className="text-[11px] text-slate-500">
                    {tr('6 أحرف أو أرقام على الأقل — اتركه فارغاً للإبقاء على كلمة المرور الحالية', lang)}
                  </p>
                )}
              </div>
            </div>

            <div>
              <label htmlFor="admin-settings-username-input" className="block text-xs font-bold text-slate-700 mb-1">
                {tr('اسم المستخدم', lang)}
              </label>
              <input
                type="text"
                id="admin-settings-username-input"
                value={formData.adminUsername || ''}
                onChange={(e) => setFormData({ ...formData, adminUsername: e.target.value })}
                placeholder={tr('اسم المستخدم الخاص بحساب الجمعية', lang)}
                dir="ltr"
                className="w-full bg-slate-50 border border-slate-300 rounded-xl p-2.5 text-xs sm:text-sm font-mono font-bold text-start focus:border-emerald-600 focus:bg-white outline-hidden"
              />
            </div>

            <div>
              <label className="block text-xs font-bold text-slate-700 mb-1">{t.address}</label>
              <input
                type="text"
                value={formData.address}
                onChange={(e) => setFormData({ ...formData, address: e.target.value })}
                className="w-full bg-slate-50 border border-slate-300 rounded-xl p-2.5 text-xs sm:text-sm focus:border-emerald-600 focus:bg-white outline-hidden"
              />
            </div>

            {/* Language & Currency Settings Section (اللغة والعملة) */}
            {(() => {
              const effectiveCountry = formData.country || currentTenant?.country || settings.country || 'المغرب';
              const autoRecommendedLang = getDefaultLanguageForCountry(effectiveCountry);
              const autoRecommendedCurr = getCurrencyForCountry(effectiveCountry);
              const autoLangMeta = LANGUAGE_LIST.find((l) => l.code === autoRecommendedLang) || LANGUAGE_LIST[0];
              const currentSelectedLang = formData.defaultLanguage || autoRecommendedLang;
              const currentSelectedCurr = formData.currencyCode
                ? getCurrencyByCode(formData.currencyCode)
                : resolveAssociationCurrency(formData, effectiveCountry);
              const isLangAuto = formData.isAutoLanguage !== false;
              const isCurrAuto = formData.isAutoCurrency !== false;

              return (
                <div
                  id="admin-settings-language-currency-section"
                  className="p-4 sm:p-5 rounded-2xl bg-gradient-to-br from-emerald-50/80 via-white to-slate-50 border border-emerald-200 shadow-2xs space-y-4"
                >
                  <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pb-3 border-b border-emerald-100">
                    <div className="flex items-center gap-3">
                      <div className="w-10 h-10 rounded-xl bg-emerald-600 text-white flex items-center justify-center shrink-0 shadow-xs">
                        <Globe className="w-5 h-5" />
                      </div>
                      <div>
                        <h4 className="font-black text-sm sm:text-base text-slate-900">
                          {tr('اللغة والعملة', lang)}
                        </h4>
                        <p className="text-[11px] text-slate-600 mt-0.5">
                          {tr('تخصيص لغة لوحة التحكم والعملة المحاسبية المعتمدة للجمعية', lang)}
                        </p>
                      </div>
                    </div>

                    <div className="flex flex-wrap items-center gap-1.5 shrink-0">
                      <span className="text-[10px] font-bold px-2.5 py-1 rounded-lg bg-white text-emerald-800 border border-emerald-200 flex items-center gap-1">
                        <Coins className="w-3.5 h-3.5" />
                        <span>
                          {currentSelectedCurr.code} • {getCurrencyLabel(currentSelectedCurr, lang)}
                        </span>
                      </span>
                      <span
                        className={`text-[10px] font-bold px-2.5 py-1 rounded-lg border ${
                          isLangAuto && isCurrAuto
                            ? 'bg-emerald-100 text-emerald-900 border-emerald-300'
                            : 'bg-amber-50 text-amber-900 border-amber-300'
                        }`}
                      >
                        {isLangAuto && isCurrAuto
                          ? tr('إعدادات تلقائية حسب البلد', lang)
                          : tr('مخصصة يدوياً', lang)}
                      </span>
                    </div>
                  </div>

                  {/* Country Auto Recommendation Summary */}
                  <div className="p-3 rounded-xl bg-white border border-slate-200 flex flex-wrap items-center gap-x-4 gap-y-1.5 text-xs">
                    <div className="flex items-center gap-1.5 text-slate-700">
                      <MapPin className="w-3.5 h-3.5 text-emerald-600 shrink-0" />
                      <span className="font-semibold">{tr('البلد المسجل للجمعية:', lang)}</span>
                      <strong className="text-slate-900">{getCountryDisplayName(effectiveCountry, lang)}</strong>
                    </div>
                    <span className="text-slate-300 hidden sm:inline">|</span>
                    <div className="flex items-center gap-1.5 text-slate-600">
                      <span>{tr('اللغة التلقائية للبلد:', lang)}</span>
                      <strong className="text-emerald-800">
                        {autoLangMeta.flag} {autoLangMeta.nativeName}
                      </strong>
                    </div>
                    <span className="text-slate-300 hidden sm:inline">|</span>
                    <div className="flex items-center gap-1.5 text-slate-600">
                      <span>{tr('العملة التلقائية للبلد:', lang)}</span>
                      <strong className="text-emerald-800">
                        {getCurrencyFullName(autoRecommendedCurr, lang)} ({autoRecommendedCurr.code})
                      </strong>
                    </div>
                  </div>

                  {/* Language & Currency Selectors */}
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                    {/* Dashboard Language Selector */}
                    <div className="space-y-1.5">
                      <div className="flex items-center justify-between gap-2">
                        <label
                          htmlFor="admin-settings-language-select"
                          className="block text-xs font-bold text-slate-800"
                        >
                          {tr('لغة لوحة التحكم', lang)}
                        </label>
                        <span className="text-[10px] font-bold px-2 py-0.5 rounded-full bg-slate-100 text-slate-700 border border-slate-200">
                          {isLangAuto ? tr('تلقائي حسب البلد', lang) : tr('محدد يدوياً', lang)}
                        </span>
                      </div>
                      <select
                        id="admin-settings-language-select"
                        value={currentSelectedLang}
                        onChange={(e) => {
                          const nextLang = e.target.value as Language;
                          setFormData((prev) => ({
                            ...prev,
                            defaultLanguage: nextLang,
                            isAutoLanguage: false,
                          }));
                        }}
                        className="w-full bg-white border border-slate-300 rounded-xl p-2.5 text-xs sm:text-sm font-bold text-slate-900 focus:border-emerald-600 focus:ring-2 focus:ring-emerald-500/20 outline-hidden cursor-pointer"
                      >
                        {LANGUAGE_LIST.map((l) => (
                          <option key={l.code} value={l.code}>
                            {l.flag} {l.nativeName} ({lang === 'ar' ? l.labelAr : lang === 'fr' ? l.labelFr : l.labelEn})
                          </option>
                        ))}
                      </select>
                      <p className="text-[11px] text-slate-500 leading-relaxed">
                        {tr('تنطبق على القوائم، الإعدادات، الإشعارات، التقارير، والنماذج داخل لوحة التحكم.', lang)}
                      </p>
                    </div>

                    {/* Association Official Currency Selector */}
                    <div className="space-y-1.5">
                      <div className="flex items-center justify-between gap-2">
                        <label
                          htmlFor="admin-settings-currency-select"
                          className="block text-xs font-bold text-slate-800"
                        >
                          {tr('العملة المعتمدة للجمعية', lang)}
                        </label>
                        <span className="text-[10px] font-bold px-2 py-0.5 rounded-full bg-slate-100 text-slate-700 border border-slate-200">
                          {isCurrAuto ? tr('تلقائي حسب البلد', lang) : tr('محدد يدوياً', lang)}
                        </span>
                      </div>
                      <select
                        id="admin-settings-currency-select"
                        value={currentSelectedCurr.code}
                        onChange={(e) => {
                          const picked = getCurrencyByCode(e.target.value);
                          setFormData((prev) => ({
                            ...prev,
                            currencyCode: picked.code,
                            currency: picked.shortAr,
                            currencyFr: picked.shortFr,
                            currencyEn: picked.code,
                            isAutoCurrency: false,
                          }));
                        }}
                        className="w-full bg-white border border-slate-300 rounded-xl p-2.5 text-xs sm:text-sm font-bold text-slate-900 focus:border-emerald-600 focus:ring-2 focus:ring-emerald-500/20 outline-hidden cursor-pointer"
                      >
                        {Object.values(CURRENCY_DEFINITIONS).map((c) => (
                          <option key={c.code} value={c.code}>
                            {getCurrencyFullName(c, lang)} ({getCurrencyLabel(c, lang)} • {c.code})
                          </option>
                        ))}
                      </select>
                      <p className="text-[11px] text-slate-500 leading-relaxed">
                        {tr('تُعتمد في التبرعات، الاشتراكات، المداخيل، المصاريف، الأرصدة، والتقارير المالية.', lang)}
                      </p>
                    </div>
                  </div>

                  {/* Accounting Integrity Notice */}
                  <div className="p-3 rounded-xl bg-amber-50/80 border border-amber-200 text-[11px] text-amber-900 flex items-start gap-2.5 leading-relaxed">
                    <Info className="w-4 h-4 text-amber-600 shrink-0 mt-0.5" />
                    <span>
                      {tr('تنبيه محاسبي: هذه العملة هي العملة الفعلية المعتمدة للمعاملات والسجلات المالية للجمعية. تغيير العملة يحدّث الرمز وطريقة العرض دون حذف أو تعديل قيم المعاملات السابقة ودون أي تحويل تلقائي لعدم وجود سعر صرف صريح.', lang)}
                    </span>
                  </div>

                  {/* Quick Actions: Save Permanently & Reset to Auto */}
                  <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                    <button
                      type="button"
                      id="admin-settings-save-lang-curr-btn"
                      onClick={handleSaveLanguageAndCurrency}
                      className="flex items-center gap-2 px-4 py-2 rounded-xl bg-emerald-700 hover:bg-emerald-800 text-white font-bold text-xs shadow-xs transition-all cursor-pointer"
                    >
                      <Save className="w-3.5 h-3.5" />
                      <span>{tr('حفظ اللغة والعملة', lang)}</span>
                    </button>

                    <button
                      type="button"
                      id="admin-settings-reset-lang-curr-btn"
                      onClick={handleResetLanguageAndCurrencyToAuto}
                      className="flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-white hover:bg-slate-100 text-slate-700 border border-slate-300 font-bold text-xs transition-all cursor-pointer"
                    >
                      <RotateCcw className="w-3.5 h-3.5 text-slate-600" />
                      <span>{tr('العودة إلى الإعدادات التلقائية', lang)}</span>
                    </button>
                  </div>
                </div>
              );
            })()}

            {/* مجالات الجمعية (Multi-select with default: جميع المجالات) */}
            <div className="space-y-2" id="admin-settings-association-domains-field">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <label className="block text-xs font-bold text-slate-700 flex items-center gap-1.5">
                  <Tag className="w-3.5 h-3.5 text-emerald-700" />
                  <span>{tr('مجالات الجمعية', lang)}</span>
                </label>
                <span className="text-[11px] font-bold px-2.5 py-0.5 rounded-full bg-emerald-50 text-emerald-800 border border-emerald-200">
                  {isAllDomainsSelected
                    ? tr('جميع المجالات (اختيار شامل)', lang)
                    : `${tr('تم تحديد', lang)} ${selectedDomains.length} ${selectedDomains.length === 1 ? tr('مجال', lang) : tr('مجالات', lang)}`}
                </span>
              </div>

              {/* Selected Domains Summary & Trigger */}
              <div className="bg-slate-50 border border-slate-300 rounded-xl p-3 space-y-2.5 focus-within:border-emerald-600 transition-colors">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-1.5 flex-1 min-w-0">
                    {isAllDomainsSelected ? (
                      <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-lg bg-emerald-700 text-white text-xs font-bold shadow-2xs">
                        <Check className="w-3.5 h-3.5" />
                        <span>{tr(ALL_ASSOCIATION_DOMAINS, lang)}</span>
                      </span>
                    ) : (
                      selectedDomains.map((domain) => (
                        <span
                          key={domain}
                          className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-emerald-100 text-emerald-900 border border-emerald-300 text-xs font-bold"
                        >
                          <span>{tr(domain, lang)}</span>
                          <button
                            type="button"
                            onClick={() => handleToggleDomainOption(domain)}
                            className="text-emerald-700 hover:text-rose-600 transition-colors cursor-pointer rounded-full p-0.5"
                            title={`${tr('إزالة', lang)} ${tr(domain, lang)}`}
                            aria-label={`${tr('إزالة', lang)} ${tr(domain, lang)}`}
                          >
                            <X className="w-3 h-3" />
                          </button>
                        </span>
                      ))
                    )}
                  </div>

                  <div className="flex items-center gap-2 shrink-0">
                    {!isAllDomainsSelected && (
                      <button
                        type="button"
                        onClick={() => handleToggleDomainOption(ALL_ASSOCIATION_DOMAINS)}
                        className="px-2.5 py-1.5 rounded-lg bg-white hover:bg-slate-100 text-slate-700 border border-slate-300 text-[11px] font-bold transition-colors cursor-pointer"
                      >
                        {tr('تعيين «جميع المجالات»', lang)}
                      </button>
                    )}
                    <button
                      type="button"
                      id="admin-settings-domains-toggle-btn"
                      onClick={() => setIsDomainsDropdownOpen((prev) => !prev)}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-emerald-700 hover:bg-emerald-800 text-white text-xs font-bold transition-colors cursor-pointer shadow-2xs"
                    >
                      <span>{isDomainsDropdownOpen ? tr('إغلاق القائمة', lang) : tr('تحديد / تعديل المجالات', lang)}</span>
                      <ChevronDown className={`w-3.5 h-3.5 transition-transform ${isDomainsDropdownOpen ? 'rotate-180' : ''}`} />
                    </button>
                  </div>
                </div>

                {/* Expandable Organized Multi-Select List */}
                {isDomainsDropdownOpen && (
                  <div className="pt-2.5 mt-2 border-t border-slate-200 space-y-2.5">
                    <div className="relative">
                      <Search className="w-3.5 h-3.5 text-slate-400 absolute top-1/2 -translate-y-1/2 start-3 pointer-events-none" />
                      <input
                        type="text"
                        value={domainsSearchQuery}
                        onChange={(e) => setDomainsSearchQuery(e.target.value)}
                        placeholder={tr('ابحث ضمن مجالات الجمعية...', lang)}
                        className="w-full bg-white border border-slate-300 rounded-lg py-2 ps-9 pe-8 text-xs focus:border-emerald-600 outline-hidden"
                      />
                      {domainsSearchQuery && (
                        <button
                          type="button"
                          onClick={() => setDomainsSearchQuery('')}
                          className="absolute top-1/2 -translate-y-1/2 end-2.5 text-slate-400 hover:text-slate-700 cursor-pointer"
                          aria-label={tr('مسح البحث', lang)}
                        >
                          <X className="w-3.5 h-3.5" />
                        </button>
                      )}
                    </div>

                    {/* Comprehensive Option: جميع المجالات */}
                    {(!domainsSearchQuery.trim() || ALL_ASSOCIATION_DOMAINS.includes(domainsSearchQuery.trim()) || tr(ALL_ASSOCIATION_DOMAINS, lang).toLowerCase().includes(domainsSearchQuery.trim().toLowerCase())) && (
                      <button
                        type="button"
                        onClick={() => handleToggleDomainOption(ALL_ASSOCIATION_DOMAINS)}
                        className={`w-full flex items-center justify-between gap-2 p-2.5 rounded-xl border text-start transition-all cursor-pointer ${
                          isAllDomainsSelected
                            ? 'bg-emerald-50 border-emerald-500 text-emerald-950 shadow-2xs'
                            : 'bg-white border-slate-200 hover:border-emerald-300 text-slate-800'
                        }`}
                      >
                        <div className="flex items-center gap-2.5">
                          <span
                            className={`w-4 h-4 rounded flex items-center justify-center border transition-colors shrink-0 ${
                              isAllDomainsSelected
                                ? 'bg-emerald-600 border-emerald-600 text-white'
                                : 'bg-white border-slate-300'
                            }`}
                          >
                            {isAllDomainsSelected && <Check className="w-3 h-3" />}
                          </span>
                          <div>
                            <span className="text-xs font-black block">{tr(ALL_ASSOCIATION_DOMAINS, lang)}</span>
                            <span className="text-[10px] text-slate-500 block">
                              {tr('اختيار شامل يغطي جميع مجالات العمل الجمعوي (الخيار الافتراضي)', lang)}
                            </span>
                          </div>
                        </div>
                        {isAllDomainsSelected && (
                          <span className="text-[10px] font-bold px-2 py-0.5 rounded-full bg-emerald-600 text-white shrink-0">
                            {tr('مفعل حالياً', lang)}
                          </span>
                        )}
                      </button>
                    )}

                    {/* Specific Domains Multi-Select Grid */}
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 max-h-72 overflow-y-auto p-0.5">
                      {filteredSpecificDomains.map((domain) => {
                        const isChecked = !isAllDomainsSelected && selectedDomains.includes(domain);
                        return (
                          <button
                            key={domain}
                            type="button"
                            onClick={() => handleToggleDomainOption(domain)}
                            className={`flex items-center gap-2.5 p-2.5 rounded-xl border text-start text-xs transition-all cursor-pointer ${
                              isChecked
                                ? 'bg-emerald-50 border-emerald-500 text-emerald-950 font-bold shadow-2xs'
                                : 'bg-white border-slate-200 hover:border-emerald-300 text-slate-700 font-medium'
                            }`}
                          >
                            <span
                              className={`w-4 h-4 rounded flex items-center justify-center border transition-colors shrink-0 ${
                                isChecked
                                  ? 'bg-emerald-600 border-emerald-600 text-white'
                                  : 'bg-white border-slate-300'
                              }`}
                            >
                              {isChecked && <Check className="w-3 h-3" />}
                            </span>
                            <span className="leading-snug">{tr(domain, lang)}</span>
                          </button>
                        );
                      })}
                      {filteredSpecificDomains.length === 0 && (
                        <div className="col-span-full text-center py-4 text-xs text-slate-500">
                          {tr('لا توجد مجالات مطابقة لعبارة البحث.', lang)}
                        </div>
                      )}
                    </div>

                    <div className="flex items-center justify-between gap-2 pt-2 border-t border-slate-200 text-[11px] text-slate-500">
                      <span>{tr('يمكنك تحديد مجال واحد أو عدة مجالات، ثم الضغط على «حفظ التعديلات» لاعتمادها.', lang)}</span>
                      <button
                        type="button"
                        onClick={() => setIsDomainsDropdownOpen(false)}
                        className="px-3 py-1 rounded-lg bg-slate-800 hover:bg-slate-900 text-white font-bold text-xs cursor-pointer shrink-0"
                      >
                        {tr('تم', lang)}
                      </button>
                    </div>
                  </div>
                )}
              </div>
            </div>

            {/* Quick banner link to branding images */}
            {canViewSection('branding') && (
              <div className="p-4 rounded-xl bg-slate-50 border border-slate-200 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                <div className="flex items-center gap-3">
                  <div className="w-10 h-10 rounded-xl bg-emerald-100 text-emerald-800 flex items-center justify-center flex-shrink-0">
                    <ImageIcon className="w-5 h-5" />
                  </div>
                  <div>
                    <h4 className="font-bold text-xs sm:text-sm text-slate-900">{t.manageBrandingTitle || tr('شعار التطبيق وصورة الغلاف', lang)}</h4>
                    <p className="text-[11px] text-slate-500">{tr('رفع وإدارة الهوية البصرية وشعار الجمعية وصورة الغلاف مباشرة من الهاتف', lang)}</p>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => setActiveAdminTab('branding')}
                  className="px-3.5 py-1.5 rounded-lg bg-emerald-700 hover:bg-emerald-800 text-white font-bold text-xs whitespace-nowrap transition-colors"
                >
                  {tr('فتح قسم إدارة الصور', lang)}
                </button>
              </div>
            )}

            <div className="pt-3">
              <button
                type="submit"
                id="admin-settings-save-btn"
                className="flex items-center justify-center gap-2 px-6 py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white font-black text-xs sm:text-sm shadow-md transition-all cursor-pointer"
              >
                <Save className="w-4 h-4" />
                <span>{tr('حفظ التعديلات', lang)}</span>
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Tab 3: Audit Trail (سجل الرقابة والتدقيق) */}
      {activeAdminTab === 'audit' && canViewSection('audit') && (
        <div className="bg-white p-6 rounded-2xl border border-slate-200 shadow-xs space-y-4">
          <div className="flex items-center justify-between">
            <div>
              <h3 className="font-bold text-base text-slate-900">{t.auditTrailTitle}</h3>
              <p className="text-xs text-slate-500">{t.auditTrailDesc}</p>
            </div>
          </div>

          <div className="overflow-x-auto">
            <table className="w-full text-start text-xs">
              <thead className="bg-slate-50 text-slate-600 font-bold border-b border-slate-200">
                <tr>
                  <th className="p-3">{t.timestamp}</th>
                  <th className="p-3">{t.action}</th>
                  <th className="p-3">{tr('البيان والتفاصيل', lang)}</th>
                  <th className="p-3">{t.user}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {auditLogs.map((log) => (
                  <tr key={log.id} className="hover:bg-slate-50">
                    <td className="p-3 text-slate-500 font-mono whitespace-nowrap">
                      {formatLocalizedDate(log.timestamp, lang, {
                        year: 'numeric',
                        month: '2-digit',
                        day: '2-digit',
                        hour: '2-digit',
                        minute: '2-digit',
                      })}
                    </td>
                    <td className="p-3 whitespace-nowrap">
                      <span className="px-2 py-0.5 rounded font-bold text-[10px] bg-slate-100 text-slate-800 border border-slate-200">
                        {log.action}
                      </span>
                    </td>
                    <td className="p-3 font-medium text-slate-800">{log.description}</td>
                    <td className="p-3 text-slate-600 font-medium whitespace-nowrap">
                      {log.performedBy}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* Tab 4: Backup & Restore */}
      {activeAdminTab === 'backup' && canViewSection('backup') && (
        <div className="bg-white p-6 rounded-2xl border border-slate-200 shadow-xs space-y-6">
          <div>
            <h3 className="font-bold text-base text-slate-900">{t.backupAndRestore}</h3>
            <p className="text-xs text-slate-500">
              {tr('حفظ نسخة احتياطية كاملة من قاعدة بيانات المنخرطين والعمليات المالية والأنشطة لضمان عدم ضياعها.', lang)}
            </p>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
            {/* Export JSON */}
            <div className="p-5 rounded-2xl bg-emerald-50 border border-emerald-200 flex flex-col justify-between space-y-3">
              <div>
                <Download className="w-6 h-6 text-emerald-700 mb-2" />
                <h4 className="font-bold text-slate-900 text-sm">{t.exportBackup}</h4>
                <p className="text-xs text-slate-600 mt-1">
                  {tr('تنزيل ملف JSON يحتوي على كامل المنخرطين والعمليات المالية والصور وسجل التدقيق.', lang)}
                </p>
              </div>
              <button
                onClick={onExportBackup}
                className="w-full py-2.5 rounded-xl bg-emerald-700 hover:bg-emerald-800 text-white font-bold text-xs transition-colors shadow-xs"
              >
                {tr('تنزيل النسخة الاحتياطية', lang)}
              </button>
            </div>

            {/* Import JSON */}
            <div className="p-5 rounded-2xl bg-slate-50 border border-slate-200 flex flex-col justify-between space-y-3">
              <div>
                <Upload className="w-6 h-6 text-slate-700 mb-2" />
                <h4 className="font-bold text-slate-900 text-sm">{t.importBackup}</h4>
                <p className="text-xs text-slate-600 mt-1">
                  {tr('رفع ملف JSON تم تصديره سابقًا لاسترجاع البيانات فورًا.', lang)}
                </p>
              </div>
              <label className="w-full py-2.5 rounded-xl bg-slate-800 hover:bg-slate-900 text-white font-bold text-xs transition-colors shadow-xs text-center cursor-pointer block">
                <span>{tr('اختيار ملف واستيراده', lang)}</span>
                <input
                  type="file"
                  accept=".json"
                  onChange={handleFileChange}
                  className="hidden"
                />
              </label>
            </div>

            {/* Reset Factory Defaults */}
            <div className="p-5 rounded-2xl bg-amber-50 border border-amber-200 flex flex-col justify-between space-y-3">
              <div>
                <RotateCcw className="w-6 h-6 text-amber-700 mb-2" />
                <h4 className="font-bold text-slate-900 text-sm">{t.resetDefaults}</h4>
                <p className="text-xs text-slate-600 mt-1">
                  {tr('استعادة البيانات النموذجية الأولية للجمعية (الاشتراكات والمصاريف).', lang)}
                </p>
              </div>
              <button
                onClick={() => {
                  if (window.confirm(tr('هل أنت متأكد من استعادة البيانات النموذجية الأولية؟', lang))) {
                    onResetDefaults();
                  }
                }}
                className="w-full py-2.5 rounded-xl bg-amber-600 hover:bg-amber-700 text-white font-bold text-xs transition-colors shadow-xs"
              >
                {tr('استعادة النموذج الأولي', lang)}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Tab: Sub-Admins Management (Exclusive to Super Admin & Globally Enabled) */}
      {activeAdminTab === 'subAdmins' && isSuperAdmin && canViewSection('subAdmins') && (
        <ManageSubAdmins
          subAdmins={subAdmins}
          onUpdateSubAdmins={onUpdateSubAdmins || (() => {})}
          auditLogs={auditLogs}
          onLogAudit={(action, targetType, desc, performedBy, admType, admPhone) => {
            onLogAudit(action, desc);
          }}
          currentAdminSession={currentAdminSession}
          addToast={addToast}
          lang={lang}
        />
      )}

      {/* Access Denied Guard if a section is disabled globally by Master Admin, or access is restricted */}
      {(!canViewSection(activeAdminTab as any) || (activeAdminTab === 'subAdmins' && !isSuperAdmin)) && (
        <div className="bg-white p-12 rounded-3xl border border-slate-200 shadow-xs text-center space-y-3">
          <div className="w-16 h-16 bg-rose-100 text-rose-600 rounded-2xl flex items-center justify-center mx-auto">
            <ShieldAlert className="w-8 h-8" />
          </div>
          <h3 className="text-lg font-bold text-slate-900">
            {!isSectionGloballyEnabled(activeAdminTab)
              ? tr('هذا القسم معطل حالياً من طرف الإدارة العامة', lang)
              : tr('غير مصرح لك بالوصول إلى هذا القسم', lang)}
          </h3>
          <p className="text-xs text-slate-500 max-w-md mx-auto leading-relaxed">
            {!isSectionGloballyEnabled(activeAdminTab)
              ? tr('تم إخفاء هذا القسم مركزياً لجميع الجمعيات عبر لوحة الإدارة العامة للمنصة، وبياناته محفوظة بالكامل.', lang)
              : tr('حسابك كأدمن من الدرجة الثانية لا يملك صلاحية عرض هذا القسم. تم ضبط صلاحياتك من طرف الأدمن الرئيسي.', lang)}
          </p>
          <div className="pt-2">
            <button
              type="button"
              onClick={() => {
                setActiveAdminTab('overview');
                window.scrollTo({ top: 0, behavior: 'smooth' });
              }}
              className="inline-flex items-center gap-2 px-4 py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold transition-all shadow-xs cursor-pointer min-h-[44px]"
            >
              <BackArrow className="w-4 h-4 transition-transform group-hover:-translate-x-1 rtl:group-hover:translate-x-1" />
              <span>{t.backToAdminDashboard || tr('الرجوع إلى لوحة التحكم الإدارية', lang)}</span>
            </button>
          </div>
        </div>
      )}
      {/* Fixed bottom footer button for contacting platform administration across all tabs */}
      <div className="pt-4 mt-8 border-t border-slate-200/80">
        <ContactPlatformAdminButton
          tenantName={currentTenant?.name || settings.name}
          variant="banner"
        />
      </div>
    </div>
  );
};
